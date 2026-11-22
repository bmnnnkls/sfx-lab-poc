import { DEFAULT_TEMPO, GROUP_IN_TYPE, MASTER_IN_TYPE, MAX_CHANNELS, RETURN_IN_TYPE, TRACK_IN_TYPE, type DownmixMatrix, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamLatch, type PortSpec, type TrackExpression, requireNodeDefinition } from '../dsp'
import { followsChannels } from '../patch'
import type { SampleLookup } from '../sample'
import type { RouteRef, RunningNode, RunningStage, RunningSum, StageContext } from './executor'
import type { BuildPart } from './graph-build'
import { type StageMatch, keepsInput, readsAt } from './install-match'
import { RunningTable } from './param-table'
import type { PlanNode, PlanStage, PlanSum } from './plan'
import type { BufferPool, PlanBuffer } from './pool'

/*
 * Instantiating a plan's stage (ADR-0005, ADR-0010 rule 2): every node created and its buffers resolved to views of the pool, once.
 * `StageBuild` does it one node at a time, so a build can be spread over render quanta (`GraphBuild`); `instantiateStage` does it
 * all at once. Both create the same nodes in the same order, each instance with its setup, then given its sample, track and
 * tuning, as `compileStage` did.
 *
 * Built over a running stage (`StageKeep`, ADR-0010 rule 3), a node the match keeps creates nothing: it takes the running node's
 * instances, and shares its state rather than copying it, so the running graph moves it until the install and the new one from its
 * first block, with nothing to copy in between: its values (unless it is rewired), its latch counts, and each table it carries on
 * (`RunningTable`'s `running`). Its views are its own, into the new pool. Every table a kept node starts afresh, and every table of a
 * new node, ramps from its sources' frame 0 in the first block (`RunningTable.fresh`). `adopt`, at the install, takes over the little
 * that is not shared.
 */

/**
 * What a graph built over a running one knows of the signals that go on through its install (ADR-0010 rule 3), to tell which inputs of a
 * kept node change: an input that reads anything else (downstream of a new, rebuilt or rewired node), or whose wiring differs, changes.
 */
export interface FadeSources {
  /** Buffers whose signal goes on (`steadyBuffers`): nothing upstream of them changes, through kept nodes, short of a node that fades it. */
  readonly steady: ReadonlySet<number>
  /**
   * An insert graph's buffers whose signal is its owner's input and nothing else (`inputOnlyBuffers`): silent while that input is, so a
   * node that reads only these needs no fade when the input is silent at the install (`startFades`). Empty for an instrument.
   */
  readonly inputOnly: ReadonlySet<number>
}

/** The node types that hand a graph its owner's input (`ProcessContext.input`). */
const GRAPH_INPUTS: ReadonlySet<string> = new Set([TRACK_IN_TYPE, RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

/**
 * The buffers of a graph's stage that carry its owner's input and nothing else, traced through the plan: a graph start's outputs, and
 * the outputs of a node that makes no sound of its own (not a `generator`) whose audio inputs (`carries: 'audio'`) are wired and all
 * read such buffers. Silence in gives silence out there: a gain or a pan scales its input, a new delay line or reverb holds nothing yet.
 * The trace stops at a node `kept` from the running graph (its index there, -1 for a new or rebuilt one) that keeps its input in its
 * state: it holds sound of its own while its input is silent (a kept delay's echo).
 */
export const inputOnlyBuffers = (stage: PlanStage, kept: Int32Array | null = null): ReadonlySet<number> => {
  const found = new Set<number>()
  stage.nodes.forEach((node, index) => {
    const definition = requireNodeDefinition(node.type)
    if (GRAPH_INPUTS.has(node.type)) {
      for (const buffer of node.outputs) found.add(buffer)
      return
    }
    if (definition.generator === true || (kept !== null && (kept[index] as number) >= 0 && keepsInput(definition))) return
    let wired = false
    let only = true
    node.inputs.forEach((buffer, p) => {
      if (buffer < 0 || definition.inputs[p]?.carries !== 'audio') return
      wired = true
      if (!readsAt(node, buffer).every((source) => found.has(source))) only = false
    })
    if (wired && only) for (const buffer of node.outputs) found.add(buffer)
  })
  return found
}

/** The views a fade reads and writes: each instance's `NodeIO` with the faded inputs on scratch views, and the pairs it fills. */
interface FadeViews {
  readonly ports: Uint8Array
  readonly ios: readonly NodeIO[]
  readonly sources: readonly Float32Array[]
  readonly targets: readonly Float32Array[]
}

/**
 * The fade views of a node over `ios` for the input ports in `ports`: each faded input read from a scratch view of its own, which the
 * fade fills, since the source's view is shared with its other readers and is not scaled in place.
 */
const fadeViewsOf = (ios: readonly NodeIO[], ports: Uint8Array): FadeViews => {
  const sources: Float32Array[] = []
  const targets: Float32Array[] = []
  const scratchOf = (view: Float32Array): Float32Array => {
    const at = sources.indexOf(view)
    if (at >= 0) return targets[at] as Float32Array
    const scratch = new Float32Array(view.length)
    sources.push(view)
    targets.push(scratch)
    return scratch
  }
  return {
    ports,
    ios: ios.map((io): NodeIO => ({ inputs: io.inputs.map((channels, p) => (channels === null || ports[p] !== 1 ? channels : channels.map(scratchOf))), outputs: io.outputs })),
    sources,
    targets,
  }
}

/**
 * A kept node with a fade: the node, the running one it keeps, and the views the running one fades its changed inputs down through. An
 * input wired in the running graph and not in the new one only fades down: the node itself may have no fade (`fadeTotal` 0).
 */
interface KeptFade {
  readonly node: RunningNode
  readonly from: RunningNode
  /** For the running node: its changed inputs (and those it already fades); null when no input changes. */
  readonly down: FadeViews | null
  /** Its faded inputs read only the graph's input (`FadeSources.inputOnly`). */
  readonly onInput: boolean
}

/** A copy of a stage built over the running graph's: the match, and the running stage of the same copy (voice slot and lane). */
export interface StageKeep {
  readonly match: StageMatch
  readonly stage: RunningStage
}

/**
 * The running plan's stage as its nodes play now (`RunningNode.playing`): a node whose sample was set since its plan (a sample picked
 * in the app, `track/setSample`) carries the sample it plays, so a new plan is matched with what is heard, not with a stale field
 * (`matchPlans`, `playsOther`, and the sample a kept node is set to at the install, `StageBuild.adopt`). Made once per build.
 */
export const playingNow = (plan: PlanStage, stage: RunningStage): PlanStage => ({
  nodes: plan.nodes.map((node) => {
    const playing = stage.byId.get(node.id)?.playing
    if (playing === undefined) return node
    if (playing.sampleId === (node.sampleId ?? null) && playing.trackId === (node.trackId ?? null) && playing.tuningId === (node.tuningId ?? null)) return node
    const { sampleId: _sample, trackId: _track, tuningId: _tuning, ...rest } = node
    return {
      ...rest,
      ...(playing.sampleId === null ? {} : { sampleId: playing.sampleId }),
      ...(playing.trackId === null ? {} : { trackId: playing.trackId }),
      ...(playing.tuningId === null ? {} : { tuningId: playing.tuningId }),
    }
  }),
})

/**
 * A copy of a voice stage built after its instrument's install (ADR-0010 rule 2) plays what the copy built first plays now, node by
 * node (a sample set since the install reached only the voices built by then, `Instrument.setSample`): its instances are set to the
 * sample, track and tuning `first`'s play where they differ.
 */
export const followPlaying = (stage: RunningStage, first: RunningStage): void => {
  const nodes = stage.nodes
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const own = node.playing
    const playing = (first.nodes[n] as RunningNode).playing
    if (own === playing) continue
    for (const run of node.runs) {
      if (own.sampleId !== playing.sampleId) run.setSample?.(playing.sampleId)
      if (own.trackId !== playing.trackId) run.setTrack?.(playing.trackId)
      if (own.tuningId !== playing.tuningId) run.setTuning?.(playing.tuningId)
    }
    own.sampleId = playing.sampleId
    own.trackId = playing.trackId
    own.tuningId = playing.tuningId
  }
}

/** A context with every field present, so all stages' contexts keep one shape. */
export const stageContext = (sampleRate: number, samples: SampleLookup, expression?: Readonly<TrackExpression>): StageContext => ({
  frames: 0,
  hop: 1,
  sampleRate,
  tempo: DEFAULT_TEMPO,
  voice: undefined,
  samples,
  expression,
  input: undefined,
  sends: undefined,
  taps: undefined,
})

/** How long a node an install made new over a running graph fades its audio inputs in: the duck's up-fade (I4a decision 8). */
export const INSTALL_FADE_SECONDS = 0.005

/** How far apart two lanes of one voice put their nodes' salts (`NodeSetup.voiceSalt`): above any slot, so no two copies share one. */
export const LANE_SALT_STRIDE = 64

/** A definition's parameter indices by id, its ids and its latches, shared by every node of the type. */
interface ParamTable {
  readonly params: ReadonlyMap<string, number>
  readonly ids: readonly string[]
  readonly latches: ReadonlyArray<ParamLatch | undefined>
}

const paramTables = new WeakMap<NodeDefinition, ParamTable>()

const paramTable = (definition: NodeDefinition): ParamTable => {
  let table = paramTables.get(definition)
  if (!table) {
    table = {
      params: new Map(definition.params.map((spec, index) => [spec.id, index])),
      ids: definition.params.map((spec) => spec.id),
      latches: definition.params.map((spec) => spec.latch),
    }
    paramTables.set(definition, table)
  }
  return table
}

/** Which parameters of a plan node are bound, and each one's table, shared by its instances in every voice. */
interface WiredParams {
  readonly bound: Uint8Array
  readonly tableOf: Int16Array
}

const wiredTables = new WeakMap<PlanNode, WiredParams>()

const wiredOf = (node: PlanNode, count: number): WiredParams => {
  let wired = wiredTables.get(node)
  if (!wired) {
    const bound = new Uint8Array(count)
    const tableOf = new Int16Array(count).fill(-1)
    node.tables.forEach((table, index) => {
      tableOf[table.param] = index
      if (table.bindings.length > 0) bound[table.param] = 1
    })
    // A switch with a binding takes no set either (ADR-0004 "The value of a parameter" rule 1): the wire is its value.
    if (node.switch !== undefined && node.switch.bindings.length > 0) bound[node.switch.param] = 1
    wired = { bound, tableOf }
    wiredTables.set(node, wired)
  }
  return wired
}

/** Some latch count is above 0. */
const anyCounted = (latched: Uint16Array): boolean => {
  for (let p = 0; p < latched.length; p++) if ((latched[p] as number) > 0) return true
  return false
}

/** What a node not in block mode holds in place of block mode's views, so every running node has one shape. */
const NO_IOS: readonly NodeIO[] = []
const NO_VIEWS: readonly Float32Array[] = []
const NO_VALUES = new Float64Array(0)
const NO_FRAME: ParamFrame = { values: NO_VALUES, buffers: [], latched: new Uint16Array(0) }
const NO_PORTS = new Uint8Array(0)
/**
 * What a node holds where it has none, shared by every node, never written: a node not in block mode never touches its frame views,
 * and a node's tables and sums are only read.
 */
const NO_FRAME_VIEWS: Float32Array[] = []
const NO_TABLES: RunningTable[] = []
const NO_SUMS: RunningSum[] = []

/** Per count of parameters, a list of that many nulls: a block-mode frame's buffers, which nothing writes. */
const nulls: Array<ReadonlyArray<Float32Array | null>> = []
const nullsOf = (count: number): ReadonlyArray<Float32Array | null> => (nulls[count] ??= Array.from({ length: count }, () => null))

/** Per sum of a plan, each source's matrix (`PlanSum.downmix`), null where it has none: the same in every copy of the stage, only read. */
const downmixes = new WeakMap<PlanSum, ReadonlyArray<DownmixMatrix | null>>()
const downmixOf = (sum: PlanSum): ReadonlyArray<DownmixMatrix | null> => {
  let found = downmixes.get(sum)
  if (found === undefined) {
    found = sum.sources.map((_, k) => sum.downmix?.[k] ?? null)
    downmixes.set(sum, found)
  }
  return found
}

/** Every buffer a node reads at `buffer` (the sources of the sum it writes there, or the buffer itself) is in `set` (`readsAt`, without its list). */
const readsOnly = (node: PlanNode, buffer: number, set: ReadonlySet<number>): boolean => {
  const sums = node.sums
  for (let k = 0; k < sums.length; k++) {
    const sum = sums[k] as PlanSum
    if (sum.target !== buffer) continue
    const sources = sum.sources
    for (let s = 0; s < sources.length; s++) if (!set.has(sources[s] as number)) return false
    return true
  }
  return set.has(buffer)
}

/** Some latch is declared. */
const anyLatch = (latches: ReadonlyArray<ParamLatch | undefined>): boolean => {
  for (let p = 0; p < latches.length; p++) if (latches[p] !== undefined) return true
  return false
}

/** A wire reaches one of the node's inputs. */
const anyWired = (inputs: readonly number[]): boolean => {
  for (let p = 0; p < inputs.length; p++) if ((inputs[p] as number) >= 0) return true
  return false
}

/** Some port is marked. */
const anyMarked = (ports: Uint8Array, count: number): boolean => {
  for (let p = 0; p < count; p++) if (ports[p] === 1) return true
  return false
}

/**
 * The work of creating one instance of a node (ADR-0010 rule 2's budget, counted in work): 1, or what its definition declares for a
 * heavy `create` (`NodeDefinition.buildUnits`), at least 1.
 */
export const setupUnits = (definition: NodeDefinition, setup: NodeSetup): number => {
  const declared = definition.buildUnits?.(setup)
  return declared !== undefined && declared > 1 ? Math.ceil(declared) : 1
}

/** The work of placing a node of a plan in a stage: its instances' units, one instance per setup (a lifted node's channels). */
export const nodeUnits = (node: PlanNode): number => {
  const definition = requireNodeDefinition(node.type)
  let units = 0
  for (const setup of node.setups) units += setupUnits(definition, setup)
  return units
}

/**
 * Each node's units in a stage of a plan, in its order (`nodeUnits`). A node a match keeps creates nothing: its place is what its
 * views cost, a light node's unit per instance.
 */
export const stageUnits = (stage: PlanStage, match: StageMatch | null = null): Int32Array =>
  Int32Array.from(stage.nodes, (node, index) => (match !== null && (match.from[index] as number) >= 0 ? node.setups.length : nodeUnits(node)))

/** A kept node with something its install moves that is not shared: its latch counts' pending flag, or a rewired node's values. */
interface Moved {
  readonly node: RunningNode
  readonly from: RunningNode
  readonly rewired: boolean
  /** The new plan's node and the running plan's, when its sample, track or tuning differs: set on the instances at the install. */
  readonly settings: { readonly next: PlanNode; readonly running: PlanNode } | null
}

/**
 * One stage of a plan being instantiated over a buffer pool, a node at a time (`step`), in plan order: a part of a build (`GraphBuild`).
 * `voice` is the voice instantiated, -1 outside a voice stage, and `lane` its unison lane (ADR-0007 rule 3), whose copy of the voice
 * region the stage's buffers are in. Its nodes' salt is the slot plus `LANE_SALT_STRIDE` times the lane, so lane 0's is the slot
 * (ADR-0012), and their `NodeSetup.lane` the lane. `running` is the stage once every node is made.
 */
export class StageBuild implements BuildPart {
  private readonly nodes: RunningNode[] = []
  /** One view per channel of a buffer, however many readers it has. */
  private readonly cache = new Map<number, Float32Array>()
  private readonly routes = new Map<string, RouteRef>()
  private readonly frameContext: StageContext
  private readonly copy: number
  private stage: RunningStage | null = null
  /** `views` and `single`'s lists, made once per buffer (and channel) for every reader of the stage. */
  private readonly lists = new Map<number, Float32Array[]>()
  private readonly singles = new Map<number, Float32Array[]>()
  /** The kept nodes with something to move at the install (`Moved`). */
  private readonly moved: Moved[] = []
  /** The nodes made new over a running graph that keep their input in their state: they fade every audio input in (`startFades`). */
  private readonly fades: RunningNode[] = []
  /** For each of `fades`, whether its audio inputs read only the graph's input. */
  private readonly onInput: boolean[] = []
  /** The kept nodes that keep their input in their state and have an input to fade, changed or fading already (`KeptFade`). */
  private readonly keptFades: KeptFade[] = []
  /** The running nodes' changed inputs are fading down (`fadeDown`), not back up yet. */
  private fadingDown = false
  /** A buffer's first channel, as a table reads its sources (`RunningTable`): one function for every table of the stage. */
  private readonly first = (index: number): Float32Array => this.view(index, 0)
  /** Units of the whole stage. */
  readonly units: number
  /** Scratch for a node's faded and changed inputs (`step`), as many as the stage's widest node has: copied when a fade keeps them. */
  private readonly portScratch: Uint8Array
  private readonly changedScratch: Uint8Array
  /**
   * Per node, 1 for a kept node that shares its values with the running node it keeps (not rewired): until the install the running
   * copy moves them (`Automation.joinStage` leaves them).
   */
  readonly sharesValues: Uint8Array

  constructor(
    private readonly plan: PlanStage,
    private readonly buffers: readonly PlanBuffer[],
    private readonly pool: BufferPool,
    private readonly context: StageContext,
    /** Each node's units (`stageUnits(plan)`), shared by every copy of the stage; one each without. */
    private readonly nodeUnits: Int32Array | null = null,
    private readonly voice = -1,
    private readonly lane = 0,
    /** The running stage of this copy and the match, for a build installed by identity; null for a graph made whole. */
    private readonly keep: StageKeep | null = null,
    /**
     * Built to replace a graph that runs (by identity or whole): what goes on through the install. Every node that keeps its input in
     * its state (its definition declares a tail or a gap: a delay line, a reverb, a filter) fades its changed audio inputs around the
     * install (ADR-0010 rule 3): a new or rebuilt node every one, up from 0 after the install; a kept node those that change, down with
     * the duck before the install (`fadeDown`, on the running node) and up after, or only down when the new plan leaves it unwired.
     */
    private readonly fadeFrom: FadeSources | null = null,
  ) {
    this.copy = voice < 0 ? 0 : voice * pool.lanes + lane
    this.frameContext = stageContext(context.sampleRate, context.samples, context.expression)
    this.frameContext.frames = 1
    this.units = nodeUnits === null ? plan.nodes.length : nodeUnits.reduce((sum, units) => sum + units, 0)
    this.sharesValues = new Uint8Array(plan.nodes.length)
    let widest = 0
    for (let n = 0; n < plan.nodes.length; n++) widest = Math.max(widest, (plan.nodes[n] as PlanNode).inputs.length)
    this.portScratch = new Uint8Array(widest)
    this.changedScratch = new Uint8Array(widest)
  }

  /** Every node is made. */
  get done(): boolean {
    return this.nodes.length >= this.plan.nodes.length
  }

  /** The units of the next node to make. */
  get nextUnits(): number {
    return this.nodeUnits === null ? 1 : (this.nodeUnits[this.nodes.length] as number)
  }

  private at(index: number): PlanBuffer {
    return this.buffers[index] as PlanBuffer
  }

  private view(index: number, channel: number): Float32Array {
    const key = index * MAX_CHANNELS + Math.min(channel, this.at(index).channels - 1)
    let found = this.cache.get(key)
    if (!found) {
      found = this.pool.channel(this.at(index), channel, this.copy)
      this.cache.set(key, found)
    }
    return found
  }

  /** Every channel of a buffer, one list per buffer for all its readers in the stage (a reader never changes the list). */
  private views(index: number): Float32Array[] {
    let found = this.lists.get(index)
    if (!found) {
      const channels = this.at(index).channels
      found = new Array<Float32Array>(channels)
      for (let channel = 0; channel < channels; channel++) found[channel] = this.view(index, channel)
      this.lists.set(index, found)
    }
    return found
  }

  /** One channel of a buffer as a list of its own, one per buffer and channel for all its readers. */
  private single(index: number, channel: number): Float32Array[] {
    const key = index * MAX_CHANNELS + channel
    let found = this.singles.get(key)
    if (!found) {
      found = [this.view(index, channel)]
      this.singles.set(key, found)
    }
    return found
  }

  /**
   * A lifted instance gets its own channel of every port that follows the node's channels; a port that declares its count (the
   * filter's `cutoff`, the gain's `cv`, the compressor's `gr`) is shared by every instance.
   */
  private portViews(lifted: boolean, port: PortSpec | undefined, index: number, channel: number): Float32Array[] {
    return lifted && port !== undefined && followsChannels(port) ? this.single(index, channel) : this.views(index)
  }

  /** Makes the next node: its instances, their views, its parameters and tables. */
  step(): void {
    const index = this.nodes.length
    const node = this.plan.nodes[index] as PlanNode
    const voice = this.voice
    const lane = this.lane
    const definition = requireNodeDefinition(node.type)
    const keep = this.keep
    const at = keep === null ? -1 : (keep.match.from[index] as number)
    const from = at < 0 ? null : ((keep as StageKeep).stage.nodes[at] as RunningNode)
    const rewired = from !== null && (keep as StageKeep).match.rewired[index] === 1
    const runs =
      from !== null
        ? from.runs
        : node.setups.map((setup) => {
            const dsp = definition.create(voice >= 0 ? { ...setup, voiceSalt: voice + LANE_SALT_STRIDE * lane, lane } : setup)
            if (node.sampleId !== undefined) dsp.setSample?.(node.sampleId)
            if (node.trackId !== undefined) dsp.setTrack?.(node.trackId)
            if (node.tuningId !== undefined) dsp.setTuning?.(node.tuningId)
            return dsp
          })
    const lifted = node.lifted
    const ios = runs.map((_, channel): NodeIO => ({
      inputs: node.inputs.map((index, p) => (index < 0 ? null : this.portViews(lifted, definition.inputs[p], index, channel))),
      outputs: node.outputs.map((index, p) => this.portViews(lifted, definition.outputs[p], index, channel)),
    }))
    const count = definition.params.length
    // A kept node's values and latch counts are the running node's, shared; a rewired one's values are its own until the install.
    const values = from !== null && !rewired ? from.values : new Float64Array(node.values)
    if (from !== null && !rewired) this.sharesValues[index] = 1
    const paramBuffers = new Array<Float32Array | null>(count).fill(null)
    const latched = from !== null ? from.latched : new Uint16Array(node.latched)
    const { params, ids, latches } = paramTable(definition)
    const { bound, tableOf } = wiredOf(node, count)
    const carried = from === null ? null : ((keep as StageKeep).match.tables[index] as Int16Array)
    const tables = node.tables.length === 0 ? NO_TABLES : node.tables.map((table, t) => {
      const kept = carried === null ? -1 : (carried[t] as number)
      if (from !== null && kept >= 0) return new RunningTable(table, 0, this.first, from.tables[kept] as RunningTable)
      const made = new RunningTable(table, node.values[table.param] as number, this.first)
      // Over a running stage, a new table starts as in a first block, whatever the stage's next block is.
      made.fresh = keep !== null
      return made
    })
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t] as RunningTable
      const ids = table.ids
      for (let r = 0; r < ids.length; r++) this.routes.set(ids[r] as string, { table, index: r })
    }
    // Block mode's own views: a frame per wired input channel, each with the view it is copied from.
    const frameSources: Float32Array[] = node.blockMode ? [] : NO_FRAME_VIEWS
    const frameInputs: Float32Array[] = node.blockMode ? [] : NO_FRAME_VIEWS
    const frameIos = node.blockMode
      ? ios.map((io): NodeIO => ({
          inputs: io.inputs.map((channels) =>
            channels === null
              ? null
              : channels.map((source) => {
                  const input = new Float32Array(1)
                  frameSources.push(source)
                  frameInputs.push(input)
                  return input
                }),
          ),
          outputs: io.outputs,
        }))
      : NO_IOS
    const frameOutputs = node.blockMode ? [...new Set(ios.flatMap((io) => io.outputs.flat()))] : NO_VIEWS
    const lastValues = node.blockMode ? new Float64Array(count) : NO_VALUES
    // Over a running graph, a node that keeps its input in its state fades its changed audio inputs (`fadeFrom`): which ones.
    const fadeFrom = this.fadeFrom
    let fade: FadeViews | null = null
    let down: FadeViews | null = null
    let onInput = false
    if (fadeFrom !== null && keepsInput(definition)) {
      const inputs = node.inputs.length
      // An audio input wired in the new plan.
      const audio = (p: number): boolean => (node.inputs[p] as number) >= 0 && definition.inputs[p]?.carries === 'audio'
      const ports = this.portScratch.fill(0)
      if (from === null) {
        for (let p = 0; p < inputs; p++) if (audio(p)) ports[p] = 1
      } else {
        const runningPlan = (keep as StageKeep).match.running.nodes[at] as PlanNode
        const changed = this.changedScratch.fill(0)
        let changes = false
        for (let p = 0; p < inputs; p++) {
          if (!audio(p)) {
            // Wired before and not now: it fades down with the duck, and after the install there is nothing to fade up.
            if ((runningPlan.inputs[p] as number) >= 0 && definition.inputs[p]?.carries === 'audio' && node.wiring[p] !== runningPlan.wiring[p]) {
              changed[p] = 1
              changes = true
            }
            continue
          }
          // What it reads: its buffer, or the sources of the sum written there.
          if (node.wiring[p] !== runningPlan.wiring[p] || !readsOnly(node, node.inputs[p] as number, fadeFrom.steady)) {
            changed[p] = 1
            changes = true
          }
          if (changed[p] === 1 || from.fadePorts[p] === 1) ports[p] = 1
        }
        // The running node fades its changed inputs down (and those it fades already), through views of its own pool.
        if (changes) {
          const fading = new Uint8Array(inputs)
          for (let p = 0; p < inputs; p++) fading[p] = changed[p] === 1 || from.fadePorts[p] === 1 ? 1 : 0
          down = fadeViewsOf(from.ios, fading)
        }
      }
      if (anyMarked(ports, inputs)) {
        fade = fadeViewsOf(ios, ports.slice(0, inputs))
        onInput = true
        for (let p = 0; p < inputs && onInput; p++) if (ports[p] === 1 && !readsOnly(node, node.inputs[p] as number, fadeFrom.inputOnly)) onInput = false
      }
    }
    this.nodes.push({
      id: node.id,
      runs,
      // A kept node plays what the running one plays now, and shares it: a sample set on the running graph during the build reaches it.
      playing: from !== null ? from.playing : { sampleId: node.sampleId ?? null, trackId: node.trackId ?? null, tuningId: node.tuningId ?? null },
      ios,
      params,
      paramIds: ids,
      bound,
      tableOf,
      tables,
      values,
      buffers: paramBuffers,
      latched,
      frame: { values, buffers: paramBuffers, latched },
      latches,
      latchPending: from === null && anyCounted(latched),
      createdLatched: node.latched,
      curves: new Array<Float64Array | null>(count).fill(null),
      curveCount: 0,
      sums: node.sums.length === 0 ? NO_SUMS : node.sums.map((sum): RunningSum => {
        const targets = this.views(sum.target)
        const downmix = downmixOf(sum)
        return {
          targets,
          // A mono source is heard in every channel (its one view in each); one the table takes is read whole.
          sources: sum.sources.map((source, k) => (downmix[k] === null ? targets.map((_, channel) => this.view(source, channel)) : this.views(source))),
          downmix,
          only: sum.sources.length === 1 ? (downmix[0] ?? null) : null,
        }
      }),
      blockMode: node.blockMode,
      wired: anyWired(node.inputs),
      frameIos,
      frameSources,
      frameInputs,
      frameOutputs,
      lastFrame: node.blockMode ? { values: lastValues, buffers: nullsOf(count), latched } : NO_FRAME,
      lastValues,
      fadeLevel: fade === null ? 0 : this.fadeFrames,
      fadeDir: 0,
      fadeTotal: fade === null ? 0 : this.fadeFrames,
      fadePorts: fade === null ? NO_PORTS : fade.ports,
      fadeIos: fade === null ? NO_IOS : fade.ios,
      fadeSources: fade === null ? NO_VIEWS : fade.sources,
      fadeTargets: fade === null ? NO_VIEWS : fade.targets,
    })
    if (from === null) {
      if (fade !== null) {
        this.fades.push(this.nodes[index] as RunningNode)
        this.onInput.push(onInput)
      }
    } else if (fade !== null || down !== null) this.keptFades.push({ node: this.nodes[index] as RunningNode, from, down, onInput })
    if (from !== null) {
      const runningPlan = (keep as StageKeep).match.running.nodes[at] as PlanNode
      const differ = node.sampleId !== runningPlan.sampleId || node.trackId !== runningPlan.trackId || node.tuningId !== runningPlan.tuningId
      const settings = differ ? { next: node, running: runningPlan } : null
      if (rewired || settings !== null || anyLatch(latches)) this.moved.push({ node: this.nodes[index] as RunningNode, from, rewired, settings })
    }
  }

  /**
   * At the install, once the running graph has played its last block (ADR-0010 rule 3): what kept nodes don't share with the running
   * ones (a rewired node's values, latch counts still to show), a sample, track or tuning the new plan names on a kept node (unless
   * `sampled`, a sample set since the build started, which the running node took), and the stage's own state: its next block is a
   * first one when the running stage's was, and is rendered at full rate (block mode's frame is the full render's last, bit for
   * bit, so a kept node doesn't move, and a new table's sources render their frame 0). Does nothing for a graph made whole.
   */
  adopt(sampled: ReadonlySet<string>): void {
    const keep = this.keep
    if (keep === null) return
    const moved = this.moved
    for (let k = 0; k < moved.length; k++) {
      const { node, from, rewired, settings } = moved[k] as Moved
      if (rewired) node.values.set(from.values)
      node.latchPending = from.latchPending
      if (settings === null) continue
      const { next, running } = settings
      const sample = next.sampleId !== running.sampleId && !sampled.has(node.id)
      for (const run of node.runs) {
        if (sample) run.setSample?.(next.sampleId ?? null)
        if (next.trackId !== running.trackId) run.setTrack?.(next.trackId ?? null)
        if (next.tuningId !== running.tuningId) run.setTuning?.(next.tuningId ?? null)
      }
      if (sample) node.playing.sampleId = next.sampleId ?? null
      node.playing.trackId = next.trackId ?? null
      node.playing.tuningId = next.tuningId ?? null
    }
    const stage = this.running
    stage.fresh = keep.stage.fresh
    stage.fullRate = true
  }

  /** The fade's length in frames: the duck's (`INSTALL_FADE_SECONDS`). */
  private get fadeFrames(): number {
    return Math.max(1, Math.round(INSTALL_FADE_SECONDS * this.context.sampleRate))
  }

  /**
   * When the install's duck starts (its gate first says no), on the running graph that has played: each kept node's running node fades
   * its inputs the install changes down, with the duck, to 0, where they hold until the install. Its views are made by the build.
   */
  fadeDown(): void {
    if (this.fadingDown || this.keep === null) return
    this.fadingDown = true
    const stage = this.keep.stage
    for (let k = 0; k < this.keptFades.length; k++) {
      const { from, down } = this.keptFades[k] as KeptFade
      if (down === null) continue
      from.fadePorts = down.ports
      from.fadeIos = down.ios
      from.fadeSources = down.sources
      from.fadeTargets = down.targets
      if (from.fadeTotal === 0) {
        from.fadeTotal = this.fadeFrames
        from.fadeLevel = from.fadeTotal
      }
      if (from.fadeDir === 0) stage.fading++
      from.fadeDir = -1
    }
  }

  /** The build is dropped (replaced, or its owner gone): the running nodes it faded down come back up. */
  fadeBack(): void {
    if (!this.fadingDown || this.keep === null) return
    this.fadingDown = false
    const stage = this.keep.stage
    for (let k = 0; k < this.keptFades.length; k++) {
      const { from, down } = this.keptFades[k] as KeptFade
      if (down === null || from.fadeDir !== -1) continue
      if (from.fadeLevel < from.fadeTotal) from.fadeDir = 1
      else {
        from.fadeDir = 0
        stage.fading--
      }
    }
  }

  /** Every running node this build faded down is at 0: the install changes nothing that still enters a state. */
  get fadedDown(): boolean {
    for (let k = 0; k < this.keptFades.length; k++) {
      const { from, down } = this.keptFades[k] as KeptFade
      if (down !== null && from.fadeLevel > 0) return false
    }
    return true
  }

  /**
   * At the install over a running graph that has played (ADR-0010 rule 3): a node made new that keeps its input in its state fades every
   * audio input up from 0 over the duck's 5 ms; a kept one fades the inputs the install changed up from where they went down (0, with the
   * duck), and one whose fade was running when the install came carries it on, where it was. A voice copy that starts a note while not
   * sounding, or is reset, ends the fade. With `inputSilent` (an insert graph whose owner's output is all the way down at this install,
   * its own duck at 0), a node whose faded inputs read only that input needs no fade: they are 0 here and rise with the owner's fade,
   * and a second ramp in series would double the bend where the two end.
   */
  startFades(inputSilent = false): void {
    let fading = 0
    for (let k = 0; k < this.fades.length; k++) {
      const node = this.fades[k] as RunningNode
      if (inputSilent && this.onInput[k] === true) continue
      node.fadeLevel = 0
      node.fadeDir = 1
      fading++
    }
    for (let k = 0; k < this.keptFades.length; k++) {
      const { node, from, down, onInput } = this.keptFades[k] as KeptFade
      // Its changed inputs are all unwired now: nothing to fade up, the node at rest.
      if (node.fadeTotal === 0) continue
      if (inputSilent && onInput && from.fadeDir !== 1) continue
      node.fadeLevel = from.fadeTotal === 0 ? node.fadeTotal : from.fadeLevel
      node.fadeDir = down !== null || from.fadeDir !== 0 ? 1 : 0
      if (node.fadeLevel >= node.fadeTotal) {
        node.fadeLevel = node.fadeTotal
        node.fadeDir = 0
      }
      if (node.fadeDir !== 0) fading++
    }
    this.running.fading = fading
  }

  /** The running stage, once every node is made (the same object on every call). */
  get running(): RunningStage {
    if (this.stage) return this.stage
    if (!this.done) throw new Error('a stage is read before all its nodes are made')
    const nodes = this.nodes
    const blockNodes = nodes.reduce((count, node) => count + (node.blockMode ? 1 : 0), 0)
    const byId = new Map<string, RunningNode>()
    for (let n = 0; n < nodes.length; n++) byId.set((nodes[n] as RunningNode).id, nodes[n] as RunningNode)
    this.stage = { nodes, byId, context: this.context, routes: this.routes, fresh: true, blockNodes, frameContext: this.frameContext, fullRate: false, fading: 0 }
    return this.stage
  }
}

/**
 * Creates every node of `plan` and resolves its buffers to views of `pool` at once (`StageBuild`, every step): `voice` is the voice
 * instantiated, -1 outside a voice stage, and `lane` its unison lane.
 */
export const instantiateStage = (
  plan: PlanStage,
  buffers: readonly PlanBuffer[],
  pool: BufferPool,
  context: StageContext,
  voice = -1,
  lane = 0,
): RunningStage => {
  const build = new StageBuild(plan, buffers, pool, context, null, voice, lane)
  while (!build.done) build.step()
  return build.running
}
