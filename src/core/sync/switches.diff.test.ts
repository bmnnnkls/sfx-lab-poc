import { describe, expect, it } from 'vitest'
import { editControlBase } from '../control'
import { Engine } from '../engine'
import { NoteGraph } from '../notefx'
import { type ModuleDefinition, type Patch, createDefaultFxGraph, createModuleUse, createNode, engineNoteGraph, noteGraphFrom, setNodeParam, setNodePower, setNodeWhenInactive } from '../patch'
import { NoteEvents } from '../session'
import { type InstrumentTrack, type Project, createEmptyProject, defaultVoiceSettings, editPatchAt, setTrackPatch } from '../project'
import { diffProject } from './diff-project'

/*
 * The switch in the engine's commands (I4b step 1): `whenInactive` is structure, `active` a value on the flat id (a node's and a
 * use's), and a note effect's bypass bridged to the note graph's own `bypassed` by `engineNoteGraph` until step 5.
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
    // A use's `whenInactive` is not in the flat graph, which is all the engine has until I4b step 4.
    expect(diffProject(project, setTrackPatch(project, trackId, setNodeWhenInactive(patchOf(project), 'u', 'bypass')), false)).toEqual([])
  })

  it('the engine leaves a set on a use\'s flat id alone (until I4b step 4), and a set of a node\'s switch switches it from the next block', () => {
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

describe('a note effect\'s bypass, bridged to the note graph until I4b step 5', () => {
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

  it('bypassed in the patcher, it passes its notes on unchanged; off without bypass, or on, it does what it did', () => {
    expect(engineNoteGraph(graph({ active: 0, whenInactive: 'bypass' }), []).nodes.find((node) => node.id === 't')!.bypassed).toBe(true)
    expect(pitches(graph({ active: 0, whenInactive: 'bypass' }))).toEqual([60])
    for (const transpose of [{}, { active: 1, whenInactive: 'bypass' as const }, { active: 0 }]) {
      expect(engineNoteGraph(graph(transpose), []).nodes.find((node) => node.id === 't')).not.toHaveProperty('bypassed')
      expect(pitches(graph(transpose))).toEqual([67])
    }
  })

  it('its toggle is a `track/setNoteGraph` that restarts the graph, as before', () => {
    const empty = createEmptyProject()
    const trackId = empty.tracks[0]!.id
    const on = editPatchAt(empty, { trackId, graph: 'notes' }, () => graph({ whenInactive: 'bypass' }))
    const off = editPatchAt(on, { trackId, graph: 'notes' }, (patch) => setNodePower(patch, 't', 'bypass'))
    const commands = diffProject(on, off, false)
    expect(commands.map((command) => command.type)).toEqual(['track/setNoteGraph'])
    const noteGraph = new NoteGraph()
    noteGraph.sync(engineNoteGraph((on.tracks[0] as InstrumentTrack).noteGraph, []))
    const sent = commands[0]!
    expect(sent.type === 'track/setNoteGraph' && noteGraph.sync(sent.graph)).toBe(true)
    // Back on: restarted again.
    const back = diffProject(off, on, false)[0]!
    expect(back.type === 'track/setNoteGraph' && noteGraph.sync(back.graph)).toBe(true)
  })

  it('a note effect with two outputs is not bridged (the note graph bypasses only one in, one out), and a switched node outside notes is untouched', () => {
    const split = noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 's', type: 'rangeSplit', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'o', type: 'noteOut' }], ['c.out>s.in', 's.low>o.in'])
    expect(engineNoteGraph(split, []).nodes.find((node) => node.id === 's')).not.toHaveProperty('bypassed')
    const plain = graph({})
    expect(engineNoteGraph(plain, [])).toBe(plain)
  })
})
