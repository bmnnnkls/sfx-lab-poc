/**
 * The fits of the DSP kit's fast sine and tan (I5, ADR-0005 rule 7): prints `sinTurn`'s S1 to S9 and `tanPi`'s T0 to T4 as
 * `src/core/dsp/fast-math.ts` writes them, from the specs in `tests/harness/fast-math-fit.ts` (whose comment says how each fit
 * runs). `fast-math.test.ts` checks the module's constants against the same fits bit for bit, so a change of spec is made there,
 * the constants printed here are pasted into the module, and its doc comments get the new bounds.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/fit-fast-math.ts
 *
 * Prints each fit's largest error on its grid and the steps it solved, then the constants. Imports only relative paths: the loader
 * does not resolve the @core aliases.
 */
import { SINE_FIT, TAN_FIT, remez } from '../../tests/harness/fast-math-fit.ts'

const sine = remez(SINE_FIT)
const tan = remez(TAN_FIT)

console.log(`sinTurn: sin(2πz) on [0, ¼] by z·s(z²), absolute error ${sine.worst.toExponential(3)} (${(20 * Math.log10(sine.worst)).toFixed(1)} dBFS), ${sine.solved} step(s) solved`)
console.log(`tanPi: tan(πx)·(¼ − x²)/x by t(x²), relative error ${tan.worst.toExponential(3)} (${((1200 * tan.worst) / Math.LN2).toExponential(2)} cent at most), ${tan.solved} step(s) solved`)
console.log('')
for (const [k, c] of sine.coefficients.entries()) console.log(`const S${2 * k + 1} = ${c}`)
console.log('')
for (const [k, c] of tan.coefficients.entries()) console.log(`const T${k} = ${c}`)
