import {
  type DspNode,
  type NodeDefinition,
  type NodeIO,
  type NodeSetup,
  type ParamFrame,
  type ParamSpec,
  type PortMeaning,
  type PortSpec,
  type ProcessContext,
  type Channels,
  type SendSink,
  type SignalTaps,
  type TrackExpression,
  MAX_BLOCK_FRAMES,
} from '../../src/core/dsp'
import type { SampleLookup } from '../../src/core/sample'

/*
 * The shapes of I0's nodes (Node API v1, before ADR-0005), as the equivalence suites read them from the I0 commit through
 * git. They live here, in the test-only reference, and nowhere in `src`.
 */

/**
 * I0's stereo at the engine's mixing boundary and in its fixed stereo ports: one array, the left channel in the first
 * `MAX_BLOCK_FRAMES` samples and the right in the next. Today's boundary hands two channels (`Channels`); the adapter turns
 * them into this for an I0 node and back (`v1Input`, `V1Sends`, `V1Taps`).
 */
const RIGHT = MAX_BLOCK_FRAMES
const STEREO_FRAMES = 2 * MAX_BLOCK_FRAMES
const isStereoBuffer = (buffer: Float32Array): boolean => buffer.length === STEREO_FRAMES

/** Where an I0 Send node put its signal: one buffer, mono or I0 stereo. */
export interface V1SendSink {
  add(trackId: string, source: Float32Array, amount: number, frames: number, offset?: number): void
}

/** Where an I0 Track audio node read another track: one I0 stereo buffer. */
export interface V1SignalTaps {
  read(trackId: string, tap: number): Float32Array | undefined
}

/** The note an I0 node saw. */
interface V1Note {
  frequency: number
  velocity: number
  gate: boolean
  trigger: number
  pressure?: number
  bend?: number
}

export interface V1PortSpec {
  readonly id: string
  readonly label: string
  readonly description?: string
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  readonly kind?: 'signal' | 'stereo' | 'notes' | 'control'
  readonly carries?: PortMeaning
  /** A modulation input: stays one mono signal in a stereo node. */
  readonly control?: boolean
  readonly param?: string
}

export interface V1ProcessContext {
  readonly frames: number
  readonly sampleRate: number
  readonly note: Readonly<V1Note>
  readonly samples: SampleLookup
  readonly expression?: Readonly<TrackExpression>
  readonly input?: Float32Array
  readonly sends?: V1SendSink
  readonly taps?: V1SignalTaps
  readonly tempo?: number
}

export interface V1DspNode {
  setParam(id: string, value: number): void
  setSample?(sampleId: string | null): void
  setTrack?(trackId: string | null): void
  readout?(): number
  setChannel?(channel: 0 | 1): void
  process(context: V1ProcessContext, inputs: ReadonlyArray<Float32Array | null>, outputs: readonly Float32Array[]): void
}

/** An I0 node definition. */
export interface V1Definition {
  readonly type: string
  readonly label: string
  readonly description?: string
  readonly category?: NodeDefinition['category']
  readonly keywords?: readonly string[]
  readonly inputs: readonly V1PortSpec[]
  readonly outputs: readonly V1PortSpec[]
  readonly params: readonly ParamSpec[]
  readonly shared?: boolean
  readonly sink?: boolean
  readonly insertOnly?: boolean
  readonly stereoCapable?: boolean
  readonly usesTrack?: 'return' | 'audio'
  readonly usesSample?: boolean
  readonly global?: boolean
  readonly panelKind?: NodeDefinition['panelKind']
  readonly indicator?: true
  readonly inNotes?: true
  readonly paramSockets?: false
  create(sampleRate: number, voiceSalt?: number): V1DspNode
}

/*
 * The test-only reference of the equivalence suites (`equivalence*.ts`), not a second implementation in `src` (ADR-0014): it
 * wraps a node of the I0 commit (Node API v1, read through git) as a v2 one, so that the old node and the native one run
 * through the same `process(ctx, io, params)` and are driven by one set of inputs, one context and one `ParamFrame`. Nothing
 * in `src` uses it; it was the engine's own bridge while the nodes were ported (the engine PI's I1) and lives here since the
 * last node was.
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
 * What the driver must do:
 *
 * - Call `setLegacyParam` on an adapted node (`isAdapted`) when a parameter is set from outside, as well as putting the
 *   value in `ParamFrame.values`.
 * - After a curve ends, a v1 node holds the last value it received from the curve's buffer (float32, the last finite
 *   frame) until something sets it again, so for the next block the driver puts that value in `ParamFrame.values`,
 *   not the stored one and not the engine's double: anything else would reach the node as one more `setParam`, which v1
 *   never made after a curve (a reseed for a seed). The stored one comes back with the next `setParam`, as in v1.
 * - `reset` on an adapted node rebuilds the v1 node, which allocates: fine in a test.
 */

/** The note an insert graph or a shared stage sees when no voice is given: silent and ungated. */
const NO_NOTE = { frequency: 0, velocity: 0, gate: false, trigger: 0 } as const

/**
 * What the driver adds to `NodeSetup` when it creates an adapted node, so the v1 node is set up as `compileStage`
 * set it up. Both are absent for a node created by a v2 caller.
 */
export interface LegacyNodeSetup extends NodeSetup {
  /** Which channel a lifted copy runs (`V1DspNode.setChannel`); absent for a node that is not lifted. */
  readonly legacyChannel?: 0 | 1
  /** The patch node's stored parameters by id, applied with `setParam` at creation. Doubles: `ParamFrame.values` is float32. */
  readonly legacyParams?: Readonly<Record<string, number>>
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

const portV2 = (port: V1PortSpec): PortSpec => ({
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
export const adaptV1 = (definition: V1Definition): NodeDefinition => {
  const { inputs, outputs, stereoCapable, create: _create, ...rest } = definition
  const stereoPort = (port: V1PortSpec): boolean => port.kind === 'stereo' && stereoCapable !== true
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

/** Reads the executor's extras off a setup (`NodeDefinition.create` is typed with the plain `NodeSetup`). */
const legacy = (setup: NodeSetup): Partial<LegacyNodeSetup> => setup

/** Hands a node's `sends.add` the frame it is running, so a Send inside a frame-at-a-time run lands at the right offset. */
class FrameSends implements V1SendSink {
  sink: V1SendSink | undefined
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
const blankContext = (): Mutable<V1ProcessContext> => ({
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

const shapes = new WeakMap<V1Definition, Shape>()

const shapeOf = (definition: V1Definition): Shape => {
  let shape = shapes.get(definition)
  if (!shape) {
    const fixed = (port: V1PortSpec) => port.kind === 'stereo' && definition.stereoCapable !== true
    shape = { ids: definition.params.map((spec) => spec.id), inStereo: definition.inputs.map(fixed), outStereo: definition.outputs.map(fixed) }
    shapes.set(definition, shape)
  }
  return shape
}

/** Hands a node the one frame it is running of another track's sound, in a buffer of the source's shape. */
class FrameTaps implements V1SignalTaps {
  taps: V1SignalTaps | undefined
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

/** Today's sends board as an I0 node's: an I0 stereo buffer is handed on as its two channels. */
class V1Sends implements V1SendSink {
  sink: SendSink | undefined

  add(trackId: string, source: Float32Array, amount: number, frames: number, offset?: number): void {
    const channels: Channels = isStereoBuffer(source) ? [source.subarray(0, RIGHT), source.subarray(RIGHT)] : [source]
    this.sink?.add(trackId, channels, amount, frames, offset)
  }
}

/** Today's taps as an I0 node's: two channels read as one I0 stereo buffer (a copy), one channel as it is. */
class V1Taps implements V1SignalTaps {
  taps: SignalTaps | undefined
  private readonly copy = new Float32Array(STEREO_FRAMES)

  // A node reads one tap at a time, as Track audio does: both reads would share one copy.
  read(trackId: string, tap: number): Float32Array | undefined {
    const source = this.taps?.read(trackId, tap)
    if (!source) return undefined
    if (source.length < 2) return source[0]
    this.copy.set(source[0] as Float32Array)
    this.copy.set(source[1] as Float32Array, RIGHT)
    return this.copy
  }
}

/** Today's input as an I0 node's: one channel as it is, two as one I0 stereo buffer (a copy). */
const inputCopy = new Float32Array(STEREO_FRAMES)
const v1Input = (input: Channels | undefined): Float32Array | undefined => {
  if (!input) return undefined
  if (input.length < 2) return input[0]
  inputCopy.set(input[0] as Float32Array)
  inputCopy.set(input[1] as Float32Array, RIGHT)
  return inputCopy
}

const v1Sends = new V1Sends()
const v1Taps = new V1Taps()

const blockContext = blankContext()
const frameContext = blankContext()
const frameSends = new FrameSends()
const frameTaps = new FrameTaps()

/** An adapted node: the executor sets its parameters from outside through it (see the header). */
export interface LegacyParamSink {
  setLegacyParam(index: number, value: number): void
}

export const isAdapted = (node: DspNode): node is DspNode & LegacyParamSink => node instanceof AdaptedNode

class AdaptedNode implements DspNode, LegacyParamSink {
  private node: V1DspNode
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
    private readonly definition: V1Definition,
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
  private build(params: Readonly<Record<string, number>> | undefined): V1DspNode {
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

  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void {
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
  private processBlock(ctx: ProcessContext, io: NodeIO): void {
    const context = blockContext
    context.frames = ctx.frames
    context.sampleRate = ctx.sampleRate
    context.note = ctx.voice ?? NO_NOTE
    context.samples = ctx.samples
    context.expression = ctx.expression
    context.input = v1Input(ctx.input)
    v1Sends.sink = ctx.sends
    v1Taps.taps = ctx.taps
    context.sends = ctx.sends && v1Sends
    context.taps = ctx.taps && v1Taps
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
  private processFrames(ctx: ProcessContext, io: NodeIO, buffers: ParamFrame['buffers']): void {
    const context = frameContext
    context.sampleRate = ctx.sampleRate
    context.note = ctx.voice ?? NO_NOTE
    context.samples = ctx.samples
    context.expression = ctx.expression
    context.tempo = ctx.tempo
    context.frames = 1
    const whole = v1Input(ctx.input)
    const input = whole && (whole.length === STEREO_FRAMES ? scratchBuffers.inputStereo : scratchBuffers.inputMono)
    context.input = input
    v1Sends.sink = ctx.sends
    v1Taps.taps = ctx.taps
    frameSends.sink = ctx.sends && v1Sends
    frameTaps.taps = ctx.taps && v1Taps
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
      if (input && whole) {
        input[0] = whole[frame] ?? 0
        if (isStereoBuffer(input)) input[RIGHT] = whole[RIGHT + frame] ?? 0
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
