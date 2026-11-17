import { afterEach, describe, expect, it } from 'vitest'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, createRng } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { type PlanNode, compileGraphPlan, compileInstrumentPlan, setBlockModeDefault } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * Block mode bit for bit in whole graphs (ADR-0005 "Rates are decided by the executor, not by the wire"): the nodes whose
 * block-mode paths no reference render reaches (the LFO in every shape, the trigger switch, the selector, Random, the
 * envelope), rendered through `FxGraph` and `Instrument` with block mode on and off, every frame of the output identical. An
 * LFO's rate under a knob that a set ramps (I2 step 6) and under a curve; presses, reseeds and selections at block edges, which
 * a mixed run of lengths puts in the middle of the 128-frame grid; an instrument whose two voices steal, with global controls
 * and voice LFOs; at 44.1 and 48 kHz, in blocks of 128, 7, 1 and mixed lengths. `block-mode.test.ts` has the plan's rules
 * and the executor's cases; `dsp/nodes/block-mode.test.ts` each node alone.
 */

const RATES = [44100, 48000]
const LENGTHS: ReadonlyArray<readonly [string, readonly number[]]> = [
  ['128', [128]],
  ['7', [7]],
  ['1', [1]],
  ['mixed', [128, 13, 1, 97, 2, 64, 127, 3, 31, 128]],
]
const BLOCKS = 1200

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
let wires = 0
const wire = (from: string, to: string, depth?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id: `w${wires++}`, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(depth === undefined ? {} : { role: 'route' as const, depth }) }
}

const inBlockMode = (nodes: readonly PlanNode[]): string[] => nodes.filter((entry) => entry.blockMode).map((entry) => entry.id).sort()

afterEach(() => setBlockModeDefault(true))

/**
 * An insert graph: an LFO of each shape into a block-rate parameter (`l0`, `l2`, `l4` with their rate bound to the knob `kr`,
 * which is set and curved now and then; `l1`, `l3` with their own rate set and curved), a trigger switch into the pan, a
 * selector into the filter's mode, a Random (no roll) into the resonance, an envelope with no gate into the width, a Perlin
 * into the delay's feedback.
 */
const insertGraph = (): Patch => ({
  nodes: [
    node('in', 'trackIn'), node('f', 'filter', { cutoff: 1500 }), node('d', 'delay', { time: 0.03 }), node('p', 'pan'), node('w', 'width'), node('out', 'trackOut'),
    node('kr', 'control', { value: 5, min: 0.05, max: 30 }),
    ...[0, 1, 2, 3, 4].map((shape) => node(`l${shape}`, 'lfo', { shape, rate: 3 + shape * 4.7 })),
    node('sw', 'switch', { mode: 2, offValue: -0.5, onValue: 0.5, pulse: 0.0021 }), node('sel', 'selector', { count: 3 }), node('r', 'random', { min: 0.5, max: 4 }),
    node('e', 'envelope'), node('n', 'perlin', { rate: 23, octaves: 3 }),
  ],
  connections: [
    wire('in.out', 'f.in'), wire('f.out', 'd.in'), wire('d.out', 'p.in'), wire('p.out', 'w.in'), wire('w.out', 'out.in'),
    wire('kr.out', 'l0.param:rate'), wire('kr.out', 'l2.param:rate'), wire('kr.out', 'l4.param:rate'),
    wire('l0.out', 'p.param:pan'), wire('l1.out', 'w.param:width', 0.3), wire('l2.uni', 'd.param:mix'), wire('l3.out', 'f.param:gain', 0.4), wire('l4.out', 'f.param:keyTrack', 0.5),
    wire('sw.out', 'p.param:pan'), wire('sel.out', 'f.param:mode'), wire('r.out', 'f.param:resonance'), wire('e.out', 'w.param:width', 0.2), wire('n.uni', 'd.param:feedback'),
  ],
})

const MODULATORS = ['e', 'kr', 'l0', 'l1', 'l2', 'l3', 'l4', 'n', 'r', 'sel', 'sw']

const renderInsert = (on: boolean, sampleRate: number, lengths: readonly number[]): Float32Array => {
  setBlockModeDefault(on)
  const graph = fxGraphFromPatch(insertGraph(), sampleRate, new SampleBank(), 120, createNonFiniteCount())
  setBlockModeDefault(true)
  const draw = createRng(0x77).next
  const input = new Float32Array(MAX_BLOCK_FRAMES)
  const curve = new Float64Array(MAX_BLOCK_FRAMES)
  const total = lengths.reduce((sum, frames) => sum + frames, 0) * Math.ceil(BLOCKS / lengths.length)
  const out = new Float32Array(total * 2)
  let at = 0
  for (let b = 0; b < BLOCKS; b++) {
    const frames = lengths[b % lengths.length] as number
    for (let i = 0; i < frames; i++) input[i] = Math.sin((at + i) * 0.03) * 0.5
    graph.clearAutomation()
    const roll = draw()
    if (roll < 0.06) graph.setParam('kr', 'value', 0.1 + draw() * 25)
    else if (roll < 0.1) {
      graph.setParam('sw', 'on', 1)
      graph.setParam('sw', 'on', 0)
    } else if (roll < 0.12) graph.setParam('sel', 'index', Math.floor(draw() * 3))
    else if (roll < 0.13) graph.setParam('r', 'seed', Math.floor(draw() * 50))
    else if (roll < 0.15) graph.setParam(draw() < 0.5 ? 'l1' : 'l3', 'rate', 0.1 + draw() * 20)
    else if (roll < 0.16) graph.setTempo(60 + draw() * 120)
    const curved = draw()
    if (curved < 0.1) {
      const from = 0.1 + draw() * 20
      const to = 0.1 + draw() * 20
      for (let i = 0; i < frames; i++) curve[i] = from + ((to - from) * i) / frames
      graph.setAutomationCurve(curved < 0.05 ? 'kr' : 'l1', curved < 0.05 ? 'value' : 'rate', curve.subarray(0, frames))
    }
    const [left, right] = graph.process([input], frames) as [Float32Array, Float32Array]
    for (let i = 0; i < frames; i++) {
      out[2 * (at + i)] = left[i] as number
      out[2 * (at + i) + 1] = right[i] as number
    }
    at += frames
  }
  return out.subarray(0, 2 * at)
}

/**
 * An instrument of two voices (so notes steal): voice LFOs of each shape into the filter's block-rate parameters and the
 * envelope's sustain, their rates bound to the global knob `kr`; a global trigger switch into the envelope's decay, a global
 * selector into the filter's mode, a global Random into the resonance.
 */
const voicePatch = (): Patch => ({
  nodes: [
    node('note', 'note'), node('o', 'oscillator', { waveform: 1 }), node('env', 'envelope', { attack: 0.002, release: 0.03 }), node('g', 'gain', { gain: 0.5 }), node('f', 'filter', { cutoff: 900 }), node('out', 'output'),
    node('kr', 'control', { value: 5, min: 0.05, max: 30 }), ...[0, 1, 2, 3, 4].map((shape) => node(`v${shape}`, 'lfo', { shape, rate: 2 + shape * 5.3 })),
    node('sw', 'switch', { mode: 2, offValue: 0.02, onValue: 0.3, pulse: 0.004 }), node('sel', 'selector', { count: 3 }), node('r', 'random', { min: 0.5, max: 6 }),
  ],
  connections: [
    wire('note.pitch', 'o.param:pitch'), wire('note.gate', 'env.gate'), wire('o.out', 'g.in'), wire('env.out', 'g.cv'), wire('g.out', 'f.in'), wire('f.out', 'out.in'),
    ...[0, 1, 2, 3, 4].map((shape) => wire('kr.out', `v${shape}.param:rate`)),
    wire('v0.out', 'f.param:resonance', 0.3), wire('v1.uni', 'f.param:keyTrack'), wire('v2.out', 'f.param:gain', 0.4), wire('v3.uni', 'env.param:sustain'), wire('v4.out', 'f.param:resonance', 0.2),
    wire('sw.out', 'env.param:decay'), wire('sel.out', 'f.param:mode'), wire('r.out', 'f.param:resonance'),
  ],
})

const renderInstrument = (on: boolean, sampleRate: number, lengths: readonly number[]): number[] => {
  setBlockModeDefault(on)
  const instrument = instrumentFromPatch(voicePatch(), sampleRate, 2, new SampleBank(), 120, undefined, createNonFiniteCount())
  setBlockModeDefault(true)
  const draw = createRng(0x5eed).next
  const out: number[] = []
  for (let b = 0; b < BLOCKS; b++) {
    const frames = lengths[b % lengths.length] as number
    const roll = draw()
    if (roll < 0.1) instrument.noteOn(40 + Math.floor(draw() * 40), 0.9)
    else if (roll < 0.13) instrument.noteOff(40 + Math.floor(draw() * 40))
    else if (roll < 0.18) instrument.setParam('kr', 'value', 0.1 + draw() * 29)
    else if (roll < 0.21) instrument.setParam('sel', 'index', Math.floor(draw() * 3))
    else if (roll < 0.25) {
      instrument.setParam('sw', 'on', 1)
      instrument.setParam('sw', 'on', 0)
    } else if (roll < 0.26) instrument.setParam('r', 'seed', Math.floor(draw() * 50))
    else if (roll < 0.27) instrument.setTempo(70 + draw() * 100)
    const block = instrument.render(frames)[0]!
    for (let i = 0; i < frames; i++) out.push(block[i] as number)
  }
  return out
}

/** The frames that differ, and the loudest frame of the reference. */
const compare = (a: ArrayLike<number>, z: ArrayLike<number>) => {
  let differing = 0
  let peak = 0
  for (let i = 0; i < z.length; i++) {
    if (!Object.is(a[i], z[i])) differing++
    peak = Math.max(peak, Math.abs(z[i] as number))
  }
  return { differing, peak, length: a.length === z.length }
}

describe('block mode bit for bit in whole graphs', () => {
  it('plans every modulator of the insert graph and the instrument in block mode', () => {
    expect(inBlockMode(compileGraphPlan(insertGraph(), { sampleRate: 48000 }).stage.nodes)).toEqual(MODULATORS)
    const plan = compileInstrumentPlan(voicePatch(), { sampleRate: 48000 })
    expect(inBlockMode(plan.global.nodes)).toEqual(['kr', 'r', 'sel', 'sw'])
    expect(inBlockMode(plan.voice.nodes)).toEqual(['v0', 'v1', 'v2', 'v3', 'v4'])
  })

  for (const sampleRate of RATES) {
    for (const [name, lengths] of LENGTHS) {
      it(`an insert graph at ${sampleRate} Hz, blocks of ${name}`, () => {
        const result = compare(renderInsert(true, sampleRate, lengths), renderInsert(false, sampleRate, lengths))
        expect(result).toEqual({ differing: 0, peak: result.peak, length: true })
        expect(result.peak).toBeGreaterThan(0.05)
      })
      it(`an instrument whose voices steal at ${sampleRate} Hz, blocks of ${name}`, () => {
        const result = compare(renderInstrument(true, sampleRate, lengths), renderInstrument(false, sampleRate, lengths))
        expect(result).toEqual({ differing: 0, peak: result.peak, length: true })
        expect(result.peak).toBeGreaterThan(0.01)
      })
    }
  }
})
