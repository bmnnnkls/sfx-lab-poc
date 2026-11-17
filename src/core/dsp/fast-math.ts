/*
 * The shared conversions an inner loop makes per frame (ADR-0005 rule 7): `exp2` and `log2` here, the rest of the kit to
 * come (I5). Each is a polynomial on a reduced range, accurate to a thousandth of a cent or better over the input range it
 * states, which its test checks (`fast-math.test.ts`), so every node converts a moving pitch the same way and within the
 * same bound, and the engine's audio-rate parameters map a knob's logarithmic scale per frame through them
 * (`param-scale.ts`'s `normLane` and `denormLane`; ADR-0004 "Rates and smoothing" rule 2). It is not faster than V8's own:
 * measured alone, `exp2` took 6.7 ns a call and `2 **` 4.7. `Math.pow`, `2 **`, `Math.log` and `midiToFrequency` stay for
 * setup, for values worked out once per block, and for tests.
 *
 * A double passed to or returned from a call V8 doesn't inline is boxed (ADR-0005 rule 1), so these are small enough to be
 * inlined where they are called, and the allocation probe checks the nodes and the parameter tables that call them.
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
