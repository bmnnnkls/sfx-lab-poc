import { describe, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE, measureKit } from '../harness/cpu-kit'
import { takeReport } from '../harness/report'

/*
 * The engine PI's CPU harness for the DSP kit: µs per 128-frame block for each helper, one row each (`kit/<name>`).
 *
 * Run: npm run measure -- tests/measure/engine-kit.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, kit }; with MEASURE_OUT_DIR=<folder> it also writes the
 * same JSON to <folder>/cpu-kit.json. Same conditions as the node file (engine-nodes.measure.test.ts): the native runner of
 * vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 *
 * Unlike the other measure files this one does not assert that it measured something: the kit has no helpers (no rows) yet, and an
 * empty list is its answer until it has.
 */

describe.runIf(process.env.MEASURE)('kit cpu measure', () => {
  it('prints the cost of every kit helper', () => {
    takeReport('kit', SAMPLE_RATE, BLOCK_SIZE, measureKit)
  }, 1_800_000)
})
