import { Session } from 'node:inspector/promises'
import { PerformanceObserver } from 'node:perf_hooks'
import v8 from 'node:v8'
import vm from 'node:vm'
import { Instrument, compileInstrumentPlan, createNonFiniteCount, instrumentBuild } from '../../src/core/instrument'
import type { Patch } from '../../src/core/patch'
import { SampleBank } from '../../src/core/sample'
import { SAMPLE_RATE } from './cpu'
import { voice80Patch } from './patches'
import { type MeasuredRow, measuredRow } from './timing'

/*
 * What a structural edit costs the collector (I4a step 4's follow-up): the 80-node voice (`voice80Patch`) at 32 voices, edited by
 * identity over the instrument that runs (`instrumentBuild` over `Instrument.running()`, then `Instrument.adopt`, as the track installs
 * it). Two edits, each made back and forth: the count from 32 to 24 and back (every copy both layouts have kept), and one node of every
 * voice replaced by a new one of another id (a filter: its 34 copies made new, every other node kept). Each edit runs twice: with the
 * plans compiled once and handed over again and again (the build's own work), and `posted`, with a copy of the plan for every edit
 * (`structuredClone`, as the worklet gets one from each command's message, which the instrument keeps).
 *
 * Two measures, a row each:
 * * **live** (a generation): what an edit's build allocates that the new instrument still holds. In the worklet that lives until the
 *   next edit, so it dies old, in a major collection. The growth of the JavaScript heap (`heapBytes`) and of the typed arrays' backing
 *   stores (`bufferBytes`) over `GENERATIONS` edits whose instruments are all kept alive, between two forced collections, divided by
 *   `GENERATIONS`.
 * * **allocated** (all of an edit): every byte the edit allocates, the part that dies within the build too (a build in the worklet runs
 *   in slices over about 60 blocks, so that part dies young, in a scavenge). The growth of the heap and of the backing stores across
 *   one edit with no collection in it (a `gc` entry of a `PerformanceObserver` marks one; such an edit is made again), after a forced
 *   collection. A trial is the mean of two edits in a row, one each way.
 *
 * `editGarbageSites` ranks the bytes by the function that allocated them, from V8's sampling heap profiler: the live ones (the objects
 * still live when it stops) or all those allocated (the objects the collector freed meanwhile included). `editGarbageObjects` counts the
 * live objects, from two full heap snapshots.
 */

/** Edits whose instruments are kept alive for one reading of the live measure. */
export const GENERATIONS = 6
/** Edits made and dropped before a reading, so the code has run. */
export const GARBAGE_WARM_UP = 4
/** Readings a row takes, its trials. */
export const GARBAGE_TRIALS = 3
/** The sampling heap profiler's mean interval, bytes. */
export const SAMPLING_BYTES = 256

export type GarbageEdit = 'count' | 'node'
export type GarbageMeasure = 'live' | 'allocated'

export interface GarbageCase {
  readonly edit: GarbageEdit
  /** A copy of the plan for every edit, as the worklet gets it. */
  readonly posted: boolean
}

export const GARBAGE_CASES: readonly GarbageCase[] = [
  { edit: 'count', posted: false },
  { edit: 'node', posted: false },
  { edit: 'count', posted: true },
  { edit: 'node', posted: true },
]

export const garbageRowId = ({ edit, posted }: GarbageCase, measure: GarbageMeasure, voices = 32): string =>
  `garbage/voice80/${voices}x1/${edit === 'count' ? 'count-32-24' : 'one-node'}${posted ? '/posted' : ''}/${measure}`

export interface GarbageSite {
  /** The allocating function: its name, its file and the start of its code (a callback is a function of its own). */
  readonly site: string
  readonly bytes: number
}

export interface GarbageRow extends MeasuredRow, GarbageCase {
  readonly voices: number
  readonly measure: GarbageMeasure
  /** Bytes of JavaScript heap per edit, the median of the trials (`median` too). */
  readonly heapBytes: number
  /** Bytes of typed arrays' backing stores per edit, the median of the trials. */
  readonly bufferBytes: number
}

/** `gc()` without `--expose-gc`: the flag set at run time shows up in a fresh context (as `cpu-build.ts` does). */
let collect: (() => void) | undefined
const forceGc = (): void => {
  if (!collect) {
    v8.setFlagsFromString('--expose_gc')
    collect = vm.runInNewContext('gc') as () => void
  }
  collect()
  collect()
}

/** `patch` with node `from` named `to`, its wires following: the same node, made new by an install. */
const renamed = (patch: Patch, from: string, to: string): Patch => ({
  nodes: patch.nodes.map((node) => (node.id === from ? { ...node, id: to } : node)),
  connections: patch.connections.map((wire) => ({
    ...wire,
    from: wire.from.node === from ? { ...wire.from, node: to } : wire.from,
    to: wire.to.node === from ? { ...wire.to, node: to } : wire.to,
  })),
})

/** The running instrument and the edits, made back and forth by `next`. */
const editor = ({ edit, posted }: GarbageCase, voices: number): { readonly next: () => Instrument; current: Instrument } => {
  const samples = new SampleBank()
  const nonFinite = createNonFiniteCount()
  const base = voice80Patch()
  const filter = base.nodes.find((node) => node.id.endsWith('_filt0'))?.id
  if (filter === undefined) throw new Error('voice80Patch has no filt0')
  const plans = edit === 'node' ? [base, renamed(base, filter, `${filter}_b`)].map((patch) => compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE })) : [compileInstrumentPlan(base, { sampleRate: SAMPLE_RATE })]
  const counts = edit === 'count' ? [voices, Math.round((voices * 3) / 4)] : [voices]
  let turn = 0
  const first = new Instrument(plans[0]!, SAMPLE_RATE, counts[0]!, samples, 120, undefined, nonFinite)
  for (const pitch of [48, 52, 55, 59]) first.noteOn(pitch, 0.8)
  for (let block = 0; block < 4; block++) first.render(128)
  const state = {
    current: first,
    next: (): Instrument => {
      turn++
      const plan = posted ? structuredClone(plans[turn % plans.length]!) : plans[turn % plans.length]!
      const count = counts[turn % counts.length]!
      const running = state.current
      const build = instrumentBuild(plan, SAMPLE_RATE, count, samples, undefined, running.running()).finish()
      const instrument = new Instrument(plan, SAMPLE_RATE, count, samples, 120, undefined, nonFinite, undefined, build)
      instrument.adopt(running, build)
      for (let block = 0; block < 2; block++) instrument.render(128)
      state.current = instrument
      return instrument
    },
  }
  return state
}

interface Reading {
  readonly heap: number
  readonly buffers: number
}

/** One reading of the live measure: the heap and the buffers one edit leaves live, over `generations` edits kept alive. */
const readLive = (of: GarbageCase, voices: number, generations: number, warmUp: number): Reading => {
  const edits = editor(of, voices)
  for (let i = 0; i < warmUp; i++) edits.next()
  forceGc()
  const before = process.memoryUsage()
  const kept: Instrument[] = []
  for (let i = 0; i < generations; i++) kept.push(edits.next())
  forceGc()
  const after = process.memoryUsage()
  if (kept.length !== generations) throw new Error('the instruments were not kept')
  return { heap: (after.heapUsed - before.heapUsed) / generations, buffers: (after.arrayBuffers - before.arrayBuffers) / generations }
}

/** A turn of the event loop, so the collector's `gc` entries are delivered. */
const delivered = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 2))

/** `trials` readings of the allocated measure: each the mean of two edits in a row (one each way), each edit with no collection in it. */
const readAllocated = async (of: GarbageCase, voices: number, trials: number, warmUp: number): Promise<Reading[]> => {
  let collections = 0
  const observer = new PerformanceObserver((list) => {
    collections += list.getEntries().length
  })
  observer.observe({ entryTypes: ['gc'] })
  try {
    const edits = editor(of, voices)
    for (let i = 0; i < warmUp; i++) edits.next()
    /** One edit with no collection in it (made again, the next one, until one is). */
    const clean = async (): Promise<Reading> => {
      for (let attempt = 0; attempt < 20; attempt++) {
        forceGc()
        await delivered()
        const seen = collections
        const before = process.memoryUsage()
        edits.next()
        const after = process.memoryUsage()
        await delivered()
        if (collections === seen) return { heap: after.heapUsed - before.heapUsed, buffers: after.arrayBuffers - before.arrayBuffers }
        // Keep the turn: the next edit goes the same way as the one a collection fell in.
        edits.next()
      }
      throw new Error('every edit had a collection in it')
    }
    const readings: Reading[] = []
    for (let trial = 0; trial < trials; trial++) {
      const one = await clean()
      const other = await clean()
      readings.push({ heap: (one.heap + other.heap) / 2, buffers: (one.buffers + other.buffers) / 2 })
    }
    return readings
  } finally {
    observer.disconnect()
  }
}

const rowOf = (of: GarbageCase, measure: GarbageMeasure, voices: number, readings: readonly Reading[]): GarbageRow => {
  const row = measuredRow(garbageRowId(of, measure, voices), 'bytes/edit', readings.map(({ heap }) => heap), 1)
  const buffers = readings.map(({ buffers: bytes }) => bytes).sort((a, b) => a - b)
  return { ...row, ...of, voices, measure, heapBytes: Math.round(row.median), bufferBytes: Math.round(buffers[buffers.length >> 1] as number) }
}

/** An edit's two rows, live and allocated: the bytes per edit, the median of `trials` readings each. */
export const measureEditGarbage = async (of: GarbageCase, voices = 32, trials = GARBAGE_TRIALS, generations = GENERATIONS, warmUp = GARBAGE_WARM_UP): Promise<GarbageRow[]> => {
  const live = Array.from({ length: trials }, () => readLive(of, voices, generations, warmUp))
  const allocated = await readAllocated(of, voices, trials, warmUp)
  return [rowOf(of, 'live', voices, live), rowOf(of, 'allocated', voices, allocated)]
}

/** Every case's two rows. */
export const measureEditsGarbage = async (voices = 32): Promise<GarbageRow[]> => {
  const rows: GarbageRow[] = []
  for (const of of GARBAGE_CASES) rows.push(...(await measureEditGarbage(of, voices)))
  return rows
}

interface ProfileNode {
  readonly id: number
  readonly callFrame: { readonly functionName: string; readonly scriptId: string; readonly url: string; readonly lineNumber: number; readonly columnNumber: number }
  readonly selfSize: number
  readonly children: readonly ProfileNode[]
}

interface Profile {
  readonly head: ProfileNode
  readonly samples: ReadonlyArray<{ readonly size: number; readonly nodeId: number }>
}

/**
 * The sampling heap profile of `generations` edits, read while their instruments are still alive: the live objects only, or, with
 * `measure` 'allocated', those the collector freed meanwhile too; handed to `use` with a function naming a site from its script's source.
 */
const profileEdits = async <T>(
  of: GarbageCase,
  measure: GarbageMeasure,
  voices: number,
  generations: number,
  use: (profile: Profile, label: (frame: ProfileNode['callFrame']) => Promise<string>) => Promise<T>,
): Promise<T> => {
  const edits = editor(of, voices)
  for (let i = 0; i < GARBAGE_WARM_UP; i++) edits.next()
  forceGc()
  const session = new Session()
  session.connect()
  try {
    const all = measure === 'allocated'
    await session.post('Debugger.enable')
    await session.post('HeapProfiler.startSampling', { samplingInterval: SAMPLING_BYTES, includeObjectsCollectedByMajorGC: all, includeObjectsCollectedByMinorGC: all })
    const kept: Instrument[] = []
    for (let i = 0; i < generations; i++) kept.push(edits.next())
    forceGc()
    const { profile } = (await session.post('HeapProfiler.getSamplingProfile')) as unknown as { profile: Profile }
    await session.post('HeapProfiler.stopSampling')
    if (kept.length !== generations) throw new Error('the instruments were not kept')
    const sources = new Map<string, string[]>()
    return await use(profile, async (frame) => {
      let lines = sources.get(frame.scriptId)
      if (lines === undefined) {
        const { scriptSource } = (await session.post('Debugger.getScriptSource', { scriptId: frame.scriptId })) as unknown as { scriptSource: string }
        lines = scriptSource.split('\n')
        sources.set(frame.scriptId, lines)
      }
      const file = frame.url.split('/').slice(-1)[0] ?? ''
      const code = (lines[frame.lineNumber] ?? '').slice(frame.columnNumber, frame.columnNumber + 60).trim()
      return `${frame.functionName || '(anonymous)'} ${file}: ${code}`
    })
  } finally {
    session.disconnect()
  }
}

/**
 * The bytes of an edit by the function that allocated them, largest first (`top` of them), per edit: live (`measure` 'live') or all it
 * allocates ('allocated'). A built-in's allocation (`Array.map`'s array, a typed array's) is put on the function that called it.
 */
export const editGarbageSites = async (of: GarbageCase, measure: GarbageMeasure, voices = 32, generations = GENERATIONS, top = 30): Promise<GarbageSite[]> =>
  profileEdits(of, measure, voices, generations, async (profile, label) => {
    const bytes = new Map<string, number>()
    const walk = async (node: ProfileNode, caller: string): Promise<void> => {
      const frame = node.callFrame
      const own = frame.url === '' ? null : await label(frame)
      const site = own ?? `${caller} → ${frame.functionName || '(native)'}`
      if (node.selfSize > 0) bytes.set(site, (bytes.get(site) ?? 0) + node.selfSize)
      for (const child of node.children) await walk(child, own ?? caller)
    }
    await walk(profile.head, '(root)')
    return [...bytes.entries()]
      .map(([site, total]) => ({ site, bytes: Math.round(total / generations) }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, top)
  })

/** The objects of the heap, by the snapshot's node type (`object`, `array`, `closure`, `hidden`, …), from a full heap snapshot. */
const countObjects = async (): Promise<Map<string, number>> => {
  const chunks: string[] = []
  for await (const chunk of v8.getHeapSnapshot()) chunks.push(typeof chunk === 'string' ? chunk : (chunk as Buffer).toString('utf8'))
  const snapshot = JSON.parse(chunks.join('')) as { snapshot: { meta: { node_fields: string[]; node_types: [string[], ...unknown[]] } }; nodes: number[] }
  const fields = snapshot.snapshot.meta.node_fields.length
  const types = snapshot.snapshot.meta.node_types[0]
  const counts = new Map<string, number>()
  for (let at = 0; at < snapshot.nodes.length; at += fields) {
    const type = types[snapshot.nodes[at] as number] as string
    counts.set(type, (counts.get(type) ?? 0) + 1)
  }
  return counts
}

/**
 * The heap objects one edit leaves live, by the snapshot's node type and in all (`total`), over `generations` edits kept alive: two
 * full heap snapshots, before and after, each counted. (The objects an edit allocates are not counted: a snapshot collects first, and
 * the sampling profiler's samples do not give a count, its estimate off by four to eight times against allocations of a known count.)
 */
export const editGarbageObjects = async (of: GarbageCase, voices = 32, generations = GENERATIONS): Promise<Record<string, number>> => {
  const edits = editor(of, voices)
  for (let i = 0; i < GARBAGE_WARM_UP; i++) edits.next()
  forceGc()
  const before = await countObjects()
  const kept: Instrument[] = []
  for (let i = 0; i < generations; i++) kept.push(edits.next())
  forceGc()
  const after = await countObjects()
  if (kept.length !== generations) throw new Error('the instruments were not kept')
  const live: Record<string, number> = {}
  let total = 0
  for (const [type, count] of after) {
    const grown = Math.round((count - (before.get(type) ?? 0)) / generations)
    if (grown === 0) continue
    live[type] = grown
    total += grown
  }
  return { ...live, total }
}
