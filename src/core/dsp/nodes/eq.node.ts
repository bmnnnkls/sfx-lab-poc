import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { A1, A2, B0, B1, B2, DESIGN_CUTOFF, DESIGN_GAIN, DESIGN_MODE, DESIGN_Q, DESIGN_RATE, FILTER_MODES, RING, RING_BOOST, RING_SECONDS, RING_SECTIONS, designBiquadInto, designRing } from './biquad'
import { HeldParams } from './held-params'
import { MAX_TAIL_SECONDS, heldIn, limitsOf } from './tail'

/** All gains at 0 leave the sound untouched; the shelves sit at RBJ's S = 1 (Q 0.707). */
const SHELF_Q = 0.707

const PARAMS: readonly ParamSpec[] = [
  { id: 'lowFreq', label: 'Low Hz', min: 20, max: 500, default: 120, unit: 'Hz' },
  { id: 'lowGain', label: 'Low', min: -18, max: 18, default: 0, unit: 'dB' },
  { id: 'midFreq', label: 'Mid Hz', min: 200, max: 8000, default: 1000, unit: 'Hz' },
  { id: 'midGain', label: 'Mid', min: -18, max: 18, default: 0, unit: 'dB' },
  { id: 'midQ', label: 'Mid Q', min: 0.1, max: 10, default: 1 },
  { id: 'highFreq', label: 'High Hz', min: 1000, max: 20000, default: 6000, unit: 'Hz' },
  { id: 'highGain', label: 'High', min: -18, max: 18, default: 0, unit: 'dB' },
]

const LOW_FREQ = 0
const LOW_GAIN = 1
const MID_FREQ = 2
const MID_GAIN = 3
const MID_Q = 4
const HIGH_FREQ = 5
const HIGH_GAIN = 6

const LOW_SHELF = FILTER_MODES.indexOf('low shelf')
const PEAK = FILTER_MODES.indexOf('peak')
const HIGH_SHELF = FILTER_MODES.indexOf('high shelf')

/** Below this a state is set to 0 (ADR-0005 rule 4), a module-local constant so it never boxes in the loop. */
const TINY = 1e-20

/** The two state samples (transposed direct form II) of each band, for one channel. */
const STATE_PER_CHANNEL = 6

/**
 * Three RBJ biquads in series — a low shelf, a peak, a high shelf — redesigned only when a
 * parameter changes. Every gain default is 0, so untouched settings are an exact passthrough.
 * Both channels of a stereo buffer share the coefficients and keep their own filter state.
 *
 * Node API v2 (ADR-0005): the three designs are worked out again when any setting differs from what they were made for
 * (rule 3), into typed arrays made in `create`. Every setting is a coefficient's, so under a parameter buffer none is read
 * per frame: each stretch of 16 frames (`MODULATION_BLOCK`) takes the buffers' values at its last frame (`stretchEnd`) and
 * is designed once, as the filter is (rule 3; I1 designed every frame). Lifted, one instance per channel; handed two
 * channels in one instance (no engine path does that; its unit test does) it filters both with their own state. Rule 4: at
 * the end of each run of frames (the block, or a stretch under a buffer) a state under 1e-20 is set to 0, and one that is not
 * finite too; the flush moves an output by under about -370 dBFS (I5 step 10's review: 2.98e-19 at the ringiest settings on noise
 * decaying 10 dB per 4800 frames; a flushed state keeps ringing through the filter, so not by the value's own size), and from silence
 * the state is 0 and stays 0.
 */
class Eq implements DspNode {
  /** Every setting makes the coefficients: sampled once per stretch under a buffer, none per frame. */
  private readonly held = new HeldParams(PARAMS, [])
  private readonly seen = new Float64Array(PARAMS.length)
  /** The three bands' coefficients, five each (`biquad.ts`'s order), and a design's settings: typed arrays, nothing boxed. */
  private readonly low = new Float64Array(5)
  private readonly mid = new Float64Array(5)
  private readonly high = new Float64Array(5)
  private readonly args = new Float64Array(5)
  private designedRate = Number.NaN
  /** Per channel (left, then right) per band, z1 and z2. */
  private readonly state = new Float64Array(2 * STATE_PER_CHANNEL)
  /** The block's rate, for `design`, which takes no arguments (a double passed to a call that isn't inlined is boxed). */
  private sampleRate = 0

  constructor() {
    this.seen.fill(Number.NaN)
  }

  reset(): void {
    this.held.reset()
    for (let p = 0; p < this.seen.length; p++) this.seen[p] = Number.NaN
    this.designedRate = Number.NaN
    this.state.fill(0)
  }

  /** The three designs again when a setting or the rate differs from what they were made for. */
  private design(): void {
    const current = this.held.current
    const seen = this.seen
    const sampleRate = this.sampleRate
    let stale = sampleRate !== this.designedRate
    for (let p = 0; p < seen.length; p++) {
      if (current[p] !== seen[p]) {
        seen[p] = current[p] as number
        stale = true
      }
    }
    if (!stale) return
    this.designedRate = sampleRate
    const args = this.args
    args[DESIGN_RATE] = sampleRate
    args[DESIGN_MODE] = LOW_SHELF
    args[DESIGN_CUTOFF] = current[LOW_FREQ] as number
    args[DESIGN_Q] = SHELF_Q
    args[DESIGN_GAIN] = current[LOW_GAIN] as number
    designBiquadInto(this.low, args)
    args[DESIGN_MODE] = PEAK
    args[DESIGN_CUTOFF] = current[MID_FREQ] as number
    args[DESIGN_Q] = current[MID_Q] as number
    args[DESIGN_GAIN] = current[MID_GAIN] as number
    designBiquadInto(this.mid, args)
    args[DESIGN_MODE] = HIGH_SHELF
    args[DESIGN_CUTOFF] = current[HIGH_FREQ] as number
    args[DESIGN_Q] = SHELF_Q
    args[DESIGN_GAIN] = current[HIGH_GAIN] as number
    designBiquadInto(this.high, args)
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    if (!outLeft) return
    const outRight = outputs?.[1]
    const inputs = io.inputs[0]
    const inLeft = inputs?.[0] ?? SILENT_BLOCK
    // A right channel with no right input is silence, as v1 read past the end of a mono buffer.
    const inRight = inputs?.[1] ?? SILENT_BLOCK
    this.sampleRate = sampleRate
    const { held } = this
    if (held.begin(params) === 0) {
      this.design()
      this.run(inLeft, outLeft, 0, 0, frames)
      if (outRight) this.run(inRight, outRight, STATE_PER_CHANNEL, 0, frames)
      return
    }
    for (let start = 0; start < frames; start += MODULATION_BLOCK) {
      const end = stretchEnd(start, frames)
      held.sample(end)
      this.design()
      this.run(inLeft, outLeft, 0, start, end + 1)
      if (outRight) this.run(inRight, outRight, STATE_PER_CHANNEL, start, end + 1)
    }
  }

  /**
   * Frames `from` to `to` of one channel (its state at `at`) through the three bands, in the order and arithmetic v1 used,
   * with the coefficients and the state in locals.
   */
  private run(input: Float32Array, out: Float32Array, at: number, from: number, to: number): void {
    const { low, mid, high, state } = this
    const l0 = low[B0] as number, l1 = low[B1] as number, l2 = low[B2] as number, la1 = low[A1] as number, la2 = low[A2] as number
    const m0 = mid[B0] as number, m1 = mid[B1] as number, m2 = mid[B2] as number, ma1 = mid[A1] as number, ma2 = mid[A2] as number
    const h0 = high[B0] as number, h1 = high[B1] as number, h2 = high[B2] as number, ha1 = high[A1] as number, ha2 = high[A2] as number
    let lz1 = state[at] as number
    let lz2 = state[at + 1] as number
    let mz1 = state[at + 2] as number
    let mz2 = state[at + 3] as number
    let hz1 = state[at + 4] as number
    let hz2 = state[at + 5] as number
    for (let i = from; i < to; i++) {
      const x = input[i] as number
      const y0 = l0 * x + lz1
      lz1 = l1 * x - la1 * y0 + lz2
      lz2 = l2 * x - la2 * y0
      const y1 = m0 * y0 + mz1
      mz1 = m1 * y0 - ma1 * y1 + mz2
      mz2 = m2 * y0 - ma2 * y1
      const y2 = h0 * y1 + hz1
      hz1 = h1 * y1 - ha1 * y2 + hz2
      hz2 = h2 * y1 - ha2 * y2
      out[i] = y2
    }
    // Rule 4, written out (a call with doubles boxes them): under 1e-20, or not finite (x − x is 0 only for a finite x), to 0.
    state[at] = lz1 - lz1 === 0 && (lz1 >= TINY || lz1 <= -TINY) ? lz1 : 0
    state[at + 1] = lz2 - lz2 === 0 && (lz2 >= TINY || lz2 <= -TINY) ? lz2 : 0
    state[at + 2] = mz1 - mz1 === 0 && (mz1 >= TINY || mz1 <= -TINY) ? mz1 : 0
    state[at + 3] = mz2 - mz2 === 0 && (mz2 >= TINY || mz2 <= -TINY) ? mz2 : 0
    state[at + 4] = hz1 - hz1 === 0 && (hz1 >= TINY || hz1 <= -TINY) ? hz1 : 0
    state[at + 5] = hz2 - hz2 === 0 && (hz2 >= TINY || hz2 <= -TINY) ? hz2 : 0
  }
}

/** Its parameters' ranges and defaults as numbers, for its tail declaration (`heldIn`). */
const LIMITS = limitsOf(PARAMS)
/** `MAX_TAIL_SECONDS`, module-local (an imported constant on the audio thread can stay a heap number). */
const CAP = MAX_TAIL_SECONDS

/**
 * How long the EQ rings after its input stops (ADR-0005 `tailSeconds`), at the settings in `values`: the three bands in
 * series, each until 80 dB below the input from its own peak (`designRing`: the bell's top at its frequency counted, whatever its poles),
 * added up. Each band counts from the louder of its gain now and its gain's top, +18 dB, at the poles it has now: a band turned down,
 * to 0 included, still rings out what a louder gain stored. The sum stays well under a second, the mid band's peak at Q 10 and 200 Hz
 * the longest.
 */
/** Each band's gain's largest boost (its range's top, +18 dB): a band's ring is counted from what that could have stored. */
const LOW_BOOST = (PARAMS[LOW_GAIN] as ParamSpec).max
const MID_BOOST = (PARAMS[MID_GAIN] as ParamSpec).max
const HIGH_BOOST = (PARAMS[HIGH_GAIN] as ParamSpec).max

const eqTailSeconds = ({ sampleRate }: NodeSetup, values: Float64Array): number => {
  // Through scratch (`RING`), making nothing and passing no double through a call: a switch calls this on the audio thread (I4b).
  RING[DESIGN_RATE] = sampleRate
  RING[RING_SECTIONS] = 1
  RING[DESIGN_MODE] = LOW_SHELF
  RING[DESIGN_CUTOFF] = heldIn(values, LIMITS, LOW_FREQ)
  RING[DESIGN_Q] = SHELF_Q
  RING[DESIGN_GAIN] = heldIn(values, LIMITS, LOW_GAIN)
  RING[RING_BOOST] = LOW_BOOST
  designRing()
  let seconds = RING[RING_SECONDS] as number
  RING[DESIGN_MODE] = PEAK
  RING[DESIGN_CUTOFF] = heldIn(values, LIMITS, MID_FREQ)
  RING[DESIGN_Q] = heldIn(values, LIMITS, MID_Q)
  RING[DESIGN_GAIN] = heldIn(values, LIMITS, MID_GAIN)
  RING[RING_BOOST] = MID_BOOST
  designRing()
  seconds += RING[RING_SECONDS] as number
  RING[DESIGN_MODE] = HIGH_SHELF
  RING[DESIGN_CUTOFF] = heldIn(values, LIMITS, HIGH_FREQ)
  RING[DESIGN_Q] = SHELF_Q
  RING[DESIGN_GAIN] = heldIn(values, LIMITS, HIGH_GAIN)
  RING[RING_BOOST] = HIGH_BOOST
  designRing()
  seconds += RING[RING_SECONDS] as number
  // Capped by statements, not a ternary with a constant arm (which keeps a heap number).
  if (!(seconds < CAP)) seconds = CAP
  if (!(seconds > 0)) seconds = 0
  return seconds
}

export const eqNode: NodeDefinition = {
  type: 'eq',
  label: 'EQ',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  shared: true,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  tailSeconds: eqTailSeconds,
  create: () => new Eq(),
}
