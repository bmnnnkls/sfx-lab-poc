import { GROUP_IN_TYPE, MASTER_IN_TYPE, RETURN_IN_TYPE, SEND_TYPE, TRACK_AUDIO_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, nodeDefinitions } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { createRng } from '../../src/core/dsp/random'
import { STEREO_FRAMES, leftOf, rightOf, stereoPorts } from '../../src/core/dsp/stereo'
import type { DspNode, NodeDefinition, PortSpec, ProcessContext } from '../../src/core/dsp/types'
import type { SampleData } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { type MeasuredRow, measuredRow, timeInterleaved } from './timing'

/*
 * The cost of every registered node type: the method of ADR-0013 rule 4, "µs per block per instance in Node, every
 * registered type, default parameters, a signal on its inputs", as a library.
 *
 * A node is created the way the compiler created a v1 one (I0's `compileStage`): `create(sampleRate, 0)`, `setParam` for every
 * parameter at its default, `setSample` / `setTrack` when it uses them. Its inputs are filled by port (see `FILLS`), its
 * outputs are buffers of the right shape, and the context is a minimal one. Then `process` runs on that, alone: no
 * stage, no sums, no parameter feeds, no engine around it. A `stereoCapable` node also gets a second row with the two
 * copies the compiler runs for it, each on its channel's half of the planar buffers.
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
export type Fill = 'noise' | 'sine' | 'note' | 'gate' | 'reset' | 'half' | 'none'

const FILL_NAMES: Readonly<Record<Fill, string>> = {
  noise: 'noise -12 dBFS',
  sine: 'sine 220 Hz -12 dBFS',
  note: "DC 220 Hz (the note's frequency)",
  gate: 'gate 2 Hz',
  reset: 'gate 1 Hz, a quarter period late',
  half: 'constant 0.5',
  none: 'unconnected',
}

/**
 * `freq` is Hz: it overrides the node's own frequency, and the engine wires it from the note's frequency, so its operating
 * point is that constant. `pitch` is a bend in units of the node's Pitch CV, so a sine of -12 dBFS is a gentle vibrato.
 */
const FREQUENCY_PORT = 'freq'
const PITCH_PORT = 'pitch'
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
const fillOf = (type: string, port: PortSpec): Fill => {
  const kind = port.kind ?? 'signal'
  if (kind === 'notes') return 'none'
  if (kind === 'control' || port.control === true) return 'half'
  if (port.id === FREQUENCY_PORT) return 'note'
  if (port.id === PITCH_PORT) return 'sine'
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
    case 'note':
      return constantRing(new Float32Array(width).fill(NOTE_FREQUENCY))
    default:
      return noiseRing(width, seed)
  }
}

/** The channel's half of every buffer of a ring (the views the compiler hands one copy of a stereo node). */
const halfOf = (ring: Ring, channel: number): Ring => {
  const views = new Map<Float32Array, Float32Array>()
  return ring.map((buffer) => {
    let view = views.get(buffer)
    if (!view) {
      view = channel === 0 ? leftOf(buffer) : rightOf(buffer)
      views.set(buffer, view)
    }
    return view
  })
}

/** One second of audio, stereo, a sine under a little noise, for the sampler to play. */
const SAMPLE_ID = 'harness-sample'
const syntheticSample = (): SampleData => {
  const rng = createRng(2)
  const channel = (hz: number) =>
    Float32Array.from({ length: SAMPLE_RATE }, (_, i) => (Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE) * 0.5 + (rng.next() * 2 - 1) * 0.05) * 0.5)
  return { id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [channel(220), channel(330)] }
}

/** The ids of the track a Send and a Track audio node are pointed at; the context's taps answer any id. */
const RETURN_ID = 'harness-return'
const TRACK_ID = 'harness-track'

/** The engine's pieces nodes reach through the context. They do nothing, or answer with a buffer: the engine's side of the work is not measured. */
const context = (): ProcessContext => {
  const sample = syntheticSample()
  const tap = noiseBuffer(STEREO_FRAMES)
  return {
    frames: BLOCK_SIZE,
    sampleRate: SAMPLE_RATE,
    note: { frequency: NOTE_FREQUENCY, velocity: 0.8, gate: true, trigger: 1 },
    samples: { get: (id) => (id === SAMPLE_ID ? sample : undefined), loopOf: () => undefined },
    expression: { bend: 0, bendRange: 2, pressure: 0, cc: new Float32Array(128) },
    input: noiseBuffer(STEREO_FRAMES),
    sends: { add: () => {} },
    taps: { read: () => tap },
    tempo: 120,
  }
}

/** The nodes that read the engine's side of the context, or are the ends of a track: their figure leaves out what the engine does with the signal. */
const NEEDS_ENGINE: ReadonlySet<string> = new Set([SEND_TYPE, TRACK_AUDIO_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, RETURN_IN_TYPE, MASTER_IN_TYPE, GROUP_IN_TYPE])

/** An input that changes from block to block: where it goes in the inputs array and the ring that feeds it. */
interface Moving {
  readonly index: number
  readonly ring: Ring
}

/** One processor with its buffers: a node, or one channel's copy of a node running in stereo. */
interface Copy {
  readonly dsp: DspNode
  readonly inputs: (Float32Array | null)[]
  readonly outputs: Float32Array[]
  readonly moving: readonly Moving[]
}

export interface NodeRow extends MeasuredRow {
  readonly type: string
  /** Two copies, one per channel, on stereo ports. */
  readonly stereo: boolean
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
    private readonly ctx: ProcessContext,
    private readonly copies: readonly Copy[],
  ) {}

  /** `blocks` calls of `process` on every copy, the moving inputs swapped for the next block's before each. */
  run(blocks: number): void {
    const { ctx, copies } = this
    for (let block = 0; block < blocks; block++) {
      for (let c = 0; c < copies.length; c++) {
        const copy = copies[c] as Copy
        for (let m = 0; m < copy.moving.length; m++) {
          const moving = copy.moving[m] as Moving
          copy.inputs[moving.index] = moving.ring[this.slot] as Float32Array
        }
        copy.dsp.process(ctx, copy.inputs, copy.outputs)
      }
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }

  /** The first copy's output buffers as the last block left them. */
  get outputs(): readonly Float32Array[] {
    return (this.copies[0] as Copy).outputs
  }

  get finite(): boolean {
    return this.copies.every((copy) => copy.outputs.every((buffer) => buffer.every(Number.isFinite)))
  }
}

const widthOf = (port: PortSpec): number => (port.kind === 'stereo' ? STEREO_FRAMES : MAX_BLOCK_FRAMES)

/** The node, as the compiler makes one: created, its parameters at their defaults, its sample and track chosen. */
const makeDsp = (definition: NodeDefinition, channel: 0 | 1 | null): DspNode => {
  const dsp = definition.create(SAMPLE_RATE, 0)
  if (channel !== null) dsp.setChannel?.(channel)
  for (const spec of definition.params) dsp.setParam(spec.id, spec.default)
  if (definition.usesSample === true) dsp.setSample?.(SAMPLE_ID)
  if (definition.usesTrack !== undefined) dsp.setTrack?.(definition.usesTrack === 'return' ? RETURN_ID : TRACK_ID)
  return dsp
}

const caseOf = (definition: NodeDefinition, stereo: boolean, ctx: ProcessContext): NodeCase => {
  const ports = stereo ? stereoPorts(definition) : definition
  const fills = ports.inputs.map((port) => fillOf(definition.type, port))
  const outputs = ports.outputs.map((port) => new Float32Array(widthOf(port)))
  const channels = stereo ? ([0, 1] as const) : ([null] as const)
  const copies: Copy[] = channels.map((channel) => {
    // One processor per channel works on its half of every stereo port; a modulation port is shared by both.
    const half = (buffer: Float32Array, port: PortSpec): Float32Array => (channel === null || port.kind !== 'stereo' ? buffer : channel === 0 ? leftOf(buffer) : rightOf(buffer))
    const inputs: (Float32Array | null)[] = []
    const moving: Moving[] = []
    ports.inputs.forEach((port, index) => {
      const fill = fills[index] as Fill
      if (fill === 'none') return void inputs.push(null)
      const full = ringFor(fill, widthOf(port), index)
      const ring = channel === null || port.kind !== 'stereo' ? full : halfOf(full, channel)
      inputs.push(ring[0] as Float32Array)
      if (new Set(ring).size > 1) moving.push({ index, ring })
    })
    return {
      dsp: makeDsp(definition, channel),
      inputs,
      outputs: outputs.map((buffer, index) => half(buffer, ports.outputs[index] as PortSpec)),
      moving,
    }
  })
  return new NodeCase(
    {
      type: definition.type,
      stereo,
      inputs: Object.fromEntries(ports.inputs.map((port, index) => [port.id, FILL_NAMES[fills[index] as Fill]])),
      needsEngine: NEEDS_ENGINE.has(definition.type),
      indicator: definition.indicator === true,
    },
    stereo ? `node/${definition.type}/stereo` : `node/${definition.type}`,
    ctx,
    copies,
  )
}

/** A case for every registered type, and one more for every one that can run in stereo (right after its mono case). */
export const nodeCases = (): NodeCase[] => {
  const ctx = context()
  return nodeDefinitions.flatMap((definition) => [caseOf(definition, false, ctx), ...(definition.stereoCapable === true ? [caseOf(definition, true, ctx)] : [])])
}

/** The blocks a trial runs for a case that took `ms` for `probe` blocks: enough to last `MIN_TRIAL_MS`, never fewer than `TRIAL_BLOCKS`, in whole hundreds. */
export const trialBlocks = (ms: number, probe: number): number => Math.max(TRIAL_BLOCKS, Math.ceil((MIN_TRIAL_MS * probe) / ms / 100) * 100)

/**
 * Every case is warmed up, one after the other, so the call to `process` has seen every node type before anything is
 * timed, as it has in the engine. A second pass times `TRIAL_BLOCKS` blocks of each, to see how many a trial needs; that
 * number is then fixed for the five trials. The trials run across all the cases, trial by trial (`timeInterleaved`).
 */
export const measureNodes = (): NodeRow[] => {
  const cases = nodeCases()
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
