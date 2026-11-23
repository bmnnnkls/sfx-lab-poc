import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { INPUT_GAIN, MAX_PREDELAY_SECONDS, REVERB_PARAMS, ReverbTank, WET_GAIN, loopInto, reverbTailSeconds, spreadOffset } from './reverb-tank'
import { unitsAtRate } from './build-units'

const PARAMS: readonly ParamSpec[] = [
  ...REVERB_PARAMS,
  // Structural (ADR-0005): a tank's line lengths are set when it is built, so a change rebuilds the graph (ADR-0010).
  { id: 'spread', label: 'Spread', min: 0, max: 1, default: 0, step: 0.01, structural: true },
]

const SIZE = 0
const DAMPING = 1
const PREDELAY = 2
const MIX = 3
const SPREAD = 4

/**
 * Freeverb-style reverb: eight damped feedback combs in parallel smear the input into a dense tail,
 * four allpasses in series diffuse it. Mix 0 passes the input through untouched.
 *
 * Node API v2 (ADR-0005): the tank's delay lines, the predelay line (as long as the longest predelay) and the block's
 * scratch are allocated in `create`. A block goes through in three passes, which is what the one loop did since nothing
 * feeds back past the tank: the predelay (the tank's input), the tank, the mix. What the settings make of the feedback,
 * damping, predelay and mix is worked out once per block, or per frame under a parameter buffer, as the frame-at-a-time
 * re-run did. Lifted (ADR-0006 rule 2): one instance per channel of what reaches it, each hearing its own channel. Channel k's
 * tank lengthens every line by `round(k · spread · 23)` samples at 44.1 kHz (`spreadOffset`, read from `NodeSetup.channel` and
 * the structural Spread), so the channels decorrelate; at Spread 1 a stereo reverb's right tank is Freeverb's right tank, and
 * with the same signal in both channels the two are what *Stereo reverb*, the node this one replaced (ADR-0014), gave, bit for
 * bit; with different signals each tank hears its own channel, where *Stereo reverb* fed both their sum (decision 6 of the I3a
 * plan). Spread 0 gives every channel the same tank.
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

  /** `offset`: how many samples at 44.1 kHz this channel's tank lengthens every line by (`spreadOffset`). */
  constructor(sampleRate: number, offset: number) {
    this.tank = new ReverbTank(sampleRate, offset)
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
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // At the settings: about 0.07 s at the smallest Size, 2.9 s at the defaults, 23 s at the largest Size and full Mix. Each
  // instance declares its own channel's tank, whose longer lines ring a little longer, so a lifted node's longest is its widest
  // channel's.
  tailSeconds: ({ sampleRate, channel }: NodeSetup, values: Float64Array) => reverbTailSeconds(sampleRate, values, spreadOffset(values[SPREAD] as number, channel)),
  // Twelve lines and their state per instance: four to five light nodes' work to make at 48 kHz (the build harness).
  buildUnits: unitsAtRate(5),
  create: ({ sampleRate, structural, channel }) => new Reverb(sampleRate, spreadOffset(structural[SPREAD] as number, channel)),
}
