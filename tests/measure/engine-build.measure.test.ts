import { describe, expect, it } from 'vitest'
import { BUILD_SHAPES, measureBuilds } from '../harness/cpu-build'
import { measureBuildSlices } from '../harness/cpu-build-slices'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { takeReport, takeReportAsync } from '../harness/report'

/*
 * The engine PI's CPU harness: the build time and the memory of the flagship voice's instrument at voice and unison lane counts,
 * up to the cap of 128 copies of the voice stage and past it (I3b step 6, decision 6; `tests/harness/cpu-build.ts`).
 *
 * Then the builds in slices (I4a step 2, decision 3; `tests/harness/cpu-build-slices.ts`): every plan of the shipped content in slices
 * of the worklet's budget (`BUILD_UNITS_PER_BLOCK`), after every node type's `create` was warmed as `prepareEngine` warms them, and
 * cold, each in a thread of its own; the flagship's build at the cap in slices of that budget, half and twice it, each slice timed,
 * with the install; every node type's `create` and its units; the pool's allocation at the cap's two shapes.
 *
 * Run: npm run measure -- tests/measure/engine-build.measure.test.ts
 * Prints two JSON objects, { environment, loadBefore, loadAfter, baseline, builds } and the same with `build-slices`; with
 * MEASURE_OUT_DIR=<folder> it also writes them to <folder>/cpu-builds.json and <folder>/cpu-build-slices.json. Same conditions as the
 * other measure files: the native runner of vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 * About 20 s.
 */

describe.runIf(process.env.MEASURE)('instrument build measure', () => {
  it('prints the build time and the memory of the flagship instrument at each shape', () => {
    const builds = takeReport('builds', SAMPLE_RATE, BLOCK_SIZE, () => measureBuilds())
    expect(builds.map((row) => row.id)).toEqual(BUILD_SHAPES.map(({ count, lanes }) => `build/flagship/${count}x${lanes}`))
  }, 600_000)

  it('prints the slices of the real plans, warm and cold, and of the flagship build at the cap, every node type\'s units and the pool at the cap', async () => {
    const rows = await takeReportAsync('build-slices', SAMPLE_RATE, BLOCK_SIZE, () => measureBuildSlices())
    expect(rows.length).toBeGreaterThan(3)
  }, 600_000)
})
