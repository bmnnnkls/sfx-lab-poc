import type {
  DspNode,
  DspNodeV2,
  NodeDefinition,
  NodeDefinitionV2,
  NodeSetup,
  ParamFrame,
  ParamSpec,
  ParamSpecV2,
  PortSpec,
  PortSpecV2,
  ProcessContext,
  ProcessContextV2,
} from './types'
import { MAX_BLOCK_FRAMES } from './block'
import { MAX_LATCHED, latchEvents } from './latch'
import { RIGHT, STEREO_FRAMES } from './stereo'
import { tempoOf } from './types'

/*
 * A build strategy for the engine PI's I1, not a second implementation (ADR-0014), and the reverse of
 * `instrument/v1-adapter.ts`: it shows a node that has been ported to v2 as the v1 definition everything outside the
 * engine still reads. The UI, the patch resolver, the node picker, the CPU harness and many tests read `nodeDefinitions`
 * and call `create(sampleRate)`, `setParam` and `process(context, inputs, outputs)` on it; they change when step 9 deletes
 * the v1 types, and this file with them. Until then a ported node is written once, as a `NodeDefinitionV2`, and listed
 * twice in the registry: itself in `portedDefinitions` (which the plan executor runs natively) and through this file in
 * the plain list (which everything else reads).
 *
 * - The definition is the v2 one minus what v1 cannot say (`channels`, the tail, gap and latency, `blockMode`, a parameter's
 *   `rate`, `smoothMs`, `structural`, `bindingsOnly` and `latch`, a port's `kind: 'audio'`, `carries: 'audio'` and
 *   `channels`), so its metadata equals what the v1 definition was. A `lift` node is `stereoCapable`, and so is a `layout`
 *   node with a port that declares no channels (`Track in`: that port follows `PatchNode.stereo`). A port's v1 kind
 *   comes back from its channels: two is a fixed `stereo` port; one is a modulation input (`control: true`), or a
 *   `kind: 'control'` port when the registry names it in `controlPorts` (v2 has no such kind, so only the caller knows).
 * - `create(sampleRate, voiceSalt)` makes the v2 node with a mono setup, the parameters at their defaults, and hands out a
 *   v1 node: `setParam(id, value)` writes the double into the `ParamFrame` at the parameter's index (and counts it for a
 *   latched parameter, as the executor does, so a press made with `setParam` pulses), `process` calls the v2 `process`
 *   with one-channel views of the buffers it was given (two for a fixed stereo port: the halves of the planar buffer) and
 *   no parameter buffer, so every parameter is a constant for the call, as it was in v1, and the latch counts are cleared
 *   after it. Before a set that counts, the node is called with no frames to take the values set so far, since v1 acted
 *   on each set at once: the order of sets between two calls then matters as it did in v1 (the engine's latch acts at the
 *   block's start instead, ADR-0005). The v2 node does the clamping to a parameter's range that v1's `Params` did.
 * - Such a `layout` node also takes v1's `setChannel`: the v1 caller then runs one copy per channel, as it ran a lifted
 *   node, so the copy hands the v2 node its buffer as that channel of the port and a scratch buffer of its own as the other.
 * - Two options say what v2 cannot (I1 step 5): `monoPorts` names the ports that declare one channel and were plain v1
 *   signal ports, not modulation inputs (Pan's input, Mono sum's output); `stereoBuffers` hands a buffer of `STEREO_FRAMES`
 *   on a port that follows the node to the v2 node as two views, since the v1 node read such a buffer as both channels (the
 *   EQ and the compressor, which no engine path ever gave one: their unit tests do); `monoBufferIsLeft` treats a mono buffer
 *   on a fixed stereo port as the v1 node did, as its left channel only (it read silence past the end for the right, and
 *   its writes there went nowhere), where the default hears it in both.
 */

/** What v1 said about a node's ports that v2 does not: the ids of its `kind: 'control'` ports (see the header). */
export interface V1Ports {
  readonly controlPorts?: readonly string[]
  /** The ids of the ports that declare one channel but were plain v1 signal ports, not modulation inputs (see the header). */
  readonly monoPorts?: readonly string[]
  /** The v1 node read a buffer of `STEREO_FRAMES` on a port that follows the node as both channels (see the header). */
  readonly stereoBuffers?: boolean
  /** A mono buffer on a fixed stereo port is the left channel only, as the v1 node read and wrote it (see the header). */
  readonly monoBufferIsLeft?: boolean
}

const portV1 = (port: PortSpecV2, controlPorts: readonly string[], monoPorts: readonly string[] = []): PortSpec => {
  const { kind, channels, carries, ...rest } = port
  // `audio` is what an undeclared meaning means in v1 (`PortSpec.carries`).
  const meaning = carries === 'audio' ? {} : { carries }
  if (kind === 'notes') return { ...rest, kind, ...meaning }
  if (channels === 2) return { ...rest, kind: 'stereo', ...meaning }
  if (controlPorts.includes(port.id)) return { ...rest, kind: 'control', ...meaning }
  return channels === 1 && !monoPorts.includes(port.id) ? { ...rest, ...meaning, control: true } : { ...rest, ...meaning }
}

const paramV1 = (param: ParamSpecV2): ParamSpec => {
  const { rate: _rate, structural: _structural, smoothMs: _smoothMs, bindingsOnly: _bindingsOnly, latch: _latch, ...rest } = param
  return rest
}

/** Stands in for a buffer in the views until a call fills them. */
const EMPTY = new Float32Array(0)

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** A v1 node around a v2 one: what `setParam` set is what the next `process` reads. */
class V2AsV1Node implements DspNode {
  private readonly frame: ParamFrame
  private readonly params: readonly ParamSpecV2[]
  private latchPending = false
  private readonly index: ReadonlyMap<string, number>
  private readonly context: Mutable<ProcessContextV2>
  /** The one-channel views handed to the v2 node, refilled every call. */
  private readonly inViews: Float32Array[][]
  private readonly outViews: Float32Array[][]
  private readonly io: { readonly inputs: Array<Float32Array[] | null>; readonly outputs: Float32Array[][] }
  /** Whether each port is a fixed stereo one (two views of one planar buffer), and the buffer its views were last cut from. */
  private readonly inStereo: readonly boolean[]
  private readonly outStereo: readonly boolean[]
  private readonly inCut: Array<Float32Array | null>
  private readonly outCut: Array<Float32Array | null>
  /** Whether each port follows the node's channels (a `layout` node's port that declares none), and the channel `setChannel` chose. */
  private readonly inFollows: readonly boolean[]
  private readonly outFollows: readonly boolean[]
  private channel: 0 | 1 | null = null
  /** The other channel of each following output, once `setChannel` was called; written by the node and never read. */
  private readonly outOther: Array<Float32Array | null>
  /**
   * With `stereoBuffers`, per port that follows the node: two views of the last stereo buffer handed to it, and that buffer
   * (null where the option is off or the port has fixed channels).
   */
  private readonly inPairs: ReadonlyArray<Float32Array[] | null>
  private readonly outPairs: ReadonlyArray<Float32Array[] | null>
  private readonly inPairCut: Array<Float32Array | null>
  private readonly outPairCut: Array<Float32Array | null>
  readonly setChannel: ((channel: 0 | 1) => void) | undefined
  readonly setSample: ((sampleId: string | null) => void) | undefined
  readonly setTrack: ((trackId: string | null) => void) | undefined
  readonly readout: (() => number) | undefined
  private readonly node: DspNodeV2

  /** With `monoBufferIsLeft`: the right channel of a fixed stereo port handed a mono buffer, silence in and a sink out. */
  private readonly silentRight: Float32Array | null
  private readonly sinkRight: Float32Array | null

  constructor(definition: NodeDefinitionV2, sampleRate: number, voiceSalt: number, stereoBuffers = false, monoBufferIsLeft = false) {
    const { params } = definition
    const setup: NodeSetup = {
      sampleRate,
      structural: Float64Array.from(params, (param) => (param.structural === true ? param.default : 0)),
      channels: 1,
      layout: 'mono',
      quality: 'normal',
      voiceSalt,
    }
    this.node = definition.create(setup)
    this.params = params
    this.index = new Map(params.map((param, at) => [param.id, at]))
    this.frame = { values: Float64Array.from(params, (param) => param.default), buffers: params.map(() => null), latched: new Uint16Array(params.length) }
    this.context = {
      frames: 0,
      hop: 1,
      sampleRate,
      tempo: 0,
      voice: undefined,
      samples: { get: () => undefined, loopOf: () => undefined },
      expression: undefined,
      input: undefined,
      sends: undefined,
      taps: undefined,
    }
    this.inStereo = definition.inputs.map((port) => port.kind === 'audio' && port.channels === 2)
    this.outStereo = definition.outputs.map((port) => port.kind === 'audio' && port.channels === 2)
    this.inCut = definition.inputs.map(() => null)
    this.outCut = definition.outputs.map(() => null)
    this.inViews = this.inStereo.map((stereo) => (stereo ? [EMPTY, EMPTY] : [EMPTY]))
    this.outViews = this.outStereo.map((stereo) => (stereo ? [EMPTY, EMPTY] : [EMPTY]))
    // Its own list of the output views (the same arrays), so a stereo pair can stand in for one port's views.
    this.io = { inputs: definition.inputs.map(() => null), outputs: [...this.outViews] }
    const pairs = (ports: readonly PortSpecV2[]) => ports.map((port) => (stereoBuffers && port.kind === 'audio' && port.channels === undefined ? [EMPTY, EMPTY] : null))
    this.inPairs = pairs(definition.inputs)
    this.outPairs = pairs(definition.outputs)
    this.inPairCut = definition.inputs.map(() => null)
    this.outPairCut = definition.outputs.map(() => null)
    this.silentRight = monoBufferIsLeft ? new Float32Array(MAX_BLOCK_FRAMES) : null
    this.sinkRight = monoBufferIsLeft ? new Float32Array(MAX_BLOCK_FRAMES) : null
    this.inFollows = definition.inputs.map((port) => followsNode(definition, port))
    this.outFollows = definition.outputs.map((port) => followsNode(definition, port))
    this.outOther = definition.outputs.map(() => null)
    if (this.inFollows.includes(true) || this.outFollows.includes(true)) {
      this.setChannel = (channel) => {
        this.channel = channel
        // Two views from now on (grown here, not in `process`), the other channel's a scratch buffer of the copy's own.
        this.outFollows.forEach((follows, p) => {
          if (!follows) return
          this.outOther[p] ??= new Float32Array(MAX_BLOCK_FRAMES)
          if ((this.outViews[p] as Float32Array[]).length < 2) (this.outViews[p] as Float32Array[]).push(EMPTY)
        })
        this.inFollows.forEach((follows, p) => {
          if (follows && (this.inViews[p] as Float32Array[]).length < 2) (this.inViews[p] as Float32Array[]).push(EMPTY)
        })
      }
    }
    const { node } = this
    // Present only where the v2 node has them: the engine tests for `readout` to find the indicators.
    if (node.setSample) this.setSample = (sampleId) => node.setSample?.(sampleId)
    if (node.setTrack) this.setTrack = (trackId) => node.setTrack?.(trackId)
    if (node.readout) this.readout = () => node.readout?.() ?? 0
  }

  setParam(id: string, value: number): void {
    const at = this.index.get(id)
    if (at === undefined) return
    const { values, latched } = this.frame
    if (latchEvents(this.params[at]?.latch, values[at] as number, value) === 1) {
      // v1 acted on the set at once, with the values set before it: the node takes those first, in a call of no frames, so
      // the press sees them as the values it held before (a Switch's pulse set just before its press times it, as in v1).
      this.settle()
      latched[at] = Math.min(MAX_LATCHED, (latched[at] as number) + 1)
      this.latchPending = true
    }
    values[at] = value
  }

  /**
   * A call of no frames: the node takes the values and latch counts so far, and renders nothing. It needs every node with
   * a latched parameter (the only ones settled) to be neutral under a call of no frames: handed the values it already holds
   * and no latch count, its later outputs, readouts and sends must be what they would have been without the call (no
   * state advanced, nothing sent, no trigger or seed consumed). Not every node is (`note` would take a new voice's trigger,
   * `send` would add zero frames), so a node that gains a latch must be checked: `v2-as-v1.test.ts` runs every ported type
   * with a latched parameter under such a call.
   */
  private settle(): void {
    this.context.frames = 0
    this.node.process(this.context, this.io, this.frame)
    if (this.latchPending) {
      this.frame.latched.fill(0)
      this.latchPending = false
    }
  }

  process(context: ProcessContext, inputs: ReadonlyArray<Float32Array | null>, outputs: readonly Float32Array[]): void {
    const ctx = this.context
    ctx.frames = context.frames
    ctx.sampleRate = context.sampleRate
    ctx.tempo = tempoOf(context)
    ctx.voice = context.note
    ctx.samples = context.samples
    ctx.expression = context.expression
    ctx.input = context.input
    ctx.sends = context.sends
    ctx.taps = context.taps
    const { inViews, outViews, io } = this
    for (let p = 0; p < inViews.length; p++) {
      const buffer = inputs[p]
      const view = inViews[p] as Float32Array[]
      const pair = this.inPairs[p]
      if (buffer && pair && buffer.length === STEREO_FRAMES) {
        if (buffer !== this.inPairCut[p]) cut(pair, buffer)
        this.inPairCut[p] = buffer
        io.inputs[p] = pair
        continue
      }
      if (buffer && this.inStereo[p]) {
        if (buffer !== this.inCut[p]) cut(view, buffer, this.silentRight)
        this.inCut[p] = buffer
      } else if (buffer && this.channel !== null && this.inFollows[p]) {
        view[0] = buffer
        view[1] = buffer
      } else if (buffer) view[0] = buffer
      io.inputs[p] = buffer ? view : null
    }
    for (let p = 0; p < outViews.length; p++) {
      const buffer = outputs[p] as Float32Array
      const view = outViews[p] as Float32Array[]
      const pair = this.outPairs[p]
      if (pair && buffer.length === STEREO_FRAMES) {
        if (buffer !== this.outPairCut[p]) cut(pair, buffer)
        this.outPairCut[p] = buffer
        io.outputs[p] = pair
        continue
      }
      io.outputs[p] = view
      if (this.outStereo[p]) {
        if (buffer !== this.outCut[p]) cut(view, buffer, this.sinkRight)
        this.outCut[p] = buffer
      } else if (this.channel !== null && this.outFollows[p]) {
        view[this.channel] = buffer
        view[1 - this.channel] = this.outOther[p] as Float32Array
      } else view[0] = buffer
    }
    this.node.process(ctx, io, this.frame)
    if (this.latchPending) {
      this.frame.latched.fill(0)
      this.latchPending = false
    }
  }
}

/**
 * The two channel views of every stereo buffer a v1 caller has handed in, made once per buffer and shared by every node:
 * a caller that hands a new buffer each call (the CPU harness's input rings) then cuts no new views in steady state
 * (ADR-0005 rule 1). Held weakly, so a buffer nobody else holds goes with its views.
 */
const halves = new WeakMap<Float32Array, readonly [Float32Array, Float32Array]>()

/**
 * The two channel views of a v1 stereo buffer (planar, the right channel at `RIGHT`), looked up when the caller hands a
 * new buffer, not per call. A mono buffer on a stereo port is heard in both channels, or only in the left one with
 * `monoRight` standing for the right (`monoBufferIsLeft`).
 */
const cut = (view: Float32Array[], buffer: Float32Array, monoRight: Float32Array | null = null): void => {
  if (buffer.length !== STEREO_FRAMES) {
    view[0] = buffer
    view[1] = monoRight ?? buffer
    return
  }
  let pair = halves.get(buffer)
  if (!pair) {
    pair = [buffer.subarray(0, RIGHT), buffer.subarray(RIGHT, STEREO_FRAMES)]
    halves.set(buffer, pair)
  }
  view[0] = pair[0]
  view[1] = pair[1]
}

/** A port of a `layout` node that declares no channels: it has the node's (`PatchNode.stereo`), as a lifted node's port does. */
const followsNode = (definition: Pick<NodeDefinitionV2, 'channels'>, port: PortSpecV2): boolean =>
  definition.channels === 'layout' && port.kind === 'audio' && port.channels === undefined

/** A ported node as the v1 definition it replaces in the plain registry (see the header). */
export const v2AsV1 = (definition: NodeDefinitionV2, { controlPorts = [], monoPorts = [], stereoBuffers = false, monoBufferIsLeft = false }: V1Ports = {}): NodeDefinition => {
  const {
    channels,
    latencySamples: _latencySamples,
    tailSeconds: _tailSeconds,
    gapSeconds: _gapSeconds,
    generator: _generator,
    sideEffects: _sideEffects,
    bypass: _bypass,
    fadeMs: _fadeMs,
    wake: _wake,
    blockMode: _blockMode,
    create: _create,
    inputs,
    outputs,
    params,
    ...rest
  } = definition
  return {
    ...rest,
    inputs: inputs.map((port) => portV1(port, controlPorts, monoPorts)),
    outputs: outputs.map((port) => portV1(port, controlPorts, monoPorts)),
    params: params.map(paramV1),
    ...(channels === undefined || channels === 'lift' || [...inputs, ...outputs].some((port) => followsNode(definition, port)) ? { stereoCapable: true as const } : {}),
    create: (sampleRate, voiceSalt = 0) => new V2AsV1Node(definition, sampleRate, voiceSalt, stereoBuffers, monoBufferIsLeft),
  }
}
