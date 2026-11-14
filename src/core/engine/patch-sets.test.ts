import { describe, expect, it } from 'vitest'
import type { Patch } from '../patch'
import { PatchSets } from './patch-sets'

const patch: Patch = {
  nodes: [
    { id: 'l', type: 'lfo', x: 0, y: 0, params: { rate: 2 } },
    { id: 'g', type: 'gain', x: 0, y: 0, params: { gain: 0.5 } },
  ],
  connections: [
    { id: 'b', from: { node: 'l', port: 'out' }, to: { node: 'g', port: 'in' } },
    { id: 'r', from: { node: 'l', port: 'out' }, to: { node: 'g', port: 'param:gain' }, role: 'route', depth: 0.25 },
  ],
}

describe('the values set on an instrument’s patch, kept beside it', () => {
  it('are written into the patch when it is built again, the last of each, and then forgotten', () => {
    const sets = new PatchSets(patch)
    const io = new Float64Array(1)
    for (const value of [0.7, 0.9]) {
      io[0] = value
      expect(sets.setParam('g', 'gain', io, 0)).toBe(true)
    }
    io[0] = -0.5
    expect(sets.setDepth('r', io, 0)).toBe(true)
    const applied = sets.applyTo(patch)
    expect(applied.nodes.find((node) => node.id === 'g')!.params).toEqual({ gain: 0.9 })
    expect(applied.connections.find((wire) => wire.id === 'r')!.depth).toBe(-0.5)
    expect(patch.nodes.find((node) => node.id === 'g')!.params).toEqual({ gain: 0.5 }) // the patch given is not changed
    expect(sets.applyTo(applied)).toBe(applied) // nothing kept any more
  })

  it('keep nothing for a node, a parameter or a route the patch does not have, or for a binding', () => {
    const sets = new PatchSets(patch)
    const io = Float64Array.of(1)
    expect([sets.setParam('x', 'gain', io, 0), sets.setParam('g', 'nope', io, 0), sets.setDepth('b', io, 0), sets.setDepth('x', io, 0)]).toEqual([false, false, false, false])
    expect(sets.applyTo(patch)).toBe(patch)
  })
})
