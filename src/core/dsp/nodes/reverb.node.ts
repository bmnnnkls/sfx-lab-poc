import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ProcessContext } from '../types'
import { scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { INPUT_GAIN, MAX_PREDELAY_SECONDS, REVERB_PARAMS as PARAMS, ReverbTank, WET_GAIN, loopInto, reverbTailSeconds } from './reverb-tank'

const SIZE = 0
const DAMPING = 1
const PREDELAY = 2
const MIX = 3

/**
 * Freeverb-style reverb: eight damped feedback combs in parallel smear the input into a dense tail,
 * four allpasses in series diffuse it. Mono in, mono out. Mix 0 passes the input through untouched.
 *
 * Node API v2 (ADR-0005): the tank's delay lines, the predelay line (as long as the longest predelay) and the block's
 * scratch are allocated in `create`. A block goes through in three passes, which is what the one loop did since nothing
 * feeds back past the tank: the predelay (the tank's input), the tank, the mix. What the settings make of the feedback,
 * damping, predelay and mix is worked out once per block, or per frame under a parameter buffer, as the frame-at-a-time
 * re-run did. One channel (`mono`): the plan never lifts it, and it takes no `PatchNode.channels`.
 */
class Reverb implements DspNode {
  /** Every setting is a multiply-add, a rounding or the mix: read per frame, nothing to sample (ADR-0005 rule 3). */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly tank: ReverbTank
  private readonly predelay: Float32Array
  private predelayIndex = 0
  /** Per frame of a block: the tank's input and output, its feedback and damping, the mix. */
  private readonly fed = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly wet = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly loop = new Float64Array(2 * MAX_BLOCK_FRAMES)
  private readonly mixes = new Float64Array(MAX_BLOCK_FRAMES)

  constructor(sampleRate: number) {
    this.tank = new ReverbTank(sampleRate)
    this.predelay = new Float32Array(Math.ceil(MAX_PREDELAY_SECONDS * sampleRate) + 1)
  }

  reset(): void {
    this.held.reset()
    this.tank.reset()
    this.predelay.fill(0)
    this.predelayIndex = 0
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held, predelay, fed, wet, loop, mixes } = this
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
      predelay[predelayIndex] = input[i] as number
      poison += (input[i] as number) * 0
      const readIndex = (predelayIndex - delaySamples + length) % length
      fed[i] = (predelay[readIndex] as number) * INPUT_GAIN
      predelayIndex = (predelayIndex + 1) % length
    }
    this.predelayIndex = predelayIndex
    this.tank.render(fed, wet, loop, 0, frames)
    // Rule 4: what isn't finite in the predelay and the tank goes back to 0 at the block's end, before it comes round.
    const scrub = poison !== poison
    if (scrub) scrubNonFinite(predelay)
    this.tank.guard(scrub)
    for (let i = 0; i < frames; i++) {
      const dry = input[i] as number
      const mix = mixes[i] as number
      out[i] = dry * (1 - mix) + (wet[i] as number) * WET_GAIN * mix
    }
  }
}

export const reverbNode: NodeDefinition = {
  type: 'reverb',
  label: 'Reverb',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  shared: true,
  channels: 'mono',
  // At the settings: about 0.07 s at the smallest Size, 2.9 s at the defaults, 23 s at the largest Size and full Mix.
  tailSeconds: ({ sampleRate }: NodeSetup, values: Float64Array) => reverbTailSeconds(sampleRate, values),
  create: ({ sampleRate }) => new Reverb(sampleRate),
}
