import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

const PARAMS: readonly ParamSpecV2[] = [{ id: 'pan', label: 'Pan', min: -1, max: 1, default: 0, step: 0.01 }]

/**
 * Places a mono signal in the stereo field with a constant-power law: the total power stays the same wherever it
 * sits, so it does not get louder or quieter as it moves. Centre is -3 dB in each channel.
 *
 * Node API v2 (ADR-0005): a `layout` node, one channel in and two out, both declared (ADR-0006 calls Pan a converter), so
 * the plan is the adapter's whatever `PatchNode.stereo` says. The law's two gains are worked out once per block, or per
 * frame under Pan's buffer.
 */
class Pan implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held } = this
    const current = held.current
    const varying = held.begin(params)
    let angle = (((current[0] as number) + 1) * Math.PI) / 4
    let left = Math.cos(angle)
    let right = Math.sin(angle)
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        angle = (((current[0] as number) + 1) * Math.PI) / 4
        left = Math.cos(angle)
        right = Math.sin(angle)
      }
      const x = input[i] as number
      outLeft[i] = x * left
      outRight[i] = x * right
    }
  }
}

export const panNode: NodeDefinitionV2 = {
  type: 'pan',
  label: 'Pan',
  // A plain mono input, not a modulation one: the registry names it in `monoPorts` for the v1 view.
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 1 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  insertOnly: true,
  channels: 'layout',
  create: () => new Pan(),
}
