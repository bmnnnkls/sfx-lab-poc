import { Worker } from 'node:worker_threads'
import { ACTIVE_PARAM, defaultNodeSetup, nodeDefinitions, requireNodeDefinition, warmNodeCreates } from '../../src/core/dsp'
import { BUILD_UNITS_PER_BLOCK, type EngineCommand } from '../../src/core/engine'
import { KeptSets } from '../../src/core/engine/kept-sets'
import { FxGraph, type GraphBuild, type GraphPlan, Instrument, type InstrumentPlan, createNonFiniteCount, fxGraphBuild, instrumentBuild } from '../../src/core/instrument'
import type { InstrumentVoices } from '../../src/core/instrument/instrument-build'
import { compileInstrumentPlan } from '../../src/core/instrument/plan'
import { BufferPool } from '../../src/core/instrument/pool'
import { setupUnits } from '../../src/core/instrument/stage-build'
import { SampleBank } from '../../src/core/sample'
import { diffProject } from '../../src/core/sync'
import { Engine, type Patch, createEmptyProject } from '../../src/core'
import { patchOf } from '../../src/core/examples/builder'
import { type BuildShape, shapeSettings } from './cpu-build'
import { BLOCK_SIZE, SAMPLE_RATE, sceneProjects } from './cpu'
import { flagshipPatch, voice80Patch } from './patches'
import { type MeasuredRow, measuredRow, median } from './timing'

/*
 * What a build in slices costs (I4a step 2, decision 3): the work of placing each node type, in units of a light node's place, and
 * what a build does within the worklet's budget (`BUILD_UNITS_PER_BLOCK`).
 *
 * - `build/slice/real@<budget>`: every instrument and insert graph plan of the example projects, the demo and the Starters, as their
 *   `track/add` commands carry them, each built once in slices, every slice timed, after every node type's `create` was run once
 *   (`warmNodeCreates`), as `prepareEngine` runs them before the worklet's first block. Its `p99Uncollected` (below) is the figure
 *   to hold against the calibration (a p99 of 0.3 ms on the flagship; the shipped content reads about 0.6 ms, accepted for now, BACKLOG X31), with the p99 of all slices and the slices a collection fell in (`collected`) reported beside it.
 *   `warmMs` is that warming's time, there the first run of every `create`. `build/slice/real-cold@<budget>` is the same without the
 *   warming: a type's first instance is placed by code V8 has not compiled yet. Each row runs in a thread of its own (a V8 isolate,
 *   `measureRealSlicesApart`), so neither warms the other, after a new session's preparation: the empty project's graphs built at
 *   once and a second rendered, as `prepareEngine` does. The thread observes its heap's collections: `collected` is the slices one
 *   fell in, `p99Uncollected` and `maxUncollected` the others' (over 153 slices the p99 is the second-longest), and `collections`
 *   each collection's kind, length and the slice it fell in (-1 for none). Each plan is built whole: up to its install, the instrument
 *   made, and its voices after it.
 * - `build/slice/<patch>/<count>x<lanes>@<budget>`: the flagship voice, 40 oscillators summed (a patch whose install and automation
 *   grow with its nodes), and the 80-node voice (`voice80Patch`, I4a step 4) at a shape in slices of `budget` units, every slice of
 *   `SLICE_BUILDS` builds, with each build's slices, its units, the p90, p99 and longest slice, the largest single step (units), the
 *   install's ms (the graph made from the build: its voice pool over the voices built, the lanes settled) and the build's start (its
 *   parts and its pool, made where the command is applied, outside the budget). Since I4a's step 4 a build is installed once its first
 *   voice is built and its other voices are built after, into the instrument: a build's slices are both, `installSlices` the first's,
 *   and `unitBlocks` the blocks its units give at the budget (its steps packed in order; the install ends its block), which `slices`
 *   equals. `unitMicros` is a full slice's time over its units.
 * - `build/replay/<patch>/<count>x<lanes>`: ms to play a set of every parameter of the plan once onto a new instrument, as an install
 *   plays the sets kept during its build (`KeptSets`), with the sets' count and µs a set.
 * - `build/node/<type>`: µs per `create` of the type at its defaults (`NodeSetup` as the plan makes one, one channel), the median of
 *   `CREATE_TRIALS` trials of `CREATES` creates each (kept alive, so the trial pays for their memory as a build does). `units` is that
 *   time plus the executor's own work per node over the time of one unit, rounded (from a noisy µs reading: a type near a half unit
 *   reads one way or the other from run to run); `declared` is what the definition says (`NodeDefinition.buildUnits`, 1 by default).
 * - `build/pool/flagship/<count>x<lanes>`: ms to allocate the pool's one `ArrayBuffer` at the shape, its bytes, and the ms to write
 *   every float of it once (what the first renders pay, page by page, for memory the system hands over untouched).
 */

/** Trials of `create` per node type, and creates per trial. */
export const CREATE_TRIALS = 9
export const CREATES = 40
/** Builds whose slices a slice row gathers. */
export const SLICE_BUILDS = 9
/** The budgets the flagship's slice rows run: the worklet's, and half and twice it for scale. */
export const SLICE_BUDGETS: readonly number[] = [BUILD_UNITS_PER_BLOCK / 2, BUILD_UNITS_PER_BLOCK, BUILD_UNITS_PER_BLOCK * 2]
/** The shape a slice row builds: the cap's 32 voices at 4 lanes. */
export const SLICE_SHAPE: BuildShape = { count: 32, lanes: 4 }
/** The shapes the pool rows allocate: the cap's two. */
export const POOL_SHAPES: readonly BuildShape[] = [{ count: 32, lanes: 4 }, { count: 16, lanes: 8 }]
/** Oscillators in the patch whose install grows with its nodes. */
export const OSCILLATORS = 40

export interface NodeBuildRow extends MeasuredRow {
  readonly type: string
  /** The measured work of one instance, in units, at least 1. */
  readonly units: number
  /** What the definition declares at the same setup (`buildUnits`, 1 by default). */
  readonly declared: number
}

export interface SliceRow extends MeasuredRow {
  readonly budget: number
  /** Units of one build (every node's, every voice's assembly and join, the automation, the mix, the install's). */
  readonly units: number
  /** Slices per build: the blocks the build takes, the voices after its install included. */
  readonly slices: number
  /** The slices up to and with the install: the blocks before the instrument is installed (I4a decision 11). */
  readonly installSlices: number
  /** The blocks the build's units give at the budget (`unitBlocks`): `slices` is this. */
  readonly unitBlocks: number
  readonly p90: number
  readonly p99: number
  readonly max: number
  /** The largest single step of the build, in units: at most the budget but for a single heavy `create`. */
  readonly largestStep: number
  /** A full slice's time over its units, µs. */
  readonly unitMicros: number
  /** The install's ms, median over the builds. */
  readonly installMs: number
  /** The build's start (its parts and its pool), ms, median over the builds. */
  readonly startMs: number
}

export interface RealSliceRow extends MeasuredRow {
  readonly budget: number
  /** Every node type's `create` was run once before the builds (`warmNodeCreates`). */
  readonly warm: boolean
  /** That warming's ms, 0 without it. */
  readonly warmMs: number
  /** Plans built. */
  readonly plans: number
  readonly p90: number
  readonly p99: number
  readonly max: number
  /**
   * The units of the largest slice over the budget, 0 when none is: a slice over it is one step, which `advance` takes alone (a heavy
   * `create`, or an install that plays many kept sets). Not `SliceRow.largestStep`, which is the largest step whatever its size.
   */
  readonly largestStep: number
  /** The longest install, ms. */
  readonly installMaxMs: number
  /**
   * In a thread of its own (`measureRealSlicesApart`): the slices a collection fell in (a `gc` entry overlapping the slice), and
   * the p99 and longest of the others, the slices' own work. Both are NaN (null in the JSON) when a collection fell in every slice.
   */
  readonly collected?: number
  readonly p99Uncollected?: number
  readonly maxUncollected?: number
  /** Each collection the thread observed: its kind (`gcKind`), its length in ms, and the slice it fell in (its index), or -1. */
  readonly collections?: ReadonlyArray<{ readonly kind: string; readonly ms: number; readonly slice: number }>
}

export interface ReplayRow extends MeasuredRow {
  readonly sets: number
  readonly microsPerSet: number
}

export interface PoolRow extends MeasuredRow {
  readonly bytes: number
  /** ms to write every float of the pool once, median. */
  readonly touchMs: number
}

const quantile = (values: readonly number[], at: number): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * at))] as number
}

/** `count` saws on the Note's pitch, each through its own gain, summed into the output. */
export const oscillatorsPatch = (count = OSCILLATORS): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      ...Array.from({ length: count }, (_, i) => ({ id: `osc${i}`, type: 'oscillator', params: { waveform: 1, detune: i - count / 2 } })),
      ...Array.from({ length: count }, (_, i) => ({ id: `amp${i}`, type: 'gain', params: { gain: 0.02 } })),
      { id: 'out', type: 'output' },
    ],
    [
      ...Array.from({ length: count }, (_, i) => `note.pitch>osc${i}.param:pitch`),
      ...Array.from({ length: count }, (_, i) => `osc${i}.out>amp${i}.in`),
      ...Array.from({ length: count }, (_, i) => `amp${i}.out>out.in`),
    ],
    { prefix: 'o_' },
  )

const PATCHES: Readonly<Record<string, () => Patch>> = { flagship: flagshipPatch, oscillators: () => oscillatorsPatch(), voice80: voice80Patch }

/** The shape of the 80-node voice's rows: 32 voices, one lane (I4a's exit criterion). */
export const VOICE80_SHAPE: BuildShape = { count: 32, lanes: 1 }

const planOf = (patch: Patch, shape: BuildShape): InstrumentPlan => compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE, ...(shape.lanes > 1 ? { voiceWidth: 2 } : {}) })

/** The largest single step of a build, up to its install and after it: its steps taken one a call. */
const largestStep = (build: GraphBuild): number => {
  let largest = 0
  while (!build.finished) largest = Math.max(largest, build.advance(1, true))
  return largest
}

/**
 * The blocks a build's units give at `budget`: its steps, taken one a call, packed in order, a block up to the budget (a step bigger
 * than it alone), the install ending its block as `GraphBuild.advance` stops there. Takes the build's steps.
 */
export const unitBlocks = (build: GraphBuild, budget: number): number => {
  let blocks = 0
  let filled = 0
  let open = false
  while (!build.finished) {
    const before = build.ready
    const units = build.advance(1, true)
    if (!open || filled + units > budget) {
      blocks++
      filled = units
      open = true
    } else filled += units
    // The step that made it ready was the install's: the next step starts a block.
    if (!before && build.ready) open = false
  }
  return blocks
}

/** One slice row: `SLICE_BUILDS` builds of `patch` at `shape` in slices of `budget` units, each slice timed. */
export const measureSlices = (budget: number, shape: BuildShape = SLICE_SHAPE, builds = SLICE_BUILDS, patch = 'flagship'): SliceRow => {
  const plan = planOf((PATCHES[patch] as () => Patch)(), shape)
  const settings = shapeSettings(shape)
  const samples = new SampleBank()
  const slices: number[] = []
  const perUnit: number[] = []
  const installs: number[] = []
  const starts: number[] = []
  let units = 0
  let count = 0
  let installCount = 0
  // One untimed build first, so every timed one runs warm code.
  for (let b = -1; b < builds; b++) {
    let start = performance.now()
    const build = instrumentBuild(plan, SAMPLE_RATE, settings, samples)
    const started = performance.now() - start
    let n = 0
    const slice = (): void => {
      start = performance.now()
      const placed = build.advance(budget, true)
      const time = performance.now() - start
      n++
      if (b < 0) return
      slices.push(time)
      if (placed === budget) perUnit.push((time * 1000) / placed)
    }
    while (!build.ready) slice()
    const before = n
    start = performance.now()
    new Instrument(plan, SAMPLE_RATE, settings, samples, undefined, undefined, createNonFiniteCount(), undefined, build)
    const installed = performance.now() - start
    // The voices after the install, into the instrument.
    while (!build.finished) slice()
    if (b < 0) continue
    installs.push(installed)
    starts.push(started)
    units = build.total
    count = n
    installCount = before
  }
  const row = measuredRow(`build/slice/${patch}/${shape.count}x${shape.lanes}@${budget}`, 'ms/slice', slices, 1)
  return {
    ...row,
    budget,
    units,
    slices: count,
    installSlices: installCount,
    unitBlocks: unitBlocks(instrumentBuild(plan, SAMPLE_RATE, settings, samples), budget),
    p90: quantile(slices, 0.9),
    p99: quantile(slices, 0.99),
    max: quantile(slices, 1),
    largestStep: largestStep(instrumentBuild(plan, SAMPLE_RATE, settings, samples)),
    unitMicros: median(perUnit),
    installMs: median(installs),
    startMs: median(starts),
  }
}

/** The plans a project's structural commands carry: each instrument's (with its voices) and each insert graph's, the master's included. */
const projectPlans = (commands: readonly EngineCommand[]): Array<{ readonly instrument?: InstrumentPlan; readonly voices?: InstrumentVoices; readonly fx?: GraphPlan }> =>
  commands.flatMap((command) => {
    if (command.type === 'track/add') {
      const fx = command.fxPlan === undefined ? [] : [{ fx: command.fxPlan }]
      return command.kind === 'instrument' && command.plan !== undefined ? [{ instrument: command.plan, voices: command.voices }, ...fx] : fx
    }
    return command.type === 'master/setFx' && command.plan !== undefined ? [{ fx: command.plan }] : []
  })

/**
 * Every plan of the example projects, the demo and the Starters, built once each in slices of `budget` units, after a new session's
 * preparation as `prepareEngine` makes it: with `warm`, every node type's `create` run once (`warmNodeCreates`); then the empty
 * project's graphs built at once and a second rendered. Run it in a process or thread where no build ran (`measureRealSlicesApart`).
 * `spans` gets each slice's start and end (`performance.now()`), in order.
 */
export const measureRealSlices = (budget = BUILD_UNITS_PER_BLOCK, warm = true, spans?: number[]): RealSliceRow => {
  let warmMs = 0
  if (warm) {
    const start = performance.now()
    warmNodeCreates(SAMPLE_RATE)
    warmMs = performance.now() - start
  }
  const engine = new Engine(SAMPLE_RATE, { strict: true })
  for (const command of diffProject(null, createEmptyProject(), true, { sampleRate: SAMPLE_RATE })) engine.apply(command)
  const left = new Float32Array(BLOCK_SIZE)
  const right = new Float32Array(BLOCK_SIZE)
  for (let block = 0; block < SAMPLE_RATE / BLOCK_SIZE; block++) engine.render(left, right)
  const slices: number[] = []
  const installs: number[] = []
  let plans = 0
  let largest = 0
  for (const { create } of sceneProjects()) {
    const samples = new SampleBank()
    for (const { instrument, voices, fx } of projectPlans(diffProject(null, create(), true, { sampleRate: SAMPLE_RATE }))) {
      const build = instrument ? instrumentBuild(instrument, SAMPLE_RATE, voices as InstrumentVoices, samples) : fxGraphBuild(fx as GraphPlan, SAMPLE_RATE, samples)
      const slice = (): void => {
        const start = performance.now()
        const placed = build.advance(budget, true)
        const end = performance.now()
        slices.push(end - start)
        spans?.push(start, end)
        largest = Math.max(largest, placed > budget ? placed : 0)
      }
      while (!build.ready) slice()
      const start = performance.now()
      if (instrument) new Instrument(instrument, SAMPLE_RATE, voices as InstrumentVoices, samples, undefined, undefined, createNonFiniteCount(), undefined, build as ReturnType<typeof instrumentBuild>)
      else new FxGraph(fx as GraphPlan, SAMPLE_RATE, samples, 120, createNonFiniteCount(), build as ReturnType<typeof fxGraphBuild>)
      installs.push(performance.now() - start)
      // An instrument's voices after its install (I4a decision 11).
      while (!build.finished) slice()
      plans++
    }
  }
  return {
    ...measuredRow(`build/slice/${warm ? 'real' : 'real-cold'}@${budget}`, 'ms/slice', slices, 1),
    budget,
    warm,
    warmMs,
    plans,
    p90: quantile(slices, 0.9),
    p99: quantile(slices, 0.99),
    max: quantile(slices, 1),
    largestStep: largest,
    installMaxMs: quantile(installs, 1),
  }
}

/** A collection's kind, as Node's `gc` performance entries give it (`detail.kind`, the `NODE_PERFORMANCE_GC_*` constants). */
export const gcKind = (kind: number): string =>
  ({ 1: 'minor', 2: 'compaction', 4: 'major', 8: 'incremental', 16: 'weak callbacks' } as Record<number, string>)[kind] ?? `kind ${kind}`

/**
 * `row` with the slices that `collections` (each a start and an end) overlap told apart from the others (`spans`, as `measureRealSlices`
 * gives them), and each collection listed with its kind (`kinds`, one per collection, `gcKind`'s numbers), its length and the slice it
 * fell in.
 */
export const withCollections = (row: RealSliceRow, spans: readonly number[], collections: readonly number[], kinds: readonly number[] = []): RealSliceRow => {
  const others: number[] = []
  let collected = 0
  for (let s = 0; s < spans.length; s += 2) {
    const start = spans[s] as number
    const end = spans[s + 1] as number
    let hit = false
    for (let c = 0; c < collections.length && !hit; c += 2) hit = (collections[c] as number) < end && (collections[c + 1] as number) > start
    if (hit) collected++
    else others.push(end - start)
  }
  const listed = []
  for (let c = 0; c < collections.length; c += 2) {
    const from = collections[c] as number
    const to = collections[c + 1] as number
    let slice = -1
    for (let s = 0; s < spans.length && slice < 0; s += 2) if (from < (spans[s + 1] as number) && to > (spans[s] as number)) slice = s / 2
    listed.push({ kind: gcKind(kinds[c / 2] ?? 0), ms: to - from, slice })
  }
  // Every slice collected: no slice's own work to read, said as NaN rather than a quantile of nothing.
  if (others.length === 0) return { ...row, collected, p99Uncollected: Number.NaN, maxUncollected: Number.NaN, collections: listed }
  return { ...row, collected, p99Uncollected: quantile(others, 0.99), maxUncollected: quantile(others, 1), collections: listed }
}

/**
 * `measureRealSlices` in a thread of its own (`cpu-build-real.worker.ts`): a V8 isolate where no code has run yet, and a heap of its
 * own, whose collections the thread observes (`withCollections`).
 */
export const measureRealSlicesApart = (budget = BUILD_UNITS_PER_BLOCK, warm = true): Promise<RealSliceRow> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./cpu-build-real.worker.ts', import.meta.url), { workerData: { budget, warm } })
    worker.once('message', (row: RealSliceRow) => {
      resolve(row)
      void worker.terminate()
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`the real plans' thread exited with ${code}`))
    })
  })

/** One replay row: a set of every parameter of `patch`'s plan at `shape`, played onto a new instrument, `trials` times. */
export const measureReplay = (shape: BuildShape = SLICE_SHAPE, patch = 'flagship', trials = 9): ReplayRow => {
  const plan = planOf((PATCHES[patch] as () => Patch)(), shape)
  const settings = shapeSettings(shape)
  const samples = new SampleBank()
  const kept = new KeptSets()
  const value = new Float64Array(1)
  for (const node of [...plan.global.nodes, ...plan.shared.nodes, ...plan.voice.nodes]) {
    requireNodeDefinition(node.type).params.forEach((spec, index) => {
      // Not the `active` switch (ADR-0008 rule 1), so the replay sets what it set before.
      if (spec.structural === true || spec.id === ACTIVE_PARAM) return
      value[0] = node.values[index] as number
      kept.param(node.id, spec.id, value)
    })
  }
  const times: number[] = []
  for (let t = -1; t < trials; t++) {
    const instrument = new Instrument(plan, SAMPLE_RATE, settings, samples, undefined, undefined, createNonFiniteCount())
    const start = performance.now()
    kept.playOnto(instrument)
    if (t >= 0) times.push(performance.now() - start)
  }
  const row = measuredRow(`build/replay/${patch}/${shape.count}x${shape.lanes}`, 'ms/replay', times, 1)
  return { ...row, sets: kept.count, microsPerSet: (row.median * 1000) / kept.count }
}

/**
 * One row per registered node type: its `create`'s µs, and its units against `unitMicros` (a light node's place in a stage, from a
 * slice row), with `overheadMicros` the executor's own work per node on top of `create` (its views, tables and frames).
 */
export const measureNodeBuilds = (unitMicros: number, overheadMicros: number, trials = CREATE_TRIALS, creates = CREATES): NodeBuildRow[] =>
  nodeDefinitions.map((definition) => {
    const setup = defaultNodeSetup(definition, SAMPLE_RATE)
    const kept: unknown[] = Array.from({ length: creates }, () => null)
    for (let i = 0; i < creates; i++) kept[i] = definition.create(setup)
    const times: number[] = []
    for (let t = 0; t < trials; t++) {
      const start = performance.now()
      for (let i = 0; i < creates; i++) kept[i] = definition.create(setup)
      times.push((performance.now() - start) * 1000)
    }
    const row = measuredRow(`build/node/${definition.type}`, 'µs/create', times, creates)
    return { ...row, type: definition.type, units: Math.max(1, Math.round((row.median + overheadMicros) / unitMicros)), declared: setupUnits(definition, setup) }
  })

/** One pool row: the flagship's pool at `shape`, allocated `trials` times, and written once each. */
export const measurePool = (shape: BuildShape, trials = 9): PoolRow => {
  const plan = planOf(flagshipPatch(), shape)
  const build = instrumentBuild(plan, SAMPLE_RATE, shapeSettings(shape), new SampleBank())
  const { voices, lanes, laneSumFrames } = build.pool
  const times: number[] = []
  const touches: number[] = []
  let bytes = 0
  for (let t = 0; t < trials; t++) {
    let start = performance.now()
    const pool = new BufferPool(plan.graphFrames, plan.voiceFrames, voices, lanes, laneSumFrames)
    times.push(performance.now() - start)
    bytes = pool.memory.byteLength
    const floats = new Float32Array(pool.memory)
    start = performance.now()
    floats.fill(1e-9)
    touches.push(performance.now() - start)
  }
  return { ...measuredRow(`build/pool/flagship/${shape.count}x${shape.lanes}`, 'ms/alloc', times, 1), bytes, touchMs: median(touches) }
}

/**
 * Every row: the real plans, warmed as the worklet warms them and cold, each in a thread of its own, one after the other; then the
 * flagship's slices (the unit comes from the worklet's budget's row) and the 40 oscillators', the replays, the node types, the pools.
 */
export const measureBuildSlices = async (): Promise<Array<RealSliceRow | SliceRow | ReplayRow | NodeBuildRow | PoolRow>> => {
  const real = await measureRealSlicesApart(BUILD_UNITS_PER_BLOCK, true)
  const cold = await measureRealSlicesApart(BUILD_UNITS_PER_BLOCK, false)
  const slices = SLICE_BUDGETS.map((budget) => measureSlices(budget))
  const oscillators = measureSlices(BUILD_UNITS_PER_BLOCK, SLICE_SHAPE, SLICE_BUILDS, 'oscillators')
  const voice80 = measureSlices(BUILD_UNITS_PER_BLOCK, VOICE80_SHAPE, SLICE_BUILDS, 'voice80')
  const replays = [measureReplay(), measureReplay(SLICE_SHAPE, 'oscillators')]
  const own = slices.find((row) => row.budget === BUILD_UNITS_PER_BLOCK) as SliceRow
  // The flagship's node types' own creates, to take out of a unit's time what the executor adds per node.
  const flagshipTypes = new Set(flagshipPatch().nodes.map((node) => node.type))
  const creates = measureNodeBuilds(own.unitMicros, 0)
  const flagshipCreate = median(creates.filter((row) => flagshipTypes.has(row.type)).map((row) => row.median))
  const overhead = Math.max(0, own.unitMicros - flagshipCreate)
  const nodes = creates.map((row) => ({ ...row, units: Math.max(1, Math.round((row.median + overhead) / own.unitMicros)) }))
  return [real, cold, ...slices, oscillators, voice80, ...replays, ...nodes, ...POOL_SHAPES.map((shape) => measurePool(shape))]
}
