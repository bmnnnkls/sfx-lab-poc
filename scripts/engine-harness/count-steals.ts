/**
 * Renders the reference set (`referenceRenders()` in tests/harness/references.ts) with the code as it is, counts per render the
 * voice steals and whether an LFO plays its random shape, and compares each render with its reference WAV. The plan step that made
 * the steal fade and moved the LFO's random shape onto `dsp/random.ts` (I3b step 2) changes exactly the renders that hold one of
 * those; this says which they are, and that every other render is the reference, bit for bit.
 *
 * Run: node --experimental-transform-types --disable-warning=ExperimentalWarning --import ./scripts/review-benchmark/loader.mjs scripts/engine-harness/count-steals.ts [<out folder>]
 *
 * The counting wraps `VoicePool`'s steal and the LFO definition's `create` from here, in this process only: the engine carries no
 * counter. A steal is a *fade* (the victim fades out while the note starts in a spare), a *cut* (both spares fading) or an
 * *unrendered* cut (a victim that had not rendered a frame of its note: a chord on too few voices). An LFO counts when it renders
 * a block on its random shape.
 *
 * It writes each render's WAV to `<out folder>/<id>.wav` (default `$SFX_RENDERS_DIR/<HEAD>-steals/`, or `renders/` in the
 * repository), never to the references' folder, and writes neither the manifest nor the fingerprints. It reads the reference
 * WAVs from `<renders folder>/<manifest commit>/`. It prints a line per render and writes the table to `<out folder>/steals.json`.
 *
 * Imports only relative paths: the loader does not resolve the @core aliases.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireNodeDefinition } from '../../src/core/dsp/registry.ts'
import type { DspNode, NodeIO, NodeSetup, ParamFrame, ProcessContext } from '../../src/core/dsp/types.ts'
import { Instrument } from '../../src/core/instrument/instrument.ts'
import { VoicePool } from '../../src/core/instrument/voice-pool.ts'
import { readEnvironment } from '../../tests/harness/environment.ts'
import { decodeWavFloat, readManifest, readWav, referenceRenders, renderReference, rendersDir, sha256, wavBytes, wavPath, writeWav } from '../../tests/harness/references.ts'

type Kind = 'fade' | 'cut' | 'unrendered'
const counts: Record<Kind, number> = { fade: 0, cut: 0, unrendered: 0 }
let lfoRandom = 0
/** The frame of the render's first steal: the frames its instrument had rendered when it stole (the engine splits a render at a note event). */
let firstSteal: number | null = null

// ---- The counters, from outside the engine

interface StealingPool {
  readonly voices: ReadonlyArray<{ readonly rendered: boolean }>
  steal(victim: number): number
  freeSpare(): number
}
/** Frames each instrument has rendered, by its pool. */
const rendered = new WeakMap<object, number>()
const instrument = Instrument.prototype as unknown as { pool: object; render(frames: number): unknown }
const render = instrument.render
instrument.render = function (this: { pool: object }, frames: number): unknown {
  rendered.set(this.pool, (rendered.get(this.pool) ?? 0) + frames)
  return render.call(this, frames)
}
const pool = VoicePool.prototype as unknown as StealingPool
const steal = pool.steal
pool.steal = function (this: StealingPool, victim: number): number {
  const kind: Kind = !this.voices[victim]!.rendered ? 'unrendered' : this.freeSpare() < 0 ? 'cut' : 'fade'
  counts[kind]++
  const at = rendered.get(this) ?? 0
  if (firstSteal === null || at < firstSteal) firstSteal = at
  return steal.call(this, victim)
}

/** The LFO's `shape` is its first parameter; 4 is *random*. The registry's definition (a documented copy of `lfoNode`) is the one the engine creates from. */
const SHAPE = 0
const RANDOM = 4
const lfo = requireNodeDefinition('lfo') as { create: (setup: NodeSetup) => DspNode }
const create = lfo.create
lfo.create = (setup: NodeSetup): DspNode => {
  const node = create(setup)
  const process = node.process.bind(node)
  node.process = (context: ProcessContext, io: NodeIO, params: ParamFrame): void => {
    if (Math.round(params.values[SHAPE] as number) === RANDOM) lfoRandom++
    process(context, io, params)
  }
  return node
}

// ---- The renders

const manifest = readManifest()
if (manifest === null) {
  console.error('No reference manifest: render the set first.')
  process.exit(2)
}
const environment = readEnvironment(48000, 128)
const out = process.argv[2] ?? join(rendersDir(), `${environment.commit}-steals`)
mkdirSync(out, { recursive: true })
const references = new Map(manifest.renders.map((entry) => [entry.id, entry]))

interface Row {
  readonly id: string
  readonly stochastic: boolean
  readonly steals: Record<Kind, number>
  readonly lfoRandom: boolean
  readonly identical: boolean
  readonly maxAbsDiff: number | null
  /** The first frame where it differs from the reference, and the frame of its first steal: a change starts at a steal, not before. */
  readonly firstDifference: number | null
  readonly firstSteal: number | null
  readonly frames: number
  readonly referenceFrames: number | null
  readonly after: string
  readonly before: string
}

/** The largest difference of two renders frame by frame (the shorter padded with zeros), and the first frame that differs (null for none). */
const difference = (a: readonly Float32Array[], b: readonly Float32Array[]): { largest: number; first: number | null } => {
  let largest = 0
  let first: number | null = null
  for (let c = 0; c < Math.max(a.length, b.length); c++) {
    const x = a[c] ?? new Float32Array(0)
    const y = b[c] ?? new Float32Array(0)
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const d = Math.abs((x[i] ?? 0) - (y[i] ?? 0))
      if (d > largest) largest = d
      if (d > 0 && (first === null || i < first)) first = i
    }
  }
  return { largest, first }
}

const rows: Row[] = []
for (const render of referenceRenders()) {
  counts.fade = 0
  counts.cut = 0
  counts.unrendered = 0
  lfoRandom = 0
  firstSteal = null
  const bytes = wavBytes(renderReference(render))
  const after = join(out, `${render.id}.wav`)
  writeWav(after, bytes)
  const reference = references.get(render.id)
  const before = wavPath(manifest.commit, render.id)
  const stored = readWav(before)
  const identical = reference !== undefined && sha256(bytes) === reference.sha256
  const diff = stored === null ? null : difference(decodeWavFloat(bytes).channels, decodeWavFloat(stored).channels)
  const maxAbsDiff = diff === null ? null : diff.largest
  const row: Row = {
    id: render.id,
    stochastic: render.stochastic,
    steals: { ...counts },
    lfoRandom: lfoRandom > 0,
    identical,
    maxAbsDiff,
    firstDifference: diff === null ? null : diff.first,
    firstSteal,
    frames: decodeWavFloat(bytes).channels[0]!.length,
    referenceFrames: reference?.frames ?? null,
    after,
    before,
  }
  rows.push(row)
  const total = counts.fade + counts.cut + counts.unrendered
  console.log(
    `${identical ? 'same   ' : 'CHANGED'} ${render.id.padEnd(40)} steals ${String(total).padStart(3)} (fade ${counts.fade}, cut ${counts.cut}, unrendered ${counts.unrendered})` +
      `${row.lfoRandom ? ', LFO random' : ''}  max |diff| ${maxAbsDiff === null ? 'no reference WAV' : maxAbsDiff.toExponential(3)}  frames ${row.frames}${row.referenceFrames !== row.frames ? ` (reference ${row.referenceFrames})` : ''}` +
      `${row.firstDifference === null ? '' : `  first difference at ${row.firstDifference}, first steal at ${row.firstSteal}`}`,
  )
}

writeFileSync(join(out, 'steals.json'), `${JSON.stringify({ commit: environment.commit, dirty: environment.dirtyFiles?.length !== 0, reference: manifest.commit, rows }, null, 2)}\n`)
const changed = rows.filter((row) => !row.identical)
// A change explained by a steal starts at the render's first steal or later (an LFO on random may move it from the first frame).
const unexplained = changed.filter((row) => !row.lfoRandom && (row.firstSteal === null || (row.firstDifference !== null && row.firstDifference < row.firstSteal)))
console.log('')
console.log(`${rows.length} renders; ${changed.length} changed, ${rows.length - changed.length} identical to the reference (sha256).`)
console.log(`Renders holding a steal: ${rows.filter((row) => row.steals.fade + row.steals.cut + row.steals.unrendered > 0).length}; an LFO on random: ${rows.filter((row) => row.lfoRandom).length}.`)
console.log(`Changed without a steal or an LFO on random, or before the first steal: ${unexplained.length}${unexplained.length > 0 ? `: ${unexplained.map((row) => row.id).join(', ')}` : ''}.`)
console.log(`After WAVs and steals.json in ${out}`)
process.exit(unexplained.length > 0 ? 1 : 0)
