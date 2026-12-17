import { ADAA_STATE, clearAdaa, tanhAdaaAt } from '../aa/adaa'
import { Oversampler } from '../aa/halfband'
import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import { exp2At, tanPiAt } from '../fast-math'
import { type DspNode, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type ProcessContext, oversamplingFactor } from '../types'
import { DESIGN_CUTOFF, DESIGN_GAIN, DESIGN_MODE, DESIGN_Q, DESIGN_RATE, FILTER_MODES, RING, RING_BOOST, RING_SECONDS, RING_SECTIONS, designRing } from './biquad'
import { HeldParams, everyParam } from './held-params'
import { MAX_TAIL_SECONDS, heldIn, limitsOf } from './tail'
import { FREQUENCY, NO_VOICE, PITCH } from '../voice-facts'

const PARAMS: readonly ParamSpec[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FILTER_MODES.length - 1, default: 0, step: 1, options: FILTER_MODES, smoothMs: 0 },
  { id: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 2000, unit: 'Hz', rate: 'audio' },
  // Q is 0.5 / (1 − res): 0.3 is Q 0.71, 0.75 is 2, 0.95 is 10, and 1 self-oscillates (I5 decision 14).
  { id: 'res', label: 'Res', min: 0, max: 1, default: 0.3 },
  { id: 'keyTrack', label: 'Key track', min: 0, max: 1, default: 0, step: 0.01 },
  { id: 'gain', label: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' },
  { id: 'slope', label: 'Slope', min: 0, max: 1, default: 0, step: 1, options: ['12 dB', '24 dB'], smoothMs: 0 },
  // Last, so every other parameter keeps its index.
  { id: 'drive', label: 'Drive', min: 0, max: 1, default: 0 },
]

const MODE = 0
const CUTOFF = 1
const RES = 2
const KEY_TRACK = 3
const GAIN = 4
const SLOPE = 5
const DRIVE = 6

/** Indices in `FILTER_MODES`. */
const HIGHPASS = 1
const BANDPASS = 2
const NOTCH = 3
const PEAK = 4
const LOW_SHELF = 5
const HIGH_SHELF = 6
const ALL_PASS = 7

/** The note at which key tracking leaves the cutoff where the knob says: middle C (ADR-0003 "Pitch": key tracking is a pitch amount around C4). */
const KEY_TRACK_CENTRE = 60

/*
 * `coef`'s slots: the constant path's settings as last seen, and what it derived from them. The settings are compared with the
 * held values at each block's start (ADR-0005 rule 3); the coefficients are the same arithmetic as the varying path's per frame
 * (`mixAt`, `filterLinear`), so a buffer that holds still renders bit for bit what no buffer does.
 */
const SEEN_CUTOFF = 0
const SEEN_RES = 1
const SEEN_GAIN = 2
const SEEN_MODE = 3
const SEEN_TRACKED = 4
const C_G = 5
const C_K = 6
const C_A1 = 7
const C_A2 = 8
const C_A3 = 9
const C_M0 = 10
const C_M1 = 11
const C_M2 = 12
/** The drive's gain `2^(6·drive) − 1` for `SEEN_DRIVE` (`2 **` once per change, as v1 converted a pitch). */
const SEEN_DRIVE = 13
const C_DRIVE_G = 14
/** The bounded loop's followers' factors per frame at the core's rate: the remembered level's (`RELEASE_SECONDS`), and the level's
 * now and the ring's held peak's (`NOW_SECONDS`). */
const C_RELEASE = 15
const C_RELEASE_NOW = 16
const COEF_SIZE = 17

/*
 * `state`'s slots: the two sections' integrators (Simper's ic1eq and ic2eq), the bounded section's three followers, the drive's
 * crossfade and its last gain and input, the key tracking, and, under `high`, each parameter's value at the frame before the block
 * (the line its buffer is stepped up from).
 */
const S1 = 0
const S2 = 1
const T1 = 2
const T2 = 3
/** The node's input level remembered (`RELEASE_SECONDS`), and the bounded section's input level now (`NOW_SECONDS`). */
const LEVEL = 4
const NOW = 5
const FADE = 6
const DRIVE_G_LAST = 7
const INPUT_LAST = 8
const TRACKED = 9
const NOTE_PITCH = 10
const HAS_NOTE = 11
const SEEN_KEY = 12
const SEEN_NOTE = 13
/** 1 until the first block after a creation or a reset has run: the lines under `high` start at the block's first frame. */
const STARTING = 14
/** 1 when the block before ran the bounded loop: its followers are current. Entering it afresh they start from 0. */
const BOUNDED = 15
/** The bounded section's energy (ic1eq² + ic2eq²), its peak held (`NOW_SECONDS`). */
const HELD = 16
/** `LAST + p`: parameter p's value at the frame before this block, for the step up under `high`. */
const LAST = 17
const STATE_SIZE = LAST + PARAMS.length

/**
 * The bounded loop over the top of `res` (I5 decision 15; the owner, 2026-12-05 and 2026-12-06), in the lowpass, the highpass and
 * the bandpass: a bound that only takes back what `res` adds over `RES_BOUND`. With no damping (`res` 1) the trapezoidal
 * state-variable filter is lossless: each frame turns its two integrators' state by the cutoff's angle, so ic1eq² + ic2eq² (the loop's
 * energy, the ring's amplitude squared) is kept exactly and the ring is a sine at the cutoff. Read from the state the frame before
 * left (nothing is solved), that energy is held against a ceiling, `target + now`: the target the louder of `TARGET_MIN` and the
 * node's input level remembered (after the drive; a peak follower falling by e each `RELEASE_SECONDS`), `now` the section's own
 * input level now (falling by e each `NOW_SECONDS`), the room the input's own passband part takes. Over the ceiling the loop's damping slides from the knob's back
 * towards `K_BOUND`, the damping at `RES_BOUND` (Q 10), whole at `KNEE + 1` times the ceiling's energy (+6 dB), and never past it: so
 * over the bound the filter is never less resonant, nor quieter, than at 0.95, and the fall-back's reach, `K_BOUND − k`, is 0 at the
 * bound itself (no step there). Any damping between the two is the passive linear filter's. At `res` exactly 1, under the ceiling, a
 * ring under its target (by the energy now) whose held peak (`HELD`) is under the ceiling grows by a gain on the loop's state,
 * `1 + GROWTH · sin θ · short`: a gain scales the rotation without turning it, so the ring is at the cutoff's pitch while it grows,
 * and the step approaches the target from below and cannot pass it. The ring that remains once the input stops is level with the
 * input it had, then about −6 dBFS. At 24 dB only the second section is bounded; the first stays linear at `K_BOUND` over the bound
 * (two bounded sections ring at +14 dBFS). Frames at or under `RES_BOUND` are the linear filter's arithmetic, bit for bit. From
 * digital silence every state is 0 and stays 0.
 */
const TARGET_MIN = 0.5
/** The ring's growth at `res` 1, per radian of the cutoff's turn, when far under its target: 13.6 dB a cycle. */
const GROWTH = 0.25
const RELEASE_SECONDS = 1
/** The input's level now, and the ring's held peak: peak followers that fall by e each 100 ms (longer than a period at 20 Hz). */
const NOW_SECONDS = 0.1
/** The ring's energy over the ceiling's, less 1, at which the fall-back to `K_BOUND` is whole: 3, so at twice the ceiling (+6 dB). */
const KNEE = 3
/** Where the bound starts: Q 10, the top of a linear filter (and of *Randomize*'s draw; the owner, 2026-12-05). */
const RES_BOUND = 0.95
/** The loop's damping at `RES_BOUND`, `2 · (1 − 0.95)` (Q 10): what the bound falls back towards, and the first section's over it at 24 dB. */
const K_BOUND = 2 * (1 - RES_BOUND)
/**
 * The bandpass's share of the band over the bound (the owner, 2026-12-06: it rises smoothly, about 4 dB per 0.01, no step at 0.95):
 * `K_BOUND · 2^(log2(1 / K_BOUND) · u)`, u = (res − 0.95) / 0.05, written `2^(SHARE_SLOPE · k)` since 1 − u = k / K_BOUND, so it is
 * exactly 1 at `res` 1 (`exp2At` of 0) and `K_BOUND` at the bound. 4.0 dB per 0.01 on the skirt; at the cutoff, where the gain is the
 * share over the damping, +5.9 dB in the first 0.01 and steeper towards 1.
 */
const SHARE_SLOPE = Math.log2(K_BOUND) / K_BOUND
/**
 * The notch, the peak, the all-pass and the shelves stop at Q 50 (the owner, 2026-12-05): any `res` above this reads as it, so they
 * stay linear, the biquad's response at Q 50, and their ring ends (`designRing`).
 */
const RES_TOP = 0.99

/**
 * What was seen before anything was: a setting the cutoff, the drive and the key tracking never take (theirs start at 0 or above),
 * so their comparisons fail and everything is worked out. `rest` leaves `SEEN_RES` and `SEEN_GAIN` at 0, a value both can take,
 * but the cutoff's comparison, always among them, fails first.
 */
const UNSEEN = -1

/** Below this a state is set to 0 at a block's end (ADR-0005 rule 4), a local so it never boxes. */
const TINY = 1e-20

/**
 * The drive's gain at its top, `2^6 − 1`: +36 dB into the curve (`tanh(g·x) / g`). The gain is `2^(6·drive) − 1`, 0 at 0 (the
 * stage left out) and steps of 6 dB a sixth of the knob higher up. Below `DRIVE_G_MIN` a gain is taken as that (the curve is the
 * identity there to the last bit but one), so a stage fading out at a drive of 0 divides by no 0.
 */
const DRIVE_OCTAVES = 6
const DRIVE_G_MIN = 1e-6
/** Frames (at the base rate) the drive stage takes to join or leave: one stretch of `MODULATION_BLOCK`, since ADAA is half a frame late. */
const DRIVE_FADE_FRAMES = 16

/** The core's rate is the base rate at most twice: scratch for a block at it, shared by every filter (no `process` runs inside another). */
const CORE_FRAMES = 2 * MAX_BLOCK_FRAMES
/** A parameter's lane at the base rate (`HeldParams.lane`). */
const BASE = new Float64Array(MAX_BLOCK_FRAMES)
/** Per frame at the core's rate: the cutoff, its tracking ratio, `res`, the gain and the drive, stepped up under `high`. */
const CUTS = new Float64Array(CORE_FRAMES)
const TRACKS = new Float64Array(CORE_FRAMES)
const RESES = new Float64Array(CORE_FRAMES)
const GAINS = new Float64Array(CORE_FRAMES)
const DRIVES = new Float64Array(CORE_FRAMES)
/** The drive's gain per frame. */
const DRIVE_GS = new Float64Array(CORE_FRAMES)
/** The coefficients per frame: g, the damping k, and the mix of the input, the band and the low (`mixAt`). */
const GS = new Float64Array(CORE_FRAMES)
const KS = new Float64Array(CORE_FRAMES)
const M0S = new Float64Array(CORE_FRAMES)
const M1S = new Float64Array(CORE_FRAMES)
const M2S = new Float64Array(CORE_FRAMES)
/** The core's input and output at 1× (under `high` the oversampler's own arrays). */
const SIGNAL = new Float64Array(MAX_BLOCK_FRAMES)
const CORE_OUT = new Float64Array(MAX_BLOCK_FRAMES)
/** The drive's ADAA primed at a join: the input before, run through the curve once (its output dropped). */
const PRIME = new Float64Array(1)

/**
 * The mix of mode `mode` for `res` and `gain` at slot `at`, into `KS`, `M0S`, `M1S`, `M2S`, and the shelves' scale of g into
 * `GS[at]` (which holds g for the cutoff alone): Simper's trapezoidal state-variable filter's mixing coefficients, each mode the
 * same analog shape as the cookbook biquad's (`biquad.ts`) through the same transform, so at rest the response is the biquad's.
 * The output is `m0·input + m1·band + m2·low`; k is the loop's damping, 1/Q, or 1/(Q·A) in the peak; A is 10^(gain / 40).
 * It reads and writes typed arrays only, so no double crosses the call (ADR-0005 rule 1).
 */
const mixAt = (mode: number, at: number): void => {
  let res = RESES[at] as number
  if (mode >= NOTCH && res > RES_TOP) res = RES_TOP
  const k = 2 * (1 - res)
  if (mode < PEAK) {
    KS[at] = k
    if (mode === HIGHPASS) {
      M0S[at] = 1
      M1S[at] = -k
      M2S[at] = -1
    } else if (mode === BANDPASS) {
      M0S[at] = 0
      // Over the bound the band's share rises from `K_BOUND` (the biquad's k there, 0 dB at the cutoff) to 1 at `res` 1, where k is
      // 0: the band rings at the lowpass's level there (`SHARE_SLOPE`). In place through `exp2At`, so no double crosses a call.
      if (res > RES_BOUND) {
        M1S[at] = SHARE_SLOPE * k
        exp2At(M1S, at)
      } else {
        M1S[at] = k
      }
      M2S[at] = 0
    } else if (mode === NOTCH) {
      M0S[at] = 1
      M1S[at] = -k
      M2S[at] = 0
    } else {
      M0S[at] = 0
      M1S[at] = 0
      M2S[at] = 1
    }
    return
  }
  if (mode === ALL_PASS) {
    KS[at] = k
    M0S[at] = 1
    M1S[at] = -2 * k
    M2S[at] = 0
    return
  }
  const a = 10 ** ((GAINS[at] as number) / 40)
  if (mode === PEAK) {
    const kPeak = k / a
    KS[at] = kPeak
    M0S[at] = 1
    M1S[at] = kPeak * (a * a - 1)
    M2S[at] = 0
    return
  }
  KS[at] = k
  const root = Math.sqrt(a)
  if (mode === LOW_SHELF) {
    GS[at] = (GS[at] as number) / root
    M0S[at] = 1
    M1S[at] = k * (a - 1)
    M2S[at] = a * a - 1
    return
  }
  // HIGH_SHELF
  GS[at] = (GS[at] as number) * root
  M0S[at] = a * a
  M1S[at] = k * (1 - a) * a
  M2S[at] = 1 - a * a
}

/**
 * The low-pass, high-pass, band-pass, notch, peak, shelves and all-pass of one structure (I5 decision 13): Simper's trapezoidal
 * (zero-delay feedback) state-variable filter, with a mix of its input, its band and its low per mode; two in a row at 24 dB, on
 * the same coefficients. Its coefficient g is `tan(π·cutoff / rate)` (`tanPiAt`), and one division makes the rest. The state of
 * the structure is the signal's own level, so a cutoff that moves, however fast and however far, adds nothing of its own (no
 * thump, no overflow).
 *
 * Node API v2 (ADR-0005): with no parameter under a buffer the coefficients are worked out when a setting or the key-tracking
 * ratio changes (rule 3) and the loop runs inline in `process`. Under a buffer the coefficient is worked out every frame
 * (`tanPiAt` and one division): a cutoff that moves alone at 1× in a loop of its own (`processCutoff`), anything else under a
 * buffer on `res`, the gain, the key tracking or the drive in `processVarying`, through lanes of the parameters per frame. The
 * 16-frame stretch of I2 is gone (BACKLOG X8, X20). The paths are the same arithmetic, so a buffer that holds still renders bit for
 * bit what none does. Key tracking reads the voice's pitch fact (`PITCH`) once per block. Mode and slope are enums, read at the
 * block's start. Rule 4: at a block's end a state under 1e-20 is set to 0, and one that is not finite too.
 *
 * The bypass pair under `high`: the engine's crossfade into and out of bypass mixes the dry input with an output the halfband's
 * round trip has turned in phase (about 2.3 frames at low frequencies), for the 5 ms of the fade; the node does not see it, and the
 * fade is between two different sounds anyway (ADR-0011 rule 3's note on dry paths is for a node's own mix).
 *
 * In the lowpass, the highpass and the bandpass `res` 1 self-oscillates and the top of the knob over `RES_BOUND` is bounded by the
 * loop's energy, which never takes it back past Q 10 (`KNEE`); the notch, the peak, the all-pass and the shelves stop at Q 50 (`RES_TOP`). The drive is
 * `tanh(g·x) / g` before the filter through first-order ADAA (ADR-0011 rule 2), joining and leaving over 16 frames. Under `high`
 * (`oversampling: 1`, so 2×) the drive and the filter run at twice the rate whatever the drive is, the input taken up and the
 * output down through the halfband, the parameters' buffers stepped up by a line between frames.
 */
class Filter implements DspNode {
  /** Every setting makes a coefficient read per frame under a buffer (`lane`). */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly coef = new Float64Array(COEF_SIZE)
  private readonly state = new Float64Array(STATE_SIZE)
  private readonly adaa = new Float64Array(ADAA_STATE)

  constructor(
    sampleRate: number,
    /** Under `high`: the 2× oversampler, null at every other quality. */
    private readonly oversampler: Oversampler | null,
  ) {
    const factor = oversampler === null ? 1 : 2
    this.coef[C_RELEASE] = Math.exp(-1 / (RELEASE_SECONDS * sampleRate * factor))
    this.coef[C_RELEASE_NOW] = Math.exp(-1 / (NOW_SECONDS * sampleRate * factor))
    this.rest()
  }

  reset(): void {
    this.held.reset()
    this.rest()
  }

  /**
   * The state of a filter made now. Indexed loops only (rule 1), and small integers only: a setting last seen at −1, which no
   * cutoff, drive or key tracking is, so the next block works everything out (while it stored NaN the probe's site report named it
   * on stolen voices and on wake: 1.9 and 0.9 bytes a block in *steal* and *Drop*).
   */
  private rest(): void {
    const coef = this.coef
    for (let i = 0; i < C_RELEASE; i++) coef[i] = 0
    coef[SEEN_CUTOFF] = UNSEEN
    coef[SEEN_DRIVE] = UNSEEN
    const state = this.state
    for (let i = 0; i < STATE_SIZE; i++) state[i] = 0
    state[TRACKED] = 1
    state[SEEN_KEY] = UNSEEN
    state[STARTING] = 1
    clearAdaa(this.adaa)
    if (this.oversampler !== null) this.oversampler.reset()
  }

  /**
   * The key-tracking ratio into `state[TRACKED]`, `2^(keyTrack · (pitch − 60) / 12)` with `2 **` when Key track or the note
   * changed; 1 without a note (a shared or insert stage). Written out, not a call with doubles (rule 1).
   */
  private track(): void {
    const state = this.state
    const amount = this.held.current[KEY_TRACK] as number
    const pitch = state[NOTE_PITCH] as number
    if (amount === state[SEEN_KEY] && pitch === state[SEEN_NOTE]) return
    state[SEEN_KEY] = amount
    state[SEEN_NOTE] = pitch
    state[TRACKED] = amount > 0 && state[HAS_NOTE] === 1 ? 2 ** ((amount * (pitch - KEY_TRACK_CENTRE)) / 12) : 1
  }

  /** The constant path's coefficients, worked out again when a setting or the ratio differs from what they were made for. */
  private derive(sampleRate: number, mode: number): void {
    const current = this.held.current
    const coef = this.coef
    const cutoff = current[CUTOFF] as number
    const res = current[RES] as number
    const gain = current[GAIN] as number
    const tracked = this.state[TRACKED] as number
    if (cutoff === coef[SEEN_CUTOFF] && res === coef[SEEN_RES] && gain === coef[SEEN_GAIN] && mode === coef[SEEN_MODE] && tracked === coef[SEEN_TRACKED]) return
    coef[SEEN_CUTOFF] = cutoff
    coef[SEEN_RES] = res
    coef[SEEN_GAIN] = gain
    coef[SEEN_MODE] = mode
    coef[SEEN_TRACKED] = tracked
    // The same arithmetic as `fillCoefficients` and `filterLinear` per frame, at slot 0 of the scratch.
    let hz = cutoff * tracked
    const highest = 0.45 * sampleRate
    if (hz > highest) hz = highest
    GS[0] = hz / sampleRate
    tanPiAt(GS, 0)
    RESES[0] = res
    GAINS[0] = gain
    mixAt(mode, 0)
    const g = GS[0] as number
    const k = KS[0] as number
    const a1 = 1 / (1 + g * (g + k))
    coef[C_G] = g
    coef[C_K] = k
    coef[C_A1] = a1
    coef[C_A2] = g * a1
    coef[C_A3] = g * (g * a1)
    coef[C_M0] = M0S[0] as number
    coef[C_M1] = M1S[0] as number
    coef[C_M2] = M2S[0] as number
  }

  process({ frames, sampleRate, voice }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    // The voice's pitch fact, and whether there is a note (its frequency fact above 0), from one array either way (`NO_VOICE`
    // outside a voice: no note, no tracking), so the read has one shape and nothing is boxed (rule 1).
    const facts = voice !== undefined ? voice : NO_VOICE
    const state = this.state
    state[NOTE_PITCH] = facts[PITCH] as number
    state[HAS_NOTE] = (facts[FREQUENCY] as number) > 0 ? 1 : 0
    const held = this.held
    const buffered = held.begin(params)
    const current = held.current
    const mode = Math.round(current[MODE] as number)
    const twice = Math.round(current[SLOPE] as number) === 1
    this.track()
    // The gain moves nothing outside the peak and the shelves, and key tracking nothing without a note: a buffer on either there is
    // no buffer (I5 step 6's cost: each made the block per frame).
    let moving = buffered
    if (held.isBuffered(GAIN) && (mode < PEAK || mode > HIGH_SHELF)) moving--
    if (held.isBuffered(KEY_TRACK) && state[HAS_NOTE] !== 1) moving--
    const plain = this.oversampler === null && !(mode <= BANDPASS && (current[RES] as number) > RES_BOUND) && !((current[DRIVE] as number) > 0) && (state[FADE] as number) === 0
    // One branch before the loops (`gotchas.md`): a cutoff or key tracking that moves alone runs `processCutoff`, everything else
    // `processVarying`.
    if (moving !== 0 || !plain) {
      const keyed = held.isBuffered(KEY_TRACK) && state[HAS_NOTE] === 1 ? 1 : 0
      const cut = held.isBuffered(CUTOFF) ? 1 : 0
      if (plain && moving === cut + keyed) this.processCutoff(frames, sampleRate, input, out, mode, twice)
      else this.processVarying(frames, sampleRate, input, out, mode, twice)
      return
    }
    state[BOUNDED] = 0
    this.derive(sampleRate, mode)
    const coef = this.coef
    const a1 = coef[C_A1] as number
    const a2 = coef[C_A2] as number
    const a3 = coef[C_A3] as number
    const m0 = coef[C_M0] as number
    const m1 = coef[C_M1] as number
    const m2 = coef[C_M2] as number
    let s1 = state[S1] as number
    let s2 = state[S2] as number
    let t1 = state[T1] as number
    let t2 = state[T2] as number
    for (let i = 0; i < frames; i++) {
      const x = input[i] as number
      const v3 = x - s2
      const v1 = a1 * s1 + a2 * v3
      const v2 = s2 + a2 * s1 + a3 * v3
      s1 = 2 * v1 - s1
      s2 = 2 * v2 - s2
      let y = m0 * x + m1 * v1 + m2 * v2
      if (twice) {
        const w3 = y - t2
        const w1 = a1 * t1 + a2 * w3
        const w2 = t2 + a2 * t1 + a3 * w3
        t1 = 2 * w1 - t1
        t2 = 2 * w2 - t2
        y = m0 * y + m1 * w1 + m2 * w2
      }
      out[i] = y
    }
    // Rule 4, written out (a call with doubles boxes them): under 1e-20, or not finite, to 0. The second section rests at 12 dB.
    state[S1] = s1 - s1 === 0 && (s1 >= TINY || s1 <= -TINY) ? s1 : 0
    state[S2] = s2 - s2 === 0 && (s2 >= TINY || s2 <= -TINY) ? s2 : 0
    state[T1] = twice && t1 - t1 === 0 && (t1 >= TINY || t1 <= -TINY) ? t1 : 0
    state[T2] = twice && t2 - t2 === 0 && (t2 >= TINY || t2 <= -TINY) ? t2 : 0
    for (let p = CUTOFF; p < PARAMS.length; p++) state[LAST + p] = current[p] as number
    // The frame a drive that joins at the next block primes its curve with.
    const last = input[frames - 1] as number
    state[INPUT_LAST] = last - last === 0 ? last : 0
    state[STARTING] = 0
  }

  /**
   * A block whose cutoff or key tracking (with a note) is all that moves, at 1×, below the bound and with no drive (a routed or
   * automated cutoff, the usual case): g per frame (`tanPiAt`, and a shelf's scale) and one division, in one loop with the filter;
   * the mix worked out once. The arithmetic of `derive` and `filterLinear`, frame by frame, so it renders bit for bit what
   * `processVarying` would.
   */
  private processCutoff(frames: number, sampleRate: number, input: Float32Array, out: Float32Array, mode: number, twice: boolean): void {
    const held = this.held
    const state = this.state
    const current = held.current
    state[BOUNDED] = 0
    this.lane(CUTOFF, CUTS, frames, 1)
    // Key tracking that moves goes into the cutoff's lane first (the same product as `processVarying`'s), so the loop below keeps
    // one scalar ratio, 1 then.
    let tracked = state[TRACKED] as number
    if (held.isBuffered(KEY_TRACK) && state[HAS_NOTE] === 1) {
      this.trackLane(frames, 1)
      for (let i = 0; i < frames; i++) CUTS[i] = (CUTS[i] as number) * (TRACKS[i] as number)
      tracked = 1
    }
    RESES[0] = current[RES] as number
    GAINS[0] = current[GAIN] as number
    GS[0] = 1
    mixAt(mode, 0)
    const k = KS[0] as number
    const m0 = M0S[0] as number
    const m1 = M1S[0] as number
    const m2 = M2S[0] as number
    // A shelf's scale of g: the same root `mixAt` divides or multiplies by (0 for none, 1 low, 2 high).
    const shelf = mode === LOW_SHELF ? 1 : mode === HIGH_SHELF ? 2 : 0
    const root = shelf === 0 ? 1 : Math.sqrt(10 ** ((GAINS[0] as number) / 40))
    const highest = 0.45 * sampleRate
    const gs = GS
    let s1 = state[S1] as number
    let s2 = state[S2] as number
    let t1 = state[T1] as number
    let t2 = state[T2] as number
    for (let i = 0; i < frames; i++) {
      let hz = (CUTS[i] as number) * tracked
      if (hz > highest) hz = highest
      gs[i] = hz / sampleRate
      tanPiAt(gs, i)
      let g = gs[i] as number
      if (shelf === 1) g = g / root
      else if (shelf === 2) g = g * root
      const a1 = 1 / (1 + g * (g + k))
      const a2 = g * a1
      const a3 = g * (g * a1)
      const x = input[i] as number
      const v3 = x - s2
      const v1 = a1 * s1 + a2 * v3
      const v2 = s2 + a2 * s1 + a3 * v3
      s1 = 2 * v1 - s1
      s2 = 2 * v2 - s2
      let y = m0 * x + m1 * v1 + m2 * v2
      if (twice) {
        const w3 = y - t2
        const w1 = a1 * t1 + a2 * w3
        const w2 = t2 + a2 * t1 + a3 * w3
        t1 = 2 * w1 - t1
        t2 = 2 * w2 - t2
        y = m0 * y + m1 * w1 + m2 * w2
      }
      out[i] = y
    }
    state[S1] = s1 - s1 === 0 && (s1 >= TINY || s1 <= -TINY) ? s1 : 0
    state[S2] = s2 - s2 === 0 && (s2 >= TINY || s2 <= -TINY) ? s2 : 0
    state[T1] = twice && t1 - t1 === 0 && (t1 >= TINY || t1 <= -TINY) ? t1 : 0
    state[T2] = twice && t2 - t2 === 0 && (t2 >= TINY || t2 <= -TINY) ? t2 : 0
    for (let p = CUTOFF; p < PARAMS.length; p++) state[LAST + p] = current[p] as number
    const last = input[frames - 1] as number
    state[INPUT_LAST] = last - last === 0 ? last : 0
    state[STARTING] = 0
  }

  /**
   * A block with a parameter under a buffer, under `high`, at `res` 1 or with the drive in: the input at the core's rate (up
   * through the halfband under `high`), the drive, the coefficients per frame, the filter, and down again.
   */
  private processVarying(frames: number, sampleRate: number, input: Float32Array, out: Float32Array, mode: number, twice: boolean): void {
    const oversampler = this.oversampler
    const factor = oversampler === null ? 1 : 2
    const n = frames * factor
    let signal: Float64Array = SIGNAL
    let target: Float64Array = CORE_OUT
    if (oversampler !== null) {
      oversampler.up(input, frames)
      signal = oversampler.input
      target = oversampler.output
    } else {
      for (let i = 0; i < frames; i++) SIGNAL[i] = input[i] as number
    }
    this.lanes(frames, factor)
    this.drive(signal, n, factor)
    const oscillates = this.fillCoefficients(n, sampleRate, factor, mode)
    if (oscillates) this.filterBounded(signal, target, n, twice, mode)
    else this.filterLinear(signal, target, n, twice)
    if (oversampler !== null) {
      // A frame that is not a finite number (a NaN on the input) goes into the halfband's feedback as 0, or it would stay there.
      for (let j = 0; j < n; j++) {
        const value = target[j] as number
        target[j] = value - value === 0 ? value : 0
      }
      oversampler.down(out, frames)
    } else {
      for (let i = 0; i < frames; i++) out[i] = target[i] as number
    }
    const state = this.state
    const current = this.held.current
    for (let p = CUTOFF; p < PARAMS.length; p++) state[LAST + p] = current[p] as number
    state[STARTING] = 0
  }

  /**
   * The parameters per frame at the core's rate into `CUTS`, `TRACKS`, `RESES`, `GAINS` and `DRIVES`: a buffer's frames (each held
   * inside its range), stepped up under `high` by a line from the frame before (frame 2j halfway from frame j − 1, 2j + 1 at
   * frame j); a value without a buffer throughout.
   */
  private lanes(frames: number, factor: number): void {
    this.lane(CUTOFF, CUTS, frames, factor)
    this.lane(RES, RESES, frames, factor)
    this.lane(GAIN, GAINS, frames, factor)
    this.lane(DRIVE, DRIVES, frames, factor)
    this.trackLane(frames, factor)
  }

  /** The key-tracking ratio per frame at the core's rate into `TRACKS` (`lanes`). */
  private trackLane(frames: number, factor: number): void {
    const n = frames * factor
    const held = this.held
    const state = this.state
    if (!held.isBuffered(KEY_TRACK)) {
      const tracked = state[TRACKED] as number
      for (let i = 0; i < n; i++) TRACKS[i] = tracked
      return
    }
    // Key track under a buffer: its ratio per frame through `exp2At` (ADR-0005 rule 7), 1 without a note.
    this.lane(KEY_TRACK, TRACKS, frames, factor)
    if (state[HAS_NOTE] !== 1) {
      for (let i = 0; i < n; i++) TRACKS[i] = 1
      return
    }
    const above = ((state[NOTE_PITCH] as number) - KEY_TRACK_CENTRE) / 12
    for (let i = 0; i < n; i++) {
      TRACKS[i] = (TRACKS[i] as number) * above
      exp2At(TRACKS, i)
    }
    // The next block without a buffer works it out with `2 **` again.
    state[SEEN_KEY] = UNSEEN
  }

  /** One parameter's lane (`lanes`). */
  private lane(p: number, into: Float64Array, frames: number, factor: number): void {
    const held = this.held
    if (!held.isBuffered(p)) {
      const value = held.current[p] as number
      for (let i = 0; i < frames * factor; i++) into[i] = value
      return
    }
    if (factor === 1) {
      held.lane(p, into, frames)
      return
    }
    held.lane(p, BASE, frames)
    const state = this.state
    let before = state[STARTING] === 1 ? (BASE[0] as number) : (state[LAST + p] as number)
    for (let j = 0; j < frames; j++) {
      const now = BASE[j] as number
      into[2 * j] = 0.5 * (before + now)
      into[2 * j + 1] = now
      before = now
    }
  }

  /**
   * The drive before the filter, in place on `signal`: `tanh(g·x) / g` through first-order ADAA (`tanhAdaaAt`, ADR-0011 rule 2),
   * g = 2^(6·drive) − 1. At a drive of 0 the stage is out and `signal` is left as it is, bit for bit; it joins and leaves by a
   * crossfade over 16 frames (at the base rate), and fading out it keeps the last gain it had. At a join, and at each frame whose
   * gain differs from the frame before's (under a buffer), the curve's state is primed with the frame before at the new gain.
   */
  private drive(signal: Float64Array, n: number, factor: number): void {
    const state = this.state
    const held = this.held
    const buffered = held.isBuffered(DRIVE)
    let fade = state[FADE] as number
    if (!buffered && fade === 0 && !((held.current[DRIVE] as number) > 0)) {
      const tail = signal[n - 1] as number
      state[INPUT_LAST] = tail - tail === 0 ? tail : 0
      return
    }
    const coef = this.coef
    const gains = DRIVE_GS
    if (buffered) {
      for (let i = 0; i < n; i++) gains[i] = DRIVE_OCTAVES * (DRIVES[i] as number)
      for (let i = 0; i < n; i++) exp2At(gains, i)
      for (let i = 0; i < n; i++) gains[i] = (gains[i] as number) - 1
    } else {
      const drive = held.current[DRIVE] as number
      if (drive !== coef[SEEN_DRIVE]) {
        coef[SEEN_DRIVE] = drive
        coef[C_DRIVE_G] = 2 ** (DRIVE_OCTAVES * drive) - 1
      }
      const g = coef[C_DRIVE_G] as number
      for (let i = 0; i < n; i++) gains[i] = g
    }
    const step = 1 / (DRIVE_FADE_FRAMES * factor)
    const adaa = this.adaa
    let last = state[INPUT_LAST] as number
    let heldGain = state[DRIVE_G_LAST] as number
    for (let i = 0; i < n; i++) {
      const x = signal[i] as number
      const on = (DRIVES[i] as number) > 0
      if (fade === 0 && !on) {
        last = x
        continue
      }
      let g = on ? (gains[i] as number) : heldGain
      if (!(g > DRIVE_G_MIN)) g = DRIVE_G_MIN
      if (fade === 0 || g !== heldGain) {
        // Joining, or a gain that moved: the curve's state as if it had run on the frame before at this gain, so the quotient is
        // the curve's mean between two inputs at one gain (a quotient across two gains mixed them: −57 dBFS of second difference
        // on a 10 ms ramp of the drive from 0).
        PRIME[0] = g * last
        tanhAdaaAt(adaa, PRIME, 0)
      }
      fade += on ? step : -step
      if (fade > 1) fade = 1
      if (fade < 0) fade = 0
      signal[i] = g * x
      tanhAdaaAt(adaa, signal, i)
      signal[i] = x + fade * ((signal[i] as number) / g - x)
      heldGain = g
      last = x
    }
    // Rule 4: a NaN in the curve's state or the crossfade goes back to rest.
    const previous = adaa[0] as number
    const antiderivative = adaa[1] as number
    if (!(previous - previous === 0) || !(antiderivative - antiderivative === 0)) clearAdaa(adaa)
    state[FADE] = fade >= 0 && fade <= 1 ? fade : 0
    state[DRIVE_G_LAST] = heldGain - heldGain === 0 ? heldGain : 0
    state[INPUT_LAST] = last - last === 0 ? last : 0
  }

  /**
   * g, k and the mix per frame into `GS`, `KS`, `M0S`, `M1S`, `M2S` from the lanes (g once for the block while the cutoff and the
   * key tracking hold still); returns whether a frame of the lowpass, the
   * highpass or the bandpass has its `res` over `RES_BOUND`, so the block runs the bounded loop. Without a buffer on `res`, or on
   * the gain in the peak and the shelves (the only modes it moves), the mix is worked out once.
   */
  private fillCoefficients(n: number, sampleRate: number, factor: number, mode: number): boolean {
    let bounded = false
    if (mode <= BANDPASS) {
      for (let i = 0; i < n; i++) {
        if ((RESES[i] as number) > RES_BOUND) bounded = true
      }
    }
    const held = this.held
    const rate = sampleRate * factor
    const highest = 0.45 * sampleRate
    if (held.isBuffered(CUTOFF) || (held.isBuffered(KEY_TRACK) && this.state[HAS_NOTE] === 1)) {
      for (let i = 0; i < n; i++) {
        let hz = (CUTS[i] as number) * (TRACKS[i] as number)
        if (hz > highest) hz = highest
        GS[i] = hz / rate
      }
      for (let i = 0; i < n; i++) tanPiAt(GS, i)
    } else {
      // The cutoff holds still (its lane and the ratio's are one value throughout): g once, at slot 0, and copied, the value each
      // frame would have worked out (I5 step 10).
      let hz = (CUTS[0] as number) * (TRACKS[0] as number)
      if (hz > highest) hz = highest
      GS[0] = hz / rate
      tanPiAt(GS, 0)
      const g = GS[0] as number
      for (let i = 1; i < n; i++) GS[i] = g
    }
    const shelf = mode === LOW_SHELF || mode === HIGH_SHELF
    if (held.isBuffered(RES) || (held.isBuffered(GAIN) && mode >= PEAK && mode <= HIGH_SHELF)) {
      for (let i = 0; i < n; i++) mixAt(mode, i)
    } else {
      // The mix once, at slot 0, for the whole block.
      mixAt(mode, 0)
      const k = KS[0] as number
      const m0 = M0S[0] as number
      const m1 = M1S[0] as number
      const m2 = M2S[0] as number
      for (let i = 1; i < n; i++) {
        KS[i] = k
        M0S[i] = m0
        M1S[i] = m1
        M2S[i] = m2
      }
      if (shelf) {
        // A shelf's scale of g on every other frame: the same division or product `mixAt` made at slot 0, so a buffer that holds
        // still renders what none does.
        const root = Math.sqrt(10 ** ((GAINS[0] as number) / 40))
        if (mode === LOW_SHELF) for (let i = 1; i < n; i++) GS[i] = (GS[i] as number) / root
        else for (let i = 1; i < n; i++) GS[i] = (GS[i] as number) * root
      }
    }
    return bounded
  }

  /** The filter over `n` frames at the core's rate, its coefficients per frame: one section, or two in a row at 24 dB. */
  private filterLinear(signal: Float64Array, target: Float64Array, n: number, twice: boolean): void {
    const state = this.state
    let s1 = state[S1] as number
    let s2 = state[S2] as number
    let t1 = state[T1] as number
    let t2 = state[T2] as number
    for (let i = 0; i < n; i++) {
      const g = GS[i] as number
      const k = KS[i] as number
      const m0 = M0S[i] as number
      const m1 = M1S[i] as number
      const m2 = M2S[i] as number
      const a1 = 1 / (1 + g * (g + k))
      const a2 = g * a1
      const a3 = g * (g * a1)
      const x = signal[i] as number
      const v3 = x - s2
      const v1 = a1 * s1 + a2 * v3
      const v2 = s2 + a2 * s1 + a3 * v3
      s1 = 2 * v1 - s1
      s2 = 2 * v2 - s2
      let y = m0 * x + m1 * v1 + m2 * v2
      if (twice) {
        const w3 = y - t2
        const w1 = a1 * t1 + a2 * w3
        const w2 = t2 + a2 * t1 + a3 * w3
        t1 = 2 * w1 - t1
        t2 = 2 * w2 - t2
        y = m0 * y + m1 * w1 + m2 * w2
      }
      target[i] = y
    }
    state[S1] = s1 - s1 === 0 && (s1 >= TINY || s1 <= -TINY) ? s1 : 0
    state[S2] = s2 - s2 === 0 && (s2 >= TINY || s2 <= -TINY) ? s2 : 0
    state[T1] = twice && t1 - t1 === 0 && (t1 >= TINY || t1 <= -TINY) ? t1 : 0
    state[T2] = twice && t2 - t2 === 0 && (t2 >= TINY || t2 <= -TINY) ? t2 : 0
    state[BOUNDED] = 0
  }

  /**
   * `filterLinear` with the bound over `RES_BOUND` (I5 decision 15; `TARGET_MIN` above): one section bounded, the only one at 12 dB,
   * the second at 24 dB, whose first stays linear at `K_BOUND` on frames over the bound. The bounded section follows the node's input's
   * level remembered (its target), its own input's level now (the ceiling's room for the passband), and its energy's held peak; on a
   * frame over the bound its damping is the knob's, or between it and `K_BOUND`
   * over the ceiling, and at `res` 1 its state grows under the target. The highpass mixes with the damping the loop has. Frames at or
   * under the bound are `filterLinear`'s arithmetic (the damping the knob's, the state's gain exactly 1, the mix `mixAt`'s), so they
   * render bit for bit what it does. Entering it from another path the followers start from 0: what the input did while they were
   * not running is not known.
   */
  private filterBounded(signal: Float64Array, target: Float64Array, n: number, twice: boolean, mode: number): void {
    const state = this.state
    const coef = this.coef
    const release = coef[C_RELEASE] as number
    const releaseNow = coef[C_RELEASE_NOW] as number
    const highpass = mode === HIGHPASS
    // The first section's share of the band over the bound at 24 dB, at `K_BOUND`: `mixAt`'s with k = K_BOUND (none in the lowpass).
    let shareBound = 0
    if (mode === HIGHPASS) shareBound = -K_BOUND
    else if (mode === BANDPASS) shareBound = K_BOUND
    let s1 = state[S1] as number
    let s2 = state[S2] as number
    let t1 = state[T1] as number
    let t2 = state[T2] as number
    const following = state[BOUNDED] === 1
    let level = following ? (state[LEVEL] as number) : 0
    let now = following ? (state[NOW] as number) : 0
    let peak = following ? (state[HELD] as number) : 0
    for (let i = 0; i < n; i++) {
      const g = GS[i] as number
      const k = KS[i] as number
      const m0 = M0S[i] as number
      const m1 = M1S[i] as number
      const m2 = M2S[i] as number
      const x = signal[i] as number
      const over = (RESES[i] as number) > RES_BOUND
      // The bounded section's input, and its state: the first section's output and the second's state at 24 dB.
      let u = x
      let b1 = s1
      let b2 = s2
      if (twice) {
        let k1 = k
        let share1 = m1
        if (over) {
          k1 = K_BOUND
          share1 = shareBound
        }
        const a1 = 1 / (1 + g * (g + k1))
        const a2 = g * a1
        const a3 = g * (g * a1)
        const v3 = x - s2
        const v1 = a1 * s1 + a2 * v3
        const v2 = s2 + a2 * s1 + a3 * v3
        s1 = 2 * v1 - s1
        s2 = 2 * v2 - s2
        u = m0 * x + share1 * v1 + m2 * v2
        b1 = t1
        b2 = t2
      }
      // The target follows the node's input (after the drive), the ceiling's room for the passband the section's own: at 24 dB the
      // first section lifts the band by up to Q 10, which the ring must not keep once the input stops (decision 15). At 12 dB both are x.
      const heard = x < 0 ? -x : x
      const magnitude = u < 0 ? -u : u
      level = heard > level ? heard : level * release
      now = magnitude > now ? magnitude : now * releaseNow
      // The ring's energy from the state the frame before left.
      const energy = b1 * b1 + b2 * b2
      peak = energy > peak ? energy : peak * releaseNow
      let damping = k
      let short = 0
      if (over) {
        let aim = level
        if (!(aim > TARGET_MIN)) aim = TARGET_MIN
        const ceiling = aim + now
        const top = ceiling * ceiling
        if (energy > top) {
          // Over the ceiling: back towards the damping at the bound, whole at KNEE + 1 times the ceiling's energy, never past it.
          let w = (energy - top) / (KNEE * top)
          if (w > 1) w = 1
          damping = k + (K_BOUND - k) * w
        } else if (k === 0) {
          // `res` 1 under the ceiling: the ring grows while it is under its target now and its held peak is under the ceiling.
          const goal = aim * aim
          if (energy < goal && peak < top) {
            short = 1 - energy / goal
            const under = 1 - peak / top
            if (under < short) short = under
          }
        }
      }
      const a1 = 1 / (1 + g * (g + damping))
      const a2 = g * a1
      const a3 = g * (g * a1)
      const v3 = u - b2
      const v1 = a1 * b1 + a2 * v3
      const v2 = b2 + a2 * b1 + a3 * v3
      // The growth, a gain on the state: 2·a2 is the sine of the cutoff's turn per frame when the damping is 0; exactly 1 otherwise.
      const gain = 1 + 2 * GROWTH * a2 * short
      b1 = (2 * v1 - b1) * gain
      b2 = (2 * v2 - b2) * gain
      // The highpass takes the damping the loop has (`mixAt`'s −k at or under the bound).
      let share = m1
      if (highpass) share = -damping
      target[i] = m0 * u + share * v1 + m2 * v2
      if (twice) {
        t1 = b1
        t2 = b2
      } else {
        s1 = b1
        s2 = b2
      }
    }
    state[S1] = s1 - s1 === 0 && (s1 >= TINY || s1 <= -TINY) ? s1 : 0
    state[S2] = s2 - s2 === 0 && (s2 >= TINY || s2 <= -TINY) ? s2 : 0
    state[T1] = twice && t1 - t1 === 0 && (t1 >= TINY || t1 <= -TINY) ? t1 : 0
    state[T2] = twice && t2 - t2 === 0 && (t2 >= TINY || t2 <= -TINY) ? t2 : 0
    // Rule 4 on the followers too: at `res` 1 in silence they fall towards the denormals.
    state[LEVEL] = level - level === 0 && level >= TINY ? level : 0
    state[NOW] = now - now === 0 && now >= TINY ? now : 0
    state[HELD] = peak - peak === 0 && peak >= TINY ? peak : 0
    state[BOUNDED] = 1
  }
}

/** How far down key tracking can move the cutoff, per unit of Key track: from middle C to the lowest note (MIDI 0), 5 octaves. */
const KEY_TRACK_OCTAVES_DOWN = KEY_TRACK_CENTRE / 12

/** Its parameters' ranges and defaults as numbers, for its tail declaration (`heldIn`). */
const LIMITS = limitsOf(PARAMS)
/** `MAX_TAIL_SECONDS`, module-local (an imported constant on the audio thread can stay a heap number). */
const CAP = MAX_TAIL_SECONDS

/** The gain's largest boost (its range's top, +24 dB): a peak's or a shelf's ring is counted from what that could have stored. */
const GAIN_BOOST = (PARAMS[GAIN] as ParamSpec).max

/**
 * How long the filter rings after its input stops (ADR-0005 `tailSeconds`), at the settings in `values`: the biquad of the same
 * mode, cutoff, Q (`0.5 / (1 − res)`) and gain, whose poles are the filter's, at the lowest cutoff those settings reach, until 80 dB
 * below the input from its resonant peak (`designRing`; two sections in a row ring longer than one, and count both sections' peak).
 * Key tracking lowers the cutoff by up to 5 octaves times Key track, for the lowest note, which the declaration can't see, so it
 * takes the lowest. A peak or a shelf counts its ring from the louder of its gain now and the gain's top, +24 dB, at the poles it has
 * now (`designRing`): what an earlier, louder gain stored still rings out after the gain is turned down, to 0 included. At `res` 1
 * the lowpass, the highpass and the bandpass ring on by themselves (I5 decision 15): the cap, so they neither sleep nor go forward
 * dormant; over `RES_BOUND` the bandpass counts the lowpass's ring, and at 24 dB both sections count Q though the first is at Q 10
 * there (longer than the truth, never shorter). The other five stop at Q 50 (`RES_TOP`) and count its ring. The drive keeps no state
 * but half a frame. The engine passes the values the node holds, a routed or a bound cutoff where its table left it (I4b decision
 * 13); `nodeTailSeconds` passes the stored ones unless it is given the held.
 */
const filterTailSeconds = ({ sampleRate }: NodeSetup, values: Float64Array): number => {
  const mode = Math.round(heldIn(values, LIMITS, MODE))
  let res = heldIn(values, LIMITS, RES)
  if (mode >= NOTCH) {
    // They stop at Q 50 (`RES_TOP`): linear at any `res`, so their ring ends.
    if (!(res < RES_TOP)) res = RES_TOP
  } else if (!(res < 1)) {
    return CAP
  }
  const octavesDown = KEY_TRACK_OCTAVES_DOWN * heldIn(values, LIMITS, KEY_TRACK)
  // Through scratch (`RING`), making nothing and passing no double through a call: a switch calls this on the audio thread (I4b).
  RING[DESIGN_CUTOFF] = heldIn(values, LIMITS, CUTOFF) * 2 ** -octavesDown
  RING[DESIGN_Q] = 0.5 / (1 - res)
  RING[DESIGN_RATE] = sampleRate
  RING[DESIGN_GAIN] = heldIn(values, LIMITS, GAIN)
  RING[RING_BOOST] = GAIN_BOOST
  // Over the bound the band's gain at the cutoff rises towards the lowpass's (`mixAt`): its ring is counted as the lowpass's.
  RING[DESIGN_MODE] = mode === BANDPASS && res > RES_BOUND ? 0 : mode
  RING[RING_SECTIONS] = Math.round(heldIn(values, LIMITS, SLOPE)) === 1 ? 2 : 1
  designRing()
  let seconds = RING[RING_SECONDS] as number
  // Capped by statements, not a ternary with a constant arm (which keeps a heap number).
  if (!(seconds < CAP)) seconds = CAP
  if (!(seconds > 0)) seconds = 0
  return seconds
}

export const filterNode: NodeDefinition = {
  type: 'filter',
  label: 'Filter',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // 1× under `normal`, 2× under `high`, the drive and the filter together (ADR-0011 rule 3; decision 5).
  oversampling: 1,
  tailSeconds: filterTailSeconds,
  create: (setup) => new Filter(setup.sampleRate, oversamplingFactor(1, setup.quality) === 2 ? new Oversampler(2) : null),
}
