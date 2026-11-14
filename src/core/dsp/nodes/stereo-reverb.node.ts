import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ProcessContext } from '../types'
import { scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { INPUT_GAIN, MAX_PREDELAY_SECONDS, REVERB_PARAMS, ReverbTank, STEREO_SPREAD, WET_GAIN, loopInto, reverbTailSeconds } from './reverb-tank'

const SIZE = 0
const DAMPING = 1
const PREDELAY = 2
const MIX = 3

/**
 * A reverb with a left and a right tank: the same Freeverb as the mono node, with the right tank's delays a little
 * longer, so even a mono source comes out wide (the two channels differ) while their sum is still a clean reverb.
 * Stereo in (a mono signal is heard in both channels), stereo out. Mix 0 passes the input through untouched.
 *
 * Node API v2 (ADR-0005): a `layout` node with two fixed channels in and out (the temporary form of v1's stereo ports
 * until I3a), reading and writing the planar channel views; otherwise as the mono reverb, in three passes.
 */
class StereoReverb implements DspNode {
  /** Every setting is a multiply-add, a rounding or the mix: read per frame, nothing to sample (ADR-0005 rule 3). */
  private readonly held = new HeldParams(REVERB_PARAMS, everyParam(REVERB_PARAMS))
  private readonly left: ReverbTank
  private readonly right: ReverbTank
  private readonly predelay: Float32Array
  private predelayIndex = 0
  /** Per frame of a block: the tanks' input and outputs, their feedback and damping, the mix. */
  private readonly fed = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly wetLeft = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly wetRight = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly loop = new Float64Array(2 * MAX_BLOCK_FRAMES)
  private readonly mixes = new Float64Array(MAX_BLOCK_FRAMES)

  constructor(sampleRate: number) {
    this.left = new ReverbTank(sampleRate)
    this.right = new ReverbTank(sampleRate, STEREO_SPREAD)
    this.predelay = new Float32Array(Math.ceil(MAX_PREDELAY_SECONDS * sampleRate) + 1)
  }

  reset(): void {
    this.held.reset()
    this.left.reset()
    this.right.reset()
    this.predelay.fill(0)
    this.predelayIndex = 0
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const inputs = io.inputs[0]
    const inLeft = inputs?.[0] ?? SILENT_BLOCK
    const inRight = inputs?.[1] ?? inLeft
    const { held, predelay, fed, wetLeft, wetRight, loop, mixes } = this
    const current = held.current
    const length = predelay.length
    const varying = held.begin(params)
    let delaySamples = Math.min(length - 1, Math.round(((current[PREDELAY] as number) / 1000) * sampleRate))
    if (varying === 0) loopInto(loop, 0, frames, current, SIZE, DAMPING)
    let predelayIndex = this.predelayIndex
    /** NaN once an input frame was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        loopInto(loop, i, i + 1, current, SIZE, DAMPING)
        delaySamples = Math.min(length - 1, Math.round(((current[PREDELAY] as number) / 1000) * sampleRate))
      }
      mixes[i] = current[MIX] as number
      // Both tanks hear the same mono sum, as in Freeverb; what makes the channels differ is the tanks.
      predelay[predelayIndex] = ((inLeft[i] as number) + (inRight[i] as number)) * 0.5
      poison += (inLeft[i] as number) * 0 + (inRight[i] as number) * 0
      const readIndex = (predelayIndex - delaySamples + length) % length
      fed[i] = (predelay[readIndex] as number) * INPUT_GAIN
      predelayIndex = (predelayIndex + 1) % length
    }
    this.predelayIndex = predelayIndex
    this.left.render(fed, wetLeft, loop, 0, frames)
    this.right.render(fed, wetRight, loop, 0, frames)
    // Rule 4: what isn't finite in the predelay and the tanks goes back to 0 at the block's end, before it comes round.
    const scrub = poison !== poison
    if (scrub) scrubNonFinite(predelay)
    this.left.guard(scrub)
    this.right.guard(scrub)
    for (let i = 0; i < frames; i++) {
      const mix = mixes[i] as number
      outLeft[i] = (inLeft[i] as number) * (1 - mix) + (wetLeft[i] as number) * WET_GAIN * mix
      outRight[i] = (inRight[i] as number) * (1 - mix) + (wetRight[i] as number) * WET_GAIN * mix
    }
  }
}

export const stereoReverbNode: NodeDefinition = {
  type: 'stereoReverb',
  label: 'Stereo reverb',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: REVERB_PARAMS,
  shared: true,
  insertOnly: true,
  channels: 'layout',
  // At the settings; the right tank's longer delays ring a little longer.
  tailSeconds: ({ sampleRate }: NodeSetup, values: Float64Array) => reverbTailSeconds(sampleRate, values, STEREO_SPREAD),
  create: ({ sampleRate }) => new StereoReverb(sampleRate),
}
