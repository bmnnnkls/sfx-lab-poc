import { type Patch, addNode, createNode, drawWire, moveNode, setNodeChannels, setNodeParam } from '@core'
import { describe, expect, it } from 'vitest'
import { wireKey } from './wire-key'

describe('the key the wire widths are worked out under', () => {
  const base = drawWire(
    ['oscillator', 'filter', 'downmix'].reduce((patch, type) => addNode(patch, { ...createNode(type, 0, 0), id: type }), { nodes: [], connections: [] } as Patch),
    { node: 'oscillator', port: 'out' },
    { node: 'filter', port: 'in' },
  )

  it('holds still through a move and a parameter that changes no width, and moves with the structure', () => {
    const key = wireKey(base)
    expect(wireKey(moveNode(base, 'filter', 50, 60))).toBe(key)
    expect(wireKey(setNodeParam(base, 'filter', 'cutoff', 900))).toBe(key)
    expect(wireKey(setNodeChannels(base, 'filter', 1))).not.toBe(key)
    expect(wireKey(setNodeParam(base, 'downmix', 'layout', 1))).not.toBe(key)
    expect(wireKey(addNode(base, { ...createNode('gain', 0, 0), id: 'gain' }))).not.toBe(key)
    expect(wireKey({ ...base, connections: [] })).not.toBe(key)
  })

  it('moves with a node’s sample, a module use’s module and its settings, and a wire’s ports', () => {
    const sampled = addNode(base, { ...createNode('sampler', 0, 0), id: 'smp', sampleId: 'a' })
    expect(wireKey({ ...sampled, nodes: sampled.nodes.map((node) => (node.id === 'smp' ? { ...node, sampleId: 'b' } : node)) })).not.toBe(wireKey(sampled))
    const use = { id: 'use', type: 'module', moduleId: 'm1', x: 0, y: 0, params: { k: 0.2 } }
    const used: Patch = { ...base, nodes: [...base.nodes, use] }
    const key = wireKey(used)
    expect(wireKey({ ...used, nodes: used.nodes.map((node) => (node.id === 'use' ? { ...node, moduleId: 'm2' } : node)) })).not.toBe(key)
    expect(wireKey({ ...used, nodes: used.nodes.map((node) => (node.id === 'use' ? { ...node, params: { k: 0.9 } } : node)) })).not.toBe(key)
    const wire = base.connections[0]!
    expect(wireKey({ ...base, connections: [{ ...wire, to: { ...wire.to, port: 'cutoff' } }] })).not.toBe(wireKey(base))
    expect(wireKey({ ...base, connections: [{ ...wire, from: { ...wire.from, node: 'downmix' } }] })).not.toBe(wireKey(base))
  })
})
