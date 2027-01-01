import { GROUP_IN_TYPE, MASTER_IN_TYPE, RETURN_IN_TYPE, SEND_TYPE, TRACK_AUDIO_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, hasChannelOverride, layoutOf, nodeDefinitions, requireNodeDefinition } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { createRng } from '../../src/core/dsp/random'
import { voiceFacts } from '../../src/core/dsp/voice-facts'
import type { Channels, DspNode, NodeDefinition, NodeIO, ParamFrame, PortSpec, ProcessContext, Quality } from '../../src/core/dsp/types'
import { CONTROL_PORTS } from '../../src/core/patch'
import { type SampleData, SampleBank } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { type MeasuredRow, measuredRow, timeInterleaved } from './timing'

/*
 * The cost of every registered node type: the method of ADR-0013 rule 4, "µs per block per instance in Node, every
 * registered type, default parameters, a signal on its inputs", as a library.
 *
 * A node is created the way the plan executor creates one: `create(setup)`, a `ParamFrame` with every parameter at its
 * default, `setSample` / `setTrack` when it uses them. Its inputs are filled by port (see `fillOf`), its outputs are buffers
 * of the right shape, and the context is a minimal one. Then `process` runs on that, alone: no stage, no sums, no parameter
 * feeds, no engine around it. A node that `hasChannelOverride` also gets a second row, as it runs under `PatchNode.channels` 2: a
 * lifted node as the two copies the plan runs for it, each on its channel's view, a `layout` node as one instance with two channels.
 * The allocation probe also runs every `lift` type at four channels (`wideCases`, I3a step 2): four copies, each with its `channel`.
 * Everything is built outside the timed region; the timed region is the node's `process` and a few pointer swaps.
 */

export const WARM_UP_BLOCKS = 2000
/** The fewest blocks a trial runs. A cheap node needs more for a trial to last `MIN_TRIAL_MS` (see `trialBlocks`). */
export const TRIAL_BLOCKS = 2000
export const TRIALS = 5
/** How long a trial lasts at least, so that the timer and a stray interrupt are small against it. */
export const MIN_TRIAL_MS = 5
/** A row whose median is within this many times the median of the `FLOOR_ROW` row is at the harness floor. */
export const FLOOR_FACTOR = 3
/** The node whose `process` is empty: what the loop around a node costs by itself. */
export const FLOOR_ROW = 'node/trackOut'

/** What fills an input port: a name for the table, and how the buffers are made. */
export type Fill = 'noise' | 'sine' | 'gate' | 'reset' | 'half' | 'none'

const FILL_NAMES: Readonly<Record<Fill, string>> = {
  noise: 'noise -12 dBFS',
  sine: 'sine 220 Hz -12 dBFS',
  gate: 'gate 2 Hz',
  reset: 'gate 1 Hz, a quarter period late',
  half: 'constant 0.5',
  none: 'unconnected',
}

/**
 * The oscillator has no Hz input since I3b step 5: its pitch is a parameter, and the row plays it at its default, 57 (220 Hz),
 * the operating point a constant 220 Hz on its old `freq` input gave it (decision 194). Its `pm`, `fm` and `sync` (I5 step 5) are
 * left unconnected, as most patches leave them, so the row is the plain oscillator; `wiredCases` runs each wired.
 */
const UNWIRED_PORTS: readonly string[] = ['fm', 'pm', 'sync']
const UNWIRED: ReadonlySet<string> = new Set(UNWIRED_PORTS.map((port) => `oscillator:${port}`))
/** The ports that carry a gate or a trigger. */
const GATE_PORTS: ReadonlySet<string> = new Set(['gate', 'trigger', 'roll'])
/**
 * A reset is a pulse now and then, not noise that resets on every sample, and not the trigger's own gate: with the same
 * gate on both, a flip-flop, a counter and a divider reset on every trigger and sit at 0. This one rises once a second,
 * a quarter second after a trigger has risen, so the trigger at the half second lands without a reset and the node counts.
 */
const RESET_PORT = 'reset'
/** Inputs with a plain id that are a clock all the same: the divider counts the rises of `in`, and noise at -12 dBFS never reaches its 0.5. */
const GATE_INPUTS: ReadonlySet<string> = new Set(['divider:in'])

/** Which fill a port of a node of type `type` gets, from its kind and its id. */
const fillOf = (definition: NodeDefinition, port: PortSpec): Fill => {
  const type = definition.type
  if (port.kind === 'notes') return 'none'
  // A control port (an indicator's input) and a modulation input (one channel in a node that runs one copy per channel).
  if (CONTROL_PORTS[type]?.includes(port.id) === true || (port.channels === 1 && (definition.channels ?? 'lift') === 'lift')) return 'half'
  if (UNWIRED.has(`${type}:${port.id}`)) return 'none'
  if (GATE_PORTS.has(port.id) || GATE_INPUTS.has(`${type}:${port.id}`)) return 'gate'
  if (port.id === RESET_PORT) return 'reset'
  return 'noise'
}

/** −12 dBFS as a peak amplitude. */
const AMPLITUDE = 10 ** (-12 / 20)
/** The note every context holds. */
const NOTE_FREQUENCY = 220
const GATE_HZ = 2
const RESET_HZ = 1
/** The reset's first rise, as a fraction of its period. */
const RESET_OFFSET = 0.25

/**
 * A fill is a ring of blocks, one per block of a second of audio: a 220 Hz sine comes back to the same phase every 75
 * blocks and a 2 Hz gate every 187.5, so a second (375 blocks) holds a whole number of both. Entries that are equal
 * are the same buffer, so the ring costs a few kilobytes and a fill that never changes (a constant) is one buffer. Noise
 * is a second of distinct blocks: one repeated block would be a 375 Hz buzz that the branch predictor learns.
 */
export const RING_BLOCKS = (SAMPLE_RATE * 1) / BLOCK_SIZE

export type Ring = readonly Float32Array[]

const constantRing = (buffer: Float32Array): Ring => Array.from({ length: RING_BLOCKS }, () => buffer)

/** A buffer of two blocks as two channels (the same noise the harness gave as one buffer before the boundary was planar). */
const boundaryOf = (buffer: Float32Array): Channels => [buffer.subarray(0, MAX_BLOCK_FRAMES), buffer.subarray(MAX_BLOCK_FRAMES)]

const noiseBuffer = (width: number): Float32Array => {
  const rng = createRng(1)
  return Float32Array.from({ length: width }, () => (rng.next() * 2 - 1) * AMPLITUDE)
}

/** A second of noise, no block like another. `seed` is the input's index in its node, so a node's noise inputs are not the same noise. */
const noiseRing = (width: number, seed: number): Ring => {
  const rng = createRng(1 + seed)
  return Array.from({ length: RING_BLOCKS }, () => Float32Array.from({ length: width }, () => (rng.next() * 2 - 1) * AMPLITUDE))
}

/** One buffer of `width` samples (a mono block, or the two planar halves of a stereo one), each half made by `value(sampleInSecond)`. */
const bufferOf = (width: number, block: number, value: (sample: number) => number): Float32Array => {
  const buffer = new Float32Array(width)
  for (let half = 0; half < width / BLOCK_SIZE; half++) for (let i = 0; i < BLOCK_SIZE; i++) buffer[half * BLOCK_SIZE + i] = value(block * BLOCK_SIZE + i)
  return buffer
}

/** A 220 Hz sine at 48 kHz is 218.18 samples a cycle: 44 cycles fill 75 blocks of 128 exactly. */
const SINE_BLOCKS = 75

const sineRing = (width: number): Ring => {
  const distinct = Array.from({ length: SINE_BLOCKS }, (_, block) =>
    bufferOf(width, block, (sample) => Math.sin((2 * Math.PI * NOTE_FREQUENCY * sample) / SAMPLE_RATE) * AMPLITUDE),
  )
  return Array.from({ length: RING_BLOCKS }, (_, block) => distinct[block % SINE_BLOCKS] as Float32Array)
}

/** A square wave of `hz`, high for the first half of each period; `offset` (a fraction of a period) delays its first rise. */
const gateRing = (width: number, hz: number, offset: number): Ring => {
  const low = new Float32Array(width)
  const high = new Float32Array(width).fill(1)
  const level = (sample: number): number => (((((sample * hz) / SAMPLE_RATE - offset) % 1) + 1) % 1 < 0.5 ? 1 : 0)
  return Array.from({ length: RING_BLOCKS }, (_, block) => {
    const buffer = bufferOf(width, block, level)
    // A block the gate does not change in is the shared high or low one; a block with an edge in it keeps its own.
    return buffer.every((value) => value === 1) ? high : buffer.every((value) => value === 0) ? low : buffer
  })
}

const rings = new Map<string, Ring>()

/** The ring for a fill and a buffer width, made once and shared by every node (inputs are only read). `seed` tells noise inputs apart. */
export const ringFor = (fill: Fill, width: number, seed = 0): Ring => {
  const key = `${fill}:${width}:${fill === 'noise' ? seed : 0}`
  let ring = rings.get(key)
  if (!ring) {
    ring = makeRing(fill, width, seed)
    rings.set(key, ring)
  }
  return ring
}

const makeRing = (fill: Fill, width: number, seed: number): Ring => {
  switch (fill) {
    case 'sine':
      return sineRing(width)
    case 'gate':
      return gateRing(width, GATE_HZ, 0)
    case 'reset':
      return gateRing(width, RESET_HZ, RESET_OFFSET)
    case 'half':
      return constantRing(new Float32Array(width).fill(0.5))
    default:
      return noiseRing(width, seed)
  }
}

/** One second of audio, stereo, a sine under a little noise, for the sampler to play. */
export const HARNESS_SAMPLE_ID = 'harness-sample'
const SAMPLE_ID = HARNESS_SAMPLE_ID
const syntheticSample = (): SampleData => {
  const rng = createRng(2)
  const channel = (hz: number) =>
    Float32Array.from({ length: SAMPLE_RATE }, (_, i) => (Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * 0.5 + (rng.next() * 2 - 1) * 0.05) * 0.5)
  return { id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [channel(220), channel(330)] }
}

/** A bank holding the sample the sampler plays here, for a graph run through the executor (`cpu-modulation.ts`'s route rows). */
export const harnessSamples = (): SampleBank => {
  const bank = new SampleBank()
  bank.set(syntheticSample())
  return bank
}

/** The ids of the track a Send and a Track audio node are pointed at; the context's taps answer any id. */
const RETURN_ID = 'harness-return'
const TRACK_ID = 'harness-track'

/** The engine's pieces nodes reach through the context. They do nothing, or answer with a buffer: the engine's side of the work is not measured. */
export const nodeContext = (): ProcessContext => {
  const sample = syntheticSample()
  const tap = boundaryOf(noiseBuffer(2 * MAX_BLOCK_FRAMES))
  return {
    frames: BLOCK_SIZE,
    hop: 1,
    sampleRate: SAMPLE_RATE,
    voice: voiceFacts({ frequency: NOTE_FREQUENCY, velocity: 0.8, gate: true, trigger: 1 }),
    samples: { get: (id) => (id === SAMPLE_ID ? sample : undefined), loopOf: () => undefined },
    expression: { bend: 0, bendRange: 2, pressure: 0, cc: new Float32Array(128) },
    input: boundaryOf(noiseBuffer(2 * MAX_BLOCK_FRAMES)),
    sends: { add: () => {} },
    taps: { read: () => tap },
    tempo: 120,
  }
}

/** The nodes that read the engine's side of the context, or are the ends of a track: their figure leaves out what the engine does with the signal. */
const NEEDS_ENGINE: ReadonlySet<string> = new Set([SEND_TYPE, TRACK_AUDIO_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, RETURN_IN_TYPE, MASTER_IN_TYPE, GROUP_IN_TYPE])

/** An input that changes from block to block: where it goes in the inputs list and the ring of channel views that feeds it. */
export interface Moving {
  readonly index: number
  readonly ring: ReadonlyArray<readonly Float32Array[]>
}

/** One processor with its buffers: a node, or one channel's copy of a node running in stereo. */
export interface Copy {
  readonly dsp: DspNode
  readonly io: { readonly inputs: Array<readonly Float32Array[] | null>; readonly outputs: ReadonlyArray<readonly Float32Array[]>; readonly read: Uint8Array }
  readonly frame: ParamFrame
  readonly moving: readonly Moving[]
}

export interface NodeRow extends MeasuredRow {
  readonly type: string
  /** Two copies, one per channel, on stereo ports. */
  readonly stereo: boolean
  /** The channels of a case run wider than stereo (`wideCases`), one copy each; absent on the others. */
  readonly channels?: number
  /** What each input port was given, by port id. */
  readonly inputs: Readonly<Record<string, string>>
  /** The node reads the engine's side of the context (a track's input, other tracks, a return); the figure is the node's part only. */
  readonly needsEngine: boolean
  readonly indicator: boolean
  /** Some output of the last block of the last trial is NaN or infinite: the inputs are outside what the node takes, and its cost may be the cost of that. */
  readonly nonFinite: boolean
  /** The blocks each of the five trials ran: `TRIAL_BLOCKS`, or more for a node cheap enough that those would last under `MIN_TRIAL_MS`. */
  readonly blocksPerTrial: number
  /** The median is within `FLOOR_FACTOR` times the `FLOOR_ROW` row's: the node costs about what the loop around it does, so the figure is mostly the harness. */
  readonly atFloor: boolean
}

/** What a case knows about itself before it is timed. */
type NodeFacts = Omit<NodeRow, keyof MeasuredRow | 'nonFinite' | 'blocksPerTrial' | 'atFloor'>

/** A node ready to run, with what its row says about it. `run(blocks)` is the timed part. */
export class NodeCase {
  private slot = 0

  constructor(
    readonly row: NodeFacts,
    readonly id: string,
    /** Read by the modulated-parameter runner (`cpu-modulation.ts`), which drives the same copies with its own loop. */
    readonly ctx: ProcessContext,
    readonly copies: readonly Copy[],
  ) {}

  /** `blocks` calls of `process` on every copy, the moving inputs swapped for the next block's before each. */
  run(blocks: number): void {
    const { ctx, copies } = this
    for (let block = 0; block < blocks; block++) {
      for (let c = 0; c < copies.length; c++) {
        const copy = copies[c] as Copy
        for (let m = 0; m < copy.moving.length; m++) {
          const moving = copy.moving[m] as Moving
          copy.io.inputs[moving.index] = moving.ring[this.slot] as readonly Float32Array[]
        }
        copy.dsp.process(ctx, copy.io as NodeIO, copy.frame)
      }
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }

  /** The first copy's first channel of each output port, as the last block left them. */
  get outputs(): readonly Float32Array[] {
    return (this.copies[0] as Copy).io.outputs.map((channels) => channels[0] as Float32Array)
  }

  get finite(): boolean {
    return this.copies.every((copy) => copy.io.outputs.every((channels) => channels.every((buffer) => buffer.every(Number.isFinite))))
  }
}

/** The channels a port has when the node runs at `width` channels (1 when not wide), as `plan.ts` decides them. */
const channelsOf = (port: PortSpec, width: number): number => (port.kind === 'notes' ? 1 : (port.channels ?? width))

/** The node, as the plan executor makes one: created, its parameters at their defaults, its sample and track chosen. `channel` is a lifted copy's. */
const makeDsp = (definition: NodeDefinition, channels: number, channel = 0, quality: Quality = 'normal'): DspNode => {
  const dsp = definition.create({
    sampleRate: SAMPLE_RATE,
    structural: Float64Array.from(definition.params, (spec) => (spec.structural === true ? spec.default : 0)),
    channels,
    layout: layoutOf(channels),
    channel,
    quality,
    voiceSalt: 0,
    lane: 0,
  })
  if (definition.usesSample === true) dsp.setSample?.(SAMPLE_ID)
  if (definition.usesTrack !== undefined) dsp.setTrack?.(definition.usesTrack === 'return' ? RETURN_ID : TRACK_ID)
  return dsp
}

/** The graph's ends, whose width is their owner's layout. */
const GRAPH_ENDS: ReadonlySet<string> = new Set(['trackOut', 'returnIn', 'groupIn', 'masterIn'])

/**
 * A case for one type, mono or as it runs at `PatchNode.channels` 2 (`true`), or at a channel count above two (a number: a
 * `lift` type's copies, `wideCases`), sharing the context `nodeContext` made. `reads`: the outputs something reads, by id (all of them).
 */
export const caseOf = (definition: NodeDefinition, stereo: boolean | number, ctx: ProcessContext, wired: Readonly<Record<string, Fill>> = {}, reads?: readonly string[], quality: Quality = 'normal', set: Readonly<Record<string, number>> = {}): NodeCase => {
  const policy = definition.channels ?? 'lift'
  // The ends of a graph run at two channels, the default layout, as their ports declared before I3a step 6 (I2's baseline rows), whatever the case's name says.
  const count = stereo === true ? 2 : stereo === false ? (GRAPH_ENDS.has(definition.type) ? 2 : 1) : stereo
  const lifted = count > 1 && policy === 'lift'
  const wide = lifted || (count > 1 && policy === 'layout')
  const width = wide ? count : 1
  const fills = definition.inputs.map((port) => wired[port.id] ?? fillOf(definition, port))
  // One buffer per port, `channels` views of a block each; a lifted copy gets its own channel of every port that follows the node's channels.
  const inChannels = definition.inputs.map((port) => channelsOf(port, width))
  const outChannels = definition.outputs.map((port) => channelsOf(port, width))
  const outputs = outChannels.map((channels) => Array.from({ length: channels }, () => new Float32Array(MAX_BLOCK_FRAMES)))
  const read = Uint8Array.from(definition.outputs, (port) => (reads === undefined || reads.includes(port.id) ? 1 : 0))
  const copyCount = lifted ? count : 1
  const copies: Copy[] = Array.from({ length: copyCount }, (_, copy): Copy => {
    const pick = <T,>(views: readonly T[], channels: number): readonly T[] => (lifted && channels === count ? [views[copy] as T] : views)
    const inputs: Array<readonly Float32Array[] | null> = []
    const moving: Moving[] = []
    definition.inputs.forEach((_port, index) => {
      const fill = fills[index] as Fill
      if (fill === 'none') return void inputs.push(null)
      // A ring of the views of each block: one ring of noise per channel, told apart by their seed.
      // Seeds as before for the first two channels; a wider case's further channels are noise of their own.
      const channelRings = Array.from({ length: inChannels[index] as number }, (_, channel) => ringFor(fill, MAX_BLOCK_FRAMES, channel < 2 ? index * 2 + channel : 64 + index * 16 + channel))
      const ring = Array.from({ length: RING_BLOCKS }, (_, slot) => pick(channelRings.map((rings) => rings[slot] as Float32Array), inChannels[index] as number))
      inputs.push(ring[0] as readonly Float32Array[])
      if (new Set(channelRings.flat()).size > channelRings.length) moving.push({ index, ring })
    })
    const values = Float64Array.from(definition.params, (spec) => set[spec.id] ?? spec.default)
    return {
      dsp: makeDsp(definition, lifted ? 1 : wide && policy === 'layout' ? count : 1, lifted ? copy : 0, quality),
      io: { inputs, outputs: outputs.map((views, index) => pick(views, outChannels[index] as number)), read },
      frame: { values, buffers: definition.params.map(() => null), latched: new Uint16Array(definition.params.length) },
      moving,
    }
  })
  return new NodeCase(
    {
      type: definition.type,
      stereo: stereo === true,
      ...(count > 2 ? { channels: count } : {}),
      inputs: Object.fromEntries(definition.inputs.map((port, index) => [port.id, FILL_NAMES[fills[index] as Fill]])),
      needsEngine: NEEDS_ENGINE.has(definition.type),
      indicator: definition.indicator === true,
    },
    `node/${definition.type}${count > 2 ? `/${count}` : stereo === true ? '/stereo' : ''}${Object.keys(wired).map((port) => `/${port}`).join('')}${Object.keys(set).map((id) => `/${id}`).join('')}${reads === undefined ? '' : `/reads-${reads.join('-')}`}${quality === 'normal' ? '' : `/${quality}`}`,
    ctx,
    copies,
  )
}

/** A case for every registered type, and one more for every one that can run in stereo (right after its mono case). */
export const nodeCases = (): NodeCase[] => {
  const ctx = nodeContext()
  return nodeDefinitions.flatMap((definition) => [caseOf(definition, false, ctx), ...(hasChannelOverride(definition) ? [caseOf(definition, true, ctx)] : [])])
}

/**
 * The inputs the plain rows leave unconnected, wired, each a case of its own after the others so every earlier row keeps its
 * place, then the oscillator at `high` (I5 step 5): its `fm` on the 220 Hz sine at -12 dBFS (`node/oscillator/fm`; a quarter of
 * the frequency each way since I5, ±0.25 Hz of it in Hz before), its `pm` on the same sine (a quarter of a cycle each way,
 * `node/oscillator/pm`), and its `sync` on it (a reset once a cycle of the 220 Hz it plays itself, every reset through the
 * correction, `node/oscillator/sync`); then the plain oscillator at 2× (`node/oscillator/high`).
 */
export const wiredCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const oscillator = requireNodeDefinition('oscillator')
  return [...UNWIRED_PORTS.map((port) => caseOf(oscillator, false, ctx, { [port]: 'sine' })), caseOf(oscillator, false, ctx, {}, undefined, 'high')]
}

/** The outputs of the Note node a usual voice reads: an oscillator's pitch, an envelope's gate, a gain's velocity. */
const NOTE_READS = ['pitch', 'gate', 'velocity']

/** The Note node with only those read (`NodeIO.read`), beside its plain row where all eleven are: `node/note/reads-pitch-gate-velocity`. */
export const readCases = (): NodeCase[] => [caseOf(requireNodeDefinition('note'), false, nodeContext(), {}, NOTE_READS)]

/**
 * The filter beyond its plain row (I5 step 6), after every other case so every row keeps its place: its drive at 0.5 (a gain of 7,
 * +17 dB into the curve, through ADAA; `node/filter/drive`), its `res` at 1 (the bounded loop of step 6's last rework: the ring on
 * the noise it is fed held to its ceiling by the fall-back towards Q 10, grown at 1 by a gain on the state; `node/filter/res`), and the plain filter at `high` (the drive's stage left out, the filter at 2× through the halfband;
 * `node/filter/high`).
 */
export const filterCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const filter = requireNodeDefinition('filter')
  return [caseOf(filter, false, ctx, {}, undefined, 'normal', { drive: 0.5 }), caseOf(filter, false, ctx, {}, undefined, 'normal', { res: 1 }), caseOf(filter, false, ctx, {}, undefined, 'high')]
}

/**
 * The envelope beyond its plain row (I5 step 7), after the filter's so every row keeps its place: its three curves at 1 and at −1
 * (each segment's constants `M`, `ADD` and an anchor; `node/envelope/curves=1`, `/curves=-1`); its `velocity` at 1 in a voice whose
 * velocity fact ramps from 0.2 to 0.8 and never arrives, so every block takes the path under a moving scale (`processVarying`,
 * `fillScales` over the block; `node/envelope/velocity-ramp`); and the same in block mode, one rendered frame standing for a block of
 * 128 (`renderHops`, `fillScales` once a rendered frame; `node/envelope/velocity-ramp/block`; its one rendered frame is the
 * 128th of the ramp, so `fillScales` reads the target there, not a value along the way), its gate the 2 Hz one, read
 * at each block's first frame. (The executor keeps a node whose gate is wired at full rate, ADR-0005; the row times the hop loop.)
 */
export const envelopeCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const envelope = requireNodeDefinition('envelope')
  const named = (nodeCase: NodeCase, id: string): NodeCase => new NodeCase(nodeCase.row, id, nodeCase.ctx, nodeCase.copies)
  const curves = (curve: number) => ({ attackCurve: curve, decayCurve: curve, releaseCurve: curve })
  const voice = voiceFacts({ frequency: NOTE_FREQUENCY, velocity: 0.8, velocityFrom: 0.2, velocityDone: 0, gate: true, trigger: 1 })
  const ramping: ProcessContext = { ...ctx, voice }
  const block: ProcessContext = { ...ramping, frames: 1, hop: BLOCK_SIZE }
  return [
    named(caseOf(envelope, false, ctx, {}, undefined, 'normal', curves(1)), 'node/envelope/curves=1'),
    named(caseOf(envelope, false, ctx, {}, undefined, 'normal', curves(-1)), 'node/envelope/curves=-1'),
    named(caseOf(envelope, false, ramping, {}, undefined, 'normal', { velocity: 1 }), 'node/envelope/velocity-ramp'),
    named(caseOf(envelope, false, block, {}, undefined, 'normal', { velocity: 1 }), 'node/envelope/velocity-ramp/block'),
  ]
}

/**
 * The LFO beyond its plain row (I5 step 8), after the envelope's so every row keeps its place, each on the plain row's 2 Hz gate (a
 * restart every half second): the smooth shape (a draw a cycle and the curve between, the restart leaving from where it is;
 * `node/lfo/smooth`); one-shot at 5 Hz, which runs a cycle from each rise and holds for the rest of the half second
 * (`node/lfo/one-shot`); a fade of a quarter second from each rise, so half of every block is fading (`node/lfo/fade`); and the
 * plain LFO in block mode, one rendered frame standing for a block of 128 (`renderHops`; `node/lfo/block`; the executor keeps a
 * node whose gate is wired at full rate, ADR-0005, so the gate is not read there and the row times the hop loop). *Differ* has no
 * row: it moves the seed at a start, and nothing per frame.
 */
export const lfoCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const lfo = requireNodeDefinition('lfo')
  const named = (nodeCase: NodeCase, id: string): NodeCase => new NodeCase(nodeCase.row, id, nodeCase.ctx, nodeCase.copies)
  const block: ProcessContext = { ...ctx, frames: 1, hop: BLOCK_SIZE }
  return [
    named(caseOf(lfo, false, ctx, {}, undefined, 'normal', { shape: 5 }), 'node/lfo/smooth'),
    named(caseOf(lfo, false, ctx, {}, undefined, 'normal', { retrigger: 2, rate: 5 }), 'node/lfo/one-shot'),
    named(caseOf(lfo, false, ctx, {}, undefined, 'normal', { fade: 0.25 }), 'node/lfo/fade'),
    named(caseOf(lfo, false, block), 'node/lfo/block'),
  ]
}

/**
 * The comb beyond its plain row (I5 step 9), after the LFO's so every row keeps its place, each on the plain row's noise: its pick
 * position at 0.5 (the feed-forward comb on what enters the loop, read from a line of its own; `node/comb/position`), and a pitch
 * that jumps an octave and back in every block on a buffer (57 for the first 64 frames, 69 for the rest), so the glide is re-aimed twice
 * a block and the block runs per frame through `processMoving`: the read's coefficients each frame, the period through `exp2At` at
 * each jump, the tuning at the stretches the period moved in (`node/comb/glide`).
 */
export const combCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const comb = requireNodeDefinition('comb')
  const named = (nodeCase: NodeCase, id: string): NodeCase => new NodeCase(nodeCase.row, id, nodeCase.ctx, nodeCase.copies)
  const glide = named(caseOf(comb, false, ctx), 'node/comb/glide')
  const pitchAt = comb.params.findIndex((spec) => spec.id === 'pitch')
  const frame = (glide.copies[0] as Copy).frame
  ;(frame.buffers as Array<Float32Array | null>)[pitchAt] = Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => (i < MAX_BLOCK_FRAMES / 2 ? 57 : 69))
  ;(frame.values as Float64Array)[pitchAt] = 57
  return [named(caseOf(comb, false, ctx, {}, undefined, 'normal', { position: 0.5 }), 'node/comb/position'), glide]
}

/**
 * The oscillator's band-limited waves beyond its plain row, which is a sine (I5 step 12, the owner's call after step 10), after the
 * comb's so every row keeps its place, each at the plain row's 220 Hz with its inputs unconnected: the saw (`waveform` 1; a fall by 2
 * at every wrap, each through the edge correction; `node/oscillator/saw`) and the pulse at its default width, 0.5 (`waveform` 2; a
 * rise at the wrap and a fall at the width, both edges of every cycle through the correction; `node/oscillator/pulse`).
 */
export const waveformCases = (): NodeCase[] => {
  const ctx = nodeContext()
  const oscillator = requireNodeDefinition('oscillator')
  const named = (nodeCase: NodeCase, id: string): NodeCase => new NodeCase(nodeCase.row, id, nodeCase.ctx, nodeCase.copies)
  return [
    named(caseOf(oscillator, false, ctx, {}, undefined, 'normal', { waveform: 1 }), 'node/oscillator/saw'),
    named(caseOf(oscillator, false, ctx, {}, undefined, 'normal', { waveform: 2, width: 0.5 }), 'node/oscillator/pulse'),
  ]
}

/** The channels the wide cases run at: the plan lifts a node to any N (ADR-0006 rule 2), and four is the step's check. */
export const WIDE_CHANNELS = 4

/** A case at `WIDE_CHANNELS` for every `lift` type: one copy per channel, each made with its `channel` (`NodeSetup.channel`). */
export const wideCases = (): NodeCase[] => {
  const ctx = nodeContext()
  return nodeDefinitions.filter((definition) => (definition.channels ?? 'lift') === 'lift').map((definition) => caseOf(definition, WIDE_CHANNELS, ctx))
}

/** The blocks a trial runs for a case that took `ms` for `probe` blocks: enough to last `MIN_TRIAL_MS`, never fewer than `TRIAL_BLOCKS`, in whole hundreds. */
export const trialBlocks = (ms: number, probe: number): number => Math.max(TRIAL_BLOCKS, Math.ceil((MIN_TRIAL_MS * probe) / ms / 100) * 100)

/**
 * Every case is warmed up, one after the other, so the call to `process` has seen every node type before anything is
 * timed, as it has in the engine. A second pass times `TRIAL_BLOCKS` blocks of each, to see how many a trial needs; that
 * number is then fixed for the five trials. The trials run across all the cases, trial by trial (`timeInterleaved`).
 */
export const measureNodes = (): NodeRow[] => {
  const cases = [...nodeCases(), ...wiredCases(), ...readCases(), ...filterCases(), ...envelopeCases(), ...lfoCases(), ...combCases(), ...waveformCases()]
  for (const nodeCase of cases) nodeCase.run(WARM_UP_BLOCKS)
  const blocks = cases.map((nodeCase) => {
    const start = performance.now()
    nodeCase.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((nodeCase, index) => () => nodeCase.run(blocks[index] as number)), TRIALS)
  const rows = cases.map((nodeCase, index) => ({
    ...measuredRow(nodeCase.id, 'us/block', times[index] as number[], blocks[index] as number, 1000),
    ...nodeCase.row,
    nonFinite: !nodeCase.finite,
    blocksPerTrial: blocks[index] as number,
    atFloor: false,
  }))
  const floor = rows.find((row) => row.id === FLOOR_ROW)?.median
  return rows.map((row) => ({ ...row, atFloor: floor !== undefined && row.median <= FLOOR_FACTOR * floor }))
}
