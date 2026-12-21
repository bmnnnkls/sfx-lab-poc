/**
 * I5 step 10: some of the preset runner's cases alone in a process, for the swap runs (a tree of the step with one node's file swapped
 * for its I4b version): which of the five nodes a preset's rise comes from. The cases are the runner's own (`presetCases`), picked by
 * id, measured as `measurePresets` measures them (the reference phrase's four parts, trials interleaved, the per-voice row).
 *
 * Run from a tree's root (it imports that tree's code):
 * node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs docs/measurements/engine-pi-i5/cost-pass/scripts/presets-some.ts <out.json> <case id> ...
 */
import { writeFileSync } from 'node:fs'
import { loadavg } from 'node:os'
import { measurePresets, presetCases } from '../../../../../tests/harness/cpu-presets.ts'

const [out, ...ids] = process.argv.slice(2)
if (!out || ids.length === 0) throw new Error('usage: presets-some.ts <out.json> <case id> ...')
const cases = presetCases().filter((preset) => ids.includes(preset.id))
if (cases.length !== ids.length) throw new Error(`found ${cases.map((c) => c.id).join(', ')} of ${ids.join(', ')}`)
const loadBefore = loadavg()
const { rows, skipped } = measurePresets(cases)
const loadAfter = loadavg()
for (const row of rows) if (row.id.endsWith('/per-voice') || row.id.endsWith('/pattern')) console.log(`${row.id.padEnd(56)} ${row.median.toFixed(2).padStart(8)} ${row.unit}`)
console.log(`load ${loadBefore.map((l) => l.toFixed(2)).join(' ')} -> ${loadAfter.map((l) => l.toFixed(2)).join(' ')}  (${process.cwd()})`)
writeFileSync(out, `${JSON.stringify({ folder: process.cwd(), loadBefore, loadAfter, skipped, rows: rows.map((row) => ({ id: row.id, unit: row.unit, median: row.median, trials: row.trials })) }, null, 1)}\n`)
