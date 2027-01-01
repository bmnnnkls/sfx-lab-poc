import { describe, expect, it } from 'vitest'
import { createTrackExpression } from '../midi'
import { noteGraphFrom } from '../patch'
import { defaultVoiceSettings } from '../project'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { INSTANCES_PER_UNIT } from './graph-build'
import { Instrument } from './instrument'
import { VOICE_UNITS_PER_LANE, instrumentBuild, joinUnits } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { nodeUnits } from './stage-build'
import { SPARE_VOICES } from './voice-pool'

/*
 * A build of a plan (ADR-0010 rule 2): its parts made step by step within a budget of units, the same nodes in the same order as a
 * build at once, so a graph made from a build in slices renders bit for bit as one made at once.
 */

const RATE = 48000

const voicePatch = noteGraphFrom(
  [
    { id: 'note', type: 'note' },
    { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
    { id: 'env', type: 'envelope' },
    { id: 'amp', type: 'gain', params: { gain: 0.3 } },
    { id: 'pan', type: 'pan', params: { pan: 0.3 } },
    { id: 'echo', type: 'delay', params: { time: 0.01, feedback: 0.5 } },
    { id: 'out', type: 'output' },
  ],
  ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>pan.in', 'pan.out>echo.in', 'echo.out>out.in'],
)

const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Int32Array(a.buffer, a.byteOffset, a.length)
  const y = new Int32Array(b.buffer, b.byteOffset, b.length)
  return x.length === y.length && x.every((bits, i) => bits === y[i])
}

describe('an instrument build', () => {
  const voices = { ...defaultVoiceSettings(3), unison: { ...defaultVoiceSettings().unison, lanes: 2 } }
  const plan = compileInstrumentPlan(voicePatch, { sampleRate: RATE, voiceWidth: 2 })

  it('counts every node’s units, each voice’s assembly, the automation over the instances, the mix and the install', () => {
    const build = instrumentBuild(plan, RATE, voices, new SampleBank())
    // The three voices and the spares, two lanes each.
    const slots = 3 + SPARE_VOICES
    const copies = slots * 2
    // The automation is wired over the first voice's lanes; each other voice joins it (I4a step 4: they are built after the install).
    const stage = (nodes: typeof plan.voice.nodes): number => nodes.reduce((sum, node) => sum + nodeUnits(node), 0)
    // The automation: a unit per `INSTANCES_PER_UNIT` instances, nodes of a stage grouped up to it, a node of more copies alone.
    const wiring = (nodes: number, each: number): number => {
      const perChunk = each >= INSTANCES_PER_UNIT ? 1 : Math.floor(INSTANCES_PER_UNIT / each)
      let units = 0
      for (let from = 0; from < nodes; from += perChunk) units += Math.max(1, Math.ceil((Math.min(perChunk, nodes - from) * each) / INSTANCES_PER_UNIT))
      return units
    }
    const automation = wiring(plan.global.nodes.length, 1) + wiring(plan.shared.nodes.length, 1) + wiring(plan.voice.nodes.length, 2)
    const joins = (slots - 1) * joinUnits(plan.voice.nodes.length, 2)
    const install = 1 + Math.ceil(slots / INSTANCES_PER_UNIT)
    expect(build.total).toBe(stage(plan.global.nodes) + stage(plan.shared.nodes) + copies * stage(plan.voice.nodes) + slots * 2 * VOICE_UNITS_PER_LANE + automation + joins + 2 + install)
  })

  it('places at most the budget a call, and a step bigger than the budget only alone: a single create', () => {
    const build = instrumentBuild(plan, RATE, voices, new SampleBank())
    const creates = [...plan.global.nodes, ...plan.shared.nodes, ...plan.voice.nodes].map(nodeUnits)
    let calls = 0
    // Up to the install and past it: the voices after the install are made by the calls after it.
    while (!build.finished) {
      const placed = build.advance(5, true)
      expect(placed).toBeGreaterThan(0)
      // The delay's units (shared, at the voices' two channels) are one create, a step on its own.
      if (placed > 5) expect(creates).toContain(placed)
      calls++
    }
    expect(build.placed).toBe(build.total)
    expect(calls).toBeGreaterThanOrEqual(Math.ceil(build.total / 18))
    // Without `alone` a step that doesn't fit waits, even when nothing was placed.
    const waiting = instrumentBuild(plan, RATE, voices, new SampleBank())
    expect(waiting.advance(0, false)).toBe(0)
    expect(waiting.placed).toBe(0)
  })

  it('makes an instrument that renders bit for bit as one built at once, in slices of any size', () => {
    const render = (instrument: Instrument): Float32Array => {
      const out = new Float32Array(40 * 128 * 2)
      instrument.noteOn(60, 1)
      instrument.noteOn(64, 0.7)
      for (let b = 0; b < 40; b++) {
        if (b === 20) instrument.noteOff(60)
        const mix = instrument.render(128)
        out.set((mix[0] as Float32Array).subarray(0, 128), b * 256)
        out.set((mix[1] ?? mix[0] as Float32Array).subarray(0, 128), b * 256 + 128)
      }
      return out
    }
    const make = (budget: number | null): Instrument => {
      const samples = new SampleBank()
      const expression = createTrackExpression()
      const build = budget === null ? undefined : instrumentBuild(plan, RATE, voices, samples, expression)
      while (build && !build.ready) build.advance(budget as number, true)
      const instrument = new Instrument(plan, RATE, voices, samples, 120, expression, createNonFiniteCount(), undefined, build)
      // The voices left after the install, built into it (I4a step 4).
      while (build && !build.finished) build.advance(budget as number, true)
      return instrument
    }
    const once = render(make(null))
    expect(once.some((value) => Math.abs(value) > 1e-3)).toBe(true)
    for (const budget of [1, 7, 23]) expect(sameBits(render(make(budget)), once), `slices of ${budget}`).toBe(true)
  })

  it('is refused by an instrument for other voices, or before it is ready', () => {
    const samples = new SampleBank()
    const build = instrumentBuild(plan, RATE, voices, samples)
    expect(() => new Instrument(plan, RATE, voices, samples, 120, undefined, createNonFiniteCount(), undefined, build)).toThrow(/not ready/)
    build.complete()
    expect(() => new Instrument(plan, RATE, { ...voices, count: 4 }, samples, 120, undefined, createNonFiniteCount(), undefined, build)).toThrow(/other voices/)
  })
})

describe('build units', () => {
  it('are one a light instance, and what a heavy create declares: more at a higher rate for a line of a fixed time', () => {
    const graph = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'echo', type: 'delay' },
        { id: 'pong', type: 'pingPong' },
        { id: 'verb', type: 'reverb' },
        { id: 'pan', type: 'pan' },
        { id: 'amp', type: 'gain' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>echo.in', 'echo.out>pong.in', 'pong.out>verb.in', 'verb.out>pan.in', 'pan.out>amp.in', 'amp.out>out.in'],
    )
    const units = (rate: number) => {
      const plan = compileGraphPlan(graph, { sampleRate: rate }, 2, 2)
      return Object.fromEntries(plan.stage.nodes.map((node) => [node.type, nodeUnits(node)]))
    }
    // The reverb is lifted: one instance per channel of what reaches it, two here.
    expect(units(48000)).toMatchObject({ trackIn: 2, delay: 18, pingPong: 18, reverb: 10, pan: 3, gain: 2, trackOut: 1 })
    expect(units(96000)).toMatchObject({ delay: 36, pingPong: 36, reverb: 20, pan: 3 })
  })
})

describe('the sets kept during a build', () => {
  it('are played by the build a set a step, before the install, each step a set’s units', () => {
    const plan = compileGraphPlan(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>amp.in', 'amp.out>out.in']), { sampleRate: RATE }, 1, 2)
    const played: string[] = []
    let left = 3
    const source = {
      get count() {
        return left
      },
      playNext: (target: { setParamAt(nodeId: string, paramId: string, values: Float64Array): void }) => {
        target.setParamAt('amp', 'gain', Float64Array.of(left / 10))
        played.push(`set ${left--}`)
      },
    }
    const build = fxGraphBuild(plan, RATE, new SampleBank())
    build.replayFrom(source)
    const steps: number[] = []
    while (!build.ready) {
      const before = played.length
      const placed = build.advance(1, true)
      steps.push(placed)
      if (played.length > before) expect(placed).toBe(1)
    }
    expect(played).toEqual(['set 3', 'set 2', 'set 1'])
    expect(Math.max(...steps)).toBeLessThanOrEqual(2)
    const fx = new FxGraph(plan, RATE, new SampleBank(), 120, createNonFiniteCount(), build)
    // The last set played (0.1) is the gain the graph starts with, at once.
    const out = fx.process([new Float32Array(128).fill(1)], 128)
    expect((out[0] as Float32Array)[0]).toBeCloseTo(0.1, 6)
  })
})

describe('an insert graph build', () => {
  it('makes a graph that runs bit for bit as one built at once', () => {
    const graph = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.003, feedback: 0.7 } }, { id: 'verb', type: 'reverb' }, { id: 'out', type: 'trackOut' }],
      ['in.out>echo.in', 'echo.out>verb.in', 'verb.out>out.in'],
    )
    const plan = compileGraphPlan(graph, { sampleRate: RATE }, 1, 2)
    const input = [Float32Array.from({ length: 128 }, (_, i) => Math.sin(i / 5))]
    const run = (budget: number | null): Float32Array => {
      const samples = new SampleBank()
      const build = budget === null ? undefined : fxGraphBuild(plan, RATE, samples)
      while (build && !build.ready) build.advance(budget as number, true)
      const fx = new FxGraph(plan, RATE, samples, 120, createNonFiniteCount(), build)
      const out = new Float32Array(20 * 256)
      for (let b = 0; b < 20; b++) {
        const channels = fx.process(b < 3 ? input : [new Float32Array(128)], 128)
        out.set((channels[0] as Float32Array).subarray(0, 128), b * 256)
        out.set((channels[1] as Float32Array).subarray(0, 128), b * 256 + 128)
      }
      return out
    }
    const once = run(null)
    expect(sameBits(run(1), once)).toBe(true)
    expect(sameBits(run(4), once)).toBe(true)
  })
})
