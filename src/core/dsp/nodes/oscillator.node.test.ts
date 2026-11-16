import { describe, expect, it } from 'vitest'
import { requireNodeDefinition } from '../registry'
import type { DspNode, ProcessContext } from '../types'

/*
 * The oscillator's two loops: `process` runs the no-buffer loop inline and hands a block under a parameter buffer to
 * `processVarying`. Each buffered block is checked against a second oscillator handed the same values one frame at a time,
 * as blocks of one with no buffer (the inline loop), bit for bit: the `pitch` input's bend, the `freq` input, the parameters
 * taken per frame and the phase carried from block to block. Detune holds one value, so neither path takes `exp2`
 * (`derives.test.ts` checks that conversion).
 */

const SAMPLE_RATE = 48000
const FRAMES = 128
const definition = requireNodeDefinition('oscillator')
const setup = { sampleRate: SAMPLE_RATE, structural: new Float64Array(16), channels: 1, layout: 'mono' as const, channel: 0, quality: 'normal' as const, voiceSalt: 0 }
const samples = { get: () => undefined, loopOf: () => undefined }
const contextOf = (frames: number): ProcessContext => ({ frames, hop: 1, sampleRate: SAMPLE_RATE, tempo: 120, samples })
const indexOf = (id: string): number => definition.params.findIndex((spec) => spec.id === id)
const WAVEFORM = indexOf('waveform')
const FREQUENCY = indexOf('frequency')
const DETUNE = indexOf('detune')
const PITCH_AMOUNT = indexOf('pitchAmount')

/** Seeded noise in [lo, hi), the same every run, rounded to float32 as a buffer holds it. */
const noise = (length: number, lo: number, hi: number, seed: number): Float32Array => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return lo + (state / 0x100000000) * (hi - lo)
  })
}

interface Osc {
  readonly dsp: DspNode
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
}

const oscillator = (waveform: number): Osc => {
  const values = Float64Array.from(definition.params, (spec) => spec.default)
  values[WAVEFORM] = waveform
  values[DETUNE] = 7
  return { dsp: definition.create(setup), values, buffers: definition.params.map(() => null) }
}

const phaseOf = (osc: Osc): number => (osc.dsp as unknown as { phase: number }).phase

/** One `process` of `frames` frames, the inputs read from offset `at`. */
const run = (osc: Osc, frames: number, freq: Float32Array | null, pitch: Float32Array | null, out: Float32Array, at = 0): void => {
  osc.dsp.process(
    contextOf(frames),
    { inputs: [freq ? [freq.subarray(at)] : null, pitch ? [pitch.subarray(at)] : null], outputs: [[out.subarray(at)]] },
    { values: osc.values, buffers: osc.buffers, latched: new Uint16Array(osc.values.length) },
  )
}

/** The reference: the buffers' frames handed to `osc` as values, one frame per block, no buffer. */
const runFrameByFrame = (osc: Osc, frames: number, buffers: ReadonlyArray<Float32Array | null>, freq: Float32Array | null, pitch: Float32Array | null, out: Float32Array, at = 0): void => {
  for (let i = 0; i < frames; i++) {
    buffers.forEach((buffer, p) => {
      if (buffer) osc.values[p] = buffer[i] as number
    })
    run(osc, 1, freq, pitch, out, at + i)
  }
}

const bits = (samples: Float32Array): number[] => Array.from(new Uint32Array(samples.buffer, samples.byteOffset, samples.length))

describe('the oscillator under a parameter buffer (`processVarying`) renders as the inline loop handed each frame', () => {
  it('with the `pitch` input wired: the frequency and the pitch amount per frame, the bend from each frame of the input', () => {
    const buffered = oscillator(1)
    const reference = oscillator(1)
    const pitch = noise(FRAMES, -1, 1, 3)
    const buffers: Array<Float32Array | null> = definition.params.map(() => null)
    buffers[FREQUENCY] = noise(FRAMES, 100, 900, 5)
    buffers[PITCH_AMOUNT] = noise(FRAMES, 0, 24, 7)
    buffered.buffers.splice(0, buffers.length, ...buffers)
    const out = new Float32Array(FRAMES)
    const expected = new Float32Array(FRAMES)
    run(buffered, FRAMES, null, pitch, out)
    runFrameByFrame(reference, FRAMES, buffers, null, pitch, expected)
    expect(bits(out)).toEqual(bits(expected))
    expect(phaseOf(buffered)).toBe(phaseOf(reference))
  })

  it('with the `freq` input wired: the input sets the frequency, the parameters still taken per frame', () => {
    const buffered = oscillator(3)
    const reference = oscillator(3)
    const freq = noise(FRAMES, 60, 3000, 11)
    const buffers: Array<Float32Array | null> = definition.params.map(() => null)
    buffers[FREQUENCY] = noise(FRAMES, 100, 900, 13)
    buffers[PITCH_AMOUNT] = noise(FRAMES, 0, 24, 17)
    buffered.buffers.splice(0, buffers.length, ...buffers)
    const out = new Float32Array(FRAMES)
    const expected = new Float32Array(FRAMES)
    run(buffered, FRAMES, freq, null, out)
    runFrameByFrame(reference, FRAMES, buffers, freq, null, expected)
    expect(bits(out)).toEqual(bits(expected))
    expect(phaseOf(buffered)).toBe(phaseOf(reference))
  })

  it('no buffer, then a buffer, then none: the output and the phase carried across each change of path', () => {
    const lengths = [100, FRAMES, 77]
    const total = lengths.reduce((sum, frames) => sum + frames, 0)
    const pitch = noise(total, -1, 1, 19)
    const sweep = noise(FRAMES, 100, 900, 23)
    const node = oscillator(1)
    const reference = oscillator(1)
    node.values[FREQUENCY] = 330
    reference.values[FREQUENCY] = 330
    const out = new Float32Array(total)
    const expected = new Float32Array(total)
    let at = 0
    lengths.forEach((frames, block) => {
      const buffers: Array<Float32Array | null> = definition.params.map(() => null)
      if (block === 1) buffers[FREQUENCY] = sweep
      // After the buffer, the value it ended on, as the executor leaves it in `values`.
      if (block === 2) node.values[FREQUENCY] = reference.values[FREQUENCY] as number
      node.buffers[FREQUENCY] = buffers[FREQUENCY] ?? null
      run(node, frames, null, pitch, out, at)
      if (block === 1) runFrameByFrame(reference, frames, buffers, null, pitch, expected, at)
      else run(reference, frames, null, pitch, expected, at)
      expect(bits(out.subarray(at, at + frames)), `block ${block}`).toEqual(bits(expected.subarray(at, at + frames)))
      expect(phaseOf(node), `phase after block ${block}`).toBe(phaseOf(reference))
      at += frames
    })
  })
})
