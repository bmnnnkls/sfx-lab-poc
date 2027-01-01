/**
 * Two folders of reference renders (`<folder>/<id>.wav`, as `render-references.ts` and `count-steals.ts` write them) compared render
 * by render, for a listening check of a step that changes the sound on purpose: the largest frame difference and where the renders
 * first differ; the golden harness's own check between the two (settled mode, lined up within a block, or stochastic for a render
 * with seeded random sources), with the band and the time that moved most; and the level of each, RMS in dBFS over the whole render
 * and, for a render of the reference phrase (the Starters and the Factory), over each of its three parts (held, chord, pattern: two
 * bars each at 120 BPM) and their tail.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/compare-render-sets.ts <before folder> <after folder> [<out.json>]
 *
 * Each folder is a path, or a name under `renders/`. Prints a line per render and, given `<out.json>`, writes the rows. It renders
 * nothing; which renders are stochastic comes from the reference set's definitions at the code as it is. Imports only relative
 * paths: the loader does not resolve the @core aliases.
 */
import { existsSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { type Channels, alignBy, checkSettled, checkStochastic, findLag, fingerprint } from '../../tests/harness/golden.ts'
import { decodeWavFloat, readWav, referenceRenders, rendersDir } from '../../tests/harness/references.ts'

const [beforeArg, afterArg, outFile] = process.argv.slice(2)
if (!beforeArg || !afterArg) {
  console.error('Usage: compare-render-sets.ts <before folder> <after folder> [<out.json>]')
  process.exit(2)
}
const folder = (arg: string): string => (isAbsolute(arg) || existsSync(arg) ? arg : join(rendersDir(), arg))
const before = folder(beforeArg)
const after = folder(afterArg)

/** Two bars at 120 BPM, a part of the reference phrase (`tests/harness/phrase.ts`). */
const PART_SECONDS = 4

const db = (rms: number): number => (rms > 0 ? 20 * Math.log10(rms) : -Infinity)
/** RMS over every channel between two frames, in dBFS. */
const level = (audio: Channels, from: number, to: number): number => {
  let sum = 0
  let count = 0
  for (const channel of audio) {
    for (let i = from; i < Math.min(to, channel.length); i++) sum += (channel[i] as number) ** 2
    count += Math.max(0, Math.min(to, channel.length) - from)
  }
  return db(count > 0 ? Math.sqrt(sum / count) : 0)
}

interface Row {
  readonly id: string
  readonly stochastic: boolean
  readonly frames: [number, number]
  readonly identical: boolean
  readonly maxAbsDiff: number
  readonly firstDifference: number | null
  readonly check: string
  readonly checkPasses: boolean
  readonly levelDb: [number, number]
  readonly partsDb?: Record<string, [number, number]>
}

const rows: Row[] = []
for (const render of referenceRenders()) {
  const a = readWav(join(before, `${render.id}.wav`))
  const b = readWav(join(after, `${render.id}.wav`))
  if (!a || !b) {
    console.log(`MISSING ${render.id}: ${a ? '' : 'before '}${b ? '' : 'after'}`)
    continue
  }
  const wa = decodeWavFloat(a)
  const wb = decodeWavFloat(b)
  let largest = 0
  let first: number | null = null
  for (let c = 0; c < Math.max(wa.channels.length, wb.channels.length); c++) {
    const x = wa.channels[c] ?? new Float32Array(0)
    const y = wb.channels[c] ?? new Float32Array(0)
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = Math.abs((x[i] ?? 0) - (y[i] ?? 0))
      if (d > largest) largest = d
      if (d > 0 && (first === null || i < first)) first = i
    }
  }
  const lag = render.stochastic ? undefined : findLag(wa.channels, wb.channels)
  const compared = lag === undefined ? wb.channels : alignBy(wb.channels, lag)
  const printA = fingerprint(wa.channels, wa.sampleRate)
  const printB = fingerprint(compared, wb.sampleRate)
  const check = render.stochastic ? checkStochastic(render.id, printA, printB) : checkSettled(render.id, printA, printB, undefined, lag)
  const phrase = render.group === 'factory' || render.group === 'starters'
  const part = PART_SECONDS * wa.sampleRate
  const partsDb = phrase
    ? Object.fromEntries((['held', 'chord', 'pattern', 'tail'] as const).map((name, k): [string, [number, number]] => [name, [level(wa.channels, k * part, k === 3 ? Infinity : (k + 1) * part), level(wb.channels, k * part, k === 3 ? Infinity : (k + 1) * part)]]))
    : undefined
  const row: Row = {
    id: render.id,
    stochastic: render.stochastic,
    frames: [wa.channels[0]?.length ?? 0, wb.channels[0]?.length ?? 0],
    identical: largest === 0 && (wa.channels[0]?.length ?? 0) === (wb.channels[0]?.length ?? 0),
    maxAbsDiff: largest,
    firstDifference: first,
    check: check.message,
    checkPasses: check.pass,
    levelDb: [level(wa.channels, 0, Infinity), level(wb.channels, 0, Infinity)],
    ...(partsDb ? { partsDb } : {}),
  }
  rows.push(row)
  const fmt = (pair: [number, number]) => `${pair[0].toFixed(2)} → ${pair[1].toFixed(2)} (${(pair[1] - pair[0] >= 0 ? '+' : '') + (pair[1] - pair[0]).toFixed(2)})`
  const parts = partsDb ? `  parts ${Object.entries(partsDb).map(([name, pair]) => `${name} ${(pair[1] - pair[0] >= 0 ? '+' : '') + (pair[1] - pair[0]).toFixed(2)}`).join(', ')}` : ''
  console.log(`${row.identical ? 'same ' : check.pass ? 'moved' : 'MOVED'} ${render.id.padEnd(40)} max |diff| ${largest.toExponential(2)}${first === null ? '' : ` from frame ${first}`}  level ${fmt(row.levelDb)} dB${parts}`)
  if (!row.identical) console.log(`      ${check.message}`)
}
console.log('')
console.log(`${rows.length} renders: ${rows.filter((row) => row.identical).length} identical, ${rows.filter((row) => !row.identical && row.checkPasses).length} moved within the golden check, ${rows.filter((row) => !row.checkPasses).length} beyond it.`)
if (outFile) writeFileSync(outFile, `${JSON.stringify({ before, after, rows }, null, 2)}\n`)
