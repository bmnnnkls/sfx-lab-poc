import { describe, expect, it, onTestFinished } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { PRESET_BUDGET_US, type SkippedCase, assemblyProblems, measurePresets, missingPerVoice, overBudget, presetCases, silentCases, skippedCases, soundingIdle } from '../harness/cpu-presets'
import { takeReport } from '../harness/report'
import { setBlockModeDefault } from '../../src/core/instrument'

/*
 * The engine PI's CPU harness: µs per 128-frame block for every preset playing the reference phrase (ADR-0015 rule 6) in
 * three parts, the same track idle (no notes), and µs per voice per block (the chord's cost less the idle cost, divided by the
 * voices sounding in the chord; the chord divided by four stays beside it as `chordDiv4`). The presets are the Factory's instruments and
 * effects, the examples' instrument tracks, the Starters and the reference patches (`tests/harness/patches.ts`).
 * `skipped` lists the example tracks left out, and the cases that have no per-voice row, each with its reason. The test also
 * asserts what the run must have assembled (row order, no idle row for an effect, `skipped` filled), so `npm test` does not render for it,
 * and ADR-0015 rule 6's budget: no Factory per-voice row over 40 µs (`overBudget`), and every Factory instrument with one (`missingPerVoice`).
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * `BLOCK_MODE=0` renders with block mode off (ADR-0005: every node its whole block), so two runs show what block mode saves per
 * preset; the JSON's `blockMode` says which.
 *
 * Run: npm run measure -- tests/measure/engine-presets.measure.test.ts
 * Prints one JSON object { blockMode, environment, loadBefore, loadAfter, baseline, presets, skipped }; with MEASURE_OUT_DIR=<folder> it also writes
 * the same JSON to <folder>/cpu-presets.json. Same conditions as the other measure files: the native runner of
 * vitest.measure.config.ts, a quiet machine for a baseline, skipped in the normal suite.
 */

describe.runIf(process.env.MEASURE)('preset cpu measure', () => {
  it('prints the cost of every preset playing the reference phrase', () => {
    const blockMode = process.env.BLOCK_MODE !== '0'
    setBlockModeDefault(blockMode)
    onTestFinished(() => setBlockModeDefault(true))
    const cases = presetCases()
    let skipped: SkippedCase[] = []
    let perVoiceSkipped: SkippedCase[] = []
    const presets = takeReport(
      'presets',
      SAMPLE_RATE,
      BLOCK_SIZE,
      () => {
        const result = measurePresets(cases)
        perVoiceSkipped = result.skipped
        skipped = [...skippedCases(), ...result.skipped]
        return result.rows
      },
      () => ({ blockMode, skipped }),
    )
    expect(presets.length).toBeGreaterThan(0)
    // A case that plays nothing in any part would have timed an idle engine; an idle track that plays something is not idle.
    expect(silentCases(presets)).toEqual([])
    expect(soundingIdle(presets)).toEqual([])
    // ADR-0015 rule 6: every Factory preset at most 40 µs per voice per block, a voice with all its lanes (I6 step 5).
    const factory = presets.filter((row) => row.source === 'factory' && row.part === 'per-voice').sort((a, b) => b.median - a.median)
    process.stdout.write(`\nPreset budget: ${factory.length} Factory per-voice rows, the dearest ${factory.slice(0, 3).map((row) => `${row.id} ${row.median.toFixed(2)}`).join(', ')} µs; budget ${PRESET_BUDGET_US} µs.\n`)
    expect(overBudget(presets)).toEqual([])
    // Every Factory instrument has a per-voice row, so none escapes the budget: none is skipped today, and a new one fails here.
    expect(missingPerVoice(cases, presets)).toEqual([])
    // The assembly: row order, no idle row for an effect, `skipped` holding the left-out tracks and the cases without a per-voice row.
    expect(assemblyProblems(cases, presets, perVoiceSkipped)).toEqual([])
    expect(skipped.map((entry) => entry.id)).toEqual([...skippedCases(), ...perVoiceSkipped].map((entry) => entry.id))
    expect(skipped.length).toBeGreaterThanOrEqual(skippedCases().length)
  }, 1_800_000)
})
