/**
 * Compares two harness JSON files (the output of `npm run measure`), row by row.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-runs.ts a.json b.json
 *
 * Rows are matched by id across every section of the files (any top-level array of { id, median }). Prints id, median A,
 * median B and the difference; flags a row whose medians differ by more than 10% (see tests/harness/timing.ts) or that
 * only one file has. Exit code 1 when any row is flagged, when the two files were taken by different runners, when an id
 * appears twice in a file, or when there are no rows to compare.
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { readFileSync } from 'node:fs'
import { DIFFERENCE_LIMIT, differsBy, relativeDifference } from '../../tests/harness/timing.ts'

interface Report {
  environment?: { commit?: string; cores?: number; runner?: string }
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
const rowsOf = (report: Report): { rows: Map<string, number>; duplicates: string[] } => {
  const rows = new Map<string, number>()
  const duplicates: string[] = []
  for (const value of Object.values(report)) {
    if (!Array.isArray(value)) continue
    for (const row of value) {
      if (!row || typeof row !== 'object' || typeof row.id !== 'string' || typeof row.median !== 'number') continue
      if (rows.has(row.id)) duplicates.push(row.id)
      rows.set(row.id, row.median)
    }
  }
  return { rows, duplicates }
}

const a = read(fileA)
const b = read(fileB)
const { rows: rowsA, duplicates: duplicatesA } = rowsOf(a)
const { rows: rowsB, duplicates: duplicatesB } = rowsOf(b)
const ids = [...new Set([...rowsA.keys(), ...rowsB.keys()])]
const width = Math.max(2, ...ids.map((id) => id.length))
const num = (value: number | undefined): string => (value === undefined ? '-' : value.toPrecision(4))

const describeRun = (name: string, report: Report): string =>
  `${name}: commit ${report.environment?.commit?.slice(0, 7) ?? '?'}, load ${report.loadBefore?.[0]?.toFixed(2) ?? '?'} -> ${report.loadAfter?.[0]?.toFixed(2) ?? '?'} (${report.environment?.cores ?? '?'} cores), runner ${report.environment?.runner ?? '?'}, baseline ${report.baseline ?? '?'}`
console.log(describeRun('A', a))
console.log(describeRun('B', b))
let failed = false
if (a.environment?.runner !== b.environment?.runner) {
  console.log(`WARNING: the runs were taken by different runners (${a.environment?.runner ?? '?'} and ${b.environment?.runner ?? '?'}); their numbers are not comparable`)
  failed = true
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
  const over = !missing && differsBy(medianA, medianB)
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
