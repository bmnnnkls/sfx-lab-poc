import { MAX_BLOCK_FRAMES, requireNodeDefinition } from '../../src/core/dsp'
import { createRng } from '../../src/core/dsp/random'
import { voiceFacts } from '../../src/core/dsp/voice-facts'
import { SampleBank } from '../../src/core/sample'

/*
 * Renders one node alone for the quality measures (`quality.ts`): created as the plan executor creates one, a `ParamFrame`
 * with the parameters at their defaults or as given, a signal on its first input, and its first output collected. What
 * the zipper test's `direct` does for the filter, for any node, with the parameters moved by a function of the frame
 * (a buffer, as an audio-rate route gives one) or of the block (a value, as a bound parameter gives one).
 */

export const SAMPLE_RATE = 48000

export interface Drive {
  readonly type: string
  readonly sampleRate?: number
  /** The project's quality setting, written into the node's setup. Default 'normal'. */
  readonly quality?: 'draft' | 'normal' | 'high'
  /** Frames to render; made up to whole blocks inside, and returned as asked. */
  readonly frames: number
  /** The signal on the node's first input; the node's other inputs are unconnected unless `inputs` names them. */
  readonly input?: ArrayLike<number>
  /** Signals on inputs by id (the oscillator's `fm`, `pm`, `sync`), each frame by frame from the first. */
  readonly inputs?: Readonly<Record<string, ArrayLike<number>>>
  /** The node's unison lane (`NodeSetup.lane`). Default 0. */
  readonly lane?: number
  /** Parameters held at a value, by id. */
  readonly params?: Readonly<Record<string, number>>
  /** Parameters given as a buffer of frame-by-frame values, by id: `(frame) => value`. */
  readonly perFrame?: Readonly<Record<string, (frame: number) => number>>
  /** Parameters set once at the start of each block, by id: `(frame of the block's first) => value`. */
  readonly perBlock?: Readonly<Record<string, (frame: number) => number>>
  /** The note (MIDI pitch) of the voice the node plays in, held (the filter's key tracking reads it). Absent: outside a voice. */
  readonly pitch?: number
}

/** The first output of the node over `frames` frames. */
export const drive = (spec: Drive): Float32Array => {
  const { type, sampleRate = SAMPLE_RATE, quality = 'normal', frames, input, inputs: named = {}, lane = 0, params = {}, perFrame = {}, perBlock = {}, pitch } = spec
  const definition = requireNodeDefinition(type)
  const index = (id: string): number => {
    const found = definition.params.findIndex((param) => param.id === id)
    if (found < 0) throw new Error(`${type} has no parameter ${id}`)
    return found
  }
  const dsp = definition.create({ sampleRate, structural: Float64Array.from(definition.params, (param) => params[param.id] ?? param.default), channels: 1, layout: 'mono', channel: 0, quality, voiceSalt: 0, lane })
  const values = Float64Array.from(definition.params, (param) => param.default)
  for (const [id, value] of Object.entries(params)) values[index(id)] = value
  const buffers: Array<Float32Array | null> = definition.params.map(() => null)
  const frame = { values, buffers, latched: new Uint16Array(definition.params.length) }
  const context = { frames: MAX_BLOCK_FRAMES, sampleRate, hop: 1, tempo: 120, samples: new SampleBank(), ...(pitch === undefined ? {} : { voice: voiceFacts({ pitch, velocity: 1, gate: true }) }) }
  const slot = new Float32Array(MAX_BLOCK_FRAMES)
  for (const id of Object.keys(named)) if (!definition.inputs.some((port) => port.id === id)) throw new Error(`${type} has no input ${id}`)
  const slots = definition.inputs.map((port) => (named[port.id] === undefined ? null : new Float32Array(MAX_BLOCK_FRAMES)))
  const block = new Float32Array(MAX_BLOCK_FRAMES)
  const buffered = Object.fromEntries(Object.keys(perFrame).map((id) => [id, new Float32Array(MAX_BLOCK_FRAMES)]))
  const out = new Float32Array(Math.ceil(frames / MAX_BLOCK_FRAMES) * MAX_BLOCK_FRAMES)
  const read = Uint8Array.from(definition.outputs, (_, i) => (i === 0 ? 1 : 0))
  for (let start = 0; start < out.length; start += MAX_BLOCK_FRAMES) {
    for (const [id, valueAt] of Object.entries(perBlock)) values[index(id)] = valueAt(start)
    for (const [id, valueAt] of Object.entries(perFrame)) {
      const buffer = buffered[id] as Float32Array
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) buffer[i] = valueAt(start + i)
      buffers[index(id)] = buffer
    }
    for (let i = 0; i < MAX_BLOCK_FRAMES; i++) slot[i] = input === undefined ? 0 : ((input[start + i] as number | undefined) ?? 0)
    definition.inputs.forEach((port, i) => {
      const into = slots[i]
      const from = named[port.id]
      if (into && from) for (let k = 0; k < MAX_BLOCK_FRAMES; k++) into[k] = (from[start + k] as number | undefined) ?? 0
    })
    const inputs = definition.inputs.map((_, i) => (slots[i] ? [slots[i] as Float32Array] : i === 0 && input !== undefined ? [slot] : null))
    dsp.process(context, { inputs, outputs: [[block], ...definition.outputs.slice(1).map(() => [new Float32Array(MAX_BLOCK_FRAMES)])], read }, frame)
    // A buffered parameter's value is where its buffer ended, as the executor leaves it.
    for (const id of Object.keys(perFrame)) values[index(id)] = (buffered[id] as Float32Array)[MAX_BLOCK_FRAMES - 1] as number
    out.set(block, start)
  }
  return out.subarray(0, frames)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The thump

export interface Thump {
  readonly inputPeak: number
  readonly outputPeak: number
  /** The output's peak over the input's: at most 1 for a filter that does not add energy when its cutoff moves. */
  readonly ratio: number
  /** The steps the cutoff took, and the largest fall of one in octaves. */
  readonly steps: number
  readonly largestFallOctaves: number
}

export interface ThumpOptions {
  readonly seed?: number
  readonly seconds?: number
  readonly sampleRate?: number
  /** The range the cutoff steps between, in Hz, log-uniform. */
  readonly lowHz?: number
  readonly highHz?: number
  /** The node's other parameters (the mode, `res`). */
  readonly params?: Readonly<Record<string, number>>
}

/**
 * What a voice envelope on a shared filter's cutoff does at each note-on, when the newest voice switches it (BACKLOG X8): the
 * filter's cutoff takes a large step, up or down, at the start of a block, every 1 to 40 blocks, at random, log-uniform between
 * `lowHz` and `highHz` (no ramp: the harshest case). The input is two low sines (55 and 220 Hz, a peak of 0.964), whose
 * energy sits in a lowpass's state as its cutoff falls. `ratio` is the output's peak over the input's; a filter that adds
 * nothing of its own when its cutoff moves has a ratio of about 1 (an ideal lowpass at 0.707 can overshoot a few percent).
 * Today's direct-form biquad reads 8 to 27 (`docs/measurements/engine-pi-i5/README.md`). */
export const cutoffThump = (options: ThumpOptions = {}): Thump => {
  const { seed = 1, seconds = 20, sampleRate = SAMPLE_RATE, lowHz = 80, highHz = 12000, params = {} } = options
  const frames = Math.round(seconds * sampleRate)
  const input = Float32Array.from({ length: frames }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 55 * n) / sampleRate) + 0.5 * Math.sin((2 * Math.PI * 220 * n) / sampleRate))
  const rng = createRng(seed)
  const blocks = Math.ceil(frames / MAX_BLOCK_FRAMES)
  const cutoffs = new Float64Array(blocks)
  let remaining = 0
  let current = highHz
  let steps = 0
  let largestFall = 0
  for (let block = 0; block < blocks; block++) {
    if (remaining === 0) {
      const next = lowHz * (highHz / lowHz) ** rng.next()
      if (block > 0) {
        steps++
        largestFall = Math.max(largestFall, Math.log2(current / next))
      }
      current = next
      remaining = 1 + Math.floor(rng.next() * 40)
    }
    cutoffs[block] = current
    remaining--
  }
  const output = drive({ type: 'filter', sampleRate, frames, input, params, perBlock: { cutoff: (start) => cutoffs[start / MAX_BLOCK_FRAMES] as number } })
  const peak = (signal: ArrayLike<number>): number => {
    let most = 0
    for (let i = 0; i < signal.length; i++) most = Math.max(most, Math.abs(signal[i] as number))
    return most
  }
  const inputPeak = peak(input)
  const outputPeak = peak(output)
  return { inputPeak, outputPeak, ratio: outputPeak / inputPeak, steps, largestFallOctaves: largestFall }
}
