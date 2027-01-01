import { describe, expect, it } from 'vitest'
import { noteGraphFrom } from '../patch'
import { type InstrumentTrack, type Project, importTuning, removeTuning, setProjectTuning, setTrackPatch, setTrackTuning, tuningTableFor } from '../project'
import { createDemoProject } from '../examples'
import { equalTemperamentTable, tuningTableOf } from '../tuning'
import { Engine } from '../engine'
import type { EngineCommand } from '../engine'
import { diffProject } from './diff-project'

/*
 * Tuning through the project and the engine (ADR-0003 "Pitch", I3b step 7): the project's tuning and a track's, which beats it; the
 * commands diffProject sends; and what the engine plays, a change heard from the next note.
 */

const JUST = `!\njust\n 12\n 16/15\n 9/8\n 6/5\n 5/4\n 4/3\n 45/32\n 3/2\n 8/5\n 5/3\n 9/5\n 15/8\n 2/1\n`
const TET24 = `!\n24-TET\n 24\n${Array.from({ length: 24 }, (_, step) => ` ${((step + 1) * 50).toFixed(1)}`).join('\n')}\n`
const WHITE = `12\n0\n127\n60\n69\n440\n12\n0\nx\n2\nx\n4\n5\nx\n7\nx\n9\nx\n11\n`

const base = createDemoProject()
const track = base.tracks[0] as InstrumentTrack
const second = base.tracks[1] as InstrumentTrack

const withFile = (project: Project, name: string, scl: string, kbm?: string): { project: Project; id: string } => {
  const result = importTuning(project, name, scl, kbm)
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const tablesOf = (commands: EngineCommand[]) => commands.flatMap((command) => (command.type === 'track/setTuning' ? [[command.trackId, command.tuning] as const] : []))

describe('which tuning a track plays by', () => {
  it('is 12-TET at 440 Hz with nothing set: no table, each key itself', () => {
    expect(tuningTableFor(base, track)).toBeUndefined()
  })

  it('is the project\'s when the track sets none, and the track\'s own when it does', () => {
    const { project: withJust, id } = withFile(base, 'Just', JUST)
    const project = setProjectTuning(withJust, { kind: '12tet', a4: 432 })
    expect(tuningTableFor(project, track)).toEqual(equalTemperamentTable(432))
    const own = setTrackTuning(project, track.id, { kind: 'scala', tuningId: id })
    const table = tuningTableOf({ scl: JUST })
    expect(tuningTableFor(own, own.tracks[0] as InstrumentTrack)).toEqual(table.ok ? table.value : undefined)
    // The track's override beats the project's: the other track still follows the project.
    expect(tuningTableFor(own, own.tracks[1] as InstrumentTrack)).toEqual(equalTemperamentTable(432))
    // 12-TET at 440 on a track, over a project at 432, is the default again: no table.
    const back = setTrackTuning(project, track.id, { kind: '12tet', a4: 440 })
    expect(tuningTableFor(back, back.tracks[0] as InstrumentTrack)).toBeUndefined()
  })

  it('falls back when a choice names a file the project does not hold: the track to the project, the project to the default', () => {
    const project = { ...setProjectTuning(base, { kind: '12tet', a4: 432 }), tuning: { kind: 'scala' as const, tuningId: 'gone' } }
    expect(tuningTableFor(project, track)).toBeUndefined()
    const follows = { ...setProjectTuning(base, { kind: '12tet', a4: 432 }), tracks: [{ ...track, tuning: { kind: 'scala' as const, tuningId: 'gone' } }, ...base.tracks.slice(1)] }
    expect(tuningTableFor(follows, follows.tracks[0] as InstrumentTrack)).toEqual(equalTemperamentTable(432))
  })

  it('edits: a choice that is not valid is left out, a removed file takes the choices that named it with it', () => {
    expect(setProjectTuning(base, { kind: '12tet', a4: 1000 })).toBe(base)
    expect(setTrackTuning(base, track.id, { kind: 'scala', tuningId: '' })).toBe(base)
    // A choice naming a file the project does not hold is refused too: the sanitizer would drop it on reload.
    expect(setProjectTuning(base, { kind: 'scala', tuningId: 'gone' })).toBe(base)
    expect(setTrackTuning(base, track.id, { kind: 'scala', tuningId: 'gone' })).toBe(base)
    const set = setProjectTuning(base, { kind: '12tet', a4: 432 })
    expect(setProjectTuning(set, { kind: '12tet', a4: Number.NaN })).toBe(set)
    expect(setProjectTuning(base, { kind: '12tet', a4: 432 }).tuning).toEqual({ kind: '12tet', a4: 432 })
    expect(setProjectTuning(setProjectTuning(base, { kind: '12tet', a4: 432 }), undefined)).toEqual(base)
    const { project: withJust, id } = withFile(base, 'Just', JUST)
    const chosen = setTrackTuning(setProjectTuning(withJust, { kind: 'scala', tuningId: id }), track.id, { kind: 'scala', tuningId: id })
    const removed = removeTuning(chosen, id)
    expect(removed.tunings).toBeUndefined()
    expect(removed.tuning).toBeUndefined()
    expect((removed.tracks[0] as InstrumentTrack).tuning).toBeUndefined()
    expect(removeTuning(chosen, 'other')).toBe(chosen)
  })

  it('refuses to import what is not a tuning, with the message, and keeps the project', () => {
    expect(importTuning(base, 'Bad', 'not a scale')).toMatchObject({ ok: false, error: expect.stringMatching(/^Scale:/) })
    expect(importTuning(base, 'Bad', JUST, '12\n')).toMatchObject({ ok: false, error: expect.stringMatching(/^Mapping:/) })
  })
})

describe('diffProject and tuning', () => {
  it('sends nothing for the default tuning: a track is added as it always was', () => {
    const add = diffProject(null, base).find((command) => command.type === 'track/add' && command.kind === 'instrument')
    expect(add && 'tuning' in add).toBe(false)
    expect(diffProject(base, base)).toEqual([])
  })

  it('adds a track with its table, the project\'s or its own', () => {
    const project = setProjectTuning(base, { kind: '12tet', a4: 432 })
    const adds = diffProject(null, project).flatMap((command) => (command.type === 'track/add' && command.kind === 'instrument' ? [command.tuning] : []))
    expect(adds).toHaveLength(3)
    for (const table of adds) expect(table).toEqual(equalTemperamentTable(432))
  })

  it('sends a table to every track that follows the project when it changes, and none to the tracks that override it', () => {
    const own = setTrackTuning(base, second.id, { kind: '12tet', a4: 415 })
    const next = setProjectTuning(own, { kind: '12tet', a4: 432 })
    const commands = diffProject(own, next)
    expect(commands.map((command) => command.type)).toEqual(['track/setTuning', 'track/setTuning'])
    expect(tablesOf(commands).map(([trackId]) => trackId).sort()).toEqual(base.tracks.filter((each) => each.kind === 'instrument' && each.id !== second.id).map((each) => each.id).sort())
    for (const [, table] of tablesOf(commands)) expect(table).toEqual(equalTemperamentTable(432))
  })

  it('sends a track its own change, and null when it goes back to the default', () => {
    const tuned = setTrackTuning(base, track.id, { kind: '12tet', a4: 432 })
    expect(tablesOf(diffProject(base, tuned))).toEqual([[track.id, equalTemperamentTable(432)]])
    expect(tablesOf(diffProject(tuned, base))).toEqual([[track.id, null]])
    expect(diffProject(tuned, tuned)).toEqual([])
  })

  it('sends no table for a change that leaves what a track plays by as it was', () => {
    const project = setProjectTuning(base, { kind: '12tet', a4: 432 })
    // The track's override is the same table as the project's: setting it moves nothing.
    expect(diffProject(project, setTrackTuning(project, track.id, { kind: '12tet', a4: 432 }))).toEqual([])
    // Another file, unused, comes and goes.
    const { project: filed } = withFile(project, 'Just', JUST)
    expect(diffProject(project, filed).map((command) => command.type)).toEqual(['tuning/setFile'])
  })

  it('sends a file\'s table when it arrives or changes, and null when it leaves; the tracks that chose it are sent the new table', () => {
    const { project: filed, id } = withFile(base, 'Mine', JUST)
    const first = diffProject(base, filed)
    expect(first).toEqual([{ type: 'tuning/setFile', tuningId: id, data: expect.objectContaining({ table: expect.any(Float64Array), keys: expect.any(Float64Array), steps: expect.any(Float64Array) }) }])
    const chosen = setProjectTuning(filed, { kind: 'scala', tuningId: id })
    expect(tablesOf(diffProject(filed, chosen)).map(([trackId]) => trackId)).toHaveLength(3)
    // The file's texts replaced under the same id: the file and every track that plays by it are sent again.
    const replaced = { ...chosen, tunings: [{ id, name: 'Mine', scl: TET24 }] }
    const commands = diffProject(chosen, replaced)
    expect(commands.map((command) => command.type)).toEqual(['tuning/setFile', 'track/setTuning', 'track/setTuning', 'track/setTuning'])
    // Removed with its choices cleared: the file goes (null) and the tracks go back to the default.
    const removed = removeTuning(chosen, id)
    expect(diffProject(chosen, removed).map((command) => [command.type, 'data' in command ? command.data : 'tuning' in command ? command.tuning : undefined])).toEqual([
      ['tuning/setFile', null],
      ['track/setTuning', null],
      ['track/setTuning', null],
      ['track/setTuning', null],
    ])
  })

  it('sends the file when a node names it: a node built with one file rebuilds when it names another', () => {
    const { project: filed, id } = withFile(base, 'Mine', JUST)
    const patch = noteGraphFrom([{ id: 'n', type: 'note' }, { id: 't', type: 'tuning' }, { id: 'o', type: 'output' }], ['n.note>t.in', 't.out>o.in'])
    const named = { ...patch, nodes: patch.nodes.map((node) => (node.type === 'tuning' ? { ...node, tuningId: id } : node)) }
    const before = setTrackPatch(filed, track.id, patch)
    const after = setTrackPatch(filed, track.id, named)
    expect(diffProject(before, after).map((command) => command.type)).toEqual(['track/setPatch'])
  })
})

/** A project whose first track plays its note's pitch to the output, and a note on the engine through it. */
const pitchPlayer = (project: Project): Project =>
  setTrackPatch(project, track.id, noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], ['note.pitch>out.in']))

describe('what the engine plays', () => {
  const RATE = 48000
  const apply = (engine: Engine, commands: EngineCommand[]) => commands.forEach((command) => engine.apply(command))
  /** The track's output level after a block with the notes held: tanh(0.01 · pitch) of the note's pitch. */
  const level = (engine: Engine): number => {
    const left = new Float32Array(128)
    engine.render(left, new Float32Array(128))
    return left[127] as number
  }
  const pitchOfLevel = (value: number) => Math.atanh(value) / 0.01
  const note = (noteId: string) => ({ noteId, sourceId: 'keys', channel: 0 })
  const on = (engine: Engine, pitch: number, noteId = String(pitch)) => engine.apply({ type: 'track/noteOn', trackId: track.id, note: note(noteId), pitch, velocity: 1 })
  const off = (engine: Engine, noteId: string) => engine.apply({ type: 'track/noteOff', trackId: track.id, note: note(noteId) })

  const started = (project: Project): Engine => {
    const engine = new Engine(RATE)
    apply(engine, diffProject(null, project))
    engine.apply({ type: 'track/setVolume', trackId: track.id, volume: 0.01 })
    return engine
  }

  it('plays a key at its pitch in the track\'s table, and a change is heard from the next note', () => {
    const engine = started(pitchPlayer(base))
    on(engine, 64)
    expect(pitchOfLevel(level(engine))).toBeCloseTo(64, 3)
    apply(engine, diffProject(pitchPlayer(base), pitchPlayer(setProjectTuning(base, { kind: '12tet', a4: 432 }))))
    // The note that sounds keeps its pitch.
    expect(pitchOfLevel(level(engine))).toBeCloseTo(64, 3)
    // The next note is tuned: the two voices add, the sum of 64 and the retuned 72.
    on(engine, 72)
    expect(pitchOfLevel(level(engine))).toBeCloseTo(64 + 72 + 12 * Math.log2(432 / 440), 2)
  })

  it('a track\'s override beats the project\'s', () => {
    const project = pitchPlayer(setTrackTuning(setProjectTuning(base, { kind: '12tet', a4: 432 }), track.id, { kind: '12tet', a4: 415 }))
    const engine = started(project)
    on(engine, 64)
    expect(pitchOfLevel(level(engine))).toBeCloseTo(64 + 12 * Math.log2(415 / 440), 3)
  })

  it('plays nothing for a key the track\'s scale leaves out, and plays the others, with a note-off that finds nothing', () => {
    const { project: filed, id } = withFile(base, 'White', JUST, WHITE)
    const engine = started(pitchPlayer(setTrackTuning(filed, track.id, { kind: 'scala', tuningId: id })))
    on(engine, 61)
    expect(level(engine)).toBe(0)
    off(engine, '61')
    on(engine, 62)
    expect(level(engine)).not.toBe(0)
    on(engine, 63)
    off(engine, '63')
    expect(level(engine)).not.toBe(0)
  })

  it('a patch rebuilt for another edit keeps the tuning', () => {
    const project = pitchPlayer(setProjectTuning(base, { kind: '12tet', a4: 432 }))
    const engine = started(project)
    const louder = pitchPlayer(setProjectTuning(base, { kind: '12tet', a4: 432 }))
    const other = setTrackPatch(louder, track.id, { ...(louder.tracks[0] as InstrumentTrack).patch, nodes: (louder.tracks[0] as InstrumentTrack).patch.nodes.map((node) => ({ ...node, x: 5 })) })
    apply(engine, diffProject(project, other))
    engine.apply({ type: 'track/setPatch', trackId: track.id, patch: (other.tracks[0] as InstrumentTrack).patch })
    on(engine, 64)
    expect(pitchOfLevel(level(engine))).toBeCloseTo(64 + 12 * Math.log2(432 / 440), 3)
  })
})
