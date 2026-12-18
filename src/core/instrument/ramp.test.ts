import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { type RunningNode, instantiateStage, restartStage, runStage, setStageParam, setStageRouteDepth, stageContext } from './executor'
import { compileGraphPlan } from './plan'
import { heardPatch } from './fixtures/heard'
import { BufferPool } from './pool'
import { createNonFiniteCount } from './sanitize'

/*
 * The block ramp (ADR-0004 "Rates and smoothing" rule 1): a parameter that a wire moves is evaluated once per block from the
 * last frame of each source and ramps linearly from the value the last block ended on; a voice's first block and a graph's
 * first block ramp from the formula at each source's frame 0, never from where the parameter was left. The block-rate cases
 * use a pan, block rate and linear; the gain, the filter's cutoff and the oscillator's frequency and detune are audio rate
 * since I2 step 5 (`audio-rate.test.ts`), where a voice's first block is the formula at every frame from frame 0 as well.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const wire = (id: string, from: string, to: string, route?: { readonly depth: number; readonly polarity?: 'unipolar' | 'bipolar' }): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(route ? { role: 'route' as const, ...route } : {}) }
}

/**
 * A stage over a graph whose `Track in` (`k`) is a source the test writes: `run(signal)` runs one block of `signal`. Every output nothing
 * reads goes to a sink (`heardPatch`): a node no sink reads does not run (ADR-0008 rule 7).
 */
const driven = (patch: Patch) => {
  const plan = compileGraphPlan(heardPatch(patch), { sampleRate: RATE })
  const stage = instantiateStage(plan.stage, plan.buffers, new BufferPool(plan.graphFrames, 0, 0), stageContext(RATE, new SampleBank()))
  return {
    stage,
    node: (id: string): RunningNode => stage.byId.get(id)!,
    run: (signal: Float32Array) => {
      stage.context.frames = signal.length
      stage.context.input = [signal]
      runStage(stage)
    },
  }
}

/** A slow sine, one block of `frames` at a time from frame `at`. */
const sineBlock = (at: number, frames: number) => Float32Array.from({ length: frames }, (_, i) => 0.4 + 0.3 * Math.sin((2 * Math.PI * 3 * (at + i)) / RATE))

describe('a ramp ends on its target and the next starts there', () => {
  const cases = [
    ['a binding', [wire('b', 'k.out', 'g.param:pan')]],
    ['a route', [wire('r', 'k.out', 'g.param:pan', { depth: 0.5, polarity: 'unipolar' })]],
  ] as const
  for (const frames of [128, 100, 7]) {
    for (const [name, wires] of cases) {
      it(`${name}, in blocks of ${frames}`, () => {
        const graph = driven({ nodes: [node('k', 'trackIn'), node('g', 'pan', { pan: -0.5 })], connections: [...wires] })
        const gain = graph.node('g')
        const opening = sineBlock(0, frames)
        graph.run(opening)
        // The graph's first block: a line from the formula at frame 0 (a binding: the source's frame 0), which frame 0
        // holds, to the target at the last frame; never from what the parameter held before.
        const first = gain.buffers[0]!
        expect(first).not.toBeNull()
        if (name === 'a binding') expect(first[0]).toBe(opening[0])
        expect(first[frames - 1]).toBe(Math.fround(gain.values[0]!))
        for (let i = 0; i < frames; i++) expect(first[i], `first block, frame ${i}`).toBeCloseTo(first[0]! + ((gain.values[0]! - first[0]!) * i) / (frames - 1), 6)
        let previous = gain.values[0]!
        for (let block = 1; block < 40; block++) {
          graph.run(sineBlock(block * frames, frames))
          const target = gain.values[0]!
          const ramp = gain.buffers[0]!
          expect(ramp, `block ${block}`).not.toBeNull()
          expect(ramp[frames - 1], `block ${block}: the last frame is the target`).toBe(Math.fround(target))
          // The line from where the last block ended: frame i is a (i + 1)/frames of the way.
          for (let i = 0; i < frames; i++) expect(ramp[i], `block ${block}, frame ${i}`).toBeCloseTo(previous + ((target - previous) * (i + 1)) / frames, 6)
          previous = target
        }
      })
    }
  }

  it('a binding’s target is its source’s last frame; a constant source makes no buffer at all', () => {
    const graph = driven({ nodes: [node('k', 'trackIn'), node('g', 'pan')], connections: [wire('b', 'k.out', 'g.param:pan')] })
    const block = sineBlock(0, FRAMES)
    graph.run(block)
    expect(graph.node('g').values[0]).toBe(block[FRAMES - 1])
    graph.run(new Float32Array(FRAMES).fill(block[FRAMES - 1]!))
    expect(graph.node('g').buffers[0]).toBeNull()
  })

  it('a non-finite target keeps the last one', () => {
    const graph = driven({ nodes: [node('k', 'trackIn'), node('g', 'pan')], connections: [wire('b', 'k.out', 'g.param:pan')] })
    graph.run(new Float32Array(FRAMES).fill(0.5))
    graph.run(new Float32Array(FRAMES).fill(Number.NaN))
    expect(graph.node('g').values[0]).toBe(0.5)
    expect(graph.node('g').buffers[0]).toBeNull()
  })
})

describe('no ramp from before', () => {
  /**
   * A voice whose output follows one parameter: a constant 1 through a pan (block rate; the test reads the instrument's left
   * channel) or a gain (audio rate), the parameter bound to the note's key (a 128th of it, so two keys sit apart inside the knob's
   * range) or routed from it. The key holds still through a mono restart's first block, where the velocity would not: a mono
   * retrigger ramps it from the sounding note's (ADR-0004 "Rates and smoothing" rule 1).
   */
  const keyPatch = (type: 'pan' | 'gain', route: boolean): Patch => ({
    nodes: [
      node('n', 'note'), node('k', 'multiply', { b: 1 / 128 }), node('one', 'control', { value: 1, min: 0, max: 1 }),
      node('g', type, type === 'gain' ? { gain: 0 } : { pan: 0 }), node('out', 'output'),
    ],
    connections: [
      wire('a', 'one.out', 'g.in'),
      wire('n', 'n.note', 'k.param:a'),
      route ? wire('v', 'k.out', `g.param:${type}`, { depth: 0.5 }) : wire('v', 'k.out', `g.param:${type}`),
      wire('o', 'g.out', 'out.in'),
    ],
  })

  for (const [type, rate] of [['pan', 'block rate: through `restartStage`'], ['gain', 'audio rate: no ramp at all']] as const) {
    for (const route of [false, true]) {
      // A poly steal fades the stolen voice out and starts the note in a spare (ADR-0007 rule 4), so the voice that keeps its state
      // into a new note is a mono one: it starts again on every note, its nodes as they were.
      it(`a voice’s first block starts where its sources start: a mono voice starting a new note does not glide from the last note’s value (${route ? 'a route' : 'a binding'} on a ${type}, ${rate})`, () => {
        const instrument = instrumentFromPatch(keyPatch(type, route), RATE, 1, new SampleBank(), undefined, undefined, createNonFiniteCount())
        instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
        const fresh = instrumentFromPatch(keyPatch(type, route), RATE, 1, new SampleBank(), undefined, undefined, createNonFiniteCount())
        instrument.noteOn(60, 1)
        for (let block = 0; block < 3; block++) instrument.render(FRAMES)
        const loud = instrument.render(FRAMES)[0]![FRAMES - 1]!
        instrument.noteOn(62, 0.25) // the one voice starts the new note
        fresh.noteOn(62, 0.25)
        const stolen = Array.from(instrument.render(FRAMES)[0]!.subarray(0, FRAMES))
        expect(new Set(stolen).size).toBe(1) // one value for the whole block: no ramp from the loud note
        expect(stolen).toEqual(Array.from(fresh.render(FRAMES)[0]!.subarray(0, FRAMES)))
        // The two notes' values differ, so a ramp from the first would show.
        expect(stolen[0]).not.toBe(loud)
      })
    }
  }

  it('restartStage makes the next block start where its sources start, once', () => {
    const graph = driven({ nodes: [node('k', 'trackIn'), node('g', 'pan')], connections: [wire('b', 'k.out', 'g.param:pan')] })
    graph.run(new Float32Array(FRAMES).fill(0.2))
    restartStage(graph.stage)
    graph.run(new Float32Array(FRAMES).fill(0.9))
    expect([graph.node('g').values[0], graph.node('g').buffers[0]]).toEqual([Math.fround(0.9), null]) // a steady source: no ramp from 0.2
    restartStage(graph.stage)
    const rising = Float32Array.from({ length: FRAMES }, (_, i) => 0.1 + i / FRAMES)
    graph.run(rising)
    const line = graph.node('g').buffers[0]!
    expect(line[0]).toBe(rising[0]) // a line from frame 0: the source itself
    for (let i = 0; i < FRAMES; i++) expect(line[i], `frame ${i}`).toBeCloseTo(rising[i]!, 6)
    graph.run(new Float32Array(FRAMES).fill(0.4))
    expect(graph.node('g').buffers[0]![0]).toBeCloseTo(rising[FRAMES - 1]! + (0.4 - rising[FRAMES - 1]!) / FRAMES, 6) // and then from the last block's end
  })

  it('a bound envelope starts where it starts: a voice’s first block is the line from the envelope’s frame 0 to its last (block rate: a constant’s value, its output frame by frame)', () => {
    // A 1 ms attack peaks near frame 48 and decays: the envelope bends inside the first block, so the line can be told from it.
    // The constant stores 0.5, so a ramp from the stored value (not from the sources' frame 0) would show at frame 0.
    const patch = (bound: boolean): Patch => ({
      nodes: [node('n', 'note'), node('env', 'envelope', { attack: 0.001, decay: 0.05, sustain: 0.2, release: 0.1 }), node('c', 'constant', { value: 0.5 }), node('out', 'output')],
      connections: bound
        ? [wire('gt', 'n.gate', 'env.gate'), wire('b', 'env.out', 'c.param:value'), wire('o', 'c.out', 'out.in')]
        : [wire('gt', 'n.gate', 'env.gate'), wire('o', 'env.out', 'out.in')],
    })
    const [viaConstant, envelope] = [true, false].map((bound) => {
      const instrument = instrumentFromPatch(patch(bound), RATE, 1, new SampleBank(), undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 1)
      return Array.from(instrument.render(FRAMES)[0]!.subarray(0, FRAMES))
    })
    const [first, last] = [envelope![0]!, envelope![FRAMES - 1]!]
    expect(viaConstant![0]).toBe(first)
    expect(viaConstant![FRAMES - 1]).toBe(last)
    for (let i = 0; i < FRAMES; i++) expect(viaConstant![i], `frame ${i}`).toBeCloseTo(first + ((last - first) * i) / (FRAMES - 1), 6)
    // The envelope bends: near its peak it is far from the line.
    const peak = envelope!.indexOf(Math.max(...envelope!))
    expect(peak).toBeGreaterThan(20)
    expect(peak).toBeLessThan(FRAMES - 20)
    expect(Math.abs(envelope![peak]! - viaConstant![peak]!)).toBeGreaterThan(0.2)
  })

  it('and at audio rate a bound envelope is the envelope, frame by frame (a gain on a constant 1)', () => {
    const patch = (bound: boolean): Patch => ({
      nodes: [node('n', 'note'), node('env', 'envelope', { attack: 0.005, decay: 0.1, sustain: 0.8, release: 0.1 }), node('one', 'control', { value: 1, min: 0, max: 1 }), node('g', 'gain', { gain: 0 }), node('out', 'output')],
      connections: bound
        ? [wire('gt', 'n.gate', 'env.gate'), wire('a', 'one.out', 'g.in'), wire('b', 'env.out', 'g.param:gain'), wire('o', 'g.out', 'out.in')]
        : [wire('gt', 'n.gate', 'env.gate'), wire('o', 'env.out', 'out.in')],
    })
    const [viaGain, envelope] = [true, false].map((bound) => {
      const instrument = instrumentFromPatch(patch(bound), RATE, 1, new SampleBank(), undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 1)
      return Array.from(instrument.render(FRAMES)[0]!.subarray(0, FRAMES))
    })
    expect(viaGain).toEqual(envelope)
  })

  it('a stored value set on a parameter nothing moves by `setStageParam`, the jump, steps at the next block (a set from outside ramps through `Automation`: `smoothing.test.ts`)', () => {
    const graph = driven({ nodes: [node('k', 'trackIn'), node('g', 'gain')], connections: [wire('a', 'k.out', 'g.in')] })
    graph.run(new Float32Array(FRAMES))
    setStageParam(graph.stage, 'g', 'gain', 0.3)
    graph.run(new Float32Array(FRAMES))
    expect([graph.node('g').values[0], graph.node('g').buffers[0]]).toEqual([0.3, null])
  })
})

describe('a depth set by command', () => {
  const routed = (depth: number): Patch => ({
    nodes: [node('in', 'trackIn'), node('l', 'lfo', { rate: 5 }), node('g', 'gain', { gain: 1 }), node('out', 'trackOut')],
    connections: [wire('a', 'in.out', 'g.in'), wire('r', 'l.out', 'g.param:gain', { depth }), wire('o', 'g.out', 'out.in')],
  })

  // Since I2 step 6 a depth set by command ramps the route's contribution over the parameter's `smoothMs` (10 ms, 480 frames:
  // blocks 5 to 8 here) at both rates (ADR-0004 "Rates and smoothing" rule 4; `smoothing.test.ts` has the ramp itself), and the
  // graph then renders as one built with the new depth.
  it('on an audio-rate gain, ramps over 10 ms and then renders as a graph built with it (insert graph)', () => {
    const changed = fxGraphFromPatch(routed(0.2), RATE, new SampleBank(), undefined, createNonFiniteCount())
    const built = fxGraphFromPatch(routed(0.6), RATE, new SampleBank(), undefined, createNonFiniteCount())
    const input = new Float32Array(FRAMES).fill(0.5)
    for (let block = 0; block < 14; block++) {
      if (block === 5) changed.setRouteDepth('r', 0.6)
      const a = Array.from(changed.process([input], FRAMES)[0]!.subarray(0, FRAMES))
      const b = Array.from(built.process([input], FRAMES)[0]!.subarray(0, FRAMES))
      if (block < 9) expect(a, `block ${block}`).not.toEqual(b)
      else expect(a, `block ${block}`).toEqual(b)
    }
  })

  it('on a block-rate pan, ramps over 10 ms and then renders as a graph built with it (insert graph)', () => {
    const panned = (depth: number): Patch => ({
      nodes: [node('in', 'trackIn'), node('l', 'lfo', { rate: 5 }), node('p', 'pan'), node('out', 'trackOut')],
      connections: [wire('a', 'in.out', 'p.in'), wire('r', 'l.out', 'p.param:pan', { depth }), wire('o', 'p.out', 'out.in')],
    })
    const changed = fxGraphFromPatch(panned(0.2), RATE, new SampleBank(), undefined, createNonFiniteCount())
    const built = fxGraphFromPatch(panned(0.6), RATE, new SampleBank(), undefined, createNonFiniteCount())
    const input = new Float32Array(FRAMES).fill(0.5)
    for (let block = 0; block < 14; block++) {
      if (block === 5) changed.setRouteDepth('r', 0.6)
      const a = Array.from(changed.process([input], FRAMES)[0]!.subarray(0, FRAMES))
      const b = Array.from(built.process([input], FRAMES)[0]!.subarray(0, FRAMES))
      if (block === 8) {
        // The depth reaches 0.6 inside this block (frame 480 of the ramp), so its last frame is the new depth's target.
        expect(a[0], 'the ramp’s frames are not yet the new depth’s').not.toBe(b[0])
        expect(a[FRAMES - 1], 'its last frame is').toBeCloseTo(b[FRAMES - 1]!, 6)
      } else if (block < 8) expect(a, `block ${block}`).not.toEqual(b)
      else expect(a, `block ${block}`).toEqual(b)
    }
  })

  it('reaches every voice (instrument)', () => {
    const patch = (depth: number): Patch => ({
      nodes: [node('n', 'note'), node('osc', 'oscillator', { waveform: 1 }), node('l', 'lfo', { rate: 3 }), node('g', 'gain', { gain: 1 }), node('out', 'output')],
      connections: [wire('f', 'n.pitch', 'osc.param:pitch'), wire('a', 'osc.out', 'g.in'), wire('o', 'g.out', 'out.in'), wire('r', 'l.out', 'g.param:gain', { depth })],
    })
    const changed = instrumentFromPatch(patch(-0.3), RATE, 3, new SampleBank(), undefined, undefined, createNonFiniteCount())
    const built = instrumentFromPatch(patch(0.45), RATE, 3, new SampleBank(), undefined, undefined, createNonFiniteCount())
    for (const instrument of [changed, built]) for (const pitch of [48, 55, 64]) instrument.noteOn(pitch, 0.8)
    for (let block = 0; block < 12; block++) {
      if (block === 3) changed.setRouteDepth('r', 0.45)
      const a = Array.from(changed.render(FRAMES)[0]!.subarray(0, FRAMES))
      const b = Array.from(built.render(FRAMES)[0]!.subarray(0, FRAMES))
      if (block < 7) expect(a, `block ${block}`).not.toEqual(b) // before the set, and its ramp over blocks 3 to 6
      else expect(a, `block ${block}`).toEqual(b)
    }
  })

  it('is clamped to −1..1, and a depth that is not a number or a wire that is not a route is ignored', () => {
    const graph = driven({ nodes: [node('g', 'gain', { gain: 1 }), node('u', 'control', { value: 1, min: 0, max: 1 })], connections: [wire('r', 'u.out', 'g.param:gain', { depth: 0.1 })] })
    const depths = graph.node('g').tables[0]!.depths
    for (const [depth, expected] of [[3, 1], [-7, -1], [Number.NaN, -1], [0.25, 0.25]] as const) {
      setStageRouteDepth(graph.stage, 'r', depth)
      expect(depths[0], String(depth)).toBe(expected)
    }
    setStageRouteDepth(graph.stage, 'nope', 0.9)
    expect(depths[0]).toBe(0.25)
  })
})
