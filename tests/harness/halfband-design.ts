/*
 * The design of the halfbands in `src/core/dsp/aa/halfband.ts` (ADR-0011 rule 3): a polyphase IIR halfband, two chains of
 * first-order allpass sections in z², whose sum is an elliptic lowpass with its band edges mirrored about a quarter of the
 * rate it runs at (Valenzuela and Constantinides, 1983; the closed form as Laurent de Soras's HIIR writes it). Pure
 * arithmetic: `scripts/engine-harness/design-halfband.ts` prints its constants, and the halfband's test checks that the
 * constants in the module are what this gives, bit for bit.
 *
 * A design is two numbers. `transition` is the width of the band between the passband's edge and the stopband's, as a share of
 * the rate the halfband runs at (the doubled rate): the passband runs to (1 − 2·transition) / 4 of that rate and the stopband
 * from (1 + 2·transition) / 4. `attenuation` is the stopband's least rejection in dB. The order is the least odd number that
 * reaches it; the passband's ripple follows from the stopband's (the two chains are power complementary, |H(f)|² +
 * |H(rate/2 − f)|² = 1), so at 70 dB of rejection the passband is flat to under a millionth of a dB.
 */

/** What a halfband is designed for. */
export interface HalfbandSpec {
  /** The least rejection in the stopband, in dB. */
  readonly attenuation: number
  /** The transition band's width, as a share of the doubled rate. */
  readonly transition: number
}

/** A halfband's design: its coefficients in rising order, the first and every second one the first chain's, the others the second's. */
export interface HalfbandDesign {
  readonly coefficients: readonly number[]
  /** The order of the elliptic lowpass the two chains make: 2 · coefficients + 1. */
  readonly order: number
  /** The rejection the order reaches, in dB: at least the spec's. */
  readonly attenuation: number
}

/** The passband's edge both stages hold, in Hz: what is heard. */
export const PASSBAND_HZ = 20000
/** The lowest base rate the engine runs at, where the passband's edge is nearest a quarter of the doubled rate. */
export const LOWEST_BASE_RATE = 44100

/**
 * The first stage, 2× from the base rate. Its passband ends at 20 kHz at a 44.1 kHz base rate, so its stopband starts at the
 * mirror of 20 kHz there, 24.1 kHz: nothing that folds back below 20 kHz is spared, at 44.1 kHz as at 48 (where the passband
 * runs to 21.8 kHz and the stopband from 26.2, both beyond the plan's 20 and 28). 70 dB asked; the order that reaches it, 13 (six
 * coefficients), gives 78.2.
 */
export const FIRST_STAGE: HalfbandSpec = { attenuation: 70, transition: 0.5 - (2 * PASSBAND_HZ) / (2 * LOWEST_BASE_RATE) }

/**
 * The second stage of 4×, from twice the base rate to four times. Its passband has only to hold the first stage's, and what it
 * must reject is what would fold onto the first stage's passband or transition band: from twice the base rate less the first
 * stage's stopband edge. In its own terms the transition is (1 − 2 · the first's) / 4, a much wider band, so a much shorter
 * filter (order seven, three coefficients) rejects more: 83.3 dB, from 69.8 kHz at a 48 kHz base rate.
 */
export const SECOND_STAGE: HalfbandSpec = { attenuation: 70, transition: (1 - 2 * FIRST_STAGE.transition) / 4 }

/** `x` to the whole power `n` ≥ 0, by squaring (HIIR's `ipowp`). */
const powerOf = (x: number, n: number): number => {
  let result = 1
  let base = x
  let exponent = n
  while (exponent > 0) {
    if ((exponent & 1) === 1) result *= base
    base *= base
    exponent >>= 1
  }
  return result
}

/** The selectivity `k` and the nome `q` of the elliptic function for a transition band of `transition`. */
const transitionParameters = (transition: number): { readonly k: number; readonly q: number } => {
  const root = Math.tan(((1 - transition * 2) * Math.PI) / 4)
  const k = root * root
  const kksqrt = (1 - k * k) ** 0.25
  const e = (0.5 * (1 - kksqrt)) / (1 + kksqrt)
  const e2 = e * e
  const e4 = e2 * e2
  const q = e * (1 + e4 * (2 + e4 * (15 + 150 * e4)))
  return { k, q }
}

/** The least odd order whose rejection reaches `attenuation` dB at the nome `q` (at least 3). */
const orderFor = (attenuation: number, q: number): number => {
  const power = 10 ** (-attenuation / 10)
  const a = power / (1 - power)
  let order = Math.ceil(Math.log((a * a) / 16) / Math.log(q))
  if ((order & 1) === 0) order++
  return order === 1 ? 3 : order
}

/** The rejection, in dB, that `order` reaches at the nome `q`: `orderFor` turned round. */
const attenuationOf = (order: number, q: number): number => {
  const a = 4 * Math.exp(order * 0.5 * Math.log(q))
  return -10 * Math.log10(a / (1 + a))
}

const numeratorSum = (q: number, order: number, c: number): number => {
  let result = 0
  let i = 0
  let sign = 1
  let term: number
  do {
    term = powerOf(q, i * (i + 1)) * Math.sin(((i * 2 + 1) * c * Math.PI) / order) * sign
    result += term
    sign = -sign
    i++
  } while (Math.abs(term) > 1e-100)
  return result
}

const denominatorSum = (q: number, order: number, c: number): number => {
  let result = 0
  let i = 1
  let sign = -1
  let term: number
  do {
    term = powerOf(q, i * i) * Math.cos((i * 2 * c * Math.PI) / order) * sign
    result += term
    sign = -sign
    i++
  } while (Math.abs(term) > 1e-100)
  return result
}

/** The `index`th coefficient (from 0) of the halfband of `order`. */
const coefficientOf = (index: number, k: number, q: number, order: number): number => {
  const c = index + 1
  const numerator = numeratorSum(q, order, c) * q ** 0.25
  const denominator = denominatorSum(q, order, c) + 0.5
  const ww = numerator / denominator
  const wwsq = ww * ww
  const x = Math.sqrt((1 - wwsq * k) * (1 - wwsq / k)) / (1 + wwsq)
  return (1 - x) / (1 + x)
}

/** The halfband of least order for `spec`. */
export const designHalfband = (spec: HalfbandSpec): HalfbandDesign => {
  const { k, q } = transitionParameters(spec.transition)
  const order = orderFor(spec.attenuation, q)
  const count = (order - 1) / 2
  const coefficients: number[] = []
  for (let index = 0; index < count; index++) coefficients.push(coefficientOf(index, k, q, order))
  return { coefficients, order, attenuation: attenuationOf(order, q) }
}
