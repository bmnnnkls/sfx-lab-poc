import v8 from 'node:v8'
import vm from 'node:vm'
import { Instrument, SPARE_VOICES, createNonFiniteCount, instrumentBuild, instrumentFromPatch, voiceWidthOf } from '../../src/core/instrument'
import { compileInstrumentPlan } from '../../src/core/instrument/plan'
import { MAX_VOICE_COPIES, defaultVoiceSettings } from '../../src/core/project'
import type { VoiceSettings } from '../../src/core/project'
import { SampleBank } from '../../src/core/sample'
import { SAMPLE_RATE } from './cpu'
import { flagshipPatch } from './patches'
import { type MeasuredRow, measuredRow } from './timing'

/*
 * What building an instrument costs (I3b step 6, decision 6): the flagship voice's instrument (`patches.ts`) at a voice count and a
 * unison lane count, `(count + SPARE_VOICES) × lanes` copies of its voice stage (the spares' too, ADR-0007 rule 4). A row is the time of
 * `instrumentFromPatch(...)` in ms (the plan compiled, every copy instantiated, the pool's one `ArrayBuffer` made), its trials one build
 * each after `BUILD_WARM_UP` untimed, with the plan's compile alone beside it (`planMs`), and the memory one instrument holds once
 * built: the typed arrays' backing stores (`arrayBufferBytes`, the buffer pool and every node's tables) and the JavaScript heap
 * (`heapBytes`), each the growth over `HELD` instruments kept alive between two forced collections, divided by `HELD`. Beside them,
 * the bytes of the instrument's buffer pool read off the pool itself (`poolBytes`), the one memory figure the unit test asserts.
 *
 * The rows: today's default (8 voices, one lane), 32 voices, the cap's two shapes (32 voices at 4 lanes, 16 at 8: 128 copies plus
 * the spares'), and 32 at 8, the 256 copies the cap rules out, for scale. Building happens on the audio thread today (ADR-0010:
 * built in slices from I4), so a row against a block's 2.67 ms says what a rebuild of that instrument costs at once.
 */

/** Untimed builds before the trials. */
export const BUILD_WARM_UP = 3
/** Timed builds. */
export const BUILD_TRIALS = 7
/** Instruments kept alive for the memory reading. */
export const HELD = 4

export interface BuildShape {
  readonly count: number
  readonly lanes: number
}

export const BUILD_SHAPES: readonly BuildShape[] = [
  { count: 8, lanes: 1 },
  { count: 32, lanes: 1 },
  { count: 32, lanes: 4 },
  { count: 16, lanes: 8 },
  { count: 32, lanes: 8 },
]

export interface BuildRow extends MeasuredRow {
  readonly count: number
  readonly lanes: number
  /** Copies of the voice stage: `(count + SPARE_VOICES) × lanes`. */
  readonly copies: number
  /** `count × lanes` is within the cap (`MAX_VOICE_COPIES`). */
  readonly withinCap: boolean
  /** The median of the plan's compile alone, ms. */
  readonly planMs: number
  /**
   * Bytes of typed arrays' backing stores one instrument holds: the process-wide `process.memoryUsage().arrayBuffers` after the
   * held instruments less before them. It counts every node's tables as well as the pool, but it reads the whole process, so a
   * buffer anything else frees inside the window lowers it (to 0 or less, in a worker that runs other test files). It is steady
   * only when this file runs alone (`npm run measure`), and the unit test does not assert it.
   */
  readonly arrayBufferBytes: number
  /**
   * Bytes of the instrument's buffer pool, its one `ArrayBuffer` (ADR-0005): the graph region, then per voice (spares too) a voice
   * region per lane and, with more than one lane, its `lanes` region. Read off the pool of an instrument built for the shape, so it
   * is exact and the same on every run; it leaves out the nodes' own tables, which `arrayBufferBytes` counts.
   */
  readonly poolBytes: number
  /** Bytes of JavaScript heap one instrument holds. */
  readonly heapBytes: number
}

export const buildRowId = ({ count, lanes }: BuildShape): string => `build/flagship/${count}x${lanes}`

/** The settings of a shape: the default unison (spread 0.5, so a voice of more than one lane is stereo) at its lanes. */
export const shapeSettings = ({ count, lanes }: BuildShape): VoiceSettings => ({ ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings().unison, lanes } })

/** `gc()` without `--expose-gc`: the flag set at run time shows up in a fresh context (as `alloc.ts` does). */
let collect: (() => void) | undefined
const forceGc = (): void => {
  if (!collect) {
    v8.setFlagsFromString('--expose_gc')
    collect = vm.runInNewContext('gc') as () => void
  }
  collect()
  collect()
}

const build = (shape: BuildShape): Instrument =>
  instrumentFromPatch(flagshipPatch(), SAMPLE_RATE, shapeSettings(shape), new SampleBank(), undefined, undefined, createNonFiniteCount())

/**
 * The bytes of the buffer pool of an instrument built for `shape`. The instrument keeps no reference to its pool, only views into
 * it, so it is made here from a build held on this side (`instrumentBuild`, as `instrumentFromPatch` would make it), whose pool
 * is the one the instrument runs over.
 */
export const poolBytesOf = (shape: BuildShape): number => {
  const settings = shapeSettings(shape)
  const samples = new SampleBank()
  const plan = compileInstrumentPlan(flagshipPatch(), { sampleRate: SAMPLE_RATE, samples: samples.infos, voiceWidth: voiceWidthOf(settings) })
  const built = instrumentBuild(plan, SAMPLE_RATE, settings, samples).finish()
  // The instrument is made over the build so the figure is the pool of one that runs: its constructor throws on a build of another
  // plan or for other voices.
  new Instrument(plan, SAMPLE_RATE, settings, samples, undefined, undefined, createNonFiniteCount(), undefined, built)
  return built.pool.memory.byteLength
}

/** One shape's row: its build times, its plan's, and what one instrument holds. */
export const measureBuild = (shape: BuildShape, trials = BUILD_TRIALS, warmUp = BUILD_WARM_UP, held = HELD): BuildRow => {
  const patch = flagshipPatch()
  for (let i = 0; i < warmUp; i++) build(shape)
  const times: number[] = []
  const plans: number[] = []
  for (let i = 0; i < trials; i++) {
    let start = performance.now()
    compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE, ...(shape.lanes > 1 ? { voiceWidth: 2 } : {}) })
    plans.push(performance.now() - start)
    start = performance.now()
    build(shape)
    times.push(performance.now() - start)
  }
  forceGc()
  const heapBefore = process.memoryUsage().heapUsed
  const arraysBefore = process.memoryUsage().arrayBuffers
  const kept = Array.from({ length: held }, () => build(shape))
  forceGc()
  const heapAfter = process.memoryUsage().heapUsed
  const arraysAfter = process.memoryUsage().arrayBuffers
  // Read after the collection, so nothing but the instruments themselves was kept.
  if (kept.length !== held) throw new Error('the instruments were not kept')
  const row = measuredRow(buildRowId(shape), 'ms/build', times, 1)
  const sortedPlans = [...plans].sort((a, b) => a - b)
  return {
    ...row,
    count: shape.count,
    lanes: shape.lanes,
    copies: (shape.count + SPARE_VOICES) * shape.lanes,
    withinCap: shape.count * shape.lanes <= MAX_VOICE_COPIES,
    planMs: sortedPlans[sortedPlans.length >> 1] as number,
    arrayBufferBytes: Math.round((arraysAfter - arraysBefore) / held),
    heapBytes: Math.round((heapAfter - heapBefore) / held),
    // Built after the memory window, so it adds nothing to the two readings above.
    poolBytes: poolBytesOf(shape),
  }
}

/** Every shape's row, in `BUILD_SHAPES`' order. */
export const measureBuilds = (shapes: readonly BuildShape[] = BUILD_SHAPES): BuildRow[] => shapes.map((shape) => measureBuild(shape))
