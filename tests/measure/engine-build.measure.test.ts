import { describe, expect, it } from 'vitest'
import { BUILD_SHAPES, measureBuilds } from '../harness/cpu-build'
import { GARBAGE_CASES, type GarbageSite, editGarbageObjects, editGarbageSites, garbageRowId, measureEditsGarbage } from '../harness/cpu-build-garbage'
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
 * Then what a structural edit leaves live and what it allocates (I4a step 4's follow-up; `tests/harness/cpu-build-garbage.ts`): the
 * 80-node voice at 32 voices edited by identity, the count from 32 to 24 and back, and one node of every voice made new, each with the
 * plans handed over again and with a copy per edit; with GARBAGE_BREAKDOWN=1 also both kinds of bytes by the function that allocated
 * them and the live objects by kind.
 *
 * Run: npm run measure -- tests/measure/engine-build.measure.test.ts
 * Prints three JSON objects, { environment, loadBefore, loadAfter, baseline, builds } and the same with `build-slices` and
 * `build-garbage`; with MEASURE_OUT_DIR=<folder> it also writes them to <folder>/cpu-builds.json, <folder>/cpu-build-slices.json and
 * <folder>/cpu-build-garbage.json. Same conditions as the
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

  it('prints the heap and the buffers one structural edit of the 80-node voice at 32 voices leaves live and allocates', async () => {
    const breakdown: Record<string, { live: GarbageSite[]; allocated: GarbageSite[]; objects: Record<string, number> }> = {}
    const rows = await takeReportAsync('build-garbage', SAMPLE_RATE, BLOCK_SIZE, async () => {
      const measured = await measureEditsGarbage()
      if (process.env.GARBAGE_BREAKDOWN === '1') {
        for (const of of GARBAGE_CASES.filter(({ posted }) => !posted)) {
          breakdown[of.edit] = { live: await editGarbageSites(of, 'live'), allocated: await editGarbageSites(of, 'allocated'), objects: await editGarbageObjects(of) }
        }
      }
      return measured
    }, () => (Object.keys(breakdown).length > 0 ? { breakdown } : {}))
    expect(rows.map((row) => row.id)).toEqual(GARBAGE_CASES.flatMap((of) => (['live', 'allocated'] as const).map((measure) => garbageRowId(of, measure))))
  }, 600_000)
})
