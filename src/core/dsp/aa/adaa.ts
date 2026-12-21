/*
 * First-order antiderivative anti-aliasing (ADAA) for memoryless curves (ADR-0011 rule 2): in place of the curve f at each
 * frame, the mean of f over the straight line from the previous input to this one, (F(x) − F(x₁)) / (x − x₁), F being f's
 * antiderivative. What a curve adds above the Nyquist frequency is then smoothed by a one-frame box before it is sampled, so it
 * folds back much weaker, most of all what lands low in the band; the output is half a frame late. Where the two inputs barely
 * differ the quotient would divide rounding by almost nothing, so the curve is read at their midpoint instead, which is what the
 * quotient tends to there.
 *
 * One curve so far, the filter's drive: `tanh`, whose antiderivative is log cosh. A curve is added here with its
 * antiderivative and its test.
 *
 * The helper's shape is the kit's: its state is a `Float64Array` of `ADAA_STATE` the caller makes in `create` (the last input
 * and F there), and it either fills a caller's array for a block (`tanhAdaa`) or works on one element in place (`tanhAdaaAt`),
 * so no double crosses a call that V8 may leave out of line (ADR-0005 rule 1). It reads no parameter, context or node. A
 * gain before the curve is the caller's: `tanh(g·x) / g` is the curve on g·x, divided by g.
 */

/** The state of one curve: the last input, then the antiderivative at it. Zeros are the state at rest (input 0, F(0) = 0). */
export const ADAA_STATE = 2

/**
 * Below this difference between two inputs the curve is read at their midpoint. The quotient's rounding is a few ulps of F
 * over the difference: just above 1e-5 it was measured at 2.5e-11 for inputs near 1, 2.5e-10 near 10, 7e-10 near 63 (the
 * drive's top gain on a full-scale input) and 1.1e-8 near 1000, against the curve's mean over the step. The midpoint's own
 * error is under |f''| · d² / 24, below 4e-12 for `tanh` there, so the two rules meet without an audible step.
 */
export const ADAA_EPSILON = 1e-5

/** `ADAA_EPSILON` as a plain local of this module (an imported constant read in a hot path boxes, `gotchas.md`). */
const EPSILON = 1e-5

/**
 * log cosh x, the antiderivative of `tanh` that is 0 at 0, for every finite x: |x| + log((1 + e^(−2|x|)) / 2), written as
 * |x| + log1p(expm1(−2|x|) / 2) so it never overflows (cosh does past 710) and stays within an ulp of x near 0, where it is
 * x² / 2 (the form with log 2 is off by an ulp of log 2 whatever x is, which a quotient over a small step divides up). For
 * setup and tests; the loops below write it out.
 */
export const logCosh = (x: number): number => {
  const a = Math.abs(x)
  return a + Math.log1p(0.5 * Math.expm1(-2 * a))
}

/**
 * `tanh` with first-order ADAA over `frames` frames: `output[i]` from `input[i]` and the frame before it (the state's, for the
 * first), the state left at the last frame. `input` and `output` may be the same array.
 */
export const tanhAdaa = (state: Float64Array, input: Float64Array, output: Float64Array, frames: number): void => {
  let previous = state[0] as number
  let antiderivative = state[1] as number
  for (let i = 0; i < frames; i++) {
    const x = input[i] as number
    const a = x < 0 ? -x : x
    const next = a + Math.log1p(0.5 * Math.expm1(-2 * a))
    const difference = x - previous
    output[i] = difference > EPSILON || difference < -EPSILON ? (next - antiderivative) / difference : Math.tanh(0.5 * (x + previous))
    previous = x
    antiderivative = next
  }
  state[0] = previous
  state[1] = antiderivative
}

/**
 * `tanhAdaa` for one frame, in place: `values[at]` is the input and becomes the output. The same arithmetic, written out, bit
 * for bit (`adaa.test.ts`), for a loop that runs a curve between other per-frame work (a drive before a filter).
 */
export const tanhAdaaAt = (state: Float64Array, values: Float64Array, at: number): void => {
  const x = values[at] as number
  const previous = state[0] as number
  const a = x < 0 ? -x : x
  const next = a + Math.log1p(0.5 * Math.expm1(-2 * a))
  const difference = x - previous
  values[at] = difference > EPSILON || difference < -EPSILON ? (next - (state[1] as number)) / difference : Math.tanh(0.5 * (x + previous))
  state[0] = x
  state[1] = next
}

/** The state at rest: an input of 0 before the first frame. Allocates nothing. */
export const clearAdaa = (state: Float64Array): void => {
  state[0] = 0
  state[1] = 0
}
