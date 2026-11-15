import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { placeGains } from '../layout'
import { HeldParams } from './held-params'

const PARAMS: readonly ParamSpec[] = [{ id: 'pan', label: 'Pan', min: -1, max: 1, default: 0, step: 0.01 }]

/**
 * Places a mono signal in the stereo field with a constant-power law: the total power stays the same wherever it
 * sits, so it does not get louder or quieter as it moves. Centre is -3 dB in each channel.
 *
 * Node API v2 (ADR-0005): a `layout` node, one channel in and two out, both declared (ADR-0006 calls Pan a converter), so
 * the plan is the same whatever `PatchNode.stereo` says. The law's two gains are worked out once per block. Under Pan's
 * buffer they are worked out (a `cos` and a `sin`) at the last frame of each stretch of 16 frames and ramped linearly to
 * it from the stretch before, the first from the value held before the block: rule 3's cadence for a derive that costs,
 * and no step in the gains (I1 worked the law out every frame). Between stretch ends the two gains are a chord of the
 * law's arc, so the power dips a little where the pan moves fast: 0.04 dB at most for a ramp from end to end within one
 * block, but up to 3 dB mid-stretch for a buffer that jumps from end to end inside a stretch; none at the stretch ends.
 */
class Pan implements DspNode {
  /** Pan makes the law's gains (a `cos` and a `sin`): sampled, the gains ramped between stretches. */
  private readonly held = new HeldParams(PARAMS, [])
  /** The law's left and right gains from `placeGains`, written in place: a call that returned them as numbers could box them. */
  private readonly gains = new Float64Array(2)

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held } = this
    const current = held.current
    const varying = held.begin(params)
    // The law is `placeGains` in the layout module (ADR-0006 rule 3).
    const { gains } = this
    placeGains(current[0] as number, gains)
    let left = gains[0] as number
    let right = gains[1] as number
    if (varying === 0) {
      for (let i = 0; i < frames; i++) {
        const x = input[i] as number
        outLeft[i] = x * left
        outRight[i] = x * right
      }
      return
    }
    for (let start = 0; start < frames; start += MODULATION_BLOCK) {
      const end = stretchEnd(start, frames)
      held.sample(end)
      placeGains(current[0] as number, gains)
      const toLeft = gains[0] as number
      const toRight = gains[1] as number
      const span = end - start + 1
      const stepLeft = (toLeft - left) / span
      const stepRight = (toRight - right) / span
      for (let i = start; i < end; i++) {
        left += stepLeft
        right += stepRight
        const x = input[i] as number
        outLeft[i] = x * left
        outRight[i] = x * right
      }
      // The stretch's last frame on the law itself, so the ramp never drifts from it.
      left = toLeft
      right = toRight
      const x = input[end] as number
      outLeft[end] = x * left
      outRight[end] = x * right
    }
  }
}

export const panNode: NodeDefinition = {
  type: 'pan',
  label: 'Pan',
  // A plain mono input.
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 1 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  insertOnly: true,
  channels: 'layout',
  create: () => new Pan(),
}
