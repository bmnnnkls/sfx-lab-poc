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
 * died away to −80 dB (`TAIL_LEVEL`) from the loudest the ring gets. `sections` identical biquads in a row (the filter's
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

/** The scratch `designRingSeconds` designs into: a tail declaration runs on the audio thread when a switch stops a node (I4b), and makes nothing. */
const RING_ARGS = new Float64Array(5)
const RING_OUT = new Float64Array(5)

/**
 * `ringSeconds(designBiquad(mode, cutoff, q, sampleRate, gainDb), sampleRate, sections)`, the same arithmetic, through scratch arrays: no
 * object made, for the tail declarations (ADR-0005 `tailSeconds`), which a switch calls on the audio thread.
 */
export const designRingSeconds = (mode: number, cutoff: number, q: number, sampleRate: number, gainDb: number, sections: 1 | 2 = 1): number => {
  RING_ARGS[DESIGN_CUTOFF] = cutoff
  RING_ARGS[DESIGN_Q] = q
  RING_ARGS[DESIGN_RATE] = sampleRate
  RING_ARGS[DESIGN_GAIN] = gainDb
  RING_ARGS[DESIGN_MODE] = mode
  designBiquadInto(RING_OUT, RING_ARGS)
  return ringSecondsOf(RING_OUT[A1] as number, RING_OUT[A2] as number, sampleRate, sections)
}
