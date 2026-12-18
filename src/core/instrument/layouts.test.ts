import { describe, expect, it } from 'vitest'
import { type Patch, noteGraphFrom } from '../patch'
import { compileGraphPlan } from './plan'

/** The I3a plan's step 6: a graph's end has its owner's layout (ADR-0006 rule 5); a wider signal reaching it is downmixed and the plan says so. */

const SETTINGS = { sampleRate: 48000 }

describe('Track out at the owner’s layout', () => {
  const plain = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
  /** *Track in* fixed at two channels, so a stereo signal reaches *Track out*. */
  const stereo: Patch = { ...plain, nodes: plain.nodes.map((node) => (node.id === 'in' ? { ...node, channels: 2 } : node)) }
  const out = (patch: Patch, end: number) => compileGraphPlan(patch, SETTINGS, 2, end).stage.nodes.find((node) => node.id === 'out')!

  it('marks the downmix of a stereo signal into a mono end: a sum with a matrix for that source, and none at a stereo end', () => {
    const sums = out(stereo, 1).sums
    expect(sums).toHaveLength(1)
    expect(sums[0]!.downmix?.[0]).not.toBeNull()
    expect(out(stereo, 2).sums).toEqual([])
  })

  it('reads a mono signal in place at a mono end, and widens it at a stereo end', () => {
    const mono = compileGraphPlan(plain, SETTINGS, 1, 1)
    expect(mono.stage.nodes.find((node) => node.id === 'out')!.sums).toEqual([])
    expect(mono.buffers[mono.out]!.channels).toBe(1)
    const wide = compileGraphPlan(plain, SETTINGS, 1, 2)
    expect(wide.stage.nodes.find((node) => node.id === 'out')!.sums).toHaveLength(1)
    expect(wide.buffers[wide.out]!.channels).toBe(2)
  })

  it('gives Return in, Group in and Master in the width their owner hands them, two when it hands none', () => {
    for (const type of ['returnIn', 'groupIn', 'masterIn']) {
      const patch = noteGraphFrom([{ id: 'in', type }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
      const widthOf = (input?: number) => {
        const plan = compileGraphPlan(patch, SETTINGS, input, input ?? 2)
        return plan.buffers[plan.stage.nodes.find((node) => node.id === 'in')!.outputs[0]!]!.channels
      }
      expect([widthOf(), widthOf(1), widthOf(2)], type).toEqual([2, 1, 2])
    }
  })
})
