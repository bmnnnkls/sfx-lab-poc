import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { measureNodes } from '../harness/cpu-nodes'
import { takeReport } from '../harness/report'

/*
 * The engine PI's CPU harness: µs per 128-frame block for every registered node type, default parameters, a signal on
 * its inputs, and again in stereo for the nodes that can run there. Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run measure -- tests/measure/engine-nodes.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, nodes }; with MEASURE_OUT_DIR=<folder> it also writes
 * the same JSON to <folder>/cpu-nodes.json. Same conditions as the scene file (engine-cpu.measure.test.ts): the native runner
 * of vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 */

describe.runIf(process.env.MEASURE)('node cpu measure', () => {
  it('prints the cost of every node type', () => {
    const nodes = takeReport('nodes', SAMPLE_RATE, BLOCK_SIZE, measureNodes)
    expect(nodes.length).toBeGreaterThan(0)
  }, 1_800_000)
})
