import { describe, expect, it, vi } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, noteGraphFrom, type Patch } from '../patch'
import { createClip, createNote, defaultVoiceSettings } from '../project'
import type { NoteEvent, NoteEvents } from '../session'
import { Engine } from './engine'

/*
 * A track's lists that grow inside a range keep every write (I4a step 6's review): its input when the clip's and the keyboard's notes of
 * a range are more than the 16 rows it starts with, and its cancellations when more than 16 wait for the next range.
 */

const RATE = 48000
const BEAT = 24000
const gatePatch: Patch = {
  nodes: [
    { id: 'note', type: 'note', x: 0, y: 0, params: {} },
    { id: 'out', type: 'output', x: 0, y: 0, params: {} },
  ],
  connections: [{ id: 'wire', from: { node: 'note', port: 'gate' }, to: { node: 'out', port: 'in' } }],
}
interface Runtime { apply(events: NoteEvents, row: number): void }

/** Every note the track runs, as an object taken when it runs (its list is reused). */
const capture = (engine: Engine, trackId: string): NoteEvent[] => {
  const runtime = (engine as unknown as { tracks: Map<string, Runtime> }).tracks.get(trackId)!
  const notes: NoteEvent[] = []
  const apply = runtime.apply.bind(runtime)
  vi.spyOn(runtime, 'apply').mockImplementation((events, row) => {
    notes.push(events.eventAt(row))
    apply(events, row)
  })
  return notes
}
const render = (engine: Engine, frames: number) => {
  for (let at = 0; at < frames; at += 128) {
    const n = Math.min(128, frames - at)
    engine.render(new Float32Array(n), new Float32Array(n))
  }
}

describe('a track’s lists that grow keep their writes', () => {
  it('a key pressed in a range with 16 clip notes starts at the range’s start, and its echo a beat later', () => {
    const engine = new Engine(RATE)
    const echo = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'e', type: 'echo', params: { time: 3, repeats: 1, decay: 1 } }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', 'e.out>o.in'])
    const clip = createClip('sixteen', 4, Array.from({ length: 16 }, (_, i) => createNote(30 + i, 1, 0.25, 1)))
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'a', patch: gatePatch, noteGraph: echo, voices: defaultVoiceSettings(32), fx: createDefaultFxGraph(), clips: [clip], volume: 0.1 })
    engine.apply({ type: 'scene/launch', scene: 0 })
    // Up to the block in which beat 1 falls: the key lands at that block's start, beside the clip's 16 notes at beat 1.
    const start = Math.floor(BEAT / 128) * 128
    render(engine, start)
    const notes = capture(engine, 'a')
    engine.apply({ type: 'track/noteOn', trackId: 'a', note: { sourceId: 'keys', channel: 0, noteId: 'k' }, pitch: 80, velocity: 1 })
    render(engine, BEAT * 2)
    const beats = notes.filter((event) => event.kind === 'noteOn' && event.pitch === 80).map((event) => event.beat)
    expect(beats).toHaveLength(2)
    expect(beats[0]).toBeCloseTo(start / BEAT, 9)
    expect(beats[1]).toBeCloseTo(start / BEAT + 1, 9)
  })

  it('17 cancellations waiting for a range end their notes at its start', () => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'a', patch: gatePatch, noteGraph: createDefaultNoteGraph(), voices: defaultVoiceSettings(8), fx: createDefaultFxGraph(), clips: [], volume: 0.1 })
    render(engine, 1280)
    const notes = capture(engine, 'a')
    for (let i = 0; i < 17; i++) engine.apply({ type: 'notes/releaseSource', sourceId: `source-${i}` })
    render(engine, 128)
    const beats = notes.filter((event) => event.kind === 'allOff').map((event) => event.beat)
    expect(beats.length).toBeGreaterThanOrEqual(17)
    for (const beat of beats) expect(beat).toBeCloseTo(1280 / BEAT, 12)
  })
})

describe('a loop jump inside a render makes no list', () => {
  it('the cancellations of a loop jump use the lists made with the track and its note graph’s nodes, a track added while playing too', () => {
    const engine = new Engine(RATE)
    const add = (trackId: string, noteGraph: Patch) =>
      engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch: gatePatch, noteGraph, voices: defaultVoiceSettings(8), fx: createDefaultFxGraph(), clips: [], volume: 0.1 })
    add('a', createDefaultNoteGraph())
    engine.apply({ type: 'arrangement/setLoop', loop: { from: 0, to: 1 } })
    engine.apply({ type: 'arrangement/play', fromBeat: 0 })
    render(engine, 1280)
    // A structural edit (it cancels at its command) and a track added while playing (nothing cancels before the jump): new nodes both.
    engine.apply({ type: 'track/setNoteGraph', trackId: 'a', graph: noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'e', type: 'echo' }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', 'e.out>o.in']) })
    add('b', noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'e', type: 'echo' }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', 'e.out>o.in']))
    interface Lists { graph: { ordered: { cancelled: unknown }[]; cancellations: unknown }; cancellations: unknown; cancelled: unknown }
    const tracks = (engine as unknown as { tracks: Map<string, Lists> }).tracks
    const lists = () => ['a', 'b'].flatMap((id) => {
      const track = tracks.get(id)!
      return [...track.graph.ordered.map((node) => node.cancelled), track.graph.cancellations, track.cancellations, track.cancelled]
    })
    const before = lists()
    expect(before.every((list) => list !== null && list !== undefined)).toBe(true)
    // Past the loop's end (a beat, 24 000 frames): the jump cancels the timeline's notes in the render, with no command in between.
    render(engine, BEAT + 1280)
    expect(engine.status().lap).toBeGreaterThan(0)
    lists().forEach((list, i) => expect(list).toBe(before[i]))
  })
})

describe('an audition of a key that is no whole number', () => {
  it.each([60.5, Number.NaN, -1, 128])('at %s plays nothing, throws nothing, and the next render runs', (pitch) => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'a', patch: gatePatch, noteGraph: createDefaultNoteGraph(), voices: defaultVoiceSettings(8), fx: createDefaultFxGraph(), clips: [], volume: 0.1 })
    expect(() => engine.apply({ type: 'track/audition', trackId: 'a', pitch, velocity: 1 })).not.toThrow()
    const left = new Float32Array(128)
    engine.render(left, new Float32Array(128))
    expect(left.every((value) => value === 0)).toBe(true)
    // A whole key still plays.
    engine.apply({ type: 'track/audition', trackId: 'a', pitch: 60, velocity: 1 })
    engine.render(left, new Float32Array(128))
    expect(left[127]).toBeGreaterThan(0)
  })
})
