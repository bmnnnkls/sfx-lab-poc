import type { SampleLookup } from '../sample'
import { MAX_BLOCK_FRAMES } from './block'
import { MAX_LATCHED, latchEvents } from './latch'
import { layoutOf } from './layout'
import { type Channels, type DspNode, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type PortSpec, type ProcessContext, type SendSink, type SignalTaps, type TrackExpression, type VoiceState, tempoOf } from './types'

/*
 * A node run outside an engine: made from its definition, its parameters set by id, called with plain arrays. For code
 * that evaluates one node on its own (`patch/resolve.ts` works out what a control or a math node holds right now) and for
 * unit tests. The engine does not use it: the plan executor (`instrument/executor.ts`) fills a `ParamFrame` and the
 * `NodeIO` from the buffer pool. A probe has no parameter buffers (every parameter is a constant for the call, unless the
 * caller puts a buffer in `frame.buffers`), and allocates freely.
 *
 * A set counts for a latched parameter as the executor counts it (`latch.ts`), and the node first takes the values set so
 * far, in a call of no frames, so a press sees the pulse set before it. Not every node is neutral under such a call
 * (`note` would take a new voice's trigger), which is why only a latched parameter's set makes one; `probe.test.ts` runs
 * every type with a latched parameter under it.
 */

/** A port's buffers as a caller passes them: one array (one channel; a fixed stereo port hears it in both), or one per channel. */
export type ProbeBuffer = Float32Array | readonly Float32Array[]

/** What a call is given besides buffers. The tempo is `DEFAULT_TEMPO` when absent. */
export interface ProbeContext {
  readonly frames: number
  readonly sampleRate: number
  readonly samples: SampleLookup
  readonly voice?: Readonly<VoiceState>
  readonly tempo?: number
  readonly hop?: number
  readonly expression?: Readonly<TrackExpression>
  readonly input?: Channels
  readonly sends?: SendSink
  readonly taps?: SignalTaps
}

export interface ProbeSetup {
  readonly sampleRate: number
  /** Which voice slot the node is made for (`NodeSetup.voiceSalt`); 0 by default. */
  readonly voiceSalt?: number
  /** The unison lane the node is made for (`NodeSetup.lane`); 0 by default. */
  readonly lane?: number
  /** The channels of a `layout` node's following ports (`NodeSetup.channels`): 1 (mono) by default, 2 makes it stereo, up to 16. */
  readonly channels?: number
  /** The instance's channel in a lifted node (`NodeSetup.channel`); 0 by default. */
  readonly channel?: number
  /** The structural parameters' values by id (`NodeSetup.structural`), read when the node is made; their defaults where absent. */
  readonly structural?: Readonly<Record<string, number>>
}

const EMPTY: Float32Array = new Float32Array(0)

const asViews = (buffer: ProbeBuffer): readonly Float32Array[] => (buffer instanceof Float32Array ? [buffer] : buffer)

/** Runs a node of `definition`. */
export class NodeProbe {
  readonly node: DspNode
  /** The frame handed to every call: `values` by the place of the parameter, `buffers` null unless the caller sets one. */
  readonly frame: ParamFrame
  private readonly index: ReadonlyMap<string, number>
  private latchPending = false
  private readonly settleIO: NodeIO

  constructor(
    private readonly definition: NodeDefinition,
    private readonly options: ProbeSetup,
  ) {
    const { params } = definition
    const channels = options.channels ?? 1
    const setup: NodeSetup = {
      sampleRate: options.sampleRate,
      structural: Float64Array.from(params, (param) => (param.structural === true ? (options.structural?.[param.id] ?? param.default) : 0)),
      channels,
      layout: layoutOf(channels),
      channel: options.channel ?? 0,
      quality: 'normal',
      voiceSalt: options.voiceSalt ?? 0,
      lane: options.lane ?? 0,
    }
    this.node = definition.create(setup)
    this.index = new Map(params.map((param, at) => [param.id, at]))
    this.frame = { values: Float64Array.from(params, (param) => (param.structural === true ? (options.structural?.[param.id] ?? param.default) : param.default)), buffers: params.map(() => null), latched: new Uint16Array(params.length) }
    this.settleIO = { inputs: definition.inputs.map(() => null), outputs: definition.outputs.map((port) => Array.from({ length: this.channelsOf(port) }, () => new Float32Array(MAX_BLOCK_FRAMES))), read: new Uint8Array(definition.outputs.length).fill(1) }
  }

  /** A port's channels: what it declares, else the node's (`ProbeSetup.channels`). */
  private channelsOf(port: PortSpec): number {
    return port.channels ?? this.options.channels ?? 1
  }

  /** Back to the just-created state (`DspNode.reset`). */
  reset(): void {
    this.node.reset()
  }

  readout(): number {
    return this.node.readout?.() ?? 0
  }

  setSample(sampleId: string | null): void {
    this.node.setSample?.(sampleId)
  }

  setTrack(trackId: string | null): void {
    this.node.setTrack?.(trackId)
  }

  setTuning(tuningId: string | null): void {
    this.node.setTuning?.(tuningId)
  }

  /** Sets a parameter by id, unclamped (the node clamps to its range); an unknown id is ignored. */
  set(id: string, value: number): void {
    const at = this.index.get(id)
    if (at === undefined) return
    const { values, latched } = this.frame
    if (latchEvents(this.definition.params[at]?.latch, values[at] as number, value) === 1) {
      this.settle()
      latched[at] = Math.min(MAX_LATCHED, (latched[at] as number) + 1)
      this.latchPending = true
    }
    values[at] = value
  }

  /** The value a parameter holds now. */
  get(id: string): number {
    const at = this.index.get(id)
    return at === undefined ? 0 : (this.frame.values[at] as number)
  }

  /** A call of no frames: the node takes the values and latch counts so far, and renders nothing. */
  private settle(): void {
    this.node.process(this.contextOf({ frames: 0, sampleRate: this.options.sampleRate, samples: { get: () => undefined, loopOf: () => undefined } }), this.settleIO, this.frame)
    if (this.latchPending) {
      this.frame.latched.fill(0)
      this.latchPending = false
    }
  }

  private contextOf(context: ProbeContext): ProcessContext {
    return {
      frames: context.frames,
      hop: context.hop ?? 1,
      sampleRate: context.sampleRate,
      tempo: tempoOf(context),
      samples: context.samples,
      ...(context.voice === undefined ? {} : { voice: context.voice }),
      ...(context.expression === undefined ? {} : { expression: context.expression }),
      ...(context.input === undefined ? {} : { input: context.input }),
      ...(context.sends === undefined ? {} : { sends: context.sends }),
      ...(context.taps === undefined ? {} : { taps: context.taps }),
    }
  }

  /**
   * One call. `inputs[p]` is null for an unconnected port. A single array on a fixed stereo input is heard in both channels;
   * on a fixed stereo output it is the left channel (the right goes to a scratch buffer). Pass one array per channel to say
   * otherwise.
   */
  process(context: ProbeContext, inputs: ReadonlyArray<ProbeBuffer | null>, outputs: readonly ProbeBuffer[]): void {
    const { inputs: inputPorts, outputs: outputPorts } = this.definition
    const io: NodeIO = {
      inputs: inputPorts.map((port, p) => {
        const buffer = inputs[p]
        if (!buffer) return null
        const views = asViews(buffer)
        return views.length === 1 && port.channels === 2 ? [views[0] as Float32Array, views[0] as Float32Array] : views
      }),
      outputs: outputPorts.map((port, p) => {
        const views = asViews(outputs[p] ?? EMPTY)
        return views.length === 1 && port.channels === 2 ? [views[0] as Float32Array, new Float32Array(MAX_BLOCK_FRAMES)] : views
      }),
      // An output the caller left out, or gave no frames, is read by nothing.
      read: Uint8Array.from(outputPorts, (_, p) => (asViews(outputs[p] ?? EMPTY).some((view) => view.length > 0) ? 1 : 0)),
    }
    this.node.process(this.contextOf(context), io, this.frame)
    if (this.latchPending) {
      this.frame.latched.fill(0)
      this.latchPending = false
    }
  }
}

/**
 * A probe of a new node of `definition` at `sampleRate`: a `layout` node's following ports at `channels`, a lifted instance at
 * `channel`, made with the structural values in `structural` (by id; `set` on one after that changes nothing the node built).
 */
export const probeOf = (definition: NodeDefinition, sampleRate: number, voiceSalt = 0, channels = 1, channel = 0, structural: Readonly<Record<string, number>> = {}): NodeProbe =>
  new NodeProbe(definition, { sampleRate, voiceSalt, channels, channel, structural })
