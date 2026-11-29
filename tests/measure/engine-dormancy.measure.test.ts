import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { DORMANCY_TRIALS, VOICE_PAIR_LANES, VOICE_PAIR_VOICES, WALK_LANES, WALK_VOICES, measureDormancyPairs, measureSleepingReturn, measureVoicePair, measureWalk } from '../harness/cpu-dormancy'
import { takeReport } from '../harness/report'

/*
 * Dormancy's cost (I4b step 6, `tests/harness/cpu-dormancy.ts`): the 0 µs pairs (a branch switched off, dormant by an off reader, unwired, or
 * the unselected branch of a selector stand-in made of `active` bindings, each against the same graph without the branch, as paired
 * differences trial by trial: `withinFloor` when their median is no more than their spread above 0), and the walk on the flagship reference at 32 voices × 4 lanes
 * (one voice's walk, with every part running and with its Level off; a block with a switch toggled every block, and a chord's note-ons,
 * walked and with the walks off).
 *
 * Run: npm run measure -- tests/measure/engine-dormancy.measure.test.ts
 * Prints two JSON objects, { trials, environment, loadBefore, loadAfter, baseline, dormancy } and { voices, lanes, ..., walk }; with
 * MEASURE_OUT_DIR=<folder> it also writes them to <folder>/cpu-dormancy.json and cpu-walk.json. Skipped in the normal suite.
 */

describe.runIf(process.env.MEASURE)('dormancy measure', () => {
  it('prints the 0 µs pairs', () => {
    const rows = takeReport('dormancy', SAMPLE_RATE, BLOCK_SIZE, () => measureDormancyPairs(), { trials: DORMANCY_TRIALS })
    expect(rows.length).toBe(8)
  }, 600_000)

  it('prints the sleeping return against the empty return (I4b step 7)', () => {
    const rows = takeReport('sleeping-return', SAMPLE_RATE, BLOCK_SIZE, () => measureSleepingReturn(), { trials: DORMANCY_TRIALS })
    expect(rows.length).toBe(2)
  }, 600_000)

  it('prints the voice-stage pair at 8 × 4', () => {
    const rows = takeReport('voice-pair', SAMPLE_RATE, BLOCK_SIZE, () => measureVoicePair(), { voices: VOICE_PAIR_VOICES, lanes: VOICE_PAIR_LANES, trials: DORMANCY_TRIALS })
    expect(rows.length).toBe(3)
  }, 600_000)

  it('prints the walk on the flagship reference at 32 × 4', () => {
    const rows = takeReport('walk', SAMPLE_RATE, BLOCK_SIZE, () => measureWalk(), { voices: WALK_VOICES, lanes: WALK_LANES, trials: DORMANCY_TRIALS })
    expect(rows.length).toBe(8)
  }, 600_000)
})
