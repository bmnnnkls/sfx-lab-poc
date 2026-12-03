import { DEFAULT_TEMPO, GROUP_IN_TYPE, LIVE_INPUTS, MASTER_IN_TYPE, MAX_BLOCK_FRAMES, MAX_CHANNELS, RETURN_IN_TYPE, TRACK_IN_TYPE, type DownmixMatrix, type DspNode, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamLatch, type PortSpec, type TrackExpression, downmixMatrix, layoutOf, requireNodeDefinition } from '../dsp'
import { followsChannels } from '../patch'
import type { SampleLookup } from '../sample'
import { adoptDormancy, makeDormancy, markUnheard } from './dormancy'
import type { RouteRef, RunningNode, RunningStage, RunningSum, StageContext } from './executor'
import type { BuildPart } from './graph-build'
import { type StageMatch, keepsInput, readsAt } from './install-match'
import { RunningTable } from './param-table'
import { NODE_FORWARD, listensForSilence } from './plan-dormancy'
import type { PlanNode, PlanScope, PlanStage, PlanSum } from './plan'
import { readFlags } from './plan-reads'
import type { BufferPool, PlanBuffer } from './pool'
import { FADE_EXIT, FADE_INNER, FADE_NONE, POINT_CROSSING, POINT_PORT, POINT_SINK, type RunningChain, type RunningPoint, type RunningScopes, type RunningSinkInput, type ScopeSkip, type ScopeSum, flagAll, refresh as refreshScopes, resyncScopes, scratchViews } from './scope'
import { CLOCK_CLOSED, CLOCK_FRAMES, CLOCK_SLOTS, type Listening, NO_BYTE, type StageSilence } from './silence'
import { NO_LIVE, liveOf, refreshRouting } from './routing'
import { NO_REASONS, settleAll } from './suspend'
import { CLOCK_START, type BoundaryHold, FIRST, FOLLOW, HOLD_AWAY, HOLD_EVENTS, type HoldLink, type Holder, RESTLESS, RunningSwitch, SCOPE_SLOTS, SWITCH_EVENTS, SWITCH_SLOTS, SumAlias, type SwitchInputs, type SwitchSpec, type SwitchTail, ensureTailValues, leftOut, linkCurve, linkPhaseNow, mayPass, notify, recountSwitches, refreshAlias, respanSwitch, setSwitchStored, settle, settleRebypassed, settleRescoped } from './switch'
import { BypassLine, type BypassPair, RunningBypass } from './switch-bypass'
import { fadeCurve, fadeTurn } from './switch-fade'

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
    ios: ios.map((io): NodeIO => ({ inputs: io.inputs.map((channels, p) => (channels === null || ports[p] !== 1 ? channels : channels.map(scratchOf))), outputs: io.outputs, read: io.read })),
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
  // Its scopes as they are: an install keeps a use's part by its id (`StageBuild.makeScope`).
  ...plan,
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
  midBlock: false,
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

/** A switch's fade when its definition declares none (ADR-0008 rule 4), in ms: the install's (`INSTALL_FADE_SECONDS`). */
const SWITCH_FADE_MS = INSTALL_FADE_SECONDS * 1000
/** The longest fade a definition may declare (ADR-0005 `fadeMs`). */
const MAX_SWITCH_FADE_MS = 20

/**
 * Each plan node's tail cache (`SwitchTail`): its declaration, its instances' setups, and its tail at the plan's values, in frames (the
 * longest of its instances'), worked out once per plan node where it is built, shared by every copy of it and never written after: each
 * copy's switch keeps its own cache from it (`RunningSwitch.tailAt`).
 */
const switchTails = new WeakMap<PlanNode, SwitchTail>()
const switchTailOf = (node: PlanNode, definition: NodeDefinition): SwitchTail => {
  ensureTailValues(node.values.length)
  let tail = switchTails.get(node)
  if (tail === undefined) {
    const declare = definition.tailSeconds
    const at = new Float64Array(node.values.length + 1)
    at.set(node.values, 1)
    const values = Float64Array.from(node.values)
    if (declare !== undefined) for (const setup of node.setups) at[0] = Math.max(at[0] as number, Math.ceil(declare(setup, values) * setup.sampleRate))
    tail = { declare, setups: node.setups, at }
    switchTails.set(node, tail)
  }
  return tail
}

/** Where a buffer's silent state is, for a reader's `Listening` (`StageBuild.producerOf`): its producer's columns. */
interface Producer {
  readonly bytes: Uint8Array
  readonly at: number
  readonly sw: RunningSwitch | null
  readonly paired: boolean
  readonly entry: boolean
  readonly lives: Int32Array
  readonly liveAt: number
  readonly outBit: number
  readonly through: Listening | null
}

/** No routing node writes it: no masks. */
const NO_LIVES = new Int32Array(0)
/** A stage without routing nodes: no `Listening` to pass silence through. */
const NO_THROUGHS: Array<Listening | null> = []

/**
 * What every copy of a plan node shares of its `Listening` (`StageBuild.listeningOf`). It holds numbers only, so it keeps no build alive,
 * and it goes with its plan node.
 *
 * * `buffers` and `ports` follow from the plan alone: the buffers its wired audio inputs read (a sum's every source) and the input port
 *   each one reaches. They are the same in every copy.
 * * `columns` are the numbers the last copy made. A copy shares one only where its own numbers are equal (`columnOf`). They can differ: a
 *   producer has a byte of reasons, or its pairs, in a copy built over a running graph and none in a copy made whole.
 *
 * What belongs to one copy (its bytes, its switches, its masks, a routing node's own `Listening`) is never here.
 */
interface ListeningShared {
  readonly buffers: readonly number[]
  readonly ports: Int32Array
  readonly columns: Array<Int32Array | undefined>
}
const listeningShared = new WeakMap<PlanNode, ListeningShared>()
/** The same for a routing node's own (`byPort`): a buffer is there once per port it reaches. A routing node is in this cache only, and any other node in the one above only, never in both (`listensForSilence` leaves routing nodes out). */
const listeningSharedByPort = new WeakMap<PlanNode, ListeningShared>()
const listeningSharedOf = (node: PlanNode, definition: NodeDefinition, byPort: boolean): ListeningShared => {
  const cache = byPort ? listeningSharedByPort : listeningShared
  let found = cache.get(node)
  if (found === undefined) {
    const buffers: number[] = []
    const ports: number[] = []
    node.inputs.forEach((buffer, port) => {
      if (buffer < 0 || definition.inputs[port]?.carries !== 'audio') return
      const sum = node.sums.find((candidate) => candidate.target === buffer)
      for (const source of sum === undefined ? [buffer] : sum.sources) {
        if (!byPort && buffers.includes(source)) continue
        buffers.push(source)
        ports.push(port)
      }
    })
    found = { buffers, ports: Int32Array.from(ports), columns: [undefined, undefined, undefined, undefined, undefined] }
    cache.set(node, found)
  }
  return found
}

/** The columns of numbers that a copy works out (`ListeningShared.columns`). */
const LISTEN_AT = 0
const LISTEN_PAIRED = 1
const LISTEN_SCAN_AT = 2
const LISTEN_LIVE_AT = 3
const LISTEN_OUT_BITS = 4
/** A copy's numbers while its `Listening` is made, a list per column: numbers only, read nowhere else, as long as the widest node's. */
const listenScratch: readonly number[][] = [[], [], [], [], []]

/** Column `which` of a copy, its first `count` numbers in `listenScratch`: the plan node's, where every number is equal, else a new one. */
const columnOf = (columns: Array<Int32Array | undefined>, which: number, count: number): Int32Array => {
  const values = listenScratch[which] as number[]
  const found = columns[which]
  if (found !== undefined && found.length === count) {
    let k = 0
    while (k < count && found[k] === values[k]) k++
    if (k === count) return found
  }
  const made = new Int32Array(count)
  for (let k = 0; k < count; k++) made[k] = values[k] as number
  columns[which] = made
  return made
}

/** `values`, or, where every one is `value`, one list of that length for every such node (`lists`, by length), only read. */
const uniform = <T>(lists: Array<readonly T[]>, value: T, values: readonly T[]): readonly T[] => (values.every((each) => each === value) ? (lists[values.length] ??= values) : values)
const NO_SCANS: Array<readonly Uint8Array[]> = []
const NO_MASKS: Array<readonly Int32Array[]> = []
const NONE_THROUGH: Array<ReadonlyArray<Listening | null>> = []

/** Each plan stage's nodes by their output buffers: which node writes a buffer (`StageBuild.switchOf`), worked out once per plan stage. */
const producerIndexes = new WeakMap<PlanStage, ReadonlyMap<number, number>>()
const producerIndexOf = (plan: PlanStage): ReadonlyMap<number, number> => {
  let found = producerIndexes.get(plan)
  if (found === undefined) {
    const index = new Map<number, number>()
    plan.nodes.forEach((node, n) => {
      for (const buffer of node.outputs) index.set(buffer, n)
    })
    found = index
    producerIndexes.set(plan, found)
  }
  return found
}

/**
 * The scratch views every switch's input fade reads into (`SwitchInputs`), shared by every node of every graph: a node fills them just
 * before it runs and nothing reads them after, so one set serves all. Grown where a node that needs more is built, never in a block.
 */
const switchScratch: Float32Array[] = []
const switchScratchAt = (index: number): Float32Array => {
  while (switchScratch.length <= index) switchScratch.push(new Float32Array(MAX_BLOCK_FRAMES))
  return switchScratch[index] as Float32Array
}

/** A switch's input fade views over `ios` for the input ports in `ports`, on the shared scratch (`switchScratchAt`), one per source view. */
const switchInputsOf = (ios: readonly NodeIO[], ports: Uint8Array): SwitchInputs => {
  const sources: Float32Array[] = []
  const targets: Float32Array[] = []
  const scratchOf = (view: Float32Array): Float32Array => {
    const at = sources.indexOf(view)
    if (at >= 0) return targets[at] as Float32Array
    const scratch = switchScratchAt(sources.length)
    sources.push(view)
    targets.push(scratch)
    return scratch
  }
  return {
    ios: ios.map((io): NodeIO => ({ inputs: io.inputs.map((channels, p) => (channels === null || ports[p] !== 1 ? channels : channels.map(scratchOf))), outputs: io.outputs, read: io.read })),
    sources,
    targets,
  }
}

/** A kept node's parameter, as a build pending records the sets it hears (`StageBuild.adopt`'s `storedSets`). */
export const storedKey = (nodeId: string, paramId: string): string => `${nodeId}\u0000${paramId}`

/** Each plan node's key and stored value per bound parameter (`storedChanges`), made once per plan node, shared by every copy. */
const storedEntries = new WeakMap<PlanNode, Map<number, { readonly key: string; readonly stored: Float64Array }>>()
const storedEntryOf = (node: PlanNode, definition: NodeDefinition, param: number): { readonly key: string; readonly stored: Float64Array } => {
  let byParam = storedEntries.get(node)
  if (byParam === undefined) {
    byParam = new Map()
    storedEntries.set(node, byParam)
  }
  let entry = byParam.get(param)
  if (entry === undefined) {
    entry = { key: storedKey(node.id, definition.params[param]?.id ?? ''), stored: Float64Array.of(node.values[param] as number) }
    byParam.set(param, entry)
  }
  return entry
}

/** The new plan stores another value than the running plan (`stored`, `was`), as `Automation.share` tests it: NaN equals NaN. */
const storedDiffers = (stored: number, was: number): boolean => !(stored === was || (stored !== stored && was !== was))

/** No parameter set while a build was pending. */
const NO_KEYS: ReadonlySet<string> = new Set<string>()

/** A stage's bindings that hold when it has none, and a build's: never written. */
const NO_LINKS: readonly HoldLink[] = []
const NO_HELD: readonly HeldBinding[] = []

/**
 * A stage copy's clock (`RunningStage.clock`): the frames it has rendered, no block yet in which nothing it reads was silent
 * (`silence.ts`'s `CLOCK_CLOSED`), the clock at its last start from silence (`switch.ts`'s `CLOCK_START`), and no block before. A
 * stage just made has rendered nothing: its next block is a first block. One made over a running copy takes that copy's clock at the
 * install (`adopt`), so it is in its first block exactly when that copy is.
 */
const stageClock = (): Float64Array => {
  const clock = new Float64Array(CLOCK_SLOTS)
  clock[CLOCK_CLOSED] = -1
  return clock
}


/** A stage's bound switches when it has none: never written. */
const NO_SWITCH_NODES: readonly RunningNode[] = []

/** Each plan node's `SwitchSpec`, shared by every copy of it. */
const switchSpecs = new WeakMap<PlanNode, SwitchSpec>()

/** A switch's paired output buffers, per plan switch (`pairedBuffersOf`), shared by every copy; what one without pairs has; no outputs. */
const pairedBuffersCache = new WeakMap<NonNullable<PlanNode['switch']>, readonly number[]>()
const pairedBuffersOf = (plan: NonNullable<PlanNode['switch']>): readonly number[] => {
  let found = pairedBuffersCache.get(plan)
  if (found === undefined) {
    found = plan.bypass?.pairs.map((pair) => pair.output) ?? NO_BUFFERS
    pairedBuffersCache.set(plan, found)
  }
  return found
}
const NO_BUFFERS: readonly number[] = []
const NO_OUTPUTS: ReadonlyArray<readonly Float32Array[]> = []

/** What a switch without bindings reads: nothing. */
const NO_SOURCES: ReadonlyArray<readonly Float32Array[]> = []
const NO_MATRICES: ReadonlyArray<DownmixMatrix | null> = []

/** A switch's last wiring entry, its bindings' (`PlanNode.wiring`), or null for one without a binding. */
const switchWiring = (node: PlanNode): string | null => (node.switch !== undefined && node.switch.bindings.length > 0 ? (node.wiring[node.wiring.length - 1] ?? null) : null)

/** A reader's binding of this build whose source has a switch (`HoldLink`), and its table (null for a switch's own binding). */
interface HeldBinding {
  readonly link: HoldLink
  readonly table: RunningTable | null
}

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

/**
 * What counts as an instance's outputs where they are faded, cleared, filled (block mode) and asked about before it stops, by port: those
 * something reads (`NodeIO.read`); all of them for a node that may stop when nothing arrives, whose check reads all (`listensForSilence`).
 */
const keptOutputs = ({ outputs, read }: NodeIO, all: boolean): NodeIO['outputs'] => (all || read.every((flag) => flag === 1) ? outputs : outputs.filter((_, p) => read[p] === 1))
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

/** The uses a reader crosses to read a buffer (`StageBuild.scopeChain`): their switches, outermost first, and which ports are paired. */
export interface ScopeChain {
  readonly scopes: readonly RunningSwitch[]
  readonly paired: Uint8Array
}

/** A use's switch spec, once per plan scope (`StageBuild.scopeSpecOf`). */
const scopeSpecs = new WeakMap<PlanScope, SwitchSpec>()

/** A point's scratch for its readers inside (the frames from before its fade, `RunningPoint.pre`), shared by every copy of the stage. */
const preViews = new WeakMap<PlanScope, Float32Array[][]>()
const preViewsOf = (scope: PlanScope, p: number, channels: number): Float32Array[] => {
  let found = preViews.get(scope)
  if (found === undefined) {
    found = []
    preViews.set(scope, found)
  }
  return (found[p] ??= scratchViews(channels))
}

/** A node that hands what it reads out of the graph as it runs (a *Send*: no output, not an indicator, not a sink): it fades its input. */
const handsOut = (definition: NodeDefinition): boolean => definition.sideEffects === true && definition.indicator !== true && definition.sink !== true && definition.outputs.length === 0

/** A kept switch's latency line of the pair `key` (`BypassPair.key`), null for none. */
const keptLine = (kept: RunningSwitch | null, key: string): BypassLine | null => {
  const pairs = kept?.bypass?.pairs
  if (pairs === undefined) return null
  for (const pair of pairs) if (pair.key === key) return pair.line
  return null
}

/** Every bypass with a latency line of a stage's switches and its uses' points (`RunningStage.lines`). */
const linesOf = (switches: readonly RunningNode[], scopes: RunningScopes | null): RunningBypass[] => {
  const found: RunningBypass[] = []
  for (const node of switches) {
    const bypass = node.switch?.bypass ?? null
    if (bypass !== null && bypass.latent && node.runs.length > 0) found.push(bypass)
  }
  if (scopes !== null) for (const chain of scopes.chains) for (const point of chain.points) if (point.bypass !== null && point.latent && !found.includes(point.bypass)) found.push(point.bypass)
  return found
}

/** A point's kind as the runtime reads it (`RunningPoint.kind`). */
const pointKind = (kind: PlanScope['points'][number]['kind']): number => (kind === 'crossing' ? POINT_CROSSING : kind === 'sink' ? POINT_SINK : POINT_PORT)

/** A use's fade's gains and its leftover's for a block, shared by every copy of the stage (each copy works them out in its own run). */
const scopeScratch = new WeakMap<PlanScope, { readonly gains: Float64Array; readonly inGains: Float64Array; readonly lefts: Float64Array }>()
const scopeScratchOf = (scope: PlanScope): { readonly gains: Float64Array; readonly inGains: Float64Array; readonly lefts: Float64Array } => {
  let found = scopeScratch.get(scope)
  if (found === undefined) {
    found = { gains: new Float64Array(MAX_BLOCK_FRAMES), inGains: new Float64Array(MAX_BLOCK_FRAMES), lefts: new Float64Array(MAX_BLOCK_FRAMES) }
    scopeScratch.set(scope, found)
  }
  return found
}

/** What a stage's module uses come to by the plan alone (`PlanStage.scopes`): made once per plan stage, shared by its copies, only read. */
interface ScopeTables {
  /** The points on each buffer that has any, as `[scope, point]`, innermost use first: the stage's chains, in the order of their index. */
  readonly chainsOf: ReadonlyMap<number, ReadonlyArray<readonly [number, number]>>
  /** Per chain and count of its innermost uses crossed (from 1): their places on it, outermost first, and which of their ports are paired. */
  readonly crossings: ReadonlyMap<number, { readonly index: number; readonly crossed: readonly Int32Array[]; readonly paired: readonly Uint8Array[] }>
  /** `RunningPoint.outer`, per use. */
  readonly outer: readonly Int32Array[]
  /** `RunningChain.producer`, `around` and `levelOf`, per chain. */
  readonly producer: Int32Array
  readonly chainAround: readonly Int32Array[]
  readonly levelOf: readonly Int32Array[]
  /** `RunningScopes`' lists of the same names. */
  readonly members: ReadonlyArray<readonly number[]>
  readonly around: ReadonlyArray<Int32Array | null>
  readonly produces: ReadonlyArray<Int32Array | null>
  readonly swaps: ReadonlyArray<Int32Array | null>
  readonly gains: readonly Float64Array[]
  readonly inGains: readonly Float64Array[]
  readonly lefts: readonly Float64Array[]
  readonly scopeChains: readonly Int32Array[]
  readonly chainNodes: readonly Int32Array[]
  /** `RunningScopes.scopeSkips`, worked out with the first copy's sums (`finishScopes`), which are the plan's. */
  scopeSkips: readonly Int32Array[] | null
}

const scopeTables = new WeakMap<PlanStage, ScopeTables>()
const scopeTablesOf = (plan: PlanStage, scopes: readonly PlanScope[]): ScopeTables => {
  const made = scopeTables.get(plan)
  if (made !== undefined) return made
  const nodes = plan.nodes
  const pointAt = ([s, p]: readonly [number, number]): PlanScope['points'][number] => (scopes[s] as PlanScope).points[p] as PlanScope['points'][number]
  const chainsOf = new Map<number, Array<readonly [number, number]>>()
  scopes.forEach((scope, s) => scope.points.forEach((point, p) => {
    const found = chainsOf.get(point.buffer) ?? []
    found.push([s, p])
    chainsOf.set(point.buffer, found)
  }))
  const depth = (s: number): number => (scopes[s] as PlanScope).id.split('/').length
  for (const found of chainsOf.values()) found.sort((a, b) => depth(b[0]) - depth(a[0]))
  const entries = [...chainsOf.values()]
  const crossings = new Map([...chainsOf].map(([buffer, points], index) => {
    const crossed = points.map((_, m) => Int32Array.from({ length: m + 1 }, (__, k) => m - k))
    return [buffer, { index, crossed, paired: crossed.map((places) => Uint8Array.from(places, (j) => {
      const point = pointAt(points[j] as readonly [number, number])
      return point.paired && point.kind === 'port' ? 1 : 0
    })) }] as const
  }))
  const around = nodes.map((_, n) => {
    const found: number[] = []
    for (let s = 0; s < scopes.length; s++) if ((scopes[s] as PlanScope).members.includes(n)) found.push(s)
    return found.length === 0 ? null : Int32Array.from(found)
  })
  const producer = Int32Array.from(entries, (points) => pointAt(points[0] as readonly [number, number]).producer)
  const levelOf = entries.map((points) => {
    const levels = new Int32Array(scopes.length).fill(-1)
    points.forEach(([s], j) => {
      levels[s] = j
    })
    return levels
  })
  const swaps: number[][] = nodes.map(() => [])
  const chainNodes = entries.map((_, c) => new Set<number>([producer[c] as number]))
  entries.forEach((points, c) => {
    points.forEach((at, level) => {
      for (const reader of pointAt(at).readers) {
        ;(swaps[reader] as number[]).push(c, level)
        ;(chainNodes[c] as Set<number>).add(reader)
      }
    })
  })
  const tables: ScopeTables = {
    chainsOf,
    crossings,
    outer: scopes.map((scope) => Int32Array.from(scopes.flatMap((other, o) => (scope.id.startsWith(`${other.id}/`) ? [o] : [])))),
    producer,
    chainAround: entries.map((_, c) => around[producer[c] as number] ?? new Int32Array(0)),
    levelOf,
    members: scopes.map((scope) => scope.members),
    around,
    produces: nodes.map((_, n) => {
      const found = entries.flatMap((__, c) => (producer[c] === n ? [c] : []))
      return found.length === 0 ? null : Int32Array.from(found)
    }),
    swaps: swaps.map((found) => (found.length === 0 ? null : Int32Array.from(found))),
    gains: scopes.map((scope) => scopeScratchOf(scope).gains),
    inGains: scopes.map((scope) => scopeScratchOf(scope).inGains),
    lefts: scopes.map((scope) => scopeScratchOf(scope).lefts),
    scopeChains: scopes.map((_, s) => Int32Array.from(levelOf.flatMap((levels, c) => ((levels[s] as number) >= 0 ? [c] : [])))),
    chainNodes: chainNodes.map((found) => Int32Array.from(found)),
    scopeSkips: null,
  }
  scopeTables.set(plan, tables)
  return tables
}

/** A use's stand-in's fixed parts (`StageBuild.makeScope`): `active` its one parameter, bound or not, never a table. */
const SCOPE_PARAMS: ReadonlyMap<string, number> = new Map([['active', 0]])
const SCOPE_PARAM_IDS: readonly string[] = ['active']
const BOUND_ONE = Uint8Array.of(1)
const FREE_ONE = Uint8Array.of(0)
const NO_TABLE_ONE = Int16Array.of(-1)
const SCOPE_LATCHES: ReadonlyArray<ParamLatch | undefined> = [undefined]
const SCOPE_LATCHED: readonly number[] = [0]
const NO_RUNS: readonly DspNode[] = []
const NO_SCOPE_SUMS: readonly ScopeSum[] = []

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
  /** Which node writes a buffer, by index (`producerIndexOf`, shared by every copy). */
  private readonly producers: ReadonlyMap<number, number>
  /**
   * The bindings of this copy's readers whose source has a switch, and its sums' sources that such a node writes: what an install or a
   * copy placed after it settles (`settleHolds`), then forgets (`forget`).
   */
  private heldBindings: HeldBinding[] | null = null
  private skippedSums: Array<{ readonly skip: Uint16Array; readonly k: number; readonly source: RunningSwitch; readonly alias: SumAlias | null; readonly paired: boolean }> = []
  /** Those of its bindings whose source is a switch of this stage or of the global stage: the running stage's `holds` (made at the first). */
  private holdLinks: HoldLink[] | null = null
  /** The stage's `switchEvents` (`switch.ts`), shared by its switches and its bindings that hold; and its clock. */
  private readonly switchEvents = new Int32Array(SWITCH_EVENTS)
  private readonly clock = stageClock()
  /**
   * Its kept bound parameters (a table carried on, or a bound switch) whose stored value the new plan changes, and that value: taken at
   * the install unless the parameter was set while the build was pending (ADR-0008 rule 5's stored value follows the rules an unbound
   * parameter's value follows, I4a's `Automation.share`; a voice built later takes it from the first voice, `Automation.joinStage`).
   */
  private storedChanges: Array<{ readonly key: string; readonly table: RunningTable | null; readonly sw: RunningSwitch | null; readonly stored: Float64Array }> | null = null
  /** Its kept switches whose fade's span changed, and the running one's span: mapped at the install (`respanSwitch`). */
  private respans: Array<{ readonly sw: RunningSwitch; readonly from: number }> | null = null
  /**
   * Its kept switches whose `whenInactive` the new plan changes: their readers' bindings of a paired output settle again at the install
   * (`notify`), the output running now while the node is bypassed, or not.
   */
  private rebypassed: Array<{ readonly made: RunningSwitch; readonly kept: RunningSwitch }> | null = null
  /** Every switch's state of this copy, one after another (`nextSwitchState`), and how many are made. */
  private switchStates: Float64Array | null = null
  private switchesMade = 0
  /**
   * The module uses' parts in this copy (`PlanStage.scopes`, `scope.ts`): each one's stand-in node and switch, made with the build (a
   * kept one's state, values and lines the running one's), finished with the stage (`finishScopes`). Empty without scopes.
   */
  private readonly scopeNodes: RunningNode[] = []
  private readonly scopePoints: RunningPoint[][] = []
  /** A kept use whose `whenInactive` the new plan changes: its readers settle again at the install (`adopt`). */
  private readonly rescoped: Array<{ readonly made: RunningSwitch; readonly kept: RunningSwitch }> = []
  /** A kept use whose stored `active` the new plan changes: set at the install, as a kept node's value is. */
  private readonly scopeStored: Array<{ readonly node: RunningNode; readonly value: Float64Array }> = []
  /** The sums of this copy that read a point of this stage across a use's boundary: left out while it is silent for them (`ScopeSkip`). */
  private readonly boundarySums: ScopeSkip[] = []
  /** What its uses come to by the plan alone (`scopeTablesOf`); null without scopes. */
  private readonly scopeTables: ScopeTables | null
  /** The chain of uses a reader of another stage's buffer crosses (the global stage's, `scopeChain`). */
  outerScopes: ((reader: string, buffer: number) => ScopeChain | null) | null = null
  /**
   * The build of the stage whose buffers this one reads besides its own (an instrument's global stage, for its voice and shared
   * stages): where the silent state of such a buffer is (`silence.ts`). Set before the first node is made; null for none.
   */
  upstream: StageBuild | null = null
  /** The build of the stage this one's walk reads the readers of (an instrument's shared stage, for a voice copy); null for none. */
  across: StageBuild | null = null
  /**
   * The stage's entries that are buffers no node writes (an instrument's shared stage: its `sum` boundaries' targets): the place of a
   * buffer among them, −1 for one that is none, and how many there are. An insert graph's one entry is its input, which its entry nodes
   * (*Track in*, *Return in*, *Group in*, *Master in*) hand on. Set before the first node is made.
   */
  entryOf: ((buffer: number) => number) | null = null
  entryCount = 1
  /** The entry scans' bytes (`StageSilence.entries`), made at the first node that reads one. */
  private entryBytes: Uint8Array | null = null
  /** The stage's bytes of reasons (`RunningStage.reasons`), made here so that a node that listens can be given its producers' places. */
  private readonly reasonBytes: Uint8Array
  /** How many of its nodes may stop when nothing arrives (`RunningNode.listens`). */
  private listeners = 0
  /**
   * Its routing nodes (ADR-0008 rule 11, `routing.ts`), where the plan has one: per node the ports its instance says it reads and writes
   * (`DspNode.live`, `NO_LIVE` for any other node) and the bits of its wired inputs, made here so a reader's `Listening` can be given
   * them; the routing nodes by their place; and each one's own `Listening` over its audio inputs, which silence passes through. Null
   * (and empty) without one.
   */
  private readonly liveWords: Int32Array | null
  private readonly wiredWords: Int32Array | null
  private readonly routingNodes: number[] = []
  private readonly throughs: Array<Listening | null>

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
    /**
     * What a binding of a buffer of another stage holds by (ADR-0008 rule 5): the switch of the global stage's node writing it, for an
     * instrument's voice and shared stages, or a `newest` boundary's hold (`BoundaryHold`), for its shared stage; a sum leaves out only a
     * switch's outputs (`switchOf`). Null: only this stage's nodes.
     */
    private readonly outer: ((buffer: number) => RunningSwitch | BoundaryHold | null) | null = null,
  ) {
    this.copy = voice < 0 ? 0 : voice * pool.lanes + lane
    // A byte per node where something can keep one from its turn (a use, dormancy, silence), or could in the graph an install keeps its
    // nodes from (what they carry is settled at the install): `suspend.ts`.
    this.reasonBytes = plan.scopes !== undefined || plan.dormancy !== undefined || keep !== null ? new Uint8Array(plan.nodes.length) : NO_REASONS
    const routes = plan.nodes.some((node) => requireNodeDefinition(node.type).routing === true)
    this.liveWords = routes ? new Int32Array(plan.nodes.length).fill(NO_LIVE) : null
    this.wiredWords = routes ? new Int32Array(plan.nodes.length) : null
    this.throughs = routes ? new Array<Listening | null>(plan.nodes.length).fill(null) : NO_THROUGHS
    this.producers = producerIndexOf(plan)
    this.frameContext = stageContext(context.sampleRate, context.samples, context.expression)
    this.frameContext.frames = 1
    this.units = nodeUnits === null ? plan.nodes.length : nodeUnits.reduce((sum, units) => sum + units, 0)
    this.sharesValues = new Uint8Array(plan.nodes.length)
    let widest = 0
    for (let n = 0; n < plan.nodes.length; n++) widest = Math.max(widest, (plan.nodes[n] as PlanNode).inputs.length)
    this.portScratch = new Uint8Array(widest)
    this.changedScratch = new Uint8Array(widest)
    const scopes = plan.scopes
    this.scopeTables = scopes === undefined ? null : scopeTablesOf(plan, scopes)
    if (scopes !== undefined) {
      const states = new Float64Array(scopes.length * SWITCH_SLOTS)
      for (let s = 0; s < scopes.length; s++) this.makeScope(scopes[s] as PlanScope, s, states.subarray(s * SWITCH_SLOTS, (s + 1) * SWITCH_SLOTS))
    }
  }

  /**
   * A use's part in this copy (`PlanScope`): its stand-in node, which holds its `active` value at index 0 and its switch (no instances, no
   * tables), and its points' pairs, made only where a bypass can be heard (as a node's, `bypassOf`). A kept use (the running plan's of the
   * same id in this stage) shares its state, its value and its lines, and its holds while its socket wires are the same.
   */
  private makeScope(scope: PlanScope, s: number, slice: Float64Array): void {
    const keep = this.keep
    const runningPlan = keep === null ? null : keep.match.running
    const at = runningPlan?.scopes?.findIndex((candidate) => candidate.id === scope.id) ?? -1
    const was = at < 0 ? null : ((runningPlan as PlanStage).scopes as readonly PlanScope[])[at] as PlanScope
    const from = at < 0 || keep === null || keep.stage.scopes === null ? null : ((keep.stage.scopes.nodes[at] as RunningNode | undefined) ?? null)
    const kept = from?.switch ?? null
    const sources = scope.bindings.length === 0 ? NO_SOURCES : scope.bindings.map((buffer) => this.views(buffer))
    const spec = this.scopeSpecOf(scope, sources)
    const values = from !== null ? from.values : Float64Array.of(scope.value)
    const state = kept?.state ?? RunningSwitch.initState(slice, spec.span, 0, scope.value, spec.bypass ? spec.total : 0)
    // The points' scratch and the pairs passing to each, built where they can be heard.
    const declared = scope.bypass
    const build = declared !== undefined && (declared.on || declared.pairs.some((pair) => pair.latency > 0) || (kept !== null && mayPass(kept)))
    const points: RunningPoint[] = []
    const all: BypassPair[] = []
    scope.points.forEach((point, p) => {
      const views = this.views(point.buffer)
      const pairs: BypassPair[] = []
      const sums: ScopeSum[] = []
      if (build && declared !== undefined) {
        declared.pairs.forEach((pair) => {
          if (pair.point !== p) return
          const input = this.views(pair.input)
          const matrix = input.length === views.length ? null : downmixMatrix(layoutOf(input.length), layoutOf(views.length))
          // The kept use's line of the same pair (its ports and what it passes: `PlanScopePair.key`), never one by its place in a list.
          const old = keptLine(kept, pair.key)
          const line = pair.latency <= 0 ? null : old !== null && old.latency === pair.latency && old.rings.length === views.length ? old : new BypassLine(pair.latency, views.length)
          const made = { inputs: input, outputs: views, matrix, line, key: pair.key }
          pairs.push(made)
          all.push(made)
          for (const sum of declared.sums) if (sum.target === pair.input) sums.push({ targets: this.views(sum.target), sources: sum.sources.map((source) => this.views(source)), downmix: sum.downmix ?? sum.sources.map(() => null) })
        })
      }
      const latent = pairs.some((pair) => pair.line !== null)
      points.push({
        scope: s,
        kind: pointKind(point.kind),
        bypass: pairs.length === 0 ? null : new RunningBypass(pairs, latent),
        sums: sums.length === 0 ? NO_SCOPE_SUMS : sums,
        latent,
        pre: point.readers.length === 0 ? null : preViewsOf(scope, p, views.length),
        outer: (this.scopeTables as ScopeTables).outer[s] as Int32Array,
      })
    })
    const bypass = all.length === 0 ? null : new RunningBypass(all, all.some((pair) => pair.line !== null))
    const sameWires = kept !== null && was !== null && was.wiring === scope.wiring && kept.sources.length === scope.bindings.length
    const sw = new RunningSwitch(spec, values, sources, state, sameWires ? (kept as RunningSwitch).holds : null, NO_OUTPUTS, this.switchEvents, null, bypass, NO_OUTPUTS, NO_BUFFERS)
    // A kept use whose `whenInactive` changes: its running readers settle again at the install (`settleRescoped`), as a node's do.
    if (kept !== null && kept.spec.bypass !== spec.bypass) this.rescoped.push({ made: sw, kept })
    // A kept use that now fades inner inputs too, or no longer does: its level goes onto the new span at the install (`respanSwitch`).
    if (kept !== null && kept.span !== spec.span) (this.respans ??= []).push({ sw, from: kept.span })
    if (was !== null && from !== null && storedDiffers(scope.value, was.value)) this.scopeStored.push({ node: from, value: Float64Array.of(scope.value) })
    const bound = scope.bindings.length > 0
    const node: RunningNode = {
      id: scope.id,
      runs: NO_RUNS,
      playing: { sampleId: null, trackId: null, tuningId: null },
      ios: NO_IOS,
      params: SCOPE_PARAMS,
      paramIds: SCOPE_PARAM_IDS,
      bound: bound ? BOUND_ONE : FREE_ONE,
      tableOf: NO_TABLE_ONE,
      tables: NO_TABLES,
      values,
      buffers: [null],
      latched: new Uint16Array(1),
      frame: NO_FRAME,
      latches: SCOPE_LATCHES,
      latchPending: false,
      createdLatched: SCOPE_LATCHED,
      curves: [null],
      curveCount: 0,
      sums: NO_SUMS,
      blockMode: false,
      wired: false,
      frameIos: NO_IOS,
      frameSources: NO_FRAME_VIEWS,
      frameInputs: NO_FRAME_VIEWS,
      frameOutputs: NO_VIEWS,
      lastFrame: NO_FRAME,
      lastValues: NO_VALUES,
      fadeLevel: 0,
      fadeDir: 0,
      fadeTotal: 0,
      fadePorts: NO_PORTS,
      fadeIos: NO_IOS,
      fadeSources: NO_VIEWS,
      fadeTargets: NO_VIEWS,
      switch: sw,
      aliasIos: NO_IOS,
      aliased: 0,
      blending: 0,
      listens: null,
    }
    this.scopeNodes.push(node)
    this.scopePoints.push(points)
  }

  /** A use's switch spec (`SwitchSpec`), once per plan scope: the 5 ms fade (a use declares none), no input fade, no tail. */
  private scopeSpecOf(scope: PlanScope, sources: ReadonlyArray<readonly Float32Array[]>): SwitchSpec {
    let spec = scopeSpecs.get(scope)
    if (spec === undefined) {
      const total = Math.max(1, Math.round((SWITCH_FADE_MS / 1000) * this.context.sampleRate))
      spec = {
        param: 0,
        total,
        // Two fades where nodes inside fade their inputs too (ADR-0008 rules 3 and 4), as such a node's switch takes.
        span: scope.inputFade ? 2 * total : total,
        curve: fadeCurve(total),
        turn: fadeTurn(total),
        wakeReset: false,
        tail: { declare: undefined, setups: [], at: new Float64Array(1) },
        matrices: sources.length === 0 ? NO_MATRICES : sources.map((views) => (views.length > 1 ? downmixMatrix(layoutOf(views.length), layoutOf(1)) : null)),
        bypass: scope.bypass?.on === true,
      }
      scopeSpecs.set(scope, spec)
    }
    return spec
  }

  /**
   * The uses a reader `reader` (a node's or a use's id) crosses to read `buffer` (ADR-0008 rule 15), outermost first, and whether each
   * one's point is paired: the points on the buffer here whose use it is outside of, or, for another stage's buffer, that stage's
   * (`outerScopes`). Null for none.
   */
  scopeChain(reader: string, buffer: number): ScopeChain | null {
    return this.localChain(reader, buffer)?.chain ?? this.outerScopes?.(reader, buffer) ?? null
  }

  /**
   * `scopeChain` of a buffer of this stage with points on it: the chain's place among this stage's (`chainsOf`) and the places on it of the
   * uses crossed, outermost first; null for another stage's buffer or none crossed.
   */
  private localChain(reader: string, buffer: number): { readonly chain: ScopeChain; readonly index: number; readonly crossed: Int32Array } | null {
    const scopes = this.plan.scopes
    const points = this.scopeTables?.chainsOf.get(buffer)
    if (scopes === undefined || points === undefined) return null
    // Innermost first: the uses it is outside of, up to the first it is inside (and every one around that).
    let count = 0
    while (count < points.length) {
      const id = (scopes[(points[count] as readonly [number, number])[0]] as PlanScope).id
      if (reader === id || reader.startsWith(`${id}/`)) break
      count++
    }
    if (count === 0) return null
    const { index, crossed, paired } = (this.scopeTables as ScopeTables).crossings.get(buffer) as NonNullable<ReturnType<ScopeTables['crossings']['get']>>
    const places = crossed[count - 1] as Int32Array
    return {
      chain: {
        scopes: Array.from(places, (j) => (this.scopeNodes[(points[j] as readonly [number, number])[0]] as RunningNode).switch as RunningSwitch),
        paired: paired[count - 1] as Uint8Array,
      },
      index,
      crossed: places,
    }
  }

  /**
   * The uses' parts finished with the stage (`RunningScopes`): their bindings' holds (their sources' nodes are made now), their chains, and
   * per node the uses around it, the chains it writes and reads from inside, how a use's fade reaches its inputs, a sink's input of its
   * own, and the flags worked out once. Null without scopes.
   */
  private finishScopes(): RunningScopes | null {
    const plan = this.plan
    const scopes = plan.scopes
    if (scopes === undefined) return null
    const nodes = plan.nodes
    for (let s = 0; s < scopes.length; s++) {
      const scope = scopes[s] as PlanScope
      const sw = (this.scopeNodes[s] as RunningNode).switch as RunningSwitch
      for (let k = 0; k < scope.bindings.length; k++) this.holdFrom(sw, null, k, scope.bindings[k] as number, scope.id)
    }
    const tables = this.scopeTables as ScopeTables
    const around = tables.around
    const chains = [...tables.chainsOf].map(([buffer, points], c): RunningChain => {
      const running = points.map(([s, p]) => (this.scopePoints[s] as RunningPoint[])[p] as RunningPoint)
      const producer = tables.producer[c] as number
      return {
        views: this.views(buffer),
        points: running,
        producer,
        producerSwitch: (this.nodes[producer] as RunningNode).switch,
        around: tables.chainAround[c] as Int32Array,
        levelOf: tables.levelOf[c] as Int32Array,
        state: 0,
        taken: new Uint8Array(points.length),
        read: running.some((point) => point.pre !== null),
      }
    })
    const sinkInputs = plan.sinkInputs ?? []
    const sinks = nodes.map((node, n): RunningSinkInput | null => {
      const own = sinkInputs.find((input) => input.node === n)
      return own === undefined ? null : { input: this.views(node.sink), views: this.views(own.buffer) }
    })
    const fadeKind = Uint8Array.from(nodes, (node, n): number => {
      if (around[n] === null) return FADE_NONE
      const sw = (this.nodes[n] as RunningNode).switch
      if (sw === null) return FADE_NONE
      if (sw.inputs !== null && handsOut(requireNodeDefinition(node.type))) return FADE_EXIT
      return sw.inputs !== null || (sw.bypass !== null && sw.bypass.latent) ? FADE_INNER : FADE_NONE
    })
    const skips = this.boundarySums
    tables.scopeSkips ??= scopes.map((_, s) => Int32Array.from(skips.flatMap((entry, k) => (Array.from(entry.crossed).some((level) => ((chains[entry.chain] as RunningChain).points[level] as RunningPoint).scope === s) ? [k] : []))))
    const running: RunningScopes = {
      nodes: this.scopeNodes,
      switches: this.scopeNodes.map((node) => node.switch as RunningSwitch),
      members: tables.members,
      around,
      produces: tables.produces,
      chains,
      swaps: tables.swaps,
      fadeKind,
      sinks,
      flags: new Uint8Array(nodes.length),
      gains: tables.gains,
      inGains: tables.inGains,
      lefts: tables.lefts,
      results: new Float64Array(scopes.length * SCOPE_SLOTS),
      gainsAt: new Float64Array(scopes.length).fill(-1),
      seen: new Float64Array(scopes.length).fill(-1),
      work: false,
      skips,
      scopeChains: tables.scopeChains,
      scopeSkips: tables.scopeSkips,
      chainNodes: tables.chainNodes,
      swapped: -1,
    }
    return running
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

  /** The switch of what writes `buffer`: a node of this stage, or what `outer` names; null for none (a node without one, a sum's buffer). */
  switchOf(buffer: number): RunningSwitch | null {
    const index = this.producers.get(buffer)
    if (index !== undefined) return index < this.nodes.length ? (this.nodes[index] as RunningNode).switch : null
    const outer = this.outer?.(buffer) ?? null
    return outer instanceof RunningSwitch ? outer : null
  }

  /**
   * Where the silent state of `buffer` is, for a reader of this stage or of one that reads it (`Listening`'s columns for one source): the
   * byte of reasons and the switch of the node of this stage that writes it, and whether it is one of that node's paired outputs; null
   * for a buffer no node of this stage built so far writes.
   */
  private producerOf(buffer: number): Producer | null {
    const index = this.producers.get(buffer)
    if (index === undefined || index >= this.nodes.length) return null
    const sw = (this.nodes[index] as RunningNode).switch
    const kept = this.reasonBytes.length > 0
    const plan = this.plan.nodes[index] as PlanNode
    // A routing node's output: silent where its mask leaves it out, else as silent as what it reads (`silence.ts`).
    const routes = this.liveWords !== null && (this.liveWords[index] as number) !== NO_LIVE
    const output = routes ? plan.outputs.indexOf(buffer) : -1
    const outBit = output >= 0 && LIVE_INPUTS + output < 30 ? 1 << (LIVE_INPUTS + output) : 0
    return {
      bytes: kept ? this.reasonBytes : NO_BYTE,
      at: kept ? index : 0,
      sw,
      paired: sw !== null && sw.isPaired(buffer),
      entry: this.entryOf === null && GRAPH_INPUTS.has(plan.type),
      lives: outBit !== 0 ? (this.liveWords as Int32Array) : NO_LIVES,
      liveAt: outBit !== 0 ? index : 0,
      outBit,
      through: outBit !== 0 ? (this.throughs[index] ?? null) : null,
    }
  }

  /**
   * What node `index` reads to tell that nothing arrives (`Listening`, ADR-0008 rules 8 and 9), for a node the plan lets stop by silence
   * in a stage that walks (`NODE_FORWARD`): per buffer its wired inputs that carry audio read (a sum's every source), the node writing
   * it (here, or in the stage this one reads) and, for an entry, its scan. A buffer nothing known writes reads as running. Null for any
   * other node.
   */
  private listensOf(node: PlanNode, definition: NodeDefinition, index: number): Listening | null {
    const dormancy = this.plan.dormancy
    if (dormancy === undefined || !dormancy.walks || ((dormancy.flags[index] as number) & NODE_FORWARD) === 0) return null
    this.listeners++
    return this.listeningOf(node, definition, false)
  }

  /**
   * Where the silent state of each buffer a node's wired audio inputs read is (a sum's every source): the node writing it (here, or in
   * the stage this one reads), and, for an entry, its scan. `byPort`: a routing node's own (silence passing through it), a source once
   * per input port it reaches, since its mask reads by port; else each source once.
   */
  private listeningOf(node: PlanNode, definition: NodeDefinition, byPort: boolean): Listening {
    const { buffers, ports, columns } = listeningSharedOf(node, definition, byPort)
    const entries = (this.entryBytes ??= new Uint8Array(Math.max(1, this.entryCount)))
    const count = buffers.length
    // This copy's own, a list each.
    const bytes: Uint8Array[] = new Array(count)
    const switches: Array<RunningSwitch | null> = new Array(count)
    const scans: Uint8Array[] = new Array(count)
    const lives: Int32Array[] = new Array(count)
    const through: Array<Listening | null> = new Array(count)
    // Read by place: taking the lists apart by destructuring makes an iterator and a result object each, for every node of every copy.
    const at = listenScratch[LISTEN_AT] as number[]
    const paired = listenScratch[LISTEN_PAIRED] as number[]
    const scanAt = listenScratch[LISTEN_SCAN_AT] as number[]
    const liveAt = listenScratch[LISTEN_LIVE_AT] as number[]
    const outBits = listenScratch[LISTEN_OUT_BITS] as number[]
    for (let k = 0; k < count; k++) {
      const buffer = buffers[k] as number
      const producer = this.producerOf(buffer) ?? this.upstream?.producerOf(buffer) ?? null
      const entry = producer !== null ? (producer.entry ? 0 : -1) : (this.entryOf?.(buffer) ?? -1)
      bytes[k] = producer === null ? NO_BYTE : producer.bytes
      at[k] = producer === null ? 0 : producer.at
      switches[k] = producer === null ? null : producer.sw
      paired[k] = producer !== null && producer.paired ? 1 : 0
      scans[k] = entry >= 0 ? entries : NO_BYTE
      scanAt[k] = Math.max(0, entry)
      lives[k] = producer === null ? NO_LIVES : producer.lives
      liveAt[k] = producer === null ? 0 : producer.liveAt
      outBits[k] = producer === null ? 0 : producer.outBit
      through[k] = producer === null ? null : producer.through
    }
    return {
      bytes,
      at: columnOf(columns, LISTEN_AT, count),
      switches,
      paired: columnOf(columns, LISTEN_PAIRED, count),
      scans: uniform(NO_SCANS, NO_BYTE, scans),
      scanAt: columnOf(columns, LISTEN_SCAN_AT, count),
      lives: uniform(NO_MASKS, NO_LIVES, lives),
      liveAt: columnOf(columns, LISTEN_LIVE_AT, count),
      outBits: columnOf(columns, LISTEN_OUT_BITS, count),
      through: uniform(NONE_THROUGH, null, through),
      ports,
    }
  }

  /** What a binding of `buffer` holds by: the switch of the node writing it, here or in the global stage, or a `newest` boundary's hold. */
  private holdSourceOf(buffer: number): RunningSwitch | BoundaryHold | null {
    const index = this.producers.get(buffer)
    if (index !== undefined) return index < this.nodes.length ? (this.nodes[index] as RunningNode).switch : null
    return this.outer?.(buffer) ?? null
  }

  /**
   * A sum of a node (`PlanSum`, resolved to views): a source written by a node with a switch is left out while that node is off
   * (`RunningSum.skip`, which the switch keeps), and an input whose sum has one source left is read in place (`SumAlias`): per source that
   * no downmix takes, each instance's input list of the source's buffer, made here, swapped into the node's `aliasIos` at a block edge.
   */
  private makeSum(sum: PlanSum, node: PlanNode, definition: NodeDefinition, ios: readonly NodeIO[], aliasIos: () => readonly NodeIO[]): RunningSum {
    const targets = this.views(sum.target)
    const downmix = downmixOf(sum)
    // A source read across a use's boundary is read as the boundary leaves it in the buffer (`scope.ts`): its producer's switch does not
    // leave it out (a bypassed use passes while the node writing its output is off); the uses it crosses do, while it is silent for them
    // (`ScopeSkip`, here only: a buffer of another stage is read as it is).
    const chains = sum.sources.map((source) => this.localChain(node.id, source))
    const switched = sum.sources.map((source, k) => (chains[k] !== null || this.scopeChain(node.id, source) !== null ? null : this.switchOf(source)))
    const skip = switched.some((sw) => sw !== null) || chains.some((chain) => chain !== null) ? new Uint16Array(sum.sources.length + 1) : null
    // A sink's input is read by the graph's mix too (`PlanNode.sink`), not only by the node: its sum always runs (with one source left
    // it is copied, `sumFrames`; `RunningSum.skip` says what that gives).
    const port = skip === null || sum.sources.length < 2 || sum.target === node.sink ? -1 : node.inputs.indexOf(sum.target)
    // A mono source is heard in every channel (its one view in each); one the table takes is read whole.
    const sources = sum.sources.map((source, k) => (downmix[k] === null ? targets.map((_, channel) => this.view(source, channel)) : this.views(source)))
    let alias: SumAlias | null = null
    if (skip !== null && port >= 0) {
      // Each source's input list per instance, the lists the sum reads it through (a lifted instance's channel list, `single`): no new one.
      const spec = definition.inputs[port]
      const perChannel = node.lifted && spec !== undefined && followsChannels(spec)
      const lists: Array<readonly Float32Array[] | null> = []
      for (let k = 0; k < sum.sources.length; k++) {
        for (let instance = 0; instance < ios.length; instance++) lists.push(downmix[k] !== null ? null : perChannel ? this.single(sum.sources[k] as number, instance) : (sources[k] as Float32Array[]))
      }
      alias = new SumAlias(skip, port, aliasIos(), lists)
    }
    if (skip !== null) {
      for (let k = 0; k < chains.length; k++) {
        const chain = chains[k]
        if (chain !== null && chain !== undefined) this.boundarySums.push({ skip, k, alias, chain: chain.index, crossed: chain.crossed })
      }
      for (let k = 0; k < switched.length; k++) {
        const sw = switched[k]
        if (sw === null || sw === undefined) continue
        // A paired output of a bypassed node runs while it passes the bypass: the sum leaves it out only while it does not.
        const paired = sw.isPaired(sum.sources[k] as number)
        sw.addSum(skip, k, alias, paired)
        this.skippedSums.push({ skip, k, source: sw, alias, paired })
      }
    }
    return {
      targets,
      sources,
      downmix,
      only: sum.sources.length === 1 ? (downmix[0] ?? null) : null,
      skip: skip ?? undefined,
      alias,
    }
  }

  /**
   * `holder`'s binding `k` reads `buffer`: when the node writing it has a switch (here or in the global stage), or a `newest` boundary's
   * node does, the binding holds while that node is not running (ADR-0008 rule 5), settled by this stage or by the boundary.
   */
  private holdFrom(holder: Holder, table: RunningTable | null, k: number, buffer: number, reader: string): void {
    const source = this.holdSourceOf(buffer)
    // Read across a use's boundary, it holds while that use is not plainly running too (ADR-0008 rule 15).
    const chain = this.scopeChain(reader, buffer)
    if (source === null && chain === null) return
    table?.holdable(k, this.switchEvents)
    const switched = source instanceof RunningSwitch ? source : null
    const link: HoldLink = { holder, k, source: switched, paired: switched !== null && switched.isPaired(buffer), stage: null, scopes: chain?.scopes ?? null, scopePaired: chain?.paired ?? null }
    if (switched !== null || chain !== null) {
      if (switched !== null) switched.addHolder(link, this.switchEvents)
      if (chain !== null) for (const sw of chain.scopes) sw.addHolder(link, this.switchEvents)
      ;(this.holdLinks ??= []).push(link)
    } else (source as BoundaryHold).links.push(link)
    ;(this.heldBindings ??= []).push({ link, table })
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
    const read = readFlags(node.read)
    const ios = runs.map((_, channel): NodeIO => ({
      inputs: node.inputs.map((index, p) => (index < 0 ? null : this.portViews(lifted, definition.inputs[p], index, channel))),
      outputs: node.outputs.map((index, p) => this.portViews(lifted, definition.outputs[p], index, channel)),
      read,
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
      if (from !== null && kept >= 0) {
        const carriedOn = new RunningTable(table, 0, this.first, from.tables[kept] as RunningTable)
        // A bound parameter whose stored value the new plan changes takes it at the install, as an unbound one's value does (I4a's
        // `Automation.share`: only where the plans differ, unless it was set while the build was pending).
        const was = ((keep as StageKeep).match.running.nodes[at] as PlanNode).values[table.param] as number
        if (table.bindings.length > 0 && storedDiffers(node.values[table.param] as number, was)) {
          const { key, stored } = storedEntryOf(node, definition, table.param)
          ;(this.storedChanges ??= []).push({ key, table: carriedOn, sw: null, stored })
        }
        return carriedOn
      }
      const made = new RunningTable(table, node.values[table.param] as number, this.first)
      // Over a running stage, a new table starts as in a first block, whatever the stage's next block is.
      made.fresh = keep !== null
      return made
    })
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t] as RunningTable
      const ids = table.ids
      for (let r = 0; r < ids.length; r++) this.routes.set(ids[r] as string, { table, index: r })
      // A binding whose source can be switched off holds while its source is not running (ADR-0008 rule 5); a wider source's binding
      // reads the node's own downmix of it (a sum), whose source is the one switched.
      const bindings = (node.tables[t] as PlanNode['tables'][number]).bindings
      for (let k = 0; k < bindings.length; k++) this.holdFrom(table, table, k, readsAt(node, bindings[k] as number)[0] as number, node.id)
    }
    const runningSwitch = node.switch === undefined ? null : this.makeSwitch(node, definition, values, ios, from, rewired, at)
    // Its own `NodeIO`s for reading an input in place, made only for a node one of whose sums can come down to one source.
    let ownAliasIos: NodeIO[] | null = null
    const aliasIos = (): readonly NodeIO[] => (ownAliasIos ??= ios.map((io): NodeIO => ({ inputs: [...io.inputs], outputs: io.outputs, read: io.read })))
    const runningSums = node.sums.length === 0 ? NO_SUMS : node.sums.map((sum) => this.makeSum(sum, node, definition, ios, aliasIos))
    // A bypassed node's pairs read its inputs while it does not run: the sums that write them run then (`RunningBypass.sums`).
    const bypass = runningSwitch?.bypass ?? null
    if (bypass !== null) {
      const inputs = new Set((node.switch?.bypass?.pairs ?? []).map((pair) => this.views(pair.input)))
      const read = runningSums.filter((sum) => inputs.has(sum.targets as Float32Array[]))
      if (read.length > 0) bypass.sums = read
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
          read: io.read,
        }))
      : NO_IOS
    const frameOutputs = node.blockMode ? [...new Set(ios.flatMap((io) => keptOutputs(io, listensForSilence(node, definition)).flat()))] : NO_VIEWS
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
      sums: runningSums,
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
      switch: runningSwitch,
      aliasIos: ownAliasIos ?? NO_IOS,
      aliased: 0,
      blending: 0,
      listens: this.listensOf(node, definition, index),
    })
    // A routing node: its ports as its instance says them now (a kept one's, what it last reported; taken again at the adopt), its wired
    // inputs, and what silence passing through it reads (`routing.ts`).
    if (definition.routing === true && this.liveWords !== null && this.wiredWords !== null) {
      this.liveWords[index] = liveOf(runs[0])
      let wired = 0
      for (let p = 0; p < node.inputs.length && p < LIVE_INPUTS; p++) if ((node.inputs[p] as number) >= 0) wired |= 1 << p
      this.wiredWords[index] = wired
      this.routingNodes.push(index)
      this.throughs[index] = this.listeningOf(node, definition, true)
    }
    for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).owner = this.nodes[index] as RunningNode
    for (let k = 0; k < runningSums.length; k++) {
      const alias = (runningSums[k] as RunningSum).alias
      if (alias !== null && alias !== undefined) alias.node = this.nodes[index] as RunningNode
    }
    if (runningSwitch !== null) {
      const bindings = (node.switch as NonNullable<PlanNode['switch']>).bindings
      for (let k = 0; k < bindings.length; k++) this.holdFrom(runningSwitch, null, k, bindings[k] as number, node.id)
    }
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
   * A node's switch (`switch.ts`): its bindings' views and their downmix, its outputs, its fade (`fadeMs`, 5 ms by default, 0 to 20),
   * the scratch views its audio inputs fade through when it keeps its input in its state, and its tail at the plan's values. A kept
   * node's state is the running node's, shared as its values are, and its bindings' holds too when its switch reads the same sources
   * (ADR-0010 rule 3: a kept part that is off stays off, one mid-fade fades on).
   */
  private makeSwitch(node: PlanNode, definition: NodeDefinition, values: Float64Array, ios: readonly NodeIO[], from: RunningNode | null, rewired: boolean, at: number): RunningSwitch {
    const plan = node.switch as NonNullable<PlanNode['switch']>
    const sources = plan.bindings.length === 0 ? NO_SOURCES : plan.bindings.map((buffer) => this.views(buffer))
    // A node that keeps its input in its state fades its wired audio inputs too (`SwitchInputs`), on the shared scratch, a fade of their
    // own; a *Send*, which has no output to fade, fades its input with its outputs' fade (ADR-0008 rule 4: what it sends fades and stops
    // with the switch).
    let inputs: SwitchInputs | null = null
    // A node with a latency and no tail has the scratch for a wake from dormancy alone (`RunningSwitch.wakeInputs`): its switch's own
    // fades and an install's go by what its definition keeps.
    let wakeInputs: SwitchInputs | null = null
    const keeps = keepsInput(definition)
    const latent = !keeps && definition.latencySamples !== undefined
    if (keeps || latent || handsOut(definition)) {
      const ports = new Uint8Array(node.inputs.length)
      for (let p = 0; p < ports.length; p++) if ((node.inputs[p] as number) >= 0 && definition.inputs[p]?.carries === 'audio') ports[p] = 1
      if (anyMarked(ports, ports.length)) {
        if (latent && !handsOut(definition)) wakeInputs = switchInputsOf(ios, ports)
        else inputs = switchInputsOf(ios, ports)
      }
    }
    const spec = this.switchSpecOf(node, definition, keeps && inputs !== null, sources)
    const kept = from?.switch ?? null
    const runningPlan = from === null ? null : ((this.keep as StageKeep).match.running.nodes[at] as PlanNode)
    const sameWires = kept !== null && runningPlan !== null && (!rewired || switchWiring(runningPlan) === switchWiring(node)) && kept.sources.length === plan.bindings.length
    // Its state is its slice of the stage's array; a kept node's is the running node's.
    const state = kept?.state ?? RunningSwitch.initState(this.nextSwitchState(), spec.span, spec.tail.at[0] as number, node.values[plan.param] as number, spec.bypass ? spec.total : 0)
    // Its outputs, each view once: one instance's by port, as they are; a lifted node's in one list. Those something reads (no fade or clear
    // is heard in the others); all of them where silence may stop the node: the check before that stop reads what its last turn and its
    // fade left in every one (ADR-0008 rule 8).
    const all = listensForSilence(node, definition)
    const outputs = ios.length === 1 ? keptOutputs(ios[0] as NodeIO, all) : [[...new Set(ios.flatMap((io) => keptOutputs(io, all).flat()))]]
    const pairs = this.bypassOf(node, plan, kept)
    let unpaired: ReadonlyArray<readonly Float32Array[]> = outputs
    let pairedBuffers: readonly number[] = NO_BUFFERS
    if (pairs !== null) {
      const paired = new Set(pairs.pairs.flatMap((pair) => pair.outputs))
      const left = outputs.map((views) => views.filter((view) => !paired.has(view))).filter((views) => views.length > 0)
      unpaired = left.length === 0 ? NO_OUTPUTS : left
      pairedBuffers = pairedBuffersOf(plan)
    }
    const made = new RunningSwitch(spec, values, sources, state, kept !== null && sameWires ? kept.holds : null, outputs, this.switchEvents, inputs, pairs, unpaired, pairedBuffers, wakeInputs)
    // A kept node whose `whenInactive` changes: its readers of a paired output settle again at the install (`rebypassed`).
    if (kept !== null && kept.spec.bypass !== spec.bypass) (this.rebypassed ??= []).push({ made, kept })
    // A kept bound switch whose stored value the new plan changes takes it at the install (`setSwitchStored`), by the same rule.
    if (runningPlan !== null && plan.bindings.length > 0 && storedDiffers(node.values[plan.param] as number, runningPlan.values[plan.param] as number)) {
      const { key, stored } = storedEntryOf(node, definition, plan.param)
      ;(this.storedChanges ??= []).push({ key, table: null, sw: made, stored })
    }
    // A kept node that now fades its inputs too, or no longer does: its level goes onto the new span at the install (`respanSwitch`).
    if (kept !== null && kept.span !== spec.span) (this.respans ??= []).push({ sw: made, from: kept.span })
    return made
  }

  /**
   * A node's bypass pairs in this copy (`switch-bypass.ts`): each pair's input and output buffers' views, the downmix table between their
   * widths, and a line per pair when the node declares a latency, made here (a kept node's, of the same latency and width, carried on,
   * as what it holds goes on through the install). Null for a node without pairs.
   */
  private bypassOf(node: PlanNode, plan: NonNullable<PlanNode['switch']>, kept: RunningSwitch | null): RunningBypass | null {
    const declared = plan.bypass
    // Only where the pairs can be heard: the plan bypasses the node, a line must be fed whatever its switch says, or the kept node's
    // leftover may still pass (an install that leaves it off fades it out; a copy still to be read as in a first block under a plan that
    // leaves it off takes that plan's leftover there, and passes nothing: `mayPass`). Elsewhere (all the shipped content) nothing is made.
    if (declared === undefined || !(declared.on || declared.latency > 0 || (kept !== null && mayPass(kept)))) return null
    const latency = declared.latency
    const pairs = declared.pairs.map((pair): BypassPair => {
      const inputs = this.views(pair.input)
      const outputs = this.views(pair.output)
      const matrix = inputs.length === outputs.length ? null : downmixMatrix(layoutOf(inputs.length), layoutOf(outputs.length))
      // The kept node's line of the same pair (its ports, its input's wiring: what `samePass` compares), never one by its place in the list
      // of wired pairs. A kept node's widths and latency follow its setup, which keeping it means is the same: a line is replaced only where
      // the install ducks.
      const port = node.inputs.indexOf(pair.input)
      const key = JSON.stringify([port, node.outputs.indexOf(pair.output), node.wiring[port] ?? ''])
      const was = keptLine(kept, key)
      const line = latency <= 0 ? null : was !== null && was.latency === latency && was.rings.length === outputs.length ? was : new BypassLine(latency, outputs.length)
      return { inputs, outputs, matrix, line, key }
    })
    return new RunningBypass(pairs, latency > 0)
  }

  /** The stage's array of switch states (`SWITCH_SLOTS` each, every switch of its plan), made at its first switch; the next one's slice. */
  private nextSwitchState(): Float64Array {
    if (this.switchStates === null) {
      let count = 0
      for (const node of this.plan.nodes) if (node.switch !== undefined) count++
      this.switchStates = new Float64Array(count * SWITCH_SLOTS)
    }
    const at = this.switchesMade++ * SWITCH_SLOTS
    return this.switchStates.subarray(at, at + SWITCH_SLOTS)
  }

  /** What every copy of a plan node's switch shares (`SwitchSpec`), made once per plan node. */
  private switchSpecOf(node: PlanNode, definition: NodeDefinition, fadesInputs: boolean, sources: ReadonlyArray<readonly Float32Array[]>): SwitchSpec {
    let spec = switchSpecs.get(node)
    if (spec === undefined) {
      const fadeMs = Math.min(MAX_SWITCH_FADE_MS, Math.max(0, definition.fadeMs ?? SWITCH_FADE_MS))
      const total = Math.max(1, Math.round((fadeMs / 1000) * this.context.sampleRate))
      spec = {
        param: (node.switch as NonNullable<PlanNode['switch']>).param,
        total,
        span: fadesInputs ? 2 * total : total,
        curve: fadeCurve(total),
        turn: fadeTurn(total),
        wakeReset: definition.wake === 'reset',
        tail: switchTailOf(node, definition),
        matrices: sources.length === 0 ? NO_MATRICES : sources.map((views) => (views.length > 1 ? downmixMatrix(layoutOf(views.length), layoutOf(1)) : null)),
        bypass: (node.switch as NonNullable<PlanNode['switch']>).bypass?.on === true,
      }
      switchSpecs.set(node, spec)
    }
    return spec
  }

  /**
   * Where the graph is installed, or a voice copy placed after it: each binding of this copy whose source has a switch reads what its
   * shared state says (a table an install carries on holds, or blends, as the running one did); one the build made new is settled as in
   * a first block by its source's phase now, a source in the stage's first block settling it at its read (a boundary's are settled by
   * the instrument, `followBoundary`); and the stage settles them all at its first block's end, or a voice's at its next start from
   * silence (`HOLD_EVENTS`). Each sum leaves out the sources whose node is off and cleared. Then it forgets them.
   */
  private settleHolds(): void {
    const held = this.heldBindings ?? NO_HELD
    let away = 0
    for (let h = 0; h < held.length; h++) {
      const { link, table } = held[h] as HeldBinding
      const { holder, k, source } = link
      table?.syncHold(k)
      if ((source !== null || (link.scopes ?? null) !== null) && holder.isNew(k)) settle(holder, k, linkPhaseNow(link), FIRST, 0, null, 0, linkCurve(link))
      if (holder.mode(k) !== FOLLOW) away++
    }
    this.switchEvents[HOLD_AWAY] = away
    this.switchEvents[HOLD_EVENTS] = this.holdLinks !== null ? 1 : 0
    // A sum of this copy leaves out a source whose node is off with its outputs cleared, as the running graph's sums did.
    const sums = this.skippedSums
    for (let s = 0; s < sums.length; s++) {
      const { skip, k, source, alias, paired } = sums[s] as (typeof sums)[number]
      const flag = leftOut(source, paired) ? 1 : 0
      if (skip[k] === flag) continue
      skip[k] = flag
      skip[skip.length - 1] = (skip[skip.length - 1] as number) + (flag === 1 ? 1 : -1)
      if (alias !== null) refreshAlias(alias)
    }
    this.forget()
  }

  /** What only a settle reads (`settleHolds`) goes: a graph installed, or made whole and never settled, keeps none of it. */
  forget(): void {
    this.heldBindings = null
    this.skippedSums = []
  }

  /**
   * At the install, once the running graph has played its last block (ADR-0010 rule 3): what kept nodes don't share with the running
   * ones (a rewired node's values, latch counts still to show), a sample, track or tuning the new plan names on a kept node (unless
   * `sampled`, a sample set since the build started, which the running node took), and the stage's own state: its next block is a
   * first one when the running stage's was, and is rendered at full rate (block mode's frame is the full render's last, bit for
   * bit, so a kept node doesn't move, and a new table's sources render their frame 0). Does nothing for a graph made whole.
   */
  adopt(sampled: ReadonlySet<string>, storedSets: ReadonlySet<string> = NO_KEYS): void {
    // The uses' states have moved on since the build (shared with the running graph's): the flags follow them.
    const scopes = this.running.scopes
    if (scopes !== null) resyncScopes(this.running, scopes)
    // A kept node whose `whenInactive` changes: its running readers' bindings of a paired output settled first, from the running graph's
    // last block, before this stage's readers (and those of the stages adopted after it) read their carried holds (`settleRebypassed`).
    const rebypassed = this.rebypassed
    if (rebypassed !== null) for (let r = 0; r < rebypassed.length; r++) settleRebypassed((rebypassed[r] as (typeof rebypassed)[number]).kept, (rebypassed[r] as (typeof rebypassed)[number]).made)
    // A kept use whose `whenInactive` changes, likewise (its switch is a node's), then told (`notify`) once the new readers carry them.
    for (const { kept, made } of this.rescoped) settleRescoped(kept, made)
    this.settleHolds()
    const keep = this.keep
    if (keep === null) return
    for (const { made } of this.rescoped) notify(made)
    this.rescoped.length = 0
    // A kept use's stored `active` the new plan changes: set at the install, as a kept node's value is (a set during the build wins).
    for (const { node, value } of this.scopeStored) if (!storedSets.has(storedKey(node.id, 'active'))) {
      node.values[0] = value[0] as number
      const sw = node.switch as RunningSwitch
      setSwitchStored(sw, value, 0)
      sw.events[0] = (sw.events[0] as number) + 1
      sw.events[RESTLESS] = 1
    }
    this.scopeStored.length = 0
    const respans = this.respans
    if (respans !== null) for (let r = 0; r < respans.length; r++) respanSwitch((respans[r] as (typeof respans)[number]).sw, (respans[r] as (typeof respans)[number]).from)
    this.respans = null
    if (rebypassed !== null) for (let r = 0; r < rebypassed.length; r++) notify((rebypassed[r] as (typeof rebypassed)[number]).made)
    this.rebypassed = null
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
    // The stored values of bound parameters the new plan changes, after a rewired node took the running values.
    const changes = this.storedChanges
    if (changes !== null) {
      for (let c = 0; c < changes.length; c++) {
        const { key, table, sw, stored } = changes[c] as (typeof changes)[number]
        if (storedSets.has(key)) continue
        if (table !== null) table.setStoredAt(stored, 0)
        else if (sw !== null) setSwitchStored(sw, stored, 0)
      }
      this.storedChanges = null
    }
    const stage = this.running
    stage.fresh = keep.stage.fresh
    stage.fullRate = true
    // The switches go on as the kept nodes' shared states say, absences counted on the running stage's clock; read at the first block's end.
    stage.clock[0] = keep.stage.clock[0] as number
    stage.clock[CLOCK_START] = keep.stage.clock[CLOCK_START] as number
    // And what its kept nodes' silent counts read of it: the last block in which nothing it read was silent, the frames of its last block.
    stage.clock[CLOCK_CLOSED] = keep.stage.clock[CLOCK_CLOSED] as number
    stage.clock[CLOCK_FRAMES] = keep.stage.clock[CLOCK_FRAMES] as number
    recountSwitches(stage)
    // A kept routing node's choice may have moved since the build took its mask: the rest check and the walk read it as it is now.
    if (stage.routing !== null) refreshRouting(stage)
  }

  /**
   * After `adopt`, once the stage this one's walk reads is adopted (for a voice copy its shared stage, `across`, walked first): which of
   * its nodes do not take their turn, from the new plan, the uses' states and the ordinary walk over
   * the kept nodes' states (`dormancy.ts`'s `adoptDormancy`), each node stopped or woken by the one stop and the one wake. A kept part
   * that is dormant stays dormant through the install, and nothing runs because an install happened (I4b "Installs and switches"). Not
   * called for a copy whose voice does not sound: that voice's next start from silence puts its nodes back, before it renders
   * (`suspend.ts`'s `startFromSilence`), so the install does no work for it. Nor is a copy walked that is at rest while the stages it reads
   * are (`still`). Does nothing for a graph made whole: its nodes are settled where its stage is made.
   */
  adoptDormancy(across: RunningStage | null, still = true): void {
    const keep = this.keep
    if (keep !== null) adoptDormancy(this.running, keep.stage, across, keep.match.from, still)
  }

  /** The stage's part in the silence rule (`StageSilence`), made once its nodes are (the stage it reads is whole by then). */
  private silenceOf(): StageSilence {
    return { upstream: this.upstream?.running ?? null, across: this.across?.running ?? null, entries: this.entryBytes ?? new Uint8Array(1), quiet: 0, quietens: this.voice < 0 }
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
    // A use's stand-in is found by its flat id (a set, a curve, MIDI), and its switch is read with the nodes' (`scope.ts`).
    const scopes = this.finishScopes()
    for (const scopeNode of this.scopeNodes) byId.set(scopeNode.id, scopeNode)
    const switches = [...nodes.filter((node) => node.switch !== null), ...this.scopeNodes]
    const dormancy = makeDormancy(this.plan.dormancy)
    this.stage = {
      nodes,
      byId,
      context: this.context,
      routes: this.routes,
      fresh: true,
      blockNodes,
      frameContext: this.frameContext,
      fullRate: false,
      fading: 0,
      switches,
      boundSwitches: switches.reduce((count, node) => count + ((node.switch as RunningSwitch).sources.length > 0 ? 1 : 0), 0),
      boundSwitchNodes: switches.some((node) => (node.switch as RunningSwitch).sources.length > 0) ? switches.filter((node) => (node.switch as RunningSwitch).sources.length > 0) : NO_SWITCH_NODES,
      switchEvents: this.switchEvents,
      clock: this.clock,
      deferScan: false,
      holds: this.holdLinks ?? NO_LINKS,
      scopes,
      lines: linesOf(switches, scopes),
      dormancy,
      // Its part in the silence rule, where a node of it listens (`silence.ts`): its entries' scans, and the stage it reads besides its own.
      silence: this.listeners > 0 ? this.silenceOf() : null,
      // Its routing nodes' masks, read after each one's turn (`routing.ts`).
      routing: this.liveWords === null || this.wiredWords === null ? null : { lives: this.liveWords, wired: this.wiredWords, nodes: Int32Array.from(this.routingNodes) },
      reasons: this.reasonBytes,
      marked: 0,
      skips: null,
      // Over a running graph its kept nodes carry what the running copy left on them: put back at its next start from silence.
      unsettled: this.keep !== null,
    }
    // Each binding's reader stage: a source's first read in this stage's first block is the binding's first too (`settle`).
    const links = this.holdLinks ?? NO_LINKS
    for (let h = 0; h < links.length; h++) (links[h] as HoldLink).stage = this.stage
    // The nodes its plan does not hear, and those inside a use that is off, have their reasons from the start (`suspend.ts`). A graph
    // made whole stops them here; one built over a running graph shares its kept nodes' state with it, and settles at the install.
    markUnheard(this.stage)
    if (scopes !== null) {
      refreshScopes(this.stage, scopes)
      flagAll(this.stage, scopes)
    }
    if (this.keep === null && this.stage.marked > 0) settleAll(this.stage)
    // A switch may be away from rest from the start when one is bound or stored off (`RESTLESS`): a voice's restart then reads them.
    this.switchEvents[RESTLESS] = switches.some((node) => (node.switch as RunningSwitch).sources.length > 0 || ((node.switch as RunningSwitch).values[(node.switch as RunningSwitch).param] as number) <= 0.5) ? 1 : 0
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
