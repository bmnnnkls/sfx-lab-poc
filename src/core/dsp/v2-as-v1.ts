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
 * - The definition is the v2 one minus what v1 cannot say (`channels`, the tail and latency, `blockMode`, a parameter's
 *   `rate`, `smoothMs`, `structural` and `bindingsOnly`, a port's `kind: 'audio'` and `channels`), so its metadata equals
 *   what the v1 definition was. A `lift` node is `stereoCapable`. Fixed stereo ports and `kind: 'control'` cannot be
 *   told apart from plain audio ones here, so a batch that ports a node with those extends this file.
 * - `create(sampleRate, voiceSalt)` makes the v2 node with a mono setup, the parameters at their defaults, and hands out a
 *   v1 node: `setParam(id, value)` writes the double into the `ParamFrame` at the parameter's index, `process` calls the v2
 *   `process` with one-channel views of the buffers it was given and no parameter buffer, so every parameter is a constant
 *   for the call, as it was in v1. The v2 node does the clamping to a parameter's range that v1's `Params` did.
 */

const portV1 = (port: PortSpecV2): PortSpec => {
  const { kind, channels: _channels, ...rest } = port
  return kind === 'notes' ? { ...rest, kind } : rest
}

const paramV1 = (param: ParamSpecV2): ParamSpec => {
  const { rate: _rate, structural: _structural, smoothMs: _smoothMs, bindingsOnly: _bindingsOnly, ...rest } = param
  return rest
}

/** Stands in for a buffer in the views until a call fills them. */
const EMPTY = new Float32Array(0)

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** A v1 node around a v2 one: what `setParam` set is what the next `process` reads. */
class V2AsV1Node implements DspNode {
  private readonly frame: ParamFrame
  private readonly index: ReadonlyMap<string, number>
  private readonly context: Mutable<ProcessContextV2>
  /** The one-channel views handed to the v2 node, refilled every call. */
  private readonly inViews: Float32Array[][]
  private readonly outViews: Float32Array[][]
  private readonly io: { readonly inputs: Array<Float32Array[] | null>; readonly outputs: Float32Array[][] }
  readonly setSample: ((sampleId: string | null) => void) | undefined
  readonly setTrack: ((trackId: string | null) => void) | undefined
  readonly readout: (() => number) | undefined
  private readonly node: DspNodeV2

  constructor(definition: NodeDefinitionV2, sampleRate: number, voiceSalt: number) {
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
    this.index = new Map(params.map((param, at) => [param.id, at]))
    this.frame = { values: Float64Array.from(params, (param) => param.default), buffers: params.map(() => null) }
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
    this.inViews = definition.inputs.map(() => [EMPTY])
    this.outViews = definition.outputs.map(() => [EMPTY])
    this.io = { inputs: definition.inputs.map(() => null), outputs: this.outViews }
    const { node } = this
    // Present only where the v2 node has them: the engine tests for `readout` to find the indicators.
    if (node.setSample) this.setSample = (sampleId) => node.setSample?.(sampleId)
    if (node.setTrack) this.setTrack = (trackId) => node.setTrack?.(trackId)
    if (node.readout) this.readout = () => node.readout?.() ?? 0
  }

  setParam(id: string, value: number): void {
    const at = this.index.get(id)
    if (at !== undefined) this.frame.values[at] = value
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
      if (buffer) view[0] = buffer
      io.inputs[p] = buffer ? view : null
    }
    for (let p = 0; p < outViews.length; p++) (outViews[p] as Float32Array[])[0] = outputs[p] as Float32Array
    this.node.process(ctx, io, this.frame)
  }
}

/** A ported node as the v1 definition it replaces in the plain registry (see the header). */
export const v2AsV1 = (definition: NodeDefinitionV2): NodeDefinition => {
  const {
    channels,
    latencySamples: _latencySamples,
    tailSeconds: _tailSeconds,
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
    inputs: inputs.map(portV1),
    outputs: outputs.map(portV1),
    params: params.map(paramV1),
    ...(channels === undefined || channels === 'lift' ? { stereoCapable: true as const } : {}),
    create: (sampleRate, voiceSalt = 0) => new V2AsV1Node(definition, sampleRate, voiceSalt),
  }
}
