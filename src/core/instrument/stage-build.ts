import { DEFAULT_TEMPO, MAX_CHANNELS, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamLatch, type PortSpec, type TrackExpression, requireNodeDefinition } from '../dsp'
import { followsChannels } from '../patch'
import type { SampleLookup } from '../sample'
import type { RouteRef, RunningNode, RunningStage, RunningSum, StageContext } from './executor'
import type { BuildPart } from './graph-build'
import { RunningTable } from './param-table'
import type { PlanNode, PlanStage } from './plan'
import type { BufferPool, PlanBuffer } from './pool'

/*
 * Instantiating a plan's stage (ADR-0005, ADR-0010 rule 2): every node created and its buffers resolved to views of the pool, once.
 * `StageBuild` does it one node at a time, so a build can be spread over render quanta (`GraphBuild`); `instantiateStage` does it
 * all at once. Both create the same nodes in the same order, each instance with its setup, then given its sample, track and
 * tuning, as `compileStage` did.
 */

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

/** Each node's units in a stage of a plan, in its order (`nodeUnits`). */
export const stageUnits = (stage: PlanStage): Int32Array => Int32Array.from(stage.nodes, nodeUnits)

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
  /** A buffer's first channel, as a table reads its sources (`RunningTable`): one function for every table of the stage. */
  private readonly first = (index: number): Float32Array => this.view(index, 0)
  /** Units of the whole stage. */
  readonly units: number

  constructor(
    private readonly plan: PlanStage,
    private readonly buffers: readonly PlanBuffer[],
    private readonly pool: BufferPool,
    private readonly context: StageContext,
    /** Each node's units (`stageUnits(plan)`), shared by every copy of the stage; one each without. */
    private readonly nodeUnits: Int32Array | null = null,
    private readonly voice = -1,
    private readonly lane = 0,
  ) {
    this.copy = voice < 0 ? 0 : voice * pool.lanes + lane
    this.frameContext = stageContext(context.sampleRate, context.samples, context.expression)
    this.frameContext.frames = 1
    this.units = nodeUnits === null ? plan.nodes.length : nodeUnits.reduce((sum, units) => sum + units, 0)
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
    const node = this.plan.nodes[this.nodes.length] as PlanNode
    const voice = this.voice
    const lane = this.lane
    const definition = requireNodeDefinition(node.type)
    const runs = node.setups.map((setup) => {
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
    const values = Float64Array.from(node.values)
    const paramBuffers = new Array<Float32Array | null>(count).fill(null)
    const latched = Uint16Array.from(node.latched)
    const { params, ids, latches } = paramTable(definition)
    const { bound, tableOf } = wiredOf(node, count)
    const tables = node.tables.map((table) => new RunningTable(table, values[table.param] as number, this.first))
    for (const table of tables) table.ids.forEach((id, index) => this.routes.set(id, { table, index }))
    // Block mode's own views: a frame per wired input channel, each with the view it is copied from.
    const frameSources: Float32Array[] = []
    const frameInputs: Float32Array[] = []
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
    this.nodes.push({
      id: node.id,
      runs,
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
      latchPending: anyCounted(latched),
      createdLatched: node.latched,
      curves: new Array<Float64Array | null>(count).fill(null),
      curveCount: 0,
      sums: node.sums.map((sum): RunningSum => {
        const targets = this.views(sum.target)
        const downmix = sum.sources.map((_, k) => sum.downmix?.[k] ?? null)
        return {
          targets,
          // A mono source is heard in every channel (its one view in each); one the table takes is read whole.
          sources: sum.sources.map((source, k) => (downmix[k] === null ? targets.map((_, channel) => this.view(source, channel)) : this.views(source))),
          downmix,
          only: sum.sources.length === 1 ? (downmix[0] ?? null) : null,
        }
      }),
      blockMode: node.blockMode,
      wired: node.inputs.some((index) => index >= 0),
      frameIos,
      frameSources,
      frameInputs,
      frameOutputs,
      lastFrame: node.blockMode ? { values: lastValues, buffers: Array.from({ length: count }, () => null), latched } : NO_FRAME,
      lastValues,
    })
  }

  /** The running stage, once every node is made (the same object on every call). */
  get running(): RunningStage {
    if (this.stage) return this.stage
    if (!this.done) throw new Error('a stage is read before all its nodes are made')
    const nodes = this.nodes
    const blockNodes = nodes.reduce((count, node) => count + (node.blockMode ? 1 : 0), 0)
    this.stage = { nodes, byId: new Map(nodes.map((node) => [node.id, node])), context: this.context, routes: this.routes, fresh: true, blockNodes, frameContext: this.frameContext, fullRate: false }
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
