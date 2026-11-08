import {
  DEFAULT_TEMPO,
  type DspNodeV2,
  MAX_LATCHED,
  type NodeDefinitionV2,
  type NodeIO,
  type ParamFrame,
  type ParamLatch,
  type ProcessContextV2,
  type TrackExpression,
  latchEvents,
} from '../dsp'
import type { SampleLookup } from '../sample'
import { runtimeDefinition } from './definitions'
import type { PlanNode, PlanStage } from './plan'
import type { BufferPool, PlanBuffer } from './pool'
import { type LegacyParamSink, isAdapted } from './v1-adapter'

/*
 * Runs a plan (`plan.ts`) over a buffer pool (ADR-0005): `instantiateStage` creates every node and resolves every buffer
 * index to its views once; `runStage` is then a flat loop over the nodes with no closures and no allocation.
 *
 * Per node and block, as `processStage` did, so the sound does not change (I1 is sound-neutral):
 *
 * 1. Sums: several wires into one input are added into the input's own buffer (a mono source heard in every channel).
 * 2. Parameters (`ParamFrame`): a stored value, or the sum of a wired socket's sources' first frame, as a constant for
 *    the block; a socket whose source varies (an automation curve upstream) as the per-frame sum; an automation curve as
 *    its buffer. After a block with a buffer the parameter's value is the one the node was left holding (the last
 *    finite frame of the buffer it received, float32), as a v1 node holds it until something sets it again.
 * 3. Every instance of the node (one per channel when lifted) runs on the same frame.
 * 4. Its outputs vary when it ran under a buffer or a varying input did: a flag per buffer, by index.
 *
 * A parameter that declares a latch (ADR-0005 `latch`, `dsp/latch.ts`) also counts the sets made from outside between two
 * blocks (`setStageParam`), starting from what the patch stores (`PlanNode.latched`); the node sees the count in
 * `ParamFrame.latched` in its next block, and only then: it is cleared once the node has run. A curve counts nothing.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** One context object per stage, filled in place every block. */
export type StageContext = Mutable<ProcessContextV2>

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
  readonly targetFlag: number
  readonly sourceFlags: Int32Array
  /** One view per channel of the target, and for each the source views added into it. */
  readonly targets: readonly Float32Array[]
  readonly sources: ReadonlyArray<readonly Float32Array[]>
}

interface RunningFeed {
  readonly param: number
  /** The first channel of each source (a socket is one signal). */
  readonly sources: readonly Float32Array[]
  readonly sourceFlags: Int32Array
  /** Where several sources are added per frame when one varies; null for one source, handed over as it is. */
  readonly scratch: Float32Array | null
}

/** A node of a running stage: its instances, their views, and its parameters. */
export interface RunningNode {
  readonly id: string
  readonly runs: readonly DspNodeV2[]
  /** The instances that wrap a v1 node: a parameter set from outside reaches them at once, as `setParam` did (I1 only). */
  readonly adapted: readonly LegacyParamSink[]
  readonly ios: readonly NodeIO[]
  /** Parameter index by id. */
  readonly params: ReadonlyMap<string, number>
  readonly paramIds: readonly string[]
  /** 1 for a parameter a wire drives: its stored value is ignored. Shared by the node's instances in every voice. */
  readonly driven: Uint8Array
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
  readonly outputFlags: Int32Array
  readonly varyingFrom: Int32Array
  readonly sums: readonly RunningSum[]
  readonly feeds: readonly RunningFeed[]
}

export interface RunningStage {
  readonly nodes: readonly RunningNode[]
  readonly byId: ReadonlyMap<string, RunningNode>
  readonly context: StageContext
  /** Whether each buffer varies inside the block, by flag index; shared by every stage of a graph. */
  readonly flags: Uint8Array
}

/** A definition's parameter indices by id, its ids and its latches, shared by every node of the type. */
interface ParamTable {
  readonly params: ReadonlyMap<string, number>
  readonly ids: readonly string[]
  readonly latches: ReadonlyArray<ParamLatch | undefined>
}

const paramTables = new WeakMap<NodeDefinitionV2, ParamTable>()

const paramTable = (definition: NodeDefinitionV2): ParamTable => {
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

/** Which parameters of a plan node a wire drives, shared by its instances in every voice. */
const drivenTables = new WeakMap<PlanNode, Uint8Array>()

const drivenOf = (node: PlanNode, count: number): Uint8Array => {
  let driven = drivenTables.get(node)
  if (!driven) {
    driven = new Uint8Array(count)
    for (const feed of node.feeds) driven[feed.param] = 1
    drivenTables.set(node, driven)
  }
  return driven
}

/**
 * The flag of a buffer: its index for a graph buffer, and one more `buffers.length` per voice for a voice buffer, so one
 * array holds every voice's flags and the stages share the global ones (`flags` is `buffers.length × (voices + 1)` long).
 */
const flagIndex = (buffers: readonly PlanBuffer[], index: number, voice: number): number =>
  buffers[index]?.region === 'voice' ? buffers.length * (voice + 1) + index : index

/**
 * Creates every node of `plan` and resolves its buffers to views of `pool`: `voice` is the voice instantiated (its slot is
 * its nodes' salt, ADR-0012), -1 outside a voice stage. Nodes are created in plan order, each instance with its setup,
 * then given its sample and track, as `compileStage` did.
 */
export const instantiateStage = (
  plan: PlanStage,
  buffers: readonly PlanBuffer[],
  pool: BufferPool,
  flags: Uint8Array,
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
  const flag = (index: number) => flagIndex(buffers, index, voice)

  const nodes = plan.nodes.map((node): RunningNode => {
    const definition = runtimeDefinition(node.type)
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
    return {
      id: node.id,
      runs,
      adapted: runs.filter(isAdapted),
      ios,
      params,
      paramIds: ids,
      driven: drivenOf(node, count),
      values,
      buffers: paramBuffers,
      latched,
      frame: { values, buffers: paramBuffers, latched },
      latches,
      latchPending: latched.some((count) => count > 0),
      curves: Array.from({ length: count }, () => null),
      curveCount: 0,
      outputFlags: Int32Array.from(node.outputs, flag),
      varyingFrom: Int32Array.from(node.varyingFrom, flag),
      sums: node.sums.map((sum) => {
        const targets = views(sum.target)
        return {
          targetFlag: flag(sum.target),
          sourceFlags: Int32Array.from(sum.sources, flag),
          targets,
          // A mono source is heard in every channel; a stereo one reaching a mono input gives its first channel.
          sources: targets.map((_, channel) => sum.sources.map((source) => view(source, channel))),
        }
      }),
      feeds: node.feeds.map((feed) => ({
        param: feed.param,
        sources: feed.sources.map((source) => view(source, 0)),
        sourceFlags: Int32Array.from(feed.sources, flag),
        scratch: feed.scratch < 0 ? null : view(feed.scratch, 0),
      })),
    }
  })
  return { nodes, byId: new Map(nodes.map((node) => [node.id, node])), context, flags }
}

/** Adds the sources into the target, channel by channel, and flags the target when a source varies. */
const runSum = (sum: RunningSum, flags: Uint8Array, frames: number): void => {
  const sourceFlags = sum.sourceFlags
  let varying = 0
  for (let k = 0; k < sourceFlags.length; k++) varying |= flags[sourceFlags[k] as number] as number
  flags[sum.targetFlag] = varying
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
 * Fills a wired parameter: the sum of the sources' first frame as its value (a non-finite sum keeps the last good one),
 * and, when a source varies, the per-frame sum as its buffer. Returns whether it did.
 */
const runFeed = (feed: RunningFeed, node: RunningNode, flags: Uint8Array, frames: number): boolean => {
  const sources = feed.sources
  const sourceFlags = feed.sourceFlags
  let value = 0
  let varying = 0
  for (let k = 0; k < sources.length; k++) {
    value += (sources[k] as Float32Array)[0] as number
    varying |= flags[sourceFlags[k] as number] as number
  }
  if (Number.isFinite(value)) node.values[feed.param] = value
  if (varying === 0) {
    node.buffers[feed.param] = null
    return false
  }
  const scratch = feed.scratch
  if (scratch === null) {
    node.buffers[feed.param] = sources[0] as Float32Array
    return true
  }
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let k = 0; k < sources.length; k++) sum += (sources[k] as Float32Array)[i] as number
    scratch[i] = sum
  }
  node.buffers[feed.param] = scratch
  return true
}

/**
 * After a block with buffers: each such parameter's value is what the node last received from its buffer, the last
 * finite frame (a curve's float32 value, not the engine's double), so nothing is delivered again on the next block.
 */
const holdLastFrames = (node: RunningNode, frames: number): void => {
  const { buffers, values } = node
  for (let p = 0; p < buffers.length; p++) {
    const buffer = buffers[p]
    if (!buffer) continue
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
  const { nodes, context, flags } = stage
  const frames = context.frames
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const outputFlags = node.outputFlags
    for (let k = 0; k < outputFlags.length; k++) flags[outputFlags[k] as number] = 0
    const sums = node.sums
    for (let k = 0; k < sums.length; k++) runSum(sums[k] as RunningSum, flags, frames)
    let varying = node.curveCount > 0
    const feeds = node.feeds
    for (let k = 0; k < feeds.length; k++) if (runFeed(feeds[k] as RunningFeed, node, flags, frames)) varying = true

    const runs = node.runs
    const ios = node.ios
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNodeV2).process(context, ios[r] as NodeIO, node.frame)
    // Every instance has seen the latch counts: they were for this block only.
    if (node.latchPending) {
      node.latched.fill(0)
      node.latchPending = false
    }

    if (varying) holdLastFrames(node, frames)
    else {
      const from = node.varyingFrom
      for (let k = 0; k < from.length; k++) {
        if (flags[from[k] as number] === 1) {
          varying = true
          break
        }
      }
    }
    if (varying) for (let k = 0; k < outputFlags.length; k++) flags[outputFlags[k] as number] = 1
  }
}

/**
 * Changes a parameter of a node of the stage, for every instance: the value of its next blocks, and at once, whatever
 * the value, for an instance that wraps a v1 node, as `setParam` delivered it, so two sets between blocks both reach it
 * (a trigger switch pressed and released). A latched parameter of a v2 node counts the set (`dsp/latch.ts`) against the
 * value it had, which is what the node shows in its next block, so the same press reaches it too. A parameter with a wire
 * into its socket is left alone: the wire wins. A value that is not a finite number is ignored.
 */
export const setStageParam = (stage: RunningStage, nodeId: string, paramId: string, value: number): void => {
  const node = stage.byId.get(nodeId)
  const param = node?.params.get(paramId)
  if (!node || param === undefined || node.driven[param] === 1 || !Number.isFinite(value)) return
  if (latchEvents(node.latches[param], node.values[param] as number, value) === 1) {
    const count = node.latched[param] as number
    if (count < MAX_LATCHED) node.latched[param] = count + 1
    node.latchPending = true
  }
  node.values[param] = value
  const adapted = node.adapted
  for (let r = 0; r < adapted.length; r++) (adapted[r] as LegacyParamSink).setLegacyParam(param, value)
}

export const setStageSample = (stage: RunningStage, nodeId: string, sampleId: string | null): void => {
  const node = stage.byId.get(nodeId)
  if (node) for (const run of node.runs) run.setSample?.(sampleId)
}

/**
 * Adds the latest value of every indicator node of the stage to `into`, by node id (`DspNodeV2.readout`). Nothing is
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

/** A parameter's automation: one float32 buffer for every instance of its node (one per voice), written once per curve. */
interface AutomationTarget {
  readonly param: number
  readonly buffer: Float32Array
  readonly nodes: readonly RunningNode[]
  active: boolean
}

/**
 * The automation curves of a graph (ADR-0005: automation writes parameter buffers). `set` copies a curve into its
 * parameter's buffer and hands it to the node until `clear`; a wired parameter takes none, as before. Lookups are by
 * id through nested maps, so neither call allocates.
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
        node.automation.forEach((slot, param) => {
          if (slot < 0) return
          const byParam = this.targets.get(node.id) ?? new Map<string, AutomationTarget>()
          byParam.set(first.paramIds[param] as string, { param, buffer: pool.channel(buffers[slot] as PlanBuffer, 0), nodes: instances, active: false })
          this.targets.set(node.id, byParam)
        })
      })
    }
    // Room for every target at once, so `set` never grows the list.
    this.active = new Array<AutomationTarget>([...this.targets.values()].reduce((sum, byParam) => sum + byParam.size, 0))
  }

  set(nodeId: string, paramId: string, values: Float64Array): void {
    const target = this.targets.get(nodeId)?.get(paramId)
    if (!target) return
    const { buffer, param, nodes } = target
    const count = Math.min(values.length, buffer.length)
    for (let i = 0; i < count; i++) buffer[i] = values[i] as number
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n] as RunningNode
      if (node.curves[param] === null) node.curveCount++
      node.curves[param] = values
      node.buffers[param] = buffer
    }
    if (!target.active) {
      target.active = true
      this.active[this.activeCount++] = target
    }
  }

  clear(): void {
    for (let t = 0; t < this.activeCount; t++) {
      const target = this.active[t] as AutomationTarget
      const { param, nodes } = target
      for (let n = 0; n < nodes.length; n++) {
        const node = nodes[n] as RunningNode
        if (node.curves[param] !== null) node.curveCount--
        node.curves[param] = null
        node.buffers[param] = null
      }
      target.active = false
    }
    this.activeCount = 0
  }
}
