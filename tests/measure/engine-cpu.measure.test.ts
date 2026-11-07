import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE, measureScenes } from '../harness/cpu'
import { takeReport } from '../harness/report'

/*
 * The engine PI's CPU harness: ms per 128-frame block for every scene of the examples, the demo project and the Starters.
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run measure -- tests/measure/engine-cpu.measure.test.ts
 * It must run under vitest.measure.config.ts (the script does): the default config's module runner makes the engine about 2x slower.
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, scenes }; with MEASURE_OUT_DIR=<folder> it also writes
 * the same JSON to <folder>/cpu-scenes.json, since vitest's own output shares the console. The nodes and the presets
 * have files of their own (each measure file runs in its own process; rows depend a little on what ran before them).
 * Skipped in the normal suite: timings are not assertions.
 * A run is a baseline only when the load average, before and after, is below half the core count, and the runner is the native one.
 */

describe.runIf(process.env.MEASURE)('engine cpu measure', () => {
  it('prints the cost of every scene', () => {
    const scenes = takeReport('scenes', SAMPLE_RATE, BLOCK_SIZE, measureScenes)
    expect(scenes.length).toBeGreaterThan(0)
  }, 1_800_000)
})
