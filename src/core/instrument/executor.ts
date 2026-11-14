import {
  DEFAULT_TEMPO,
  type DspNode,
  MAX_LATCHED,
  type NodeDefinition,
  type NodeIO,
  type ParamFrame,
  type ParamLatch,
  type ProcessContext,
  type TrackExpression,
  latchEvents,
  requireNodeDefinition,
} from '../dsp'
import type { SampleLookup } from '../sample'
import { RunningTable } from './param-table'
import type { PlanNode, PlanStage } from './plan'
import type { BufferPool, PlanBuffer } from './pool'

/*
 * Runs a plan (`plan.ts`) over a buffer pool (ADR-0005): `instantiateStage` creates every node and resolves every buffer
 * index to its views once; `runStage` is then a flat loop over the nodes with no closures and no allocation.
 *
 * Per node and block:
 *
 * 1. Sums: several wires into one input are added into the input's own buffer (a mono source heard in every channel).
 * 2. Parameters (`ParamFrame`): a stored value, as a constant for the block; an automation curve as its buffer; a
 *    parameter that a wire moves through its table (`param-table.ts`, ADR-0004): its target worked out once per block from
 *    the last frame of each source, and a ramp to it from the value the last block ended on; or, at audio rate, the formula
 *    at every frame, and no buffer when every source holds still. A voice's first block after it starts (`restartStage`) and a
 *    graph's first block ramp from the formula at each source's frame 0, never from the previous block's value. After a block
 *    under a curve the parameter's value is the one the node was left holding (the last finite frame of the buffer it
 *    received, float32), until something sets it again; after a block of a table, its target (at audio rate, its last frame).
 * 3. Every instance of the node (one per channel when lifted) runs on the same frame.
 *
 * A parameter that declares a latch (ADR-0005 `latch`, `dsp/latch.ts`) also counts the sets made from outside between two
 * blocks (`setStageParam`), starting from what the patch stores (`PlanNode.latched`); the node sees the count in
 * `ParamFrame.latched` in its next block, and only then: it is cleared once the node has run. A curve counts nothing.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** One context object per stage, filled in place every block. */
export type StageContext = Mutable<ProcessContext>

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

interface RunningSum {
  /** One view per channel of the target, and for each the source views added into it. */
  readonly targets: readonly Float32Array[]
  readonly sources: ReadonlyArray<readonly Float32Array[]>
}

/** A node of a running stage: its instances, their views, and its parameters. */
export interface RunningNode {
  readonly id: string
  readonly runs: readonly DspNode[]
  readonly ios: readonly NodeIO[]
  /** Parameter index by id. */
  readonly params: ReadonlyMap<string, number>
  readonly paramIds: readonly string[]
  /** 1 for a parameter with a binding: its stored value is ignored (ADR-0004 "The value of a parameter" rule 1). Shared by the node's instances in every voice. */
  readonly bound: Uint8Array
  /** Per parameter, its index in `tables`, -1 for none. Shared like `bound`. */
  readonly tableOf: Int16Array
  /** The parameters a wire moves, this instance's own state. */
  readonly tables: readonly RunningTable[]
  /** `frame.values`, `frame.buffers` and `frame.latched`, writable. */
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  readonly latched: Uint16Array
  readonly frame: ParamFrame
  /** Each parameter's latch, undefined for most: shared by every node of the type. */
  readonly latches: ReadonlyArray<ParamLatch | undefined>
  /** Some count in `latched` is not 0: the node's next run shows it, then it is cleared. */
  latchPending: boolean
  /** The automation curve under each parameter this block, as the engine gave it (doubles); null for none. Counts `curveCount`; the node reads the float32 buffer. */
  readonly curves: Array<Float64Array | null>
  curveCount: number
  readonly sums: readonly RunningSum[]
}

/** Where `setStageRouteDepth` finds a route: its table and its place there. */
interface RouteRef {
  readonly table: RunningTable
  readonly index: number
}

export interface RunningStage {
  readonly nodes: readonly RunningNode[]
  readonly byId: ReadonlyMap<string, RunningNode>
  readonly context: StageContext
  /** The routes of every node of the stage, by wire id. */
  readonly routes: ReadonlyMap<string, RouteRef>
  /** The next block is the stage's first, or its voice's first since it started: parameters ramp from their sources' frame 0, not from their last value. */
  fresh: boolean
}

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

/**
 * Creates every node of `plan` and resolves its buffers to views of `pool`: `voice` is the voice instantiated (its slot is
 * its nodes' salt, ADR-0012), -1 outside a voice stage. Nodes are created in plan order, each instance with its setup,
 * then given its sample and track, as `compileStage` did.
 */
export const instantiateStage = (
  plan: PlanStage,
  buffers: readonly PlanBuffer[],
  pool: BufferPool,
  context: StageContext,
  voice = -1,
): RunningStage => {
  const at = (index: number): PlanBuffer => buffers[index] as PlanBuffer
  // One view per channel of a buffer, however many readers it has.
  const cache = new Map<number, Float32Array>()
  const view = (index: number, channel: number): Float32Array => {
    const key = index * 2 + Math.min(channel, at(index).channels - 1)
    let found = cache.get(key)
    if (!found) {
      found = pool.channel(at(index), channel, Math.max(0, voice))
      cache.set(key, found)
    }
    return found
  }
  const views = (index: number): Float32Array[] => Array.from({ length: at(index).channels }, (_, channel) => view(index, channel))
  const first = (index: number): Float32Array => view(index, 0)
  const routes = new Map<string, RouteRef>()

  const nodes = plan.nodes.map((node): RunningNode => {
    const definition = requireNodeDefinition(node.type)
    const runs = node.setups.map((setup) => {
      const dsp = definition.create(voice >= 0 ? { ...setup, voiceSalt: voice } : setup)
      if (node.sampleId !== undefined) dsp.setSample?.(node.sampleId)
      if (node.trackId !== undefined) dsp.setTrack?.(node.trackId)
      return dsp
    })
    // A lifted instance gets its own channel of every two-channel port; a one-channel port is shared by both.
    const portViews = (index: number, channel: number): Float32Array[] =>
      node.lifted && at(index).channels === 2 ? [view(index, channel)] : views(index)
    const ios = runs.map((_, channel): NodeIO => ({
      inputs: node.inputs.map((index) => (index < 0 ? null : portViews(index, channel))),
      outputs: node.outputs.map((index) => portViews(index, channel)),
    }))
    const count = definition.params.length
    const values = Float64Array.from(node.values)
    const paramBuffers: Array<Float32Array | null> = Array.from({ length: count }, () => null)
    const latched = Uint16Array.from(node.latched)
    const { params, ids, latches } = paramTable(definition)
    const { bound, tableOf } = wiredOf(node, count)
    const tables = node.tables.map((table) => new RunningTable(table, values[table.param] as number, first))
    for (const table of tables) table.ids.forEach((id, index) => routes.set(id, { table, index }))
    return {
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
      latchPending: latched.some((count) => count > 0),
      curves: Array.from({ length: count }, () => null),
      curveCount: 0,
      sums: node.sums.map((sum) => {
        const targets = views(sum.target)
        return {
          targets,
          // A mono source is heard in every channel; a stereo one reaching a mono input gives its first channel.
          sources: targets.map((_, channel) => sum.sources.map((source) => view(source, channel))),
        }
      }),
    }
  })
  return { nodes, byId: new Map(nodes.map((node) => [node.id, node])), context, routes, fresh: true }
}

/** A voice starts a note: its next block ramps every parameter from its sources' frame 0, not from where the last note left it (ADR-0004 "Rates and smoothing" rule 1). */
export const restartStage = (stage: RunningStage): void => {
  stage.fresh = true
}

/** Adds the sources into the target, channel by channel. */
const runSum = (sum: RunningSum, frames: number): void => {
  const targets = sum.targets
  for (let c = 0; c < targets.length; c++) {
    const target = targets[c] as Float32Array
    const sources = sum.sources[c] as readonly Float32Array[]
    target.fill(0, 0, frames)
    for (let k = 0; k < sources.length; k++) {
      const source = sources[k] as Float32Array
      for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + (source[i] as number)
    }
  }
}

/**
 * After a block under a curve: each curved parameter without a table holds what the node last received from its buffer, the
 * last finite frame (a curve's float32 value, not the engine's double), so nothing is delivered again on the next block.
 */
const holdCurveEnds = (node: RunningNode, frames: number): void => {
  const { curves, buffers, values, tableOf } = node
  for (let p = 0; p < curves.length; p++) {
    const buffer = buffers[p]
    if (curves[p] === null || !buffer || (tableOf[p] as number) >= 0) continue
    for (let i = frames - 1; i >= 0; i--) {
      const last = buffer[i] as number
      if (Number.isFinite(last)) {
        values[p] = last
        break
      }
    }
  }
}

/** Runs every node of a stage for `stage.context.frames` frames. Allocates nothing. */
export const runStage = (stage: RunningStage): void => {
  const { nodes, context } = stage
  const frames = context.frames
  const fresh = stage.fresh
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const sums = node.sums
    for (let k = 0; k < sums.length; k++) runSum(sums[k] as RunningSum, frames)
    const tables = node.tables
    for (let k = 0; k < tables.length; k++) {
      const table = tables[k] as RunningTable
      table.run(node.values, node.buffers, table.curve ? node.curves[table.param] ?? null : null, frames, fresh)
    }

    const runs = node.runs
    const ios = node.ios
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(context, ios[r] as NodeIO, node.frame)
    // Every instance has seen the latch counts: they were for this block only.
    if (node.latchPending) {
      node.latched.fill(0)
      node.latchPending = false
    }

    for (let k = 0; k < tables.length; k++) (tables[k] as RunningTable).commit(node.values)
    if (node.curveCount > 0) holdCurveEnds(node, frames)
  }
  stage.fresh = false
}

/**
 * Changes a parameter of a node of the stage, for every instance: the value of its next blocks. A latched parameter
 * counts the set (`dsp/latch.ts`) against the value it had, which is what the node shows in its next block, so two sets
 * between blocks both reach it (a trigger switch pressed and released). A parameter with a binding is left alone: the
 * binding is its base (ADR-0004 "The value of a parameter" rule 1). A parameter with routes and no binding takes the value as its base (rule 8):
 * at block rate its next block ramps to the new target; at audio rate the next block is the new formula from its first frame,
 * a step, until I2 step 6 smooths it. A value that is not a finite number is ignored.
 */
export const setStageParam = (stage: RunningStage, nodeId: string, paramId: string, value: number): void => {
  const node = stage.byId.get(nodeId)
  const param = node?.params.get(paramId)
  if (!node || param === undefined || node.bound[param] === 1 || !Number.isFinite(value)) return
  if (latchEvents(node.latches[param], node.values[param] as number, value) === 1) {
    const count = node.latched[param] as number
    if (count < MAX_LATCHED) node.latched[param] = count + 1
    node.latchPending = true
  }
  const table = node.tableOf[param] as number
  if (table >= 0) (node.tables[table] as RunningTable).setBase(value)
  else node.values[param] = value
}

/**
 * Changes a route's depth in place, by its wire's id (`track/setRouteDepth`, I2 decision 9): read from the next block on,
 * which at block rate ramps to the new target, and at audio rate is the new formula from its first frame, a step, until I2
 * step 6 smooths it. Clamped to −1..1; a value that is not a finite number is ignored, as is an unknown wire.
 */
export const setStageRouteDepth = (stage: RunningStage, wireId: string, depth: number): void => {
  const route = stage.routes.get(wireId)
  if (!route || !Number.isFinite(depth)) return
  route.table.depths[route.index] = Math.min(1, Math.max(-1, depth))
}

export const setStageSample = (stage: RunningStage, nodeId: string, sampleId: string | null): void => {
  const node = stage.byId.get(nodeId)
  if (node) for (const run of node.runs) run.setSample?.(sampleId)
}

/**
 * Adds the latest value of every indicator node of the stage to `into`, by node id (`DspNode.readout`). Nothing is
 * allocated unless the stage has one.
 */
export const stageReadouts = (stage: RunningStage, into: Record<string, number>): void => {
  const nodes = stage.nodes
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const run = node.runs[0]
    if (run?.readout) into[node.id] = run.readout()
  }
}

/**
 * A parameter's automation: one float32 buffer for every instance of its node (one per voice), written once per curve and
 * handed to the node (`copies`); empty for a routed parameter, whose table reads the curve as its base (`RunningNode.curves`)
 * and writes the parameter's buffer itself.
 */
interface AutomationTarget {
  readonly param: number
  readonly buffer: Float32Array
  readonly copies: boolean
  readonly nodes: readonly RunningNode[]
  active: boolean
}

/** The buffer of a target that copies nothing. */
const NO_BUFFER = new Float32Array(0)

/**
 * The automation curves of a graph (ADR-0005: automation writes parameter buffers). `set` copies a curve into its
 * parameter's buffer and hands it to the node until `clear`; a bound parameter takes none (ADR-0004 "The value of a parameter" rule 1), and a routed
 * one hands its curve to its table. Lookups are by id through nested maps, so neither call allocates.
 */
export class Automation {
  private readonly targets = new Map<string, Map<string, AutomationTarget>>()
  private readonly active: AutomationTarget[]
  private activeCount = 0

  /** `stages` pairs each stage's plan with its running instances (one per voice for a voice stage). */
  constructor(stages: ReadonlyArray<readonly [PlanStage, readonly RunningStage[]]>, buffers: readonly PlanBuffer[], pool: BufferPool) {
    for (const [plan, running] of stages) {
      plan.nodes.forEach((node, index) => {
        const instances = running.map((stage) => stage.nodes[index] as RunningNode)
        const first = instances[0]
        if (!first) return
        const add = (param: number, buffer: Float32Array, copies: boolean) => {
          const byParam = this.targets.get(node.id) ?? new Map<string, AutomationTarget>()
          byParam.set(first.paramIds[param] as string, { param, buffer, copies, nodes: instances, active: false })
          this.targets.set(node.id, byParam)
        }
        node.automation.forEach((slot, param) => {
          if (slot >= 0) add(param, pool.channel(buffers[slot] as PlanBuffer, 0), true)
        })
        for (const table of node.tables) if (table.curve) add(table.param, NO_BUFFER, false)
      })
    }
    // Room for every target at once, so `set` never grows the list.
    this.active = new Array<AutomationTarget>([...this.targets.values()].reduce((sum, byParam) => sum + byParam.size, 0))
  }

  set(nodeId: string, paramId: string, values: Float64Array): void {
    const target = this.targets.get(nodeId)?.get(paramId)
    if (!target) return
    const { buffer, param, nodes, copies } = target
    const count = Math.min(values.length, buffer.length)
    for (let i = 0; i < count; i++) buffer[i] = values[i] as number
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n] as RunningNode
      if (node.curves[param] === null) node.curveCount++
      node.curves[param] = values
      if (copies) node.buffers[param] = buffer
    }
    if (!target.active) {
      target.active = true
      this.active[this.activeCount++] = target
    }
  }

  clear(): void {
    for (let t = 0; t < this.activeCount; t++) {
      const target = this.active[t] as AutomationTarget
      const { param, nodes, copies } = target
      for (let n = 0; n < nodes.length; n++) {
        const node = nodes[n] as RunningNode
        if (node.curves[param] !== null) node.curveCount--
        node.curves[param] = null
        if (copies) node.buffers[param] = null
      }
      target.active = false
    }
    this.activeCount = 0
  }
}
