import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { measureAutomation } from '../harness/cpu-automation'
import { takeReport } from '../harness/report'

/*
 * The engine PI's automated-parameter ratio: µs per 128-frame block of a node with one parameter under an automation
 * curve against the same node without, through the plan executor (an insert graph, `tests/harness/cpu-automation.ts`).
 * I1's exit criterion is a ratio of at most 1.2, checked at step 9; until every node is ported the adapter runs an
 * automated v1 node a frame at a time, as `processAutomatedRun` did, so the ratio is recorded, not gated.
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i1-node-contract.md.
 *
 * Run: npm run measure -- tests/measure/engine-automation.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, automation }; with MEASURE_OUT_DIR=<folder> it also
 * writes the same JSON to <folder>/cpu-automation.json. Same conditions as the other engine runners: the native runner of
 * vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 */

describe.runIf(process.env.MEASURE)('automation cpu measure', () => {
  it('prints the cost of an automated parameter against a constant one', () => {
    const rows = takeReport('automation', SAMPLE_RATE, BLOCK_SIZE, measureAutomation)
    expect(rows.length).toBeGreaterThan(0)
  }, 600_000)
})
