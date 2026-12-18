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
 * How long a change of the predelay takes, 99% of the way: the read glides there, so it never jumps a frame. The read's speed
 * while it moves bends what passes through it (a shorter predelay plays it faster and higher, a longer one slower and lower), by
 * more the faster it moves, so a predelay of tens of milliseconds takes a longer glide than the comb's period (7.6 ms): at 0.1 s
 * a jump over the whole range (100 ms) moves the read at most 2.3 frames a frame, and one of 40 ms under 1 (the class doc).
 */
const GLIDE_SECONDS = 0.1
/** The time constants three one-poles in a row take to go 99% of the way: x where e^−x · (1 + x + x²/2) is 0.01 (the comb's). */
const GLIDE_TAUS = 8.405946914885465
/** A glide whose three stages are all this close to its target, in frames, is set on it and at rest. */
const NEAR = 1e-5
const SIXTH = 1 / 6

// The glide's state, one `Float64Array` (rule 1: no double in a field or across a call): where the read is (its third stage) and
// its target, in frames, its first and second stages, each stage's step a frame, and 1 until the first block that renders a frame
// after the node is made or reset (which takes the predelay at once). At rest all three stages are on the target, a whole frame.
const G_VALUE = 0
const G_TARGET = 1
const G_ONE = 2
const G_TWO = 3
const G_ALPHA = 4
const G_FRESH = 5
const GLIDE_STATE = 6

/**
 * Freeverb-style reverb: eight damped feedback combs in parallel smear the input into a dense tail,
 * four allpasses in series diffuse it. Mix 0 passes the input through untouched.
 *
 * Node API v2 (ADR-0005): the tank's delay lines, the predelay line (as long as the longest predelay, and the two frames the
 * read between frames reaches past it) and the block's scratch are allocated in `create`. A block goes through in three passes,
 * which is what the one loop did since nothing feeds back past the tank: the predelay (the tank's input), the tank, the mix. What
 * the settings make of the feedback, damping and mix is worked out once per block, or per frame under a parameter buffer, as the
 * frame-at-a-time re-run did. Lifted (ADR-0006 rule 2): one instance per channel of what reaches it, each hearing its own channel. Channel k's
 * tank lengthens every line by `round(k · spread · 23)` samples at 44.1 kHz (`spreadOffset`, read from `NodeSetup.channel` and
 * the structural Spread), so the channels decorrelate; at Spread 1 a stereo reverb's right tank is Freeverb's right tank, and
 * with the same signal in both channels the two are what *Stereo reverb*, the node this one replaced (ADR-0014), gave, bit for
 * bit; with different signals each tank hears its own channel, where *Stereo reverb* fed both their sum (decision 6 of the I3a
 * plan). Spread 0 gives every channel the same tank.
 *
 * The predelay is a whole number of frames, the setting's rounded, and a held one is read as one frame of the line. A change glides
 * (I5 step 13, the review's fault 4; until then the read went straight to each new whole frame, so a moving predelay jumped a frame
 * at a time and crackled): the read's length goes to its new value through three one-pole smoothers in a row, as the comb's period
 * does, each frame `s1 += α(target − s1)`, `s2 += α(s1 − s2)`, `read += α(s2 − read)`, 99% of the way in `GLIDE_SECONDS` (0.1 s;
 * at rest, every stage within `NEAR` of the target and set on it, by about 0.3 s), and reads between frames on the way:
 * third-order (four-point Lagrange) interpolation, the comb's, and a straight line under a frame, where the newest frame is the
 * read's nearest. A jump leaves at rest and arrives at rest, so it has no corner, and each step is an average of values already
 * within the targets given, so the read never leaves their range (never longer than the line). Under a buffer (a route, a curve,
 * a set's ramp) the target is each frame's rounded setting, so the steps of a frame the setting moves by are smoothed into a line
 * followed about 36 ms behind. Moving, the read passes through the line at a speed other than a frame a frame, which bends the
 * pitch of what it reads by that speed and nothing more: a 220 Hz sine through a sweep from 10 to 50 ms over half a second has no
 * more above 4 kHz than at a held predelay (`reverb.node.test.ts`), where the whole-frame jumps lifted it by 50 dB. The glide
 * lands on the whole frame, and from there the read is one frame again, as a held predelay's. A node made or reset takes its
 * predelay at once. While the read is longer than the setting (a predelay lowered as the input stops) what is in the line leaves
 * it later than the setting says, by under the glide's time (38 ms from 100 ms to 0), where before this step the read skipped it;
 * the ring still falls 80 dB below the input well within the tail declared at the setting (`reverb.node.test.ts`).
 */
class Reverb implements DspNode {
  /** Every setting is a multiply-add, a rounding or the mix: read per frame, nothing to sample (ADR-0005 rule 3). */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly tank: ReverbTank
  private readonly predelay: Float32Array
  /** The longest predelay, in frames: the longest the read glides to. */
  private readonly maxDelay: number
  private predelayIndex = 0
  private readonly glide = new Float64Array(GLIDE_STATE)
  /** Per frame of a block: the tank's input and output, its feedback and damping, the mix. */
  private readonly fed = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly wet = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly loop = new Float64Array(2 * MAX_BLOCK_FRAMES)
  private readonly mixes = new Float64Array(MAX_BLOCK_FRAMES)

  /** `offset`: how many samples at 44.1 kHz this channel's tank lengthens every line by (`spreadOffset`). */
  constructor(sampleRate: number, offset: number) {
    this.tank = new ReverbTank(sampleRate, offset)
    this.maxDelay = Math.ceil(MAX_PREDELAY_SECONDS * sampleRate)
    // The interpolation reads up to two frames past the read's whole frame, and never the frame just written as one of those.
    this.predelay = new Float32Array(this.maxDelay + 3)
    this.glide[G_ALPHA] = 1 - Math.exp(-GLIDE_TAUS / (GLIDE_SECONDS * sampleRate))
    // What `reset` sets, but the rest is new and already 0 (clearing the tank and the line again cost a creation a fifth more).
    this.glide[G_FRESH] = 1
  }

  reset(): void {
    this.held.reset()
    this.tank.reset()
    this.predelay.fill(0)
    this.predelayIndex = 0
    const glide = this.glide
    glide[G_VALUE] = 0
    glide[G_TARGET] = 0
    glide[G_ONE] = 0
    glide[G_TWO] = 0
    glide[G_FRESH] = 1
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held, predelay, fed, wet, loop, mixes, glide } = this
    const current = held.current
    const varying = held.begin(params)
    const buffered = held.isBuffered(PREDELAY)
    let target = Math.min(this.maxDelay, Math.round(((current[PREDELAY] as number) / 1000) * sampleRate))
    if (glide[G_FRESH] === 1) {
      // Made or reset: the predelay at once. A call of no frames renders nothing, so the first that does takes it. Under a buffer
      // that is the buffer's first frame, taken as `processGliding` takes it (its loop takes frame 0 again, to the same values):
      // the stored value is not that frame, and a read started there would glide to it and bend the pitch of the note's start.
      if (frames > 0) {
        if (buffered) {
          held.frame(0)
          target = Math.min(this.maxDelay, Math.round(((current[PREDELAY] as number) / 1000) * sampleRate))
        }
        glide[G_VALUE] = target
        glide[G_TARGET] = target
        glide[G_ONE] = target
        glide[G_TWO] = target
        glide[G_FRESH] = 0
      }
    } else glide[G_TARGET] = target
    // One branch before the loops (`gotchas.md`): a glide that runs, or the predelay under a buffer, takes `processGliding`.
    let poison: number
    if (buffered || glide[G_VALUE] !== target || glide[G_ONE] !== target || glide[G_TWO] !== target) poison = this.processGliding(frames, sampleRate, input, varying)
    else {
      // At rest: the read one frame of the line, `target` frames back.
      const length = predelay.length
      if (varying === 0) loopInto(loop, 0, frames, current, SIZE, DAMPING)
      let predelayIndex = this.predelayIndex
      /** NaN once an input frame was not finite (x · 0 is 0 only for a finite x). */
      poison = 0
      for (let i = 0; i < frames; i++) {
        if (varying !== 0) {
          held.frame(i)
          loopInto(loop, i, i + 1, current, SIZE, DAMPING)
        }
        mixes[i] = current[MIX] as number
        predelay[predelayIndex] = input[i] as number
        poison += (input[i] as number) * 0
        const readIndex = (predelayIndex - target + length) % length
        fed[i] = (predelay[readIndex] as number) * INPUT_GAIN
        predelayIndex = (predelayIndex + 1) % length
      }
      this.predelayIndex = predelayIndex
    }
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

  /**
   * The predelay pass of a block while the read glides, or under a buffer on Predelay: per frame the target (the buffer's frame,
   * rounded), the glide one frame on, and the read between frames while it is not on a whole one. Returns the poison (NaN once an
   * input frame was not finite).
   */
  private processGliding(frames: number, sampleRate: number, input: Float32Array, varying: number): number {
    const { held, predelay, fed, loop, mixes, glide } = this
    const current = held.current
    const length = predelay.length
    const maxDelay = this.maxDelay
    const buffered = held.isBuffered(PREDELAY)
    if (varying === 0) loopInto(loop, 0, frames, current, SIZE, DAMPING)
    const alpha = glide[G_ALPHA] as number
    let target = glide[G_TARGET] as number
    let one = glide[G_ONE] as number
    let two = glide[G_TWO] as number
    let value = glide[G_VALUE] as number
    let predelayIndex = this.predelayIndex
    let poison = 0
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        loopInto(loop, i, i + 1, current, SIZE, DAMPING)
        if (buffered) target = Math.min(maxDelay, Math.round(((current[PREDELAY] as number) / 1000) * sampleRate))
      }
      mixes[i] = current[MIX] as number
      const x = input[i] as number
      predelay[predelayIndex] = x
      poison += x * 0
      if (one !== target || two !== target || value !== target) {
        one += alpha * (target - one)
        two += alpha * (one - two)
        value += alpha * (two - value)
        if (one - target < NEAR && one - target > -NEAR && two - target < NEAR && two - target > -NEAR && value - target < NEAR && value - target > -NEAR) {
          one = target
          two = target
          value = target
        }
      }
      // The frame `whole` frames back, and its neighbours.
      const whole = value | 0
      let at = predelayIndex - whole
      if (at < 0) at += length
      let delayed: number
      if (whole === value) delayed = predelay[at] as number
      else {
        const f = value - whole
        if (whole === 0) delayed = (1 - f) * (predelay[at] as number) + f * (predelay[at === 0 ? length - 1 : at - 1] as number)
        else {
          const newer = at + 1 === length ? 0 : at + 1
          const older = at === 0 ? length - 1 : at - 1
          const oldest = older === 0 ? length - 1 : older - 1
          delayed =
            -f * (f - 1) * (f - 2) * SIXTH * (predelay[newer] as number) +
            (f + 1) * (f - 1) * (f - 2) * 0.5 * (predelay[at] as number) -
            (f + 1) * f * (f - 2) * 0.5 * (predelay[older] as number) +
            (f + 1) * f * (f - 1) * SIXTH * (predelay[oldest] as number)
        }
      }
      fed[i] = delayed * INPUT_GAIN
      predelayIndex = (predelayIndex + 1) % length
    }
    glide[G_TARGET] = target
    glide[G_ONE] = one
    glide[G_TWO] = two
    glide[G_VALUE] = value
    this.predelayIndex = predelayIndex
    return poison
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
