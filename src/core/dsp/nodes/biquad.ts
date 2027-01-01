import { TAIL_LEVEL } from './tail'

/** RBJ cookbook filter modes, in the order the mode parameter offers them. */
export const FILTER_MODES = ['lowpass', 'highpass', 'bandpass', 'notch', 'peak', 'low shelf', 'high shelf', 'all-pass'] as const

export interface Coefficients {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
}

/** Where `designBiquadInto` reads its settings from (`args`) and writes the coefficients to (`out`). */
export const DESIGN_CUTOFF = 0
export const DESIGN_Q = 1
export const DESIGN_RATE = 2
export const DESIGN_GAIN = 3
export const DESIGN_MODE = 4
export const B0 = 0
export const B1 = 1
export const B2 = 2
export const A1 = 3
export const A2 = 4

/** RBJ cookbook biquad. `gainDb` moves peak and both shelves; the pass filters ignore it. Allocates the result: for setup and tests. */
export const designBiquad = (mode: number, cutoff: number, q: number, sampleRate: number, gainDb = 0): Coefficients => {
  const args = new Float64Array(5)
  args[DESIGN_CUTOFF] = cutoff
  args[DESIGN_Q] = q
  args[DESIGN_RATE] = sampleRate
  args[DESIGN_GAIN] = gainDb
  args[DESIGN_MODE] = mode
  const out = new Float64Array(5)
  designBiquadInto(out, args)
  return { b0: out[B0] as number, b1: out[B1] as number, b2: out[B2] as number, a1: out[A1] as number, a2: out[A2] as number }
}

/**
 * `designBiquad` with its settings read from `args` and the five coefficients written to `out` (both at the indices above),
 * with the same arithmetic: a node redesigns in `process` without allocating (ADR-0005 rule 1), and no double crosses the
 * call, where V8 would box it if the call isn't inlined.
 */
export const designBiquadInto = (out: Float64Array, args: Float64Array): void => {
  const cutoff = args[DESIGN_CUTOFF] as number
  const q = args[DESIGN_Q] as number
  const sampleRate = args[DESIGN_RATE] as number
  const gainDb = args[DESIGN_GAIN] as number
  const w0 = (2 * Math.PI * Math.min(cutoff, sampleRate * 0.45)) / sampleRate
  const cosW0 = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const A = 10 ** (gainDb / 40)
  const sqrtA = Math.sqrt(A)

  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number
  switch (FILTER_MODES[args[DESIGN_MODE] as number]) {
    case 'highpass':
      b0 = (1 + cosW0) / 2
      b1 = -(1 + cosW0)
      b2 = b0
      a0 = 1 + alpha
      a1 = -2 * cosW0
      a2 = 1 - alpha
      break
    case 'bandpass':
      b0 = alpha
      b1 = 0
      b2 = -alpha
      a0 = 1 + alpha
      a1 = -2 * cosW0
      a2 = 1 - alpha
      break
    case 'notch':
      b0 = 1
      b1 = -2 * cosW0
      b2 = 1
      a0 = 1 + alpha
      a1 = -2 * cosW0
      a2 = 1 - alpha
      break
    case 'peak':
      b0 = 1 + alpha * A
      b1 = -2 * cosW0
      b2 = 1 - alpha * A
      a0 = 1 + alpha / A
      a1 = -2 * cosW0
      a2 = 1 - alpha / A
      break
    case 'low shelf':
      b0 = A * (A + 1 - (A - 1) * cosW0 + 2 * sqrtA * alpha)
      b1 = 2 * A * (A - 1 - (A + 1) * cosW0)
      b2 = A * (A + 1 - (A - 1) * cosW0 - 2 * sqrtA * alpha)
      a0 = A + 1 + (A - 1) * cosW0 + 2 * sqrtA * alpha
      a1 = -2 * (A - 1 + (A + 1) * cosW0)
      a2 = A + 1 + (A - 1) * cosW0 - 2 * sqrtA * alpha
      break
    case 'high shelf':
      b0 = A * (A + 1 + (A - 1) * cosW0 + 2 * sqrtA * alpha)
      b1 = -2 * A * (A - 1 + (A + 1) * cosW0)
      b2 = A * (A + 1 + (A - 1) * cosW0 - 2 * sqrtA * alpha)
      a0 = A + 1 - (A - 1) * cosW0 + 2 * sqrtA * alpha
      a1 = 2 * (A - 1 - (A + 1) * cosW0)
      a2 = A + 1 - (A - 1) * cosW0 - 2 * sqrtA * alpha
      break
    case 'all-pass':
      b0 = 1 - alpha
      b1 = -2 * cosW0
      b2 = 1 + alpha
      a0 = 1 + alpha
      a1 = -2 * cosW0
      a2 = 1 - alpha
      break
    default: // lowpass
      b0 = (1 - cosW0) / 2
      b1 = 1 - cosW0
      b2 = b0
      a0 = 1 + alpha
      a1 = -2 * cosW0
      a2 = 1 - alpha
  }
  out[B0] = b0 / a0
  out[B1] = b1 / a0
  out[B2] = b2 / a0
  out[A1] = a1 / a0
  out[A2] = a2 / a0
}

/**
 * How long a biquad with these coefficients keeps ringing after its input stops, in seconds: until its slowest pole has
 * died away to −80 dB (`TAIL_LEVEL`) from the input's level (the declarations go through `designRing`, which counts from the section's
 * resonant peak). `sections` identical biquads in a row (the filter's
 * 24 dB slope is two) ring longer: a double pole's ring `(n + 1)·rⁿ` first grows, then dies. A pole on or outside the unit
 * circle never dies: `Infinity`.
 */
export const ringSeconds = (c: Coefficients, sampleRate: number, sections: 1 | 2 = 1): number => ringSecondsOf(c.a1, c.a2, sampleRate, sections)

/** `ringSeconds` from the two feedback coefficients alone, the same arithmetic: no object made. */
export const ringSecondsOf = (a1: number, a2: number, sampleRate: number, sections: 1 | 2 = 1): number => {
  const discriminant = a1 * a1 - 4 * a2
  const radius = discriminant < 0 ? Math.sqrt(a2) : Math.max(Math.abs((-a1 + Math.sqrt(discriminant)) / 2), Math.abs((-a1 - Math.sqrt(discriminant)) / 2))
  if (!(radius < 1)) return Infinity
  if (radius === 0) return 0
  // The time constant in samples: the ring falls by e every `tau` samples.
  const tau = -1 / Math.log(radius)
  const level = Math.log(1 / TAIL_LEVEL)
  if (sections === 1) return (level * tau) / sampleRate
  // x·e^(1−x) = TAIL_LEVEL, x the time in time constants from the start: x − ln x = 1 + ln(1 / TAIL_LEVEL), solved by Newton from above.
  let x = level + 1 + Math.log(level + 1)
  for (let step = 0; step < 20; step++) x -= (x - Math.log(x) - 1 - level) / (1 - 1 / x)
  return (x * tau) / sampleRate
}

/**
 * `RING`'s slots past the design's (`DESIGN_*`): how many identical sections in a row (1 or 2), the result in seconds, and, for a mode
 * with a gain (a peak or a shelf), the largest boost its parameter's range allows, in dB (`designRing`).
 */
export const RING_SECTIONS = 5
export const RING_SECONDS = 6
export const RING_BOOST = 7
/**
 * The scratch the tail declarations work their ring out in (`designRing`): the design's arguments at `DESIGN_*`, `RING_SECTIONS`,
 * `RING_BOOST`, and the result at `RING_SECONDS`. A declaration runs on the audio thread (I4b), so nothing passes a double through a call
 * that may not be inlined (its argument or its result would be a heap number): the values go through this array.
 */
export const RING = new Float64Array(8)
const RING_OUT = new Float64Array(5)
/** The design at the range's largest boost (`designRing`): its arguments, and its coefficients. */
const RING_LOUD_ARGS = new Float64Array(5)
const RING_LOUD = new Float64Array(5)
/** What `peakInto` leaves: the loudest gain of the coefficients it was handed. */
const RING_PEAK = new Float64Array(1)
/** `TAIL_LEVEL`, module-local: an imported constant read in arithmetic on the audio thread can stay a heap number. */
const RING_LEVEL = TAIL_LEVEL
/** Indices in `FILTER_MODES`. */
const PEAK_MODE = FILTER_MODES.indexOf('peak')
const LOW_SHELF_MODE = FILTER_MODES.indexOf('low shelf')
const HIGH_SHELF_MODE = FILTER_MODES.indexOf('high shelf')
const ALL_PASS = FILTER_MODES.indexOf('all-pass')

/**
 * The loudest gain of the section `c` holds (`B0` to `A2`) into `RING_PEAK[0]`: at DC (z = 1), at Nyquist (z = −1), at the design's own
 * frequency in `RING` (a bell's top, whether its poles are complex or real: real below Q 1/(2A)) and, with complex poles, at their angle
 * (a resonance's peak). Its poles inside the unit circle (`designRing` checked), so no denominator is 0. Locals and `Math` only.
 */
const peakInto = (c: Float64Array): void => {
  const b0 = c[B0] as number
  const b1 = c[B1] as number
  const b2 = c[B2] as number
  const a1 = c[A1] as number
  const a2 = c[A2] as number
  const sampleRate = RING[DESIGN_RATE] as number
  // (No `Infinity` and no constant in a ternary's arm: either keeps a heap number.)
  const dc = Math.abs(b0 + b1 + b2) / Math.abs(1 + a1 + a2)
  const ny = Math.abs(b0 - b1 + b2) / Math.abs(1 - a1 + a2)
  let peak = dc > ny ? dc : ny
  {
    // At the design's frequency, as `designBiquadInto` limits it.
    const w = (2 * Math.PI * Math.min(RING[DESIGN_CUTOFF] as number, sampleRate * 0.45)) / sampleRate
    const c1 = Math.cos(w)
    const s1 = Math.sin(w)
    const c2 = Math.cos(2 * w)
    const s2 = Math.sin(2 * w)
    const nr = b0 + b1 * c1 + b2 * c2
    const ni = b1 * s1 + b2 * s2
    const dr = 1 + a1 * c1 + a2 * c2
    const di = a1 * s1 + a2 * s2
    const atW0 = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di))
    if (atW0 > peak) peak = atW0
  }
  if (a1 * a1 - 4 * a2 < 0 && a2 > 0) {
    let cosine = -a1 / (2 * Math.sqrt(a2))
    if (cosine < -1) cosine = -1
    if (cosine > 1) cosine = 1
    const w = Math.acos(cosine)
    const c1 = Math.cos(w)
    const s1 = Math.sin(w)
    const c2 = Math.cos(2 * w)
    const s2 = Math.sin(2 * w)
    const nr = b0 + b1 * c1 + b2 * c2
    const ni = b1 * s1 + b2 * s2
    const dr = 1 + a1 * c1 + a2 * c2
    const di = a1 * s1 + a2 * s2
    const resonance = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di))
    if (resonance > peak) peak = resonance
  }
  RING_PEAK[0] = peak
}

/**
 * How long the biquad `RING` describes rings after its input stops, into `RING[RING_SECONDS]`: its slowest pole (the current design's)
 * until it has died away to −80 dB (`TAIL_LEVEL`) below the input, counted from the loudest the ring can start at (`peakInto`), every
 * section's together:
 *
 * * **A mode with a gain** (a peak or a shelf) counts from the louder of its design now and its design at the largest boost its range
 *   allows (`RING_BOOST`: ±24 dB in the filter, ±18 dB in an EQ band), at the same frequency and Q. Its state can still hold what an
 *   earlier, louder setting stored (a gain turned to 0 or down just before the input stops), and that decays at the poles it has now. So
 *   a peak or a shelf at a gain of 0, an exact passthrough of what arrives, still declares the ring it could be holding.
 * * **An all-pass**, |H| = 1, is 1 − 2·(a band-pass of peak 1): it rings from twice its input, so it counts from twice its peak.
 * * **Every mode** counts from twice that again (ln 2 time constants more): the margin the 12 dB and real-pole sections lacked, whose
 *   slow pole can carry more of a step than the loudest gain shows.
 *
 * The arithmetic of `ringSecondsOf` written out, with locals and `Math` only: nothing made, nothing boxed once optimised.
 */
export const designRing = (): void => {
  designBiquadInto(RING_OUT, RING)
  const sampleRate = RING[DESIGN_RATE] as number
  const sections = RING[RING_SECTIONS] === 2 ? 2 : 1
  const mode = RING[DESIGN_MODE] as number
  const a1 = RING_OUT[A1] as number
  const a2 = RING_OUT[A2] as number
  const discriminant = a1 * a1 - 4 * a2
  // The poles' radius.
  // Initialised: a `let` that starts undefined is kept as a heap number (docs/dev/gotchas.md).
  let radius = 0
  if (discriminant < 0) radius = Math.sqrt(a2)
  else {
    const root = Math.sqrt(discriminant)
    const r1 = Math.abs((-a1 + root) / 2)
    const r2 = Math.abs((-a1 - root) / 2)
    radius = r1 > r2 ? r1 : r2
  }
  if (!(radius < 1)) {
    RING[RING_SECONDS] = Infinity
    return
  }
  if (radius === 0) {
    RING[RING_SECONDS] = 0
    return
  }
  peakInto(RING_OUT)
  let peak = RING_PEAK[0] as number
  if (mode === PEAK_MODE || mode === LOW_SHELF_MODE || mode === HIGH_SHELF_MODE) {
    // The design at the range's largest boost, its poles inside the unit circle whatever the gain (A > 0).
    for (let k = 0; k < 5; k++) RING_LOUD_ARGS[k] = RING[k] as number
    RING_LOUD_ARGS[DESIGN_GAIN] = RING[RING_BOOST] as number
    designBiquadInto(RING_LOUD, RING_LOUD_ARGS)
    peakInto(RING_LOUD)
    const loud = RING_PEAK[0] as number
    if (loud > peak) peak = loud
  }
  if (peak < 1) peak = 1
  if (mode === ALL_PASS) peak *= 2
  if (sections === 2) peak *= peak
  peak *= 2
  // The time constant in samples: the ring falls by e every `tau` samples; `level` is how far it falls, in time constants.
  const tau = -1 / Math.log(radius)
  const level = Math.log(peak / RING_LEVEL)
  if (sections === 1) {
    RING[RING_SECONDS] = (level * tau) / sampleRate
    return
  }
  // x·e^(1−x) = the level, x the time in time constants from the start: x − ln x = 1 + level, solved by Newton from above.
  let x = level + 1 + Math.log(level + 1)
  for (let step = 0; step < 20; step++) x -= (x - Math.log(x) - 1 - level) / (1 - 1 / x)
  RING[RING_SECONDS] = (x * tau) / sampleRate
}

/**
 * `designRing` with its arguments and result as numbers: for the tests and the main thread (a declaration on the audio thread goes
 * through `RING` itself). The same arithmetic as `ringSeconds(designBiquad(...), sampleRate, sections)` counted from the peak.
 * `boostDb`: the range's largest boost for a mode with a gain (`RING_BOOST`), by default the gain itself.
 */
export const designRingSeconds = (mode: number, cutoff: number, q: number, sampleRate: number, gainDb: number, sections: 1 | 2 = 1, boostDb = gainDb): number => {
  RING[RING_BOOST] = boostDb
  RING[DESIGN_CUTOFF] = cutoff
  RING[DESIGN_Q] = q
  RING[DESIGN_RATE] = sampleRate
  RING[DESIGN_GAIN] = gainDb
  RING[DESIGN_MODE] = mode
  RING[RING_SECTIONS] = sections
  designRing()
  return RING[RING_SECONDS] as number
}
