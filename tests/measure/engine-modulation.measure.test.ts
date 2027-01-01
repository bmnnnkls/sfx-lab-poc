import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { measureModulation, unmodulatedTypes } from '../harness/cpu-modulation'
import { takeReport } from '../harness/report'

/*
 * The modulated-parameter runner (ADR-0005 rule 3): µs per 128-frame block of every node type with each numeric parameter
 * under a curve, against the same node with none (`tests/harness/cpu-modulation.ts` says how), the math types again with no
 * input wired, the four executor rows kept from the earlier runner, and the audio-rate parameters under a route (I2's four, the
 * sampler's and the comb's pitch). The target is 1.2×; every row above it is listed with its reason in docs/measurements/engine-pi-i2/derives/README.md, and the
 * route rows in docs/measurements/engine-pi-i2/audio-rate/README.md.
 *
 * Run: npm run measure -- tests/measure/engine-modulation.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, modulation, unmodulated }: `modulation` the rows
 * (`ModulationRow`: id, median µs per block, trials, path, type, param, modulated, unwired, and on a modulated row `ratio` and
 * `extra`),
 * `unmodulated` the types without a numeric parameter. With MEASURE_OUT_DIR=<folder> it also writes the same JSON to
 * <folder>/cpu-modulation.json. Same conditions as the other engine runners: the native runner of vitest.measure.config.ts,
 * a quiet machine for a baseline, skipped in the normal suite. About 45 s.
 */

describe.runIf(process.env.MEASURE)('modulated-parameter cpu measure', () => {
  it('prints the cost of a parameter under a curve against a constant one, for every node type', () => {
    const rows = takeReport('modulation', SAMPLE_RATE, BLOCK_SIZE, measureModulation, () => ({ unmodulated: unmodulatedTypes() }))
    expect(rows.length).toBeGreaterThan(0)
  }, 1_800_000)
})
