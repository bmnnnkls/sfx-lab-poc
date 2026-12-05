import { describe, expect, it } from 'vitest'
import { type Patch, addNode, connect, createNode, describeNode } from '@core'
import { drivenParams, visibleShape } from './visible-shape'

const setup = () => {
  const control = createNode('control', 0, 0)
  const filter = createNode('filter', 0, 0)
  let patch: Patch = [control, filter].reduce(addNode, { nodes: [], connections: [] } as Patch)
  patch = connect(patch, { node: control.id, port: 'out' }, { node: filter.id, port: 'param:resonance' })
  return { control, filter, patch, shape: describeNode(filter)! }
}

describe('visibleShape', () => {
  it('hides unwired sockets, keeps wired ones and every ordinary port, in order', () => {
    const { filter, patch, shape } = setup()
    const shown = visibleShape(shape, filter.id, patch, false)
    expect(shown.inputs.map((port) => port.id)).toEqual(['in', 'param:resonance'])
    expect(shown.outputs).toBe(shape.outputs)
  })

  it('shows every socket when asked, as the same object', () => {
    const { filter, patch, shape } = setup()
    expect(visibleShape(shape, filter.id, patch, true)).toBe(shape)
  })

  it('is the node shape itself for a node with no sockets to hide', () => {
    const { control, patch } = setup()
    const shape = describeNode(control)!
    expect(visibleShape(shape, control.id, patch, false)).toBe(shape)
  })

  it('lists the driven parameters with what drives them', () => {
    const { filter, control, patch, shape } = setup()
    const titleOf = (id: string) => (id === control.id ? 'Control' : 'Other')
    expect([...drivenParams(filter.id, shape, patch, titleOf)]).toEqual([['resonance', 'Control']])
    expect(drivenParams(control.id, describeNode(control)!, patch, titleOf).size).toBe(0)
  })

  it('does not list a parameter that has only routes, though its socket is drawn', () => {
    const { filter, control, patch, shape } = setup()
    const routed = connect(patch, { node: control.id, port: 'out' }, { node: filter.id, port: 'param:cutoff' }, { role: 'route', depth: 0.5 })
    expect([...drivenParams(filter.id, shape, routed, () => 'Control')]).toEqual([['resonance', 'Control']])
    expect(visibleShape(shape, filter.id, routed, false).inputs.map((port) => port.id)).toEqual(['in', 'param:cutoff', 'param:resonance'])
  })

  it('names each driver once, however many wires it has', () => {
    const { filter, control, patch, shape } = setup()
    const twice = connect(patch, { node: control.id, port: 'out' }, { node: filter.id, port: 'param:cutoff' })
    expect([...drivenParams(filter.id, shape, twice, () => 'Control')].map(([, from]) => from)).toEqual(['Control', 'Control'])
  })

  it('keeps the socket of a main-input parameter (a pitched node’s pitch) in its place with Sockets off, wired or not', () => {
    for (const [type, expected] of [['oscillator', ['param:pitch', 'pm', 'fm', 'sync']], ['sampler', ['param:pitch', 'gate']], ['comb', ['in', 'param:pitch']]] as const) {
      const node = createNode(type, 0, 0)
      const patch: Patch = { nodes: [node], connections: [] }
      expect(visibleShape(describeNode(node)!, node.id, patch, false).inputs.map((port) => port.id), type).toEqual(expected)
    }
  })
})
