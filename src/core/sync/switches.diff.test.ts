import { describe, expect, it } from 'vitest'
import { editControlBase } from '../control'
import { Engine } from '../engine'
import { NoteGraph } from '../notefx'
import { type ModuleDefinition, type Patch, createDefaultFxGraph, createModuleUse, createNode, engineNoteGraph, flattenScopes, noteGraphFrom, setNodeParam, setNodePower, setNodeWhenInactive } from '../patch'
import { NoteEvents } from '../session'
import { type InstrumentTrack, type Project, createEmptyProject, defaultVoiceSettings, editPatchAt, setTrackPatch } from '../project'
import { diffProject } from './diff-project'

/*
 * The switch in the engine's commands (I4b step 1): `whenInactive` is structure, `active` a value on the flat id (a node's and a
 * use's); in the note graph both are values (step 5), which the graph reads itself.
 */

const inner: ModuleDefinition = {
  id: 'inner', name: 'Tone', patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'f' }], connections: [] },
  inputs: [{ id: 'f:in', label: 'In', inner: { node: 'f', port: 'in' } }], outputs: [{ id: 'f:out', label: 'Out', inner: { node: 'f', port: 'out' } }], knobs: [],
}
const outer: ModuleDefinition = {
  id: 'outer', name: 'Layer', patch: { nodes: [{ ...createModuleUse(inner, 0, 0), id: 'tone' }], connections: [] }, inputs: [], outputs: [], knobs: [],
}

const setup = () => {
  const empty = createEmptyProject()
  const trackId = empty.tracks[0]!.id
  const patch: Patch = { nodes: [{ ...createNode('filter', 0, 0), id: 'flt' }, { ...createModuleUse(inner, 0, 0), id: 'u' }, { ...createModuleUse(outer, 0, 0), id: 'a' }], connections: [] }
  const project = editPatchAt({ ...empty, modules: [inner, outer] }, { trackId }, () => patch)
  return { project, trackId }
}
const patchOf = (project: Project) => (project.tracks[0] as InstrumentTrack).patch

describe('the switch in the diff', () => {
  it('a `whenInactive` edit is structural: the graph is sent again', () => {
    const { project, trackId } = setup()
    const bypassed = setTrackPatch(project, trackId, setNodeWhenInactive(patchOf(project), 'flt', 'bypass'))
    expect(diffProject(project, bypassed, false).map((command) => command.type)).toEqual(['track/setPatch'])
    const fx = editPatchAt(project, { trackId, graph: 'fx' }, (graph) => ({ ...graph, nodes: [...graph.nodes, { ...createNode('reverb', 0, 0), id: 'rev' }] }))
    expect(diffProject(fx, editPatchAt(fx, { trackId, graph: 'fx' }, (graph) => setNodeWhenInactive(graph, 'rev', 'bypass')), false).map((command) => command.type)).toEqual(['track/setFx'])
  })

  it('an `active` edit is a `track/setParam` on the node, inside a module on its flat id', () => {
    const { project, trackId } = setup()
    const off = setTrackPatch(project, trackId, setNodeParam(patchOf(project), 'flt', 'active', 0))
    expect(diffProject(project, off, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'flt', paramId: 'active', value: 0 }])
    const owner = { kind: 'track' as const, trackId }
    const innerOff = editControlBase(project, { kind: 'graph', owner, domain: 'patch', path: [{ nodeId: 'u', moduleId: 'inner' }], nodeId: 'f', nodeType: 'filter', paramId: 'active' }, 0).project
    expect(diffProject(project, innerOff, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u/f', paramId: 'active', value: 0 }])
  })

  it('a switch that stops being stored (an undo, a recall) is sent as on, on a node and on a use', () => {
    const { project, trackId } = setup()
    const off = setTrackPatch(project, trackId, setNodePower(setNodePower(patchOf(project), 'flt', 'off'), 'u', 'off'))
    expect(diffProject(project, off, false)).toEqual([
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'flt', paramId: 'active', value: 0 },
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u', paramId: 'active', value: 0 },
    ])
    expect(diffProject(off, project, false)).toEqual([
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'flt', paramId: 'active', value: 1 },
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u', paramId: 'active', value: 1 },
    ])
    // A switch stored on and then not stored changes nothing the engine holds.
    const on = setTrackPatch(project, trackId, setNodePower(setNodePower(patchOf(project), 'flt', 'on'), 'u', 'on'))
    expect(diffProject(on, project, false)).toEqual([])
    // Inside a module: the inner node's switch stored off in the definition, then not.
    const innerOff = { ...project, modules: project.modules.map((module) => (module.id === 'inner' ? { ...module, patch: setNodeParam(module.patch, 'f', 'active', 0) } : module)) }
    expect(diffProject(innerOff, project, false)).toEqual([
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u/f', paramId: 'active', value: 1 },
      { type: 'track/setParam', graph: 'patch', trackId, nodeId: 'a/tone/f', paramId: 'active', value: 1 },
    ])
  })

  it('a use\'s `active` edit is a `track/setParam` on the use\'s flat id, at the root and inside another use', () => {
    const { project, trackId } = setup()
    const off = setTrackPatch(project, trackId, setNodePower(patchOf(project), 'u', 'off'))
    expect(diffProject(project, off, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u', paramId: 'active', value: 0 }])
    // The inner use's switch stored in the outer definition: every use of the outer module has it.
    const nested = { ...project, modules: project.modules.map((module) => (module.id === 'outer' ? { ...module, patch: setNodeParam(module.patch, 'tone', 'active', 0) } : module)) }
    expect(diffProject(project, nested, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'a/tone', paramId: 'active', value: 0 }])
    // A use's `whenInactive` is in its scope, which the plan compiles (I4b step 4): structural, the graph sent again.
    expect(diffProject(project, setTrackPatch(project, trackId, setNodeWhenInactive(patchOf(project), 'u', 'bypass')), false).map((command) => command.type)).toEqual(['track/setPatch'])
  })

  it('the engine leaves a set on an id its graph has no use or node of alone, and a set of a node\'s switch switches it from the next block', () => {
    const render = (commands: (engine: Engine) => void): Float32Array => {
      const engine = new Engine(48000)
      const patch: Patch = noteGraphFrom(
        [{ id: 'o', type: 'oscillator', params: { waveform: 1 } }, { id: 'g', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
        ['o.out>g.in', 'g.out>out.in'],
      )
      engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'n', type: 'noteOut' }], ['c.out>n.in']), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(2) })
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 57, velocity: 1 })
      const out = new Float32Array(128 * 8), right = new Float32Array(128)
      for (let block = 0; block < 8; block++) {
        if (block === 3) commands(engine)
        engine.render(out.subarray(block * 128, block * 128 + 128), right)
      }
      return out
    }
    const plain = render(() => {})
    expect(Math.max(...plain.map(Math.abs))).toBeGreaterThan(0.01)
    expect(render((engine) => engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'layer', paramId: 'active', value: 0 }))).toEqual(plain)
    expect(render((engine) => engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'outer/layer', paramId: 'active', value: 0 }))).toEqual(plain)
    // Set before block 3, read at its end (I4b step 2): blocks 0 to 3 as they were, the fade over blocks 4 and 5, silence after.
    const switched = render((engine) => engine.apply({ type: 'track/setParam', graph: 'patch', trackId: 't', nodeId: 'g', paramId: 'active', value: 0 }))
    expect(switched.subarray(0, 4 * 128)).toEqual(plain.subarray(0, 4 * 128))
    expect(switched.subarray(4 * 128, 6 * 128)).not.toEqual(plain.subarray(4 * 128, 6 * 128))
    expect(switched.subarray(6 * 128).every((value) => value === 0)).toBe(true)
  })
})

describe('a note effect\'s switch in the note graph, a value (I4b step 5)', () => {
  const graph = (transpose: { readonly active?: number; readonly whenInactive?: 'bypass' }) =>
    noteGraphFrom(
      [{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'transpose', params: { semitones: 7, ...(transpose.active === undefined ? {} : { active: transpose.active }) }, ...(transpose.whenInactive ? { whenInactive: transpose.whenInactive } : {}) }, { id: 'o', type: 'noteOut' }],
      ['c.out>t.in', 't.out>o.in'],
    )
  const pitches = (patch: Patch) => {
    const noteGraph = new NoteGraph()
    noteGraph.sync(engineNoteGraph(patch, []))
    return noteGraph.process(NoteEvents.from([{ beat: 0, kind: 'noteOn', pitch: 60, velocity: 0.8 }]), 0, 4, new Map()).toArray().flatMap((event) => (event.kind === 'noteOn' ? [event.pitch] : []))
  }

  it('bypassed in the patcher, it passes its notes on unchanged; off, nothing; on, it does what it did; the graph carries the switch as it is', () => {
    const bypassed = engineNoteGraph(graph({ active: 0, whenInactive: 'bypass' }), []).nodes.find((node) => node.id === 't')!
    expect([bypassed.params.active, bypassed.whenInactive]).toEqual([0, 'bypass'])
    expect(bypassed).not.toHaveProperty('bypassed')
    expect(pitches(graph({ active: 0, whenInactive: 'bypass' }))).toEqual([60])
    expect(pitches(graph({ active: 0 }))).toEqual([])
    for (const transpose of [{}, { active: 1, whenInactive: 'bypass' as const }]) expect(pitches(graph(transpose))).toEqual([67])
  })

  it('its toggle is a `track/setNoteGraph` that keeps the graph (a value), into bypass and back, and out of it with its `whenInactive` alone', () => {
    const empty = createEmptyProject()
    const trackId = empty.tracks[0]!.id
    const on = editPatchAt(empty, { trackId, graph: 'notes' }, () => graph({ whenInactive: 'bypass' }))
    const off = editPatchAt(on, { trackId, graph: 'notes' }, (patch) => setNodePower(patch, 't', 'bypass'))
    const commands = diffProject(on, off, false)
    expect(commands.map((command) => command.type)).toEqual(['track/setNoteGraph'])
    const noteGraph = new NoteGraph()
    noteGraph.sync(engineNoteGraph((on.tracks[0] as InstrumentTrack).noteGraph, []))
    const sent = commands[0]!
    expect(sent.type === 'track/setNoteGraph' && noteGraph.sync(sent.graph)).toBe(false)
    const back = diffProject(off, on, false)[0]!
    expect(back.type === 'track/setNoteGraph' && noteGraph.sync(back.graph)).toBe(false)
    // Off without bypass, from bypass: only `whenInactive` changes, and the graph is sent, as a value.
    const plainOff = editPatchAt(off, { trackId, graph: 'notes' }, (patch) => setNodePower(patch, 't', 'off'))
    const toOff = diffProject(off, plainOff, false)
    expect(toOff.map((command) => command.type)).toEqual(['track/setNoteGraph'])
    expect(toOff[0]!.type === 'track/setNoteGraph' && noteGraph.sync(toOff[0]!.graph)).toBe(false)
  })

  it('a note effect with two outputs has no pair, so bypass is off there; a graph without a use is the graph itself', () => {
    const split = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 's', type: 'rangeSplit', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'o', type: 'noteOut' }], ['c.out>s.in', 's.inside>o.in', 's.outside>o.in'])
    const noteGraph = new NoteGraph()
    noteGraph.sync(engineNoteGraph(split, []))
    expect(noteGraph.process(NoteEvents.from([{ beat: 0, kind: 'noteOn', pitch: 60, velocity: 0.8 }]), 0, 4, new Map()).toArray()).toEqual([])
    const plain = graph({})
    expect(engineNoteGraph(plain, [])).toBe(plain)
  })
})

describe('a use\'s switch reaches the engine on its flat id (I4b step 4)', () => {
  it('a nested use\'s `active` stored as a control value is a `track/setParam` on its flat id, and a root use\'s too', () => {
    const { project, trackId } = setup()
    const owner = { kind: 'track' as const, trackId }
    const nested = { kind: 'graph' as const, owner, domain: 'patch' as const, path: [{ nodeId: 'a', moduleId: 'outer' }], nodeId: 'tone', nodeType: 'module', paramId: 'active' }
    const valued = { ...project, controlValues: [{ target: nested, value: 0 }] }
    expect(diffProject(project, valued, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'a/tone', paramId: 'active', value: 0 }])
    const root = { ...nested, path: [], nodeId: 'u' }
    expect(diffProject(project, { ...project, controlValues: [{ target: root, value: 0 }] }, false)).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u', paramId: 'active', value: 0 }])
    // With a value on a node inside a use too (which flattens the graph), the use's switch still goes as a value, not a new graph.
    const knob = { kind: 'graph' as const, owner, domain: 'patch' as const, path: [{ nodeId: 'u', moduleId: 'inner' }], nodeId: 'f', nodeType: 'filter', paramId: 'cutoff' }
    const both = { ...project, controlValues: [{ target: knob, value: 500 }, { target: nested, value: 0 }] }
    expect(diffProject(project, both, false).map((command) => command.type)).toEqual(['track/setParam', 'track/setParam'])
  })

  it('an engine of plans switches a use by the command on its flat id: silent after its fade, and back', () => {
    const tone: ModuleDefinition = {
      id: 'tone', name: 'Tone', patch: noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'o', type: 'oscillator', params: { waveform: 1 } }], ['note.pitch>o.param:pitch']), inputs: [], outputs: [{ id: 'out', label: 'Out', inner: { node: 'o', port: 'out' } }], knobs: [],
    }
    const empty = createEmptyProject()
    const trackId = empty.tracks[0]!.id
    const patch: Patch = { nodes: [{ ...createModuleUse(tone, 0, 0), id: 'u' }, { ...createNode('output', 0, 0), id: 'out' }], connections: [{ id: 'w', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }] }
    const project = editPatchAt({ ...empty, modules: [tone] }, { trackId }, () => patch)
    const engine = new Engine(48000, { strict: true })
    for (const command of diffProject(null, project, false, { sampleRate: 48000 })) engine.apply(command)
    engine.apply({ type: 'track/audition', trackId, pitch: 57, velocity: 1 })
    const left = new Float32Array(128), right = new Float32Array(128)
    const block = (): number => {
      engine.render(left, right)
      return Math.max(...left.map(Math.abs))
    }
    for (let b = 0; b < 4; b++) block()
    expect(block()).toBeGreaterThan(0.01)
    const off = setTrackPatch(project, trackId, setNodePower(patchOf(project), 'u', 'off'))
    const commands = diffProject(project, off, false, { sampleRate: 48000 })
    expect(commands).toEqual([{ type: 'track/setParam', graph: 'patch', trackId, nodeId: 'u', paramId: 'active', value: 0 }])
    for (const command of commands) engine.apply(command)
    // Read at this block's end, faded over the next two: silent from then.
    for (let b = 0; b < 3; b++) block()
    expect(block()).toBe(0)
    for (const command of diffProject(off, project, false, { sampleRate: 48000 })) engine.apply(command)
    for (let b = 0; b < 3; b++) block()
    expect(block()).toBeGreaterThan(0.01)
  })
})

describe('a Send inside a use (I4b step 4)', () => {
  /** What reaches the master through a return from a Send inside a use of the insert graph, the use switched off at block 20. */
  const sent = (withPoint: boolean): Float32Array => {
    const sender: ModuleDefinition = {
      id: 'sender', name: 'Sender', patch: noteGraphFrom([{ id: 'g', type: 'gain', params: { gain: 1 } }, { id: 's', type: 'send', params: { amount: 1 }, trackId: 'r' }], ['g.out>s.in']),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'g', port: 'in' } }], outputs: [], knobs: [],
    }
    const fx: Patch = { nodes: [{ ...createNode('trackIn', 0, 0), id: 'in' }, { ...createModuleUse(sender, 0, 0), id: 'u' }, { ...createNode('trackOut', 0, 0), id: 'out' }], connections: [{ id: 'w', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } }] }
    const scoped = flattenScopes(fx, [sender])
    const engine = new Engine(48000)
    const patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'o', type: 'oscillator', params: { waveform: 0 } }, { id: 'out', type: 'output' }], ['note.pitch>o.param:pitch', 'o.out>out.in'])
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: noteGraphFrom([{ id: 'in', type: 'returnIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), volume: 1 })
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'n', type: 'noteOut' }], ['c.out>n.in']), fx: scoped.patch, ...(withPoint ? { fxScopes: scoped.scopes } : {}), clips: [], volume: 1, voices: defaultVoiceSettings(2) })
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 45, velocity: 1 })
    const out = new Float32Array(60 * 128), right = new Float32Array(128)
    for (let b = 0; b < 60; b++) {
      if (b === 20) engine.apply({ type: 'track/setParam', graph: 'fx', trackId: 't', nodeId: 'u', paramId: 'active', value: 0 })
      engine.render(out.subarray(b * 128, b * 128 + 128), right)
    }
    return out
  }
  const largest = (out: Float32Array, from: number): number => {
    let d = 0
    for (let n = from; n < out.length; n++) d = Math.max(d, Math.abs((out[n] as number) - 2 * (out[n - 1] as number) + (out[n - 2] as number)))
    return 20 * Math.log10(d)
  }

  it('what it sends fades out with the use and stops: no step at the fade\'s end', () => {
    const out = sent(true)
    // The 110 Hz tone's own second difference is about −61.6 dBFS at full scale; the step the Send left was its level.
    expect(largest(out, 10 * 128)).toBeLessThan(-60)
    expect(out.subarray(24 * 128).every((value) => value === 0)).toBe(true)
    expect(out.subarray(10 * 128, 20 * 128).some((value) => value !== 0)).toBe(true)
  })
})

describe('a note module\'s switch in the graph the diff sends (I4b step 5)', () => {
  /** A module of a chord: one notes input and one output, its default pair. */
  const chordModule: ModuleDefinition = {
    id: 'chords', name: 'Chords', patch: noteGraphFrom([{ id: 'ch', type: 'chord', params: { chord: 2 } }], []),
    inputs: [{ id: 'in', label: 'In', inner: { node: 'ch', port: 'in' } }], outputs: [{ id: 'out', label: 'Out', inner: { node: 'ch', port: 'out' } }], knobs: [],
  }
  /** The graph `noteGraph` of a project's first track as the diff first sends it (`track/add`). */
  const sent = (noteGraph: Patch, modules: ModuleDefinition[]) => {
    const empty = createEmptyProject()
    const trackId = empty.tracks[0]!.id
    const project = editPatchAt({ ...empty, modules }, { trackId, graph: 'notes' }, () => noteGraph)
    const add = diffProject(null, project, false).find((command) => command.type === 'track/add')!
    if (add.type !== 'track/add' || add.kind !== 'instrument') throw new Error('no instrument added')
    return add.noteGraph
  }
  const pitches = (graph: Patch) => {
    const noteGraph = new NoteGraph()
    noteGraph.sync(graph)
    return noteGraph.process(NoteEvents.from([{ beat: 0, kind: 'noteOn', pitch: 60, velocity: 0.8 }]), 0, 4, new Map()).toArray().flatMap((event) => (event.kind === 'noteOn' ? [event.pitch] : []))
  }
  /** Clip notes through a use of `module` to the sink, a helper `helper` wired into the use's switch. */
  const wired = (helper: { readonly type: string; readonly params?: Record<string, number> }, module: ModuleDefinition = chordModule): Patch => {
    const plain = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'h', ...helper }, { id: 'o', type: 'noteOut' }], [])
    return {
      nodes: [...plain.nodes, { ...createModuleUse(module, 0, 0), id: 'u' }],
      connections: [
        { id: 'w1', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'in' } },
        { id: 'w2', from: { node: 'u', port: 'out' }, to: { node: 'o', port: 'in' } },
        { id: 'w3', from: { node: 'h', port: 'out' }, to: { node: 'u', port: 'param:active' } },
      ],
    }
  }

  it('a use\'s socket bound to a constant helper is baked with no note lane: a control at 0 silences it, at 1 it plays; something that moves keeps the stored value', () => {
    const off = sent(wired({ type: 'control', params: { value: 0 } }), [chordModule])
    expect(off.uses?.[0]?.active).toBe(0)
    expect(pitches(off)).toEqual([])
    const on = sent(wired({ type: 'control', params: { value: 1 } }), [chordModule])
    expect(on.uses?.[0]?.active).toBe(1)
    expect(pitches(on)).toEqual([60, 64, 67])
    const moving = sent(wired({ type: 'lfo' }), [chordModule])
    expect(moving.uses?.[0]?.active).toBe(1)
  })

  it('an inner use\'s and an inner node\'s `active`, exposed as knobs of the outer note module, switch them', () => {
    // The outer module: a use of the chord module into a transpose an octave up, both switches exposed as knobs.
    const outer: ModuleDefinition = {
      id: 'outer',
      name: 'Outer',
      patch: {
        nodes: [{ ...createModuleUse(chordModule, 0, 0), id: 'iu' }, ...noteGraphFrom([{ id: 't', type: 'transpose', params: { semitones: 12 } }], []).nodes],
        connections: [{ id: 'iw', from: { node: 'iu', port: 'out' }, to: { node: 't', port: 'in' } }],
      },
      inputs: [{ id: 'in', label: 'In', inner: { node: 'iu', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 't', port: 'out' } }],
      knobs: [{ id: 'iu:active', label: 'Chords', node: 'iu', param: 'active' }, { id: 't:active', label: 'Octave', node: 't', param: 'active' }],
    }
    const graph = (params: Record<string, number>): Patch => {
      const plain = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 'o', type: 'noteOut' }], [])
      return {
        nodes: [...plain.nodes, { ...createModuleUse(outer, 0, 0), id: 'u', params }],
        connections: [{ id: 'w1', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'w2', from: { node: 'u', port: 'out' }, to: { node: 'o', port: 'in' } }],
      }
    }
    const modules = [chordModule, outer]
    expect(pitches(sent(graph({}), modules))).toEqual([72, 76, 79])
    // The inner use off: nothing reaches the transpose.
    const innerOff = sent(graph({ 'iu:active': 0 }), modules)
    expect(innerOff.uses?.find((use) => use.id === 'u/iu')?.active).toBe(0)
    expect(pitches(innerOff)).toEqual([])
    // The inner transpose off: nothing leaves.
    expect(pitches(sent(graph({ 't:active': 0 }), modules))).toEqual([])
  })
})
