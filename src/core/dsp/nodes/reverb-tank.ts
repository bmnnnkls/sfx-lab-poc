import { MAX_BLOCK_FRAMES } from '../block'
import type { ParamSpec } from '../types'
import { scrubNonFinite } from './guard'
import { MAX_TAIL_SECONDS, TAIL_LEVEL, cappedTail, feedbackTailSeconds, heldValue } from './tail'

export const MAX_PREDELAY_SECONDS = 0.1

export const REVERB_PARAMS: readonly ParamSpec[] = [
  { id: 'size', label: 'Size', min: 0, max: 1, default: 0.6, step: 0.01 },
  { id: 'damping', label: 'Damp', min: 0, max: 1, default: 0.5, step: 0.01 },
  { id: 'predelay', label: 'Predelay', min: 0, max: MAX_PREDELAY_SECONDS * 1000, default: 0, step: 1, unit: 'ms' },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.3, step: 0.01 },
]

/** The parameters' indices in `REVERB_PARAMS`. */
const SIZE = 0
const MIX = 3
const PREDELAY = 2

export const INPUT_GAIN = 0.015
export const WET_GAIN = 3

const FEEDBACK_FLOOR = 0.7
const FEEDBACK_SPAN = 0.28
const DAMPING_SCALE = 0.4

/** 0.7..0.98 feedback: from a short room to a tail of many seconds, always below instability. */
export const reverbFeedback = (size: number): number => FEEDBACK_FLOOR + size * FEEDBACK_SPAN
export const reverbDamping = (damping: number): number => damping * DAMPING_SCALE

/**
 * `reverbFeedback` and `reverbDamping` of the Size and Damp in `values` (at those indices), written for frames `from` to
 * `to` of a tank's `loop` (`ReverbTank.render`), with the same arithmetic written out, so no double crosses a call.
 */
export const loopInto = (loop: Float64Array, from: number, to: number, values: Float64Array, size: number, damping: number): void => {
  const feedback = FEEDBACK_FLOOR + (values[size] as number) * FEEDBACK_SPAN
  const damp = (values[damping] as number) * DAMPING_SCALE
  for (let i = from; i < to; i++) {
    loop[i] = feedback
    loop[MAX_BLOCK_FRAMES + i] = damp
  }
}

// Freeverb's delay lengths in samples at 44.1 kHz: mutually unrelated so the echoes do not line up.
const COMB_TUNING = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617]
const ALLPASS_TUNING = [556, 441, 341, 225]
const ALLPASS_FEEDBACK = 0.5
const REFERENCE_RATE = 44100

/**
 * Freeverb's stereo spread, in samples at 44.1 kHz: how much longer each line of a channel's tank is than the channel's before
 * it at a `spread` of 1 (ADR-0006 rule 2, decision 2 of the I3a plan), so a stereo reverb's right tank is Freeverb's right tank.
 */
export const SPREAD_SAMPLES = 23

/**
 * How many samples (at 44.1 kHz) channel `channel`'s tank lengthens every line by at `spread` (0 to 1; one outside the range is
 * held inside it, and one that is not a finite number is 0): `round(channel · spread · SPREAD_SAMPLES)`.
 */
export const spreadOffset = (spread: number, channel: number): number => {
  const held = Number.isFinite(spread) ? Math.min(1, Math.max(0, spread)) : 0
  return Math.round(channel * held * SPREAD_SAMPLES)
}

/** Values this small are inaudible but make the CPU slow when they decay into denormals: they are flushed to 0. */
const FLUSH_BELOW = 1e-20

/**
 * Freeverb's reverberator for one channel: eight damped feedback combs in parallel smear the input into a dense
 * tail, four allpasses in series diffuse it. `spread` lengthens every delay by that many samples (at 44.1 kHz), which
 * is how a second tank with the same settings gives a decorrelated right channel.
 *
 * Each comb is a feedback delay with a one-pole lowpass in the loop, so high frequencies die out first; each allpass
 * feeds back half of what it held. The state is flat (typed arrays, made here) and a block is rendered in one call, with
 * every comb and allpass written out in the loop: no double crosses a call per sample (V8 boxes one passed to or returned
 * from a call it doesn't inline, ADR-0005 rule 1). The arithmetic and its order are Freeverb's, as before.
 */
export class ReverbTank {
  private readonly combs: Float32Array[]
  private readonly combIndex: Int32Array
  /** Each comb's lowpass state. */
  private readonly combStore: Float64Array
  private readonly allpasses: Float32Array[]
  private readonly allpassIndex: Int32Array

  constructor(sampleRate: number, spread = 0) {
    const scale = (length: number) => Math.max(1, Math.round(((length + spread) * sampleRate) / REFERENCE_RATE))
    this.combs = COMB_TUNING.map((length) => new Float32Array(scale(length)))
    this.combIndex = new Int32Array(COMB_TUNING.length)
    this.combStore = new Float64Array(COMB_TUNING.length)
    this.allpasses = ALLPASS_TUNING.map((length) => new Float32Array(scale(length)))
    this.allpassIndex = new Int32Array(ALLPASS_TUNING.length)
  }

  /**
   * Frames `from` to `to`: `input[i]` in, `output[i]` out, with the feedback and damping of each frame at `loop[i]` and
   * `loop[MAX_BLOCK_FRAMES + i]`.
   */
  render(input: Float64Array, output: Float64Array, loop: Float64Array, from: number, to: number): void {
    const { combs, combIndex, combStore, allpasses, allpassIndex } = this
    for (let i = from; i < to; i++) {
      const x = input[i] as number
      const feedback = loop[i] as number
      const damping = loop[MAX_BLOCK_FRAMES + i] as number
      let wet = 0
      for (let c = 0; c < combs.length; c++) {
        const buffer = combs[c] as Float32Array
        const at = combIndex[c] as number
        const delayed = buffer[at] as number
        const filtered = delayed * (1 - damping) + (combStore[c] as number) * damping
        const store = Math.abs(filtered) < FLUSH_BELOW ? 0 : filtered
        combStore[c] = store
        buffer[at] = x + store * feedback
        combIndex[c] = (at + 1) % buffer.length
        wet += delayed
      }
      for (let a = 0; a < allpasses.length; a++) {
        const buffer = allpasses[a] as Float32Array
        const at = allpassIndex[a] as number
        const buffered = buffer[at] as number
        const fed = wet + buffered * ALLPASS_FEEDBACK
        buffer[at] = Math.abs(fed) < FLUSH_BELOW ? 0 : fed
        allpassIndex[a] = (at + 1) % buffer.length
        wet = buffered - wet
      }
      output[i] = wet
    }
  }

  /**
   * ADR-0005 rule 4, once per block: when `scrub` is set (an input frame was not finite) or a comb's state is not (a loop
   * overflowed), every sample and state that is not finite goes back to 0; the finite ones stay.
   */
  guard(scrub: boolean): void {
    const store = this.combStore
    let bad = scrub
    for (let c = 0; c < store.length; c++) if ((store[c] as number) - (store[c] as number) !== 0) bad = true
    if (!bad) return
    scrubNonFinite(store)
    for (const comb of this.combs) scrubNonFinite(comb)
    for (const allpass of this.allpasses) scrubNonFinite(allpass)
  }

  /**
   * Silent again, as made. By index, with no iterator: a reset runs on the audio thread (a stolen voice, a wake past a tail, every wake
   * from dormancy, ADR-0008 rule 4) and allocates nothing (ADR-0005 rule 1).
   */
  reset(): void {
    const combs = this.combs
    for (let c = 0; c < combs.length; c++) (combs[c] as Float32Array).fill(0)
    const allpasses = this.allpasses
    for (let a = 0; a < allpasses.length; a++) (allpasses[a] as Float32Array).fill(0)
    this.combIndex.fill(0)
    this.combStore.fill(0)
    this.allpassIndex.fill(0)
  }
}

/**
 * How long a reverb keeps ringing after its input stops (ADR-0005 `tailSeconds`), at the Size, Damp, Predelay and Mix in
 * `values` (`REVERB_PARAMS`' order): the predelay, then the slowest comb (one-pole damping in its loop passes the lows at full
 * gain, so the loop gain is at most the feedback), then the allpasses, each until it is 80 dB below the input. The wet output
 * builds up above the input (eight combs at a gain of up to 1 / (1 − feedback) each, times the input and wet gains and Mix:
 * about +25 dB at the largest Size), so the tail falls that much further.
 */
export const reverbTailSeconds = (sampleRate: number, values: Float64Array, spread = 0): number => {
  // Written out, with no call that hands a double back and no array: the engine calls this on the audio thread, where the reverb stops
  // and after every block of its silent count in which one of its values moved (I4b decision 13), and a double returned from a call
  // that is not inlined is a heap number. The arithmetic is `heldValue`'s, `feedbackTailSeconds`' and `tunedSeconds`', in their order
  // (`reverb-tank.test.ts` holds it equal to them, bit for bit).
  const sizeSpec = REVERB_PARAMS[SIZE] as ParamSpec
  const mixSpec = REVERB_PARAMS[MIX] as ParamSpec
  const predelaySpec = REVERB_PARAMS[PREDELAY] as ParamSpec
  const sizeGiven = values[SIZE]
  const mixGiven = values[MIX]
  const predelayGiven = values[PREDELAY]
  const size = sizeGiven !== undefined && sizeGiven - sizeGiven === 0 ? Math.max(sizeSpec.min, Math.min(sizeSpec.max, sizeGiven)) : sizeSpec.default
  const mix = mixGiven !== undefined && mixGiven - mixGiven === 0 ? Math.max(mixSpec.min, Math.min(mixSpec.max, mixGiven)) : mixSpec.default
  const predelay = predelayGiven !== undefined && predelayGiven - predelayGiven === 0 ? Math.max(predelaySpec.min, Math.min(predelaySpec.max, predelayGiven)) : predelaySpec.default
  const feedback = FEEDBACK_FLOOR + size * FEEDBACK_SPAN
  const level = (INPUT_GAIN * COMB_TUNING.length * WET_GAIN * mix) / (1 - feedback)
  // How far a line's ring has to fall, from as loud as the tank gets for an input at 1 down to −80 dB of it.
  const fall = TAIL_LEVEL / Math.max(level, TAIL_LEVEL)
  // The slowest comb: its loop at the feedback, as many rounds as that fall takes after its first return. No tail is negative, so
  // the longest starts at 0.
  const g = Math.abs(feedback)
  let combs = 0
  if (!(g < 1)) combs = MAX_TAIL_SECONDS
  else {
    const rounds = g === 0 ? 0 : Math.log(fall) / Math.log(g)
    for (let c = 0; c < COMB_TUNING.length; c++) {
      const loop = Math.max(1, Math.round((((COMB_TUNING[c] as number) + spread) * sampleRate) / REFERENCE_RATE)) / sampleRate
      const tail = Math.min(MAX_TAIL_SECONDS, Math.max(0, loop * (1 + rounds)))
      if (tail > combs) combs = tail
    }
  }
  // The allpasses in series, each at its own feedback: added up.
  const turns = Math.log(fall) / Math.log(Math.abs(ALLPASS_FEEDBACK))
  let allpasses = 0
  for (let a = 0; a < ALLPASS_TUNING.length; a++) {
    const loop = Math.max(1, Math.round((((ALLPASS_TUNING[a] as number) + spread) * sampleRate) / REFERENCE_RATE)) / sampleRate
    allpasses += Math.min(MAX_TAIL_SECONDS, Math.max(0, loop * (1 + turns)))
  }
  return Math.min(MAX_TAIL_SECONDS, Math.max(0, predelay / 1000 + combs + allpasses))
}

/**
 * `reverbTailSeconds` through the shared helpers, as it was written before the engine called it on the audio thread: what the test
 * holds the written-out arithmetic equal to.
 */
export const reverbTailByHelpers = (sampleRate: number, values: Float64Array, spread = 0): number => {
  const feedback = reverbFeedback(heldValue(values, REVERB_PARAMS, SIZE))
  const mix = heldValue(values, REVERB_PARAMS, MIX)
  const level = (INPUT_GAIN * COMB_TUNING.length * WET_GAIN * mix) / (1 - feedback)
  let combs = Number.NEGATIVE_INFINITY
  for (let c = 0; c < COMB_TUNING.length; c++) {
    const tail = feedbackTailSeconds(tunedSeconds(COMB_TUNING[c] as number, spread, sampleRate), feedback, level)
    if (tail > combs) combs = tail
  }
  let allpasses = 0
  for (let a = 0; a < ALLPASS_TUNING.length; a++) allpasses += feedbackTailSeconds(tunedSeconds(ALLPASS_TUNING[a] as number, spread, sampleRate), ALLPASS_FEEDBACK, level)
  return cappedTail(heldValue(values, REVERB_PARAMS, PREDELAY) / 1000 + combs + allpasses)
}

/** A line's length at `sampleRate`, in seconds: its tuning at the reference rate, spread, scaled and rounded as the tank sizes it. */
const tunedSeconds = (length: number, spread: number, sampleRate: number): number => Math.max(1, Math.round(((length + spread) * sampleRate) / REFERENCE_RATE)) / sampleRate
