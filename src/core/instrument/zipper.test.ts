import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, requireNodeDefinition } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { createNonFiniteCount } from './sanitize'
import { levelAt, levelsAtMultiples } from '../../../tests/harness/quality'

/*
 * O1's zipper test (I2 exit criteria): a slow sweep of a parameter leaves no energy at the block rate's multiples
 * (48000 / 128 = 375 Hz) above −80 dBFS: through the block ramp on a block-rate parameter, and per frame on an audio-rate one.
 * Where the output is the parameter itself, frame by frame (a constant, a gain on a constant 1), the same sweep held for each
 * block, as a socket was read before the ramps, is measured too, to show the test hears a zipper. On the filter's cutoff the
 * output is a constant 1 through a lowpass, and a 1125 Hz tone through it: since I5 a constant through the trapezoidal filter is the
 * same 1 whatever its cutoff (its state at rest is the input), so the tone, whose sidebands a stepped cutoff would put on the multiples
 * of 375 Hz, is what can hear one.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES
const BLOCKS = 1500 // 4 s
const BLOCK_RATE = RATE / FRAMES

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const wire = (id: string, from: string, to: string, route?: { readonly depth: number }): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(route ? { role: 'route' as const, ...route } : {}) }
}

/** The swing of a signal, its largest value less its smallest. */
const swing = (signal: Float32Array): number => signal.reduce((most, value) => Math.max(most, value), -Infinity) - signal.reduce((least, value) => Math.min(least, value), Infinity)

const render = (patch: Patch): Float32Array => {
  const graph = fxGraphFromPatch(patch, RATE, new SampleBank(), undefined, createNonFiniteCount())
  const silence = new Float32Array(FRAMES)
  const out = new Float32Array(BLOCKS * FRAMES)
  for (let block = 0; block < BLOCKS; block++) out.set(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES), block * FRAMES)
  return out
}

/**
 * The loudest level near the block rate's first ten multiples: a sweep at f stepped once per block has its images at
 * k × 375 ± f (here 0.5 Hz), so each multiple is searched 1 Hz either side, in halves of the render's 0.25 Hz resolution.
 */
const zipper = (signal: Float32Array): number => {
  let loudest = -Infinity
  for (let k = 1; k <= 10; k++) for (let d = -1; d <= 1; d += 0.125) loudest = Math.max(loudest, levelAt(signal, RATE, BLOCK_RATE * k + d))
  return loudest
}

/** A constant 1 through a gain whose `gain` a 0.5 Hz LFO moves, bound or routed. */
const sweep = (wires: PatchConnection[]): Patch => ({
  nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('l', 'lfo', { rate: 0.5 }), node('g', 'gain', { gain: 1 }), node('out', 'trackOut')],
  connections: [wire('a', 'one.out', 'g.in'), wire('o', 'g.out', 'out.in'), ...wires],
})

describe('the block ramp leaves no zipper on a slow sweep of a block-rate parameter', () => {
  it('a binding: below −80 dBFS at every multiple of 375 Hz, where the sweep held per block is far above it', () => {
    // A constant's value (block rate) is its output, frame by frame.
    const ramped = render({ nodes: [node('l', 'lfo', { rate: 0.5 }), node('c', 'constant'), node('out', 'trackOut')], connections: [wire('b', 'l.uni', 'c.param:value'), wire('o', 'c.out', 'out.in')] })
    expect(requireNodeDefinition('constant').params.find((spec) => spec.id === 'value')!.rate ?? 'block').toBe('block')
    expect(swing(ramped)).toBeGreaterThan(0.9) // it sweeps
    expect(zipper(ramped)).toBeLessThan(-80)
    // The LFO itself, held at the first frame of each block: what a socket did before the ramps.
    const lfo = render({ nodes: [node('l', 'lfo', { rate: 0.5 }), node('out', 'trackOut')], connections: [wire('o', 'l.uni', 'out.in')] })
    const held = lfo.map((_, i) => lfo[i - (i % FRAMES)]!)
    expect(zipper(held)).toBeGreaterThan(-70)
  }, 60_000)

  it('a route on a pan, whose 0.01 step is the knob’s resolution and is not snapped: below −80 dBFS at every multiple of 375 Hz', () => {
    const patch: Patch = {
      nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('l', 'lfo', { rate: 0.5 }), node('p', 'pan'), node('out', 'trackOut')],
      connections: [wire('a', 'one.out', 'p.in'), wire('o', 'p.out', 'out.in'), wire('r', 'l.out', 'p.param:pan', { depth: 0.4 })],
    }
    const left = render(patch)
    expect(swing(left)).toBeGreaterThan(0.5)
    expect(zipper(left)).toBeLessThan(-80)
  })

})

describe('an audio-rate parameter leaves none either: the gain, the formula at every frame', () => {
  it('a binding (the source’s own buffer): below −80 dBFS at every multiple of 375 Hz', () => {
    const swept = render(sweep([wire('b', 'l.uni', 'g.param:gain')]))
    expect(swing(swept)).toBeGreaterThan(0.9)
    expect(zipper(swept)).toBeLessThan(-80)
  })

  it('a route: below −80 dBFS at every multiple of 375 Hz', () => {
    const swept = render(sweep([wire('r', 'l.out', 'g.param:gain', { depth: 0.4 })]))
    expect(swing(swept)).toBeGreaterThan(1)
    expect(zipper(swept)).toBeLessThan(-80)
  })
})

/** Levels at every multiple of 375 Hz up to the Nyquist frequency (k = 1 to 63): `levelsAtMultiples`, the loudest within 1 Hz of each. */
const multiples = (signal: Float32Array): number[] => levelsAtMultiples(signal, RATE, BLOCK_RATE, 63)

/** The tone the filter's sweep is heard on: the third multiple of the block rate, so a stepped cutoff's sidebands land on the others. */
const TONE_HZ = 3 * BLOCK_RATE
const TONE_MULTIPLE = 3

/** The levels of `levelsAtMultiples` but at the tone's own multiple. */
const besideTone = (levels: readonly number[]): number[] => levels.filter((_, index) => index + 1 !== TONE_MULTIPLE)

describe('a route on the filter’s cutoff, audio rate (O1’s slow cutoff sweep)', () => {
  /**
   * A constant 1 (`dc`) or a 1125 Hz sine (`tone`, the oscillator's) through the 12 dB lowpass at 1 kHz (`res` at its default, Q 0.71),
   * whose cutoff a 0.5 Hz LFO sweeps by ±`depth` of the knob's ten octaves.
   */
  const swept = (depth: number, input: 'dc' | 'tone'): Patch => ({
    nodes: [input === 'dc' ? node('one', 'control', { value: 1, min: 0, max: 1 }) : node('one', 'oscillator', { pitch: 69 + 12 * Math.log2(TONE_HZ / 440) }), node('l', 'lfo', { rate: 0.5 }), node('f', 'filter', { cutoff: 1000 }), node('out', 'trackOut')],
    connections: [wire('a', 'one.out', 'f.in'), wire('o', 'f.out', 'out.in'), wire('r', 'l.out', 'f.param:cutoff', { depth })],
  })

  /**
   * The filter alone on the same input (the tone computed here), its cutoff the formula of the same sweep worked out here in doubles
   * (`Math.sin`, `**`): per frame as a buffer (`perFrame`), or as the value at each block's first frame with no buffer, as before the ramps.
   */
  const direct = (depth: number, perFrame: boolean, input: 'dc' | 'tone'): Float32Array => {
    const filter = requireNodeDefinition('filter')
    const dsp = filter.create({ sampleRate: RATE, structural: new Float64Array(filter.params.length), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 })
    const values = Float64Array.from(filter.params, (spec) => spec.default)
    values[1] = 1000
    const buffers: Array<Float32Array | null> = filter.params.map(() => null)
    const frame = { values, buffers, latched: new Uint16Array(filter.params.length) }
    const source = new Float32Array(FRAMES)
    const block = new Float32Array(FRAMES)
    const cutoffs = new Float32Array(FRAMES)
    const position = Math.log(1000 / 20) / Math.log(20000 / 20)
    const cutoffAt = (n: number) => 20 * 1000 ** Math.min(1, Math.max(0, position + depth * Math.sin((2 * Math.PI * 0.5 * n) / RATE)))
    const out = new Float32Array(BLOCKS * FRAMES)
    const context = { frames: FRAMES, sampleRate: RATE, hop: 1, tempo: 120, samples: new SampleBank() }
    for (let b = 0; b < BLOCKS; b++) {
      for (let i = 0; i < FRAMES; i++) source[i] = input === 'dc' ? 1 : Math.sin((2 * Math.PI * TONE_HZ * (b * FRAMES + i)) / RATE)
      if (perFrame) {
        for (let i = 0; i < FRAMES; i++) cutoffs[i] = cutoffAt(b * FRAMES + i)
        buffers[1] = cutoffs
      } else values[1] = cutoffAt(b * FRAMES)
      dsp.process(context, { inputs: [[source], null], outputs: [[block]], read: Uint8Array.of(1) }, frame)
      if (perFrame) values[1] = cutoffs[FRAMES - 1]!
      out.set(block, b * FRAMES)
    }
    return out
  }

  it('leaves nothing at the block rate: below −80 dBFS at every multiple of 375 Hz to the Nyquist frequency, those of 3000 Hz included, at ±2 and ±4 octaves, on a constant and beside a tone; held per block, far above it', () => {
    for (const depth of [0.2, 0.4]) {
      expect(Math.max(...multiples(render(swept(depth, 'dc')))), `±${depth * 10} octaves, a constant`).toBeLessThan(-80)
      expect(Math.max(...besideTone(multiples(render(swept(depth, 'tone'))))), `±${depth * 10} octaves, the tone`).toBeLessThan(-80)
    }
    // The tone shows the zipper the stepped cutoff makes, where a constant can no longer (it was above −70 dBFS on the constant too
    // through the direct-form biquad before I5).
    expect(Math.max(...besideTone(multiples(direct(0.2, false, 'tone'))))).toBeGreaterThan(-70)
  }, 120_000)

  it('the filter fed the sweep per frame directly is as clean as the route: no line at 3000 Hz, the rate of the 16-frame stretches it took a design at until I5', () => {
    for (const depth of [0.2, 0.4]) {
      expect(Math.max(...multiples(direct(depth, true, 'dc'))), `±${depth * 10} octaves, a constant`).toBeLessThan(-80)
      expect(Math.max(...besideTone(multiples(direct(depth, true, 'tone')))), `±${depth * 10} octaves, the tone`).toBeLessThan(-80)
    }
  }, 120_000)
})
