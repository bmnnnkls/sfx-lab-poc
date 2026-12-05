import { describe, expect, it } from 'vitest'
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
 * Rows, in this order: kit/blep-saw (a saw at C7 through the band-limited edges), kit/sin-turn, kit/tan-pi (`kit-edges.ts`);
 * kit/adaa-tanh (the block form), kit/adaa-tanh-at (the per-frame form in a node-like loop), kit/halfband-2x, kit/halfband-4x
 * (`kit-shapers.ts`).
 */

describe.runIf(process.env.MEASURE)('kit cpu measure', () => {
  it('prints the cost of every kit helper', () => {
    const rows = takeReport('kit', SAMPLE_RATE, BLOCK_SIZE, measureKit)
    expect(rows.length).toBeGreaterThan(0)
  }, 1_800_000)
})
