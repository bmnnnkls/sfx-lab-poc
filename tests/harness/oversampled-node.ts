import { SILENT_BLOCK } from '../../src/core/dsp/block'
import { oversamplingFactor } from '../../src/core/dsp/types'
import { registerTestNodeDefinition } from '../../src/core/dsp/registry'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ProcessContext, Quality } from '../../src/core/dsp/types'

/*
 * A node that declares `oversampling`, for the tests of the quality setting (I5 step 4): no shipped node does yet. It passes its input
 * through unchanged and records each `create`: the quality its setup read and the factor it would run at. It is findable by its type
 * while registered (`registerTestNodeDefinition`) and is no part of the palette, the docs or the pinned signatures.
 */

export const OVERSAMPLED_TYPE = 'testOversampled'

export interface Created {
  readonly quality: Quality
  readonly factor: 1 | 2 | 4
}

/** What the registered node was built with, in order of creation. */
export const created: Created[] = []

class PassThrough implements DspNode {
  reset(): void {}
  process({ frames }: ProcessContext, io: NodeIO, _params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    for (let i = 0; i < frames; i++) out[i] = input[i] as number
  }
}

/** The node's definition, declaring `declared` as the factor it runs at under `normal`. */
export const oversampledNode = (declared: 1 | 2 | 4): NodeDefinition => ({
  type: OVERSAMPLED_TYPE,
  label: 'Test oversampled',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  channels: 'lift',
  oversampling: declared,
  create: (setup: NodeSetup) => {
    created.push({ quality: setup.quality, factor: oversamplingFactor(declared, setup.quality) })
    return new PassThrough()
  },
})

/** Registers the node declaring `declared` and empties `created`; returns what takes it out again (call it in `afterEach`). */
export const registerOversampled = (declared: 1 | 2 | 4): (() => void) => {
  created.length = 0
  return registerTestNodeDefinition(oversampledNode(declared))
}
