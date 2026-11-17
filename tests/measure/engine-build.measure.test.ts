import { describe, expect, it } from 'vitest'
import { BUILD_SHAPES, measureBuilds } from '../harness/cpu-build'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { takeReport } from '../harness/report'

/*
 * The engine PI's CPU harness: the build time and the memory of the flagship voice's instrument at voice and unison lane counts,
 * up to the cap of 128 copies of the voice stage and past it (I3b step 6, decision 6; `tests/harness/cpu-build.ts`).
 *
 * Run: npm run measure -- tests/measure/engine-build.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, builds }; with MEASURE_OUT_DIR=<folder> it also writes
 * the same JSON to <folder>/cpu-builds.json. Same conditions as the other measure files: the native runner of
 * vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite. About 10 s.
 */

describe.runIf(process.env.MEASURE)('instrument build measure', () => {
  it('prints the build time and the memory of the flagship instrument at each shape', () => {
    const builds = takeReport('builds', SAMPLE_RATE, BLOCK_SIZE, () => measureBuilds())
    expect(builds.map((row) => row.id)).toEqual(BUILD_SHAPES.map(({ count, lanes }) => `build/flagship/${count}x${lanes}`))
  }, 600_000)
})
