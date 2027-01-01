import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, scaleTable } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { type RunningNode, type RunningStage, instantiateStage, restartStage, runStage, stageContext } from './executor'
import { FxGraph } from './fx-graph'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { BufferPool } from './pool'
import { createNonFiniteCount } from './sanitize'
import { LinearRamp, RAMP_HELD, smoothingFrames } from './smoothing'

/*
 * Smoothing (ADR-0004 "Rates and smoothing" rule 4, I2 step 6): a value set from outside ramps linearly from where it is to the
 * new one over the parameter's `smoothMs` (10 ms, 480 frames at 48 kHz), counted in frames across blocks and written once per
 * block for every voice (`Automation`, `smoothing.ts`); enums, switches, stepped counts and latched parameters jump; a set under
 * a curve or a binding only stores; nothing ramps in a graph's first block; a route's depth set by command ramps its
 * contribution at block rate as at audio rate.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES
/** 10 ms at 48 kHz. */
const RAMP = 480

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const wire = (id: string, from: string, to: string, route?: { readonly depth: number; readonly polarity?: 'unipolar' | 'bipolar' }): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(route ? { role: 'route' as const, ...route } : {}) }
}

/**
 * An insert graph's stage and its `Automation`, run as `FxGraph.process` runs them (the ramps first, then the stage), with its
 * `Track in` (`k`, when the patch has one) fed `source`. `frames(id, p, blocks)` collects a parameter's frames over blocks: its
 * buffer, or its value repeated while it has none.
 */
const graphOf = (patch: Patch) => {
  const plan = compileGraphPlan(patch, { sampleRate: RATE })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  let source: Float32Array = new Float32Array(FRAMES)
  const block = (frames = FRAMES): void => {
    stage.context.frames = frames
    stage.context.input = [source]
    automation.run(frames)
    runStage(stage)
  }
  const nodeOf = (id: string): RunningNode => stage.byId.get(id)!
  /** One block, and the parameter's frames in it (its buffer, else its value at the block's start). */
  const take = (id: string, param: number, frames = FRAMES): number[] => {
    block(frames)
    const target = nodeOf(id)
    const buffer = target.buffers[param]
    const start = target.values[param]!
    return Array.from({ length: frames }, (_, i) => (buffer ? buffer[i]! : start))
  }
  const takeBlocks = (id: string, param: number, blocks: number, frames = FRAMES): number[] => Array.from({ length: blocks }, () => take(id, param, frames)).flat()
  return { stage, automation, block, nodeOf, take, takeBlocks, feed: (signal: Float32Array) => (source = signal) }
}

/** The largest difference between neighbouring frames, and the first frame against `before`. */
const largestStep = (before: number, frames: readonly number[]): number => {
  let largest = Math.abs(frames[0]! - before)
  for (let i = 1; i < frames.length; i++) largest = Math.max(largest, Math.abs(frames[i]! - frames[i - 1]!))
  return largest
}

describe('the ramp', () => {
  it('is 480 frames at 48 kHz for 10 ms, and none for 0 ms', () => {
    expect([smoothingFrames(10, 48000), smoothingFrames(10, 44100), smoothingFrames(0, 48000)]).toEqual([480, 441, 0])
  })

  it('reaches the value bit for bit at its last frame, and a set during it starts from where it is', () => {
    const io = Float64Array.of(0)
    const ramp = new LinearRamp(10, io, 0)
    io[0] = 1
    ramp.set(io, 0, true)
    const lane = new Float64Array(4)
    expect(ramp.fill64(lane, 4)).toBe(true)
    expect(Array.from(lane)).toEqual([1, 2, 3, 4].map((k) => k / 10))
    io[0] = -0.6
    ramp.set(io, 0, true) // from 0.4, a new 10 frames
    const rest = new Float64Array(12)
    expect(ramp.fill64(rest, 12)).toBe(true)
    expect(rest[0]).toBeCloseTo(0.4 - 0.1, 12)
    expect(rest[9]).toBe(-0.6)
    expect(rest[11]).toBe(-0.6)
    expect(ramp.fill64(rest, 12)).toBe(false) // over: the value holds
    expect(ramp.active).toBe(false)
    expect(ramp.state[RAMP_HELD]).toBe(-0.6)
  })
})

describe('on the knob’s scale', () => {
  it('a ramp on a logarithmic knob moves by equal intervals, and reaches the value bit for bit; peeking does not move it on', () => {
    const io = Float64Array.of(8000)
    const ramp = new LinearRamp(10, io, 0, scaleTable('log', 20, 20000, 0))
    io[0] = 200
    ramp.set(io, 0, true)
    const ahead = new Float64Array(10)
    ramp.peek64(ahead, 0, 0, 10)
    const lane = new Float64Array(10)
    expect(ramp.fill64(lane, 10)).toBe(true)
    expect(Array.from(lane)).toEqual(Array.from(ahead))
    for (let k = 1; k <= 10; k++) expect(lane[k - 1]! / (8000 * (200 / 8000) ** (k / 10)) - 1, `frame ${k}`).toBeLessThan(1e-8)
    expect(lane[9]).toBe(200)
  })

  it('an end off the knob’s range moves from or to the knob’s end, and the ends are the values themselves', () => {
    const io = Float64Array.of(10)
    const ramp = new LinearRamp(4, io, 0, scaleTable('log', 20, 20000, 0))
    io[0] = 30
    ramp.set(io, 0, true)
    const lane = new Float64Array(4)
    ramp.fill64(lane, 4)
    for (let k = 1; k < 4; k++) expect(Math.abs(lane[k - 1]! / (20 * (30 / 20) ** (k / 4)) - 1), `frame ${k}`).toBeLessThan(1e-8)
    expect(lane[3]).toBe(30)
  })

  it('a cutoff set from 8000 to 10 Hz, below the knob, glides geometrically down to the knob’s bottom and ends on 10', () => {
    const graph = graphOf({ nodes: [node('k', 'trackIn'), node('f', 'filter', { cutoff: 8000 }), node('out', 'trackOut')], connections: [wire('a', 'k.out', 'f.in'), wire('o', 'f.out', 'out.in')] })
    graph.block()
    graph.automation.setParam('f', 'cutoff', 10)
    const glide = graph.takeBlocks('f', 1, 4)
    for (let k = 1; k < RAMP; k++) expect(Math.abs(glide[k - 1]! / (8000 * (20 / 8000) ** (k / RAMP)) - 1), `frame ${k}`).toBeLessThan(1e-6)
    expect(glide[RAMP - 1]).toBe(10)
  })

  it('a log control resting at its top after a curve (a float32 a hair above it) glides down at constant cents per frame', () => {
    const graph = graphOf({ nodes: [node('c', 'control', { value: 0.1, min: 0.003, max: 0.3, curve: 1 }), node('out', 'trackOut')], connections: [wire('o', 'c.out', 'out.in')] })
    graph.block()
    graph.automation.set('c', 'value', new Float64Array(FRAMES).fill(0.3))
    graph.block()
    graph.automation.clear()
    expect(Math.fround(0.3)).toBeGreaterThan(0.3)
    graph.automation.setParam('c', 'value', 0.003)
    const glide = graph.takeBlocks('c', 0, 4)
    const cents = (a: number, b: number) => 1200 * Math.log2(b / a)
    const step = cents(0.3, 0.003) / RAMP
    for (let k = 2; k < RAMP; k++) expect(cents(glide[k - 2]!, glide[k - 1]!), `frame ${k}`).toBeCloseTo(step, 2)
  })

  it('a lane handing its value back waits for its frame, then ramps from where the lane left it', () => {
    const io = Float64Array.of(0)
    const ramp = new LinearRamp(4, io, 0)
    ramp.handBack(Float64Array.of(1, 0.2, 3), true)
    const lane = new Float64Array(8)
    ramp.peek64(lane, 0, 0, 8)
    expect(Array.from(lane)).toEqual([1, 1, 1, 1 - 0.8 / 4, 1 - (0.8 * 2) / 4, 1 - (0.8 * 3) / 4, 0.2, 0.2])
  })

  it('a cutoff set from 8000 to 200 Hz glides geometrically, within 1e-6 of the logarithmic line', () => {
    const graph = graphOf({ nodes: [node('k', 'trackIn'), node('f', 'filter', { cutoff: 8000 }), node('out', 'trackOut')], connections: [wire('a', 'k.out', 'f.in'), wire('o', 'f.out', 'out.in')] })
    graph.block()
    graph.automation.setParam('f', 'cutoff', 200)
    const glide = graph.takeBlocks('f', 1, 5)
    for (let k = 1; k <= 5 * FRAMES; k++) {
      const line = 8000 * (200 / 8000) ** (Math.min(k, RAMP) / RAMP)
      expect(Math.abs(glide[k - 1]! / line - 1), `frame ${k}`).toBeLessThan(1e-6)
    }
  })

  it('a routed cutoff’s base glides geometrically too, the route adding on top', () => {
    const graph = graphOf({
      nodes: [node('k', 'trackIn'), node('f', 'filter', { cutoff: 4000 }), node('out', 'trackOut')],
      connections: [wire('r', 'k.out', 'f.param:cutoff', { depth: 0.1, polarity: 'bipolar' }), wire('a', 'k.out', 'f.in'), wire('o', 'f.out', 'out.in')],
    })
    graph.feed(new Float32Array(FRAMES).fill(1))
    graph.block()
    graph.block()
    graph.automation.setParam('f', 'cutoff', 250)
    const glide = graph.takeBlocks('f', 1, 4)
    // A tenth of a knob of three decades is 0.3 decade: the base's line times 10^0.3.
    for (let k = 1; k <= RAMP; k++) {
      const line = 4000 * (250 / 4000) ** (k / RAMP) * 10 ** (0.1 * Math.log10(1000))
      expect(Math.abs(glide[k - 1]! / line - 1), `frame ${k}`).toBeLessThan(1e-6)
    }
  })
})

describe('a control’s value ramps on the instance’s own knob', () => {
  /** A control 20..20000 with `curve` (an index of linear, log, exp) bound to a filter's cutoff. */
  const panel = (curve: number): Patch => ({
    nodes: [node('k', 'trackIn'), node('c', 'control', { value: 8000, min: 20, max: 20000, curve }), node('f', 'filter'), node('out', 'trackOut')],
    connections: [wire('a', 'k.out', 'f.in'), wire('o', 'f.out', 'out.in'), wire('b', 'c.out', 'f.param:cutoff')],
  })

  it('with `curve: log`, a set from 8000 to 200 glides the bound cutoff geometrically, within 1e-6 relative', () => {
    const graph = graphOf(panel(1))
    graph.block()
    graph.automation.setParam('c', 'value', 200)
    const glide = graph.takeBlocks('f', 1, 5)
    for (let k = 1; k <= 5 * FRAMES; k++) {
      const line = 8000 * (200 / 8000) ** (Math.min(k, RAMP) / RAMP)
      expect(Math.abs(glide[k - 1]! / line - 1), `frame ${k}`).toBeLessThan(1e-6)
    }
  })

  it('with a linear curve, the same set ramps linearly', () => {
    const graph = graphOf(panel(0))
    graph.block()
    graph.automation.setParam('c', 'value', 200)
    const ramp = graph.takeBlocks('f', 1, 5)
    for (let k = 1; k <= 5 * FRAMES; k++) expect(Math.abs(ramp[k - 1]! / (8000 - (7800 * Math.min(k, RAMP)) / RAMP) - 1), `frame ${k}`).toBeLessThan(1e-6)
  })

  it('a ramp keeps the mapping it started with when the control’s range changes under it', () => {
    const graph = graphOf(panel(1))
    graph.block()
    graph.automation.setParam('c', 'value', 200)
    const first = graph.takeBlocks('f', 1, 1)
    graph.automation.setParam('c', 'curve', 0) // an option: at once
    const rest = graph.takeBlocks('f', 1, 1)
    for (let k = FRAMES + 1; k <= 2 * FRAMES; k++) expect(Math.abs(rest[k - FRAMES - 1]! / (8000 * (200 / 8000) ** (k / RAMP)) - 1), `frame ${k}`).toBeLessThan(1e-6)
    expect(first.length).toBe(FRAMES)
  })
})

describe('a control whose own step is above 0', () => {
  const stepped = (step: number): Patch => ({ nodes: [node('c', 'control', { value: 0, min: 0, max: 8, step }), node('out', 'trackOut')], connections: [wire('a', 'c.out', 'out.in')] })
  const out = (graph: FxGraph, blocks: number): number[] => Array.from({ length: blocks }, () => Array.from(graph.process([new Float32Array(FRAMES)], FRAMES)[0]!.subarray(0, FRAMES))).flat()

  it('counts: a set of its value jumps, from 0 straight to 3 (ADR-0005 `smoothMs`)', () => {
    const graph = fxGraphFromPatch(stepped(1), RATE, new SampleBank(), undefined, createNonFiniteCount())
    out(graph, 1)
    graph.setParam('c', 'value', 3)
    expect(out(graph, 5).every((v) => v === 3)).toBe(true)
  })

  it('with a step of 0 the value ramps', () => {
    const graph = fxGraphFromPatch(stepped(0), RATE, new SampleBank(), undefined, createNonFiniteCount())
    out(graph, 1)
    graph.setParam('c', 'value', 3)
    const ramp = out(graph, 5)
    for (let k = 1; k <= 5 * FRAMES; k++) expect(ramp[k - 1], `frame ${k}`).toBeCloseTo((3 * Math.min(k, RAMP)) / RAMP, 5)
  })
})

describe('a value set from outside', () => {
  /** A constant 1 through a gain: the output is the gain, frame by frame. */
  const gainOnOne = (gain: number): Patch => ({
    nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('g', 'gain', { gain }), node('out', 'trackOut')],
    connections: [wire('a', 'one.out', 'g.in'), wire('o', 'g.out', 'out.in')],
  })

  it('a gain set from 0 to 1 is a 10 ms line, with no step above its slope (the graph’s output)', () => {
    const graph = fxGraphFromPatch(gainOnOne(0), RATE, new SampleBank(), undefined, createNonFiniteCount())
    const silence = new Float32Array(FRAMES)
    const out = (blocks: number): number[] => Array.from({ length: blocks }, () => Array.from(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))).flat()
    expect(out(2).every((v) => v === 0)).toBe(true)
    graph.setParam('g', 'gain', 1)
    const line = out(6)
    for (let k = 1; k <= RAMP; k++) expect(line[k - 1], `frame ${k}`).toBe(Math.fround(k / RAMP))
    expect(line.slice(RAMP).every((v) => v === 1)).toBe(true)
    // Each frame is a float32: a step may differ from the slope by the rounding of the two frames, no more.
    expect(largestStep(0, line)).toBeLessThanOrEqual(1 / RAMP + 2 ** -23)
  })

  it('counts its frames across blocks of any length: 100, 7 and mixed', () => {
    for (const sizes of [[100], [7], [128, 7, 100, 1, 64]]) {
      const graph = graphOf(gainOnOne(0))
      graph.block()
      graph.automation.setParam('g', 'gain', 1)
      const frames: number[] = []
      for (let b = 0; frames.length < 600; b++) frames.push(...graph.take('g', 0, sizes[b % sizes.length]!))
      for (let k = 1; k <= 600; k++) expect(frames[k - 1], `${sizes.join(',')}: frame ${k}`).toBe(Math.fround(Math.min(1, k / RAMP)))
    }
  })

  it('hands the node where the last block ended as its value at the block’s start, and the target once the ramp is over', () => {
    const graph = graphOf(gainOnOne(0.2))
    graph.block()
    graph.automation.setParam('g', 'gain', 0.8)
    graph.block()
    expect(graph.nodeOf('g').values[0]).toBe(0.2)
    graph.block()
    expect(graph.nodeOf('g').values[0]).toBeCloseTo(0.2 + (0.6 * FRAMES) / RAMP, 12)
    for (let b = 0; b < 3; b++) graph.block()
    expect([graph.nodeOf('g').values[0], graph.nodeOf('g').buffers[0]]).toEqual([0.8, null])
  })

  it('a set during a ramp starts a new one from where it is', () => {
    const graph = graphOf(gainOnOne(0))
    graph.block()
    graph.automation.setParam('g', 'gain', 1)
    const first = graph.takeBlocks('g', 0, 2)
    const where = 256 / RAMP
    expect(first[255]).toBe(Math.fround(where))
    graph.automation.setParam('g', 'gain', 0.2)
    const second = graph.takeBlocks('g', 0, 5)
    for (let k = 1; k <= RAMP; k++) expect(second[k - 1], `frame ${k}`).toBeCloseTo(where + ((0.2 - where) * k) / RAMP, 6)
    for (const v of second.slice(RAMP)) expect(v).toBeCloseTo(0.2, 7)
    expect(largestStep(first[255]!, second)).toBeLessThan(Math.abs(0.2 - where) / RAMP + 1e-6)
  })

  it('a set to the value a ramp already goes to changes nothing (an override sent again)', () => {
    const graph = graphOf(gainOnOne(0))
    graph.block()
    graph.automation.setParam('g', 'gain', 1)
    const once = graph.takeBlocks('g', 0, 2)
    graph.automation.setParam('g', 'gain', 1)
    const rest = graph.takeBlocks('g', 0, 3)
    const straight = graphOf(gainOnOne(0))
    straight.block()
    straight.automation.setParam('g', 'gain', 1)
    expect([...once, ...rest]).toEqual(straight.takeBlocks('g', 0, 5))
  })

  it('nothing ramps in a graph’s first block: a set before it is the value at once', () => {
    const graph = graphOf(gainOnOne(0))
    graph.automation.setParam('g', 'gain', 0.7)
    graph.block()
    expect([graph.nodeOf('g').values[0], graph.nodeOf('g').buffers[0]]).toEqual([0.7, null])
    const fx = fxGraphFromPatch(gainOnOne(0), RATE, new SampleBank(), undefined, createNonFiniteCount())
    fx.setParam('g', 'gain', 0.7)
    expect(Array.from(fx.process([new Float32Array(FRAMES)], FRAMES)[0]!.subarray(0, FRAMES)).every((v) => v === Math.fround(0.7))).toBe(true)
  })

  it('a value that is not a finite number is ignored; an unknown parameter or node is too', () => {
    const graph = graphOf(gainOnOne(0.3))
    graph.block()
    graph.automation.setParam('g', 'gain', Number.NaN)
    graph.automation.setParam('g', 'nope', 1)
    graph.automation.setParam('nope', 'gain', 1)
    graph.block()
    expect([graph.nodeOf('g').values[0], graph.nodeOf('g').buffers[0]]).toEqual([0.3, null])
  })
})

describe('what jumps', () => {
  it('an option (a filter’s mode), a stepped count (a selector’s index) and a latched parameter (a switch’s on, counted as before) take the value at once', () => {
    // The selector and the switch each shown on a *Display*, so they are heard (a node no sink reads does not run, ADR-0008 rule 7).
    const graph = graphOf({
      nodes: [node('k', 'trackIn'), node('f', 'filter', { mode: 0 }), node('s', 'selector', { index: 0, count: 8 }), node('w', 'switch', { on: 0 }), node('out', 'trackOut'), node('ds', 'display'), node('dw', 'display')],
      connections: [wire('a', 'k.out', 'f.in'), wire('o', 'f.out', 'out.in'), wire('vs', 's.out', 'ds.in'), wire('vw', 'w.out', 'dw.in')],
    })
    graph.block()
    graph.automation.setParam('f', 'mode', 2)
    graph.automation.setParam('s', 'index', 5)
    graph.automation.setParam('w', 'on', 1)
    graph.automation.setParam('w', 'on', 0)
    graph.automation.setParam('w', 'on', 1)
    const switchNode = graph.nodeOf('w')
    expect(switchNode.latched[0]).toBe(2) // two presses between the blocks, as before step 6
    graph.block()
    for (const [id, value] of [['f', 2], ['s', 5], ['w', 1]] as const) expect([graph.nodeOf(id).values[0], graph.nodeOf(id).buffers[0]], id).toEqual([value, null])
    graph.block()
    expect(switchNode.latched[0]).toBe(0)
  })
})

describe('under a curve or a binding', () => {
  it('a set under a curve only stores: the curve stays the value, and afterwards the value is the curve’s last frame, as before', () => {
    const graph = graphOf({ nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('g', 'gain', { gain: 0.5 }), node('out', 'trackOut')], connections: [wire('a', 'one.out', 'g.in'), wire('o', 'g.out', 'out.in')] })
    graph.block()
    const curve = Float64Array.from({ length: FRAMES }, (_, i) => 0.3 + i / 1000)
    graph.automation.set('g', 'gain', curve)
    graph.block()
    graph.automation.setParam('g', 'gain', 1.5)
    const under = graph.take('g', 0)
    expect(under).toEqual(Array.from(curve, (v) => Math.fround(v)))
    graph.automation.clear()
    const after = graph.takeBlocks('g', 0, 5)
    expect(after.every((v) => v === Math.fround(curve[FRAMES - 1]!))).toBe(true)
  })

  it('a set right after a curve ends (a lane handing its value back) ramps from where the curve left it', () => {
    const graph = graphOf({ nodes: [node('one', 'control', { value: 1, min: 0, max: 1 }), node('g', 'gain', { gain: 0.5 }), node('out', 'trackOut')], connections: [wire('a', 'one.out', 'g.in'), wire('o', 'g.out', 'out.in')] })
    graph.block()
    graph.automation.set('g', 'gain', new Float64Array(FRAMES).fill(1.25))
    graph.block()
    graph.automation.clear()
    graph.automation.setParam('g', 'gain', 0.5)
    const back = graph.takeBlocks('g', 0, 4)
    for (let k = 1; k <= RAMP; k++) expect(back[k - 1], `frame ${k}`).toBeCloseTo(1.25 - (0.75 * k) / RAMP, 6)
  })

  it('a set under a binding does nothing: the binding is the base', () => {
    const graph = graphOf({
      nodes: [node('k', 'trackIn'), node('p', 'pan', { pan: 0 }), node('out', 'trackOut')],
      connections: [wire('b', 'k.out', 'p.param:pan'), wire('a', 'k.out', 'p.in'), wire('o', 'p.out', 'out.in')],
    })
    graph.feed(new Float32Array(FRAMES).fill(0.25))
    graph.block()
    graph.automation.setParam('p', 'pan', -0.75)
    const frames = graph.takeBlocks('p', 0, 4)
    expect(frames.every((v) => v === 0.25)).toBe(true)
  })
})

describe('a routed parameter’s base ramps', () => {
  // The source holds 1 and the route adds `depth` of the knob's travel: on a linear knob from −1 to 1 (a pan) and from 0 to 2 (a
  // gain) a travel of 0.1 is 0.2 in the parameter's unit, so the value is the base plus 0.2, and the base's ramp shows as it is.
  for (const [type, rate, param, low, high] of [['pan', 'block rate', 'pan', -0.5, 0.3], ['gain', 'audio rate', 'gain', 0.4, 1.2]] as const) {
    it(`under a route, frame by frame (${type}, ${rate})`, () => {
      const graph = graphOf({
        nodes: [node('k', 'trackIn'), node('n', type, { [param]: low }), node('out', 'trackOut')],
        connections: [wire('r', 'k.out', `n.param:${param}`, { depth: 0.1, polarity: 'bipolar' }), wire('a', 'k.out', 'n.in'), wire('o', 'n.out', 'out.in')],
      })
      graph.feed(new Float32Array(FRAMES).fill(1))
      graph.block()
      graph.block()
      expect(graph.nodeOf('n').values[0]).toBeCloseTo(low + 0.2, 6)
      graph.automation.setParam('n', param, high)
      const frames = graph.takeBlocks('n', 0, 5)
      for (let k = 1; k <= RAMP; k++) expect(frames[k - 1], `frame ${k}`).toBeCloseTo(low + ((high - low) * k) / RAMP + 0.2, 5)
      expect(frames[FRAMES * 5 - 1]).toBeCloseTo(high + 0.2, 6)
      // Once over, the base is the stored value itself (not the ramp's float32 frame), as a knob shows it.
      expect(graph.nodeOf('n').tables[0]!.state[0]).toBe(high)
      expect(largestStep(low + 0.2, frames)).toBeLessThan((high - low) / RAMP + 1e-5)
    })
  }
})

describe('a route’s depth set by command', () => {
  // A source holding 1, routed at `depth` into a knob that runs 2 units over its travel: the value is the base plus 2 × depth, so
  // the route's contribution is the value less the base.
  for (const [type, rate, param, base] of [['pan', 'block rate', 'pan', -0.2], ['gain', 'audio rate', 'gain', 0.6]] as const) {
    it(`ramps the route’s contribution over 10 ms (${type}, ${rate})`, () => {
      const graph = graphOf({
        nodes: [node('k', 'trackIn'), node('n', type, { [param]: base }), node('out', 'trackOut')],
        connections: [wire('r', 'k.out', `n.param:${param}`, { depth: 0.1, polarity: 'bipolar' }), wire('a', 'k.out', 'n.in'), wire('o', 'n.out', 'out.in')],
      })
      graph.feed(new Float32Array(FRAMES).fill(1))
      graph.block()
      graph.block()
      graph.automation.setRouteDepth('r', 0.3)
      const contribution = graph.takeBlocks('n', 0, 6).map((v) => v - base)
      const exact = (k: number) => 2 * (0.1 + (0.2 * Math.min(k, RAMP)) / RAMP)
      if (rate === 'audio rate') {
        for (let k = 1; k <= FRAMES * 6; k++) expect(contribution[k - 1], `frame ${k}`).toBeCloseTo(exact(k), 6)
      } else {
        // Block rate: the depth at each block's last frame, read as a source's is, and the line between.
        for (let b = 1; b <= 6; b++) expect(contribution[b * FRAMES - 1], `block ${b}`).toBeCloseTo(exact(b * FRAMES), 6)
        for (let k = 1; k <= FRAMES * 6; k++) expect(Math.abs(contribution[k - 1]! - exact(k)), `frame ${k}`).toBeLessThan(0.4 / RAMP * 32)
      }
      expect(contribution[0]).toBeGreaterThan(0.2) // not stepped: the first frame is a step of the line
      expect(contribution[0]).toBeLessThan(0.2 + (2 * 0.2 * 2) / RAMP)
      expect(largestStep(0.2, contribution)).toBeLessThanOrEqual((2 * 0.2) / RAMP + 1e-6)
      expect(graph.nodeOf('n').tables[0]!.depths[0]).toBe(0.3)
      expect(graph.nodeOf('n').tables[0]!.rampingDepths).toBe(0)
    })
  }

  it('before the graph’s first block, the depth is set at once', () => {
    const graph = graphOf({
      nodes: [node('k', 'trackIn'), node('n', 'gain', { gain: 0.6 }), node('out', 'trackOut')],
      connections: [wire('r', 'k.out', 'n.param:gain', { depth: 0.1 }), wire('a', 'k.out', 'n.in'), wire('o', 'n.out', 'out.in')],
    })
    graph.automation.setRouteDepth('r', 0.3)
    expect(graph.nodeOf('n').tables[0]!.depths[0]).toBe(0.3)
  })

  it('is clamped to −1..1, and a depth that is not a number or an unknown wire is ignored', () => {
    const graph = graphOf({
      nodes: [node('k', 'trackIn'), node('n', 'gain', { gain: 0.6 }), node('out', 'trackOut')],
      connections: [wire('r', 'k.out', 'n.param:gain', { depth: 0.1 }), wire('a', 'k.out', 'n.in'), wire('o', 'n.out', 'out.in')],
    })
    const depths = graph.nodeOf('n').tables[0]!.depths
    for (const [depth, expected] of [[3, 1], [-7, -1], [Number.NaN, -1], [0.25, 0.25]] as const) {
      graph.automation.setRouteDepth('r', depth)
      expect(depths[0], String(depth)).toBe(expected)
    }
    graph.automation.setRouteDepth('nope', 0.9)
    expect(depths[0]).toBe(0.25)
  })
})

describe('a control node', () => {
  // A control's `value` is a parameter like any other: it ramps, the control writes the ramp into its output, and a parameter
  // bound to it follows (ADR-0004 "Rates and smoothing" rule 4: a panel binding is smoothed for free).
  const bound = (): Patch => ({
    nodes: [node('k', 'trackIn'), node('c', 'control', { value: 0.25, min: 0, max: 1 }), node('g', 'gain'), node('p', 'pan'), node('out', 'trackOut')],
    connections: [wire('a', 'k.out', 'g.in'), wire('b', 'g.out', 'p.in'), wire('o', 'p.out', 'out.in'), wire('cg', 'c.out', 'g.param:gain'), wire('cp', 'c.out', 'p.param:pan')],
  })

  it('its ramp reaches a bound parameter: per frame at audio rate (a gain), at each block’s end at block rate (a pan)', () => {
    const graph = graphOf(bound())
    graph.block()
    graph.automation.setParam('c', 'value', 0.75)
    const gain: number[] = []
    const pan: number[] = []
    for (let b = 0; b < 5; b++) {
      graph.block()
      const g = graph.nodeOf('g')
      const p = graph.nodeOf('p')
      for (let i = 0; i < FRAMES; i++) {
        gain.push(g.buffers[0] ? g.buffers[0][i]! : g.values[0]!)
        pan.push(p.buffers[0] ? p.buffers[0][i]! : p.values[0]!)
      }
    }
    const ramp = (k: number) => 0.25 + (0.5 * Math.min(k, RAMP)) / RAMP
    for (let k = 1; k <= FRAMES * 5; k++) expect(gain[k - 1], `gain, frame ${k}`).toBeCloseTo(ramp(k), 6)
    for (let b = 1; b <= 5; b++) expect(pan[b * FRAMES - 1], `pan, block ${b}`).toBeCloseTo(ramp(b * FRAMES), 6)
    expect(largestStep(0.25, pan)).toBeLessThanOrEqual(0.5 / RAMP + 1e-6)
  })
})

describe('every voice reads the one ramp', () => {
  /** A voice's gain on a constant 1, a voice-stage parameter with no wire. */
  const voicePatch: Patch = {
    nodes: [node('n', 'note'), node('one', 'control', { value: 1, min: 0, max: 1 }), node('g', 'gain', { gain: 0.2 }), node('out', 'output')],
    connections: [wire('f', 'n.gate', 'g.in'), wire('o', 'g.out', 'out.in')],
  }

  it('written once per block into one buffer that every voice’s node is handed, a voice started mid-ramp included', () => {
    const plan = compileInstrumentPlan(voicePatch, { sampleRate: RATE })
    const pool = new BufferPool(plan.graphFrames, plan.voiceFrames, 3)
    const voices: RunningStage[] = [0, 1, 2].map((slot) => instantiateStage(plan.voice, plan.buffers, pool, stageContext(RATE, new SampleBank()), slot))
    const automation = new Automation([[plan.voice, voices]], plan.buffers, pool)
    automation.run(FRAMES)
    automation.setParam('g', 'gain', 1)
    automation.run(FRAMES)
    const buffers = voices.map((voice) => voice.byId.get('g')!.buffers[0])
    expect(buffers[0]).not.toBeNull()
    expect(buffers[1]).toBe(buffers[0])
    expect(buffers[2]).toBe(buffers[0])
    expect(buffers[0]![FRAMES - 1]).toBe(Math.fround(0.2 + (0.8 * FRAMES) / RAMP))
    // A voice that starts now reads the ramp where it is: its node holds the same buffer and start.
    restartStage(voices[2]!)
    automation.run(FRAMES)
    expect(voices.map((voice) => voice.byId.get('g')!.values[0])).toEqual([0.2 + (0.8 * FRAMES) / RAMP, 0.2 + (0.8 * FRAMES) / RAMP, 0.2 + (0.8 * FRAMES) / RAMP])
    expect(voices[2]!.byId.get('g')!.buffers[0]![0]).toBe(Math.fround(0.2 + (0.8 * (FRAMES + 1)) / RAMP))
  })

  it('a note started mid-ramp sounds the ramp from where it is, as the voice that was already sounding does', () => {
    const instrument = instrumentFromPatch(voicePatch, RATE, 2, new SampleBank(), undefined, undefined, createNonFiniteCount())
    instrument.noteOn(60, 1)
    instrument.render(FRAMES)
    instrument.setParam('g', 'gain', 1)
    const one = Array.from(instrument.render(FRAMES)[0]!.subarray(0, FRAMES))
    instrument.noteOn(64, 1)
    const two = Array.from(instrument.render(FRAMES)[0]!.subarray(0, FRAMES))
    // The gate is 1 in both voices (the new note's from its second frame): the output is the gain once, then twice.
    for (let i = 0; i < FRAMES; i++) expect(one[i], `before, frame ${i}`).toBeCloseTo(0.2 + (0.8 * (i + 1)) / RAMP, 6)
    for (let i = 1; i < FRAMES; i++) expect(two[i], `after, frame ${i}`).toBeCloseTo(2 * (0.2 + (0.8 * (FRAMES + i + 1)) / RAMP), 5)
  })
})
