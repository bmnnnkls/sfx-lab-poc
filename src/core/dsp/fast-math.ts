/*
 * The shared conversions an inner loop makes per frame (ADR-0005 rule 7): `exp2` here, `log2` and the rest of the kit to
 * come. Each is a polynomial on a reduced range, accurate to a thousandth of a cent or better over the input range it
 * states, which its test checks (`fast-math.test.ts`), so every node converts a moving pitch the same way and within the
 * same bound. It is not faster than V8's own: measured alone, `exp2` took 6.7 ns a call and `2 **` 4.7. `Math.pow`, `2 **`
 * and `midiToFrequency` stay for setup, for values worked out once per block, and for tests.
 *
 * A double passed to or returned from a call V8 doesn't inline is boxed (ADR-0005 rule 1), so these are small enough to be
 * inlined where they are called, and the allocation probe checks the nodes that call them.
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
