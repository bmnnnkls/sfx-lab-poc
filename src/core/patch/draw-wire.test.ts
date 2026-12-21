import { describe, expect, it } from 'vitest'
import { filterModule } from '../examples'
import {
  DRAWN_ROUTE_DEPTH,
  type ModuleDefinition,
  addNode,
  boundParams,
  connect,
  createModuleUse,
  createNode,
  drawWire,
  drawnRole,
  engineNoteGraph,
  exposedPortId,
  flattenPatch,
  isControlSource,
  isPitchIntoPitch,
  moduleDomain,
  noteControlGraph,
  noteGraphFrom,
  routesIgnoredInNotes,
  setRoutePolarity,
  setWireRole,
  sourceMeaning,
  sourcePolarity,
  wiringDomain,
} from '.'
import type { Patch, PatchConnection, PortRef } from './types'

const at = (node: string, port: string): PortRef => ({ node, port })
const onlyWire = (patch: Patch): PatchConnection => {
  expect(patch.connections).toHaveLength(1)
  return patch.connections[0]!
}
const keys = (wire: PatchConnection) => Object.keys(wire).sort()

/** A patch of these nodes, each named by its id (`type` when it has none of its own), and no wires. */
const nodesOf = (...types: readonly (string | readonly [type: string, id: string])[]): Patch =>
  types.reduce<Patch>((patch, spec) => {
    const [type, id] = typeof spec === 'string' ? [spec, spec] : spec
    return addNode(patch, { ...createNode(type, 0, 0), id })
  }, { nodes: [], connections: [] })

const graph = nodesOf('lfo', ['envelope', 'env'], ['control', 'knob'], ['xyPad', 'pad'], ['oscillator', 'osc'], 'filter', 'multiply')

/** A module whose one output is the given inner port (`<inner node>:<port>`). */
const moduleOutputting = (id: string, patch: Patch, inner: PortRef): ModuleDefinition => ({
  id,
  name: id,
  patch,
  inputs: [],
  outputs: [{ id: exposedPortId(inner), label: 'Out', inner }],
  knobs: [],
})

describe('the gesture: what a wire drawn into a socket is', () => {
  const cutoff = at('filter', 'param:cutoff')

  it('a wire from a control node is a binding, and carries none of a route\'s fields', () => {
    for (const source of [at('knob', 'out'), at('pad', 'out'), at('pad', 'y')]) {
      const wire = onlyWire(drawWire(graph, source, cutoff))
      expect(keys(wire), `${source.node}.${source.port}`).toEqual(['from', 'id', 'to'])
    }
    expect(drawnRole(graph, at('knob', 'out'), cutoff)).toBe('binding')
  })

  it('a wire from a module whose output is a control node\'s is a binding too, however deep it is', () => {
    const inner = moduleOutputting('inner', nodesOf(['control', 'knob']), at('knob', 'out'))
    const outer = moduleOutputting('outer', addNode({ nodes: [], connections: [] }, { ...createModuleUse(inner, 0, 0), id: 'use' }), at('use', 'knob:out'))
    const modules = [inner, outer]
    const patch = addNode(nodesOf('filter'), { ...createModuleUse(outer, 0, 0), id: 'mod' })
    expect(isControlSource(patch, at('mod', 'use:knob:out'), modules)).toBe(true)
    expect(keys(onlyWire(drawWire(patch, at('mod', 'use:knob:out'), cutoff, { modules })))).toEqual(['from', 'id', 'to'])
    // A module whose output is a filter's is not a control.
    const filtering = filterModule()
    const other = addNode(nodesOf('filter'), { ...createModuleUse(filtering, 0, 0), id: 'mod' })
    expect(isControlSource(other, at('mod', 'filter:out'), [filtering])).toBe(false)
  })

  it('a wire from an LFO is a route at depth 0.5 with the source\'s own polarity (none stored)', () => {
    const wire = onlyWire(drawWire(graph, at('lfo', 'out'), cutoff))
    expect(wire).toMatchObject({ role: 'route', depth: DRAWN_ROUTE_DEPTH, from: at('lfo', 'out'), to: cutoff })
    expect(DRAWN_ROUTE_DEPTH).toBe(0.5)
    expect(keys(wire)).toEqual(['depth', 'from', 'id', 'role', 'to'])
  })

  it('any other source is a route: an envelope, an oscillator, a math node', () => {
    for (const source of [at('env', 'out'), at('osc', 'out'), at('multiply', 'out')]) expect(onlyWire(drawWire(graph, source, cutoff)), source.node).toMatchObject({ role: 'route', depth: 0.5 })
  })

  it('a route does not make the parameter bound: it keeps its knob', () => {
    expect([...boundParams(drawWire(graph, at('lfo', 'out'), cutoff), 'filter')]).toEqual([])
    expect([...boundParams(drawWire(graph, at('knob', 'out'), cutoff), 'filter')]).toEqual(['cutoff'])
  })

  it('a wire into an input that is not a socket is a plain wire, whatever its source', () => {
    expect(keys(onlyWire(drawWire(graph, at('lfo', 'out'), at('filter', 'in'))))).toEqual(['from', 'id', 'to'])
    expect(drawnRole(graph, at('lfo', 'out'), at('filter', 'in'))).toBe('binding')
  })

  it('a socket that takes bindings only gets a binding, never a refusal and never a route', () => {
    const operand = at('multiply', 'param:a')
    expect(drawnRole(graph, at('lfo', 'out'), operand)).toBe('binding')
    expect(keys(onlyWire(drawWire(graph, at('lfo', 'out'), operand)))).toEqual(['from', 'id', 'to'])
  })

  it('a note graph gets a binding: its parameters are set, not modulated', () => {
    const notes = noteGraphFrom([{ id: 'transpose', type: 'transpose' }], [])
    const withLfo = { ...notes, nodes: [...notes.nodes, ...graph.nodes.filter((node) => node.id === 'lfo')] }
    const into = at('transpose', 'param:semitones')
    expect(drawnRole(withLfo, at('lfo', 'out'), into, { domain: 'notes' })).toBe('binding')
    expect(keys(onlyWire(drawWire(withLfo, at('lfo', 'out'), into, { domain: 'notes' })))).toEqual(['from', 'id', 'to'])
    // The same graph asked as a graph of sound takes the route, as a module's inside does.
    expect(drawnRole(withLfo, at('lfo', 'out'), into)).toBe('route')
  })

  it('a module use\'s input is a port of the use, not a socket: a binding, even where it leads to a parameter inside', () => {
    const module = filterModule()
    const modules = [module]
    const patch = addNode(nodesOf('lfo'), { ...createModuleUse(module, 0, 0), id: 'use' })
    expect(drawnRole(patch, at('lfo', 'out'), at('use', 'filter:param:cutoff'), { modules })).toBe('binding')
    const wire = onlyWire(drawWire(patch, at('lfo', 'out'), at('use', 'filter:param:cutoff'), { modules }))
    expect(keys(wire)).toEqual(['from', 'id', 'to'])
    // Nor can it be made one afterwards: the property editor has no row for it to set a depth in.
    const drawn = drawWire(patch, at('lfo', 'out'), at('use', 'filter:param:cutoff'), { modules })
    expect(setWireRole(drawn, wire.id, 'route', { modules })).toBe(drawn)
    expect(drawnRole(patch, at('lfo', 'out'), at('use', 'filter:in'), { modules })).toBe('binding')
  })

  it('inside a note-domain module, a socket takes a binding: the note graph it bakes into would drop a route', () => {
    const inside = addNode(noteGraphFrom([{ id: 'transpose', type: 'transpose' }], []), { ...createNode('multiply', 0, 0), id: 'mul' })
    const definition: ModuleDefinition = { id: 'notes', name: 'notes', patch: inside, inputs: [], outputs: [], knobs: [] }
    expect(moduleDomain(definition, [definition])).toBe('notes')
    const domain = wiringDomain(inside, [definition], undefined, definition)
    expect(domain).toBe('notes')
    const from = at('mul', 'out')
    const to = at('transpose', 'param:semitones')
    expect(drawnRole(inside, from, to, { modules: [definition], domain })).toBe('binding')
    const drawn = drawWire(inside, from, to, { modules: [definition], domain })
    expect(keys(onlyWire(drawn))).toEqual(['from', 'id', 'to'])
    expect(setWireRole(drawn, onlyWire(drawn).id, 'route', { modules: [definition], domain })).toBe(drawn)
    // The binding reaches the track's note graph the module is used in and sets the transpose there (the multiply's 1 × 1);
    // the route drawn with no domain given was dropped, and left the transpose at its own 0.
    const semitonesOf = (patch: Patch) => patch.nodes.find((node) => node.id.endsWith('transpose'))?.params.semitones
    const used = { ...definition, patch: drawn }
    expect(semitonesOf(engineNoteGraph(addNode(noteGraphFrom([], []), { ...createModuleUse(used, 0, 0), id: 'use' }), [used]))).toBe(1)
    const routed = { ...definition, patch: drawWire(inside, from, to, { modules: [definition] }) }
    expect(onlyWire(routed.patch).role).toBe('route')
    const dropped = engineNoteGraph(addNode(noteGraphFrom([], []), { ...createModuleUse(routed, 0, 0), id: 'use' }), [routed])
    expect(dropped.connections).toHaveLength(0)
    expect(semitonesOf(dropped)).toBe(0)
  })

  it('a module of sound takes routes inside, and so does one of controls and math only; a note module takes none; outside a module the owner says', () => {
    const sound: ModuleDefinition = { id: 'sound', name: 'sound', patch: nodesOf('filter'), inputs: [], outputs: [], knobs: [] }
    expect(wiringDomain(sound.patch, [sound], 'notes', sound)).toBe('audio')
    expect(routesIgnoredInNotes(sound.patch, [sound], sound)).toBe(false)
    const math: ModuleDefinition = { id: 'math', name: 'math', patch: nodesOf('multiply', 'smooth'), inputs: [], outputs: [], knobs: [] }
    expect(moduleDomain(math, [math])).toBeUndefined()
    // Opened from a note graph or a sound graph alike: what it holds says, not where it is open.
    expect(wiringDomain(math.patch, [math], 'notes', math)).toBe('audio')
    expect(wiringDomain(math.patch, [math], 'audio', math)).toBe('audio')
    expect(wiringDomain({ nodes: [], connections: [] }, [math], 'notes', math)).toBe('audio')
    expect(routesIgnoredInNotes(math.patch, [math], math)).toBe(true)
    const notes: ModuleDefinition = { id: 'notes', name: 'notes', patch: nodesOf('multiply', 'transpose'), inputs: [], outputs: [], knobs: [] }
    expect(moduleDomain(notes, [notes])).toBe('notes')
    expect(wiringDomain(notes.patch, [notes], 'audio', notes)).toBe('notes')
    expect(routesIgnoredInNotes(notes.patch, [notes], notes)).toBe(false)
    // A note node added to the module of controls and math makes it a note module: its sockets take no route from then on.
    expect(wiringDomain(nodesOf('multiply', 'smooth', 'transpose'), [math], 'audio', math)).toBe('notes')
    expect(wiringDomain(graph, [], 'notes')).toBe('notes')
    expect(wiringDomain(graph, [], 'audio')).toBe('audio')
    expect(routesIgnoredInNotes(graph, [])).toBe(false)
  })

  it('inside a module of controls and math only, the gesture draws a route, which plays in a sound graph and is no wire in a note graph', () => {
    const math: ModuleDefinition = { id: 'math', name: 'math', patch: nodesOf('multiply', 'smooth'), inputs: [], outputs: [], knobs: [] }
    const domain = wiringDomain(math.patch, [math], 'notes', math)
    const from = at('multiply', 'out')
    const to = at('smooth', 'param:time')
    expect(drawnRole(math.patch, from, to, { modules: [math], domain })).toBe('route')
    const drawn = drawWire(math.patch, from, to, { modules: [math], domain })
    expect(onlyWire(drawn)).toMatchObject({ role: 'route', depth: DRAWN_ROUTE_DEPTH })
    const bound = setWireRole(drawn, onlyWire(drawn).id, 'binding', { modules: [math], domain })
    expect(setWireRole(bound, onlyWire(bound).id, 'route', { modules: [math], domain })).toEqual(drawn)
    const used = { ...math, patch: drawn }
    const use = { ...createModuleUse(used, 0, 0), id: 'use' }
    expect(flattenPatch(addNode(nodesOf(), use), [used]).connections).toEqual([expect.objectContaining({ role: 'route', to: at('use/smooth', 'param:time') })])
    expect(engineNoteGraph(addNode(noteGraphFrom([], []), use), [used]).connections).toEqual([])
  })

  it('a note graph bakes a module of controls and math only as if its routes were not there; a binding in the same place counts', () => {
    // Hz to MIDI of its own 440 Hz less a constant 60: 9 at the tuning's own A4 = 440 Hz, 8 when the tuning is a semitone up. The
    // tuning takes a route; the module's output sets a Transpose's semitones in the note graph that uses it.
    const constant = (id: string, value: number) => ({ ...createNode('constant', 0, 0), id, params: { ...createNode('constant', 0, 0).params, value } })
    const body = [constant('a4', 440 * 2 ** (1 / 12)), constant('c', 60), { ...createNode('hzToMidi', 0, 0), id: 'h' }, { ...createNode('subtract', 0, 0), id: 's' }].reduce(addNode, nodesOf())
    const wired = drawWire(drawWire(body, at('h', 'out'), at('s', 'a')), at('c', 'out'), at('s', 'b'))
    const out = at('s', 'out')
    const definitionOf = (patch: Patch): ModuleDefinition => ({ id: 'math', name: 'math', patch, inputs: [], outputs: [{ id: exposedPortId(out), label: 'Out', inner: out }], knobs: [] })
    const semitones = (patch: Patch) => {
      const definition = definitionOf(patch)
      const notes = addNode(noteGraphFrom([{ id: 'transpose', type: 'transpose' }], []), { ...createModuleUse(definition, 0, 0), id: 'use' })
      const bound = connect(notes, at('use', exposedPortId(out)), at('transpose', 'param:semitones'), { modules: [definition] })
      expect(bound.connections).toHaveLength(1)
      // The helpers a track runs live for its lanes (\`noteControlGraph\`) read the route as no wire too: what they set is what is baked.
      expect(noteControlGraph(bound, [definition]).connections.filter((wire) => wire.role === 'route')).toEqual([])
      return engineNoteGraph(bound, [definition]).nodes.find((node) => node.id.endsWith('transpose'))?.params.semitones
    }
    const domain = wiringDomain(wired, [definitionOf(wired)], 'notes', definitionOf(wired))
    const routed = drawWire(wired, at('a4', 'out'), at('h', 'param:tuning'), { modules: [definitionOf(wired)], domain })
    expect(routed.connections.at(-1)).toMatchObject({ role: 'route' })
    const tuningWire = routed.connections.at(-1)!.id
    expect(semitones(wired)).toBe(9)
    expect(semitones(routed)).toBe(9)
    expect(semitones(setWireRole(routed, tuningWire, 'binding'))).toBe(8)
  })

  it('a pitch into a pitch parameter is a binding (I3b decision 15): the pitch is the parameter\'s value, and a route at 0.5 would add half the note number to it', () => {
    const pitched = nodesOf('note', 'sampler', 'comb', 'hzToMidi', 'lfo', 'filter')
    for (const [source, target] of [
      [at('note', 'pitch'), at('sampler', 'param:pitch')],
      [at('note', 'pitch'), at('comb', 'param:pitch')],
      [at('note', 'pitch'), at('sampler', 'param:root')],
      [at('hzToMidi', 'out'), at('sampler', 'param:pitch')],
    ] as const) {
      expect(isPitchIntoPitch(pitched, source, target), `${source.node}.${source.port} > ${target.node}.${target.port}`).toBe(true)
      expect(drawnRole(pitched, source, target), `${source.node}.${source.port} > ${target.node}.${target.port}`).toBe('binding')
      expect(keys(onlyWire(drawWire(pitched, source, target)))).toEqual(['from', 'id', 'to'])
    }
    // A pitch into a parameter that is not one, and anything else into a pitch, are routes as before.
    expect(drawnRole(pitched, at('note', 'pitch'), at('comb', 'param:transpose'))).toBe('route')
    expect(drawnRole(pitched, at('note', 'pitch'), at('filter', 'param:cutoff'))).toBe('route')
    expect(drawnRole(pitched, at('lfo', 'out'), at('sampler', 'param:pitch'))).toBe('route')
    expect(drawnRole(pitched, at('note', 'velocity'), at('comb', 'param:pitch'))).toBe('route')
    // The row's toggle still makes it a route, by hand.
    const bound = drawWire(pitched, at('note', 'pitch'), at('sampler', 'param:pitch'))
    expect(onlyWire(setWireRole(bound, onlyWire(bound).id, 'route'))).toMatchObject({ role: 'route', depth: DRAWN_ROUTE_DEPTH })
  })

  it('a pitch from inside a module use, into a pitch parameter, is a binding too', () => {
    const inner = moduleOutputting('notes', nodesOf('note'), at('note', 'pitch'))
    const patch = addNode(nodesOf('sampler'), { ...createModuleUse(inner, 0, 0), id: 'mod' })
    expect(drawnRole(patch, at('mod', 'note:pitch'), at('sampler', 'param:pitch'), { modules: [inner] })).toBe('binding')
  })

  it('draws nothing a wire cannot be: the same wire twice, a cycle, a mismatched kind', () => {
    const once = drawWire(graph, at('lfo', 'out'), cutoff)
    expect(drawWire(once, at('lfo', 'out'), cutoff)).toBe(once)
    expect(drawWire(graph, at('filter', 'out'), at('filter', 'param:cutoff'))).toBe(graph)
    expect(drawWire(graph, at('lfo', 'out'), at('nothing', 'in'))).toBe(graph)
  })
})

describe('the polarity a route takes from its source', () => {
  it('follows what the output carries', () => {
    expect(sourcePolarity(graph, at('lfo', 'out'))).toBe('bipolar')
    expect(sourcePolarity(graph, at('lfo', 'uni'))).toBe('unipolar')
    expect(sourcePolarity(graph, at('env', 'out'))).toBe('unipolar')
    expect(sourcePolarity(graph, at('osc', 'out'))).toBe('bipolar')
  })

  it('reads a control by its stored range: 0..1 unipolar, -1..1 bipolar, any other raw', () => {
    const control = (min: number, max: number) =>
      addNode({ nodes: [], connections: [] }, { ...createNode('control', 0, 0), id: 'knob', params: { ...createNode('control', 0, 0).params, min, max, value: min, default: min } })
    expect(sourcePolarity(control(0, 1), at('knob', 'out'))).toBe('unipolar')
    expect(sourcePolarity(control(-1, 1), at('knob', 'out'))).toBe('bipolar')
    expect(sourcePolarity(control(0, 100), at('knob', 'out'))).toBeNull()
  })

  it('says what the output carries, a pitch among them', () => {
    const pitch = nodesOf('hzToMidi')
    expect(sourceMeaning(pitch, at('hzToMidi', 'out'))).toBe('pitch')
    expect(sourcePolarity(pitch, at('hzToMidi', 'out'))).toBeNull()
    expect(sourceMeaning(graph, at('lfo', 'out'))).toBe('bipolar')
    expect(sourceMeaning(graph, at('lfo', 'nowhere'))).toBeUndefined()
  })

  it('is none for a port that is not there', () => {
    expect(sourcePolarity(graph, at('lfo', 'nowhere'))).toBeNull()
    expect(sourcePolarity(graph, at('missing', 'out'))).toBeNull()
  })
})

describe('turning a wire into a route and back', () => {
  const routed = drawWire(graph, at('lfo', 'out'), at('filter', 'param:cutoff'))
  const bound = drawWire(graph, at('knob', 'out'), at('filter', 'param:cutoff'))

  it('a route made a binding loses its depth and polarity and keeps its id and ends', () => {
    const route = setRoutePolarity(routed, routed.connections[0]!.id, 'unipolar')
    expect(onlyWire(route).polarity).toBe('unipolar')
    const made = setWireRole(route, route.connections[0]!.id, 'binding')
    expect(keys(onlyWire(made))).toEqual(['from', 'id', 'to'])
    expect(onlyWire(made)).toMatchObject({ id: route.connections[0]!.id, from: at('lfo', 'out'), to: at('filter', 'param:cutoff') })
    expect([...boundParams(made, 'filter')]).toEqual(['cutoff'])
  })

  it('a binding made a route starts at depth 0.5 with the source\'s polarity, and the parameter is its own again', () => {
    const made = setWireRole(bound, bound.connections[0]!.id, 'route')
    expect(onlyWire(made)).toMatchObject({ role: 'route', depth: 0.5, id: bound.connections[0]!.id })
    expect(keys(onlyWire(made))).toEqual(['depth', 'from', 'id', 'role', 'to'])
    expect([...boundParams(made, 'filter')]).toEqual([])
  })

  it('there and back is the route again at the depth a route starts at', () => {
    const id = routed.connections[0]!.id
    const back = setWireRole(setWireRole(routed, id, 'binding'), id, 'route')
    expect(onlyWire(back)).toEqual({ ...onlyWire(routed), depth: 0.5 })
  })

  it('changes nothing when the wire already is that role, is not there, or cannot be a route', () => {
    expect(setWireRole(routed, routed.connections[0]!.id, 'route')).toBe(routed)
    expect(setWireRole(bound, bound.connections[0]!.id, 'binding')).toBe(bound)
    expect(setWireRole(routed, 'nothing', 'binding')).toBe(routed)
    const operand = drawWire(graph, at('knob', 'out'), at('multiply', 'param:a'))
    expect(setWireRole(operand, operand.connections[0]!.id, 'route')).toBe(operand)
    const input = drawWire(graph, at('lfo', 'out'), at('filter', 'in'))
    expect(setWireRole(input, input.connections[0]!.id, 'route')).toBe(input)
  })

  it('refuses a route in a note graph', () => {
    const notes = noteGraphFrom([{ id: 'transpose', type: 'transpose' }], [])
    const withKnob = { ...notes, nodes: [...notes.nodes, ...graph.nodes.filter((node) => node.id === 'knob')] }
    const wired = drawWire(withKnob, at('knob', 'out'), at('transpose', 'param:semitones'), { domain: 'notes' })
    expect(setWireRole(wired, wired.connections[0]!.id, 'route', { domain: 'notes' })).toBe(wired)
    expect(onlyWire(setWireRole(wired, wired.connections[0]!.id, 'route')).role).toBe('route')
  })

  it('a polarity is set and cleared on a route only', () => {
    const id = routed.connections[0]!.id
    const set = setRoutePolarity(routed, id, 'bipolar')
    expect(onlyWire(set).polarity).toBe('bipolar')
    expect(keys(onlyWire(setRoutePolarity(set, id, undefined)))).toEqual(['depth', 'from', 'id', 'role', 'to'])
    expect(setRoutePolarity(routed, id, undefined)).toBe(routed)
    expect(setRoutePolarity(bound, bound.connections[0]!.id, 'unipolar')).toBe(bound)
  })
})
