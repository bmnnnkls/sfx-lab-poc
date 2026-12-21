import { describe, expect, it, vi } from 'vitest'
import { type ModuleDefinition, type Patch, createDefaultFxGraph, createModuleUse, engineNoteGraph, noteGraphFrom, setNodePower } from '../patch'
import { createClip, createEmptyProject, defaultVoiceSettings, editPatchAt, type InstrumentTrack, type Project } from '../project'
import type { NoteEvent, NoteEvents } from '../session'
import { diffProject } from '../sync'
import { Engine } from './engine'
import type { LiveNoteAddress } from './live-notes'

/*
 * Note effects and note modules switched at the instrument (I4b step 5, ADR-0008 rule 19): what the switched part made ends, the track's
 * other notes go on, a held key is not struck again, and nothing is left sounding after the keys are released. A gate straight to the
 * output counts the voices that are held: each adds 0.1 before the master's soft clip.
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
const address = (noteId: string): LiveNoteAddress => ({ noteId, sourceId: 'keyboard', channel: 0 })

const engineFor = (project: Project) => {
  const engine = new Engine(RATE)
  for (const command of diffProject(null, project, false)) engine.apply(command)
  const cancels = vi.spyOn(engine as unknown as { cancelTrackNotes(trackId: string): void }, 'cancelTrackNotes')
  return { engine, cancels }
}
const render = (engine: Engine, frames: number, chunk = 157): Float32Array => {
  const out = new Float32Array(frames)
  for (let offset = 0; offset < frames; offset += chunk) {
    const size = Math.min(chunk, frames - offset)
    const left = new Float32Array(size)
    engine.render(left, new Float32Array(size))
    out.set(left, offset)
  }
  return out
}
/** The voices held at the instrument, from the level at the end of a block. */
const voices = (engine: Engine): number => Math.round(Math.atanh(render(engine, 128, 128)[127]!) / 0.1)
/**
 * The voices of the track's pool that hold a note's identity and have not been released: the pool's owners, read from its fields (no API
 * gives them; the gate level above counts the same voices).
 */
const heldOwners = (engine: Engine, trackId: string): number => {
  const tracks = (engine as unknown as { tracks: Map<string, { instrument: { pool: { voices: readonly { active: boolean; released: boolean }[]; owned: Uint8Array } } | null }> }).tracks
  const pool = tracks.get(trackId)!.instrument!.pool
  return pool.voices.filter((voice, v) => voice.active && !voice.released && pool.owned[v] === 1).length
}
const on = (engine: Engine, trackId: string, noteId: string, pitch = 60) => engine.apply({ type: 'track/noteOn', trackId, note: address(noteId), pitch, velocity: 1 })
const off = (engine: Engine, trackId: string, noteId: string) => engine.apply({ type: 'track/noteOff', trackId, note: address(noteId) })

/** A project whose one track plays `noteGraph` through the gate patch, with `modules`. */
const projectWith = (noteGraph: Patch, modules: ModuleDefinition[] = []) => {
  const empty = createEmptyProject()
  const trackId = empty.tracks[0]!.id
  const withModules = { ...empty, modules }
  const project = editPatchAt(editPatchAt(withModules, { trackId }, () => gatePatch), { trackId, graph: 'notes' }, () => noteGraph)
  return { project: { ...project, tracks: project.tracks.map((track) => (track.kind === 'instrument' ? { ...track, voices: defaultVoiceSettings(16), fx: createDefaultFxGraph(), volume: 0.1 } : track)) }, trackId }
}
const editNotes = (project: Project, trackId: string, edit: (graph: Patch) => Patch): Project => editPatchAt(project, { trackId, graph: 'notes' }, edit)
const apply = (engine: Engine, from: Project, to: Project) => {
  for (const command of diffProject(from, to, false)) engine.apply(command)
}

/** The effect `e` beside a branch two octaves up (`t`), both to the sink. */
const branched = (type: string, params: Record<string, number>, wires: string[]): Patch =>
  noteGraphFrom(
    [{ id: 'c', type: 'clipNotes' }, { id: 'e', type, params }, { id: 't', type: 'transpose', params: { semitones: 24 } }, { id: 'o', type: 'noteOut' }],
    ['c.out>e.in', ...wires, 'c.out>t.in', 't.out>o.in'],
  )

/** Each effect of the check, and the voices it makes from one key and from two while its notes are pending, a beat after the press. */
const effects: Array<[string, Record<string, number>, string[], number, number]> = [
  // One step's note at a time, however many keys.
  ['arpeggiator', { rate: 2, gate: 1 }, ['e.out>o.in'], 1, 1],
  // The original and the second repeat (at the beat), its third waiting.
  ['echo', { time: 1, repeats: 3, decay: 1 }, ['e.out>o.in'], 2, 4],
  ['chord', { chord: 2 }, ['e.out>o.in'], 3, 6],
  ['rangeSplit', { lowPitch: 0, highPitch: 127 }, ['e.inside>o.in', 'e.outside>o.in'], 1, 2],
]

describe('a note effect switched at the instrument', () => {
  it.each(effects)('%s: off and into bypass under a held chord, by the diff\'s command and live: no note left, the other branch on, no cancel', (type, params, wires, _one, two) => {
    for (const power of ['off', 'bypass'] as const) {
      for (const live of [false, true]) {
        const { project, trackId } = projectWith(branched(type, params, wires))
        const { engine, cancels } = engineFor(project)
        on(engine, trackId, 'a', 60)
        on(engine, trackId, 'b', 64)
        render(engine, BEAT + 2000)
        expect(voices(engine)).toBe(two + 2)
        expect(heldOwners(engine, trackId)).toBe(two + 2)
        const switched = editNotes(project, trackId, (graph) => setNodePower(graph, 'e', power))
        if (live) engine.apply({ type: 'track/setParam', graph: 'notes', trackId, nodeId: 'e', paramId: 'active', value: 0 })
        else apply(engine, project, switched)
        // Released at the next block's start: the branch two octaves up holds its two; bypass strikes no held key again (live, the bypass is
        // not set, so it is off).
        expect(voices(engine)).toBe(2)
        expect(heldOwners(engine, trackId)).toBe(2)
        render(engine, BEAT * 2)
        expect(voices(engine)).toBe(2)
        off(engine, trackId, 'a')
        off(engine, trackId, 'b')
        render(engine, BEAT * 4)
        expect(voices(engine)).toBe(0)
        expect(heldOwners(engine, trackId)).toBe(0)
        expect(cancels).not.toHaveBeenCalled()
      }
    }
  })

  it.each(effects)('%s: a key pressed while bypassed passes on; switching back on releases it, and its note-off later leaves nothing', (type, params, wires) => {
    const { project, trackId } = projectWith(branched(type, params, wires))
    const { engine, cancels } = engineFor(project)
    const bypassed = editNotes(project, trackId, (graph) => setNodePower(graph, 'e', 'bypass'))
    apply(engine, project, bypassed)
    on(engine, trackId, 'a', 60)
    // Range split has no pair: its bypass is off.
    const passed = type === 'rangeSplit' ? 0 : 1
    expect(voices(engine)).toBe(1 + passed)
    apply(engine, bypassed, project)
    expect(voices(engine)).toBe(1)
    render(engine, BEAT * 2)
    expect(voices(engine)).toBe(1)
    off(engine, trackId, 'a')
    render(engine, BEAT * 4)
    expect(voices(engine)).toBe(0)
    expect(cancels).not.toHaveBeenCalled()
  })

  it.each(effects)('%s: switched off and on again under a held key, the key then released: no stray note, and the next press plays', (type, params, wires, made) => {
    const { project, trackId } = projectWith(branched(type, params, wires))
    const { engine } = engineFor(project)
    on(engine, trackId, 'a', 60)
    render(engine, BEAT + 2000)
    const offProject = editNotes(project, trackId, (graph) => setNodePower(graph, 'e', 'off'))
    apply(engine, project, offProject)
    render(engine, 1000)
    apply(engine, offProject, project)
    render(engine, BEAT)
    expect(voices(engine)).toBe(1)
    off(engine, trackId, 'a')
    render(engine, BEAT * 4)
    expect(voices(engine)).toBe(0)
    on(engine, trackId, 'b', 60)
    render(engine, BEAT + 2000)
    expect(voices(engine)).toBe(made + 1)
  })
})

describe('a note module switched at the instrument', () => {
  /** A module of a chord into an echo: one notes input (the chord's) and one output (the echo's), its default pair. */
  const layer: ModuleDefinition = {
    id: 'layer',
    name: 'Layer',
    patch: noteGraphFrom([{ id: 'ch', type: 'chord', params: { chord: 2 } }, { id: 'ec', type: 'echo', params: { time: 1, repeats: 3, decay: 1 } }], ['ch.out>ec.in']),
    inputs: [{ id: 'in', label: 'In', inner: { node: 'ch', port: 'in' } }],
    outputs: [{ id: 'out', label: 'Out', inner: { node: 'ec', port: 'out' } }],
    knobs: [],
  }
  const graph: Patch = (() => {
    const plain = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'transpose', params: { semitones: 24 } }, { id: 'o', type: 'noteOut' }], ['c.out>t.in', 't.out>o.in'])
    const use = { ...createModuleUse(layer, 0, 0), id: 'u' }
    return {
      nodes: [...plain.nodes, use],
      connections: [...plain.connections, { id: 'w1', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'w2', from: { node: 'u', port: 'out' }, to: { node: 'o', port: 'in' } }],
    }
  })()

  it('engineNoteGraph carries the use as a scope with its pair, and its switch as a value', () => {
    const played = engineNoteGraph(setNodePower(graph, 'u', 'bypass'), [layer])
    expect(played.uses).toEqual([{ id: 'u', active: 0, whenInactive: 'bypass', outputs: [{ inner: { node: 'u/ec', port: 'out' }, paired: [{ node: 'u/ch', port: 'in' }] }] }])
    expect(engineNoteGraph(graph, [layer]).uses).toEqual([{ id: 'u', active: 1, outputs: [{ inner: { node: 'u/ec', port: 'out' }, paired: [{ node: 'u/ch', port: 'in' }] }] }])
  })

  it.each(['off', 'bypass'] as const)('%s under a held key with its echoes pending: no note left, the other branch on, no cancel; bypassed, a new press passes, released when it comes back on', (power) => {
    const { project, trackId } = projectWith(graph, [layer])
    const { engine, cancels } = engineFor(project)
    on(engine, trackId, 'a', 60)
    render(engine, BEAT + 2000)
    // Three chord notes and the second repeat of each, and the branch.
    expect(voices(engine)).toBe(7)
    const switched = editNotes(project, trackId, (patch) => setNodePower(patch, 'u', power))
    expect(diffProject(project, switched, false).map((command) => command.type)).toEqual(['track/setNoteGraph'])
    apply(engine, project, switched)
    expect(voices(engine)).toBe(1)
    expect(heldOwners(engine, trackId)).toBe(1)
    render(engine, BEAT * 2)
    expect(voices(engine)).toBe(1)
    on(engine, trackId, 'b', 62)
    expect(voices(engine)).toBe(power === 'bypass' ? 3 : 2)
    apply(engine, switched, project)
    expect(voices(engine)).toBe(2)
    off(engine, trackId, 'a')
    off(engine, trackId, 'b')
    render(engine, BEAT * 4)
    expect(voices(engine)).toBe(0)
    expect(heldOwners(engine, trackId)).toBe(0)
    expect(cancels).not.toHaveBeenCalled()
  })

  it('a use\'s switch set live on its flat id releases what its members made', () => {
    const { project, trackId } = projectWith(graph, [layer])
    const { engine } = engineFor(project)
    on(engine, trackId, 'a', 60)
    expect(voices(engine)).toBe(4)
    engine.apply({ type: 'track/setParam', graph: 'notes', trackId, nodeId: 'u', paramId: 'active', value: 0 })
    expect(voices(engine)).toBe(1)
    off(engine, trackId, 'a')
    render(engine, BEAT * 4)
    expect(voices(engine)).toBe(0)
  })
})

describe('the note graph a track sends', () => {
  it('a note effect\'s `active` and `whenInactive` are values of the graph it sends: no rebuild', () => {
    const { project, trackId } = projectWith(branched('chord', { chord: 2 }, ['e.out>o.in']))
    const switched = editNotes(project, trackId, (graph) => setNodePower(graph, 'e', 'bypass'))
    const commands = diffProject(project, switched, false)
    expect(commands.map((command) => command.type)).toEqual(['track/setNoteGraph'])
    const sent = commands[0]!
    const node = sent.type === 'track/setNoteGraph' ? sent.graph.nodes.find((candidate) => candidate.id === 'e') : undefined
    expect([node?.params.active, node?.whenInactive]).toEqual([0, 'bypass'])
    expect((switched.tracks[0] as InstrumentTrack).noteGraph).not.toBe((project.tracks[0] as InstrumentTrack).noteGraph)
  })
})

describe('a note effect\'s switch bound to a helper', () => {
  it('is live through the note controls: the helper turned off releases what the effect made at the range\'s start, with no new graph and nothing struck again', () => {
    const empty = createEmptyProject()
    const track = empty.tracks[0] as InstrumentTrack
    const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: track.id }, domain: 'notes' as const, path: [], nodeId: 'v', nodeType: 'control', paramId: 'value' }
    const noteGraph = noteGraphFrom(
      [{ id: 'in', type: 'clipNotes' }, { id: 'v', type: 'control', params: { value: 1 } }, { id: 'e', type: 'chord', params: { chord: 2 } }, { id: 'out', type: 'noteOut' }],
      ['in.out>e.in', 'e.out>out.in', 'v.out>e.param:active'],
    )
    // A lane on the helper, disabled, so the track keeps its note controls; the override below moves the helper.
    const clip = { ...createClip('controls', 4, []), automation: [{ id: 'lane', target, enabled: false, points: [{ id: 'a', beat: 0, value: 1, interpolation: 'hold' as const }] }] }
    const engine = new Engine(RATE)
    for (const command of diffProject(null, { ...empty, tracks: [{ ...track, noteGraph, clips: [clip] }] })) engine.apply(command)
    const runtime = (engine as unknown as { tracks: Map<string, { apply(events: NoteEvents, row: number): void }> }).tracks.get(track.id)!
    const notes: NoteEvent[] = []
    const run = runtime.apply.bind(runtime)
    vi.spyOn(runtime, 'apply').mockImplementation((events, row) => {
      notes.push(events.eventAt(row))
      run(events, row)
    })
    const sent = vi.spyOn(engine, 'apply')
    const frames = (count: number) => engine.render(new Float32Array(count), new Float32Array(count))
    frames(1)
    engine.apply({ type: 'track/noteOn', trackId: track.id, note: address('held'), pitch: 60, velocity: 1 })
    frames(128)
    expect(notes.filter((event) => event.kind === 'noteOn').map((event) => (event as { pitch: number }).pitch)).toEqual([60, 64, 67])
    engine.apply({ type: 'automation/overrides', values: [{ target, value: 0 }] })
    frames(128)
    expect(notes.filter((event) => event.kind === 'noteOff').map((event) => (event as { pitch: number }).pitch)).toEqual([60, 64, 67])
    engine.apply({ type: 'automation/overrides', values: [{ target, value: 1 }] })
    frames(256)
    engine.apply({ type: 'track/noteOff', trackId: track.id, note: address('held') })
    frames(256)
    // On again: the held key was not struck again, and its release ends nothing more.
    expect(notes.map((event) => event.kind)).toEqual(['noteOn', 'noteOn', 'noteOn', 'noteOff', 'noteOff', 'noteOff'])
    expect(sent.mock.calls.some(([command]) => command.type === 'track/setNoteGraph')).toBe(false)
  })
})

describe('a whole note graph grouped into a module', () => {
  // Its clip notes straight to its sink and through a chord to it; no ports.
  const whole: ModuleDefinition = {
    id: 'whole',
    name: 'Whole',
    patch: noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'ch', type: 'chord', params: { chord: 1 } }, { id: 'o', type: 'noteOut' }], ['c.out>ch.in', 'ch.out>o.in', 'c.out>o.in']),
    inputs: [],
    outputs: [],
    knobs: [],
  }
  const graph: Patch = { nodes: [{ ...createModuleUse(whole, 0, 0), id: 'u' }], connections: [] }

  it('switched off under a held key is silent, its source\'s notes released at the sink; on again nothing is struck again, and the next press plays', () => {
    const { project, trackId } = projectWith(graph, [whole])
    const { engine, cancels } = engineFor(project)
    on(engine, trackId, 'a', 60)
    // The key and the chord's two notes.
    expect(voices(engine)).toBe(3)
    const switched = editNotes(project, trackId, (patch) => setNodePower(patch, 'u', 'off'))
    apply(engine, project, switched)
    expect(voices(engine)).toBe(0)
    on(engine, trackId, 'b', 62)
    expect(voices(engine)).toBe(0)
    apply(engine, switched, project)
    render(engine, BEAT)
    expect(voices(engine)).toBe(0)
    off(engine, trackId, 'a')
    off(engine, trackId, 'b')
    render(engine, BEAT)
    expect(voices(engine)).toBe(0)
    on(engine, trackId, 'c', 64)
    expect(voices(engine)).toBe(3)
    expect(cancels).not.toHaveBeenCalled()
  })
})

describe('a note module\'s switch bound to a helper', () => {
  it('is live through the note controls as a node\'s is: the helper turned off releases what the use\'s members made, with no new graph', () => {
    const tone: ModuleDefinition = {
      id: 'tone',
      name: 'Tone',
      patch: noteGraphFrom([{ id: 'ch', type: 'chord', params: { chord: 2 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'ch', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'ch', port: 'out' } }],
      knobs: [],
    }
    const empty = createEmptyProject()
    const track = empty.tracks[0] as InstrumentTrack
    const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: track.id }, domain: 'notes' as const, path: [], nodeId: 'v', nodeType: 'control', paramId: 'value' }
    const plain = noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'v', type: 'control', params: { value: 1 } }, { id: 'out', type: 'noteOut' }], [])
    const noteGraph: Patch = {
      nodes: [...plain.nodes, { ...createModuleUse(tone, 0, 0), id: 'u' }],
      connections: [
        { id: 'w1', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } },
        { id: 'w2', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } },
        { id: 'w3', from: { node: 'v', port: 'out' }, to: { node: 'u', port: 'param:active' } },
      ],
    }
    const clip = { ...createClip('controls', 4, []), automation: [{ id: 'lane', target, enabled: false, points: [{ id: 'a', beat: 0, value: 1, interpolation: 'hold' as const }] }] }
    const engine = new Engine(RATE)
    for (const command of diffProject(null, { ...empty, modules: [tone], tracks: [{ ...track, noteGraph, clips: [clip] }] })) engine.apply(command)
    const runtime = (engine as unknown as { tracks: Map<string, { apply(events: NoteEvents, row: number): void }> }).tracks.get(track.id)!
    const notes: NoteEvent[] = []
    const run = runtime.apply.bind(runtime)
    vi.spyOn(runtime, 'apply').mockImplementation((events, row) => {
      notes.push(events.eventAt(row))
      run(events, row)
    })
    const sent = vi.spyOn(engine, 'apply')
    const frames = (count: number) => engine.render(new Float32Array(count), new Float32Array(count))
    frames(1)
    engine.apply({ type: 'track/noteOn', trackId: track.id, note: address('held'), pitch: 60, velocity: 1 })
    frames(128)
    expect(notes.filter((event) => event.kind === 'noteOn').map((event) => (event as { pitch: number }).pitch)).toEqual([60, 64, 67])
    engine.apply({ type: 'automation/overrides', values: [{ target, value: 0 }] })
    frames(128)
    expect(notes.filter((event) => event.kind === 'noteOff').map((event) => (event as { pitch: number }).pitch)).toEqual([60, 64, 67])
    engine.apply({ type: 'automation/overrides', values: [{ target, value: 1 }] })
    frames(256)
    engine.apply({ type: 'track/noteOff', trackId: track.id, note: address('held') })
    frames(256)
    expect(notes.map((event) => event.kind)).toEqual(['noteOn', 'noteOn', 'noteOn', 'noteOff', 'noteOff', 'noteOff'])
    expect(sent.mock.calls.some(([command]) => command.type === 'track/setNoteGraph')).toBe(false)
  })
})

describe('a note module of a chord and a Note out, with a dry wire from the clip notes to that Note out', () => {
  // Its `in` the chord's, its `dry` the Note out's: grouped from a graph that kept a dry wire to the instrument.
  const grouped: ModuleDefinition = {
    id: 'grouped',
    name: 'Grouped',
    patch: noteGraphFrom([{ id: 'ch', type: 'chord', params: { chord: 1 } }, { id: 'o', type: 'noteOut' }], ['ch.out>o.in']),
    inputs: [{ id: 'in', label: 'In', inner: { node: 'ch', port: 'in' } }, { id: 'dry', label: 'Dry', inner: { node: 'o', port: 'in' } }],
    outputs: [],
    knobs: [],
  }
  const graph: Patch = (() => {
    const plain = noteGraphFrom([{ id: 'c', type: 'clipNotes' }], [])
    return {
      nodes: [...plain.nodes, { ...createModuleUse(grouped, 0, 0), id: 'u' }],
      connections: [{ id: 'w1', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'w2', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'dry' } }],
    }
  })()

  it.each(['off', 'bypass'] as const)('%s: silent, the dry note too; back on, nothing struck again, and the next press plays', (power) => {
    const { project, trackId } = projectWith(graph, [grouped])
    const { engine } = engineFor(project)
    on(engine, trackId, 'a', 60)
    // The dry note and the chord's two.
    expect(voices(engine)).toBe(3)
    const switched = editNotes(project, trackId, (patch) => setNodePower(patch, 'u', power))
    apply(engine, project, switched)
    expect(voices(engine)).toBe(0)
    expect(heldOwners(engine, trackId)).toBe(0)
    on(engine, trackId, 'b', 62)
    expect(voices(engine)).toBe(0)
    apply(engine, switched, project)
    render(engine, BEAT)
    expect(voices(engine)).toBe(0)
    off(engine, trackId, 'a')
    off(engine, trackId, 'b')
    render(engine, BEAT)
    expect(heldOwners(engine, trackId)).toBe(0)
    on(engine, trackId, 'c', 64)
    expect(voices(engine)).toBe(3)
  })
})
