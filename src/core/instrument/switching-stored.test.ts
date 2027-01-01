import { describe, expect, it } from 'vitest'
import { ACTIVE_PARAM } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import type { RunningNode } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { instrumentFromPatch } from './from-patch'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { OFF, switchState, switchStored } from './switch'

/*
 * A bound parameter's stored value (ADR-0008 rule 5: what a binding from a part that has not run holds) follows the rules an unbound
 * parameter's value follows (I4a's `Automation`): a set changes it in every copy; an install takes the new plan's value only where it
 * differs from the running plan's, unless the parameter was set while the build was pending; a voice built after the install takes it
 * from the first voice, never from the plan.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()

const play = (fx: FxGraph, blocks: number): void => {
  for (let b = 0; b < blocks; b++) fx.process([new Float32Array(BLOCK).fill(0.1)], BLOCK)
}
const fxOf = (patch: Patch): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
const nodeOf = (fx: FxGraph, id: string): RunningNode => fx.running().stage.byId.get(id) as RunningNode
/** The graph `patch` makes over `fx`, installed by identity as the engine installs it. */
const installed = (fx: FxGraph, patch: Patch): FxGraph => {
  const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
  const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
  const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
  next.adopt(fx, build)
  build.stage.startFades()
  return next
}

describe('a bound parameter\'s stored value through an install', () => {
  /**
   * A pan stored at 0.3, bound to an LFO that has not run, or unbound; `rewired`: a spare gain wired in beside it, a structural change
   * that leaves the pan's stored value as it was (as a recall that also rewires does).
   */
  const pan = (bound: boolean, rewired: boolean): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
        { id: 'h', type: 'gain', params: { gain: 0.5 } },
        { id: 'p', type: 'pan', params: { pan: 0.3 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>p.in', 'p.out>out.in', ...(bound ? ['lfo.out>p.param:pan'] : []), ...(rewired ? ['in.out>h.in', 'h.out>out.in'] : [])],
    )

  it('after a set, an install whose plan stores the running plan\'s value keeps the set, bound or not', () => {
    const read = (bound: boolean): number => {
      let fx = fxOf(pan(bound, false))
      play(fx, 4)
      fx.setParam('p', 'pan', -0.6)
      play(fx, 4)
      fx = installed(fx, pan(bound, true))
      play(fx, 4)
      return nodeOf(fx, 'p').values[0] as number
    }
    // Unbound, the value is the set's (I4a: the plans agree, so the install sets nothing); bound, the binding holds the same stored value
    // (through its float32 hold buffer, as a binding delivers it).
    expect(read(false)).toBe(-0.6)
    expect(read(true)).toBe(Math.fround(read(false)))
  })

  it('a bound switch the same way: after a set, an install whose plan stores the running plan\'s value keeps the set', () => {
    const graph = (rewired: boolean): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
          { id: 'h', type: 'gain', params: { gain: 0.5 } },
          { id: 'g', type: 'gain', params: { active: 1 } },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>out.in', 'lfo.uni>g.param:active', ...(rewired ? ['in.out>h.in', 'h.out>out.in'] : [])],
      )
    let fx = fxOf(graph(false))
    play(fx, 4)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 6)
    expect(switchState(nodeOf(fx, 'g'))).toBe(OFF)
    fx = installed(fx, graph(true))
    play(fx, 6)
    expect(switchState(nodeOf(fx, 'g'))).toBe(OFF)
    expect(switchStored(nodeOf(fx, 'g'))).toBe(0)
  })
})

describe('a voice built after an install', () => {
  /** A voice gain stored at 0.3 bound to an LFO that has not run, and a pan whose switch is bound to it, stored on; a spare gain when `rewired`. */
  const patch = (rewired: boolean): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'g', type: 'gain', params: { gain: 0.3 } },
        { id: 'p', type: 'pan', params: { active: 1 } },
        { id: 'h', type: 'gain', params: { gain: 0.5 } },
        { id: 'out', type: 'output' },
      ],
      [
        'note.pitch>osc.param:pitch',
        'osc.out>g.in',
        'g.out>p.in',
        'p.out>out.in',
        'lfo.out>g.param:gain',
        'lfo.uni>p.param:active',
        ...(rewired ? ['osc.out>h.in', 'h.out>out.in'] : []),
      ],
    )

  it('takes every bound stored value from the first voice, a set made after the install included, never from the plan', () => {
    const voices = 4
    const running = instrumentFromPatch(patch(false), RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
    running.render(BLOCK)
    running.setParam('g', 'gain', 0.6)
    running.render(BLOCK)
    const plan = compileInstrumentPlan(patch(true), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, running.running())
    while (!build.ready) build.advance(3, true)
    const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    const built = next.running().copies.filter((lanes) => lanes.length > 0).length
    // Set after the install, before the voices left to build are built.
    next.setParam('g', 'gain', 0.1)
    next.setParam('p', ACTIVE_PARAM, 0)
    while (!build.finished) build.advance(3, true)
    const stages = next.running().copies.flatMap((lanes) => lanes)
    expect(stages.length).toBeGreaterThan(built)
    const base = (node: RunningNode): number => node.tables[node.tableOf[node.params.get('gain') as number] as number]!.state[0] as number
    expect(stages.map((stage) => base(stage.byId.get('g')!))).toEqual(stages.map(() => 0.1))
    expect(stages.map((stage) => switchStored(stage.byId.get('p')!))).toEqual(stages.map(() => 0))
  })
})

describe('a bound stored value against an unbound value, in every voice, through an install whose plan changes it', () => {
  /** A voice gain and a pan's switch, each bound to an LFO that has not run (`bound`) or unbound; a spare gain wired in when `rewired`. */
  const voicePatch = (gain: number, active: number, bound: boolean, rewired: boolean): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'g', type: 'gain', params: { gain } },
        { id: 'p', type: 'pan', params: { active } },
        { id: 'h', type: 'gain', params: { gain: 0.5 } },
        { id: 'out', type: 'output' },
      ],
      [
        'note.pitch>osc.param:pitch',
        'osc.out>g.in',
        'g.out>p.in',
        'p.out>out.in',
        ...(bound ? ['lfo.out>g.param:gain', 'lfo.uni>p.param:active'] : []),
        ...(rewired ? ['osc.out>h.in', 'h.out>out.in'] : []),
      ],
    )
  /** Each voice copy's gain and switch as stored: a bound one's stored value, an unbound one's value. */
  const copies = (instrument: Instrument, bound: boolean): Array<[number, number]> =>
    instrument
      .running()
      .copies.flatMap((lanes) => lanes)
      .map((stage): [number, number] => {
        const g = stage.byId.get('g')!
        const p = stage.byId.get('p')!
        const gain = g.params.get('gain') as number
        return bound ? [Math.fround(g.tables[g.tableOf[gain] as number]!.state[0] as number), switchStored(p)] : [Math.fround(g.values[gain] as number), p.values[p.params.get(ACTIVE_PARAM) as number] as number]
      })
  /**
   * The running plan stores a gain of 0.3 and the switch on; the new one 0.8, on, rewired. A set during the build (`during`: on the running
   * instrument and played onto the build, as the engine plays a kept set) or after the install (`after`), before the voices left to build
   * are built; notes played meanwhile. Returns every copy, and how many were built before the install.
   */
  const sequence = (bound: boolean, during: readonly [number, number] | null, after: readonly [number, number] | null) => {
    const voices = 6
    const running = instrumentFromPatch(voicePatch(0.3, 1, bound, false), RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
    running.render(BLOCK)
    running.render(BLOCK)
    const plan = compileInstrumentPlan(voicePatch(0.8, 1, bound, true), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, running.running())
    while (!build.ready) build.advance(1, true)
    if (during !== null) {
      running.setParam('g', 'gain', during[0])
      running.setParam('p', ACTIVE_PARAM, during[1])
      build.setTarget.setParamAt('g', 'gain', Float64Array.of(during[0]))
      build.setTarget.setParamAt('p', ACTIVE_PARAM, Float64Array.of(during[1]))
    }
    const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    const before = next.running().copies.filter((lanes) => lanes.length > 0).length
    if (after !== null) {
      next.setParam('g', 'gain', after[0])
      next.setParam('p', ACTIVE_PARAM, after[1])
    }
    let steps = 0
    while (!build.finished) {
      build.advance(1, true)
      if (++steps % 3 === 0) {
        next.noteOn(60 + (steps % 12), 0.8)
        next.render(BLOCK)
      }
    }
    next.render(BLOCK)
    return { all: copies(next, bound), before }
  }

  for (const [name, during, after, expected] of [
    ['a set after the install', null, [0.2, 0], [Math.fround(0.2), 0]],
    ['a set while the build is pending', [0.1, 0], null, [Math.fround(0.1), 0]],
  ] as const) {
    it(`${name}: every voice, built before the install or after it, as the unbound value is`, () => {
      const unbound = sequence(false, during, after)
      const bound = sequence(true, during, after)
      expect(bound.before).toBeLessThan(bound.all.length)
      expect(unbound.all).toEqual(unbound.all.map(() => expected))
      expect(bound.all).toEqual(unbound.all)
    })
  }
})
