import inspector from 'node:inspector'
import { SourceMap } from 'node:module'
import { PerformanceObserver } from 'node:perf_hooks'
import v8 from 'node:v8'
import vm from 'node:vm'
import { type ArrangementClip, type AudioClip, type AudioTrack, type AutomationLane, type EngineCommand, type InstrumentTrack, type ModuleDefinition, type Patch, type PatchNode, type Project, type TimelineLanes, Engine, createClip, createDefaultFxGraph, createNote, defaultVoiceSettings, diffProject, exampleProjects, findNodeDefinition, ACTIVE_PARAM } from '../../src/core'
import { createStarters } from '../../src/core/examples/factory/starters'
import { patchOf } from '../../src/core/examples/builder'
import { instrumentTrack, returnOf } from '../../src/core/examples/tracks'
import { downmixMatrix, layoutOf, nodeDefinitions, requireNodeDefinition, warmNodeCreates } from '../../src/core/dsp'
import { createNonFiniteCount, fxGraphFromPatch, instrumentFromPatch } from '../../src/core/instrument'
import { instantiateStage, runStage, stageContext } from '../../src/core/instrument/executor'
import type { PlanNode, PlanStage, PlanSum } from '../../src/core/instrument/plan'
import { BufferPool, BufferTable, type PlanBuffer } from '../../src/core/instrument/pool'
import { SampleBank } from '../../src/core/sample'
import { DEFAULT_BEATS_PER_BAR } from '../../src/core/shared'
import { AudioBoard } from '../../src/core/engine/audio-board'
import { ChannelStrip, SendKnobs } from '../../src/core/engine/channel-strip'
import { BLOCK_SIZE, SAMPLE_RATE, sceneId } from './cpu'
import { kitCases } from './cpu-kit'
import { curvedCases } from './cpu-modulation'
import { type NodeCase, RING_BLOCKS, combCases, envelopeCases, filterCases, lfoCases, nodeCases, ringFor, waveformCases, wideCases, wiredCases } from './cpu-nodes'
import { LATENT_TYPE } from './latent-node'
import { flagshipPatch } from './patches'
import { type MeasuredRow, median, spread } from './timing'

/*
 * The allocation probe of ADR-0013 rule 4: a steady-state render that must allocate nothing. After a warm-up and a forced
 * collection it reads the new-space and large-object-space used sizes, renders, and reads them again, and counts the
 * collections that ran meanwhile. Clean means 0 bytes of growth and 0 collections. Today (before I1) almost nothing is
 * clean, so the figure that matters is the bytes per block, node by node and for the engine as a whole: I1's worklist.
 * With `ALLOC_SITES=1` the same runs are sampled once more by V8's heap profiler, to name the functions that allocate.
 * Docs: docs/archive/engine-pi/PLAN-engine-pi-i0-safety-net.md.
 *
 * It counts the allocation, not the time, so it does not depend on the load of the machine. It does depend on the JIT: an
 * optimised function can skip an allocation the interpreter makes (a node read 88 bytes a block after 2 000 blocks of warm-up
 * and 0 after 14 000), so every case is warmed up past its tier-up (see `settle`). It depends on the V8 version too (the
 * size of an array, what the optimiser inlines): the JSON records it.
 *
 * **The scene rows are the arbiter.** The node rows are each node alone on the harness's inputs, in an order the JSON records;
 * a node that reads clean there can still allocate in the engine (`oscillator` is clean alone and about 30 KB a block in Drop,
 * where its automation and wiring differ), and the node rows depend a little on which cases ran before them in the process (the
 * math nodes share one `process`, which turns polymorphic). The clean list is conditional on those inputs and that order.
 *
 * What it does not see: old space (promotion and the sweeper move it) and bytes outside the heap. A typed array is a heap
 * object of about 200 bytes (V8 keeps the data of one of 64 bytes or less on the heap too, and the backing store of a larger one
 * off it), so every window also records the change in `process.memoryUsage().arrayBuffers` (`arrayBufferBytesPerBlock`).
 */

/** A scene trial is at least this long (3 s of audio), and a whole number of the scene's loop (`SceneRun.trialBlocks`). */
export const SCENE_MIN_TRIAL_BLOCKS = 3 * RING_BLOCKS
/** A node trial is ten rings (10 s): the noise floor below is 256 bytes a window, so it hides about 0.07 bytes a block. */
export const NODE_TRIAL_BLOCKS = 10 * RING_BLOCKS
export const ALLOC_TRIALS = 3
/**
 * The blocks rendered between two readings when a collection has run in the window and the one reading is no longer
 * exact (see `measureWindow`). A reading is exact to the byte (the allocation top of new space) as long as no scavenge
 * runs between the two, and a node that allocates 100 KB a block fills the young generation in a few blocks. A chunk that
 * sees a collection is thrown away; a short chunk loses little by it.
 */
export const CHUNK_BLOCKS = 9
/**
 * Bytes a window may grow by and still read as zero. Something outside `process` puts a few hundred bytes into new space
 * now and then (the optimiser finishing a job, a feedback vector): in 112 windows of eight nodes that allocate nothing, one
 * showed 112 bytes. A node that allocates once per block allocates at least 8 bytes a block, 30 000 bytes in a node window,
 * and a gate event every 1.5 s of audio (6 or 7 in a node window) would have to allocate under 40 bytes to hide.
 */
export const NOISE_BYTES = 256
/**
 * Bytes a block under which two runs' medians are the same figure to `compare-runs.ts`. A row at the floor reads 0 in one run and
 * 0.1 (a stray window of 375 bytes in a node window) in the next; a relative difference of that would be infinite. One byte a block is
 * under half a boxed double a block (16 bytes a block is the smallest real allocator) and over the floor of any window.
 */
export const TOLERANCE_BYTES_PER_BLOCK = 1
/** A case runs this many blocks before its first window: the tier-up of a small allocator (88 bytes a block to 0) came at 13 000 blocks, `lfo`'s at 49 000. */
export const MIN_WARM_UP_BLOCKS = 50_000
/** A case that still moves after this many blocks is reported as not settled (`warmUpStable: false`). */
export const MAX_WARM_UP_BLOCKS = 100_000
/** Two windows agree when they differ by under this fraction. */
const AGREE = 0.01
/** The heap profiler's sampling interval for `ALLOC_SITES`: one sample per this many bytes allocated. */
export const SAMPLING_INTERVAL = 256
/** The sites a report names for each target, by stack and by function. */
export const TOP_SITES = 20
/** The worst nodes that get their sites named next to the scenes. */
export const WORST_NODES = 5
/** The frames of a stack a site keeps, leaf first. */
const STACK_FRAMES = 6

/** The spaces whose growth is allocation by the measured code: young objects and the large ones. Old space moves with the sweeper and the promotion of survivors. */
const COUNTED_SPACES: ReadonlySet<string> = new Set(['new_space', 'new_large_object_space', 'large_object_space'])

/** `gc()` without `NODE_OPTIONS=--expose-gc`: the flag set at run time shows up in a fresh context. */
let collect: (() => void) | undefined
const forceGc = (): void => {
  if (!collect) {
    v8.setFlagsFromString('--expose_gc')
    collect = vm.runInNewContext('gc') as () => void
  }
  collect()
}

/** The bytes in use in the counted spaces. */
export const usedBytes = (): number => {
  let bytes = 0
  for (const space of v8.getHeapSpaceStatistics()) if (COUNTED_SPACES.has(space.space_name)) bytes += space.space_used_size
  return bytes
}

/** The backing stores of typed arrays and buffers, off the heap: what `usedBytes` cannot see. */
const arrayBufferBytes = (): number => process.memoryUsage().arrayBuffers

/**
 * Collections, counted from the `gc` entries of a `PerformanceObserver`. Node queues an entry when the collection has run
 * and delivers it a turn of the event loop later, so `count` first waits two turns (one is enough in practice, two is the
 * margin) and then pulls what the observer holds with `takeRecords()`, which hands over the entries not yet delivered to the callback.
 * Entries of every kind count: scavenges, mark-compacts, incremental steps, weak callbacks.
 */
class Collections {
  private seen = 0
  private readonly observer = new PerformanceObserver((list) => {
    this.seen += list.getEntries().length
  })

  constructor() {
    this.observer.observe({ entryTypes: ['gc'] })
  }

  async count(): Promise<number> {
    await turn()
    await turn()
    this.seen += this.observer.takeRecords().length
    return this.seen
  }

  close(): void {
    this.observer.disconnect()
  }
}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

/** What one window of blocks cost. */
export interface Window {
  /** Blocks rendered. */
  readonly blocks: number
  /** Blocks the byte counts are over: all of them, or the chunks that no collection touched. */
  readonly measuredBlocks: number
  /** Growth of the counted spaces over the measured blocks, the reading's own bytes taken off; 0 when it is within `NOISE_BYTES` (a window read in one piece). */
  readonly bytes: number
  /** Growth of `process.memoryUsage().arrayBuffers` over the measured blocks. */
  readonly arrayBufferBytes: number
  /** Collections that ran while the window rendered. */
  readonly collections: number
  /** Blocks the runner rendered for it: `blocks`, and `blocks` more when the chunked pass had to run on the same runner (no replay). */
  readonly rendered: number
}

/** Where a window starts again: a runner positioned at the first block of the window just rendered, for the pass in chunks. */
export type Replay = () => (blocks: number) => void

/**
 * Renders `blocks` through `run` and reads what it allocated.
 *
 * The heap is collected first, so new space starts empty, and the used size is read once before the blocks and once after.
 * Growth is exact (the allocation top, to the byte) when no collection ran in between, and then reading twice is all there
 * is: the probe adds nothing of its own to the window. Reading allocates, and the objects it makes are counted by the next
 * reading (1.8 to 3.6 KB on Node 24, less once the reading code is optimised), so a handful of empty reading pairs just
 * before the window measure that constant and the smallest is taken off. The collections are counted from the observer after the window.
 *
 * When one did run (the whole engine allocates far more than a young generation holds in 3 s of audio), the second reading
 * is lower than it should be, and the window is rendered again in chunks of `CHUNK_BLOCKS`: a reading around each, a wait for the
 * observer after it, and a chunk that saw a collection is dropped from the count. A dropped chunk halves the chunks after it,
 * down to one block. The bytes per block are then over the chunks that were kept; the collections stay those of the first
 * pass, which rendered the same blocks with nothing of the probe's in between. The chunked pass renders the same blocks again
 * when `replay` says how (an engine is deterministic, so a second one advanced to the same block does; a render that goes on
 * would bias the figure by whatever the music does next), and otherwise the blocks that follow (a node's inputs come round
 * every ring and a window is whole rings). That choice over the others (estimating from the observer's entries, which say nothing
 * of bytes; reading around every block of every window, which puts the reading's own variation, a few hundred bytes now and
 * then, into each of the chunks, enough to hide a node that allocates nothing) keeps a clean node at exactly 0 and a node that
 * fills new space exact where it is read.
 */
export const measureWindow = async (run: (blocks: number) => void, blocks: number, replay?: Replay): Promise<Window> => {
  const observer = new Collections()
  try {
    forceGc()
    await observer.count()
    warmReading()
    const overhead = readingOverhead()
    forceGc()
    const start = await observer.count()
    const buffersBefore = arrayBufferBytes()
    const before = usedBytes()
    run(blocks)
    const after = usedBytes()
    const buffersAfter = arrayBufferBytes()
    const collections = (await observer.count()) - start
    if (collections === 0) return { blocks, measuredBlocks: blocks, bytes: floored(after - before - overhead), arrayBufferBytes: buffersAfter - buffersBefore, collections, rendered: blocks }
    return { ...(await measureChunks(observer, replay ? replay() : run, blocks, overhead)), collections, rendered: replay ? blocks : 2 * blocks }
  } finally {
    observer.close()
  }
}

/**
 * The first readings run the reading code cold, and it allocates more cold than optimised (a window whose calibration was
 * taken cold and whose reading ran optimised came out 1 120 bytes below zero). Enough calls to have it optimised, once.
 */
let readingWarm = false
const warmReading = (): void => {
  if (readingWarm) return
  for (let i = 0; i < 5000; i++) usedBytes()
  readingWarm = true
}

/** The bytes one reading adds to the next: the smallest of nine pairs of readings with nothing between them. */
const readingOverhead = (): number => {
  let smallest = Infinity
  for (let i = 0; i < 9; i++) {
    const before = usedBytes()
    smallest = Math.min(smallest, usedBytes() - before)
  }
  return smallest
}

const floored = (bytes: number): number => (Math.abs(bytes) <= NOISE_BYTES ? 0 : bytes)

/** The second pass of `measureWindow`, for a window a collection ran in: growth over the chunks no collection touched. */
const measureChunks = async (observer: Collections, run: (blocks: number) => void, blocks: number, overhead: number): Promise<Omit<Window, 'collections' | 'rendered'>> => {
  forceGc()
  let seen = await observer.count()
  let chunk = CHUNK_BLOCKS
  let rendered = 0
  let measured = 0
  let bytes = 0
  let buffers = 0
  while (rendered < blocks) {
    const size = Math.min(chunk, blocks - rendered)
    const buffersBefore = arrayBufferBytes()
    const before = usedBytes()
    run(size)
    const after = usedBytes()
    const buffersAfter = arrayBufferBytes()
    const now = await observer.count()
    rendered += size
    if (now === seen) {
      measured += size
      bytes += after - before - overhead
      buffers += buffersAfter - buffersBefore
    } else if (chunk > 1) {
      chunk >>= 1
    }
    seen = now
  }
  if (measured === 0) throw new Error('every chunk saw a collection, down to one block: nothing to measure')
  return { blocks, measuredBlocks: measured, bytes, arrayBufferBytes: buffers }
}

/** How a case was warmed up. */
export interface WarmUp {
  /** Blocks run before the trials, the settling windows included. */
  readonly warmUpBlocks: number
  /** Two windows in a row agreed (to 1%, or both read zero) before `MAX_WARM_UP_BLOCKS`; `null` when it was not measured (a scene warms up for a fixed time). */
  readonly warmUpStable: boolean | null
}

const perBlock = (window: Window): number => window.bytes / window.measuredBlocks
const agree = (a: number, b: number): boolean => Math.abs(a - b) <= AGREE * Math.max(a, b)

/**
 * Runs windows until two in a row agree (their bytes per block within 1%, or both zero), after `MIN_WARM_UP_BLOCKS` of plain
 * rendering, up to `MAX_WARM_UP_BLOCKS` (counting every block the windows rendered, a collecting window's second pass included).
 * The windows are throwaways; a case that is still moving at the cap is marked so.
 * Agreement alone is not enough: a small allocator reads the same in two windows for thousands of blocks and then loses it
 * when the optimiser gets to it, hence the minimum.
 */
const settle = async (run: (blocks: number) => void, blocks: number, replay?: Replay, ran = MIN_WARM_UP_BLOCKS): Promise<WarmUp> => {
  let warmed = ran
  const first = await measureWindow(run, blocks, replay)
  warmed += first.rendered
  let previous = perBlock(first)
  for (;;) {
    // A window may render twice its length (the chunked pass), so none starts that could end past the cap. The cap counts the blocks
    // the case's own runner renders: a replay rebuilds its fork from block 0 each time (a scene's fork renders the whole warm-up again),
    // so it does not bound the total rendering.
    if (warmed + 2 * blocks > MAX_WARM_UP_BLOCKS) return { warmUpBlocks: warmed, warmUpStable: false }
    const window = await measureWindow(run, blocks, replay)
    warmed += window.rendered
    const now = perBlock(window)
    if (agree(previous, now)) return { warmUpBlocks: warmed, warmUpStable: true }
    previous = now
  }
}

/** A row of the report: `median` is the bytes per block; the trials are the same figure, one per trial. */
export interface AllocRow extends MeasuredRow, Partial<WarmUp> {
  readonly bytesPerBlock: number
  /** Collections in a trial (the median of the trials), and per second of audio. */
  readonly collections: number
  readonly collectionsPerSecond: number
  /** The medians of the trials are 0 bytes and 0 collections. The trials stay beside it: a stray window does not make a node dirty, and does not hide in the median either. */
  readonly clean: boolean
  readonly blocksPerTrial: number
  /** The blocks the byte count is over, per trial (the median): less than `blocksPerTrial` when collections threw chunks away. */
  readonly measuredBlocksPerTrial: number
  /** Off-heap bytes a block (the median of the trials): the backing stores of typed arrays, which `bytesPerBlock` cannot see. */
  readonly arrayBufferBytesPerBlock: number
  /** The bytes under which a window reads as zero. */
  readonly noiseBytes: number
  readonly note?: string
}

/**
 * A row from the trials' windows. Each trial's bytes per block is an exact mean over the kept chunks (the allocation of a
 * code path is the same block after block, apart from the first blocks of a tier-up), so the median of three is the mean
 * with a stray trial (a recompile in the window, a chunk size that happened to drop the busy ones) cast out. `clean` is on the
 * medians, the same figures the row reports.
 */
export const allocRow = (id: string, windows: readonly Window[], warmUp?: WarmUp, note?: string): AllocRow => {
  const perTrial = windows.map(perBlock)
  const seconds = (windows[0] as Window).blocks * (BLOCK_SIZE / SAMPLE_RATE)
  const collections = median(windows.map((window) => window.collections))
  const bytesPerBlock = median(perTrial)
  return {
    id,
    unit: 'bytes/block',
    median: bytesPerBlock,
    spread: spread(perTrial),
    trials: perTrial,
    bytesPerBlock,
    collections,
    collectionsPerSecond: collections / seconds,
    clean: bytesPerBlock === 0 && collections === 0,
    blocksPerTrial: (windows[0] as Window).blocks,
    measuredBlocksPerTrial: median(windows.map((window) => window.measuredBlocks)),
    arrayBufferBytesPerBlock: median(windows.map((window) => window.arrayBufferBytes / window.measuredBlocks)),
    noiseBytes: NOISE_BYTES,
    absoluteTolerance: TOLERANCE_BYTES_PER_BLOCK,
    ...warmUp,
    ...(note === undefined ? {} : { note }),
  }
}

// ---- The scenes

/** What a scene does beyond launching a session scene: the late scenes' arrangement, count-in, samples and keyboard. */
export interface SceneScript {
  /** Applied before the project's commands: the samples' audio, which a project names but doesn't carry. */
  readonly before?: readonly EngineCommand[]
  /** What starts the scene in place of `scene/launch` (the arrangement's play, a count-in). */
  readonly start?: EngineCommand
  /** The scene's loop in beats, when its session clips don't say it (`loopBlocks`). */
  readonly loopBeats?: number
  /** The blocks before the settling windows, when `SCENE_WARM_UP_BLOCKS` is too few for its rarely run paths to be optimised. */
  readonly warmUpBlocks?: number
  /** Commands to apply before block `block` (counted from the first), or none: always the same objects, as a keyboard's would be made outside the engine. */
  readonly everyBlock?: (block: number) => EngineCommand | readonly EngineCommand[] | undefined
  /** Called with the engine after every block rendered, as the worklet reads its status after each quantum (the telemetry scene reads the effective values). */
  readonly afterBlock?: (engine: Engine) => void
}

/**
 * A project's scene on a fresh engine, rendered `blocks` at a time, as `measureScene` of cpu.ts sets it up (the whole project
 * applied, the scene launched). It counts the blocks it has rendered, so a second one can be advanced to the same place.
 */
export class SceneRun {
  // Strict, as the worklet's: the project comes in the plan form (ADR-0010 rule 1).
  private readonly engine = new Engine(SAMPLE_RATE, { strict: true })
  private readonly left = new Float32Array(BLOCK_SIZE)
  private readonly right = new Float32Array(BLOCK_SIZE)
  private rendered = 0

  constructor(
    readonly id: string,
    private readonly project: Project,
    private readonly scene: number,
    /** Applied after the launch, before the first block (the no-notes scene's held notes). */
    private readonly commands: readonly EngineCommand[] = [],
    /** What a scene does beyond launching a session scene (the late scenes: the arrangement, a count-in, a keyboard's wheel). */
    private readonly script: SceneScript = {},
  ) {
    for (const command of script.before ?? []) this.engine.apply(command)
    for (const command of diffProject(null, project, true, { sampleRate: SAMPLE_RATE })) this.engine.apply(command)
    this.engine.apply(script.start ?? { type: 'scene/launch', scene })
    for (const command of commands) this.engine.apply(command)
  }

  run(blocks: number): void {
    const everyBlock = this.script.everyBlock
    const afterBlock = this.script.afterBlock
    for (let i = 0; i < blocks; i++) {
      if (everyBlock) {
        const command = everyBlock(this.rendered + i)
        if (Array.isArray(command)) for (let c = 0; c < command.length; c++) this.engine.apply(command[c] as EngineCommand)
        else if (command) this.engine.apply(command as EngineCommand)
      }
      this.engine.render(this.left, this.right)
      if (afterBlock) afterBlock(this.engine)
    }
    this.rendered += blocks
  }

  /** The blocks the scene runs before its first window and the settling windows (`SCENE_WARM_UP_BLOCKS`). */
  get warmUpBlocks(): number {
    return this.script.warmUpBlocks ?? SCENE_WARM_UP_BLOCKS
  }

  /**
   * The blocks after which the scene repeats: its longest launched clip (the clips of the other tracks are shorter and divide
   * it), at the project's tempo, rounded up to a whole block. Drop's 16 beats at 125 BPM are 2 880 blocks; the other two scenes' 4 beats at 120 BPM, 750.
   * A scene with no clip has no loop, and the minimum trial stands.
   */
  get loopBlocks(): number {
    const beats = this.script.loopBeats ?? Math.max(0, ...this.project.tracks.map((track) => (track.kind === 'instrument' ? (track.clips[this.scene]?.lengthBeats ?? 0) : 0)))
    // The small subtraction keeps a loop that is a whole number of blocks in floating point from rounding up to the next.
    return Math.ceil((beats * 60 * SAMPLE_RATE) / (this.project.tempo * BLOCK_SIZE) - 1e-9)
  }

  /** A trial: a whole number of loops, at least `SCENE_MIN_TRIAL_BLOCKS`, so every window sees the whole scene and not a part of it. */
  get trialBlocks(): number {
    const loop = this.loopBlocks
    return loop === 0 ? SCENE_MIN_TRIAL_BLOCKS : loop * Math.ceil(SCENE_MIN_TRIAL_BLOCKS / loop)
  }

  /** Blocks rendered so far. */
  get position(): number {
    return this.rendered
  }

  /** The left channel of the last block, to compare two runs. */
  get lastBlock(): Float32Array {
    return this.left
  }

  /** Renders `blocks` and returns every sample of both channels (left, then right, block by block). Allocates; for checking, not for the measured runs. */
  record(blocks: number): Float32Array {
    const out = new Float32Array(blocks * 2 * BLOCK_SIZE)
    for (let i = 0; i < blocks; i++) {
      this.run(1)
      out.set(this.left, i * 2 * BLOCK_SIZE)
      out.set(this.right, i * 2 * BLOCK_SIZE + BLOCK_SIZE)
    }
    return out
  }

  /** A second run of the same scene, advanced to `position`: the engine is deterministic (ADR-0012), so it renders the same blocks from there. */
  forkAt(position: number): SceneRun {
    const fork = new SceneRun(this.id, this.project, this.scene, this.commands, this.script)
    fork.run(position)
    return fork
  }
}

/** The scene of an example project. */
export const exampleScene = (projectId: string, scene: number): SceneRun => {
  const example = exampleProjects.find(({ id }) => id === projectId)
  if (!example) throw new Error(`no example project ${projectId}`)
  const project = example.create()
  return new SceneRun(sceneId(projectId, scene, project.sceneNames?.[scene] ?? ''), project, scene)
}

/** The scene the engine as a whole is probed on: Low Light's *Drop*, the densest scene (scene 7). */
export const DROP = { project: 'low-light', scene: 6 } as const

/** The Starters' project with no tracks (empty master, tempo 120, one scene): what the reference patches sit in. */
const emptyBase = (): Project => ({ ...createStarters(), tracks: [], tempo: 120 })

/** Voices in the stealing scene's pool, and the notes that overlap against it. */
export const STEAL_VOICES = 4
export const STEAL_NOTES = 16
const STEAL_CLIP_BEATS = 4

/**
 * Drop never steals a voice (130 note-ons, 0 steals), so `VoicePool.allocate`'s sorted copy never runs there. This scene does
 * it on purpose: the flagship reference patch on a pool of 4, and a 4-beat clip of 16 sixteenths, each held for 1.5 beats, so 6
 * overlap and every note-on takes a voice from another. The clip loops, so it keeps stealing in steady state.
 */
export const stealScene = (): SceneRun => {
  const base = emptyBase()
  const notes = Array.from({ length: STEAL_NOTES }, (_, i) => ({ ...createNote(48 + (i % 12), i * 0.25, 1.5, 0.8), id: `steal-${i}` }))
  const clip = { ...createClip('Steal', STEAL_CLIP_BEATS, notes), id: 'steal-clip' }
  const track = instrumentTrack({ id: 'steal', name: 'Steal', patch: flagshipPatch(), voices: STEAL_VOICES, clips: { 0: clip } }, base.sceneCount)
  return new SceneRun('scene/steal', { ...base, tracks: [track] }, 0)
}

/** A 4-beat clip is 2 s at 120 BPM, 750 blocks: the lane and the note go round every 750 blocks. */
const AUTOMATION_CLIP_BEATS = 4
const AUTOMATION_POINTS = 8
/**
 * A scene's warm-up: 40 s of audio, then settling windows. Every probed scene loops (Drop's session clips of 16 and 8 beats, the
 * others' 4), so once the code is optimised its allocation per block is the same loop after loop. The first window after 3 750
 * blocks of warm-up read 454 700 bytes a block for the automation scene and every later one 429 900 (a different optimisation of
 * the same code), and in one run the first three all read 454 000; a node's tier-up has the same shape, so a scene is settled too.
 */
export const SCENE_WARM_UP_BLOCKS = 15_000

/**
 * Nothing in Drop automates a node parameter, so the automated path never runs there (in I0 `processAutomatedRun`: a
 * `Float32Array`, a `Map` and a spread context per block, and a one-sample `process` per frame; from I1 an automation
 * buffer, and the v1 adapter's one-sample `process` per frame until the node is ported). This scene is a small patch (oscillator, filter, gain) held
 * for the whole of a 4-beat session clip that carries a lane on the filter's cutoff, a ramp up and down every half beat.
 */
export const automationScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'filt', type: 'filter', params: { mode: 0, slope: 0, cutoff: 900, res: 0.5 } },
      { id: 'amp', type: 'gain', params: { gain: 0.1 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in'],
    { prefix: 'n_' },
  )
  const lane: AutomationLane = {
    id: 'cutoff-lane',
    enabled: true,
    target: { kind: 'graph', owner: { kind: 'track', trackId: 'auto' }, domain: 'patch', path: [], nodeId: 'n_filt', nodeType: 'filter', paramId: 'cutoff' },
    points: Array.from({ length: AUTOMATION_POINTS }, (_, i) => ({ id: `cutoff-${i}`, beat: i / 2, value: (i % 2) * 0.5 + 0.25, interpolation: 'linear' as const })),
  }
  const clip = { ...createClip('Automation', AUTOMATION_CLIP_BEATS, [{ ...createNote(48, 0, AUTOMATION_CLIP_BEATS, 0.8), id: 'auto-note' }]), id: 'auto-clip', automation: [lane] }
  const track = instrumentTrack({ id: 'auto', name: 'Automation', patch, clips: { 0: clip } }, base.sceneCount)
  return new SceneRun('scene/automation', { ...base, tracks: [track] }, 0)
}

/** Every scene the engine is probed on before the nodes, in a fixed order. */
export const probeScenes = (): SceneRun[] => [exampleScene(DROP.project, DROP.scene), stealScene(), automationScene()]

/** A lane of `points` ramps (every third a hold) over a clip of `beats`, normalized values between 0.2 and 0.8. */
const rampLane = (id: string, target: AutomationLane['target'], beats: number, points: number): AutomationLane => ({
  id,
  enabled: true,
  target,
  points: Array.from({ length: points + 1 }, (_, i) => ({ id: `${id}-${i}`, beat: (i * beats) / points, value: (i % 2) * 0.6 + 0.2, interpolation: i % 3 === 2 ? ('hold' as const) : ('linear' as const) })),
})

/** The first parameter of a node that a lane can sweep: a range, not a list of options, and not the `active` switch (ADR-0008 rule 1). */
const sweepable = (type: string): string | undefined => findNodeDefinition(type)?.params.find((param) => !param.options && param.max > param.min && param.id !== ACTIVE_PARAM)?.id

/**
 * Step 7's amended check (engine PI I1): every path but the note events themselves, which may allocate (their objects,
 * identities and the arrays carrying them). Drop's tracks, graphs, sends and returns, with the transport playing the
 * scene's clips emptied of notes (the launchers, the note graphs and the scheduling run every block and find nothing),
 * lanes added to those clips (volume, pan, a send, a parameter of the insert graph, and the arpeggiated track's note
 * graph `velocity`, which puts that track at sample cadence), and one live note held on every instrument track whose note
 * graph doesn't play notes by the clock (no arpeggiator or echo): its voice (or the chord's) sounds through the window,
 * taken in the first block, never released. So no note event is scheduled in any window, and the row must read 0.
 */
export const noNotesScene = (): SceneRun => {
  const example = exampleProjects.find(({ id }) => id === DROP.project)
  if (!example) throw new Error(`no example project ${DROP.project}`)
  const project = example.create()
  const scene = DROP.scene
  const returnId = project.tracks.find((track) => track.kind === 'return')?.id
  const commands: EngineCommand[] = []
  const tracks = project.tracks.map((track, index) => {
    if (track.kind !== 'instrument') return track
    const clocked = track.noteGraph.nodes.some((node) => node.type === 'arpeggiator' || node.type === 'echo')
    if (!clocked) commands.push({ type: 'track/noteOn', trackId: track.id, note: { sourceId: 'probe', channel: 0, noteId: `held-${track.id}` }, pitch: 48 + (index % 12), velocity: 0.7 })
    const clip = track.clips[scene]
    if (!clip) return track
    const owner = { kind: 'track' as const, trackId: track.id }
    const beats = clip.lengthBeats
    const lanes: AutomationLane[] = []
    if (index % 3 === 0) lanes.push(rampLane(`${track.id}-volume`, { kind: 'mixer', owner, control: 'volume' }, beats, 8))
    if (index % 3 === 1) lanes.push(rampLane(`${track.id}-pan`, { kind: 'mixer', owner, control: 'pan' }, beats, 5))
    if (index % 4 === 2 && returnId) lanes.push(rampLane(`${track.id}-send`, { kind: 'mixer', owner, control: 'send', returnId }, beats, 3))
    const fx = track.fx.nodes.find((node) => sweepable(node.type))
    if (index % 2 === 0 && fx) lanes.push(rampLane(`${track.id}-fx`, { kind: 'graph', owner, domain: 'fx', path: [], nodeId: fx.id, nodeType: fx.type, paramId: sweepable(fx.type)! }, beats, 7))
    const velocity = track.noteGraph.nodes.find((node) => node.type === 'velocity')
    if (velocity) lanes.push(rampLane(`${track.id}-velocity`, { kind: 'graph', owner, domain: 'notes', path: [], nodeId: velocity.id, nodeType: 'velocity', paramId: 'scale' }, beats, 6))
    const clips = [...track.clips]
    clips[scene] = { ...clip, notes: [], automation: lanes }
    return { ...track, clips } satisfies InstrumentTrack
  })
  return new SceneRun('scene/no-notes', { ...project, tracks }, scene, commands)
}

// ---- The late scenes of step 9 (engine PI I1): the paths no-notes leaves out, each with no note event in a window

/** The probe's samples: a stereo one at the engine's rate, and a mono one at 44.1 kHz, read at a fractional speed. */
const STEREO_SAMPLE = 'b'.repeat(64)
const MONO_SAMPLE = 'c'.repeat(64)
const MONO_SAMPLE_RATE = 44_100

const tone = (frames: number, rate: number, hz: number, level: number): Float32Array =>
  Float32Array.from({ length: frames }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / rate) * (1 - i / frames))

const probeSamples = (): EngineCommand[] => [
  { type: 'sample/add', sample: { id: STEREO_SAMPLE, sampleRate: SAMPLE_RATE, channels: [tone(SAMPLE_RATE, SAMPLE_RATE, 220, 0.2), tone(SAMPLE_RATE, SAMPLE_RATE, 330, 0.2)] } },
  { type: 'sample/add', sample: { id: MONO_SAMPLE, sampleRate: MONO_SAMPLE_RATE, channels: [tone(MONO_SAMPLE_RATE / 2, MONO_SAMPLE_RATE, 440, 0.2)] } },
]

const probeAudioClip = (id: string, sampleId: string, lengthBeats: number, options: Partial<AudioClip> = {}): AudioClip => ({
  id, name: id, sampleId, lengthBeats, loop: true, warp: 'repitch', gain: 0.8, start: 0, end: 1, fadeIn: 0.002, fadeOut: 0.002, ...options,
})

/** A small synth whose level follows CC 1 (`midiCC`) and whose pitch follows the wheel (`note`). */
const expressivePatch = (prefix: string): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'cc', type: 'midiCC', params: { cc: 1 } },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'filt', type: 'filter', params: { cutoff: 1200 } },
      { id: 'amp', type: 'gain' },
      { id: 'lvl', type: 'gain', params: { gain: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>amp.in', 'cc.out>amp.param:gain', 'amp.out>lvl.in', 'lvl.out>out.in'],
    { prefix },
  )

const plainPatch = (prefix: string): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 2 } },
      { id: 'amp', type: 'gain', params: { gain: 0.15 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'amp.out>out.in'],
    { prefix },
  )

/** An insert graph with a filter whose cutoff a lane can sweep (`<prefix>filt`), from a stereo `Track in` when `stereo`. */
const filterFx = (prefix: string, stereo = false): Patch =>
  patchOf(
    [
      { id: 'in', type: 'trackIn', ...(stereo ? { channels: 2 } : {}) },
      { id: 'filt', type: 'filter', ...(stereo ? { channels: 2 } : {}), params: { cutoff: 3000 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>filt.in', 'filt.out>out.in'],
    { prefix },
  )

/** A note graph with a helper (a control through a smoother, `<prefix>v`) transposing the notes: a `NoteControlGraph` with nodes. */
const helperNotes = (prefix: string): Patch =>
  patchOf(
    [
      { id: 'clip', type: 'clipNotes' },
      { id: 'v', type: 'control', params: { value: 0, min: 0, max: 12 } },
      { id: 's', type: 'smooth', params: { time: 0.01 } },
      { id: 'tr', type: 'transpose' },
      { id: 'out', type: 'noteOut' },
    ],
    ['clip.out>tr.in', 'tr.out>out.in', 'v.out>s.in', 's.out>tr.param:semitones'],
    { prefix },
  )

/** A master graph with a gain a lane can sweep (`m_gain`). */
const masterWithGain = (): Patch =>
  patchOf([{ id: 'in', type: 'masterIn' }, { id: 'gain', type: 'gain', channels: 2, params: { gain: 0.9 } }, { id: 'out', type: 'trackOut' }], ['in.out>gain.in', 'gain.out>out.in'], { prefix: 'm_' })

const returnWithDelay = (): Patch =>
  patchOf([{ id: 'in', type: 'returnIn' }, { id: 'd', type: 'delay', channels: 2, params: { time: 0.18, feedback: 0.4, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>d.in', 'd.out>out.in'], { prefix: 'r_' })

const groupGraph = (): Patch => patchOf([{ id: 'in', type: 'groupIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'], { prefix: 'g_' })

/** An audio track as the probe writes it down: chosen ids, its clips by scene. */
const probeAudioTrack = (id: string, fx: Patch, clips: readonly (AudioClip | null)[], extra: Partial<AudioTrack> = {}): AudioTrack => ({
  kind: 'audio', id, name: id, volume: 0.7, fx, sends: {}, clips, ...extra,
})

const held = (trackId: string, pitch: number, id = `held-${trackId}-${pitch}`): EngineCommand => ({ type: 'track/noteOn', trackId, note: { sourceId: 'probe', channel: 0, noteId: id }, pitch, velocity: 0.7 })

/** A keyboard's wheel, pressure and CC 74 moving on `trackId`, one command a block, in a cycle of `KEYBOARD_CYCLE` blocks (the objects made once). */
const KEYBOARD_CYCLE = 75
const keyboard = (trackId: string): ((block: number) => EngineCommand) => {
  const commands: EngineCommand[] = Array.from({ length: KEYBOARD_CYCLE }, (_, i) => {
    const phase = Math.sin((2 * Math.PI * i) / KEYBOARD_CYCLE)
    const control = i % 3 === 0 ? ('pitchBend' as const) : i % 3 === 1 ? ('pressure' as const) : { cc: 74 }
    return { type: 'track/expression', trackId, sourceId: 'probe-keys', channel: 0, control, value: control === 'pitchBend' ? 0.3 * phase : 0.5 + 0.4 * phase }
  })
  return (block) => commands[block % KEYBOARD_CYCLE] as EngineCommand
}

/**
 * The arrangement scene's warm-up: 40 periods. Its region boundaries run four times a period, and the code that starts and
 * stops a region takes that long to be optimised (after `SCENE_WARM_UP_BLOCKS`, ten periods, its trials read 25 to 0.4 bytes a
 * block and falling).
 */
const ARRANGEMENT_WARM_UP_BLOCKS = 60_000

/** The arrangement scene's timeline repeats every `ARRANGEMENT_PERIOD` beats, `ARRANGEMENT_PERIODS` times: past anything a probe run renders (about 620 beats). */
const ARRANGEMENT_PERIOD = 8
const ARRANGEMENT_PERIODS = 128

/**
 * The arrangement playing (no loop brace: a loop jump releases the timeline's notes, a note event), with every kind of
 * track and a timeline that changes every period, with no note in it:
 * - `lead`, an instrument with empty looping MIDI regions carrying a volume lane, timeline lanes on its pan, its wheel,
 *   pressure and CC 1, and on its note graph's helper (a `NoteControlGraph` with nodes, set every frame), a live note held;
 * - `pad`, an instrument in the group, empty one-shot MIDI regions with a lane on an insert parameter, a lane on its send,
 *   a live chord held and a keyboard's wheel, pressure and CC moving every block;
 * - `loopA`, an audio track in the group in stereo, looping audio regions (a start and a stop every period), its insert
 *   graph taking `lead`'s sound through a Track audio node, a lane on its volume;
 * - `loopB`, an audio track in mono at 44.1 kHz with warp off: one-shot regions whose sample ends before the region does,
 *   a lane in each region on its pan;
 * - the group's bus with a lane on its send, a return with a delay, and lanes on the master's volume and a master graph gain;
 * - the metronome on, and a sample preview looping over the whole run.
 */
export const arrangementScene = (): SceneRun => {
  const base = emptyBase()
  const sceneCount = base.sceneCount
  const span = ARRANGEMENT_PERIOD * ARRANGEMENT_PERIODS
  const track = (trackId: string) => ({ kind: 'track' as const, trackId })
  const lead = instrumentTrack({ id: 'lead', name: 'Lead', patch: expressivePatch('lead_'), notes: helperNotes('lead_n_'), clips: {} }, sceneCount)
  const pad = { ...instrumentTrack({ id: 'pad', name: 'Pad', patch: plainPatch('pad_'), fx: filterFx('pad_fx_'), voices: 4, sends: { ret: 0.3 }, clips: {} }, sceneCount), groupId: 'grp' }
  const takeLead = patchOf(
    [{ id: 'in', type: 'trackIn', channels: 2 }, { id: 'ta', type: 'trackAudio', trackId: 'lead', params: { tap: 1 } }, { id: 'out', type: 'trackOut' }],
    ['in.out>out.in', 'ta.out>out.in'],
    { prefix: 'a_fx_' },
  )
  const loopA = probeAudioTrack('loopA', takeLead, Array.from({ length: sceneCount }, () => null), { groupId: 'grp' })
  const loopB = probeAudioTrack('loopB', filterFx('b_fx_'), Array.from({ length: sceneCount }, () => null))
  const ret = returnOf({ id: 'ret', name: 'Return', fx: returnWithDelay() })
  const arrangement: ArrangementClip[] = []
  for (let period = 0; period < ARRANGEMENT_PERIODS; period++) {
    const at = period * ARRANGEMENT_PERIOD
    const leadClip = { ...createClip('lead-region', 2), id: `lead-clip-${period}`, automation: [rampLane(`lead-r${period}-volume`, { kind: 'mixer', owner: track('lead'), control: 'volume' }, 2, 4)] }
    arrangement.push({ id: `lead-r${period}`, trackId: 'lead', startBeat: at, content: leadClip, loop: true })
    const padClip = { ...createClip('pad-region', 4), id: `pad-clip-${period}`, automation: [rampLane(`pad-r${period}-cutoff`, { kind: 'graph', owner: track('pad'), domain: 'fx', path: [], nodeId: 'pad_fx_filt', nodeType: 'filter', paramId: 'cutoff' }, 4, 5)] }
    arrangement.push({ id: `pad-r${period}`, trackId: 'pad', startBeat: at + 2, content: padClip })
    arrangement.push({ id: `loopA-r${period}`, trackId: 'loopA', startBeat: at, content: probeAudioClip(`loopA-clip-${period}`, STEREO_SAMPLE, 2), loop: true })
    const loopBClip = { ...probeAudioClip(`loopB-clip-${period}`, MONO_SAMPLE, 3, { loop: false, warp: 'off', start: 0.1, end: 0.9 }), automation: [rampLane(`loopB-r${period}-pan`, { kind: 'mixer', owner: track('loopB'), control: 'pan' }, 3, 3)] }
    arrangement.push({ id: `loopB-r${period}`, trackId: 'loopB', startBeat: at + 1, content: loopBClip })
  }
  const lanes = (owner: TimelineLanes['owner'], list: AutomationLane[]): TimelineLanes => ({ owner, lanes: list })
  const leadLanes = [
    rampLane('t-lead-pan', { kind: 'mixer', owner: track('lead'), control: 'pan' }, span, ARRANGEMENT_PERIODS * 3),
    rampLane('t-lead-bend', { kind: 'expression', owner: track('lead'), control: 'pitchBend' }, span, ARRANGEMENT_PERIODS * 5),
    rampLane('t-lead-pressure', { kind: 'expression', owner: track('lead'), control: 'pressure' }, span, ARRANGEMENT_PERIODS * 2),
    rampLane('t-lead-cc', { kind: 'expression', owner: track('lead'), control: 'cc', cc: 1 }, span, ARRANGEMENT_PERIODS * 4),
    rampLane('t-lead-helper', { kind: 'graph', owner: track('lead'), domain: 'notes', path: [], nodeId: 'lead_n_v', nodeType: 'control', paramId: 'value' }, span, ARRANGEMENT_PERIODS * 6),
  ]
  const project: Project = {
    ...base,
    master: { fx: masterWithGain() },
    tracks: [lead, pad, loopA, loopB, ret],
    groups: [{ id: 'grp', name: 'Group', colour: 'teal', bus: { volume: 0.8, fx: groupGraph(), sends: { ret: 0.2 } } }],
    arrangement,
    arrangementAutomation: [
      lanes(track('lead'), leadLanes),
      lanes(track('pad'), [rampLane('t-pad-send', { kind: 'mixer', owner: track('pad'), control: 'send', returnId: 'ret' }, span, ARRANGEMENT_PERIODS * 3)]),
      lanes(track('loopA'), [rampLane('t-loopA-volume', { kind: 'mixer', owner: track('loopA'), control: 'volume' }, span, ARRANGEMENT_PERIODS * 2)]),
      lanes({ kind: 'group', groupId: 'grp' }, [rampLane('t-grp-send', { kind: 'mixer', owner: { kind: 'group', groupId: 'grp' }, control: 'send', returnId: 'ret' }, span, ARRANGEMENT_PERIODS * 5)]),
      lanes({ kind: 'master' }, [
        rampLane('t-master-volume', { kind: 'mixer', owner: { kind: 'master' }, control: 'volume' }, span, ARRANGEMENT_PERIODS * 2),
        rampLane('t-master-gain', { kind: 'graph', owner: { kind: 'master' }, domain: 'fx', path: [], nodeId: 'm_gain', nodeType: 'gain', paramId: 'gain' }, span, ARRANGEMENT_PERIODS * 3),
      ]),
    ],
  }
  const commands: EngineCommand[] = [
    held('lead', 57),
    held('pad', 60),
    held('pad', 64),
    { type: 'transport/metronome', on: true, level: -18 },
    { type: 'sample/preview', sampleId: STEREO_SAMPLE, loop: true },
  ]
  return new SceneRun('scene/arrangement', project, 0, commands, { before: probeSamples(), start: { type: 'arrangement/play', fromBeat: 0 }, loopBeats: ARRANGEMENT_PERIOD, warmUpBlocks: ARRANGEMENT_WARM_UP_BLOCKS, everyBlock: keyboard('pad') })
}

/** Session clips of 4 beats, and audio clips of 2 and 1. */
const SESSION_LOOP_BEATS = 4

/**
 * Session mode with audio clips and the lanes the no-notes scene has none of: a stereo audio track looping a clip in re-pitch
 * mode (lanes on its volume and an insert parameter) and a mono one at 44.1 kHz looping a trimmed clip with warp off (a lane on
 * its send), both in a group's bus; a return; the master's automation slot (its volume and a master graph gain); an instrument
 * holding a note, a lane on its wheel in its clip, and a keyboard's pressure moving every block; the metronome on and a sample
 * preview looping.
 */
export const sessionAudioScene = (): SceneRun => {
  const base = emptyBase()
  const sceneCount = base.sceneCount
  const track = (trackId: string) => ({ kind: 'track' as const, trackId })
  const clipsOf = (clip: AudioClip): (AudioClip | null)[] => Array.from({ length: sceneCount }, (_, scene) => (scene === 0 ? clip : null))
  const sa = probeAudioTrack('sa', filterFx('sa_fx_', true), clipsOf({
    ...probeAudioClip('sa-clip', STEREO_SAMPLE, 2),
    automation: [
      rampLane('sa-volume', { kind: 'mixer', owner: track('sa'), control: 'volume' }, 2, 4),
      rampLane('sa-cutoff', { kind: 'graph', owner: track('sa'), domain: 'fx', path: [], nodeId: 'sa_fx_filt', nodeType: 'filter', paramId: 'cutoff' }, 2, 5),
    ],
  }), { groupId: 'grp' })
  const sb = probeAudioTrack('sb', filterFx('sb_fx_'), clipsOf({
    ...probeAudioClip('sb-clip', MONO_SAMPLE, 1, { warp: 'off', start: 0.1, end: 0.9 }),
    automation: [rampLane('sb-send', { kind: 'mixer', owner: track('sb'), control: 'send', returnId: 'ret' }, 1, 3)],
  }), { groupId: 'grp', sends: { ret: 0.25 } })
  const keysClip = { ...createClip('keys', SESSION_LOOP_BEATS), id: 'keys-clip', automation: [rampLane('keys-bend', { kind: 'expression', owner: track('keys'), control: 'pitchBend' }, SESSION_LOOP_BEATS, 6)] }
  const keys = instrumentTrack({ id: 'keys', name: 'Keys', patch: expressivePatch('keys_'), clips: { 0: keysClip } }, sceneCount)
  const ret = returnOf({ id: 'ret', name: 'Return', fx: returnWithDelay() })
  const masterSlot = {
    id: 'master-slot', name: 'Master', lengthBeats: SESSION_LOOP_BEATS,
    automation: [
      rampLane('m-volume', { kind: 'mixer', owner: { kind: 'master' }, control: 'volume' }, SESSION_LOOP_BEATS, 4),
      rampLane('m-gain', { kind: 'graph', owner: { kind: 'master' }, domain: 'fx', path: [], nodeId: 'm_gain', nodeType: 'gain', paramId: 'gain' }, SESSION_LOOP_BEATS, 6),
    ],
  }
  const project: Project = {
    ...base,
    master: { fx: masterWithGain(), automationSlots: Array.from({ length: sceneCount }, (_, scene) => (scene === 0 ? masterSlot : null)) },
    tracks: [keys, sa, sb, ret],
    groups: [{ id: 'grp', name: 'Group', colour: 'blue', bus: { volume: 0.8, fx: groupGraph(), sends: { ret: 0.2 } } }],
  }
  const commands: EngineCommand[] = [held('keys', 55), { type: 'transport/metronome', on: true, level: -18 }, { type: 'sample/preview', sampleId: MONO_SAMPLE, loop: true }]
  const pressure: EngineCommand[] = Array.from({ length: KEYBOARD_CYCLE }, (_, i) => ({ type: 'track/expression', trackId: 'keys', sourceId: 'probe-keys', channel: 0, control: 'pressure', value: 0.5 + 0.4 * Math.sin((2 * Math.PI * i) / KEYBOARD_CYCLE) }))
  return new SceneRun('scene/session-audio', project, 0, commands, { before: probeSamples(), loopBeats: SESSION_LOOP_BEATS, everyBlock: (block) => pressure[block % KEYBOARD_CYCLE] })
}

/** Bars a count-in clicks for: longer than any probe run, so it never ends. */
const COUNT_IN_BARS = 2048

/**
 * A count-in that outlasts the probe: the transport stopped, the clicks (the metronome on as well), a scene with an audio clip
 * and a lane queued to start when it ends, and an instrument holding a note on the render clock.
 */
export const countInScene = (): SceneRun => {
  const base = emptyBase()
  const sceneCount = base.sceneCount
  const keysClip = { ...createClip('keys', SESSION_LOOP_BEATS), id: 'keys-clip', automation: [rampLane('keys-cutoff', { kind: 'graph', owner: { kind: 'track', trackId: 'keys' }, domain: 'fx', path: [], nodeId: 'keys_fx_filt', nodeType: 'filter', paramId: 'cutoff' }, SESSION_LOOP_BEATS, 4)] }
  const keys = instrumentTrack({ id: 'keys', name: 'Keys', patch: plainPatch('keys_'), fx: filterFx('keys_fx_'), clips: { 0: keysClip } }, sceneCount)
  const loop = probeAudioTrack('loop', filterFx('loop_fx_', true), Array.from({ length: sceneCount }, (_, scene) => (scene === 0 ? probeAudioClip('loop-clip', STEREO_SAMPLE, 2) : null)))
  const project: Project = { ...base, tracks: [keys, loop] }
  return new SceneRun('scene/count-in', project, 0, [held('keys', 52), { type: 'transport/metronome', on: true, level: -18 }], {
    before: probeSamples(),
    start: { type: 'transport/countIn', bars: COUNT_IN_BARS, then: { type: 'scene/launch', scene: 0 } },
    loopBeats: DEFAULT_BEATS_PER_BAR,
  })
}

/** 24 sixteenths, eight rounds of the arpeggio's 3 notes, and a whole number of blocks at 120 BPM (1 125). */
const ARP_LOOP_BEATS = 6

/**
 * A clocked arpeggiator holding a chord, in session play: it emits a step every sixteenth, which is a note event, so this
 * row does not read 0; its sites are the steps (`fire` and what runs their notes). The same arpeggiator with nothing held is
 * in Drop's no-notes scene, which reads 0.
 */
export const arpScene = (): SceneRun => {
  const base = emptyBase()
  const notes = patchOf(
    [{ id: 'clip', type: 'clipNotes' }, { id: 'arp', type: 'arpeggiator', params: { rate: 2 } }, { id: 'out', type: 'noteOut' }],
    ['clip.out>arp.in', 'arp.out>out.in'],
    { prefix: 'arp_n_' },
  )
  const clip = { ...createClip('arp', SESSION_LOOP_BEATS), id: 'arp-clip' }
  const arp = instrumentTrack({ id: 'arp', name: 'Arp', patch: plainPatch('arp_'), notes, voices: 4, clips: { 0: clip } }, base.sceneCount)
  return new SceneRun('scene/arp', { ...base, tracks: [arp] }, 0, [held('arp', 48), held('arp', 52), held('arp', 55)], { loopBeats: ARP_LOOP_BEATS })
}

/**
 * The scenes probed after the nodes, so that adding one leaves every earlier row as it was (a row depends on what ran
 * before it in the process). No-notes first (it ran alone there before step 9); the arpeggiator last, the one that
 * allocates.
 */
export const lateProbeScenes = (): SceneRun[] => [noNotesScene(), arrangementScene(), sessionAudioScene(), countInScene(), arpScene()]

/**
 * Routes and block ramps (engine PI I2 step 4), probed last so every earlier row keeps its place: an instrument holding a chord,
 * whose patch routes an LFO and a Perlin into a filter's cutoff (a lane on that cutoff in the session clip, which has no notes:
 * a curve as the base under routes), the LFO's unipolar output into a gain as a bipolar route (`2s − 1`) and the Perlin into
 * the oscillator's detune (its 1-cent step is the knob's resolution: not snapped), and the LFO into the filter's slope, an
 * option (taken from the block's last frame, never ramped: no socket offers it, so the wire is added as the patcher would
 * not); its insert graph routes another LFO into a filter's cutoff and a pan (not snapped either), binds a third LFO and a
 * knob to a gain (two bindings), binds a Perlin times the knob to the pan under the route, and routes the third LFO into a
 * counter's limit, a stepped count, which snaps each frame of its ramp. Every routed parameter that is not audio rate ramps
 * every block. Since I2 step 5 the cutoffs, the gains and the detune are audio rate, the formula at every frame, and the
 * insert graph has every path of it: a gain bound to the third LFO alone (its own buffer handed over), a filter bound to that
 * LFO through a Map range with the Perlin routed on top (a moving base through `log2` per frame), and a gain bound to the
 * knob with the first LFO routed on top (a base that holds still); the two bindings of the first gain add per frame. Since I2
 * step 7 the multiply and an Add are in block mode (ADR-0005: they feed only block-rate parameters), one frame a block: the
 * multiply's inputs are their last frames, and the Add, whose operand the slow LFO binds (a ramp every block), takes that
 * operand at the block's last frame; the sets scene's insert-graph LFO is in block mode too. No note event in a window: must
 * read 0.
 */
export const routedScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'lfo', type: 'lfo', params: { rate: 0.7 } },
      { id: 'drift', type: 'perlin', params: { rate: 0.5 } },
      { id: 'filt', type: 'filter', params: { cutoff: 900, res: 0.6667 } },
      { id: 'amp', type: 'gain', params: { gain: 0.15 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in',
      'lfo.out>filt.param:cutoff@0.3', 'drift.out>filt.param:cutoff@0.1', 'lfo.uni>amp.param:gain@0.05b', 'drift.out>osc.param:detune@0.01',
    ],
    { prefix: 'rt_' },
  )
  const slope = { id: 'rt_slope', from: { node: 'rt_lfo', port: 'out' }, to: { node: 'rt_filt', port: 'param:slope' }, role: 'route' as const, depth: 0.5 }
  const routedPatch: Patch = { ...patch, connections: [...patch.connections, slope] }
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'filt', type: 'filter', params: { cutoff: 2000 } },
      { id: 'gain', type: 'gain' },
      { id: 'pan', type: 'pan' },
      { id: 'lfo', type: 'lfo', params: { rate: 1.3 } },
      { id: 'slow', type: 'lfo', params: { rate: 0.4 } },
      { id: 'drift', type: 'perlin', params: { rate: 0.8 } },
      { id: 'knob', type: 'control', params: { value: 0.5 } },
      { id: 'mul', type: 'multiply' },
      { id: 'count', type: 'counter' },
      { id: 'trim', type: 'gain' },
      { id: 'hz', type: 'mapRange', params: { inMin: -1, inMax: 1, outMin: 400, outMax: 4000 } },
      { id: 'tone', type: 'filter', params: { cutoff: 3000 } },
      { id: 'body', type: 'gain' },
      { id: 'bias', type: 'add' },
      { id: 'out', type: 'trackOut' },
    ],
    [
      'in.out>filt.in', 'filt.out>trim.in', 'trim.out>tone.in', 'tone.out>body.in', 'body.out>gain.in', 'gain.out>pan.in', 'pan.out>out.in',
      'lfo.out>filt.param:cutoff@-0.4', 'slow.uni>gain.param:gain', 'knob.out>gain.param:gain', 'drift.out>mul.a', 'knob.out>mul.b', 'mul.out>pan.param:pan', 'lfo.uni>pan.param:pan@0.2u', 'slow.uni>count.param:limit@0.5',
      'slow.uni>trim.param:gain', 'slow.out>hz.in', 'hz.out>tone.param:cutoff', 'drift.out>tone.param:cutoff@0.1', 'knob.out>body.param:gain', 'lfo.out>body.param:gain@0.1',
      'drift.out>bias.a', 'slow.uni>bias.param:b', 'bias.out>pan.param:pan@0.1',
    ],
    { prefix: 'rt_fx_' },
  )
  const lane = rampLane('rt-cutoff', { kind: 'graph', owner: { kind: 'track', trackId: 'routed' }, domain: 'patch', path: [], nodeId: 'rt_filt', nodeType: 'filter', paramId: 'cutoff' }, SESSION_LOOP_BEATS, 6)
  const clip = { ...createClip('routes', SESSION_LOOP_BEATS), id: 'routed-clip', automation: [lane] }
  const track = instrumentTrack({ id: 'routed', name: 'Routed', patch: routedPatch, fx, voices: 4, clips: { 0: clip } }, base.sceneCount)
  return new SceneRun('scene/routed', { ...base, tracks: [track] }, 0, [held('routed', 48), held('routed', 55), held('routed', 60)])
}

/** The sets scene's cycle in blocks: a whole number of them in a trial of `SCENE_MIN_TRIAL_BLOCKS` (1 125). */
const SETS_CYCLE = 15

/**
 * Values set from outside every block (engine PI I2 step 6), probed after the routed scene so every earlier row keeps its place:
 * an instrument holding a chord, whose patch has a knob bound to its gain (audio rate, handed over), a filter cutoff and an
 * oscillator detune routed from an LFO (audio rate: a moving base under routes) and a block-rate route on the filter's resonance
 * (on the oscillator's pitch amount until I3b step 5 took it out), an insert graph with a routed pan (block rate), a filter and a delay, and a master graph with a gain. Every block
 * sets the knob (its ramp reaches the bound gain), every third block the strip's volume and pan, the master fader and the master
 * graph's gain, every fifth a route's depth in the patch and in the insert graph, and twice a cycle a preset recall of every
 * parameter of the patch and of the insert graph (options, stepped counts and structural parameters jump, a bound parameter
 * takes nothing, the rest ramp on their knobs' scales, and sets during ramps start new ones). The command objects are made once and applied again each cycle. No note event in a
 * window: must read 0. Send levels are left out: `track/setSends` carries its levels in a record, and reading a double out of it
 * by key boxes it (16 bytes a level), so it can't read 0; and the project has no return track, which allocates in this place in
 * the probe at HEAD too (48 bytes a block, without a set).
 */
export const setsScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'lfo', type: 'lfo', params: { rate: 0.9 } },
      { id: 'filt', type: 'filter', params: { cutoff: 1200, res: 0.5833 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'knob', type: 'control', params: { value: 0.2, min: 0, max: 0.5 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in', 'knob.out>amp.param:gain', 'lfo.out>filt.param:cutoff@0.2', 'lfo.out>osc.param:detune@0.01', 'lfo.out>filt.param:res@0.1'],
    { prefix: 'st_' },
  )
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'filt', type: 'filter', params: { cutoff: 3000 } },
      { id: 'delay', type: 'delay', params: { time: 0.12, feedback: 0.3, mix: 0.2 } },
      { id: 'pan', type: 'pan' },
      { id: 'lfo', type: 'lfo', params: { rate: 1.7 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>filt.in', 'filt.out>delay.in', 'delay.out>pan.in', 'pan.out>out.in', 'lfo.out>pan.param:pan@0.3'],
    { prefix: 'st_fx_' },
  )
  const track = instrumentTrack({ id: 'sets', name: 'Sets', patch, fx, voices: 4, clips: {} }, base.sceneCount)
  const project: Project = { ...base, master: { fx: masterWithGain() }, tracks: [track] }
  // Two presets of a graph: every parameter at its stored value, and moved by a twentieth of its range (an option or a count by one
  // step); structural ones included, which take the value at once, with no ramp of their own.
  const recall = (graph: Patch, domain: 'patch' | 'fx', moved: boolean): EngineCommand[] =>
    graph.nodes.flatMap((node) =>
      (findNodeDefinition(node.type)?.params ?? [])
        // Not the `active` switch (ADR-0008 rule 1): the scene recalls the values it recalled before.
        .filter((spec) => spec.id !== ACTIVE_PARAM)
        .map((spec): EngineCommand => {
          const stored = node.params[spec.id] ?? spec.default
          const span = Math.min(spec.max - spec.min, 100)
          const step = spec.options !== undefined || spec.step === 1 ? 1 : span / 20
          const value = moved ? Math.min(spec.max, Math.max(spec.min, stored + step <= spec.max ? stored + step : stored - step)) : stored
          return { type: 'track/setParam', graph: domain, trackId: 'sets', nodeId: node.id, paramId: spec.id, value }
        }),
    )
  // No node declares a structural parameter today: a set of a parameter the node doesn't have takes the same way in
  // (`Automation.setParamAt` with no target, which looks in every stage), so each recall carries one, in the insert graph (on the
  // patch, `TrackRuntime` keeps an unknown id in a new patch, as it always did).
  const stray: EngineCommand = { type: 'track/setParam', graph: 'fx', trackId: 'sets', nodeId: 'st_fx_pan', paramId: 'stray', value: 0.5 }
  const presets = [[...recall(patch, 'patch', false), ...recall(fx, 'fx', false), stray], [...recall(patch, 'patch', true), ...recall(fx, 'fx', true), stray]]
  const cycle: EngineCommand[][] = Array.from({ length: SETS_CYCLE }, (_, block) => {
    const commands: EngineCommand[] = [{ type: 'track/setParam', graph: 'patch', trackId: 'sets', nodeId: 'st_knob', paramId: 'value', value: 0.2 + 0.15 * Math.sin((2 * Math.PI * block) / SETS_CYCLE) }]
    if (block % 3 === 0) {
      const phase = block / SETS_CYCLE
      commands.push(
        { type: 'track/setVolume', trackId: 'sets', volume: 0.6 + 0.2 * phase },
        { type: 'track/setPan', trackId: 'sets', pan: 0.4 * phase - 0.2 },
        { type: 'master/setVolume', volume: 0.9 - 0.2 * phase },
        { type: 'master/setParam', nodeId: 'm_gain', paramId: 'gain', value: 0.8 + 0.2 * phase },
      )
    }
    if (block % 5 === 0) {
      const depth = block % 10 === 0 ? 0.3 : -0.2
      commands.push({ type: 'track/setRouteDepth', graph: 'patch', trackId: 'sets', wireId: 'st_w5', depth }, { type: 'track/setRouteDepth', graph: 'fx', trackId: 'sets', wireId: 'st_fx_w4', depth })
    }
    if (block === 0 || block === 7) commands.push(...(presets[block === 0 ? 1 : 0] as EngineCommand[]))
    return commands
  })
  return new SceneRun('scene/sets', project, 0, [held('sets', 48), held('sets', 55), held('sets', 60)], { everyBlock: (block) => cycle[block % SETS_CYCLE] })
}

/**
 * The patch of the newest scene: a voice tone into a shared delay, filter and gain (a `sum` boundary), the voice envelope through a
 * Map range bound to the filter's cutoff (audio rate, a `newest` boundary) and routed into its resonance (block rate), and the same
 * envelope into the gain's CV (a sum) and bound to the delay's mix (block rate): one voice output feeding an input and a socket.
 */
export const newestPatch = (prefix: string): Patch =>
  patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.4 } },
      { id: 'hz', type: 'mapRange', params: { inMin: 0, inMax: 1, outMin: 300, outMax: 3000 } },
      { id: 'delay', type: 'delay', params: { time: 0.09, feedback: 0.2, mix: 0.3 } },
      { id: 'filt', type: 'filter', params: { cutoff: 900, res: 0.5833 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>delay.in', 'delay.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in',
      'env.out>hz.in', 'hz.out>filt.param:cutoff', 'env.out>filt.param:res@0.2', 'env.out>amp.cv', 'env.out>delay.param:mix',
    ],
    { prefix },
  )

/**
 * The newest voice (engine PI I2 step 8), probed after the sets scene so every earlier row keeps its place: an instrument holding a
 * chord whose patch (`newestPatch`) reads its voices into the shared stage both ways, the newest voice copied into the sockets every
 * block, and a second instrument with the same patch and no note, whose sockets hold their last frame (0) every block. A steal or a
 * release is a note event, which allocates until I4 pools them (the steal scene's figure), so this scene changes no voice in its
 * windows; the newest-voice tests play the chord, the steal, the release and the hold. No note event in a window: must read 0.
 */
export const newestScene = (): SceneRun => {
  const base = emptyBase()
  const playing = instrumentTrack({ id: 'newest', name: 'Newest', patch: newestPatch('nw_'), voices: 4, clips: {} }, base.sceneCount)
  const idle = instrumentTrack({ id: 'held', name: 'Held', patch: newestPatch('nh_'), voices: 4, clips: {} }, base.sceneCount)
  return new SceneRun('scene/newest', { ...base, tracks: [playing, idle] }, 0, [held('newest', 48), held('newest', 55), held('newest', 60)])
}

/** The telemetry scene's owner: the track whose graphs the engine reports. */
export const TELEMETRY_OWNER = 'telemetry'

/**
 * Effective-value telemetry (engine PI I2 step 9), probed after the newest scene so every earlier row keeps its place: an instrument
 * holding a chord, watched (`engine/watchParams`), whose engine reads its effective values after every block, which is more often
 * than the worklet's 30 a second. Its patch has a voice envelope through a Map range bound to a shared filter's cutoff (audio rate,
 * newest voice) and routed into its resonance (block rate), a knob bound to a shared gain, and in the voice stage an LFO routed into
 * the oscillator's detune (audio rate) and the envelope into the LFO's rate (block rate; the oscillator's pitch amount until I3b
 * step 5 took it out), and the oscillator's pitch bound to the Note's, so the report holds shared and voice
 * parameters of both rates; its insert graph routes an LFO into a filter's cutoff and binds a knob to a gain. The report is the same
 * record every block and its values are written in place: must read 0. A rebuild of a graph or another owner is a change that
 * works its keys out again, once (the tests). No note event in a window.
 */
export const telemetryScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.4 } },
      { id: 'lfo', type: 'lfo', params: { rate: 0.8 } },
      { id: 'hz', type: 'mapRange', params: { inMin: 0, inMax: 1, outMin: 300, outMax: 3000 } },
      { id: 'delay', type: 'delay', params: { time: 0.09, feedback: 0.2, mix: 0.3 } },
      { id: 'filt', type: 'filter', params: { cutoff: 900, res: 0.5833 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'knob', type: 'control', params: { value: 0.2, min: 0, max: 0.5 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>delay.in', 'delay.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in',
      'env.out>hz.in', 'hz.out>filt.param:cutoff', 'env.out>filt.param:res@0.2', 'knob.out>amp.param:gain',
      'lfo.out>osc.param:detune@0.01', 'env.out>lfo.param:rate@0.1',
    ],
    { prefix: 'tm_' },
  )
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'filt', type: 'filter', params: { cutoff: 2000 } },
      { id: 'gain', type: 'gain' },
      { id: 'lfo', type: 'lfo', params: { rate: 1.1 } },
      { id: 'knob', type: 'control', params: { value: 0.5 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>filt.in', 'filt.out>gain.in', 'gain.out>out.in', 'lfo.out>filt.param:cutoff@0.3', 'knob.out>gain.param:gain'],
    { prefix: 'tm_fx_' },
  )
  const track = instrumentTrack({ id: TELEMETRY_OWNER, name: 'Telemetry', patch, fx, voices: 4, clips: {} }, base.sceneCount)
  const watch: EngineCommand = { type: 'engine/watchParams', owner: TELEMETRY_OWNER }
  return new SceneRun('scene/telemetry', { ...base, tracks: [track] }, 0, [watch, held(TELEMETRY_OWNER, 48), held(TELEMETRY_OWNER, 55), held(TELEMETRY_OWNER, 60)], {
    afterBlock: (engine) => {
      engine.effective()
    },
  })
}

/**
 * A held chord and a note-on every beat under a keyboard's wheel, pressure and CC 74 moving every block, probed after the channel rows
 * so every earlier row keeps its place: the voices write their facts into one typed array (`dsp/voice-facts.ts`), where the
 * old `VoiceState` object boxed about 32 bytes a held voice a block while the wheel or pressure held a fraction (the bent-wheel
 * remainder), and a note starts on a bent wheel. The patch binds the saw's pitch to the Note node's, which ramps under the moving
 * wheel (the saw's frequency through `exp2` per frame, ADR-0005 rule 7), routes its pressure into a gain, its slide (CC 74) into a
 * filter's cutoff and its bend into the saw's detune (all audio rate), its gate into an envelope (so
 * a released clip note ends, at rest or not), and its pitch into an indicator; every output of the Note node is written every block,
 * the ramps among them. The clip's notes are note events, so the
 * row does not read 0: `bentStillScene` is the same scene with the keyboard at rest, and the two must read the same, the note events'
 * bytes and nothing beyond them.
 */
export const bentScene = (moving = true): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'filt', type: 'filter', params: { cutoff: 1200 } },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.1, sustain: 0.7, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.5 } },
      { id: 'lvl', type: 'gain', params: { gain: 0.2 } },
      { id: 'show', type: 'display' },
      { id: 'out', type: 'output' },
    ],
    [
      'note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>amp.in', 'note.pressure>amp.param:gain@0.25', 'amp.out>lvl.in', 'note.gate>env.gate',
      'env.out>lvl.cv', 'lvl.out>out.in', 'note.slide>filt.param:cutoff@0.3', 'note.bend>osc.param:detune@0.5', 'note.pitch>show.in',
    ],
    { prefix: 'bent_' },
  )
  const notes = [0, 1, 2, 3].map((beat) => ({ ...createNote(60 + 2 * beat, beat, 0.5, 0.8), id: `bent-${beat}` }))
  const clip = { ...createClip('bent', SESSION_LOOP_BEATS, notes), id: 'bent-clip' }
  const track = instrumentTrack({ id: 'bent', name: 'Bent', patch, voices: 8, clips: { 0: clip } }, base.sceneCount)
  const moves = keyboard('bent')
  return new SceneRun(moving ? 'scene/bent' : 'scene/bent-still', { ...base, tracks: [track] }, 0, [held('bent', 48), held('bent', 52), held('bent', 55)], {
    loopBeats: SESSION_LOOP_BEATS,
    ...(moving ? { everyBlock: moves } : {}),
  })
}

/** `bentScene` with the keyboard at rest: the same notes, so the same note events, and nothing else. */
export const bentStillScene = (): SceneRun => bentScene(false)

/** The unison scene's lanes (I3b step 6): spread, so every voice sums its lanes into two channels on the balance curve. */
export const UNISON_LANES = 4

/** How often the unison scene sets its voices from outside: a cycle of this many blocks. */
export const UNISON_SET_CYCLE = 16

/**
 * The flagship voice in unison (ADR-0007 rule 3, I3b step 6): `UNISON_LANES` lanes, spread, a held chord and a clip note every beat,
 * the clip's notes those of `bentScene`, so its note events are the same: every lane's stage run, each with its own facts and its own
 * random value, the lanes summed per voice into a stereo sum, the shared stage widened behind it. Probed after the wired inputs, so
 * every earlier row keeps its place; it must read the note events' bytes (*bent-still*'s) and nothing beyond.
 *
 * `live` (*unison-sets*, probed after it) also sets the voices from outside (`track/setVoices`, the same three objects every cycle of
 * `UNISON_SET_CYCLE` blocks): the detune, the spread (on one side of 0) and the blend at block 0, again at block 2 while the gains
 * still ramp, and at block 8 once they have arrived, so the live set (`Lanes.configure`) and the gains' ramp (`addRamped`) run. A set
 * is rare, a path that runs unoptimised (ADR-0005 rule 1's caveat), so the row reads the note events and what the sets box.
 */
export const unisonScene = (live = false): SceneRun => {
  const base = emptyBase()
  const notes = [0, 1, 2, 3].map((beat) => ({ ...createNote(60 + 2 * beat, beat, 0.5, 0.8), id: `unison-${beat}` }))
  const clip = { ...createClip('unison', SESSION_LOOP_BEATS, notes), id: 'unison-clip' }
  const settings = defaultVoiceSettings(8)
  const voices = { ...settings, unison: { lanes: UNISON_LANES, detune: 20, spread: 0.5, blend: 1 } }
  const sets = [
    { ...voices, unison: { ...voices.unison, detune: 35, spread: 0.8, blend: 0.6 } },
    { ...voices, unison: { ...voices.unison, detune: 10, spread: 0.3, blend: 0.9 } },
    voices,
  ].map((each): EngineCommand => ({ type: 'track/setVoices', trackId: 'unison', voices: each }))
  const at: Array<EngineCommand | undefined> = Array.from({ length: UNISON_SET_CYCLE }, (_, block) => (block === 0 ? sets[0] : block === 2 ? sets[1] : block === 8 ? sets[2] : undefined))
  const track = instrumentTrack({ id: 'unison', name: 'Unison', patch: flagshipPatch(), voices, clips: { 0: clip } }, base.sceneCount)
  return new SceneRun(live ? 'scene/unison-sets' : 'scene/unison', { ...base, tracks: [track] }, 0, [held('unison', 48), held('unison', 52), held('unison', 55)], {
    loopBeats: SESSION_LOOP_BEATS,
    ...(live ? { everyBlock: (block: number) => at[block % UNISON_SET_CYCLE] } : {}),
  })
}


/** The live-arpeggio scene's cycle: 6 beats at 120 BPM, a whole number of blocks (1 125), so the arpeggio's grid and the presses repeat. */
const LIVE_LOOP_BEATS = 6

/**
 * Live notes through an arpeggiator and an echo (I4a step 6): a keyboard's commands on a cycle of `LIVE_LOOP_BEATS` (the objects made
 * once, as a keyboard's would be made outside the engine): a chord pressed, the pedal down, the chord's keys up (the pedal holds them),
 * the pedal up (they are released), a second chord pressed and released. Every note is a live note with a numbered source and press
 * (I4a decision 17), stepped by the arpeggiator in 16ths and repeated by the echo, the repeats waiting in its pending list and released
 * as the clock reaches them: the arpeggiator's held chord, its steps' identities, the echo's repeats and the keyboard's held keys and
 * pedal, all in a window. Note events are rows of reused lists (I4a decision 16), so it must read 0. Probed after everything, so every
 * earlier row keeps its place. `pressing` false (*live-arp-held*, probed after it) holds the first chord from before the start and
 * sends nothing in a window: the same arpeggio and echo of live notes, without the commands.
 */
export const liveArpScene = (pressing = true): SceneRun => {
  const base = emptyBase()
  const notes = patchOf(
    [
      { id: 'clip', type: 'clipNotes' },
      { id: 'arp', type: 'arpeggiator', params: { rate: 2, gate: 0.5 } },
      { id: 'echo', type: 'echo', params: { time: 0, repeats: 2, decay: 0.6 } },
      { id: 'out', type: 'noteOut' },
    ],
    ['clip.out>arp.in', 'arp.out>echo.in', 'echo.out>out.in'],
    { prefix: 'live_n_' },
  )
  const track = instrumentTrack({ id: 'live', name: 'Live', patch: plainPatch('live_'), notes, voices: 8, clips: {} }, base.sceneCount)
  const key = (noteId: string) => ({ sourceId: 'keys', channel: 0, noteId })
  const press = (noteId: string, pitch: number): EngineCommand => ({ type: 'track/noteOn', trackId: 'live', note: key(noteId), pitch, velocity: 0.8 })
  const lift = (noteId: string): EngineCommand => ({ type: 'track/noteOff', trackId: 'live', note: key(noteId) })
  const pedal = (down: boolean): EngineCommand => ({ type: 'notes/sustain', sourceId: 'keys', channel: 0, down })
  const cycle = Math.round((LIVE_LOOP_BEATS * 60 * SAMPLE_RATE) / (120 * BLOCK_SIZE))
  const at: Array<readonly EngineCommand[] | undefined> = Array.from({ length: cycle }, () => undefined)
  at[0] = [press('c', 48), press('e', 52), press('g', 55)]
  at[280] = [pedal(true)]
  at[300] = [lift('c'), lift('e'), lift('g')]
  at[450] = [pedal(false)]
  at[600] = [press('d', 50), press('f', 53), press('a', 57), press('c2', 60)]
  at[900] = [lift('a'), lift('d'), lift('c2'), lift('f')]
  if (!pressing) return new SceneRun('scene/live-arp-held', { ...base, tracks: [track] }, 0, at[0], { loopBeats: LIVE_LOOP_BEATS })
  return new SceneRun('scene/live-arp', { ...base, tracks: [track] }, 0, [], {
    loopBeats: LIVE_LOOP_BEATS,
    everyBlock: (block) => at[block % cycle],
  })
}

/** The switch scene's cycle in blocks: each switched node goes off at one block of it and on again 20 blocks later. */
export const SWITCH_CYCLE = 40

/**
 * Switching nodes off and on (I4b step 2): a held chord on a voice whose filter, whose LFO (bound to a pan's position, routed into the
 * filter's cutoff) and whose insert graph's delay are each switched every 20 blocks by `track/setParam`, the same command objects every
 * cycle of `SWITCH_CYCLE` blocks: the reads at a block's end, the fades of the outputs and of a delay's and a filter's inputs, the skip
 * of a node that is off, a binding that holds and a route that falls to its base, the wake (a filter reset after its tail, a delay
 * resuming), in every voice copy and in an insert graph. Probed after everything, so every earlier row keeps its place.
 *
 * With `bypass` (I4b step 3, `scene/switch-bypass`, after it): the filter, the pan and the delay set to bypass, the pan switched too
 * (its mono input into its stereo output through the downmix table), and a compressor and a node with 64 frames of latency
 * (`latent-node.ts`, which the files that build this scene add to the registry) before the delay, set to bypass and switched: the
 * crossfades into and out of bypass (the delay's and the filter's outputs first, then their inputs), the pairs passed while off, the
 * compressor's `gr` silent, the latency line fed and passed; the LFO, with no pairs, is off as before.
 */
export const switchScene = (bypass = false): SceneRun => {
  const base = emptyBase()
  const bypassed = (patch: Patch, ids: readonly string[]): Patch => (bypass ? { ...patch, nodes: patch.nodes.map((node) => (ids.includes(node.id) ? { ...node, whenInactive: 'bypass' as const } : node)) } : patch)
  const patch = bypassed(
    patchOf(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
        { id: 'filt', type: 'filter', params: { cutoff: 1200, res: 0.75 } },
        { id: 'lfo', type: 'lfo', params: { rate: 3 } },
        { id: 'pan', type: 'pan' },
        { id: 'amp', type: 'gain', params: { gain: 0.15 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>filt.in', 'filt.out>pan.in', 'pan.out>amp.in', 'amp.out>out.in', 'lfo.out>pan.param:pan', 'lfo.uni>filt.param:cutoff@0.2'],
      { prefix: 'switch_' },
    ),
    ['switch_filt', 'switch_pan'],
  )
  const fx = bypassed(
    bypass
      ? patchOf(
          [
            { id: 'in', type: 'trackIn' },
            { id: 'comp', type: 'compressor', params: { threshold: -30 } },
            { id: 'late', type: LATENT_TYPE },
            { id: 'echo', type: 'delay', params: { time: 0.1, feedback: 0.3, mix: 0.3 } },
            { id: 'out', type: 'trackOut' },
          ],
          ['in.out>comp.in', 'comp.out>late.in', 'late.out>echo.in', 'echo.out>out.in'],
          { prefix: 'switch_fx_' },
        )
      : patchOf(
          [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.1, feedback: 0.3, mix: 0.3 } }, { id: 'out', type: 'trackOut' }],
          ['in.out>echo.in', 'echo.out>out.in'],
          { prefix: 'switch_fx_' },
        ),
    ['switch_fx_echo', 'switch_fx_comp', 'switch_fx_late'],
  )
  const track = instrumentTrack({ id: 'switch', name: 'Switch', patch, fx, voices: 8, clips: {} }, base.sceneCount)
  const set = (graph: 'patch' | 'fx', nodeId: string, value: number): EngineCommand => ({ type: 'track/setParam', graph, trackId: 'switch', nodeId, paramId: ACTIVE_PARAM, value })
  const at: Array<EngineCommand | undefined> = Array.from({ length: SWITCH_CYCLE }, () => undefined)
  at[0] = set('patch', 'switch_filt', 0)
  at[20] = set('patch', 'switch_filt', 1)
  at[10] = set('patch', 'switch_lfo', 0)
  at[30] = set('patch', 'switch_lfo', 1)
  at[5] = set('fx', 'switch_fx_echo', 0)
  at[25] = set('fx', 'switch_fx_echo', 1)
  if (bypass) {
    at[15] = set('patch', 'switch_pan', 0)
    at[35] = set('patch', 'switch_pan', 1)
    at[12] = set('fx', 'switch_fx_comp', 0)
    at[32] = set('fx', 'switch_fx_comp', 1)
    at[13] = set('fx', 'switch_fx_late', 0)
    at[33] = set('fx', 'switch_fx_late', 1)
  }
  // The loop is the cycle (at the project's 120 BPM), so every window holds a whole number of them.
  return new SceneRun(bypass ? 'scene/switch-bypass' : 'scene/switch', { ...base, tracks: [track] }, 0, [held('switch', 48), held('switch', 52), held('switch', 55)], {
    loopBeats: (SWITCH_CYCLE * BLOCK_SIZE * 2) / SAMPLE_RATE,
    everyBlock: (block) => at[block % SWITCH_CYCLE],
  })
}

/**
 * Switching module uses (I4b step 4), after the switch scenes: a held chord on a voice of two uses, a tone (its own note's pitch into a
 * saw into a filter) switched off and on, and a shade after it (a filter into a gain, its default pair) bypassed and switched; and an
 * insert graph's use of an echo module (the 64-frame latency node into a delay, `latent-node.ts`) bypassed and switched, every 20 blocks
 * by `track/setParam` on the uses' flat ids: the boundary's fade in place, the skip of everything inside an off use (what it wrote cleared
 * once) and its wake, the pairs passed at the boundary and the latency line along the inner path, in every voice copy and in an insert graph.
 */
export const useSwitchScene = (): SceneRun => {
  const base = emptyBase()
  const module = (id: string, nodes: Parameters<typeof patchOf>[0], wires: string[], input: readonly [string, string] | null, output: readonly [string, string]): ModuleDefinition => ({
    id,
    name: id,
    patch: patchOf(nodes, wires),
    inputs: input === null ? [] : [{ id: 'in', label: 'In', inner: { node: input[0], port: input[1] } }],
    outputs: [{ id: 'out', label: 'Out', inner: { node: output[0], port: output[1] } }],
    knobs: [],
  })
  const tone = module('switch_use_tone', [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'filt', type: 'filter', params: { cutoff: 1500, res: 0.6667 } }], ['note.pitch>osc.param:pitch', 'osc.out>filt.in'], null, ['filt', 'out'])
  const shade = module('switch_use_shade', [{ id: 'filt', type: 'filter', params: { cutoff: 900 } }, { id: 'amp', type: 'gain', params: { gain: 0.8 } }], ['filt.out>amp.in'], ['filt', 'in'], ['amp', 'out'])
  const echo = module('switch_use_echo', [{ id: 'late', type: LATENT_TYPE }, { id: 'echo', type: 'delay', params: { time: 0.1, feedback: 0.3, mix: 0.3 } }], ['late.out>echo.in'], ['late', 'in'], ['echo', 'out'])
  const use = (id: string, moduleId: string, whenInactive?: 'bypass'): PatchNode => ({ id, type: 'module', moduleId, x: 0, y: 0, params: {}, ...(whenInactive ? { whenInactive } : {}) })
  const plain = patchOf([{ id: 'amp', type: 'gain', params: { gain: 0.15 } }, { id: 'out', type: 'output' }], ['amp.out>out.in'], { prefix: 'switch_use_' })
  const patch: Patch = {
    nodes: [...plain.nodes, use('switch_use_t', tone.id), use('switch_use_s', shade.id, 'bypass')],
    connections: [
      ...plain.connections,
      { id: 'switch_use_w1', from: { node: 'switch_use_t', port: 'out' }, to: { node: 'switch_use_s', port: 'in' } },
      { id: 'switch_use_w2', from: { node: 'switch_use_s', port: 'out' }, to: { node: 'switch_use_amp', port: 'in' } },
    ],
  }
  const fxPlain = patchOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], [], { prefix: 'switch_use_fx_' })
  const fx: Patch = {
    nodes: [...fxPlain.nodes, use('switch_use_fx_e', echo.id, 'bypass')],
    connections: [
      { id: 'switch_use_fx_w1', from: { node: 'switch_use_fx_in', port: 'out' }, to: { node: 'switch_use_fx_e', port: 'in' } },
      { id: 'switch_use_fx_w2', from: { node: 'switch_use_fx_e', port: 'out' }, to: { node: 'switch_use_fx_out', port: 'in' } },
    ],
  }
  const track = instrumentTrack({ id: 'switchUse', name: 'Switch use', patch, fx, voices: 8, clips: {} }, base.sceneCount)
  const set = (graph: 'patch' | 'fx', nodeId: string, value: number): EngineCommand => ({ type: 'track/setParam', graph, trackId: 'switchUse', nodeId, paramId: ACTIVE_PARAM, value })
  const at: Array<EngineCommand | undefined> = Array.from({ length: SWITCH_CYCLE }, () => undefined)
  at[0] = set('patch', 'switch_use_t', 0)
  at[20] = set('patch', 'switch_use_t', 1)
  at[10] = set('patch', 'switch_use_s', 0)
  at[30] = set('patch', 'switch_use_s', 1)
  at[5] = set('fx', 'switch_use_fx_e', 0)
  at[25] = set('fx', 'switch_use_fx_e', 1)
  return new SceneRun('scene/switch-use', { ...base, modules: [tone, shade, echo], tracks: [track] }, 0, [held('switchUse', 48), held('switchUse', 52), held('switchUse', 55)], {
    loopBeats: (SWITCH_CYCLE * BLOCK_SIZE * 2) / SAMPLE_RATE,
    everyBlock: (block) => at[block % SWITCH_CYCLE],
  })
}

/**
 * Dormancy (I4b step 6), after the switch scenes: the paths they leave out. A clip note every beat at velocities that alternate between two
 * layers (an oscillator into a filter each, both switched by a compare on the note's velocity, an LFO moving each filter's cutoff with no
 * switch of its own), on a voice of two unison lanes over a held chord: a note-on whose voice starts from silence walks at its first block's
 * end (its switches are bound, `RESTLESS`), the other layer's LFO dormant from the second block; a voice reused after its last note had
 * parts dormant (`restartDormancy`). An unwired LFO in the voice (not heard: skipped from its creation). And an insert graph where a reverb
 * fed by the track is read only by a gain switched every 25 blocks (`DORMANCY_CYCLE`): the reverb stops at once and wakes reset, its input
 * in over the wake fade (`suspend.ts`'s `WAKING`), the gain's own fades walk where they begin and end; and a filter after an oscillator switched every 25
 * blocks, which stops by silence at its turn once its tail has passed (no walk) and wakes at its turn when the oscillator comes on.
 * Probed after everything, so every earlier row keeps its place.
 */
/** The dormancy scene's switch cycle, in blocks: a whole number of them in the scene's loop (4 beats at 120 BPM, 750 blocks). */
export const DORMANCY_CYCLE = 50

export const dormancyScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'cA', type: 'compare' },
      { id: 'cB', type: 'compare', params: { a: 0.5 } },
      { id: 'oscA', type: 'oscillator', params: { waveform: 1 } },
      { id: 'oscB', type: 'oscillator', params: { waveform: 2 } },
      { id: 'fA', type: 'filter', params: { cutoff: 1500 } },
      { id: 'fB', type: 'filter', params: { cutoff: 900 } },
      { id: 'lA', type: 'lfo', params: { rate: 3 } },
      { id: 'lB', type: 'lfo', params: { rate: 5 } },
      { id: 'loose', type: 'lfo' },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.1, sustain: 0.7, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.velocity>cA.a', 'note.velocity>cB.param:b', 'note.pitch>oscA.param:pitch', 'note.pitch>oscB.param:pitch', 'oscA.out>fA.in', 'oscB.out>fB.in',
      'fA.out>amp.in', 'fB.out>amp.in', 'lA.out>fA.param:cutoff@0.1', 'lB.out>fB.param:cutoff@0.1', 'cA.out>oscA.param:active', 'cA.out>fA.param:active',
      'cB.out>oscB.param:active', 'cB.out>fB.param:active', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in',
    ],
    { prefix: 'dormancy_' },
  )
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'rev', type: 'reverb' },
      { id: 'g', type: 'gain', params: { gain: 0.3 } },
      { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } },
      { id: 'f', type: 'filter', params: { cutoff: 300, res: 0.875 } },
      { id: 'fg', type: 'gain', params: { gain: 0.05 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>out.in', 'in.out>rev.in', 'rev.out>g.in', 'g.out>out.in', 'osc.out>f.in', 'f.out>fg.in', 'fg.out>out.in'],
    { prefix: 'dormancy_fx_' },
  )
  const notes = [0, 1, 2, 3].map((beat) => ({ ...createNote(60 + 2 * beat, beat, 0.5, beat % 2 === 0 ? 0.8 : 0.3), id: `dormancy-${beat}` }))
  const clip = { ...createClip('dormancy', SESSION_LOOP_BEATS, notes), id: 'dormancy-clip' }
  const voices = { ...defaultVoiceSettings(8), unison: { lanes: 2, detune: 12, spread: 0.5, blend: 1 } }
  const track = instrumentTrack({ id: 'dormancy', name: 'Dormancy', patch, fx, voices, clips: { 0: clip } }, base.sceneCount)
  const set = (nodeId: string, value: number): EngineCommand => ({ type: 'track/setParam', graph: 'fx', trackId: 'dormancy', nodeId, paramId: ACTIVE_PARAM, value })
  const at: Array<EngineCommand | undefined> = Array.from({ length: DORMANCY_CYCLE }, () => undefined)
  at[0] = set('dormancy_fx_g', 0)
  at[25] = set('dormancy_fx_g', 1)
  at[12] = set('dormancy_fx_osc', 0)
  at[37] = set('dormancy_fx_osc', 1)
  return new SceneRun('scene/dormancy', { ...base, tracks: [track] }, 0, [held('dormancy', 48), held('dormancy', 52)], {
    loopBeats: SESSION_LOOP_BEATS,
    everyBlock: (block) => at[block % DORMANCY_CYCLE],
  })
}

/**
 * The routing scene's cycle, in blocks: a whole number of them in the scene's loop (4 beats at 120 BPM, 750 blocks), each half longer
 * than the 50 ms a choice must hold (19 blocks) and the tail of what it leaves.
 */
export const ROUTING_CYCLE = 150

/**
 * The routing nodes (I4b step 8): an instrument whose two velocity layers (an oscillator into a filter each) an audio selector bound to
 * the note's velocity chooses, on a voice of two unison lanes, its notes at 0.8 and 0.3 by turns (each voice runs only its layer from
 * its second block; a voice's start resets the selector and walks at its first block's end); and an insert graph with an audio router
 * moved between a reverb's path and a filter's every 75 blocks (half a `ROUTING_CYCLE`: what it leaves stops by silence once its tail has
 * passed, what it goes to wakes), an audio switch before a delay turned off and on, a crossfader moved between its ends (the other
 * branch, an oscillator, dormant at each end), and an audio selector whose index a 30 Hz square LFO moves (faster than 50 ms: every branch
 * runs, a fade every few blocks). The probe's last row, so every earlier row keeps its place.
 */
export const routingScene = (): SceneRun => {
  const base = emptyBase()
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'oscA', type: 'oscillator', params: { waveform: 1 } },
      { id: 'oscB', type: 'oscillator', params: { waveform: 2 } },
      { id: 'fA', type: 'filter', params: { cutoff: 1500 } },
      { id: 'fB', type: 'filter', params: { cutoff: 900 } },
      { id: 'sel', type: 'audioSelector' },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.1, sustain: 0.7, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    [
      'note.velocity>sel.param:index', 'note.pitch>oscA.param:pitch', 'note.pitch>oscB.param:pitch', 'oscA.out>fA.in', 'oscB.out>fB.in', 'fA.out>sel.in', 'fB.out>sel.in2',
      'sel.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in',
    ],
    { prefix: 'routing_' },
  )
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'r', type: 'audioRouter' },
      { id: 'rev', type: 'reverb' },
      { id: 'f', type: 'filter', params: { cutoff: 2000 } },
      { id: 'sw', type: 'audioSwitch' },
      { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0.2, mix: 0.5 } },
      { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } },
      { id: 'x', type: 'crossfader', params: { position: 0 } },
      { id: 'l', type: 'lfo', params: { shape: 3, rate: 30, depth: 1 } },
      { id: 'g1', type: 'gain', params: { gain: 0.5 } },
      { id: 'g2', type: 'gain', params: { gain: 0.25 } },
      { id: 'pick', type: 'audioSelector' },
      { id: 'out', type: 'trackOut' },
    ],
    [
      'in.out>r.in', 'r.out>rev.in', 'r.out2>f.in', 'rev.out>out.in', 'f.out>out.in', 'in.out>sw.in', 'sw.out>d.in', 'd.out>out.in',
      'in.out>x.in', 'osc.out>x.in2', 'x.out>out.in', 'in.out>g1.in', 'in.out>g2.in', 'g1.out>pick.in', 'g2.out>pick.in2', 'l.out>pick.param:index', 'pick.out>out.in',
    ],
    { prefix: 'routing_fx_' },
  )
  const notes = [0, 1, 2, 3].map((beat) => ({ ...createNote(60 + 2 * beat, beat, 0.5, beat % 2 === 0 ? 0.8 : 0.3), id: `routing-${beat}` }))
  const clip = { ...createClip('routing', SESSION_LOOP_BEATS, notes), id: 'routing-clip' }
  const voices = { ...defaultVoiceSettings(8), unison: { lanes: 2, detune: 12, spread: 0.5, blend: 1 } }
  const track = instrumentTrack({ id: 'routing', name: 'Routing', patch, fx, voices, clips: { 0: clip } }, base.sceneCount)
  const set = (nodeId: string, paramId: string, value: number): EngineCommand => ({ type: 'track/setParam', graph: 'fx', trackId: 'routing', nodeId, paramId, value })
  const at: Array<EngineCommand | undefined> = Array.from({ length: ROUTING_CYCLE }, () => undefined)
  at[0] = set('routing_fx_r', 'index', 1)
  at[75] = set('routing_fx_r', 'index', 0)
  at[30] = set('routing_fx_sw', 'on', 0)
  at[105] = set('routing_fx_sw', 'on', 1)
  at[10] = set('routing_fx_x', 'position', 1)
  at[85] = set('routing_fx_x', 'position', 0)
  return new SceneRun('scene/routing', { ...base, tracks: [track] }, 0, [held('routing', 48), held('routing', 52)], {
    loopBeats: SESSION_LOOP_BEATS,
    everyBlock: (block) => at[block % ROUTING_CYCLE],
  })
}

/** The routing nodes' types (I4b step 8): their node rows are probed last, after every scene, so every earlier row keeps its place. */
const ROUTING_TYPES: ReadonlySet<string> = new Set(nodeDefinitions.filter((definition) => definition.routing === true).map((definition) => definition.type))
/** A case of a routing node: its id is `node/<type>…`. */
export const isRoutingCase = (nodeCase: { readonly id: string }): boolean => ROUTING_TYPES.has(nodeCase.id.split('/')[1] ?? '')

/** The sleep scenes' loop in beats (4 s at 120 BPM, 1500 blocks): a note at its start, then silence for the rest of it. */
export const SLEEP_LOOP_BEATS = 8
/** The blocks of the sleep scenes' loop in which `scene/sleep-knob` turns the return's reverb: while it counts its tail. */
export const SLEEP_KNOB_FROM = 200
export const SLEEP_KNOB_TO = 440

/**
 * Sleep (I4b step 7, ADR-0008 rule 9), after the dormancy scene: a pluck every two bars (a clip note at the loop's start, a short
 * envelope), its track's insert an echo (a delay: its gap and its feedback tail) and a gain an LFO routes (and, in `scene/sleep`, a
 * filter whose cutoff the LFO routes: awake under the quiet input, counting, its tail not declared each block), sent to a return whose graph
 * is a reverb (a short room, its mix bound to a knob) into a gain. Between the notes every one of them stops: the entry scans each
 * block, the silent counts and the tails from the held values, the stops (what each wrote cleared; the knob and the LFO behind them
 * run on, read still by the parts stopped by silence, ADR-0008 rule 7, so no walk), and at the next note the wakes at each node's turn
 * (reset), in an insert graph, a return and the instrument's shared stage. The return sleeps and wakes every loop.
 *
 * With `knob` (`scene/sleep-knob`, after it): the return's reverb's size set every fourth block of `SLEEP_KNOB_FROM` to `SLEEP_KNOB_TO`
 * of the loop, while the reverb counts its tail, the same command objects every loop: each set ramps over 10 ms, so its tail is worked
 * out again after each of those blocks (the declaration, which makes nothing; the number it returns is a heap number unless the call
 * is inlined, 16 bytes a call per instance: ADR-0005 rule 1's derive after a set).
 */
export const sleepScene = (knob = false): SceneRun => {
  const base = emptyBase()
  const prefix = knob ? 'sleepk_' : 'sleep_'
  const id = knob ? 'sleepKnob' : 'sleep'
  const patch = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.08, sustain: 0, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'tone', type: 'filter', params: { cutoff: 2000 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>tone.in', 'tone.out>out.in'],
    { prefix },
  )
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'echo', type: 'delay', params: { time: 0.12, feedback: 0.3, mix: 0.4 } },
      { id: 'lfo', type: 'lfo', params: { rate: 3 } },
      { id: 'trem', type: 'gain', params: { gain: 0.8 } },
      // `scene/sleep` only: a filter whose cutoff the LFO routes, which stays awake under the quiet input and counts (a table moves every
      // block), its tail never declared again while it does.
      ...(knob ? [] : [{ id: 'shade', type: 'filter', params: { cutoff: 3000, res: 0.75 } }]),
      { id: 'out', type: 'trackOut' },
    ],
    knob ? ['in.out>echo.in', 'echo.out>trem.in', 'trem.out>out.in', 'lfo.uni>trem.cv'] : ['in.out>echo.in', 'echo.out>trem.in', 'trem.out>shade.in', 'shade.out>out.in', 'lfo.uni>trem.cv', 'lfo.out>shade.param:cutoff@0.2'],
    { prefix: `${prefix}fx_` },
  )
  const hall = patchOf(
    [
      { id: 'in', type: 'returnIn' },
      { id: 'wet', type: 'control', params: { value: 1 } },
      { id: 'rev', type: 'reverb', params: { size: 0, mix: 1 } },
      { id: 'level', type: 'gain', params: { gain: 0.7 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>rev.in', 'wet.out>rev.param:mix', 'rev.out>level.in', 'level.out>out.in'],
    { prefix: `${prefix}ret_` },
  )
  const clip = { ...createClip(id, SLEEP_LOOP_BEATS, [{ ...createNote(57, 0, 0.25, 0.8), id: `${id}-note` }]), id: `${id}-clip` }
  const track = { ...instrumentTrack({ id, name: 'Sleep', patch, fx, voices: 4, sends: { [`${id}Ret`]: 0.5 }, clips: { 0: clip } }, base.sceneCount) }
  const ret = returnOf({ id: `${id}Ret`, name: 'Return', fx: hall })
  const blocks = (SLEEP_LOOP_BEATS * 60 * SAMPLE_RATE) / (120 * BLOCK_SIZE)
  const sets: Array<EngineCommand | undefined> = Array.from({ length: blocks }, () => undefined)
  if (knob) {
    for (let block = SLEEP_KNOB_FROM; block < SLEEP_KNOB_TO; block += 4) {
      sets[block] = { type: 'track/setParam', graph: 'fx', trackId: `${id}Ret`, nodeId: `${prefix}ret_rev`, paramId: 'size', value: ((block - SLEEP_KNOB_FROM) / 4) % 2 === 0 ? 0.25 : 0.05 }
    }
  }
  return new SceneRun(knob ? 'scene/sleep-knob' : 'scene/sleep', { ...base, tracks: [track, ret] }, 0, [], {
    loopBeats: SLEEP_LOOP_BEATS,
    ...(knob ? { everyBlock: (block: number) => sets[block % blocks] } : {}),
  })
}

/** The power scene's owner: the track whose parts' power states the engine reports. */
export const POWER_OWNER = 'power'

/**
 * The per-node power states in the status (I4b step 9, decision 24), after the routing scene: a watched instrument (`engine/watchParams`)
 * whose engine reads its effective values and its parts' power states after every block, more often than the worklet's 30 a second
 * (`Engine.power()`, the status's `power` part). A pluck every two bars, as the sleep scenes play it, on a patch with a filter stored off
 * (`power_mute`), an LFO whose only reader is that filter's cutoff (a dormant branch), an oscillator wired to nothing (not heard) and a
 * module use stored off and bypassed (a filter into a gain) in the voice stage; its insert graph an echo into a reverb, which sleep once
 * the note's tail has passed. So the report reads every code: the voice stage's from the newest voice and every sounding copy while the
 * note sounds, idle after; the uses' switches; the insert's sleeping and running parts. The report is the same record every block and
 * its codes are written in place: no allocation between revisions in principle (the keys are worked out again only when the owner or a graph changes,
 * `engine/power.test.ts`), but the scene reads 1.64 B a block, as `scene/power-unread` does (its sites are the scene's own note, in `runStage` and
 * `freshSwitches`), both accepted. Without `reads` (`scene/power-unread`, after it): the same scene, watched and never read, what the scene's
 * notes and parts allocate without the report.
 */
export const powerScene = (reads = true): SceneRun => {
  const base = emptyBase()
  const shade: ModuleDefinition = {
    id: 'power_shade',
    name: 'power_shade',
    patch: patchOf([{ id: 'filt', type: 'filter', params: { cutoff: 900 } }, { id: 'amp', type: 'gain', params: { gain: 0.8 } }], ['filt.out>amp.in']),
    inputs: [{ id: 'in', label: 'In', inner: { node: 'filt', port: 'in' } }],
    outputs: [{ id: 'out', label: 'Out', inner: { node: 'amp', port: 'out' } }],
    knobs: [],
  }
  const plain = patchOf(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
      { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.08, sustain: 0, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'tone', type: 'filter', params: { cutoff: 2000 } },
      { id: 'mute', type: 'filter', params: { cutoff: 1200, [ACTIVE_PARAM]: 0 } },
      { id: 'wob', type: 'lfo', params: { rate: 2 } },
      { id: 'lone', type: 'oscillator' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'tone.out>out.in', 'amp.out>mute.in', 'mute.out>out.in', 'wob.out>mute.param:cutoff@0.2'],
    { prefix: 'power_' },
  )
  const patch: Patch = {
    nodes: [...plain.nodes, { id: 'power_s', type: 'module', moduleId: shade.id, x: 0, y: 0, params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' }],
    connections: [
      ...plain.connections,
      { id: 'power_w1', from: { node: 'power_amp', port: 'out' }, to: { node: 'power_s', port: 'in' } },
      { id: 'power_w2', from: { node: 'power_s', port: 'out' }, to: { node: 'power_tone', port: 'in' } },
    ],
  }
  const fx = patchOf(
    [
      { id: 'in', type: 'trackIn' },
      { id: 'echo', type: 'delay', params: { time: 0.12, feedback: 0.3, mix: 0.4 } },
      { id: 'rev', type: 'reverb', params: { size: 0, mix: 0.5 } },
      { id: 'out', type: 'trackOut' },
    ],
    ['in.out>echo.in', 'echo.out>rev.in', 'rev.out>out.in'],
    { prefix: 'power_fx_' },
  )
  const clip = { ...createClip(POWER_OWNER, SLEEP_LOOP_BEATS, [{ ...createNote(57, 0, 0.25, 0.8), id: 'power-note' }]), id: 'power-clip' }
  const track = instrumentTrack({ id: POWER_OWNER, name: 'Power', patch, fx, voices: 4, clips: { 0: clip } }, base.sceneCount)
  const watch: EngineCommand = { type: 'engine/watchParams', owner: POWER_OWNER }
  return new SceneRun(reads ? 'scene/power' : 'scene/power-unread', { ...base, modules: [shade], tracks: [track] }, 0, [watch], {
    loopBeats: SLEEP_LOOP_BEATS,
    ...(reads
      ? {
          afterBlock: (engine: Engine) => {
            engine.effective()
            engine.power()
          },
        }
      : {}),
  })
}

const SCENE_NOTE =
  "collectionsPerSecond depends on how far V8's young generation has grown (it read 17 a second for Drop in one build of this harness and 9 in the next, with the same bytes), so compare bytes per block. A trial is a whole number of the scene's loop (blocksPerTrial), so every window sees all of it wherever it starts."

/**
 * Three trials of a scene in steady state: a trial is a whole number of the scene's loop (`SceneRun.trialBlocks`), after
 * `SCENE_WARM_UP_BLOCKS` and the settling windows (two windows in a row agree, as for a node).
 */
export const measureSceneAllocation = async (target: SceneRun): Promise<AllocRow> => {
  const blocks = target.trialBlocks
  target.run(target.warmUpBlocks)
  const replay: Replay = () => {
    const fork = target.forkAt(target.position - blocks)
    return (replayed) => fork.run(replayed)
  }
  const run = (count: number): void => target.run(count)
  const warmUp = await settle(run, blocks, replay, target.warmUpBlocks)
  const windows: Window[] = []
  for (let trial = 0; trial < ALLOC_TRIALS; trial++) windows.push(await measureWindow(run, blocks, replay))
  return allocRow(`alloc/${target.id}`, windows, warmUp, SCENE_NOTE)
}

/**
 * The largest difference, over every sample of both channels, between a scene's trial windows and the same windows rendered by
 * a fork advanced to each window's first block. The chunked pass of `measureWindow` relies on it being exactly 0.
 * The windows are the row's: `from` is the row's `warmUpBlocks` (the blocks before its first trial, settling windows included,
 * each of which advances the scene by exactly its length because it is replayed on a fork), and the trials follow, each `trialBlocks` long.
 */
export const forkDifference = (scene: SceneRun, from: number): number => {
  scene.run(from)
  let largest = 0
  for (let trial = 0; trial < ALLOC_TRIALS; trial++) {
    const start = scene.position
    const original = scene.record(scene.trialBlocks)
    const copy = scene.forkAt(start).record(scene.trialBlocks)
    for (let i = 0; i < original.length; i++) largest = Math.max(largest, Math.abs((original[i] as number) - (copy[i] as number)))
  }
  return largest
}

// ---- The nodes

/** A node row carries what the CPU row of the same node does about its inputs. */
export interface AllocNodeRow extends AllocRow {
  readonly type: string
  readonly stereo: boolean
  /** A case run wider than stereo (`wideCases`): its channels. */
  readonly channels?: number
  readonly inputs: Readonly<Record<string, string>>
  readonly needsEngine: boolean
  readonly indicator: boolean
}

/** What the node rows measure: a node case, a node under curves, or a graph run like one (`downmixGraphCase`, `liftedGraphCase`, `stereoVoiceCase`). */
export type ProbeCase = Pick<NodeCase, 'id' | 'row' | 'run'>

/**
 * A graph run through the plan and the executor where a wider signal reaches narrower inputs (ADR-0006 rule 3, I3a step 2): a
 * *Pan*'s stereo output into a *Reverb* (a `mono` node) alone and beside the mono *Track in* (a sum through the table, then an
 * add), into an *Abs* in block mode (its sum's last frame through the table), and into a lifted *Filter* read in place. Noise
 * reaches the *Track in*. No shipped graph has such a wire yet; the row checks the executor's downmix path stays free of garbage.
 */
export const downmixGraphCase = (): ProbeCase => {
  // Written out: the DSL refuses a stereo output into a mono input, as the patcher does until I3a step 3.
  const node = (id: string, type: string, extra: Partial<Patch['nodes'][number]> = {}) => ({ id, type, x: 0, y: 0, params: {}, ...extra })
  const wires = ['in.out>p.in', 'p.out>v.in', 'p.out>w.in', 'in.out>w.in', 'p.out>a.in', 'a.out>q.param:pan', 'in.out>q.in', 'p.out>f.in', 'v.out>out.in', 'w.out>out.in', 'q.out>out.in', 'f.out>out.in']
  const patch: Patch = {
    nodes: [
      node('in', 'trackIn'), node('p', 'pan', { params: { pan: 0.3 } }), node('v', 'reverb'), node('w', 'reverb'), node('a', 'abs'), node('q', 'pan'),
      node('f', 'filter', { channels: 2 }), node('out', 'trackOut'),
    ],
    connections: wires.map((wire, at) => {
      const [from = '', to = ''] = wire.split('>')
      const split = (end: string) => ({ node: end.slice(0, end.indexOf('.')), port: end.slice(end.indexOf('.') + 1) })
      return { id: `w${at}`, from: split(from), to: split(to) }
    }),
  }
  const graph = fxGraphFromPatch(patch, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
  const ring = ringFor('noise', BLOCK_SIZE, 7)
  const input: Float32Array[] = [ring[0] as Float32Array]
  let slot = 0
  return {
    id: 'graph/downmix',
    row: { type: 'graph', stereo: true, inputs: { in: 'noise -12 dBFS' }, needsEngine: false, indicator: false },
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) {
        input[0] = ring[slot] as Float32Array
        graph.process(input, BLOCK_SIZE)
        slot = slot === RING_BLOCKS - 1 ? 0 : slot + 1
      }
    },
  }
}

/** The channels `liftedGraphCase` runs at. */
const LIFTED_CHANNELS = 4

/**
 * A node of `liftedGraphCase`'s plan, written out: `instances` setups, each with its `channel` and that channel as its voice salt
 * (only a seeded source reads it, so the *Noise* instances make four different noises), parameters at their defaults, no tables.
 */
const handNode = (id: string, type: string, instances: number, inputs: number[], outputs: number[], sums: PlanSum[] = []): PlanNode => {
  const definition = requireNodeDefinition(type)
  const structural = Float64Array.from(definition.params, (spec) => (spec.structural === true ? spec.default : 0))
  return {
    id,
    type,
    lifted: instances > 1,
    setups: Array.from({ length: instances }, (_, channel) => ({ sampleRate: SAMPLE_RATE, structural, channels: 1, layout: 'mono' as const, channel, quality: 'normal' as const, voiceSalt: channel, lane: 0 })),
    inputs,
    outputs,
    read: outputs.map(() => 1),
    sums,
    tables: [],
    values: definition.params.map((spec) => spec.default),
    latched: definition.params.map(() => 0),
    smoothMs: definition.params.map(() => 0),
    automation: definition.params.map(() => -1),
    sink: definition.sink === true ? (inputs[0] ?? -1) : -1,
    blockMode: false,
    // Never installed over another plan: what reaches it is not compared.
    wiring: [],
    heard: true,
  }
}

/**
 * A graph through the plan executor at four channels (I3a step 2). No registered type makes four channels, so the plan is
 * written by hand: it follows `compileGraphPlan`'s node shapes and sums, but *Noise* (a `mono` node) runs as four instances,
 * one per channel's view and each with its own salt, there are no automation buffers, and the buffers are in another order.
 * The four-channel noise goes into a lifted *Filter* (an LFO into its one-channel `cutoff`, shared by the four), *Delay* and
 * *Gain* (the LFO's unipolar output into its `cv`); the gain's four channels then reach a *Reverb* (four into one through the
 * table's taps, alone), an *Abs* (four into one beside the mono LFO) and a *Track out* (four into two beside the LFO). Every sum
 * takes the taps, not the average. `stage` and `gain` (the gain's four channels) are for the harness's own test.
 */
export const liftedGraphCase = (): ProbeCase & { readonly stage: PlanStage; readonly gain: readonly Float32Array[] } => {
  const n = LIFTED_CHANNELS
  const table = new BufferTable()
  const source = table.add('graph', n), lfo = table.add('graph', 1), uni = table.add('graph', 1)
  const filtered = table.add('graph', n), delayed = table.add('graph', n), gained = table.add('graph', n)
  const reverbIn = table.add('graph', 1), reverbOut = table.add('graph', 1), absIn = table.add('graph', 1), absOut = table.add('graph', 1), outIn = table.add('graph', 2)
  const toMono = downmixMatrix(layoutOf(n), 'mono')
  const toStereo = downmixMatrix(layoutOf(n), 'stereo')
  const stage: PlanStage = {
    nodes: [
      handNode('n', 'noise', n, [], [source]),
      handNode('l', 'lfo', 1, [-1], [lfo, uni]),
      handNode('f', 'filter', n, [source, lfo], [filtered]),
      handNode('d', 'delay', n, [filtered], [delayed]),
      handNode('g', 'gain', n, [delayed, uni], [gained]),
      handNode('v', 'reverb', 1, [reverbIn], [reverbOut], [{ target: reverbIn, sources: [gained], downmix: [toMono] }]),
      handNode('a', 'abs', 1, [absIn], [absOut], [{ target: absIn, sources: [lfo, gained], downmix: [null, toMono] }]),
      handNode('out', 'trackOut', 1, [outIn], [], [{ target: outIn, sources: [uni, gained], downmix: [null, toStereo] }]),
    ],
  }
  const pool = new BufferPool(table.graphFrames, 0, 0)
  const running = instantiateStage(stage, table.buffers, pool, stageContext(SAMPLE_RATE, new SampleBank()))
  running.context.frames = BLOCK_SIZE
  return {
    id: 'graph/lifted-4',
    row: { type: 'graph', stereo: false, channels: n, inputs: {}, needsEngine: false, indicator: false },
    stage,
    gain: pool.channels(table.buffers[gained] as PlanBuffer),
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) runStage(running)
    },
  }
}

/** The voices `stereoVoiceCase` holds. */
const STEREO_VOICES = 4

/**
 * An instrument whose voice output is stereo (I3a step 3; the N-channel path since step 4): each voice's oscillator through a
 * *Pan*, whose two channels reach a voice-stage Output (the voice sum at two channels, each voice added per channel) and cross
 * into the shared stage by both kinds of boundary: a `sum` at two channels into a lifted *Delay* and into a shared Output, and a
 * `newest` into an *Add*'s `b`, downmixed by the table into its one channel. The delay's two channels reach the *Add*'s mono
 * input through the table too, and the mix (two channels) goes through the default insert graph, compiled for two. Four
 * voices are held through every window, so no note event lands in one; the row checks that path, which no shipped patch takes
 * yet, stays free of garbage.
 */
export const stereoVoiceCase = (): ProbeCase => {
  const patch = patchOf(
    [
      { id: 'n', type: 'note' },
      { id: 'osc', type: 'oscillator' },
      { id: 'p', type: 'pan', params: { pan: 0.4 } },
      { id: 'o', type: 'output' },
      { id: 'd', type: 'delay', params: { time: 0.2, feedback: 0.3, mix: 0.3 } },
      { id: 'a', type: 'add' },
      { id: 'out', type: 'output' },
    ],
    ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>o.in', 'p.out>d.in', 'd.out>a.a', 'p.out>a.param:b', 'd.out>out.in', 'a.out>out.in'],
  )
  const instrument = instrumentFromPatch(patch, SAMPLE_RATE, STEREO_VOICES, new SampleBank(), undefined, undefined, createNonFiniteCount())
  const graph = fxGraphFromPatch(createDefaultFxGraph(), SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount(), instrument.output.length)
  for (let voice = 0; voice < STEREO_VOICES; voice++) instrument.noteOn(48 + 7 * voice, 0.8)
  return {
    id: 'graph/stereo-voice',
    row: { type: 'graph', stereo: true, inputs: {}, needsEngine: false, indicator: false },
    run(blocks: number): void {
      for (let block = 0; block < blocks; block++) graph.process(instrument.render(BLOCK_SIZE), BLOCK_SIZE)
    },
  }
}

/**
 * The DSP kit's helpers alone (I5), each run as its cost row runs it (`cpu-kit.ts`'s `kitCases`): `alloc/kit/<name>`, measured as a
 * node row is. Each must read 0.
 */
export const kitProbeCases = (): ProbeCase[] =>
  kitCases().map((kitCase) => ({ id: kitCase.id, row: { type: 'kit', stereo: false, inputs: {}, needsEngine: false, indicator: false }, run: (blocks: number) => kitCase.run(blocks) }))

/** The blocks of `stripMuteFadeCase`'s cycle: muted at its start, unmuted at a quarter, muted at half and unmuted a block later (a fade turned round). */
export const STRIP_MUTE_CYCLE = 40

/**
 * A track's mute and its sends' fades (I5 step 13), as the engine runs them every block, alone: two strips (one into a stereo
 * destination, one into a mono one, each with a post-fader send knob and a Send node's `add` through its gate), muted and unmuted on
 * a cycle of `STRIP_MUTE_CYCLE` blocks, each change made from the same sets and lists, as the engine's mix state would hand them.
 * `alloc/strip/mute-fade`, measured as a node row is; it must read 0. The engine's own mix state, worked out again at each change,
 * allocates by design and is not in it.
 */
export const stripMuteFadeCase = (): ProbeCase => {
  const board = new AudioBoard()
  board.sync(['ret'])
  const stereo = new ChannelStrip(0.8, SAMPLE_RATE), mono = new ChannelStrip(0.8, SAMPLE_RATE)
  mono.monoDestination = true
  const strips = [stereo, mono]
  const knobs = new SendKnobs(SAMPLE_RATE)
  knobs.set({ ret: 0.5 })
  const signal = [new Float32Array(BLOCK_SIZE), new Float32Array(BLOCK_SIZE)]
  for (let i = 0; i < BLOCK_SIZE; i++) {
    ;(signal[0] as Float32Array)[i] = 0.5 * Math.sin(i * 0.05)
    ;(signal[1] as Float32Array)[i] = 0.5 * Math.cos(i * 0.05)
  }
  const left = new Float32Array(BLOCK_SIZE), right = new Float32Array(BLOCK_SIZE), down = new Float32Array(BLOCK_SIZE)
  const blocked: ReadonlySet<string> = new Set(['ret']), open: ReadonlySet<string> = new Set()
  const targets: readonly string[] = ['ret']
  for (const strip of strips) strip.setBlockedSends(open, targets)
  const quarter = STRIP_MUTE_CYCLE / 4, half = STRIP_MUTE_CYCLE / 2
  let block = 0
  const run = (blocks: number): void => {
    for (let b = 0; b < blocks; b++) {
      const at = block % STRIP_MUTE_CYCLE
      const change = at === 0 || at === quarter || at === half || at === half + 1
      const muted = at === 0 || at === half
      board.clear(BLOCK_SIZE)
      for (let s = 0; s < strips.length; s++) {
        const strip = strips[s] as ChannelStrip
        if (change) {
          strip.audible = !muted
          strip.setBlockedSends(muted ? blocked : open, targets)
        }
        strip.startBlock(BLOCK_SIZE)
        const gate = strip.sendsTo(board)
        gate.add('ret', signal, 0.7, BLOCK_SIZE)
        // The mono strip folds the stereo signal into its one channel (`monoDestination`).
        if (s === 0) strip.mixInto(left, right, 0, BLOCK_SIZE, signal)
        else strip.mixInto(down, down, 0, BLOCK_SIZE, signal)
        strip.sendAll(gate, knobs, signal, BLOCK_SIZE)
      }
      block++
    }
  }
  return { id: 'strip/mute-fade', row: { type: 'strip', stereo: true, inputs: {}, needsEngine: false, indicator: false }, run }
}

/**
 * Every case of the node harness alone, on the same non-zero inputs as the CPU rows (a node that allocates only when a
 * signal reaches it must see one). Every case first runs `MIN_WARM_UP_BLOCKS` in the order of the harness, so the call to
 * `process` has seen every type; then, in that order again, each is settled and measured: three windows of ten rings.
 * The order is fixed and the JSON lists it: the math nodes share one `process`, whose inline caches depend on which types ran
 * before (`clamp` read 3 138 bytes a block after `constant` and 3 074 without it), so a row is a figure for this order.
 * The same for the nodes under a curve (`curvedCases`), which run after the late scenes.
 */
export const measureNodeAllocations = async (cases: ReadonlyArray<ProbeCase> = nodeCases()): Promise<AllocNodeRow[]> => {
  for (const nodeCase of cases) nodeCase.run(MIN_WARM_UP_BLOCKS)
  const rows: AllocNodeRow[] = []
  for (const nodeCase of cases) {
    const run = (blocks: number): void => nodeCase.run(blocks)
    const warmUp = await settle(run, NODE_TRIAL_BLOCKS)
    const windows: Window[] = []
    for (let trial = 0; trial < ALLOC_TRIALS; trial++) windows.push(await measureWindow(run, NODE_TRIAL_BLOCKS))
    rows.push({ ...allocRow(`alloc/${nodeCase.id}`, windows, warmUp), ...nodeCase.row })
  }
  return rows
}

// ---- The sites

/** One place that allocates: where the heap profiler saw the bytes go. */
export interface Site {
  readonly bytes: number
  readonly bytesPerBlock: number
  /** `function file:line`, the allocating function first, then its callers (stack sites); only the function (function sites). */
  readonly stack: readonly string[]
}

export interface SiteReport {
  readonly target: string
  readonly blocks: number
  readonly samplingInterval: number
  /** All the bytes the profiler attributed, per block (the sum over every site, not only the top). */
  readonly bytesPerBlock: number
  /** The call stacks with the most bytes. A function called from several places is split across them. */
  readonly top: readonly Site[]
  /** The same bytes added up by the allocating function alone, whoever called it. */
  readonly topByFunction: readonly Site[]
}

interface ProfileNode {
  readonly callFrame: { readonly functionName: string; readonly url: string; readonly lineNumber: number; readonly columnNumber: number }
  readonly selfSize: number
  readonly children: readonly ProfileNode[]
}

const post = (session: inspector.Session, method: string, params?: object): Promise<unknown> =>
  new Promise((resolve, reject) => session.post(method, params, (error, result) => (error ? reject(error) : resolve(result))))

/** `file:///…/src/core/x.ts` as `src/core/x.ts`. */
const shortUrl = (url: string): string => {
  const at = Math.max(url.lastIndexOf('/src/'), url.lastIndexOf('/tests/'))
  return at >= 0 ? url.slice(at + 1) : url
}

/**
 * A profile frame names its function by the line of the code Node ran, which is not the line in the file: the native
 * runner strips the types by transforming them away (`--experimental-transform-types`), and the declarations that go
 * (interfaces, type aliases) take their lines with them (I0's `processStage` was on line 213 of compile.ts and the profile
 * said 160). Node puts the source map into each script, and the debugger lists every script it holds with its map when it is
 * enabled, so the frames are mapped back through those.
 */
class Lines {
  private readonly urls = new Map<string, string>()
  private readonly maps = new Map<string, SourceMap | null>()

  /** Takes in a `Debugger.scriptParsed` notice. */
  script(url: string, sourceMapURL: string | undefined): void {
    if (url && sourceMapURL) this.urls.set(url, sourceMapURL)
  }

  private map(url: string): SourceMap | null {
    let map = this.maps.get(url)
    if (map === undefined) {
      const data = this.urls.get(url)
      try {
        map = data?.startsWith('data:application/json;base64,') ? new SourceMap(JSON.parse(Buffer.from(data.slice(data.indexOf(',') + 1), 'base64').toString())) : null
      } catch {
        map = null
      }
      this.maps.set(url, map)
    }
    return map
  }

  /** The 1-based line in the source file of a 0-based position of the transformed code; the transformed line when there is no map. */
  of(frame: ProfileNode['callFrame']): number {
    const entry = this.map(frame.url)?.findEntry(frame.lineNumber, frame.columnNumber)
    return entry && 'originalLine' in entry && typeof entry.originalLine === 'number' ? entry.originalLine + 1 : frame.lineNumber + 1
  }
}

/**
 * Samples the allocations of `run(blocks)` with V8's sampling heap profiler and returns the `top` (`TOP_SITES`) call stacks with the
 * most bytes, and the `top` functions with the most bytes over all their stacks. The profiler is asked for the objects the
 * collector has already freed (both kinds): the default reports only what is still alive at the end, which for a render that
 * allocates garbage is nearly nothing. A site's bytes are an estimate from one sample in `SAMPLING_INTERVAL` bytes, so small
 * sites are noisy and the large ones are close.
 * The probe's own frames (the session's `post`, `sampleSites`, the promise machinery: whatever runs under no `run` frame) are left out
 * of the lists, though `bytesPerBlock` counts them (under 1 byte a block).
 * A frame's line is where its function starts, not the statement that allocated: the profile has no finer position. A native
 * frame (a builtin) has no file and is written `(native)`.
 * What is attributed to a function depends on what the optimiser inlined into it: a callee that is inlined allocates in its
 * caller's frame. The ranking is under the inlining the run had (the default, unless `ALLOC_SITES=noinline`).
 * Sampling changes the cost of allocating, not what the code allocates; run it after the measured runs, not instead of them.
 * It renders `blocks` twice: a settling window after the debugger is toggled, then the sampled one.
 */
export const sampleSites = async (target: string, run: (blocks: number) => void, blocks: number, top = TOP_SITES): Promise<SiteReport> => {
  const session = new inspector.Session()
  session.connect()
  const lines = new Lines()
  session.on('Debugger.scriptParsed', (notice) => lines.script(notice.params.url, notice.params.sourceMapURL))
  try {
    // Enabled only to be told of the scripts and their maps; an active debugger can keep code from being optimised.
    await post(session, 'Debugger.enable')
    await post(session, 'Debugger.disable')
    // One window unsampled first: toggling the debugger deoptimises code, and the window after it is a tier-up (the no-notes
    // scene's sampled first window read 1 266 bytes a block where its row reads 0). After it, the sites add up to about the row.
    run(blocks)
    await post(session, 'HeapProfiler.startSampling', { samplingInterval: SAMPLING_INTERVAL, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
    run(blocks)
    const { profile } = (await post(session, 'HeapProfiler.stopSampling')) as { profile: { head: ProfileNode } }
    const frameName = (node: ProfileNode): string => {
      const name = node.callFrame.functionName || '(anonymous)'
      return node.callFrame.url ? `${name} ${shortUrl(node.callFrame.url)}:${lines.of(node.callFrame)}` : `${name} (native)`
    }
    const sites: Site[] = []
    const functions = new Map<string, number>()
    let total = 0
    const walk = (node: ProfileNode, path: readonly ProfileNode[]): void => {
      const here = [node, ...path]
      total += node.selfSize
      if (node.selfSize > 0) {
        const stack = here.filter((frame) => frame.callFrame.functionName !== '(root)').map(frameName)
        // The measured code always runs under a frame called `run` (`SceneRun.run`, `NodeCase.run`); what has none is the probe's own session plumbing.
        if (stack.some((frame) => frame.startsWith('run '))) {
          sites.push({ bytes: node.selfSize, bytesPerBlock: node.selfSize / blocks, stack: stack.slice(0, STACK_FRAMES) })
          functions.set(stack[0] as string, (functions.get(stack[0] as string) ?? 0) + node.selfSize)
        }
      }
      for (const child of node.children) walk(child, here)
    }
    walk(profile.head, [])
    sites.sort((a, b) => b.bytes - a.bytes)
    const byFunction = [...functions].map(([name, bytes]): Site => ({ bytes, bytesPerBlock: bytes / blocks, stack: [name] })).sort((a, b) => b.bytes - a.bytes)
    return { target, blocks, samplingInterval: SAMPLING_INTERVAL, bytesPerBlock: total / blocks, top: sites.slice(0, top), topByFunction: byFunction.slice(0, top) }
  } finally {
    session.disconnect()
  }
}

/** A site report as lines of text: the bytes per block, then the stack, one frame to a line; then the functions. */
export const formatSites = (report: SiteReport): string =>
  [
    `${report.target}: ${report.bytesPerBlock.toFixed(0)} bytes/block sampled over ${report.blocks} blocks`,
    `top ${report.top.length} stacks`,
    ...report.top.map((site, i) => `${String(i + 1).padStart(3)}. ${site.bytesPerBlock.toFixed(1).padStart(9)} B/block  ${site.stack.join('\n                          <- ')}`),
    `top ${report.topByFunction.length} functions (all their stacks added up)`,
    ...report.topByFunction.map((site, i) => `${String(i + 1).padStart(3)}. ${site.bytesPerBlock.toFixed(1).padStart(9)} B/block  ${site.stack[0]}`),
  ].join('\n')

/** The ids of the rows to name sites for: the worst nodes by bytes per block (those that allocate at all). */
export const worstNodes = (rows: readonly AllocNodeRow[], count = WORST_NODES): string[] =>
  rows
    .filter((row) => row.bytesPerBlock > 0)
    .sort((a, b) => b.bytesPerBlock - a.bytesPerBlock)
    .slice(0, count)
    .map((row) => row.id)

/** What `ALLOC_SITES` asked for: nothing, the sites, or the sites with the optimiser's inlining off for the whole run. */
export type SitesMode = 'off' | 'on' | 'noinline'

export const sitesMode = (value: string | undefined): SitesMode => (value === 'noinline' ? 'noinline' : value === '1' ? 'on' : 'off')

export interface AllocReport {
  readonly rows: (AllocRow | AllocNodeRow)[]
  /** Only with sites on. */
  readonly sites: SiteReport[]
  /** The cases of the node run, in the order they ran. */
  readonly caseOrder: string[]
  readonly inlining: boolean
}

/**
 * The scenes first (a fresh process, as the scene file has it), then the nodes: the scenes are the whole engine and must not see
 * 78 node types rendered in the same process. The startup code before them only creates each type and runs its tail declaration, as the app does. Every row is measured before any site is sampled, so that the rows come out the same
 * with sites on and off (the sampler renders extra blocks, which moves a scene's position, its collections and its heap). The
 * scenes' sites are then sampled after the nodes have been warmed, which the Drop figures do not seem to mind (the sampled total is
 * within 1 to 5% of the measured bytes per block); the `WORST_NODES` worst nodes are sampled last.
 *
 * `noinline` sets V8's `--no-turbo-inlining` and `--no-maglev-inlining` before anything runs, so the whole run (rows too) is under
 * it: code that was optimised with inlining stays that way, so setting the flags only before the sampling would change nothing.
 */
export const measureAllocations = async (mode: SitesMode): Promise<AllocReport> => {
  const inlining = mode !== 'noinline'
  if (!inlining) {
    v8.setFlagsFromString('--no-turbo-inlining')
    v8.setFlagsFromString('--no-maglev-inlining')
  }
  // The app runs this before the audible engine (src/audio/worklet/prepare-engine.ts), so the probe starts from the same warmed code.
  warmNodeCreates(SAMPLE_RATE)
  const rows: (AllocRow | AllocNodeRow)[] = []
  const reports: SiteReport[] = []
  const scenes = probeScenes()
  for (const scene of scenes) rows.push(await measureSceneAllocation(scene))
  // The routing nodes' rows are left out here and probed last (I4b step 8), so every row keeps the place it had before them.
  const cases = nodeCases().filter((nodeCase) => !isRoutingCase(nodeCase))
  const nodeRows = await measureNodeAllocations(cases)
  rows.push(...nodeRows)
  const late = lateProbeScenes()
  for (const scene of late) rows.push(await measureSceneAllocation(scene))
  // Every node type again with each numeric parameter under a curve, last, so every row above keeps its place.
  const curved = curvedCases().filter((nodeCase) => !isRoutingCase(nodeCase))
  const curvedRows = await measureNodeAllocations(curved)
  rows.push(...curvedRows)
  // The routed scene after everything, so every row above keeps its place; then the sets scene, the newest scene and the telemetry scene after that.
  const routed = routedScene()
  rows.push(await measureSceneAllocation(routed))
  const sets = setsScene()
  rows.push(await measureSceneAllocation(sets))
  const newest = newestScene()
  rows.push(await measureSceneAllocation(newest))
  const telemetry = telemetryScene()
  rows.push(await measureSceneAllocation(telemetry))
  // Last, so every row above keeps its place: the lifted types at four channels (I3a step 2), a graph with downmixed inputs, a
  // graph through the executor at four channels, and an instrument whose stereo voice output crosses into the shared stage (step 3).
  const wide: ProbeCase[] = [...wideCases().filter((nodeCase) => !isRoutingCase(nodeCase)), downmixGraphCase(), liftedGraphCase(), stereoVoiceCase()]
  const wideRows = await measureNodeAllocations(wide)
  rows.push(...wideRows)
  // The bent-wheel scene and its twin at rest, after everything, so every row above keeps its place.
  const bent = bentScene()
  rows.push(await measureSceneAllocation(bent))
  const bentStill = bentStillScene()
  rows.push(await measureSceneAllocation(bentStill))
  // The inputs the node rows leave unconnected, wired (the oscillator's `fm`, I3b step 4), after everything, so every row above keeps its place.
  // The oscillator's other wired cases and its `high` (I5 step 5) come before the kit's, below.
  const [fmCase, ...oscillatorCases] = wiredCases()
  const wired = [fmCase as NodeCase]
  const wiredRows = await measureNodeAllocations(wired)
  rows.push(...wiredRows)
  // The unison scene (I3b step 6) and its twin with live sets, after everything, so every row above keeps its place.
  const unison = unisonScene()
  rows.push(await measureSceneAllocation(unison))
  const unisonSets = unisonScene(true)
  rows.push(await measureSceneAllocation(unisonSets))
  // Live notes through an arpeggiator and an echo (I4a step 6), after everything, so every row above keeps its place.
  const liveArp = liveArpScene()
  rows.push(await measureSceneAllocation(liveArp))
  const liveArpHeld = liveArpScene(false)
  rows.push(await measureSceneAllocation(liveArpHeld))
  // Nodes switched off and on (I4b step 2), after everything, so every row above keeps its place.
  const switching = switchScene()
  rows.push(await measureSceneAllocation(switching))
  // The same switched into and out of bypass (I4b step 3), after it.
  const switchingBypass = switchScene(true)
  rows.push(await measureSceneAllocation(switchingBypass))
  // Module uses switched off, on and bypassed (I4b step 4), after it.
  const switchingUses = useSwitchScene()
  rows.push(await measureSceneAllocation(switchingUses))
  // Dormancy's walks, fades and skips the switch scenes leave out (I4b step 6), after it.
  const dormant = dormancyScene()
  rows.push(await measureSceneAllocation(dormant))
  // Sleep: effects that stop when their input is silent and wake at the next note (I4b step 7), after it; then the same with a knob of
  // the return's reverb turned while it counts its tail.
  const sleeping = sleepScene()
  rows.push(await measureSceneAllocation(sleeping))
  const sleepingKnob = sleepScene(true)
  rows.push(await measureSceneAllocation(sleepingKnob))
  // The routing nodes (I4b step 8), after it: each alone (plain, at two channels, under a curve, at four channels), then a scene of them.
  const routingNodes: ProbeCase[] = [...nodeCases(), ...curvedCases(), ...wideCases()].filter(isRoutingCase)
  const routingRows = await measureNodeAllocations(routingNodes)
  rows.push(...routingRows)
  const routing = routingScene()
  rows.push(await measureSceneAllocation(routing))
  // The per-node power states read with the effective values after every block (I4b step 9), after everything, so every row above keeps its place.
  const power = powerScene()
  rows.push(await measureSceneAllocation(power))
  const powerUnread = powerScene(false)
  rows.push(await measureSceneAllocation(powerUnread))
  // The oscillator with its `pm` and its `sync` wired, and at `high` (I5 step 5), after everything but the kit's, so every row above keeps its place.
  const oscillatorRows = await measureNodeAllocations(oscillatorCases)
  rows.push(...oscillatorRows)
  // The filter with its drive, at `res` 1 and at `high` (I5 step 6), after the oscillator's, so every row above keeps its place.
  const filtered = filterCases()
  const filterRows = await measureNodeAllocations(filtered)
  rows.push(...filterRows)
  // The DSP kit's helpers alone (I5 step 2 on), after everything, so every row above keeps its place.
  const kit = kitProbeCases()
  const kitRows = await measureNodeAllocations(kit)
  rows.push(...kitRows)
  // The envelope with its curves at ±1 and with `velocity` on a ramping velocity, full rate and in block mode (I5 step 7), after the kit's, so every row above keeps its place.
  const enveloped = envelopeCases()
  const envelopeRows = await measureNodeAllocations(enveloped)
  rows.push(...envelopeRows)
  // The LFO's smooth shape, one-shot, a fade and block mode (I5 step 8), after the envelope's, so every row above keeps its place.
  const lfoed = lfoCases()
  const lfoRows = await measureNodeAllocations(lfoed)
  rows.push(...lfoRows)
  // The comb's pick position and a pitch gliding on a buffer (I5 step 9), after the LFO's, so every row above keeps its place.
  const combed = combCases()
  const combRows = await measureNodeAllocations(combed)
  rows.push(...combRows)
  // The oscillator as a saw and as a pulse at width 0.5 (I5 step 12), after the comb's, so every row keeps its place.
  const waved = waveformCases()
  const waveRows = await measureNodeAllocations(waved)
  rows.push(...waveRows)
  // A track's mute and its sends' fades on the strip alone (I5 step 13), last, so every row keeps its place.
  const muted = [stripMuteFadeCase()]
  const muteRows = await measureNodeAllocations(muted)
  rows.push(...muteRows)
  if (mode !== 'off') {
    for (const scene of [...scenes, ...late, routed, sets, newest, telemetry, bent, bentStill, unison, unisonSets, liveArp, liveArpHeld, switching, switchingBypass, switchingUses, dormant, sleeping, sleepingKnob, routing, power, powerUnread]) reports.push(await sampleSites(`alloc/${scene.id}`, (blocks) => scene.run(blocks), scene.trialBlocks))
    const all: ReadonlyArray<ProbeCase> = [...cases, ...curved, ...wide, ...wired, ...routingNodes, ...oscillatorCases, ...filtered, ...kit, ...enveloped, ...lfoed, ...combed, ...waved, ...muted]
    for (const id of worstNodes([...nodeRows, ...curvedRows, ...wideRows, ...wiredRows, ...routingRows, ...oscillatorRows, ...filterRows, ...kitRows, ...envelopeRows, ...lfoRows, ...combRows, ...waveRows, ...muteRows])) {
      const nodeCase = all.find((candidate) => `alloc/${candidate.id}` === id) as ProbeCase
      reports.push(await sampleSites(id, (blocks) => nodeCase.run(blocks), NODE_TRIAL_BLOCKS))
    }
  }
  return { rows, sites: reports, caseOrder: [...cases, ...curved, ...wide, ...wired, ...routingNodes, ...oscillatorCases, ...filtered, ...kit, ...enveloped, ...lfoed, ...combed, ...waved, ...muted].map((nodeCase) => nodeCase.id), inlining }
}
