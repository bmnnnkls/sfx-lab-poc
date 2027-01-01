import { cpus } from 'node:os'
import { BLOCK_FRAMES, type Fingerprint, type GoldenCheck } from './golden'
import type { ManifestEntry } from './references'

/*
 * What `tests/golden/content.golden.test.ts` prints: in every run a summary (`reportSummary`), and in the report mode
 * (`GOLDEN_REPORT=1`, `npm run golden:report`, which fails on no distance) the table before it (`reportTable`). The comparison
 * itself is the test's (`checkSettled`, `checkStochastic`, the stochastic length rule and, with the WAVs, `checkExact`); this file
 * only lays out what they found, one line per render and a summary, for a person and a script alike.
 *
 * A line is `golden-report` and the columns of the header line, split by whitespace (`-` where a measure does not apply): the
 * render, its class, the band distance in dB against its tolerance and the ratio, the length in frames against the manifest (held
 * to a block for a stochastic render only), the fingerprint's own cells that moved (tenths of a dB, before any averaging or
 * flooring: the finest sign that two machines differ), the sha256 of the fresh WAV bytes beside the manifest's (`same` is a render
 * bit for bit as at the manifest's commit), and PASS or OVER, with the check's message after a `#` when over.
 */

/** One render's line of the report. */
export interface ReportRow {
  readonly id: string
  readonly mode: 'settled' | 'stochastic'
  readonly band: GoldenCheck
  /** Frames now less frames in the manifest; held to a block for a stochastic render only. */
  readonly lengthFrames: number
  readonly lengthLimit: number | null
  /** The fingerprint's own cells (tenths of a dB, both channels, the columns both have) that differ from the committed ones, and by how much at most. */
  readonly cellsMoved: number
  readonly cellsTotal: number
  readonly cellsMaxDb: number
  readonly shaNow: string
  readonly shaManifest: string
  /** The comparison's failures: a tolerance, the stochastic length, exact mode. The byte gate's is not among them. */
  readonly failures: readonly string[]
  /** The byte gate failed the render (`npm test`, `npm run golden`): its bytes differ from the manifest's sha256. */
  readonly bytesFailed: boolean
}

/** The cells of two fingerprints that are not equal, over the columns both have: what moved before any averaging or flooring. */
const movedCells = (a: Fingerprint, b: Fingerprint): { moved: number; total: number; maxDb: number } => {
  let moved = 0
  let total = 0
  let max = 0
  a.channels.forEach((channel, index) => {
    const other = b.channels[index]
    if (!other) return
    const length = Math.min(channel.length, other.length)
    total += length
    for (let i = 0; i < length; i++) {
      const difference = Math.abs((channel[i] as number) - (other[i] as number))
      if (difference > 0) moved++
      if (difference > max) max = difference
    }
  })
  return { moved, total, maxDb: max / 10 }
}

const ratio = (value: number, limit: number | null): number | null => (limit === null ? null : value / limit)
const shown = (value: number | null, digits: number): string => (value === null ? '-' : Number.isFinite(value) ? value.toFixed(digits) : String(value))
const signed = (value: number): string => `${value > 0 ? '+' : ''}${value}`
const PREFIX = 'golden-report'
const COLUMNS: readonly (readonly [string, number])[] = [
  ['render', 40],
  ['class', 10],
  ['band_db', 8],
  ['band_limit_db', 13],
  ['band_ratio', 10],
  ['length_frames', 13],
  ['length_limit', 12],
  ['length_ratio', 12],
  ['cells_moved', 11],
  ['cells_total', 11],
  ['cells_max_db', 12],
  ['sha256_now', 12],
  ['sha256_manifest', 15],
  ['bits', 7],
  ['verdict', 7],
]
/** A line of the table: the columns padded, split by whitespace, the render first (ids hold no space). */
const line = (cells: readonly string[]): string => `${PREFIX} ${cells.map((cell, index) => (index < 2 ? cell.padEnd(COLUMNS[index]?.[1] ?? 0) : cell.padStart(COLUMNS[index]?.[1] ?? 0))).join(' ')}`

const rowLine = (row: ReportRow): string => {
  const cells = [
    row.id,
    row.mode,
    shown(row.band.value, 3),
    String(row.band.limit),
    shown(ratio(row.band.value, row.band.limit), 3),
    signed(row.lengthFrames),
    row.lengthLimit === null ? '-' : String(row.lengthLimit),
    shown(row.lengthLimit === null ? null : ratio(Math.abs(row.lengthFrames), row.lengthLimit), 3),
    String(row.cellsMoved),
    String(row.cellsTotal),
    row.cellsMaxDb.toFixed(1),
    row.shaNow.slice(0, 12),
    row.shaManifest.slice(0, 12),
    row.shaNow === row.shaManifest ? 'same' : 'differs',
    row.failures.length > 0 ? 'OVER' : row.bytesFailed ? 'BYTES' : 'PASS',
  ]
  return `${line(cells)}${row.failures.length === 0 ? '' : `  # ${row.failures.join('; ')}`}`
}

/**
 * The byte gate's failure (`npm test`, ADR-0012 rule 6): the render, that its bytes are not the manifest's, its fingerprint
 * distance and cells moved (0 cells is last-bit noise; many is a change of sound), and the two ways out.
 */
export const bytesMessage = (row: ReportRow): string =>
  [
    `${row.id}: its WAV bytes differ from the manifest's (sha256 ${row.shaNow.slice(0, 12)} now, ${row.shaManifest.slice(0, 12)} in the manifest).`,
    `Fingerprint: ${row.mode} distance ${shown(row.band.value, 3)} dB of ${row.band.limit} dB, ${row.cellsMoved} of ${row.cellsTotal} cells moved (the largest by ${row.cellsMaxDb.toFixed(1)} dB), frames ${signed(row.lengthFrames)}.`,
    'A change of sound you meant: retake the references at its commit with scripts/engine-harness/render-references.ts and commit them with it.',
    'If every render fails so with 0 cells moved, a Node update has likely moved the last bits: GOLDEN_BYTES=0 leaves the fingerprints gating until the set is retaken.',
    'See docs/dev/verification.md, "Golden renders".',
  ].join(' ')

/** The worst of the rows by a measure's ratio, or null when no row has one. */
const worstBy = (rows: readonly ReportRow[], measure: (row: ReportRow) => number | null): { id: string; ratio: number } | null => {
  let worst: { id: string; ratio: number } | null = null
  for (const row of rows) {
    const value = measure(row)
    if (value !== null && (worst === null || value > worst.ratio)) worst = { id: row.id, ratio: value }
  }
  return worst
}

/** The table: the header and a line per row, in the order given (`npm run golden:report`). */
export const reportTable = (rows: readonly ReportRow[]): string[] => [line(COLUMNS.map(([name]) => name)), ...rows.map(rowLine)]

/**
 * The summary every golden run prints (`npm test`, `npm run golden`, the report): how many over, how many failed on their bytes
 * alone (named; said only when there are any), the worst ratio per measure, the
 * worst five, the fingerprint cells and the bytes that moved, the platform and the time. `how` says what was compared.
 */
export const reportSummary = (rows: readonly ReportRow[], commit: string, seconds: number, how: string): string[] => {
  const over = rows.filter((row) => row.failures.length > 0)
  // Failed by the byte gate with every comparison passed: the bytes moved, within every tolerance.
  const bytesAlone = rows.filter((row) => row.bytesFailed && row.failures.length === 0)
  const settled = rows.filter((row) => row.mode === 'settled')
  const stochastic = rows.filter((row) => row.mode === 'stochastic')
  const bandRatio = (row: ReportRow): number | null => ratio(row.band.value, row.band.limit)
  const lengthRatio = (row: ReportRow): number | null => ratio(Math.abs(row.lengthFrames), row.lengthLimit)
  const worst = (label: string, found: { id: string; ratio: number } | null): string => `${label} ${found ? `${shown(found.ratio, 3)} (${found.id})` : '-'}`
  const measures: { label: string; id: string; ratio: number }[] = []
  for (const row of rows) {
    measures.push({ label: `band ${row.mode}`, id: row.id, ratio: bandRatio(row) as number })
    const length = lengthRatio(row)
    if (length !== null) measures.push({ label: 'length stochastic', id: row.id, ratio: length })
  }
  const five = measures.sort((a, b) => b.ratio - a.ratio).slice(0, 5)
  const same = rows.filter((row) => row.shaNow === row.shaManifest).length
  const moved = rows.reduce((sum, row) => sum + row.cellsMoved, 0)
  const cells = rows.reduce((sum, row) => sum + row.cellsTotal, 0)
  const largest = rows.reduce((max, row) => Math.max(max, row.cellsMaxDb), 0)
  return [
    `${PREFIX} summary: ${rows.length} renders (${settled.length} settled, ${stochastic.length} stochastic) ${how}; ${over.length} over a tolerance${over.length > 0 ? `: ${over.map((row) => row.id).join(', ')}` : ''}${bytesAlone.length > 0 ? `; ${bytesAlone.length} failed on ${bytesAlone.length === 1 ? 'its' : 'their'} bytes alone: ${bytesAlone.map((row) => row.id).join(', ')}` : ''}.`,
    `${PREFIX} worst ratio: ${worst('band settled', worstBy(settled, bandRatio))}; ${worst('band stochastic', worstBy(stochastic, bandRatio))}; ${worst('length stochastic', worstBy(stochastic, lengthRatio))}.`,
    `${PREFIX} worst five: ${five.map((entry) => `${entry.id} ${entry.label} ${shown(entry.ratio, 3)}`).join('; ')}.`,
    `${PREFIX} fingerprint cells: ${moved} of ${cells} differ from the committed fingerprints; the largest by ${largest.toFixed(1)} dB.`,
    `${PREFIX} bits: ${same} of ${rows.length} renders give the WAV bytes the manifest records (sha256), ${rows.length - same} differ.`,
    `${PREFIX} platform: ${process.platform} ${process.arch}, Node ${process.version}, V8 ${process.versions.v8}, ${cpus()[0]?.model ?? 'unknown CPU'}; manifest of ${commit.slice(0, 12)}; ${seconds.toFixed(1)} s for the renders.`,
  ]
}

/** A render's row: the fingerprint check the test made (`band`), its frame count now, the committed and the fresh fingerprint, the fresh WAV bytes' sha256, the comparison's failures (none: PASS) and whether the byte gate failed it. */
export const reportRow = (entry: ManifestEntry, band: GoldenCheck, frames: number, reading: Fingerprint, print: Fingerprint, shaNow: string, failures: readonly string[], bytesFailed = false): ReportRow => {
  const cells = movedCells(reading, print)
  return {
    id: entry.id,
    mode: entry.stochastic ? 'stochastic' : 'settled',
    band,
    lengthFrames: frames - entry.frames,
    lengthLimit: entry.stochastic ? BLOCK_FRAMES : null,
    cellsMoved: cells.moved,
    cellsTotal: cells.total,
    cellsMaxDb: cells.maxDb,
    shaNow,
    shaManifest: entry.sha256,
    failures,
    bytesFailed,
  }
}
