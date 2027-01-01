import { describe, expect, it } from 'vitest'
import { BLOCK_SIZE, SAMPLE_RATE } from '../harness/cpu'
import { NOTE_ONS_PER_TRIAL, NOTE_ON_TRIALS, NOTE_ON_VELOCITY, measureNoteOns, noteOnUseCases } from '../harness/cpu-note-on'
import { takeReport } from '../harness/report'

/*
 * The note-on block (I4b step 2): µs for a note-on and the block its voice starts in (the restart walk included), for a voice of four
 * oscillators with three switched off (stored, and by a binding from the velocity) against the same voice with one oscillator and with all
 * four on (`tests/harness/cpu-note-on.ts`); and (I4b step 4) a voice of four uses of a layer module with three switched off, against the voice
 * with one use and with all four on, its floor the one-use voice's.
 * Each row's `withinFloor` says whether its median is within the one-oscillator voice's range of trials above that voice's median.
 *
 * Run: npm run measure -- tests/measure/engine-note-on.measure.test.ts
 * Prints one JSON object { velocity, noteOnsPerTrial, trials, floor, environment, loadBefore, loadAfter, baseline, noteOns }; with
 * MEASURE_OUT_DIR=<folder> it also writes it to <folder>/cpu-noteOns.json; the module cases likewise as `noteOnUses`. Skipped in the normal
 * suite: timings are not assertions.
 */

describe.runIf(process.env.MEASURE)('note-on block measure', () => {
  it('prints the note-on block of the reference voices', () => {
    let floor = 0
    const rows = takeReport(
      'noteOns',
      SAMPLE_RATE,
      BLOCK_SIZE,
      () => {
        const result = measureNoteOns()
        floor = result.floor
        return result.rows
      },
      () => ({ velocity: NOTE_ON_VELOCITY, noteOnsPerTrial: NOTE_ONS_PER_TRIAL, trials: NOTE_ON_TRIALS, floor }),
    )
    expect(rows.length).toBe(4)
  }, 600_000)

  it('prints the note-on block of the voices of module uses (I4b step 4)', () => {
    let floor = 0
    const rows = takeReport(
      'noteOnUses',
      SAMPLE_RATE,
      BLOCK_SIZE,
      () => {
        const result = measureNoteOns(noteOnUseCases())
        floor = result.floor
        return result.rows
      },
      () => ({ velocity: NOTE_ON_VELOCITY, noteOnsPerTrial: NOTE_ONS_PER_TRIAL, trials: NOTE_ON_TRIALS, floor }),
    )
    expect(rows.length).toBe(4)
  }, 600_000)
})
