/**
 * I5 step 10: the flagship reference voice at one lane at `normal` and at `high`, as the preset runner measures it (the reference
 * phrase's four parts, µs per voice per block: the chord less the idle track, divided by the voices sounding). The two cases differ
 * only in the project's quality (`Project.quality`), and run in one process, their trials interleaved (`measurePresets`).
 *
 * Run from a tree's root (it imports that tree's code):
 * node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/flagship-quality.ts [<out.json>]
 */
import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { measurePresets, presetCases } from '../../../../../tests/harness/cpu-presets.ts'

const flagship = presetCases().find((preset) => preset.id.endsWith('/flagship'))
if (!flagship) throw new Error('no flagship case')
const cases = [
  { ...flagship, id: `${flagship.id}@normal` },
  { ...flagship, id: `${flagship.id}@high`, project: { ...flagship.project, quality: 'high' as const } },
]
const loadBefore = loadavg()
const { rows, skipped } = measurePresets(cases)
const loadAfter = loadavg()
const report = {
  folder: process.cwd(),
  loadBefore,
  loadAfter,
  skipped,
  rows: rows.map((row) => ({ id: row.id, unit: row.unit, median: row.median, spread: row.spread, trials: row.trials, voices: 'chordVoices' in row ? row.chordVoices : undefined })),
}
for (const row of report.rows) console.log(`${row.id.padEnd(48)} ${row.median.toFixed(2).padStart(8)} ${row.unit}`)
console.log(`load ${loadBefore.map((l) => l.toFixed(2)).join(' ')} -> ${loadAfter.map((l) => l.toFixed(2)).join(' ')}  (${process.cwd()})`)
if (process.argv[2]) writeFileSync(process.argv[2], `${JSON.stringify(report, null, 1)}\n`)
