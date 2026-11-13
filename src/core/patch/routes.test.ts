import { describe, expect, it } from 'vitest'
import { filterModule, moduleRoutedPatch, routedPatch } from '../examples'
import { addNode, boundParams, canConnect, connect, createNode, disconnect, flattenPatch, createModuleUse, groupIntoModule, noteGraphFrom, randomizeParams, resolveParams, rewire, routeTail } from '.'
import type { Patch, PatchConnection } from './types'

const wire = (patch: Patch, from: string, to: string): PatchConnection =>
  patch.connections.find((c) => `${c.from.node}.${c.from.port}` === from && `${c.to.node}.${c.to.port}` === to)!
const keys = (c: PatchConnection) => Object.keys(c).sort()

describe('the wire fields in the DSL', () => {
  it('@depth makes a route, and u or b after it sets the polarity', () => {
    const patch = routedPatch()
    expect(wire(patch, 'lfo.out', 'filter.param:cutoff')).toMatchObject({ role: 'route', depth: 0.4, polarity: 'unipolar' })
    expect(wire(patch, 'lfo2.out', 'filter.param:resonance')).toMatchObject({ role: 'route', depth: -0.25 })
    expect(keys(wire(patch, 'lfo2.out', 'filter.param:resonance'))).toEqual(['depth', 'from', 'id', 'role', 'to'])
    expect(wire(filterModule().patch, 'lfo.out', 'filter.param:resonance')).toMatchObject({ role: 'route', depth: 0.3, polarity: 'bipolar' })
  })

  it('a wire without @ is a binding and carries none of the fields', () => {
    expect(keys(wire(routedPatch(), 'lfo2.uni', 'osc.param:detune'))).toEqual(['from', 'id', 'to'])
  })
})

describe('connecting a route', () => {
  const base: Patch = ['lfo', 'filter', 'multiply'].reduce((patch, type) => addNode(patch, { ...createNode(type, 0, 0), id: type }), { nodes: [], connections: [] } as Patch)
  const lfo = { node: 'lfo', port: 'out' }
  const cutoff = { node: 'filter', port: 'param:cutoff' }

  it('keeps the role, the depth and the polarity', () => {
    const next = connect(base, lfo, cutoff, { id: 'r', role: 'route', depth: -0.5, polarity: 'bipolar' })
    expect(next.connections).toEqual([{ id: 'r', from: lfo, to: cutoff, role: 'route', depth: -0.5, polarity: 'bipolar' }])
  })

  it('clamps the depth to -1..1 and reads a missing or not finite one as 0', () => {
    const depthOf = (depth: number | undefined) => connect(base, lfo, cutoff, { role: 'route', depth }).connections[0]?.depth
    expect([depthOf(7), depthOf(-7), depthOf(undefined), depthOf(Number.NaN), depthOf(Infinity), depthOf(-0)]).toEqual([1, -1, 0, 0, 0, 0])
    expect(Object.is(depthOf(-0), 0)).toBe(true)
  })

  it('stores neither depth nor polarity on a binding, whatever it is given', () => {
    const next = connect(base, lfo, cutoff, { depth: 0.5, polarity: 'unipolar' })
    expect(keys(next.connections[0]!)).toEqual(['from', 'id', 'to'])
  })

  it('goes only into a parameter socket', () => {
    expect(canConnect(base, lfo, cutoff, [], { role: 'route' })).toBe(true)
    expect(canConnect(base, lfo, { node: 'filter', port: 'in' }, [], { role: 'route' })).toBe(false)
    expect(canConnect(base, lfo, { node: 'filter', port: 'cutoff' }, [], { role: 'route' })).toBe(false)
    // The same wire as a binding is fine: the audio input takes any signal.
    expect(canConnect(base, lfo, { node: 'filter', port: 'in' })).toBe(true)
  })

  it('never goes into a bindingsOnly parameter, which a binding may', () => {
    const operand = { node: 'multiply', port: 'param:a' }
    expect(canConnect(base, lfo, operand)).toBe(true)
    expect(canConnect(base, lfo, operand, [], { role: 'route' })).toBe(false)
    expect(connect(base, lfo, operand, { role: 'route', depth: 0.5 })).toBe(base)
  })

  it('never goes in a note graph, where a binding may', () => {
    const graph = noteGraphFrom([{ id: 'transpose', type: 'transpose' }], [])
    const control = addNode(graph, { ...createNode('control', 0, 0), id: 'knob' })
    const knob = { node: 'knob', port: 'out' }, semitones = { node: 'transpose', port: 'param:semitones' }
    expect(canConnect(control, knob, semitones, [], { domain: 'notes' })).toBe(true)
    expect(canConnect(control, knob, semitones, [], { role: 'route', domain: 'notes' })).toBe(false)
    expect(connect(control, knob, semitones, { role: 'route', depth: 0.5, domain: 'notes' })).toBe(control)
    // The graph's domain is the caller's to say: the same graph asked as a graph of sound takes it, as a module's inside does.
    expect(canConnect(control, knob, semitones, [], { role: 'route' })).toBe(true)
  })

  it('leaves one wire between two ports, whichever role either has', () => {
    const route = connect(base, lfo, cutoff, { role: 'route', depth: 0.5 })
    expect(connect(route, lfo, cutoff)).toBe(route)
    expect(connect(route, lfo, cutoff, { role: 'route', depth: 0.2 })).toBe(route)
    const binding = connect(base, lfo, cutoff)
    expect(connect(binding, lfo, cutoff, { role: 'route', depth: 0.5 })).toBe(binding)
  })

  it('goes into a module use only where the port is a socket inside', () => {
    const module = filterModule(), patch = moduleRoutedPatch(module)
    // The patch already has `lfo.out` routed there; the other output is a pair of ports of its own.
    const source = { node: 'lfo', port: 'uni' }
    expect(canConnect(patch, source, { node: 'use', port: 'filter:param:cutoff' }, [module], { role: 'route' })).toBe(true)
    expect(canConnect(patch, source, { node: 'use', port: 'filter:in' }, [module], { role: 'route' })).toBe(false)
  })
})

describe('copying a wire', () => {
  const route: PatchConnection = { id: 'r', from: { node: 'a', port: 'out' }, to: { node: 'b', port: 'param:x' }, role: 'route', depth: 0.25, polarity: 'bipolar' }

  it('moves its ends and keeps its route fields', () => {
    expect(rewire(route, { id: 'new', to: { node: 'c', port: 'param:y' } })).toEqual({ ...route, id: 'new', to: { node: 'c', port: 'param:y' } })
    expect(rewire(route, {})).toEqual(route)
  })

  it('gives a binding exactly its three fields', () => {
    expect(keys(rewire({ id: 'b', from: route.from, to: route.to }, { id: 'c' }))).toEqual(['from', 'id', 'to'])
  })

  it('adds a route to a signature tuple and nothing for a binding', () => {
    expect(routeTail(route)).toEqual(['route', 'bipolar'])
    expect(routeTail({ role: 'route' })).toEqual(['route', null])
    expect(routeTail({})).toEqual([])
  })
})

describe('bound or routed', () => {
  it('lists the parameters that have a binding, not those that have only routes', () => {
    const patch = routedPatch()
    expect([...boundParams(patch, 'filter')]).toEqual([])
    expect([...boundParams(patch, 'osc')]).toEqual(['detune'])
    const bound = connect(patch, { node: 'lfo', port: 'uni' }, { node: 'filter', port: 'param:cutoff' }, { id: 'binding' })
    // The pair of ports differs (uni, not out), so a binding joins the route.
    expect([...boundParams(bound, 'filter')]).toEqual(['cutoff'])
    expect([...boundParams(disconnect(bound, 'binding'), 'filter')]).toEqual([])
  })

  it('is empty for a module use, whose ports are not parameters', () => {
    expect([...boundParams(moduleRoutedPatch(), 'use')]).toEqual([])
  })
})

describe('the values a node works with', () => {
  const knob = (id: string, value: number) => ({ ...createNode('control', 0, 0), id, params: { ...createNode('control', 0, 0).params, value, min: 0, max: 20000, default: value } })
  const patch = (cutoffRole: 'binding' | 'route'): Patch => {
    let next = [knob('bound', 1000), knob('routed', 5000), { ...createNode('filter', 0, 0), id: 'filter' }].reduce(addNode, { nodes: [], connections: [] } as Patch)
    next = connect(next, { node: 'routed', port: 'out' }, { node: 'filter', port: 'param:cutoff' }, cutoffRole === 'route' ? { role: 'route', depth: 0.5 } : {})
    return cutoffRole === 'route' ? connect(next, { node: 'bound', port: 'out' }, { node: 'filter', port: 'param:resonance' }) : next
  }

  it('sums bindings only: a route does not replace or add to what resolveParams shows', () => {
    const routed = resolveParams(patch('route'), 'filter')
    expect(routed.values.cutoff).toBe(createNode('filter', 0, 0).params.cutoff)
    expect(routed.moving.size).toBe(0)
    expect(resolveParams(patch('binding'), 'filter').values.cutoff).toBe(5000)
  })
})

describe('randomizing', () => {
  it('re-rolls a parameter that has only routes, and leaves a bound one alone', () => {
    const lfo = { ...createNode('lfo', 0, 0), id: 'lfo' }, filter = { ...createNode('filter', 0, 0), id: 'filter' }
    let patch = [lfo, filter].reduce(addNode, { nodes: [], connections: [] } as Patch)
    patch = connect(patch, { node: 'lfo', port: 'out' }, { node: 'filter', port: 'param:cutoff' }, { role: 'route', depth: 0.5 })
    patch = connect(patch, { node: 'lfo', port: 'uni' }, { node: 'filter', port: 'param:resonance' })
    const next = randomizeParams(patch, [], { seed: 5 })
    const filterOf = (p: Patch) => p.nodes.find((n) => n.id === 'filter')!.params
    expect(filterOf(next).cutoff).not.toBe(filterOf(patch).cutoff)
    expect(filterOf(next).resonance).toBe(filterOf(patch).resonance)
    expect(next.connections).toBe(patch.connections)
  })
})

describe('expanding modules', () => {
  const routesOf = (patch: Patch) => patch.connections.filter((c) => c.role === 'route').map(({ id: _id, ...rest }) => rest)

  it('keeps a route inside a module definition, its ends moved to the inner nodes', () => {
    const module = filterModule()
    const flat = flattenPatch({ nodes: [{ ...createModuleUse(module, 0, 0), id: 'use' }], connections: [] }, [module])
    expect(routesOf(flat)).toEqual([{ from: { node: 'use/lfo', port: 'out' }, to: { node: 'use/filter', port: 'param:resonance' }, role: 'route', depth: 0.3, polarity: 'bipolar' }])
  })

  it('keeps a route on a module input, pointed at the socket inside', () => {
    const module = filterModule()
    const flat = flattenPatch(moduleRoutedPatch(module), [module])
    expect(routesOf(flat)).toContainEqual({ from: { node: 'lfo', port: 'out' }, to: { node: 'use/filter', port: 'param:cutoff' }, role: 'route', depth: -0.5, polarity: 'unipolar' })
    expect(routesOf(flat)).toHaveLength(2)
    // The cutoff has a route and no binding: its knob stays live.
    expect([...boundParams(flat, 'use/filter')]).toEqual([])
  })

  it('keeps the route when nodes are grouped into a module, inside it and across its edge', () => {
    const patch = routedPatch()
    const inside = groupIntoModule(patch, ['filter', 'lfo'], 'Group', [])!
    expect(routesOf(inside.module.patch)).toEqual([{ from: { node: 'lfo', port: 'out' }, to: { node: 'filter', port: 'param:cutoff' }, role: 'route', depth: 0.4, polarity: 'unipolar' }])
    // lfo2 stays outside: its route into the filter crosses the group's edge.
    const crossing = routesOf(inside.patch)
    expect(crossing).toEqual([{ from: { node: 'lfo2', port: 'out' }, to: { node: inside.use.id, port: 'filter:param:resonance' }, role: 'route', depth: -0.25 }])
    expect(routesOf(flattenPatch(inside.patch, [inside.module]))).toHaveLength(2)
  })
})
