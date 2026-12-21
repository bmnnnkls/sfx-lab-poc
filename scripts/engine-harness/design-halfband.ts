/**
 * The halfbands' design (I5 step 3, ADR-0011 rule 3): prints the coefficients of `src/core/dsp/aa/halfband.ts`, as they are
 * written there, from the two specs in `tests/harness/halfband-design.ts` (the first stage, 2× from the base rate; the second,
 * 2× to 4×). The halfband's test checks the module's constants against the same design function bit for bit, so a change of
 * spec is made there, the constants printed here are pasted into the module, and the loops in it are given the new count.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/design-halfband.ts
 *
 * Prints each stage's spec, its order, the rejection the order reaches and its band edges at 44.1 and 48 kHz, then the two
 * constants. Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { FIRST_STAGE, type HalfbandSpec, SECOND_STAGE, designHalfband } from '../../tests/harness/halfband-design.ts'

const kilohertz = (hz: number): string => `${(hz / 1000).toFixed(1)} kHz`

/** The band edges of `spec` at `baseRate`, the halfband running at `rate` (twice the base rate for the first stage, four times for the second). */
const edges = (spec: HalfbandSpec, rate: number): string =>
  `passband to ${kilohertz(((1 - 2 * spec.transition) / 4) * rate)}, stopband from ${kilohertz(((1 + 2 * spec.transition) / 4) * rate)}`

const describe = (name: string, spec: HalfbandSpec, factor: number): readonly number[] => {
  const design = designHalfband(spec)
  console.log(`${name}: ${spec.attenuation} dB asked over a transition of ${spec.transition}; order ${design.order}, ${design.coefficients.length} coefficients, ${design.attenuation.toFixed(2)} dB`)
  for (const baseRate of [44100, 48000]) console.log(`  at ${kilohertz(baseRate)}: ${edges(spec, baseRate * factor)}`)
  return design.coefficients
}

const first = describe('First stage (1× to 2×)', FIRST_STAGE, 2)
const second = describe('Second stage (2× to 4×)', SECOND_STAGE, 4)

console.log('')
console.log(`export const HALFBAND_COEFFICIENTS: readonly number[] = [\n  ${first.map(String).join(', ')},\n]`)
console.log(`export const HALFBAND_4X_COEFFICIENTS: readonly number[] = [${second.map(String).join(', ')}]`)
