import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, requireNodeDefinition } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { createNonFiniteCount } from './sanitize'

/*
 * O1's zipper test (I2 exit criteria): a slow sweep of a parameter leaves no energy at the block rate's multiples
 * (48000 / 128 = 375 Hz) above −80 dBFS: through the block ramp on a block-rate parameter, and per frame on an audio-rate one.
 * Where the output is the parameter itself, frame by frame (a constant, a gain on a constant 1), the same sweep held for each
 * block, as a socket was read before the ramps, is measured too, to show the test hears a zipper. On the filter's cutoff the
 * output is a constant 1 through a lowpass: what each new design leaves in it.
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

/** The level of `frequency` in the signal, in dBFS of a sine's amplitude: a Hann-windowed Goertzel over the whole render. */
const levelAt = (signal: Float32Array, frequency: number): number => {
  const w = (2 * Math.PI * frequency) / RATE
  let re = 0
  let im = 0
  let sum = 0
  for (let n = 0; n < signal.length; n++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (signal.length - 1))
    re += signal[n]! * window * Math.cos(w * n)
    im -= signal[n]! * window * Math.sin(w * n)
    sum += window
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / sum + 1e-30)
}

/**
 * The loudest level near the block rate's first ten multiples: a sweep at f stepped once per block has its images at
 * k × 375 ± f (here 0.5 Hz), so each multiple is searched 1 Hz either side, in halves of the render's 0.25 Hz resolution.
 */
const zipper = (signal: Float32Array): number => {
  let loudest = -Infinity
  for (let k = 1; k <= 10; k++) for (let d = -1; d <= 1; d += 0.125) loudest = Math.max(loudest, levelAt(signal, BLOCK_RATE * k + d))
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
  })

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

/**
 * Levels at every multiple of 375 Hz up to the Nyquist frequency (k = 1 to 63), each the loudest within 1 Hz of it in steps
 * of 0.125 Hz, as `zipper` searches the first ten: Goertzel's recurrence over the Hann-windowed render, worked out once.
 */
const multiples = (signal: Float32Array): number[] => {
  const windowed = new Float64Array(signal.length)
  let sum = 0
  for (let n = 0; n < signal.length; n++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (signal.length - 1))
    windowed[n] = signal[n]! * window
    sum += window
  }
  const at = (frequency: number): number => {
    const w = (2 * Math.PI * frequency) / RATE
    const c = 2 * Math.cos(w)
    let s1 = 0
    let s2 = 0
    for (let n = 0; n < windowed.length; n++) {
      const s0 = windowed[n]! + c * s1 - s2
      s2 = s1
      s1 = s0
    }
    return 20 * Math.log10((2 * Math.hypot(s1 - s2 * Math.cos(w), s2 * Math.sin(w))) / sum + 1e-30)
  }
  return Array.from({ length: 63 }, (_, index) => {
    let loudest = -Infinity
    for (let d = -1; d <= 1; d += 0.125) loudest = Math.max(loudest, at(BLOCK_RATE * (index + 1) + d))
    return loudest
  })
}

/** The multiples of 375 Hz that are also multiples of 3000 Hz, the rate at which the filter takes a new design under a buffer (every 16 frames). */
const STRETCH_MULTIPLE = 8

describe('a route on the filter’s cutoff, audio rate (O1’s slow cutoff sweep)', () => {
  /** A constant 1 through the 12 dB lowpass at 1 kHz (Q 0.707), whose cutoff a 0.5 Hz LFO sweeps by ±`depth` of the knob’s ten octaves. */
  const swept = (depth: number): Patch => ({
    nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('l', 'lfo', { rate: 0.5 }), node('f', 'filter', { cutoff: 1000 }), node('out', 'trackOut')],
    connections: [wire('a', 'one.out', 'f.in'), wire('o', 'f.out', 'out.in'), wire('r', 'l.out', 'f.param:cutoff', { depth })],
  })

  /**
   * The filter alone on a constant 1, its cutoff the formula of the same sweep worked out here in doubles (`Math.sin`, `**`):
   * per frame as a buffer (`perFrame`), or as the value at each block's first frame with no buffer, as before the ramps.
   */
  const direct = (depth: number, perFrame: boolean): Float32Array => {
    const filter = requireNodeDefinition('filter')
    const dsp = filter.create({ sampleRate: RATE, structural: new Float64Array(filter.params.length), channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 })
    const values = Float64Array.from(filter.params, (spec) => spec.default)
    values[1] = 1000
    const buffers: Array<Float32Array | null> = filter.params.map(() => null)
    const frame = { values, buffers, latched: new Uint16Array(filter.params.length) }
    const one = new Float32Array(FRAMES).fill(1)
    const block = new Float32Array(FRAMES)
    const cutoffs = new Float32Array(FRAMES)
    const position = Math.log(1000 / 20) / Math.log(20000 / 20)
    const cutoffAt = (n: number) => 20 * 1000 ** Math.min(1, Math.max(0, position + depth * Math.sin((2 * Math.PI * 0.5 * n) / RATE)))
    const out = new Float32Array(BLOCKS * FRAMES)
    const context = { frames: FRAMES, sampleRate: RATE, hop: 1, tempo: 120, samples: new SampleBank() }
    for (let b = 0; b < BLOCKS; b++) {
      if (perFrame) {
        for (let i = 0; i < FRAMES; i++) cutoffs[i] = cutoffAt(b * FRAMES + i)
        buffers[1] = cutoffs
      } else values[1] = cutoffAt(b * FRAMES)
      dsp.process(context, { inputs: [[one], null], outputs: [[block]], read: Uint8Array.of(1) }, frame)
      if (perFrame) values[1] = cutoffs[FRAMES - 1]!
      out.set(block, b * FRAMES)
    }
    return out
  }

  it('leaves nothing at the block rate: below −80 dBFS at every multiple of 375 Hz to the Nyquist frequency but those of 3000 Hz, at ±2 and ±4 octaves; held per block, far above it', () => {
    for (const depth of [0.2, 0.4]) {
      const levels = multiples(render(swept(depth)))
      const blockOnly = levels.filter((_, index) => (index + 1) % STRETCH_MULTIPLE !== 0)
      expect(Math.max(...blockOnly), `±${depth * 10} octaves`).toBeLessThan(-80)
    }
    const held = multiples(direct(0.2, false)).filter((_, index) => (index + 1) % STRETCH_MULTIPLE !== 0)
    expect(Math.max(...held)).toBeGreaterThan(-70)
  }, 60_000)

  it('the multiples of 3000 Hz are the filter’s own design every 16 frames (ADR-0005 rule 3), not the evaluation: the filter fed the sweep per frame gives the same lines', () => {
    for (const depth of [0.2, 0.4]) {
      const routed = multiples(render(swept(depth))).filter((_, index) => (index + 1) % STRETCH_MULTIPLE === 0)
      const fed = multiples(direct(depth, true)).filter((_, index) => (index + 1) % STRETCH_MULTIPLE === 0)
      for (let k = 0; k < routed.length; k++) expect(Math.abs(routed[k]! - fed[k]!), `±${depth * 10} octaves, ${3000 * (k + 1)} Hz: ${routed[k]} against ${fed[k]}`).toBeLessThan(0.5)
    }
  }, 60_000)
})
