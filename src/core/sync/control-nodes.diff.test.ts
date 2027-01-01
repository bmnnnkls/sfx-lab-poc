import { describe, expect, it } from 'vitest'
import { BUILD_UNITS_PER_BLOCK, Engine, type EngineCommand } from '../engine'
import { type ModuleDefinition, type Patch, type RoutePolarity, addNode, connect, createModuleUse, createNode, flattenPatch, groupIntoModule, moveNode, movePanelControl, noteGraphFrom, resizePanelControl, setNodeName, setNodeParam, setPanelShow } from '../patch'
import { type InstrumentTrack, type Project, createEmptyProject, editPatchAt, groupNodesAsModule, setTrackPatch } from '../project'
import { createDemoProject } from '../examples'
import { diffProject } from './diff-project'

const project = createDemoProject()
const track = project.tracks[0] as InstrumentTrack
const filter = track.patch.nodes.find((node) => node.type === 'filter')!

/** The demo track with a Control wired into the filter's resonance socket. */
const withControl = () => {
  const control = { ...createNode('control', 0, 0), id: 'knob' }
  let patch = addNode(track.patch, control)
  patch = connect(patch, { node: control.id, port: 'out' }, { node: filter.id, port: 'param:res' })
  return { control, project: setTrackPatch(project, track.id, patch) }
}

describe('control nodes and the engine commands', () => {
  it('wiring a control into a socket changes the structure: the patch is rebuilt once', () => {
    const { project: next } = withControl()
    expect(diffProject(project, next).map((command) => command.type)).toEqual(['track/setPatch'])
  })

  it('turning the knob afterwards is one track/setParam on the control node and nothing else', () => {
    const { control, project: wired } = withControl()
    const track2 = wired.tracks[0] as InstrumentTrack
    const turned = setTrackPatch(wired, track.id, setNodeParam(track2.patch, control.id, 'value', 0.9))
    expect(diffProject(wired, turned)).toEqual([
      { type: 'track/setParam', graph: 'patch', trackId: track.id, nodeId: control.id, paramId: 'value', value: 0.9 },
    ])
  })

  it('editing the stored value of the driven parameter is still just a setParam (the engine ignores it while the wire is there)', () => {
    const { project: wired } = withControl()
    const track2 = wired.tracks[0] as InstrumentTrack
    const edited = setTrackPatch(wired, track.id, setNodeParam(track2.patch, filter.id, 'res', 0.9))
    expect(diffProject(wired, edited)).toEqual([
      { type: 'track/setParam', graph: 'patch', trackId: track.id, nodeId: filter.id, paramId: 'res', value: 0.9 },
    ])
  })

  it('a node name is not sound: renaming sends nothing', () => {
    const named = setTrackPatch(project, track.id, setNodeName(track.patch, filter.id, 'Bright'))
    expect(named).not.toBe(project)
    expect(diffProject(project, named)).toEqual([])
  })

  it('where a control sits on the front panel is not sound: hiding, resizing and reordering send nothing', () => {
    const { control, project: wired } = withControl()
    const track2 = wired.tracks[0] as InstrumentTrack
    const hidden = setTrackPatch(wired, track.id, setPanelShow(track2.patch, [], control.id, false))
    expect(hidden).not.toBe(wired)
    expect(diffProject(wired, hidden)).toEqual([])
    const sized = setTrackPatch(hidden, track.id, resizePanelControl((hidden.tracks[0] as InstrumentTrack).patch, [], control.id, 'L'))
    expect(diffProject(hidden, sized)).toEqual([])
    const moved = setTrackPatch(sized, track.id, movePanelControl((sized.tracks[0] as InstrumentTrack).patch, [], control.id, 0))
    expect(diffProject(sized, moved)).toEqual([])
  })

  it('a control in the master graph and in an insert graph turns into master/setParam and track/setParam', () => {
    const fxNode = { ...createNode('control', 0, 0), id: 'k' }
    const inFx = editPatchAt(project, { trackId: track.id, graph: 'fx' }, (fx) => addNode(fx, fxNode))
    const onMaster = editPatchAt(project, { master: true }, (fx) => addNode(fx, fxNode))
    const turnFx = editPatchAt(inFx, { trackId: track.id, graph: 'fx' }, (fx) => setNodeParam(fx, 'k', 'value', 0.2))
    const turnMaster = editPatchAt(onMaster, { master: true }, (fx) => setNodeParam(fx, 'k', 'value', 0.2))
    expect(diffProject(inFx, turnFx)).toEqual([{ type: 'track/setParam', graph: 'fx', trackId: track.id, nodeId: 'k', paramId: 'value', value: 0.2 }])
    expect(diffProject(onMaster, turnMaster)).toEqual([{ type: 'master/setParam', nodeId: 'k', paramId: 'value', value: 0.2 }])
  })
})

describe('controls in a note graph', () => {
  const graph = noteGraphFrom(
    [{ id: 'clip', type: 'clipNotes' }, { id: 't', type: 'transpose' }, { id: 'out', type: 'noteOut' }, { id: 'k', type: 'control', params: { value: 3, min: -24, max: 24 } }],
    ['clip.out>t.in', 't.out>out.in', 'k.out>t.param:semitones'],
  )
  const withGraph = { ...project, tracks: [{ ...track, noteGraph: graph }, ...project.tracks.slice(1)] }
  const turn = (value: number) => ({ ...withGraph, tracks: [{ ...(withGraph.tracks[0] as InstrumentTrack), noteGraph: setNodeParam(graph, 'k', 'value', value) }, ...withGraph.tracks.slice(1)] })

  it('the engine gets the note nodes with the control\'s value baked in, and no control nodes', () => {
    const added = diffProject(null, withGraph).find((c) => c.type === 'track/add' && c.trackId === track.id)
    const sent = (added as unknown as { noteGraph: { nodes: { id: string; params: Record<string, number> }[] } }).noteGraph
    expect(sent.nodes.map((n) => n.id).sort()).toEqual(['clip', 'out', 't'])
    expect(sent.nodes.find((n) => n.id === 't')!.params.semitones).toBe(3)
  })

  it('turning the control is one track/setNoteGraph with the new value', () => {
    const commands = diffProject(withGraph, turn(9))
    expect(commands.map((c) => c.type)).toEqual(['track/setNoteGraph'])
    expect((commands[0] as unknown as { graph: { nodes: { id: string; params: Record<string, number> }[] } }).graph.nodes.find((n) => n.id === 't')!.params.semitones).toBe(9)
  })

  it('a control that changes nothing the engine sees sends nothing (moving it on the canvas, naming it)', () => {
    const renamed = { ...withGraph, tracks: [{ ...(withGraph.tracks[0] as InstrumentTrack), noteGraph: setNodeName(moveNode(graph, 'k', 500, 500), 'k', 'Shift') }, ...withGraph.tracks.slice(1)] }
    expect(diffProject(withGraph, renamed)).toEqual([])
  })
})

describe('controls inside a module', () => {
  const inner = noteGraphFrom([{ id: 'f', type: 'filter' }, { id: 'k', type: 'control', params: { value: 440, min: 20, max: 20000 } }], ['k.out>f.param:cutoff'])
  const library = [{ id: 'm', name: 'Tone', patch: inner, inputs: [], outputs: [], knobs: [] }]
  const base = { ...createDemoProject(), modules: library }
  const withUse = editPatchAt(base, { master: true }, (fx) => addNode(fx, { ...createModuleUse(library[0]!, 0, 0), id: 'u' }))

  it('turning the use\'s own value is one master/setParam on the flattened control', () => {
    const turned = editPatchAt(withUse, { master: true }, (fx) => setNodeParam(fx, 'u', 'k:value', 5000))
    expect(diffProject(withUse, turned)).toEqual([{ type: 'master/setParam', nodeId: 'u/k', paramId: 'value', value: 5000 }])
  })

  it('turning the control inside the module itself moves a use that has not turned its own', () => {
    const edited = { ...withUse, modules: [{ ...library[0]!, patch: setNodeParam(inner, 'k', 'value', 900) }] }
    expect(diffProject(withUse, edited)).toEqual([{ type: 'master/setParam', nodeId: 'u/k', paramId: 'value', value: 900 }])
  })

  it('the panel placement of the control inside the module is not sound: nothing is sent', () => {
    const hidden = { ...withUse, modules: [{ ...library[0]!, patch: setPanelShow(inner, [], 'k', false) }] }
    expect(diffProject(withUse, hidden)).toEqual([])
  })
})

describe('sockets and modules', () => {
  const graph = noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 0.3 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
    ['in.out>g.in', 'k.out>g.param:gain', 'g.out>out.in'],
  )

  it('a control and the socket it drives can be grouped into a module; the wire between them stays inside', () => {
    const result = groupIntoModule(graph, ['k', 'g'], 'Level', [])!
    expect(result.module.patch.connections.map((c) => `${c.from.port}>${c.to.port}`).sort()).toEqual(['out>param:gain'])
    expect(result.module.inputs).toHaveLength(1)
    expect(result.module.outputs).toHaveLength(1)
  })

  it('flattening keeps the socket wire, with the inner ids <use>/<inner>', () => {
    const { patch, module, use } = groupIntoModule(graph, ['k', 'g'], 'Level', [])!
    const flat = flattenPatch(patch, [module])
    const socketWire = flat.connections.find((c) => c.to.port === 'param:gain')!
    expect(socketWire.from.node.startsWith(`${use.id}/`)).toBe(true)
    expect(socketWire.to.node.startsWith(`${use.id}/`)).toBe(true)
  })

  it('a knob turned on a control inside a module use reaches the engine as a setParam on the flattened id', () => {
    const asProject = editPatchAt(project, { master: true }, () => graph)
    const grouped = groupNodesAsModule(asProject, { master: true }, ['k', 'g'], 'Level')
    const use = grouped.master.fx.nodes.find((node) => node.type === 'module')!
    const module = grouped.modules[0]!
    const turned = { ...grouped, modules: [{ ...module, patch: setNodeParam(module.patch, module.patch.nodes.find((n) => n.type === 'control')!.id, 'value', 0.8) }] }
    const commands = diffProject(grouped, turned)
    expect(commands).toHaveLength(1)
    expect(commands[0]).toMatchObject({ type: 'master/setParam', paramId: 'value', value: 0.8 })
    expect((commands[0] as { nodeId: string }).nodeId.startsWith(`${use.id}/`)).toBe(true)
  })
})

describe('a route with a set polarity, and its source\'s range', () => {
  /*
   * A route that names a polarity converts its source from the polarity of the source's meaning, and a control node's output means
   * `unipolar` or `bipolar` by its stored range (ADR-0003, ADR-0004 "The value of a parameter" rule 2): a range edit across that class
   * changes the compiled route, so the graph is replaced (the I6 plan's step 5a); an edit inside a class, or under a route that names
   * no polarity, stays a value.
   */
  const RATE = 48000
  const BLOCK = 128
  const SETTINGS = { sampleRate: RATE }
  const synth = noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>out.in'],
  )
  /** A module of one Control, its output the use's. */
  const knob: ModuleDefinition = {
    id: 'knob', name: 'Knob', patch: noteGraphFrom([{ id: 'k', type: 'control', params: { value: 0.5 } }], []),
    inputs: [], outputs: [{ id: 'kOut', label: 'Out', inner: { node: 'k', port: 'out' } }], knobs: [],
  }
  const BASE = createEmptyProject()

  /** `in > g(gain 0.5) > out`, with `source` (a node, or a use of `knob`) routed from its `port` into `g.gain` at depth 0.5. */
  const projectOf = (source: { readonly type: string; readonly params?: Record<string, number> }, port: string, polarity: RoutePolarity | undefined, modules: readonly ModuleDefinition[] = [knob]): Project => {
    let fx: Patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'trackOut' }], [])
    fx = { ...fx, nodes: [...fx.nodes, source.type === 'module' ? { ...createModuleUse(knob, 0, 0), id: 's' } : { ...noteGraphFrom([{ id: 's', type: source.type, ...(source.params && { params: source.params }) }], []).nodes[0]! }] }
    fx = connect(fx, { node: 'in', port: 'out' }, { node: 'g', port: 'in' }, { id: 'w1' })
    fx = connect(fx, { node: 'g', port: 'out' }, { node: 'out', port: 'in' }, { id: 'w2' })
    fx = connect(fx, { node: 's', port }, { node: 'g', port: 'param:gain' }, { id: 'sg', role: 'route', depth: 0.5, ...(polarity && { polarity }), modules })
    const track = BASE.tracks[0] as InstrumentTrack
    return { ...BASE, modules, tracks: [{ ...track, id: 'synth', patch: synth, fx }] }
  }

  const engineOf = (commands: readonly EngineCommand[]): Engine => {
    const engine = new Engine(RATE, { strict: true })
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    for (const command of commands) engine.apply(command)
    return engine
  }
  /** 40 blocks played (a pending build installs, its duck ends), then both channels of 40 blocks of an audition. */
  const heard = (engine: Engine): Float32Array => {
    const left = new Float32Array(BLOCK)
    const right = new Float32Array(BLOCK)
    for (let block = 0; block < 40; block++) engine.render(left, right)
    engine.apply({ type: 'track/audition', trackId: 'synth', pitch: 57, velocity: 0.9 })
    const out = new Float32Array(40 * BLOCK * 2)
    for (let block = 0; block < 40; block++) {
      engine.render(left, right)
      out.set(left, block * BLOCK * 2)
      out.set(right, block * BLOCK * 2 + BLOCK)
    }
    return out
  }
  const furthest = (a: Float32Array, b: Float32Array): number => a.reduce((max, value, i) => Math.max(max, Math.abs(value - (b[i] as number))), 0)

  /** The edit sent to a running engine, as the app sends it, plays what a fresh build of the edited project plays. */
  const expectAsFresh = (before: Project, after: Project): void => {
    const engine = engineOf(diffProject(null, before, false, SETTINGS))
    heard(engine)
    const live = heard(((commands) => (commands.forEach((command) => engine.apply(command)), engine))(diffProject(before, after, false, SETTINGS)))
    const fresh = heard(engineOf(diffProject(null, after, false, SETTINGS)))
    expect(Math.max(...fresh.map(Math.abs))).toBeGreaterThan(0.05)
    expect(furthest(live, fresh)).toBeLessThan(1e-6)
  }
  const types = (before: Project, after: Project) => diffProject(before, after, false, SETTINGS).map((command) => command.type)
  const edit = (project: Project, nodeId: string, paramId: string, value: number): Project => editPatchAt(project, { trackId: 'synth', graph: 'fx' }, (fx) => setNodeParam(fx, nodeId, paramId, value))

  it('a Control\'s range edited from 0..1 to -1..1 under a bipolar route: the graph is replaced, and plays what a fresh build plays', () => {
    const before = projectOf({ type: 'control', params: { value: 0.5 } }, 'out', 'bipolar')
    const after = edit(before, 's', 'min', -1)
    expectAsFresh(before, after)
    expect(types(before, after)).toEqual(['track/setFx', 'track/setParam'])
    expect(diffProject(before, after, false, SETTINGS)[1]).toEqual({ type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 's', paramId: 'min', value: -1 })
  })

  it('an edit inside a class is a setParam: a range of 0..2 to 0..3, and 0..1 read the other way', () => {
    const wide = projectOf({ type: 'control', params: { value: 0.5, max: 2 } }, 'out', 'bipolar')
    expect(types(wide, edit(wide, 's', 'max', 3))).toEqual(['track/setParam'])
    const unit = projectOf({ type: 'control', params: { value: 0.5 } }, 'out', 'bipolar')
    expect(types(unit, edit(edit(unit, 's', 'min', 1), 's', 'max', 0))).toEqual(['track/setParam', 'track/setParam'])
  })

  it('under a route that names no polarity, a range edit across the class is a setParam', () => {
    const before = projectOf({ type: 'control', params: { value: 0.5 } }, 'out', undefined)
    expect(diffProject(before, edit(before, 's', 'min', -1), false, SETTINGS)).toEqual([{ type: 'track/setParam', graph: 'fx', trackId: 'synth', nodeId: 's', paramId: 'min', value: -1 }])
  })

  it('an XY Pad\'s either axis and a Switch\'s off and on values: each class change replaces the graph', () => {
    const pad = projectOf({ type: 'xyPad' }, 'y', 'unipolar')
    const padY = edit(pad, 's', 'yMin', -1)
    expect(types(pad, padY)).toEqual(['track/setFx', 'track/setParam'])
    expectAsFresh(pad, padY)
    // The x axis is the pad's `out`: its range is not the y axis's.
    expect(types(pad, edit(pad, 's', 'xMin', -1))).toEqual(['track/setParam'])
    const padX = projectOf({ type: 'xyPad' }, 'out', 'bipolar')
    expect(types(padX, edit(padX, 's', 'xMin', -1))).toEqual(['track/setFx', 'track/setParam'])
    const sw = projectOf({ type: 'switch' }, 'out', 'unipolar')
    const swOff = edit(sw, 's', 'offValue', -1)
    expect(types(sw, swOff)).toEqual(['track/setFx', 'track/setParam'])
    expectAsFresh(sw, swOff)
  })

  it('a Control inside a module use, its range edited in the definition', () => {
    const before = projectOf({ type: 'module' }, 'kOut', 'bipolar')
    const after = { ...before, modules: [{ ...knob, patch: setNodeParam(knob.patch, 'k', 'min', -1) }] }
    expect(types(before, after)).toEqual(['track/setFx', 'track/setParam'])
    expectAsFresh(before, after)
  })
})
