import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { createRng } from '../random'
import { requireNodeDefinition } from '../registry'
import { probeOf } from '../probe'
import { reductionDb } from './compressor.node'
import { voiceFacts } from '../voice-facts'

const RATE = 48000
const BLOCK = 128

const context = (frames: number) => ({
  frames,
  sampleRate: RATE,
  voice: voiceFacts({ frequency: 440, velocity: 1, gate: false, trigger: 0 }),
  samples: new SampleBank(),
})

const constant = (value: number, length: number) => new Float32Array(length).fill(value)

/** Runs the compressor over an input and an optional sidechain in blocks; returns Out and GR as one long array each. */
const run = (
  params: Record<string, number>,
  input: ArrayLike<number> | null,
  sidechain: ArrayLike<number> | null = null,
  length = input?.length ?? sidechain?.length ?? 0,
): Float32Array[] => {
  const definition = requireNodeDefinition('compressor')
  const node = probeOf(definition, RATE)
  for (const [id, value] of Object.entries(params)) node.set(id, value)
  const outputs = definition.outputs.map(() => new Float32Array(length))
  for (let start = 0; start < length; start += BLOCK) {
    const frames = Math.min(BLOCK, length - start)
    const buffers = [input, sidechain].map((source) =>
      source === null ? null : Float32Array.from({ length: frames }, (_, i) => source[start + i] ?? 0),
    )
    node.process(context(frames), buffers, outputs.map((output) => output.subarray(start, start + frames)))
  }
  return outputs
}

/** The gain a steady level settles at: the level's dB over the threshold through the gain computer. */
const steadyGain = (level: number, threshold: number, ratio: number, knee: number, makeup = 0): number => {
  const over = 20 * Math.log10(level) - threshold
  const reduction = reductionDb(over, 1 - 1 / ratio, knee)
  return 10 ** ((makeup - reduction) / 20)
}

describe('compressor', () => {
  const END = 47999 // the tail of a one-second run: even a slow attack has fully settled there

  it('passes a quiet sound through untouched', () => {
    const [out, gr] = run({ threshold: -10 }, constant(0.1, 48000))
    expect(out![END]).toBeCloseTo(0.1, 5)
    expect(gr![END]).toBe(0)
  })

  it('turns a loud sound down by the ratio: at 4:1, four dB over comes out one dB over', () => {
    const [out, gr] = run({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, constant(0.5, 48000))
    expect(out![END]).toBeCloseTo(0.5 * steadyGain(0.5, -20, 4, 0), 2)
    expect(gr![END]).toBeCloseTo(-20 * Math.log10(steadyGain(0.5, -20, 4, 0)), 1)
  })

  it('joins the knee to the hard slope with no jump: at the knee edge both agree', () => {
    const threshold = 20 * Math.log10(0.5) - 6 // a 0.5 level lands exactly on the edge of a 12 dB knee
    const hard = run({ threshold, ratio: 4, knee: 0, attack: 1 }, constant(0.5, 48000))[0]!
    const soft = run({ threshold, ratio: 4, knee: 12, attack: 1 }, constant(0.5, 48000))[0]!
    expect(soft[END]).toBeCloseTo(hard[END]!, 4)
  })

  it('a soft knee starts before the threshold: a sound at the threshold is already eased down a little', () => {
    const atThreshold = run({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, constant(0.1, 48000))[0]!
    const soft = run({ threshold: -20, ratio: 4, knee: 12, attack: 1 }, constant(0.1, 48000))
    expect(atThreshold[END]).toBeCloseTo(0.1, 5)
    expect(soft[1]![END]).toBeCloseTo(0.75 * 6 ** 2 / 24, 1) // the gain reduction the knee applies at the threshold
    expect(soft[0]![END]).toBeCloseTo(0.1 * 10 ** (-soft[1]![END]! / 20), 3)
  })

  it('far above the knee the curve has converged to the hard slope', () => {
    const hard = run({ threshold: -30, ratio: 4, knee: 0, attack: 1 }, constant(0.5, 48000))[0]!
    const soft = run({ threshold: -30, ratio: 4, knee: 12, attack: 1 }, constant(0.5, 48000))[0]!
    expect(soft[END]).toBeCloseTo(hard[END]!, 4)
  })

  it('a sidechain decides the ducking even when the input itself is quiet', () => {
    const [out] = run({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, constant(0.1, 48000), constant(0.5, 48000))
    expect(out![END]).toBeCloseTo(0.1 * steadyGain(0.5, -20, 4, 0), 2)
  })

  it('a connected but silent sidechain hears nothing to duck to, so nothing is compressed', () => {
    const [out, gr] = run({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, constant(0.5, 48000), constant(0, 48000))
    expect(out![END]).toBeCloseTo(0.5, 4)
    expect(gr![END]).toBe(0)
  })

  it('the mix blends the compressed sound with the dry one: 0 is dry, 1 fully compressed', () => {
    const dry = run({ threshold: -20, ratio: 4, knee: 0, attack: 1, mix: 0 }, constant(0.5, 48000))[0]!
    const half = run({ threshold: -20, ratio: 4, knee: 0, attack: 1, mix: 0.5 }, constant(0.5, 48000))[0]!
    const wet = run({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, constant(0.5, 48000))[0]!
    expect(dry[END]).toBeCloseTo(0.5, 5)
    expect(half[END]).toBeCloseTo((0.5 + wet[END]!) / 2, 3)
  })

  it('make-up gain lifts the compressed level back up', () => {
    const makeup = -20 * Math.log10(steadyGain(0.5, -20, 4, 0))
    const [out] = run({ threshold: -20, ratio: 4, knee: 0, attack: 1, makeup }, constant(0.5, 48000))
    expect(out![END]).toBeCloseTo(0.5, 2)
  })

  it('comes back up after the loud part stops: the gain returns to one within the release time', () => {
    const input = Float32Array.from([...constant(0.5, 48000), ...constant(0.1, 48000)])
    const [out, gr] = run({ threshold: -20, ratio: 4, knee: 0, attack: 1, release: 50 }, input)
    expect(out![95999]).toBeCloseTo(0.1, 3)
    expect(gr![95999]).toBeCloseTo(0, 1)
  })

  /** Runs the compressor over planar inputs of any width, block by block, in one instance of `channels`; returns Out's channels and GR. */
  const runWide = (params: Record<string, number>, input: readonly Float32Array[] | null, sidechain: readonly Float32Array[] | null, channels: number) => {
    const node = probeOf(requireNodeDefinition('compressor'), RATE, 0, channels)
    for (const [id, value] of Object.entries(params)) node.set(id, value)
    const length = (input ?? sidechain)![0]!.length
    const out = Array.from({ length: channels }, () => new Float32Array(length))
    const gr = new Float32Array(length)
    for (let start = 0; start < length; start += BLOCK) {
      const frames = Math.min(BLOCK, length - start)
      const slice = (source: readonly Float32Array[] | null) => source && source.map((channel) => channel.slice(start, start + frames))
      node.process(context(frames), [slice(input), slice(sidechain)], [out.map((channel) => channel.subarray(start, start + frames)), gr.subarray(start, start + frames)])
    }
    return { out, gr }
  }

  /** A sound that gets loud and quiet again, so the follower attacks and releases. */
  const burst = (length: number) => Float32Array.from({ length }, (_, i) => Math.sin(i / 7) * (0.05 + 0.9 * Math.abs(Math.sin(i / 3000))))
  const negated = (channel: Float32Array) => channel.map((v) => -v)
  const SETTINGS: Record<string, number>[] = [{ threshold: -24, ratio: 6, knee: 0, attack: 2, release: 60 }, { threshold: -30, ratio: 3, knee: 12, detector: 1, makeup: 4, mix: 0.8 }]

  it('compresses every channel with one gain, from the loudest channel (decision 8 of the I3a plan), and its GR is one channel', () => {
    expect(requireNodeDefinition('compressor').channels).toBe('layout')
    expect(requireNodeDefinition('compressor').outputs.find((port) => port.id === 'gr')?.channels).toBe(1)
    const { out, gr } = runWide({ threshold: -20, ratio: 4, knee: 0, attack: 1 }, [constant(0.5, 48000), constant(0.25, 48000)], null, 2)
    const gain = steadyGain(0.5, -20, 4, 0)
    expect(out[0]![END]).toBeCloseTo(0.5 * gain, 3)
    expect(out[1]![END]).toBeCloseTo(0.25 * gain, 3)
    // The same gain, bit for bit: the ratio of the two channels is the input's.
    for (const i of [0, 100, 4000, END]) expect(out[1]![i]! / out[0]![i]!).toBe(0.5)
    expect(gr[END]).toBeCloseTo(-20 * Math.log10(gain), 1)
  })

  it('two anti-phase channels are compressed as the one channel alone is: neither the input nor the sidechain cancels', () => {
    const x = burst(30000)
    for (const params of SETTINGS) {
      const alone = runWide(params, [x], null, 1)
      const both = runWide(params, [x, negated(x)], null, 2)
      expect(both.out[0]).toEqual(alone.out[0])
      expect(both.out[1]).toEqual(negated(alone.out[0]!))
      expect(both.gr).toEqual(alone.gr)
      const keyed = runWide(params, [constant(0.2, 30000)], [x], 1)
      const keyedBoth = runWide(params, [constant(0.2, 30000), constant(0.2, 30000)], [x, negated(x)], 2)
      expect(keyedBoth.out[0]).toEqual(keyed.out[0])
      expect(keyedBoth.out[1]).toEqual(keyed.out[0])
      expect(keyedBoth.gr).toEqual(keyed.gr)
    }
  })

  it('a hard-panned sound is compressed as the one channel alone is, not 6 dB low', () => {
    const x = burst(30000)
    const silence = new Float32Array(30000)
    for (const params of SETTINGS) {
      const alone = runWide(params, [x], null, 1)
      for (const [left, right, sounding] of [[x, silence, 0], [silence, x, 1]] as const) {
        const both = runWide(params, [left, right], null, 2)
        expect(both.out[sounding]).toEqual(alone.out[0])
        expect(both.out[1 - sounding]!.every((v) => v === 0)).toBe(true)
        expect(both.gr).toEqual(alone.gr)
      }
    }
  })

  it('a frame that is not a finite number in one channel counts as silence in the detector; the others still count', () => {
    const x = burst(4096)
    const poisoned = x.slice()
    for (let i = 0; i < 4096; i += 37) poisoned[i] = i % 2 === 0 ? Number.NaN : Number.POSITIVE_INFINITY
    const alone = runWide(SETTINGS[0]!, [x], null, 1)
    const both = runWide(SETTINGS[0]!, [x, x], [x, poisoned], 2)
    expect(both.gr).toEqual(alone.gr)
  })

  it('one channel through it is what the lifted, unlinked node gave, bit for bit (taken at ef1394b)', () => {
    // Every setting and both detectors, a sidechain, a frame that is not a finite number, Threshold under a buffer (read per frame)
    // and Attack under one (sampled per stretch): one hash of Out and GR, block by block.
    const compSettings: Record<string, number>[] = [{}, { threshold: -30, ratio: 8, attack: 1, release: 50, knee: 0, makeup: 6, mix: 0.7 }, { detector: 1, threshold: -24 }, { detector: 1, knee: 24, ratio: 20 }]
    const hash = createHash('sha256')
    for (let s = 0; s < compSettings.length * 2; s++) {
      const node = probeOf(requireNodeDefinition('compressor'), 48000)
      for (const [id, value] of Object.entries(compSettings[s % compSettings.length]!)) node.set(id, value)
      const rngIn = createRng(100 + s)
      const thresholdRamp = Float32Array.from({ length: BLOCK }, (_, i) => -40 + (30 * i) / BLOCK)
      const attackRamp = Float32Array.from({ length: BLOCK }, (_, i) => 0.5 + (40 * i) / BLOCK)
      for (let block = 0; block < 120; block++) {
        const level = 0.05 + 0.9 * Math.abs(Math.sin(block / 9))
        const input = Float32Array.from({ length: BLOCK }, () => (rngIn.next() * 2 - 1) * level)
        const side = s >= compSettings.length ? Float32Array.from({ length: BLOCK }, (_, i) => Math.sin((block * BLOCK + i) / 30) * (block % 20 < 10 ? 0.9 : 0.01)) : null
        if (block === 40) input[5] = Number.NaN
        ;(node.frame.buffers as Array<Float32Array | null>).splice(0, 1, block % 4 === 1 ? thresholdRamp : null)
        ;(node.frame.buffers as Array<Float32Array | null>).splice(2, 1, block % 6 === 2 ? attackRamp : null)
        const out = new Float32Array(BLOCK), gr = new Float32Array(BLOCK)
        node.process(context(BLOCK), [input, side], [out, gr])
        hash.update(new Uint8Array(out.buffer))
        hash.update(new Uint8Array(gr.buffer))
      }
    }
    expect(hash.digest('hex')).toBe('81ce881b0b19539e24061caf094c14ef9d1cf68f47609fde290c231b27e40324')
  })

  it('is silence for missing inputs, and never NaN', () => {
    const [out, gr] = run({}, null, null, 256)
    expect(out!.every((v) => v === 0)).toBe(true)
    expect(gr!.every((v) => v === 0)).toBe(true)
  })
})
