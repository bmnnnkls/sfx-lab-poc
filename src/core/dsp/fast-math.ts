/*
 * The shared conversions an inner loop makes per frame (ADR-0005 rule 7): `exp2` and `log2`, and the DSP kit's two (I5):
 * `sinTurn`, the sine of a phase in turns, and `tanPi`, the `tan` a filter's coefficient takes. Each is a polynomial (`tanPi`
 * a polynomial over one division) on a reduced range, accurate to the bound it states over the input range it states, which
 * its test checks (`fast-math.test.ts`), so every node converts a moving pitch the same way and within the
 * same bound, and the engine's audio-rate parameters map a knob's logarithmic scale per frame through them
 * (`param-scale.ts`'s `normLane` and `denormLane`; ADR-0004 "Rates and smoothing" rule 2). It is not faster than V8's own:
 * measured alone, `exp2` took 6.7 ns a call and `2 **` 4.7. `Math.pow`, `2 **`, `Math.log` and `midiToFrequency` stay for
 * setup, for values worked out once per block, and for tests. `sinTurn` and `tanPi` are also the same on every JavaScript
 * engine, where `Math.sin` and `Math.tan` may differ in the last bits (ADR-0012 rule 3).
 *
 * A double passed to or returned from a call V8 doesn't inline is boxed (ADR-0005 rule 1), so these are small enough to be
 * inlined where they are called, and the allocation probe checks the nodes and the parameter tables that call them. Whether
 * they are inlined is V8's call, made again at each tier: in a node's frame loop take the in-place form (`exp2At`,
 * `sinTurnAt`, `tanPiAt`), which passes no double. Measured (I5 step 2): `out[j] = sinTurn(p)` in a block function read about
 * 1 KB a block in the probe's harness while Maglev and TurboFan traded the function, 0 under either tier alone, and the step's
 * performance review reproduced 790 to 940 B a block in steady state in a node-like loop; `sinTurnAt` and `tanPiAt` read 0 in
 * every order tried.
 */

/**
 * The inputs `exp2` is accurate over, and what it clamps to: the exponents of float32's normal numbers (2^-126 to 2^126),
 * far past anything a parameter needs (a detune is ±1 octave, a cutoff's travel 10, a pitch's 11), so the clamp never
 * touches a musical value and a buffer of results never overflows a float32 or turns subnormal.
 */
export const EXP2_MIN = -126
export const EXP2_MAX = 126

/** 2^n for every whole n of the range, exact, by n − `EXP2_MIN`. */
const POWERS = Float64Array.from({ length: EXP2_MAX - EXP2_MIN + 1 }, (_, k) => 2 ** (k + EXP2_MIN))
/** `EXP2_MIN` and `EXP2_MAX` as plain locals of this module (an imported constant read in a hot path boxes, `gotchas.md`). */
const LOWEST = -126
const HIGHEST = 126

/*
 * 2^f on [-0.5, 0.5] as 1 + f·q(f), q of degree 5: the minimax fit of the relative error with the constant term held at 1
 * (a Remez exchange), so 2^0 is 1 exactly and every whole power of two comes out exact. Its largest relative error is
 * 2.6e-9, 4.4e-6 cent, over 200 times inside the thousandth of a cent rule 7 asks for.
 */
const C1 = 0.6931472149680391
const C2 = 0.24022652782875725
const C3 = 0.05550310550997107
const C4 = 0.009617692974956902
const C5 = 0.0013406643904570418
const C6 = 0.0001559467752832681

/**
 * 2 to the power `x`, within a relative error of 3e-9 (under a thousandth of a cent: 2^(0.001 / 1200) − 1 is 5.8e-7) for
 * `x` from `EXP2_MIN` to `EXP2_MAX`; exact for a whole `x`. Outside the range it is the value at the nearer end; NaN gives NaN.
 * The whole part of `x` comes from a table of exact powers of two, the rest from the polynomial on [-0.5, 0.5].
 */
export const exp2 = (x: number): number => {
  const clamped = x < LOWEST ? LOWEST : x > HIGHEST ? HIGHEST : x
  const whole = Math.round(clamped)
  const f = clamped - whole
  return (1 + f * (C1 + f * (C2 + f * (C3 + f * (C4 + f * (C5 + f * C6)))))) * (POWERS[whole - LOWEST] as number)
}

/**
 * `exp2` of `values[at]`, written back in its place: the same arithmetic, written out, with no double passed to the call or
 * returned from it. For a node's loop that converts per frame in a method V8 may leave out of line, where `exp2`'s argument and
 * result would each be boxed (ADR-0005 rule 1; the oscillator's moving pitch). Bit for bit `exp2` (`fast-math.test.ts`).
 */
export const exp2At = (values: Float64Array, at: number): void => {
  const x = values[at] as number
  const clamped = x < LOWEST ? LOWEST : x > HIGHEST ? HIGHEST : x
  const whole = Math.round(clamped)
  const f = clamped - whole
  values[at] = (1 + f * (C1 + f * (C2 + f * (C3 + f * (C4 + f * (C5 + f * C6)))))) * (POWERS[whole - LOWEST] as number)
}

/** The smallest positive normal double, 2^-1022: `log2` is accurate from here to the largest double. */
export const LOG2_MIN = 2.2250738585072014e-308

/** A double's bits, for `log2`'s exponent and mantissa: one element, read through both views (no allocation per call). */
const BITS = new Float64Array(1)
const WORDS = new Uint32Array(BITS.buffer)
/** The view's index of the word holding the sign, the exponent and the mantissa's top bits: 1 on a little-endian machine. */
const HIGH = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1 ? 1 : 0
/** `LOG2_MIN` as a plain local of this module (an imported constant read in a hot path boxes, `gotchas.md`). */
const SMALLEST = 2.2250738585072014e-308

/*
 * log2(m) on [√½, √2) as (2 / ln 2) · atanh(t), t = (m − 1) / (m + 1), |t| ≤ 0.1716: atanh's series to t⁹, the coefficients
 * (2 / ln 2) / (2k + 1). The first term left out is under 1.1e-9 there, so the largest error is 1.0e-9 (1.2e-6 cent), over 800
 * times inside the thousandth of a cent rule 7 asks for; log2(1) is 0 exactly, so every whole power of two comes out exact.
 */
const L1 = 2 / Math.LN2
const L3 = L1 / 3
const L5 = L1 / 5
const L7 = L1 / 7
const L9 = L1 / 9
const ROOT2 = Math.SQRT2

/**
 * The base-2 logarithm of `x`, within 1.1e-9 (under a thousandth of a cent: 0.001 / 1200 is 8.3e-7) for `x` from `LOG2_MIN`
 * (2^-1022) to the largest double; exact for a whole power of two. The exponent comes from the double's bits, the mantissa,
 * brought to [√½, √2), through the series. Below the range it is the value at `LOG2_MIN` (−1022), and 0 gives −Infinity;
 * +Infinity gives +Infinity; a negative number or NaN gives NaN.
 */
export const log2 = (x: number): number => {
  if (!(x >= SMALLEST && x < Infinity)) return x > 0 ? (x === Infinity ? Infinity : -1022) : x === 0 ? -Infinity : Number.NaN
  BITS[0] = x
  const high = WORDS[HIGH] as number
  let exponent = (high >>> 20) - 1023
  // The same mantissa with the exponent of 1: m in [1, 2).
  WORDS[HIGH] = (high & 0x000fffff) | 0x3ff00000
  let m = BITS[0] as number
  if (m >= ROOT2) {
    m *= 0.5
    exponent += 1
  }
  const t = (m - 1) / (m + 1)
  const t2 = t * t
  return exponent + t * (L1 + t2 * (L3 + t2 * (L5 + t2 * (L7 + t2 * L9))))
}

/*
 * sin(2πz) on z ∈ [−¼, ¼] as z·s(z²), s of degree 4, odd, so the sine of 0 and of ½ turn is 0 exactly: the minimax fit of the
 * absolute error, a Remez exchange in u = z² (`tests/harness/fast-math-fit.ts`, printed by
 * `scripts/engine-harness/fit-fast-math.ts`). Its largest error is 3.34e-9 (−169.5 dBFS), under float32's resolution and far
 * under the −120 dBFS the plan asks of the sine wave's harmonics (a degree-7 fit reaches only −117).
 */
const S1 = 6.2831851600894755
const S3 = -41.34165503141587
const S5 = 81.60100407324131
const S7 = -76.54978229321206
const S9 = 39.53670606329529

/** S1 to S9 as a list, for the test that the fit gives them (`fast-math.test.ts`); the loops read the constants above. */
export const SIN_TURN_COEFFICIENTS: readonly number[] = [S1, S3, S5, S7, S9]

/**
 * The sine of `x` turns, sin(2πx), within 3.4e-9 (−169 dBFS) of the sine of the exact phase for |x| up to 2^20 turns (a
 * node keeps its phase in [0, 1)); NaN and ±Infinity give NaN. The phase is brought to the quarter-wave around the peak (the
 * cosine of `x` − ¼ turn, which is even) with no branch: y = x − ¼ less its nearest whole number, then z = ¼ − |y| in
 * [−¼, ¼]. Taking the whole number off is exact; the subtraction of ¼ rounds by |x|·2^-53 turns at most, nothing below 1.
 */
export const sinTurn = (x: number): number => {
  const shifted = x - 0.25
  const z = 0.25 - Math.abs(shifted - Math.round(shifted))
  const z2 = z * z
  return z * (S1 + z2 * (S3 + z2 * (S5 + z2 * (S7 + z2 * S9))))
}

/**
 * `sinTurn` of `values[at]`, written back in its place: the same arithmetic, written out, with no double passed to the call or
 * returned from it (as `exp2At`, for a loop V8 may leave out of line). Bit for bit `sinTurn` (`fast-math.test.ts`).
 */
export const sinTurnAt = (values: Float64Array, at: number): void => {
  const shifted = (values[at] as number) - 0.25
  const z = 0.25 - Math.abs(shifted - Math.round(shifted))
  const z2 = z * z
  values[at] = z * (S1 + z2 * (S3 + z2 * (S5 + z2 * (S7 + z2 * S9))))
}

/*
 * tan(πx) for |x| < ½ as x·t(x²) / (¼ − x²): the factor ¼ − x² holds the poles at ±½, so t is smooth on the whole range (the
 * next poles, at ±3/2, are far) and of degree 4 in x² it fits tan(πx)·(¼ − x²)/x to a relative error of 3.8e-8, the minimax
 * fit of the relative error (a Remez exchange on a grid, `tests/harness/fast-math-fit.ts`, printed by
 * `scripts/engine-harness/fit-fast-math.ts`). A relative error e in the coefficient g = tan(π·fc/fs) is at most e in the
 * cutoff it gives (the cutoff moves by e·sin(2πx)/(2πx) of itself), so 3.8e-8 is 6.5e-5 cent, 150 times inside the hundredth
 * of a cent the plan asks of a filter's cutoff (the degree-3 fit gives 2.2e-3 cent).
 */
const T0 = 0.7853981337778875
const T1 = -0.557730676809363
const T2 = -0.13493945762226942
const T3 = -0.05083175495337616
const T4 = -0.03013272518281572

/** T0 to T4 as a list, for the test that the fit gives them (`fast-math.test.ts`); the loops read the constants above. */
export const TAN_PI_COEFFICIENTS: readonly number[] = [T0, T1, T2, T3, T4]

/**
 * tan(πx), within a relative error of 4e-8 for |x| < ½: the coefficient g = tan(π·fc/fs) of a trapezoidal filter, whose `x`
 * is the cutoff over the sample rate (20 Hz to 20 kHz at 44.1 kHz is 4.5e-4 to 0.4535), with one division. ¼ − x² is taken
 * as (½ − x)(½ + x), whose first factor is exact near the pole, so the bound holds to it. Odd, 0 at 0; ±½ gives ±Infinity,
 * and past ±½ it is not `tan`. NaN gives NaN.
 */
export const tanPi = (x: number): number => {
  const u = x * x
  return (x * (T0 + u * (T1 + u * (T2 + u * (T3 + u * T4))))) / ((0.5 - x) * (0.5 + x))
}

/**
 * `tanPi` of `values[at]`, written back in its place: the same arithmetic, written out, with no double passed to the call or
 * returned from it (as `exp2At`). Bit for bit `tanPi` (`fast-math.test.ts`).
 */
export const tanPiAt = (values: Float64Array, at: number): void => {
  const x = values[at] as number
  const u = x * x
  values[at] = (x * (T0 + u * (T1 + u * (T2 + u * (T3 + u * T4))))) / ((0.5 - x) * (0.5 + x))
}
