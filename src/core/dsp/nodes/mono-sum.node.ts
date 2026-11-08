import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ProcessContextV2 } from '../types'

/**
 * The explicit way back from stereo to mono: the average of the two channels.
 *
 * Node API v2 (ADR-0005): a `layout` node, two channels in and one out, both declared, so the plan is the adapter's whatever
 * `PatchNode.stereo` says.
 */
class MonoSum implements DspNodeV2 {
  reset(): void {}

  process({ frames }: ProcessContextV2, io: NodeIO): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const inputs = io.inputs[0]
    const left = inputs?.[0] ?? SILENT_BLOCK
    const right = inputs?.[1] ?? left
    for (let i = 0; i < frames; i++) out[i] = ((left[i] as number) + (right[i] as number)) * 0.5
  }
}

export const monoSumNode: NodeDefinitionV2 = {
  type: 'monoSum',
  label: 'Mono sum',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  // A plain mono output, not a modulation one: the registry names it in `monoPorts` for the v1 view.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 1 }],
  params: [],
  insertOnly: true,
  channels: 'layout',
  create: () => new MonoSum(),
}
