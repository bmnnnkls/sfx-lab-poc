import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import { createNonFiniteCount } from './sanitize'

/*
 * O1's zipper test on a block-rate parameter (I2 exit criteria): a slow sweep of a parameter through the block ramp leaves no
 * energy at the block rate's multiples (48000 / 128 = 375 Hz) above −80 dBFS. The parameter is a gain on a constant 1, so the
 * output is the parameter itself, frame by frame; the same sweep held for each block, as a socket was read before the ramps,
 * is measured too, to show the test hears a zipper.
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
  const graph = new FxGraph(patch, RATE, new SampleBank(), undefined, createNonFiniteCount())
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
    const ramped = render(sweep([wire('b', 'l.uni', 'g.param:gain')]))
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

  it('a route: below −80 dBFS at every multiple of 375 Hz', () => {
    const ramped = render(sweep([wire('r', 'l.out', 'g.param:gain', { depth: 0.4 })]))
    expect(swing(ramped)).toBeGreaterThan(1)
    expect(zipper(ramped)).toBeLessThan(-80)
  })
})
