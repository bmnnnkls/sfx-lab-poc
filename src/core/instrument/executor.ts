import {
  DEFAULT_TEMPO,
  type DownmixMatrix,
  type DspNode,
  MAX_CHANNELS,
  MAX_LATCHED,
  type NodeDefinition,
  type NodeIO,
  type ParamFrame,
  type ParamLatch,
  type PortSpec,
  type ProcessContext,
  type TrackExpression,
  latchEvents,
  requireNodeDefinition,
} from '../dsp'
import { followsChannels } from '../patch'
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
 * 1. Sums: several wires into one input are added into the input's own buffer: a source of the input's channels channel by
 *    channel, a mono one heard in every channel, any other through its matrix's taps (`PlanSum.downmix`), as `downmixInto`
 *    computes them (ADR-0006 rule 3; the table is in `docs/architecture/mixing-and-routing.md`).
 * 2. Parameters (`ParamFrame`): a stored value, as a constant for the block; an automation curve as its buffer; the ramp of a
 *    value set from outside as its buffer (`automation.ts`, written before the stage runs; ADR-0004 "Rates and smoothing"
 *    rule 4); a parameter that a wire moves through its table (`param-table.ts`, ADR-0004): its target worked out once per
 *    block from the last frame of each source, and a ramp to it from the value the last block ended on; or, at audio rate, the
 *    formula at every frame, and no buffer when every source holds still. A curve, or the ramp of a set, is a routed
 *    parameter's base frame by frame. A voice's first block after it starts (`restartStage`) and a
 *    graph's first block ramp from the formula at each source's frame 0, never from the previous block's value. After a block
 *    under a curve the parameter's value is the one the node was left holding (the last finite frame of the buffer it
 *    received, float32), until something sets it again; after a block of a table, its target (at audio rate, its last frame).
 * 3. Every instance of the node (one per channel when lifted, each on its channel's view of the ports that follow the node's
 *    channels, all on the same view of a port that declares its count) runs on the same frame.
 *
 * Block mode (ADR-0005 "Rates are decided by the executor, not by the wire"; `PlanNode.blockMode`): a node whose outputs only
 * block-rate readers take renders one frame with `ctx.hop` the block's frames (`runOneFrame`): its inputs are their last frames,
 * copied into a frame of its own, and its frame is copied to the block's last place, which every reader takes (a block-rate
 * table reads its sources' last frames; a block-mode reader's input is that frame). Block mode never changes the sound: the
 * frame is the full render's last, bit for bit, and where one frame would not be exact the node renders the whole block:
 * - in the stage's first block, or its voice's first since it started (`fresh`), whose parameters ramp from their sources'
 *   frame 0; and in a block the stage's owner marks `fullRate` (an instrument's global stage while a voice starts);
 * - when one of its parameters moves inside the block (a ramp, a curve, a set's ramp: a buffer) and no wire reaches its inputs:
 *   a modulator integrates its parameters over the block (an LFO's phase its rate), and one frame holds only their end. A node
 *   in block mode with a wired input is a stateless rule (of the types that declare `blockMode`, only the pure math rules have
 *   an input that carries neither gate nor trigger; `dsp/nodes/block-mode.test.ts` keeps it so), so it takes each moving
 *   parameter at the block's last frame, as its last frame reads it; it couldn't render the whole block anyway, since the
 *   producers of its inputs may have rendered one frame.
 *
 * A parameter that declares a latch (ADR-0005 `latch`, `dsp/latch.ts`) also counts the sets made from outside between two
 * blocks (`setStageParam`, `setNodeParam`), starting from what the patch stores (`PlanNode.latched`); the node sees the count
 * in `ParamFrame.latched` in its next block, and only then: it is cleared once the node has run. A curve counts nothing.
 *
 * `setStageParam` and `setStageRouteDepth` take a value at once (the jump). The graphs (`Instrument`, `FxGraph`) set values
 * from outside through `Automation`, which ramps them over the parameter's `smoothMs` and comes here for those that jump; a
 * note graph's helpers (`NoteControlGraph`) are outside ADR-0005 and jump.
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

/** A sum of a running node (`PlanSum`, resolved to views). Exported for its tests. */
export interface RunningSum {
  /** One view per channel of the target. */
  readonly targets: readonly Float32Array[]
  /**
   * Per source, in the patch's order: a view per channel of the target (a mono source's one view in each), added channel by
   * channel; or, for a source in `downmix`, a view per channel of the source.
   */
  readonly sources: ReadonlyArray<readonly Float32Array[]>
  /** Per source, the matrix it reaches the target through (`PlanSum.downmix`), null for one added channel by channel. */
  readonly downmix: ReadonlyArray<DownmixMatrix | null>
  /** The matrix of a sum's only source when the table takes it: written into the target, as `downmixInto` writes it, not added to zero. */
  readonly only: DownmixMatrix | null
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
  /** The latch counts the node was created with (`PlanNode.latched`), shown again after `resetStage`. */
  readonly createdLatched: readonly number[]
  /** The automation curve under each parameter this block, as the engine gave it (doubles); null for none. Counts `curveCount`; the node reads the float32 buffer. */
  readonly curves: Array<Float64Array | null>
  curveCount: number
  readonly sums: readonly RunningSum[]
  /** Renders one frame per block (`PlanNode.blockMode`), unless `runOneFrame` finds it must render the block. */
  readonly blockMode: boolean
  /** A wire reaches one of its inputs. */
  readonly wired: boolean
  /** In block mode, each instance's `NodeIO`: every wired input a frame of its own (`frameInputs`), the outputs as in `ios`. */
  readonly frameIos: readonly NodeIO[]
  /** The input views whose last frame is copied into the frame at the same index of `frameInputs` before a block-mode frame. */
  readonly frameSources: readonly Float32Array[]
  readonly frameInputs: readonly Float32Array[]
  /** Every output view, whose frame 0 is copied to the block's last frame after a block-mode frame. */
  readonly frameOutputs: readonly Float32Array[]
  /** The frame a block-mode node with a wired input gets while a parameter moves: each value at the block's last frame (`lastValues`), no buffer. */
  readonly lastFrame: ParamFrame
  readonly lastValues: Float64Array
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
  /** How many of its nodes are in block mode (`PlanNode.blockMode`). */
  readonly blockNodes: number
  /** A block-mode node's context: one frame (`frames` 1) standing for the block (`hop`), everything else as `context` says. */
  readonly frameContext: StageContext
  /**
   * Set by the stage's owner for the next block: every node renders the whole block, block mode or not (an instrument's global
   * stage while a voice starts, since that voice's parameters ramp from frame 0 of the global sources they read). Cleared by
   * `runStage`.
   */
  fullRate: boolean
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

/** How far apart two lanes of one voice put their nodes' salts (`NodeSetup.voiceSalt`): above any slot, so no two copies share one. */
export const LANE_SALT_STRIDE = 64

/**
 * Creates every node of `plan` and resolves its buffers to views of `pool`: `voice` is the voice instantiated, -1 outside a voice
 * stage, and `lane` its unison lane (ADR-0007 rule 3), whose copy of the voice region the stage's buffers are in. Its nodes' salt is
 * the slot plus `LANE_SALT_STRIDE` times the lane, so lane 0's is the slot (ADR-0012), and their `NodeSetup.lane` the lane. Nodes are
 * created in plan order, each instance with its setup, then given its sample and track, as `compileStage` did.
 */
export const instantiateStage = (
  plan: PlanStage,
  buffers: readonly PlanBuffer[],
  pool: BufferPool,
  context: StageContext,
  voice = -1,
  lane = 0,
): RunningStage => {
  const at = (index: number): PlanBuffer => buffers[index] as PlanBuffer
  const copy = voice < 0 ? 0 : voice * pool.lanes + lane
  // One view per channel of a buffer, however many readers it has.
  const cache = new Map<number, Float32Array>()
  const view = (index: number, channel: number): Float32Array => {
    const key = index * MAX_CHANNELS + Math.min(channel, at(index).channels - 1)
    let found = cache.get(key)
    if (!found) {
      found = pool.channel(at(index), channel, copy)
      cache.set(key, found)
    }
    return found
  }
  const views = (index: number): Float32Array[] => Array.from({ length: at(index).channels }, (_, channel) => view(index, channel))
  const first = (index: number): Float32Array => view(index, 0)
  const routes = new Map<string, RouteRef>()
  const frameContext = stageContext(context.sampleRate, context.samples, context.expression)
  frameContext.frames = 1

  const nodes = plan.nodes.map((node): RunningNode => {
    const definition = requireNodeDefinition(node.type)
    const runs = node.setups.map((setup) => {
      const dsp = definition.create(voice >= 0 ? { ...setup, voiceSalt: voice + LANE_SALT_STRIDE * lane, lane } : setup)
      if (node.sampleId !== undefined) dsp.setSample?.(node.sampleId)
      if (node.trackId !== undefined) dsp.setTrack?.(node.trackId)
      if (node.tuningId !== undefined) dsp.setTuning?.(node.tuningId)
      return dsp
    })
    // A lifted instance gets its own channel of every port that follows the node's channels; a port that declares its count
    // (the filter's `cutoff`, the gain's `cv`, the compressor's `gr`) is shared by every instance.
    const portViews = (port: PortSpec | undefined, index: number, channel: number): Float32Array[] =>
      node.lifted && port !== undefined && followsChannels(port) ? [view(index, channel)] : views(index)
    const ios = runs.map((_, channel): NodeIO => ({
      inputs: node.inputs.map((index, p) => (index < 0 ? null : portViews(definition.inputs[p], index, channel))),
      outputs: node.outputs.map((index, p) => portViews(definition.outputs[p], index, channel)),
    }))
    const count = definition.params.length
    const values = Float64Array.from(node.values)
    const paramBuffers: Array<Float32Array | null> = Array.from({ length: count }, () => null)
    const latched = Uint16Array.from(node.latched)
    const { params, ids, latches } = paramTable(definition)
    const { bound, tableOf } = wiredOf(node, count)
    const tables = node.tables.map((table) => new RunningTable(table, values[table.param] as number, first))
    for (const table of tables) table.ids.forEach((id, index) => routes.set(id, { table, index }))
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
      createdLatched: node.latched,
      curves: Array.from({ length: count }, () => null),
      curveCount: 0,
      sums: node.sums.map((sum): RunningSum => {
        const targets = views(sum.target)
        const downmix = sum.sources.map((_, k) => sum.downmix?.[k] ?? null)
        return {
          targets,
          // A mono source is heard in every channel (its one view in each); one the table takes is read whole.
          sources: sum.sources.map((source, k) => (downmix[k] === null ? targets.map((_, channel) => view(source, channel)) : views(source))),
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
    }
  })
  const blockNodes = nodes.reduce((count, node) => count + (node.blockMode ? 1 : 0), 0)
  return { nodes, byId: new Map(nodes.map((node) => [node.id, node])), context, routes, fresh: true, blockNodes, frameContext, fullRate: false }
}

/** What a node not in block mode holds in place of block mode's views, so every running node has one shape. */
const NO_IOS: readonly NodeIO[] = []
const NO_VIEWS: readonly Float32Array[] = []
const NO_VALUES = new Float64Array(0)
const NO_FRAME: ParamFrame = { values: NO_VALUES, buffers: [], latched: new Uint16Array(0) }

/** A voice starts a note: its next block ramps every parameter from its sources' frame 0, not from where the last note left it (ADR-0004 "Rates and smoothing" rule 1). */
export const restartStage = (stage: RunningStage): void => {
  stage.fresh = true
}

/**
 * A stolen voice's stage back to the just-created state, without reallocating (ADR-0005 `reset`, ADR-0007 rule 4): every instance
 * of every node `reset()`, the latch counts it was created with shown again (a switch stored on pulses as in a new voice), and the
 * next block a first one. The parameters keep their values: those are the patch's and what was set since, as a new voice gets them.
 */
export const resetStage = (stage: RunningStage): void => {
  const nodes = stage.nodes
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const runs = node.runs
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).reset()
    // On top of any set from outside since the last block, which every voice is still to see.
    const created = node.createdLatched
    const latched = node.latched
    for (let p = 0; p < latched.length; p++) {
      const count = (latched[p] as number) + (created[p] as number)
      latched[p] = count
      if (count > 0) node.latchPending = true
    }
  }
  stage.fresh = true
}

/**
 * Frames `from` to `to` of `inputs` through `matrix`'s taps into `outputs`: `downmixInto`'s taps and arithmetic over a range,
 * so a block-mode reader's last frame is the full block's. Written (`write`), each frame is what `downmixInto` writes; added,
 * each frame is rounded to a float32 first, so a downmixed source adds the same float32 term as `downmixInto` into a buffer of
 * its own would. Allocates nothing.
 */
const downmixFrames = (matrix: DownmixMatrix, inputs: readonly Float32Array[], outputs: readonly Float32Array[], from: number, to: number, write: boolean): void => {
  if (matrix.average) {
    const left = inputs[0] as Float32Array, right = inputs[1] as Float32Array, out = outputs[0] as Float32Array
    if (write) for (let i = from; i < to; i++) out[i] = ((left[i] as number) + (right[i] as number)) * 0.5
    else for (let i = from; i < to; i++) out[i] = (out[i] as number) + Math.fround(((left[i] as number) + (right[i] as number)) * 0.5)
    return
  }
  const { outChannels, tapStart, tapInput, tapGain } = matrix
  for (let o = 0; o < outChannels; o++) {
    const out = outputs[o] as Float32Array
    const first = tapStart[o] as number, end = tapStart[o + 1] as number
    for (let i = from; i < to; i++) {
      let sum = 0
      for (let t = first; t < end; t++) sum += (tapGain[t] as number) * ((inputs[tapInput[t] as number] as Float32Array)[i] as number)
      out[i] = write ? sum : (out[i] as number) + Math.fround(sum)
    }
  }
}

/**
 * Frames `from` to `to` of a sum: the target cleared, then each source added in the patch's order, channel by channel (each
 * partial sum a float32) or through the table. A single source the table takes is written as `downmixInto` writes it.
 * Exported for its tests (a matrix the plan can't build yet, such as quad into stereo).
 */
export const sumFrames = (sum: RunningSum, from: number, to: number): void => {
  const { targets, sources, downmix, only } = sum
  if (only !== null) {
    downmixFrames(only, sources[0] as readonly Float32Array[], targets, from, to, true)
    return
  }
  for (let c = 0; c < targets.length; c++) (targets[c] as Float32Array).fill(0, from, to)
  for (let k = 0; k < sources.length; k++) {
    const views = sources[k] as readonly Float32Array[]
    const matrix = downmix[k] as DownmixMatrix | null
    if (matrix !== null) {
      downmixFrames(matrix, views, targets, from, to, false)
      continue
    }
    for (let c = 0; c < targets.length; c++) {
      const target = targets[c] as Float32Array
      const source = views[c] as Float32Array
      for (let i = from; i < to; i++) target[i] = (target[i] as number) + (source[i] as number)
    }
  }
}

/** Adds the sources into the target for the block's frames. */
const runSum = (sum: RunningSum, frames: number): void => sumFrames(sum, 0, frames)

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

/**
 * Runs every node of a stage for `stage.context.frames` frames: a node in block mode one frame standing for them, unless the
 * block must be whole (the stage's first, its voice's first, or one its owner marks `fullRate`). Allocates nothing.
 */
export const runStage = (stage: RunningStage): void => {
  const { nodes, context } = stage
  const frames = context.frames
  const fresh = stage.fresh
  const oneFrame = stage.blockNodes > 0 && frames > 1 && !fresh && !stage.fullRate
  if (oneFrame) {
    const frameContext = stage.frameContext
    frameContext.hop = frames
    frameContext.tempo = context.tempo
    frameContext.voice = context.voice
    frameContext.expression = context.expression
    frameContext.input = context.input
    frameContext.sends = context.sends
    frameContext.taps = context.taps
  }
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    if (oneFrame && node.blockMode) {
      runOneFrame(node, context, stage.frameContext, frames)
      continue
    }
    const sums = node.sums
    for (let k = 0; k < sums.length; k++) runSum(sums[k] as RunningSum, frames)
    const tables = node.tables
    for (let k = 0; k < tables.length; k++) {
      const table = tables[k] as RunningTable
      // The base frame by frame: a curve, or the ramp of a set from outside (`Automation`), or neither.
      table.run(node.values, node.buffers, table.curve ? node.curves[table.param] ?? table.ramp : null, frames, fresh)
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
  stage.fullRate = false
}

/** A sum's last frame only, added as `runSum` adds every frame (each partial sum a float32), for a block-mode reader. */
const sumLastFrame = (sum: RunningSum, last: number): void => sumFrames(sum, last, last + 1)

/**
 * A block-mode node's block (see the header): its parameters as at full rate (a table's target from its sources' last frames);
 * then, when one moves inside the block and no wire reaches the node's inputs, the whole block; otherwise one frame standing for
 * the block, from its inputs' last frames and, for a moving parameter, the value its last frame holds (the buffer's last finite
 * frame, as a node takes a buffer frame by frame), copied to the last place of each output.
 */
const runOneFrame = (node: RunningNode, context: StageContext, frameContext: StageContext, frames: number): void => {
  const last = frames - 1
  const sums = node.sums
  for (let k = 0; k < sums.length; k++) sumLastFrame(sums[k] as RunningSum, last)
  const tables = node.tables
  for (let k = 0; k < tables.length; k++) {
    const table = tables[k] as RunningTable
    table.run(node.values, node.buffers, table.curve ? node.curves[table.param] ?? table.ramp : null, frames, false)
  }
  const buffers = node.buffers
  let moving = false
  for (let p = 0; p < buffers.length; p++) {
    if (buffers[p] !== null) {
      moving = true
      break
    }
  }
  const runs = node.runs
  if (moving && !node.wired) {
    const ios = node.ios
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(context, ios[r] as NodeIO, node.frame)
  } else {
    let frame = node.frame
    if (moving) {
      const values = node.lastValues
      values.set(node.values)
      for (let p = 0; p < buffers.length; p++) {
        const buffer = buffers[p]
        if (buffer === null || buffer === undefined) continue
        for (let i = last; i >= 0; i--) {
          const value = buffer[i] as number
          if (value - value === 0) {
            values[p] = value
            break
          }
        }
      }
      frame = node.lastFrame
    }
    const sources = node.frameSources
    const inputs = node.frameInputs
    for (let k = 0; k < sources.length; k++) (inputs[k] as Float32Array)[0] = (sources[k] as Float32Array)[last] as number
    const ios = node.frameIos
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(frameContext, ios[r] as NodeIO, frame)
    const outputs = node.frameOutputs
    for (let k = 0; k < outputs.length; k++) {
      const output = outputs[k] as Float32Array
      output[last] = output[0] as number
    }
  }
  if (node.latchPending) {
    node.latched.fill(0)
    node.latchPending = false
  }
  for (let k = 0; k < tables.length; k++) (tables[k] as RunningTable).commit(node.values)
  if (node.curveCount > 0) holdCurveEnds(node, frames)
}

/**
 * Changes a parameter of a node of the stage, for every instance, at once: the value of its next blocks. This is the jump; a set
 * from outside the graph reaches it through `Automation.setParam`, which ramps where the parameter is smoothed (ADR-0004 "Rates and
 * smoothing" rule 4) and comes here for one that jumps, before a graph's first block and under a curve. A latched parameter
 * counts the set (`dsp/latch.ts`) against the value it had, which is what the node shows in its next block, so two sets between
 * blocks both reach it (a trigger switch pressed and released). A parameter with a binding is left alone: the binding is its
 * base (ADR-0004 "The value of a parameter" rule 1). A parameter with routes and no binding takes the value as its base (rule 8):
 * at block rate its next block ramps to the new target; at audio rate the next block is the new formula from its first frame. A
 * value that is not a finite number is ignored.
 */
export const setStageParam = (stage: RunningStage, nodeId: string, paramId: string, value: number): void => {
  const node = stage.byId.get(nodeId)
  const param = node?.params.get(paramId)
  if (!node || param === undefined || !Number.isFinite(value)) return
  const io = SET_VALUE
  io[0] = value
  setNodeParam(node, param, io, 0)
}

/** The value `setStageParam` hands on. */
const SET_VALUE = new Float64Array(1)

/**
 * `setStageParam` on one node, by parameter index, with the value in `values[index]` (a double passed to a call is boxed): the
 * jump, for every instance in turn. A bound parameter is left alone.
 */
export const setNodeParam = (node: RunningNode, param: number, values: Float64Array, index: number): void => {
  if (node.bound[param] === 1) return
  const value = values[index] as number
  const latch = node.latches[param]
  if (latch !== undefined && latchEvents(latch, node.values[param] as number, value) === 1) {
    const count = node.latched[param] as number
    if (count < MAX_LATCHED) node.latched[param] = count + 1
    node.latchPending = true
  }
  const table = node.tableOf[param] as number
  if (table >= 0) (node.tables[table] as RunningTable).setBaseAt(values, index)
  else node.values[param] = value
}

/**
 * Changes a route's depth in place, by its wire's id, at once: read from the next block on, which at block rate ramps to the new
 * target, and at audio rate is the new formula from its first frame. `Automation.setRouteDepth` ramps a depth set by command
 * (`track/setRouteDepth`, I2 decision 9) over the parameter's `smoothMs` instead (ADR-0004 "Rates and smoothing" rule 4).
 * Clamped to −1..1; a value that is not a finite number is ignored, as is an unknown wire.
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
