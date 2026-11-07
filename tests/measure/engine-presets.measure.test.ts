import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { measurePresets, silentCases, skippedCases } from '../harness/cpu-presets'
import { takeReport } from '../harness/report'

/*
 * The engine PI's CPU harness: µs per 128-frame block for every preset playing the reference phrase (ADR-0015 rule 6) in
 * three parts, and µs per voice per block (the chord's cost divided by four). The presets are the Factory's instruments and
 * effects, the examples' instrument tracks, the Starters and the reference patches (`tests/harness/patches.ts`).
 * `skipped` lists the example tracks left out, with the reason.
 * Docs: docs/active/PLAN-engine-pi-i0-safety-net.md.
 *
 * Run: npm run measure -- tests/measure/engine-presets.measure.test.ts
 * Prints one JSON object { environment, loadBefore, loadAfter, baseline, presets, skipped }; with MEASURE_OUT_DIR=<folder> it also writes
 * the same JSON to <folder>/cpu-presets.json. Same conditions as the other measure files: the native runner of
 * vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 */

describe.runIf(process.env.MEASURE)('preset cpu measure', () => {
  it('prints the cost of every preset playing the reference phrase', () => {
    const presets = takeReport('presets', SAMPLE_RATE, BLOCK_SIZE, measurePresets, { skipped: skippedCases() })
    expect(presets.length).toBeGreaterThan(0)
    // A case that plays nothing in any part would have timed an idle engine.
    expect(silentCases(presets)).toEqual([])
  }, 1_800_000)
})
