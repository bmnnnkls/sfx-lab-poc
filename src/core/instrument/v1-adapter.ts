import {
  type DspNode,
  type DspNodeV2,
  type NodeDefinition,
  type NodeDefinitionV2,
  type NodeIO,
  type NodeSetup,
  type ParamFrame,
  type PortSpec,
  type PortSpecV2,
  type ProcessContext,
  type ProcessContextV2,
  type SendSink,
  type SignalTaps,
  MAX_BLOCK_FRAMES,
  RIGHT,
  STEREO_FRAMES,
  isStereoBuffer,
} from '../dsp'

/*
 * A build strategy for the engine PI's I1, not a second implementation (ADR-0014): it wraps a v1 definition as a v2 one
 * so that the plan executor (step 2) can run every node through `process(ctx, io, params)` while the nodes are ported in
 * batches. Each batch removes definitions from under it; step 9 deletes this file.
 *
 * It does what I0's `compile.ts` and `processStage` did, so an adapted node's output equals the v1 node's bit for bit:
 *
 * - `create` makes the v1 node with `create(sampleRate, voiceSalt)`, then calls `setChannel` (a lifted copy), then
 *   `setParam` for each stored parameter (`LegacyNodeSetup.legacyParams`), as `compileStage` did. A parameter that was
 *   not stored keeps the node's own default.
 * - `setLegacyParam` calls `setParam` at once, whatever the value, as `setStageParam` did: the executor calls it when a
 *   parameter is set from outside (`track/setParam`), so every set reaches the v1 node at the moment it did in v1, two
 *   sets between blocks included (a trigger switch pressed and released, a seed set and set back).
 * - `process` calls `setParam` only when the frame's value differs from the last one delivered (what a `ParamFeed` did),
 *   before the block, so a steady value costs nothing and a node that redesigns itself on `setParam` is not poked.
 *   `ParamFrame.values` is double, so a stored value reaches the v1 node unrounded; only a curve (`buffers`, float32) rounds.
 * - A parameter with a buffer runs the node a frame at a time, as `processAutomatedRun` did: `setParam` with the
 *   frame's value, then `process` with `frames = 1` over one-frame copies of the inputs. (A non-finite value is skipped,
 *   as a feed's is.) Nothing is allocated in `process`: what is used only inside one call (the one-frame copies of the
 *   inputs and of the context's input, the planar copies of stereo inputs, the taps' frame) is shared by every adapted
 *   node and grown in `create`; what holds a node's output from block to block (its one-frame outputs, the planar
 *   copies of its stereo outputs) stays its own.
 * - A stereo port of a node that is not `stereoCapable` is one planar buffer in v1 (`stereo.ts`): the adapter copies
 *   the channel views into a buffer of its own before the call and back after it. A lifted copy (`stereoCapable`, one
 *   instance per channel) and every mono port are handed their view as it is. An unconnected input is null.
 *
 * What the executor must do:
 *
 * - Call `setLegacyParam` on an adapted node (`isAdapted`) when a parameter is set from outside, as well as putting the
 *   value in `ParamFrame.values`.
 * - After a curve ends, a v1 node holds the last value it received from the curve's buffer (float32, the last finite
 *   frame) until something sets it again, so for the next block the executor puts that value in `ParamFrame.values`,
 *   not the stored one and not the engine's double: anything else would reach the node as one more `setParam`, which v1
 *   never made after a curve (a reseed for a seed). The stored one comes back with the next `setParam`, as in v1.
 * - Never call `reset` on an adapted node in I1: it rebuilds the v1 node, which allocates. The ported nodes reset in place.
 */

/** The note an insert graph or a shared stage sees when no voice is given: silent and ungated. */
const NO_NOTE = { frequency: 0, velocity: 0, gate: false, trigger: 0 } as const

/**
 * What the executor adds to `NodeSetup` when it creates an adapted node, so the v1 node is set up as `compileStage`
 * set it up. Both are absent for a node created by a v2 caller.
 */
export interface LegacyNodeSetup extends NodeSetup {
  /** Which channel a lifted copy runs (`DspNode.setChannel`); absent for a node that is not lifted. */
  readonly legacyChannel?: 0 | 1
  /** The patch node's stored parameters by id, applied with `setParam` at creation. Doubles: `ParamFrame.values` is float32. */
  readonly legacyParams?: Readonly<Record<string, number>>
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

const portV2 = (port: PortSpec): PortSpecV2 => ({
  id: port.id,
  label: port.label,
  ...(port.description === undefined ? {} : { description: port.description }),
  ...(port.range === undefined ? {} : { range: port.range }),
  kind: port.kind === 'notes' ? 'notes' : 'audio',
  carries: port.carries ?? 'audio',
  // A modulation input and a control port stay one signal in a lifted node (`stereoPorts` keeps them mono, and both copies
  // share the buffer, the last copy's write standing); a stereo port is two channels whatever reaches the node.
  ...(port.control === true || port.kind === 'control' ? { channels: 1 } : port.kind === 'stereo' ? { channels: 2 } : {}),
  ...(port.param === undefined ? {} : { param: port.param }),
})

/** A v1 definition as a v2 one. `create` takes a `LegacyNodeSetup` to be set up exactly as the compiler sets a v1 node up. */
export const adaptV1 = (definition: NodeDefinition): NodeDefinitionV2 => {
  const { inputs, outputs, stereoCapable, create: _create, ...rest } = definition
  const stereoPort = (port: PortSpec): boolean => port.kind === 'stereo' && stereoCapable !== true
  const hasStereoPort = [...inputs, ...outputs].some(stereoPort)
  return {
    ...rest,
    inputs: inputs.map(portV2),
    outputs: outputs.map(portV2),
    // One state per channel if it opted in; a node with fixed stereo ports handles the layout itself; the rest see one channel.
    channels: stereoCapable === true ? 'lift' : hasStereoPort ? 'layout' : 'mono',
    create: (setup) => new AdaptedNode(definition, setup),
  }
}

/** Reads the executor's extras off a setup (`NodeDefinitionV2.create` is typed with the plain `NodeSetup`). */
const legacy = (setup: NodeSetup): Partial<LegacyNodeSetup> => setup

/** Hands a node's `sends.add` the frame it is running, so a Send inside a frame-at-a-time run lands at the right offset. */
class FrameSends implements SendSink {
  sink: SendSink | undefined
  frame = 0

  add(trackId: string, source: Float32Array, amount: number, frames: number): void {
    this.sink?.add(trackId, source, amount, frames, this.frame)
  }
}

/**
 * Scratch used only inside one `process` call, shared by every adapted node: there is one audio thread, and a node's call
 * never runs another node. The per-port lists are grown in `create` to the most ports a node has, never in `process`.
 */
const scratchBuffers = {
  /** One-frame copies of each input port, mono and stereo shaped (a v1 node may tell them apart by length). */
  frameInMono: [] as Float32Array[],
  frameInStereo: [] as Float32Array[],
  /** The planar v1 buffer of each fixed stereo input port. */
  inCopy: [] as Float32Array[],
  /** One frame of the context's input, in its shape. */
  inputMono: new Float32Array(MAX_BLOCK_FRAMES),
  inputStereo: new Float32Array(STEREO_FRAMES),
  /** One frame of another track's sound, in its shape. */
  tapMono: new Float32Array(MAX_BLOCK_FRAMES),
  tapStereo: new Float32Array(STEREO_FRAMES),
}

/**
 * The context objects handed to a v1 `process` and the frame sends and taps: every field is set at the start of each
 * call, so one of each serves every adapted node. Every field present, so both keep one shape.
 */
const blankContext = (): Mutable<ProcessContext> => ({
  frames: 0,
  sampleRate: 0,
  note: NO_NOTE,
  samples: { get: () => undefined, loopOf: () => undefined },
  expression: undefined,
  input: undefined,
  sends: undefined,
  taps: undefined,
  tempo: undefined,
})

const grow = (list: Float32Array[], count: number, length: number): void => {
  while (list.length < count) list.push(new Float32Array(length))
}

/** What every instance of a definition shares: its parameter ids and which of its ports are fixed stereo ones. */
interface Shape {
  readonly ids: readonly string[]
  /** Whether each port is a fixed stereo port (one planar buffer in v1). */
  readonly inStereo: readonly boolean[]
  readonly outStereo: readonly boolean[]
}

const shapes = new WeakMap<NodeDefinition, Shape>()

const shapeOf = (definition: NodeDefinition): Shape => {
  let shape = shapes.get(definition)
  if (!shape) {
    const fixed = (port: PortSpec) => port.kind === 'stereo' && definition.stereoCapable !== true
    shape = { ids: definition.params.map((spec) => spec.id), inStereo: definition.inputs.map(fixed), outStereo: definition.outputs.map(fixed) }
    shapes.set(definition, shape)
  }
  return shape
}

/** Hands a node the one frame it is running of another track's sound, in a buffer of the source's shape. */
class FrameTaps implements SignalTaps {
  taps: SignalTaps | undefined
  frame = 0

  // Assumes a node reads one tap per frame, as Track audio does: both reads would share one scratch buffer.
  read(trackId: string, tap: number): Float32Array | undefined {
    const source = this.taps?.read(trackId, tap)
    if (!source) return undefined
    const scratch = isStereoBuffer(source) ? scratchBuffers.tapStereo : scratchBuffers.tapMono
    scratch[0] = source[this.frame] ?? 0
    if (isStereoBuffer(source)) scratch[RIGHT] = source[RIGHT + this.frame] ?? 0
    return scratch
  }
}

const blockContext = blankContext()
const frameContext = blankContext()
const frameSends = new FrameSends()
const frameTaps = new FrameTaps()

/** An adapted node: the executor sets its parameters from outside through it (see the header). */
export interface LegacyParamSink {
  setLegacyParam(index: number, value: number): void
}

export const isAdapted = (node: DspNodeV2): node is DspNodeV2 & LegacyParamSink => node instanceof AdaptedNode

class AdaptedNode implements DspNodeV2, LegacyParamSink {
  private node: DspNode
  private readonly ids: readonly string[]
  /** The value the v1 node has for each parameter, by index: what `setParam` last got, or its default. */
  private readonly last: Float64Array
  private readonly inStereo: readonly boolean[]
  private readonly outStereo: readonly boolean[]
  /** The planar v1 buffer of each fixed stereo output port; null where the port is mono and handed over as it is. */
  private readonly outCopy: ReadonlyArray<Float32Array | null>
  /** What a frame-at-a-time run gets out of the node: one buffer per output port, of which only the first frame (and the right channel's) is used. */
  private readonly frameOut: readonly Float32Array[]
  private readonly frameArgs: Array<Float32Array | null>
  /** The arguments of the v1 `process`, refilled every call. */
  private readonly inArgs: Array<Float32Array | null>
  private readonly outArgs: Float32Array[]
  private readonly channel: 0 | 1 | undefined
  private sampleId: string | null | undefined
  private trackId: string | null | undefined
  readonly readout: (() => number) | undefined
  readonly setSample: ((sampleId: string | null) => void) | undefined
  readonly setTrack: ((trackId: string | null) => void) | undefined

  constructor(
    private readonly definition: NodeDefinition,
    private readonly setup: NodeSetup,
  ) {
    const { legacyChannel, legacyParams } = legacy(setup)
    this.channel = legacyChannel
    const shape = shapeOf(definition)
    this.ids = shape.ids
    this.inStereo = shape.inStereo
    this.outStereo = shape.outStereo
    this.last = Float64Array.from(definition.params, (spec) => legacyParams?.[spec.id] ?? spec.default)
    this.node = this.build(legacyParams)

    const buffer = (stereo: boolean) => new Float32Array(stereo ? STEREO_FRAMES : MAX_BLOCK_FRAMES)
    this.outCopy = this.outStereo.map((stereo) => (stereo ? buffer(true) : null))
    this.frameOut = this.outStereo.map(buffer)
    const inputs = this.inStereo.length
    grow(scratchBuffers.frameInMono, inputs, MAX_BLOCK_FRAMES)
    grow(scratchBuffers.frameInStereo, inputs, STEREO_FRAMES)
    grow(scratchBuffers.inCopy, inputs, STEREO_FRAMES)
    this.inArgs = this.inStereo.map(() => null)
    this.frameArgs = this.inStereo.map(() => null)
    this.outArgs = [...this.frameOut]

    // Present only where the v1 node has them, because the engine tests for `readout` to find the indicators.
    if (this.node.readout) this.readout = () => this.node.readout?.() ?? 0
    if (this.node.setSample) {
      this.setSample = (sampleId) => {
        this.sampleId = sampleId
        this.node.setSample?.(sampleId)
      }
    }
    if (this.node.setTrack) {
      this.setTrack = (trackId) => {
        this.trackId = trackId
        this.node.setTrack?.(trackId)
      }
    }
  }

  /** The v1 node, set up in the order `compileStage` used: create, channel, the stored parameters. */
  private build(params: Readonly<Record<string, number>> | undefined): DspNode {
    const node = this.definition.create(this.setup.sampleRate, this.setup.voiceSalt)
    if (this.channel !== undefined) node.setChannel?.(this.channel)
    for (const [id, value] of Object.entries(params ?? {})) node.setParam(id, value)
    return node
  }

  /**
   * Back to the just-created state by making the v1 node again: a v1 node has no reset. This allocates, so it is for
   * off-the-hot-path calls only; nothing calls `reset` in I1, and the nodes ported to v2 reset in place. The parameters
   * it had and its sample and track are put back, so the next block carries on with the same settings.
   */
  reset(): void {
    this.node = this.build(undefined)
    for (const scratch of this.frameOut) scratch.fill(0)
    for (let i = 0; i < this.ids.length; i++) this.node.setParam(this.ids[i] as string, this.last[i] as number)
    if (this.sampleId !== undefined) this.node.setSample?.(this.sampleId)
    if (this.trackId !== undefined) this.node.setTrack?.(this.trackId)
  }

  setLegacyParam(index: number, value: number): void {
    const id = this.ids[index]
    if (id === undefined) return
    this.last[index] = value
    this.node.setParam(id, value)
  }

  private deliver(index: number, value: number): void {
    if (value === this.last[index] || !Number.isFinite(value)) return
    this.last[index] = value
    this.node.setParam(this.ids[index] as string, value)
  }

  process(ctx: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const { values, buffers } = params
    let varying = false
    for (let i = 0; i < this.ids.length; i++) {
      if (buffers[i]) varying = true
      else this.deliver(i, values[i] ?? (this.last[i] as number))
    }
    const { frames } = ctx

    // Inputs: a mono port is the channel's view itself, a fixed stereo port is copied into the planar buffer v1 expects
    // (a mono signal reaching it is heard in both channels).
    for (let p = 0; p < this.inArgs.length; p++) {
      const channels = io.inputs[p]
      const left = channels?.[0]
      if (!channels || !left) {
        this.inArgs[p] = null
        continue
      }
      if (this.inStereo[p]) {
        const copy = scratchBuffers.inCopy[p] as Float32Array
        const right = channels[1] ?? left
        for (let i = 0; i < frames; i++) {
          copy[i] = left[i] ?? 0
          copy[RIGHT + i] = right[i] ?? 0
        }
        this.inArgs[p] = copy
      } else this.inArgs[p] = left
    }
    for (let p = 0; p < this.outArgs.length; p++) this.outArgs[p] = (this.outCopy[p] ?? io.outputs[p]?.[0]) as Float32Array

    if (varying) this.processFrames(ctx, io, buffers)
    else this.processBlock(ctx, io)
  }

  /** The whole block in one call, as `processStage` ran a node with no varying parameter. */
  private processBlock(ctx: ProcessContextV2, io: NodeIO): void {
    const context = blockContext
    context.frames = ctx.frames
    context.sampleRate = ctx.sampleRate
    context.note = ctx.voice ?? NO_NOTE
    context.samples = ctx.samples
    context.expression = ctx.expression
    context.input = ctx.input
    context.sends = ctx.sends
    context.taps = ctx.taps
    context.tempo = ctx.tempo
    this.node.process(context, this.inArgs, this.outArgs)
    // A fixed stereo output is split back into its channels.
    for (let p = 0; p < this.outArgs.length; p++) {
      const copy = this.outCopy[p]
      const channels = io.outputs[p]
      if (!copy || !channels) continue
      const left = channels[0]
      const right = channels[1]
      for (let i = 0; i < ctx.frames; i++) {
        if (left) left[i] = copy[i] ?? 0
        if (right) right[i] = copy[RIGHT + i] ?? 0
      }
    }
  }

  /**
   * One frame at a time, as `processAutomatedRun` ran a node under an automation curve or a varying feed: the
   * varying parameters are set to the frame's value (unconditionally, as it did), the inputs are one-frame copies, the
   * context has `frames = 1`, and what the node writes is copied to the frame's place in the output. The block's
   * constant parameters were delivered before.
   */
  private processFrames(ctx: ProcessContextV2, io: NodeIO, buffers: ParamFrame['buffers']): void {
    const context = frameContext
    context.sampleRate = ctx.sampleRate
    context.note = ctx.voice ?? NO_NOTE
    context.samples = ctx.samples
    context.expression = ctx.expression
    context.tempo = ctx.tempo
    context.frames = 1
    const input = ctx.input && (ctx.input.length === STEREO_FRAMES ? scratchBuffers.inputStereo : scratchBuffers.inputMono)
    context.input = input
    frameSends.sink = ctx.sends
    frameTaps.taps = ctx.taps
    context.sends = ctx.sends && frameSends
    context.taps = ctx.taps && frameTaps

    for (let frame = 0; frame < ctx.frames; frame++) {
      frameSends.frame = frame
      frameTaps.frame = frame
      for (let i = 0; i < this.ids.length; i++) {
        const buffer = buffers[i]
        if (!buffer) continue
        const value = buffer[frame] ?? 0
        if (!Number.isFinite(value)) continue
        this.last[i] = value
        this.node.setParam(this.ids[i] as string, value)
      }
      for (let p = 0; p < this.inArgs.length; p++) {
        const source = this.inArgs[p]
        const scratch = (this.inStereo[p] ? scratchBuffers.frameInStereo : scratchBuffers.frameInMono)[p]
        if (!source || !scratch) {
          this.frameArgs[p] = null
          continue
        }
        scratch[0] = source[frame] ?? 0
        if (this.inStereo[p]) scratch[RIGHT] = source[RIGHT + frame] ?? 0
        this.frameArgs[p] = scratch
      }
      if (input && ctx.input) {
        input[0] = ctx.input[frame] ?? 0
        if (isStereoBuffer(input)) input[RIGHT] = ctx.input[RIGHT + frame] ?? 0
      }
      this.node.process(context, this.frameArgs, this.frameOut)
      for (let p = 0; p < this.frameOut.length; p++) {
        const scratch = this.frameOut[p] as Float32Array
        const output = io.outputs[p]
        const left = output?.[0]
        if (left) left[frame] = scratch[0] ?? 0
        if (this.outStereo[p]) {
          const right = output?.[1]
          if (right) right[frame] = scratch[RIGHT] ?? 0
        }
      }
    }
  }
}
