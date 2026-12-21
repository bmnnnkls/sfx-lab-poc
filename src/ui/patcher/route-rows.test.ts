import { describe, expect, it } from 'vitest'
import {
  type InstrumentTrack,
  type ModuleDefinition,
  type NodeShape,
  type ParamSpec,
  type Patch,
  addModuleUse,
  addNode,
  connect,
  createDemoProject,
  createModuleUse,
  createNode,
  describeNode,
  drawWire,
  editPatchAt,
  engineNoteGraph,
  exposedPortId,
  flattenPatch,
  groupNodesAsModule,
  noteGraphFrom,
  patchAt,
  routesIgnoredInNotes,
  setWireRole,
  wiringDomain,
} from '@core'
import { depthFromShown, depthTag, depthUnit, shownDepth, wireRowsOf } from './route-rows'

const specOf = (type: string, id: string): ParamSpec => describeNode(createNode(type, 0, 0))!.params.find((spec) => spec.id === id)!

describe('a route\'s depth in the parameter\'s unit', () => {
  it('is in the unit across a linear range: a detune in cents', () => {
    const detune = specOf('oscillator', 'detune')
    expect(depthUnit(detune)).toEqual({ kind: 'unit', label: 'ct', scale: 2400 })
    expect(shownDepth(detune, 0.5)).toBe(1200)
    expect(shownDepth(detune, -0.25)).toBe(-600)
    expect(depthFromShown(detune, 300)).toBe(0.125)
  })

  it('is in octaves across a logarithmic range: a cutoff, and a frequency (a Perlin’s rate, since the oscillator’s is a pitch)', () => {
    const cutoff = specOf('filter', 'cutoff')
    expect(depthUnit(cutoff)).toMatchObject({ kind: 'octaves', label: 'oct' })
    expect(shownDepth(cutoff, 1)).toBeCloseTo(Math.log2(cutoff.max / cutoff.min), 12)
    expect(depthFromShown(cutoff, shownDepth(cutoff, 0.3))).toBeCloseTo(0.3, 12)
    expect(depthUnit(specOf('perlin', 'rate')).kind).toBe('octaves')
  })

  it('is in percent of the travel for anything else: no unit, or a curve of another kind', () => {
    const keyTrack = specOf('filter', 'keyTrack')
    expect(keyTrack.unit).toBeUndefined()
    expect(depthUnit(keyTrack)).toEqual({ kind: 'percent', label: '%', scale: 100 })
    expect(shownDepth(keyTrack, 0.4)).toBe(40)
    expect(depthFromShown(keyTrack, -25)).toBe(-0.25)
    expect(depthUnit(specOf('filter', 'gain'))).toEqual({ kind: 'unit', label: 'dB', scale: 48 })
    // A unit does not make a bend or a note a unit to count in, and an exponential knob has no even unit across its travel.
    const spec = { id: 'x', label: 'X', min: 0, max: 10, default: 0, unit: 's', curve: 'exp' as const }
    expect(depthUnit(spec).kind).toBe('percent')
    expect(depthUnit({ ...spec, curve: undefined }).kind).toBe('unit')
    expect(depthUnit({ ...spec, curve: undefined, format: 'bend' }).kind).toBe('percent')
    expect(depthUnit({ ...spec, curve: undefined, max: 0 }).kind).toBe('percent')
  })

  it('holds what is typed to the travel: a depth is never beyond -1 or 1', () => {
    const detune = specOf('oscillator', 'detune')
    expect(depthFromShown(detune, 9999)).toBe(1)
    expect(depthFromShown(detune, -9999)).toBe(-1)
    expect(depthFromShown(detune, 0)).toBe(0)
    expect(Object.is(depthFromShown(detune, -0), 0)).toBe(true)
  })
})

describe('the depth tag at a socket', () => {
  it('is the depth as a signed percent of the travel', () => {
    expect([0.5, -0.3, 1, 0, 0.004, undefined, Number.NaN].map(depthTag)).toEqual(['+50%', '−30%', '+100%', '+0%', '+0%', '+0%', '+0%'])
  })
})

describe('the wires the property editor lists', () => {
  const graph = ['lfo', 'control', 'filter', 'multiply', 'oscillator'].reduce(
    (patch, type) => addNode(patch, { ...createNode(type, 0, 0), id: { control: 'knob', oscillator: 'osc' }[type] ?? type }),
    { nodes: [], connections: [] } as Patch,
  )
  const shape = (id: string): NodeShape => describeNode(graph.nodes.find((node) => node.id === id)!)!
  const rows = (patch: Patch, node = 'filter') => wireRowsOf(node, shape(node), patch, [], undefined, (id) => (id === 'lfo' ? 'LFO' : id))
  const lfo = { node: 'lfo', port: 'out' }
  const cutoff = { node: 'filter', port: 'param:cutoff' }

  it('lists a route with its role, depth and polarity, and what the source\'s own polarity comes to', () => {
    const patch = drawWire(graph, lfo, cutoff)
    expect(rows(patch).get('cutoff')).toEqual([{ id: patch.connections[0]!.id, source: 'LFO Out ±', route: true, depth: 0.5, autoPolarity: 'bipolar', pitchSource: false, routable: true, ignoredInNotes: false }])
    expect(rows(drawWire(graph, { node: 'lfo', port: 'uni' }, cutoff)).get('cutoff')?.[0]).toMatchObject({ source: 'LFO Out 0–1', autoPolarity: 'unipolar' })
  })

  it('lists every wire of a parameter that has a route, a binding from a control beside it among them', () => {
    const patch = drawWire(drawWire(graph, lfo, cutoff), { node: 'knob', port: 'out' }, cutoff)
    expect(rows(patch).get('cutoff')?.map((row) => [row.source, row.route])).toEqual([['LFO Out ±', true], ['knob', false]])
  })

  it('does not list a parameter a control alone binds: its row stays as it is', () => {
    const patch = drawWire(graph, { node: 'knob', port: 'out' }, cutoff)
    expect(rows(patch).size).toBe(0)
  })

  it('lists a binding from a signal, so a route switched to a binding can go back', () => {
    const patch = drawWire(graph, lfo, cutoff)
    const bound = setWireRole(patch, patch.connections[0]!.id, 'binding')
    expect(rows(bound).get('cutoff')).toEqual([{ id: patch.connections[0]!.id, source: 'LFO Out ±', route: false, depth: 0, autoPolarity: 'bipolar', pitchSource: false, routable: true, ignoredInNotes: false }])
    expect(rows(setWireRole(bound, bound.connections[0]!.id, 'route')).get('cutoff')?.[0]?.route).toBe(true)
  })

  it('marks a route from a pitch, which it adds raw', () => {
    const withPitch = addNode(graph, { ...createNode('hzToMidi', 0, 0), id: 'pitch' })
    const patch = drawWire(withPitch, { node: 'pitch', port: 'out' }, cutoff)
    expect(rows(patch).get('cutoff')?.[0]).toMatchObject({ route: true, pitchSource: true, autoPolarity: null })
  })

  it('names a polarity the route sets', () => {
    const patch = { ...drawWire(graph, lfo, cutoff) }
    const set = { ...patch, connections: patch.connections.map((wire) => ({ ...wire, polarity: 'unipolar' as const })) }
    expect(rows(set).get('cutoff')?.[0]).toMatchObject({ polarity: 'unipolar', autoPolarity: 'bipolar' })
  })

  it('lists nothing for a socket that takes bindings only, nor for a binding in a graph that takes no route', () => {
    const operand = drawWire(graph, lfo, { node: 'multiply', port: 'param:a' })
    expect(operand.connections).toHaveLength(1)
    expect(rows(operand, 'multiply').size).toBe(0)
    const patch = drawWire(graph, lfo, cutoff)
    const bound = setWireRole(patch, patch.connections[0]!.id, 'binding')
    expect(wireRowsOf('filter', shape('filter'), bound, [], 'notes', () => 'x').size).toBe(0)
  })

  it('still lists a route where the graph takes none (a note graph\'s from a file, or a note module\'s), so it can be made a binding', () => {
    const patch = drawWire(drawWire(graph, lfo, cutoff), { node: 'knob', port: 'out' }, cutoff)
    const listed = wireRowsOf('filter', shape('filter'), patch, [], 'notes', (id) => id)
    // Only the route: the knob's binding sets the value as anywhere, and the row says so.
    expect(listed.get('cutoff')).toEqual([expect.objectContaining({ id: patch.connections[0]!.id, route: true, routable: false })])
    expect(rows(patch).get('cutoff')?.map((row) => row.routable)).toEqual([true, true])
    expect(listed.get('cutoff')?.[0]?.ignoredInNotes).toBe(false)
  })

  it('marks a route inside a module of controls and math only as ignored in a note graph, and only a route that takes effect', () => {
    const patch = drawWire(drawWire(graph, lfo, cutoff), { node: 'knob', port: 'out' }, cutoff)
    const listed = wireRowsOf('filter', shape('filter'), patch, [], 'audio', (id) => id, true)
    expect(listed.get('cutoff')?.map((row) => [row.route, row.routable, row.ignoredInNotes])).toEqual([[true, true, true], [false, true, false]])
    // A route that is not taken where it is says that instead.
    expect(wireRowsOf('filter', shape('filter'), patch, [], 'notes', (id) => id, true).get('cutoff')?.[0]).toMatchObject({ routable: false, ignoredInNotes: false })
  })

  it('marks a route from a pitch through nested module outputs', () => {
    const empty: Patch = { nodes: [], connections: [] }
    const ref = { node: 'h', port: 'out' }
    const innerModule: ModuleDefinition = { id: 'm', name: 'm', patch: addNode(empty, { ...createNode('hzToMidi', 0, 0), id: 'h' }), inputs: [], outputs: [{ id: exposedPortId(ref), label: 'Out', inner: ref }], knobs: [] }
    const through = { node: 'u', port: exposedPortId(ref) }
    const outer: ModuleDefinition = {
      id: 'o',
      name: 'o',
      patch: addNode(empty, { ...createModuleUse(innerModule, 0, 0), id: 'u' }),
      inputs: [],
      outputs: [{ id: exposedPortId(through), label: 'Out', inner: through }],
      knobs: [],
    }
    const modules = [innerModule, outer]
    const withUse = addNode(graph, { ...createModuleUse(outer, 0, 0), id: 'use' })
    const patch = drawWire(withUse, { node: 'use', port: exposedPortId(through) }, cutoff, { modules, domain: 'audio' })
    expect(patch.connections.at(-1)).toMatchObject({ role: 'route' })
    const listed = wireRowsOf('filter', shape('filter'), patch, modules, 'audio', (id) => id)
    expect(listed.get('cutoff')?.[0]).toMatchObject({ route: true, pitchSource: true, autoPolarity: null })
  })

  it('lists a parameter of its own node only', () => {
    const patch = drawWire(graph, lfo, { node: 'osc', port: 'param:detune' })
    expect(rows(patch).size).toBe(0)
    expect(rows(patch, 'osc').get('detune')).toHaveLength(1)
  })
})

describe('a module of controls and math only, grouped from a graph of sound', () => {
  // The case of a multiply routed into a smooth's time, grouped into a module (ADR-0004 rule 8): the module holds controls and math
  // only, takes routes like a module of sound, and its row shows the route as an ordinary one, with a note for a note graph.
  const demo = createDemoProject()
  const bass = demo.tracks.find((track) => track.kind === 'instrument') as InstrumentTrack
  const lead = demo.tracks.find((track) => track.kind === 'instrument' && track.id !== bass.id) as InstrumentTrack
  const target = { trackId: bass.id }
  const drawn = editPatchAt(demo, target, (patch) =>
    drawWire(
      [{ ...createNode('multiply', 0, 0), id: 'mul' }, { ...createNode('smooth', 0, 0), id: 'sm' }].reduce(addNode, patch),
      { node: 'mul', port: 'out' },
      { node: 'sm', port: 'param:time' },
      { domain: 'audio' },
    ),
  )
  const grouped = groupNodesAsModule(drawn, target, ['mul', 'sm'], 'Math')
  const definition = grouped.modules.at(-1)!
  const modules = grouped.modules
  const smooth = definition.patch.nodes.find((node) => node.type === 'smooth')!
  const rowsOf = (patch: Patch, library: readonly ModuleDefinition[], inModule: ModuleDefinition) =>
    wireRowsOf(smooth.id, describeNode(smooth, library)!, patch, library, wiringDomain(patch, library, undefined, inModule), (id) => id, routesIgnoredInNotes(patch, library, inModule))

  it('is drawn a route, and grouped, keeps it', () => {
    expect(patchAt(drawn, target)!.connections.at(-1)).toMatchObject({ role: 'route' })
    expect(definition.patch.connections).toEqual([expect.objectContaining({ role: 'route', to: { node: smooth.id, port: 'param:time' } })])
    expect(wiringDomain(definition.patch, modules, undefined, definition)).not.toBe('notes')
  })

  it('lists the route as one that takes effect, with the note that a note graph ignores it', () => {
    const [row] = rowsOf(definition.patch, modules, definition).get('time') ?? []
    expect(row).toMatchObject({ route: true, routable: true, ignoredInNotes: true, depth: 0.5 })
  })

  it('plays the route where the module is used in a sound graph, and a note graph that uses it reads it as no wire', () => {
    const flat = flattenPatch(patchAt(grouped, target)!, modules)
    expect(flat.connections.filter((wire) => wire.to.port === 'param:time')).toEqual([expect.objectContaining({ role: 'route' })])
    const withNoteUse = addModuleUse(grouped, { trackId: lead.id, graph: 'notes' }, definition.id, 0, 0)
    const noteGraph = patchAt(withNoteUse, { trackId: lead.id, graph: 'notes' })!
    expect(noteGraph.nodes.some((node) => node.moduleId === definition.id)).toBe(true)
    const baked = engineNoteGraph(noteGraph, withNoteUse.modules)
    expect(baked.connections.some((wire) => wire.role === 'route' || wire.to.port === 'param:time')).toBe(false)
    // With the smooth's output setting a Transpose there (the multiply's 1 × 1 into its input), the note graph bakes the same
    // semitones as from the module without the route. (A smooth takes its first frame as it is, so a binding into its time would
    // not change them either: draw-wire.test.ts shows a binding that does, beside a route that does not.)
    const mul = definition.patch.nodes.find((node) => node.type === 'multiply')!
    const out = { node: smooth.id, port: 'out' }
    const exposed = (patch: Patch): ModuleDefinition => ({ ...definition, patch: connect(patch, { node: mul.id, port: 'out' }, { node: smooth.id, port: 'in' }), outputs: [{ id: exposedPortId(out), label: 'Out', inner: out }] })
    const semitones = (inModule: ModuleDefinition) => {
      const notes = addNode(noteGraphFrom([{ id: 'transpose', type: 'transpose' }], []), { ...createModuleUse(inModule, 0, 0), id: 'use' })
      const bound = connect(notes, { node: 'use', port: exposedPortId(out) }, { node: 'transpose', port: 'param:semitones' }, { modules: [inModule] })
      expect(bound.connections).toHaveLength(1)
      return engineNoteGraph(bound, [inModule]).nodes.find((node) => node.id.endsWith('transpose'))?.params.semitones
    }
    const withoutRoute = { ...definition.patch, connections: definition.patch.connections.filter((wire) => wire.role !== 'route') }
    expect(semitones(exposed(definition.patch))).toBe(1)
    expect(semitones(exposed(definition.patch))).toBe(semitones(exposed(withoutRoute)))
  })

  it('a note node added to it makes it a note module: the route no longer takes effect, and its row says so', () => {
    const withNote = addNode(definition.patch, { ...createNode('transpose', 0, 0), id: 'transpose' })
    const changed = { ...definition, patch: withNote }
    const library = modules.map((module) => (module.id === definition.id ? changed : module))
    expect(wiringDomain(withNote, library, undefined, changed)).toBe('notes')
    const [row] = rowsOf(withNote, library, changed).get('time') ?? []
    expect(row).toMatchObject({ route: true, routable: false, ignoredInNotes: false })
  })
})
