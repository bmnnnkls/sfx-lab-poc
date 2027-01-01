/**
 * Two folders of renders (`<folder>/<id>.wav`, as `render-set.ts` and `render-references.ts` write them) compared by the hearing
 * measures (`alike` and `sameVerdict`, `tests/harness/hearing.ts`), for a step that should not change what is heard: for each render
 * in both folders, whether the files are the same bytes, and for a moved one the verdict of every reading (same, open, different),
 * the before as reference, with each reading that is not `same` and its figures, and the sample peak and integrated loudness of
 * both. `compare-render-sets.ts` beside it gives the largest frame difference and the golden harness's check.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-hearing.ts <before folder> <after folder> [<out.json>] [<id prefix>...]
 *
 * Each folder is a path, or a name under `renders/`. An argument after the folders that ends in `.json` is the file to write; every
 * other one is an id prefix (`low-light/`, `factory/drums/kick`), and with any given only the renders that start with one are read.
 * The ids are the WAVs in the folders, so renders outside the reference set compare too; one in a single folder is listed as
 * missing. A render the reference set calls stochastic is marked: two renders of a random source may be judged different without
 * sounding so where the random numbers moved (a reseed), and are as comparable as any other where they did not. It renders nothing.
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { existsSync, readdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { type SameVerdict, alike, loudness, sameVerdict, samplePeakDb } from '../../tests/harness/hearing.ts'
import { decodeWavFloat, readWav, referenceRenders, rendersDir } from '../../tests/harness/references.ts'

const [beforeArg, afterArg, ...rest] = process.argv.slice(2)
if (!beforeArg || !afterArg) {
  console.error('Usage: compare-hearing.ts <before folder> <after folder> [<out.json>] [<id prefix>...]')
  process.exit(2)
}
const outFile = rest.find((arg) => arg.endsWith('.json'))
const prefixes = rest.filter((arg) => !arg.endsWith('.json'))
const folder = (arg: string): string => {
  const path = isAbsolute(arg) || existsSync(arg) ? arg : join(rendersDir(), arg)
  if (!existsSync(path)) {
    console.error(`${path} is not there`)
    process.exit(2)
  }
  return path
}
const before = folder(beforeArg)
const after = folder(afterArg)

const idsIn = (root: string): string[] =>
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.wav'))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/').replace(/\.wav$/, ''))
    .filter((id) => prefixes.length === 0 || prefixes.some((prefix) => id.startsWith(prefix)))
    .sort()

interface Levels {
  readonly peakDb: number
  /** Integrated loudness, LUFS; null where the whole file is under the gate. */
  readonly loudnessLufs: number | null
}
interface Row {
  readonly id: string
  readonly stochastic: boolean
  readonly identical: boolean
  /** `same`, `open` or `different`; `not comparable` where the files' rate or channel count differ. */
  readonly verdict: SameVerdict['verdict'] | 'not comparable'
  readonly readings?: SameVerdict['readings']
  readonly before?: Levels
  readonly after?: Levels
}

const beforeIds = idsIn(before)
const afterIds = idsIn(after)
const inAfter = new Set(afterIds)
const inBefore = new Set(beforeIds)
const shared = beforeIds.filter((id) => inAfter.has(id))
const missing = [...beforeIds.filter((id) => !inAfter.has(id)).map((id) => `${id} (after)`), ...afterIds.filter((id) => !inBefore.has(id)).map((id) => `${id} (before)`)]
if (shared.length === 0) {
  console.error(`No render in both folders${prefixes.length > 0 ? ` starts with ${prefixes.join(' or ')}` : ''}`)
  process.exit(2)
}
const stochastic = new Set(referenceRenders().filter((render) => render.stochastic).map((render) => render.id))

const levels = (wav: ReturnType<typeof decodeWavFloat>): Levels => {
  const { integrated } = loudness(wav.channels, wav.sampleRate)
  return { peakDb: samplePeakDb(wav.channels), loudnessLufs: Number.isFinite(integrated) ? integrated : null }
}
const pair = (a: number | null, b: number | null): string => (a === null || b === null ? `${a?.toFixed(2) ?? 'silent'} → ${b?.toFixed(2) ?? 'silent'}` : `${a.toFixed(2)} → ${b.toFixed(2)} (${b >= a ? '+' : ''}${(b - a).toFixed(2)})`)

const rows: Row[] = []
for (const id of shared) {
  const a = readWav(join(before, `${id}.wav`)) as Uint8Array
  const b = readWav(join(after, `${id}.wav`)) as Uint8Array
  const mark = stochastic.has(id) ? ' *' : ''
  if (Buffer.compare(a, b) === 0) {
    rows.push({ id, stochastic: stochastic.has(id), identical: true, verdict: 'same' })
    console.log(`identical  ${id}${mark}`)
    continue
  }
  const wa = decodeWavFloat(a)
  const wb = decodeWavFloat(b)
  const from = levels(wa)
  const to = levels(wb)
  const comparable = wa.sampleRate === wb.sampleRate && wa.channels.length === wb.channels.length
  const result = comparable ? sameVerdict(alike(wa.channels, wb.channels, wa.sampleRate)) : undefined
  const verdict = result?.verdict ?? 'not comparable'
  rows.push({ id, stochastic: stochastic.has(id), identical: false, verdict, ...(result ? { readings: result.readings } : {}), before: from, after: to })
  console.log(`${verdict.padEnd(10)} ${(id + mark).padEnd(44)} peak ${pair(from.peakDb, to.peakDb)} dBFS  loudness ${pair(from.loudnessLufs, to.loudnessLufs)} LUFS`)
  for (const reading of result?.readings ?? []) if (reading.verdict !== 'same') console.log(`             ${reading.verdict}: ${reading.reading}, ${reading.figures}`)
}
for (const id of missing) console.log(`missing    ${id}`)

const moved = rows.filter((row) => !row.identical)
const count = (verdict: Row['verdict']): number => moved.filter((row) => row.verdict === verdict).length
console.log('')
console.log(`${rows.length} renders in both: ${rows.length - moved.length} identical; ${moved.length} moved: ${count('same')} same, ${count('open')} open, ${count('different')} different${count('not comparable') > 0 ? `, ${count('not comparable')} not comparable` : ''}. ${missing.length} missing. * holds a random source.`)
if (outFile) writeFileSync(outFile, `${JSON.stringify({ before, after, prefixes, rows, missing }, null, 2)}\n`)
