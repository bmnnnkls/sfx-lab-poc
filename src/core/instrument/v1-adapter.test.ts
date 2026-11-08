import { describe, expect, it } from 'vitest'
import {
  type DspNode,
  type DspNodeV2,
  type NodeDefinition,
  type NodeIO,
  type ParamFrame,
  type PortSpec,
  type ProcessContext,
  type ProcessContextV2,
  type SendSink,
  type SignalTaps,
  type VoiceState,
  MAX_BLOCK_FRAMES,
  RIGHT,
  STEREO_FRAMES,
  createRng,
  isStereoBuffer,
  leftOf,
  nodeDefinitions,
  requireNodeDefinition,
  rightOf,
  stereoPorts,
} from '../dsp'
import { type LegacyNodeSetup, adaptV1, isAdapted } from './v1-adapter'

const SAMPLE_RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES
const BLOCKS = 60
const SAMPLES = { get: () => undefined, loopOf: () => undefined }

/** What the equivalence test varies; everything else is the same for the v1 node and the adapted one. */
interface Case {
  readonly type: string
  readonly stereo?: boolean
  readonly params?: Readonly<Record<string, number>>
  readonly voiceSalt?: number
  /** Input ports fed with noise; the others stay unconnected. */
  readonly wired?: 'all' | readonly string[]
  /** `ProcessContext.input`: what an insert graph is processing. */
  readonly input?: 'mono' | 'stereo'
  /** Parameters set between blocks, from the block named on. */
  readonly changes?: ReadonlyArray<{ readonly block: number; readonly param: string; readonly value: number }>
  /** Parameters under a per-frame curve in the blocks from `from` up to (not including) `to`. */
  readonly curves?: ReadonlyArray<{ readonly param: string; readonly from: number; readonly to: number; /** A constant curve at this value. */ readonly value?: number }>
  /** The signals reaching stereo ports are mono (128 frames): one view, heard in both channels. */
  readonly monoSources?: boolean
  readonly track?: string
}

const bits = (buffer: Float32Array): Uint32Array => new Uint32Array(buffer.buffer, buffer.byteOffset, buffer.length)

const different = (a: Float32Array, b: Float32Array): number => {
  const x = bits(a)
  const y = bits(b)
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return i
  return -1
}

/** A curve value that float32 holds exactly, so the buffer the adapter gets is the number v1 sets. */
const curveValue = (spec: { min: number; max: number }, block: number, frame: number): number =>
  Math.fround(spec.min + (spec.max - spec.min) * (0.5 + 0.4 * Math.sin((block * FRAMES + frame) / 97)))

const changedValue = (spec: { min: number; max: number; step?: number }): number => {
  const raw = spec.min + (spec.max - spec.min) * 0.37
  return spec.step !== undefined && spec.step > 0 ? Math.round(raw / spec.step) * spec.step : raw
}

/** Records what a node sends and what it asks of the taps, in order. */
class Board implements SendSink, SignalTaps {
  readonly calls: number[][] = []
  readonly tap = new Float32Array(STEREO_FRAMES)

  add(trackId: string, source: Float32Array, amount: number, frames: number, offset?: number): void {
    this.calls.push([trackId.length, amount, frames, offset ?? -1, source[0] ?? 0, source[RIGHT] ?? 0, source.length])
  }

  read(): Float32Array {
    return this.tap
  }
}

const noteAt = (block: number, note: { frequency: number; velocity: number; gate: boolean; trigger: number }): void => {
  note.frequency = 220 * 2 ** (block / 24)
  note.velocity = 0.8
  note.gate = block >= 3 && block < 40
  note.trigger = block >= 3 ? 1 : 0
}

/**
 * The reference: what `compileStage` and `processStage` did (I0's `instrument/compile.ts` and `automation-run.ts`, replaced
 * by the plan executor in I1 step 2) for a stage of one v1 node whose wired inputs are buffers we fill. The node is
 * created, told its channel when lifted, given its stored parameters and its track; a mono signal reaching a stereo port
 * is summed into a stereo buffer of its own (heard in both channels); a lifted copy runs on its channel's half of every
 * stereo port; a parameter is set on every copy as it changes, unconditionally; under a curve every copy runs a frame at
 * a time with the curve's double set before each frame, sends land at the frame's offset and taps are read frame by frame.
 */
class V1Stage {
  readonly outputs: readonly Float32Array[]
  private readonly copies: readonly DspNode[]
  private readonly inputs: ReadonlyArray<Float32Array | null>
  private readonly sums: ReadonlyArray<{ target: Float32Array; source: Float32Array }>
  private readonly runs: ReadonlyArray<{
    dsp: DspNode
    inputs: ReadonlyArray<Float32Array | null>
    outputs: readonly Float32Array[]
    sampleInputs: ReadonlyArray<Float32Array | null>
    sampleOutputs: readonly Float32Array[]
  }>
  readonly curves = new Map<string, Float64Array>()

  constructor(definition: NodeDefinition, lifted: boolean, ports: { inputs: readonly PortSpec[]; outputs: readonly PortSpec[] }, spec: Case, sources: ReadonlyMap<string, Float32Array>) {
    this.copies = Array.from({ length: lifted ? 2 : 1 }, (_, channel) => {
      const dsp = definition.create(SAMPLE_RATE, spec.voiceSalt ?? 0)
      if (lifted) dsp.setChannel?.(channel === 0 ? 0 : 1)
      for (const [id, value] of Object.entries(spec.params ?? {})) dsp.setParam(id, value)
      if (spec.track !== undefined) dsp.setTrack?.(spec.track)
      return dsp
    })
    const buffer = (stereo: boolean) => new Float32Array(stereo ? STEREO_FRAMES : FRAMES)
    this.outputs = ports.outputs.map((port) => buffer(port.kind === 'stereo'))
    const sums: Array<{ target: Float32Array; source: Float32Array }> = []
    this.inputs = ports.inputs.map((port) => {
      const source = sources.get(port.id)
      if (!source) return null
      const stereo = port.kind === 'stereo'
      if (isStereoBuffer(source) === stereo) return source
      const target = buffer(stereo)
      sums.push({ target, source })
      return target
    })
    this.sums = sums
    const scratch = (buffers: ReadonlyArray<Float32Array | null>) => buffers.map((b) => b && new Float32Array(b.length))
    this.runs = this.copies.map((dsp, channel) => {
      const half = (b: Float32Array | null, port: PortSpec) => (b && lifted && port.kind === 'stereo' ? (channel === 0 ? leftOf(b) : rightOf(b)) : b)
      const inputs = this.inputs.map((b, index) => half(b, ports.inputs[index]!))
      const outputs = this.outputs.map((b, index) => half(b, ports.outputs[index]!)!)
      return { dsp, inputs, outputs, sampleInputs: scratch(inputs), sampleOutputs: scratch(outputs) as Float32Array[] }
    })
  }

  setParam(id: string, value: number): void {
    for (const dsp of this.copies) dsp.setParam(id, value)
  }

  process(context: ProcessContext): void {
    const { frames } = context
    for (const { target, source } of this.sums) {
      target.fill(0, 0, frames)
      if (isStereoBuffer(target)) target.fill(0, RIGHT, RIGHT + frames)
      const stereo = isStereoBuffer(source)
      for (let i = 0; i < frames; i++) {
        target[i] = target[i]! + source[i]!
        if (isStereoBuffer(target)) target[RIGHT + i] = target[RIGHT + i]! + source[stereo ? RIGHT + i : i]!
      }
    }
    for (const run of this.runs) {
      if (this.curves.size > 0) this.processFrames(run, context)
      else run.dsp.process(context, run.inputs, run.outputs)
    }
  }

  private processFrames(run: V1Stage['runs'][number], context: ProcessContext): void {
    const { dsp, inputs, outputs, sampleInputs, sampleOutputs } = run
    const input = context.input && new Float32Array(context.input.length)
    const tapScratch = new Map<Float32Array, Float32Array>()
    let frame = 0
    const sampleContext: ProcessContext = {
      ...context,
      frames: 1,
      input,
      ...(context.sends && { sends: { add: (id, source, amount, count) => context.sends!.add(id, source, amount, count, frame) } }),
      ...(context.taps && {
        taps: {
          read: (id, tap) => {
            const source = context.taps!.read(id, tap)
            if (!source) return undefined
            let scratch = tapScratch.get(source)
            if (!scratch) {
              scratch = new Float32Array(source.length)
              tapScratch.set(source, scratch)
            }
            scratch[0] = source[frame] ?? 0
            if (isStereoBuffer(source)) scratch[RIGHT] = source[RIGHT + frame] ?? 0
            return scratch
          },
        },
      }),
    }
    for (frame = 0; frame < context.frames; frame++) {
      for (const [id, values] of this.curves) dsp.setParam(id, values[frame]!)
      for (let index = 0; index < inputs.length; index++) {
        const source = inputs[index]
        const scratch = sampleInputs[index]
        if (!source || !scratch) continue
        scratch[0] = source[frame] ?? 0
        if (isStereoBuffer(source)) scratch[RIGHT] = source[RIGHT + frame] ?? 0
      }
      if (input && context.input) {
        input[0] = context.input[frame] ?? 0
        if (isStereoBuffer(input)) input[RIGHT] = context.input[RIGHT + frame] ?? 0
      }
      dsp.process(sampleContext, sampleInputs, sampleOutputs)
      for (let index = 0; index < outputs.length; index++) {
        const output = outputs[index]!
        const scratch = sampleOutputs[index]!
        output[frame] = scratch[0] ?? 0
        if (isStereoBuffer(output)) output[RIGHT + frame] = scratch[RIGHT] ?? 0
      }
    }
  }
}

/**
 * Runs a node for `BLOCKS` blocks twice: as `compileStage` and `processStage` ran a v1 node (the reference, `V1Stage`), and as the
 * adapted node, with the same inputs, parameters and context. Returns where the first output differs, or undefined.
 */
const firstDifference = (spec: Case): string | undefined => {
  const definition: NodeDefinition = requireNodeDefinition(spec.type)
  const lifted = spec.stereo === true && definition.stereoCapable === true
  const ports: { inputs: readonly PortSpec[]; outputs: readonly PortSpec[] } = lifted ? stereoPorts(definition) : definition
  const wired = (port: PortSpec): boolean => spec.wired === 'all' || (spec.wired ?? []).includes(port.id)
  const stereoPort = (port: PortSpec): boolean => port.kind === 'stereo'

  // The reference: a stage of one node whose wired inputs come from buffers we fill.
  const sources = new Map<string, Float32Array>()
  for (const port of ports.inputs.filter(wired)) {
    sources.set(port.id, new Float32Array(stereoPort(port) && spec.monoSources !== true ? STEREO_FRAMES : FRAMES))
  }
  const reference = new V1Stage(definition, lifted, ports, spec, sources)

  // The adapted node: one instance, or one per channel when the node is lifted.
  const adapted = adaptV1(definition)
  const copies: DspNodeV2[] = Array.from({ length: lifted ? 2 : 1 }, (_, channel) => {
    const setup: LegacyNodeSetup = {
      sampleRate: SAMPLE_RATE,
      structural: new Float64Array(0),
      channels: 1,
      layout: 'mono',
      quality: 'normal',
      voiceSalt: spec.voiceSalt ?? 0,
      ...(lifted ? { legacyChannel: channel === 0 ? (0 as const) : (1 as const) } : {}),
      legacyParams: spec.params ?? {},
    }
    const node = adapted.create(setup)
    if (spec.track !== undefined) node.setTrack?.(spec.track)
    return node
  })
  const own = copies.map(() => ports.outputs.map(() => [new Float32Array(FRAMES), new Float32Array(FRAMES)]))
  const shared = ports.outputs.map(() => new Float32Array(FRAMES))
  const ios: NodeIO[] = copies.map((_, channel) => ({
    inputs: ports.inputs.map((port) => {
      const source = sources.get(port.id)
      if (!source) return null
      if (!stereoPort(port) || source.length === FRAMES) return [source]
      return lifted ? [channel === 0 ? leftOf(source) : rightOf(source)] : [leftOf(source), rightOf(source)]
    }),
    outputs: ports.outputs.map((port, k) => {
      if (!stereoPort(port)) return [shared[k]!]
      return lifted ? [own[channel]![k]![0]!] : own[0]![k]!
    }),
  }))

  const frame: ParamFrame = {
    values: Float64Array.from(definition.params, (param) => spec.params?.[param.id] ?? param.default),
    buffers: definition.params.map((): Float32Array | null => null),
    latched: new Uint16Array(definition.params.length),
  }
  const curves = frame.buffers as Array<Float32Array | null>

  const rng = createRng(7)
  const note = { frequency: 220, velocity: 0.8, gate: false, trigger: 0 }
  const board = new Board()
  const referenceBoard = new Board()
  const input = spec.input === undefined ? undefined : new Float32Array(spec.input === 'stereo' ? STEREO_FRAMES : FRAMES)

  for (let block = 0; block < BLOCKS; block++) {
    for (const source of sources.values()) for (let i = 0; i < source.length; i++) source[i] = (rng.next() - 0.5) * 1.6
    for (let i = 0; i < board.tap.length; i++) board.tap[i] = referenceBoard.tap[i] = rng.next() - 0.5
    if (input) for (let i = 0; i < input.length; i++) input[i] = rng.next() - 0.5
    noteAt(block, note)

    for (const change of spec.changes ?? []) {
      if (change.block !== block) continue
      reference.setParam(change.param, change.value)
      // As the executor sets a parameter from outside: at once on the v1 node, and as the frame's value from then on.
      const index = definition.params.findIndex((param) => param.id === change.param)
      for (const node of copies) if (isAdapted(node)) node.setLegacyParam(index, change.value)
      frame.values[index] = change.value
    }
    definition.params.forEach((param, index) => {
      const curve = (spec.curves ?? []).find((candidate) => candidate.param === param.id)
      if (!curve || block < curve.from || block >= curve.to) {
        curves[index] = null
        return
      }
      const values = Float64Array.from({ length: FRAMES }, (_, i) => curve.value ?? curveValue(param, block, i))
      reference.curves.set(param.id, values)
      curves[index] = Float32Array.from(values)
      // After a curve a v1 node holds the last value the curve's buffer gave it until something sets it again; the frame says so.
      frame.values[index] = curves[index]![FRAMES - 1]!
    })
    if (!(spec.curves ?? []).some((curve) => block >= curve.from && block < curve.to)) reference.curves.clear()

    const context: ProcessContext = {
      frames: FRAMES,
      sampleRate: SAMPLE_RATE,
      note,
      samples: SAMPLES,
      tempo: 133,
      ...(input ? { input } : {}),
      sends: referenceBoard,
      taps: referenceBoard,
    }
    reference.process(context)

    const contextV2: ProcessContextV2 = {
      frames: FRAMES,
      hop: 1,
      sampleRate: SAMPLE_RATE,
      tempo: 133,
      voice: note as VoiceState,
      samples: SAMPLES,
      ...(input ? { input } : {}),
      sends: board,
      taps: board,
    }
    copies.forEach((node, channel) => node.process(contextV2, ios[channel]!, frame))

    for (let k = 0; k < ports.outputs.length; k++) {
      const port = ports.outputs[k]!
      const expected = reference.outputs[k]!
      const channels = stereoPort(port) ? [leftOf(expected), rightOf(expected)] : [expected]
      for (let c = 0; c < channels.length; c++) {
        // A lifted copy writes its channel; a shared output ends as the last copy left it, as it did in v1.
        const got = !stereoPort(port) ? shared[k]! : lifted ? own[c]![k]![0]! : own[0]![k]![c]!
        const at = different(channels[c]!, got)
        if (at >= 0) return `${spec.type} output ${port.id} channel ${c}: block ${block}, frame ${at}: ${channels[c]![at]} against ${got[at]}`
      }
    }
    if (JSON.stringify(board.calls) !== JSON.stringify(referenceBoard.calls)) return `${spec.type}: sends differ in block ${block}`
  }
  return undefined
}

const wires = (...ports: string[]) => ports

describe('an adapted v1 node gives the v1 node’s output bit for bit', () => {
  it('a mono effect, with a parameter changed mid-run and its modulation input wired and not', () => {
    for (const wired of [wires('in'), wires('in', 'cutoff'), []]) {
      const changes = [
        { block: 20, param: 'cutoff', value: 900.5 },
        { block: 35, param: 'mode', value: 1 },
        { block: 35, param: 'resonance', value: 4 },
      ]
      expect(firstDifference({ type: 'filter', wired, changes })).toBeUndefined()
    }
  })

  it('a stereoCapable node lifted to two copies, each with its own channel and a shared modulation input', () => {
    for (const type of ['filter', 'gain', 'delay', 'comb', 'eq', 'compressor']) {
      const param = requireNodeDefinition(type).params[0]!
      const changes = [{ block: 25, param: param.id, value: changedValue(param) }]
      expect(firstDifference({ type, stereo: true, wired: 'all', changes }), type).toBeUndefined()
    }
  })

  it('a node with stereo ports, whether a mono or a stereo signal reaches it', () => {
    for (const type of ['stereoReverb', 'width', 'pingPong', 'monoSum', 'pan']) {
      expect(firstDifference({ type, wired: 'all' }), type).toBeUndefined()
      expect(firstDifference({ type, wired: [] }), `${type} unwired`).toBeUndefined()
    }
  })

  it('a source with a voice salt, and one that reads the note', () => {
    for (const voiceSalt of [0, 3, 11]) {
      expect(firstDifference({ type: 'noise', voiceSalt }), `noise ${voiceSalt}`).toBeUndefined()
      expect(firstDifference({ type: 'geiger', voiceSalt }), `geiger ${voiceSalt}`).toBeUndefined()
    }
    expect(firstDifference({ type: 'note' })).toBeUndefined()
    expect(firstDifference({ type: 'oscillator', wired: 'all', params: { waveform: 2, frequency: 330 } })).toBeUndefined()
  })

  it('a node driven by a parameter change mid-run, whose values float32 cannot hold', () => {
    // 0.707 (the filter's default resonance), 0.3 and 1234.567 are doubles: they reach the node as they are, never rounded.
    const changes = [
      { block: 10, param: 'cutoff', value: 1234.567 },
      { block: 30, param: 'cutoff', value: 321.0000123 },
    ]
    expect(firstDifference({ type: 'filter', wired: ['in'], changes, params: { resonance: 0.3 } })).toBeUndefined()
    expect(firstDifference({ type: 'envelope', wired: ['gate'], changes: [{ block: 15, param: 'release', value: 0.7512345 }] })).toBeUndefined()
  })

  it('setParam on every frame under a curve, as processAutomatedRun did: a constant curve reseeds a noise source each frame', () => {
    const curve = { param: 'seed', from: 10, to: 20, value: 5 }
    expect(firstDifference({ type: 'noise', curves: [curve] })).toBeUndefined()
    expect(firstDifference({ type: 'noise', curves: [curve], voiceSalt: 4 })).toBeUndefined()
  })

  it('a parameter set from outside reaches the v1 node at once, whatever the value: a seed set to the value it has reseeds, as in v1', () => {
    // setStageParam called setParam unconditionally; so does setLegacyParam.
    expect(firstDifference({ type: 'noise', params: { seed: 7 }, changes: [{ block: 20, param: 'seed', value: 7 }] })).toBeUndefined()
    expect(firstDifference({ type: 'noise', params: { seed: 7 }, changes: [{ block: 20, param: 'seed', value: 8 }] })).toBeUndefined()
  })

  it('a mono signal reaching a stereo port is heard in both channels, as the compiler’s sum made it', () => {
    for (const type of ['stereoReverb', 'width', 'pingPong', 'monoSum', 'trackOut', 'send']) {
      expect(firstDifference({ type, wired: 'all', monoSources: true, track: 'return-1' }), type).toBeUndefined()
    }
    expect(firstDifference({ type: 'filter', stereo: true, wired: 'all', monoSources: true })).toBeUndefined()
  })

  it('a node under per-frame curves, whole and lifted, as processAutomatedRun ran it', () => {
    const curves = [{ param: 'cutoff', from: 10, to: 30 }]
    expect(firstDifference({ type: 'filter', wired: ['in'], curves })).toBeUndefined()
    expect(firstDifference({ type: 'filter', stereo: true, wired: 'all', curves })).toBeUndefined()
    expect(firstDifference({ type: 'stereoReverb', wired: 'all', curves: [{ param: 'mix', from: 5, to: 45 }] })).toBeUndefined()
    expect(firstDifference({ type: 'oscillator', wired: 'all', curves: [{ param: 'frequency', from: 0, to: BLOCKS }] })).toBeUndefined()
  })

  it('the track ends: a lifted copy that is told its channel, sends at the frame they run, taps read frame by frame', () => {
    for (const input of ['mono', 'stereo'] as const) {
      expect(firstDifference({ type: 'trackIn', input }), `trackIn ${input}`).toBeUndefined()
      expect(firstDifference({ type: 'trackIn', stereo: true, input }), `trackIn ${input} lifted`).toBeUndefined()
    }
    const curves = [{ param: 'amount', from: 10, to: 20 }]
    expect(firstDifference({ type: 'send', wired: 'all', track: 'return-1', curves })).toBeUndefined()
    expect(firstDifference({ type: 'trackAudio', track: 'drums', curves: [{ param: 'tap', from: 10, to: 20 }] })).toBeUndefined()
  })

  it('every node of the registry, alone, with its defaults, a change of every parameter and then a curve on each', () => {
    const failures: string[] = []
    for (const definition of nodeDefinitions) {
      const changes = definition.params.map((param) => ({ block: 20, param: param.id, value: changedValue(param) }))
      const curves = definition.params.map((param) => ({ param: param.id, from: 40, to: 50 }))
      const track = definition.usesTrack === undefined ? undefined : 'track-1'
      const base = { type: definition.type, changes, curves, input: 'stereo' as const, ...(track === undefined ? {} : { track }) }
      for (const wired of ['all', []] as const) {
        for (const stereo of definition.stereoCapable === true ? [false, true] : [false]) {
          const found = firstDifference({ ...base, wired, stereo })
          if (found) failures.push(`${found} (${wired === 'all' ? 'wired' : 'unwired'}${stereo ? ', lifted' : ''})`)
        }
      }
    }
    expect(failures).toEqual([])
  })
})

describe('the adapter’s definition', () => {
  it('says how the compiler treats each port', () => {
    const filter = adaptV1(requireNodeDefinition('filter'))
    expect(filter.channels).toBe('lift')
    expect(filter.inputs.map((port) => [port.id, port.kind, port.channels])).toEqual([
      ['in', 'audio', undefined],
      ['cutoff', 'audio', 1],
    ])
    const pan = adaptV1(requireNodeDefinition('pan'))
    expect(pan.channels).toBe('layout')
    expect(pan.outputs[0]).toMatchObject({ id: 'out', kind: 'audio', carries: 'audio', channels: 2 })
    const envelope = adaptV1(requireNodeDefinition('envelope'))
    expect(envelope.channels).toBe('mono')
    expect(envelope.outputs[0]?.carries).toBe('unipolar')
  })

  it('carries over what the definition says besides its ports', () => {
    const delay = requireNodeDefinition('delay')
    const adapted = adaptV1(delay)
    expect(adapted).toMatchObject({ type: 'delay', label: delay.label, shared: true, params: delay.params })
    expect('stereoCapable' in adapted).toBe(false)
  })
})

describe('reset and the optional methods', () => {
  const setup = (legacyParams: Record<string, number> = {}): LegacyNodeSetup => ({
    sampleRate: SAMPLE_RATE,
    structural: new Float64Array(0),
    channels: 1,
    layout: 'mono',
    quality: 'normal',
    voiceSalt: 0,
    legacyParams,
  })
  const io = (input: Float32Array, output: Float32Array): NodeIO => ({ inputs: [[input]], outputs: [[output]] })
  const context: ProcessContextV2 = { frames: FRAMES, hop: 1, sampleRate: SAMPLE_RATE, tempo: 120, samples: SAMPLES }

  it('a reset node sounds like a new one with the same settings', () => {
    const delay = adaptV1(requireNodeDefinition('delay'))
    const frame: ParamFrame = {
      values: Float64Array.from(delay.params, (param) => param.default),
      buffers: delay.params.map((): Float32Array | null => null),
      latched: new Uint16Array(delay.params.length),
    }
    const index = delay.params.findIndex((param) => param.id === 'time')
    frame.values[index] = 0.01
    const used = delay.create(setup())
    const fresh = delay.create(setup())
    const input = Float32Array.from({ length: FRAMES }, (_, i) => Math.sin(i / 9))
    const a = new Float32Array(FRAMES)
    const b = new Float32Array(FRAMES)
    for (let block = 0; block < 10; block++) used.process(context, io(input, a), frame)
    used.reset()
    used.process(context, io(input, a), frame)
    fresh.process(context, io(input, b), frame)
    expect(different(a, b)).toBe(-1)
    expect(a.some((value) => value !== 0)).toBe(true)
  })

  it('has setSample, setTrack and readout only where the v1 node has them', () => {
    const has = (type: string) => {
      const node = adaptV1(requireNodeDefinition(type)).create(setup())
      return [node.setSample !== undefined, node.setTrack !== undefined, node.readout !== undefined]
    }
    expect(has('sampler')).toEqual([true, false, false])
    expect(has('send')).toEqual([false, true, false])
    expect(has('led')).toEqual([false, false, true])
    expect(has('filter')).toEqual([false, false, false])
  })
})
