import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { type DownmixMatrix, MAX_CHANNELS, balanceGains, downmixInto, downmixMatrix, layoutOf, placeGains } from '../layout'
import { HeldParams } from './held-params'
import { fixedUnits } from './build-units'

const PARAMS: readonly ParamSpec[] = [{ id: 'pan', label: 'Pan', min: -1, max: 1, default: 0, step: 0.01 }]

/**
 * Places a mono signal in the stereo field with a constant-power law: the total power stays the same wherever it
 * sits, so it does not get louder or quieter as it moves. Centre is -3 dB in each channel. A stereo signal is balanced
 * instead, as the channel strip's pan balances it: the same curve scaled to unity at the centre, so Pan at 0 leaves it as it
 * is and turning it one way turns the other channel down.
 *
 * Node API v2 (ADR-0005): a `layout` node (ADR-0006 calls Pan a converter) whose input takes what reaches it and whose output
 * is two channels. One channel is placed (`placeGains`), two are balanced (`balanceGains`, ADR-0006 rule 3: one curve, two
 * normalizations), each channel by its own gain; a wider input is first downmixed to stereo by the table (matrices made in
 * `create`, into scratch channels of its own) and balanced. The law's two gains are worked out once per
 * block. Under Pan's buffer they are worked out (a `cos` and a `sin`) at the last frame of each stretch of 16 frames and
 * ramped linearly to it from the stretch before, the first from the value held before the block: rule 3's cadence for a
 * derive that costs, and no step in the gains (I1 worked the law out every frame). Between stretch ends the two gains are a
 * chord of the law's arc, so the power dips a little where the pan moves fast: 0.04 dB at most for a ramp from end to end
 * within one block, but up to 3 dB mid-stretch for a buffer that jumps from end to end inside a stretch; none at the stretch
 * ends.
 */
class Pan implements DspNode {
  /** Pan makes the law's gains (a `cos` and a `sin`): sampled, the gains ramped between stretches. */
  private readonly held = new HeldParams(PARAMS, [])
  /** The law's left and right gains from `placeGains`, written in place: a call that returned them as numbers could box them. */
  private readonly gains = new Float64Array(2)
  /** By the input's channels less three: the table's matrix from `layoutOf` that count into stereo, for an input wider than two. */
  private readonly wider: readonly DownmixMatrix[] = Array.from({ length: MAX_CHANNELS - 2 }, (_, k) => downmixMatrix(layoutOf(k + 3), 'stereo'))
  /** Where a wider input's stereo downmix is written. */
  private readonly stereo: readonly Float32Array[] = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const given = io.inputs[0]
    // One channel is placed and two or more are balanced, each in a method of its own, so the mono loops stay as they were
    // before Pan took stereo.
    if (given && given.length > 1) this.balance(frames, given, outLeft, outRight, params)
    else this.place(frames, given?.[0] ?? SILENT_BLOCK, outLeft, outRight, params)
  }

  /** A mono input placed at constant power (`placeGains`). */
  private place(frames: number, input: Float32Array, outLeft: Float32Array, outRight: Float32Array, params: ParamFrame): void {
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

  /** A stereo input balanced on the strip's curve (`balanceGains`), each channel by its own gain; a wider one downmixed to stereo first. */
  private balance(frames: number, given: readonly Float32Array[], outLeft: Float32Array, outRight: Float32Array, params: ParamFrame): void {
    if (given.length > 2) downmixInto(this.wider[given.length - 3] as DownmixMatrix, given, this.stereo, frames)
    const inputs = given.length > 2 ? this.stereo : given
    const inLeft = inputs[0] as Float32Array
    const inRight = inputs[1] as Float32Array
    const { held } = this
    const current = held.current
    const varying = held.begin(params)
    const { gains } = this
    balanceGains(current[0] as number, gains)
    let left = gains[0] as number
    let right = gains[1] as number
    if (varying === 0) {
      for (let i = 0; i < frames; i++) {
        outLeft[i] = (inLeft[i] as number) * left
        outRight[i] = (inRight[i] as number) * right
      }
      return
    }
    for (let start = 0; start < frames; start += MODULATION_BLOCK) {
      const end = stretchEnd(start, frames)
      held.sample(end)
      balanceGains(current[0] as number, gains)
      const toLeft = gains[0] as number
      const toRight = gains[1] as number
      const span = end - start + 1
      const stepLeft = (toLeft - left) / span
      const stepRight = (toRight - right) / span
      for (let i = start; i < end; i++) {
        left += stepLeft
        right += stepRight
        outLeft[i] = (inLeft[i] as number) * left
        outRight[i] = (inRight[i] as number) * right
      }
      left = toLeft
      right = toRight
      outLeft[end] = (inLeft[end] as number) * left
      outRight[end] = (inRight[end] as number) * right
    }
  }
}

export const PAN_TYPE = 'pan'

export const panNode: NodeDefinition = {
  type: PAN_TYPE,
  label: 'Pan',
  // What reaches it: one channel is placed, two are balanced.
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  channels: 'layout',
  // Bypassed, its input passes through the downmix table to its output's width (ADR-0008 rule 2, ADR-0006; I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // Its scratch channels: two to three light nodes' work to make (the build harness).
  buildUnits: fixedUnits(3),
  create: () => new Pan(),
}
