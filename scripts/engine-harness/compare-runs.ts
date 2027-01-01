/**
 * Compares two harness JSON files (the output of `npm run measure`), row by row.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
 *
 * Rows are matched by id across every section of the files (any top-level array of { id, median }). Prints id, median A,
 * median B and the difference; flags a row whose medians differ by more than 10% (see tests/harness/timing.ts) or that
 * only one file has. Exit code 1 when any row is flagged, when the two files were taken by different runners or with different
 * inlining (the allocation probe's `inlining` key), when an id
 * appears twice in a file, or when there are no rows to compare. Prints a warning line (no failure) when the Node or V8 versions of
 * the two files differ (a file without a V8 version, from before it was recorded, differs from none). A row may carry
 * `absoluteTolerance`: two medians within it are never flagged (the allocation rows at the floor).
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { readFileSync } from 'node:fs'
import { DIFFERENCE_LIMIT, differsBy, relativeDifference } from '../../tests/harness/timing.ts'

interface Report {
  environment?: { commit?: string; cores?: number; runner?: string; node?: string; v8?: string }
  /** The allocation probe's: false when the run had the optimiser's inlining off (`ALLOC_SITES=noinline`). A file without it had inlining. */
  inlining?: boolean
  loadBefore?: number[]
  loadAfter?: number[]
  baseline?: boolean
  [section: string]: unknown
}

const [fileA, fileB] = process.argv.slice(2)
if (!fileA || !fileB) {
  console.error('usage: compare-runs.ts <a.json> <b.json>')
  process.exit(2)
}

const read = (path: string): Report => JSON.parse(readFileSync(path, 'utf8')) as Report

/** id -> median, over every section that is an array of rows, and the ids that appear more than once (in a section or across two). */
const rowsOf = (report: Report): { rows: Map<string, number>; tolerances: Map<string, number>; duplicates: string[] } => {
  const rows = new Map<string, number>()
  const tolerances = new Map<string, number>()
  const duplicates: string[] = []
  for (const value of Object.values(report)) {
    if (!Array.isArray(value)) continue
    for (const row of value) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || typeof row.median !== 'number') continue
      if (rows.has(row.id)) duplicates.push(row.id)
      rows.set(row.id, row.median)
      if (typeof row.absoluteTolerance === 'number') tolerances.set(row.id, row.absoluteTolerance)
    }
  }
  return { rows, tolerances, duplicates }
}

const a = read(fileA)
const b = read(fileB)
const { rows: rowsA, tolerances: tolerancesA, duplicates: duplicatesA } = rowsOf(a)
const { rows: rowsB, tolerances: tolerancesB, duplicates: duplicatesB } = rowsOf(b)
const ids = [...new Set([...rowsA.keys(), ...rowsB.keys()])]
const width = Math.max(2, ...ids.map((id) => id.length))
const num = (value: number | undefined): string => (value === undefined ? '-' : value.toPrecision(4))

const describeRun = (name: string, report: Report): string =>
  `${name}: commit ${report.environment?.commit?.slice(0, 7) ?? '?'}, load ${report.loadBefore?.[0]?.toFixed(2) ?? '?'} -> ${report.loadAfter?.[0]?.toFixed(2) ?? '?'} (${report.environment?.cores ?? '?'} cores), runner ${report.environment?.runner ?? '?'}, node ${report.environment?.node ?? '?'}, v8 ${report.environment?.v8 ?? 'unknown'}, baseline ${report.baseline ?? '?'}`
console.log(describeRun('A', a))
console.log(describeRun('B', b))
let failed = false
if (a.environment?.runner !== b.environment?.runner) {
  console.log(`WARNING: the runs were taken by different runners (${a.environment?.runner ?? '?'} and ${b.environment?.runner ?? '?'}); their numbers are not comparable`)
  failed = true
}
if ((a.inlining ?? true) !== (b.inlining ?? true)) {
  console.log(`WARNING: the runs differ in the optimiser's inlining (A ${a.inlining ?? true}, B ${b.inlining ?? true}); their allocation figures are not comparable`)
  failed = true
}
// A file from before the harness recorded V8's version has none: that is not a difference, and the A/B lines say "v8 unknown".
const differs = (x: string | undefined, y: string | undefined): boolean => x !== undefined && y !== undefined && x !== y
if (differs(a.environment?.node, b.environment?.node) || differs(a.environment?.v8, b.environment?.v8)) {
  console.log(`WARNING: the runs were taken on different versions (A node ${a.environment?.node ?? '?'} v8 ${a.environment?.v8 ?? 'unknown'}, B node ${b.environment?.node ?? '?'} v8 ${b.environment?.v8 ?? 'unknown'}); sizes and the optimiser's choices depend on them`)
}
for (const [name, duplicates] of [['A', duplicatesA], ['B', duplicatesB]] as const) {
  for (const id of duplicates) console.log(`ERROR: id appears more than once in ${name}: ${id}`)
  if (duplicates.length > 0) failed = true
}
console.log(`${'id'.padEnd(width)}  ${'median A'.padStart(10)}  ${'median B'.padStart(10)}  ${'diff'.padStart(7)}`)

let flagged = 0
for (const id of ids) {
  const medianA = rowsA.get(id)
  const medianB = rowsB.get(id)
  const missing = medianA === undefined || medianB === undefined
  // A row can say two medians within an absolute tolerance are one figure (a row at zero); the larger of the two files' tolerances counts.
  const tolerance = Math.max(tolerancesA.get(id) ?? 0, tolerancesB.get(id) ?? 0)
  const over = !missing && differsBy(medianA, medianB, DIFFERENCE_LIMIT, tolerance)
  if (missing || over) flagged++
  const diff = missing ? 'missing' : `${(relativeDifference(medianA, medianB) * 100).toFixed(1)}%`
  console.log(`${id.padEnd(width)}  ${num(medianA).padStart(10)}  ${num(medianB).padStart(10)}  ${diff.padStart(7)}${missing || over ? '  <-- flagged' : ''}`)
}
console.log(`${ids.length} rows, ${flagged} flagged (limit ${DIFFERENCE_LIMIT * 100}%)`)
if (ids.length === 0) {
  console.log('ERROR: no rows to compare (neither file has a section of rows with an id and a median)')
  failed = true
}
process.exit(flagged > 0 || failed ? 1 : 0)
