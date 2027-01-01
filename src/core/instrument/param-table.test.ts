import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES, fromSlider, requireNodeDefinition, scaleCurve, snapToStep, toSlider } from '../dsp'
import { type Patch, type PatchConnection, type PatchNode, canConnect } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { type RunningNode, type RunningStage, instantiateStage, runStage, setStageParam, stageContext } from './executor'
import { compileGraphPlan } from './plan'
import { heardPatch } from './fixtures/heard'
import { BufferPool } from './pool'

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

/**
 * A graph's stage, run one block at a time: `node(id)` is a running node, whose `values` and `buffers` the test reads. Every output nothing
 * reads goes to a sink (`heardPatch`): a node no sink reads does not run (ADR-0008 rule 7).
 */
const running = (patch: Patch, frames = FRAMES) => {
  const plan = compileGraphPlan(heardPatch(patch), { sampleRate: RATE })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage: RunningStage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  stage.context.frames = frames
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  return { plan, stage, automation, node: (id: string): RunningNode => stage.byId.get(id)!, run: () => runStage(stage) }
}

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })

/** A wire `from.port` → `to.port`; a route when `route` is given. */
const wire = (id: string, from: string, to: string, route?: { readonly depth: number; readonly polarity?: 'unipolar' | 'bipolar' }): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(route ? { role: 'route' as const, ...route } : {}) }
}

/** Controls of three meanings by their range: unipolar (0..1), bipolar (−1..1) and a plain value (0..10). */
const uni = (id: string, value: number) => node(id, 'control', { value, min: 0, max: 1 })
const bi = (id: string, value: number) => node(id, 'control', { value, min: -1, max: 1 })
const plain = (id: string, value: number) => node(id, 'control', { value, min: 0, max: 10 })

const GAIN = requireNodeDefinition('gain').params[0]!
const CUTOFF = requireNodeDefinition('filter').params.find((spec) => spec.id === 'cutoff')!
/**
 * Block-rate parameters, for the block's rules since the gain, the cutoff and the detune are audio rate: a pan (linear, 0.01 a step)
 * and a delay's time (logarithmic; the filter's resonance until I5 made it `res`, 0 to 1 and straight).
 */
const PAN = requireNodeDefinition('pan').params[0]!
const TIME = requireNodeDefinition('delay').params.find((spec) => spec.id === 'time')!
/** Whether the engine snaps a parameter (ADR-0004 "The value of a parameter" rule 6): options, a boolean, a stepped count. */
const means = (spec: typeof GAIN) => spec.options !== undefined || (spec.step !== undefined && spec.smoothMs === 0) || (spec.step === 1 && spec.min === 0 && spec.max === 1)
/** The formula of ADR-0004 for one parameter, through `param-scale.ts`'s own functions. */
const formula = (spec: typeof GAIN, base: number, sum: number) => {
  const value = fromSlider(spec, Math.min(1, Math.max(0, toSlider(spec, base) + sum)))
  return means(spec) ? snapToStep(spec, value) : value
}

/** A gain whose `gain` (stored `stored`) takes the given sources and wires; the value after one block. */
const gainAfter = (stored: number, sources: PatchNode[], wires: PatchConnection[]): number => {
  const graph = running({ nodes: [node('g', 'gain', { gain: stored }), ...sources], connections: wires })
  graph.run()
  return graph.node('g').values[0]!
}

describe('the value of a parameter with routes (ADR-0004)', () => {
  it('is the knob’s position plus depth × source on the knob’s scale, bit for bit as param-scale.ts gives it', () => {
    expect(gainAfter(1, [uni('u', 0.5)], [wire('r', 'u.out', 'g.param:gain', { depth: 0.4 })])).toBe(formula(GAIN, 1, 0.4 * 0.5))
    // A logarithmic knob: a quarter of the travel is a fixed interval in octaves.
    const graph = running({ nodes: [node('f', 'filter', { cutoff: 1000 }), uni('u', 1)], connections: [wire('r', 'u.out', 'f.param:cutoff', { depth: 0.25 })] })
    graph.run()
    const cutoff = graph.node('f').values[1]!
    expect(cutoff).toBe(formula(CUTOFF, 1000, 0.25))
    expect(Math.log2(cutoff / 1000)).toBeCloseTo(0.25 * Math.log2(20000 / 20), 9)
  })

  it('adds routes in normalized space and clamps once: the order of the routes never matters, bit for bit', () => {
    const sources = [uni('a', 0.7), bi('b', -0.3), plain('c', 0.11)]
    const routes = [wire('ra', 'a.out', 'g.param:gain', { depth: 0.3 }), wire('rb', 'b.out', 'g.param:gain', { depth: 0.61 }), wire('rc', 'c.out', 'g.param:gain', { depth: -0.17 })]
    const forward = gainAfter(0.7, sources, routes)
    expect(gainAfter(0.7, [...sources].reverse(), [...routes].reverse())).toBe(forward)
    expect(gainAfter(0.7, sources, [routes[1]!, routes[2]!, routes[0]!])).toBe(forward)
    // Depths whose double sum depends on its order ((0.1 + 0.2) + 0.3 is not (0.3 + 0.2) + 0.1): still the same bit for bit.
    const ones = [plain('a', 1), plain('b', 1), plain('c', 1)]
    const tenths = [wire('ra', 'a.out', 'g.param:gain', { depth: 0.1 }), wire('rb', 'b.out', 'g.param:gain', { depth: 0.2 }), wire('rc', 'c.out', 'g.param:gain', { depth: 0.3 })]
    expect(gainAfter(0, ones, tenths)).toBe(gainAfter(0, ones, [...tenths].reverse()))
    // Clamped once, after the sum: from 0.75 of the travel, +0.6 passes the top on the way and −0.5 brings the sum back
    // inside, to 0.85, in either order; a clamp after each route would give 0.5 one way and 0.85 the other.
    const pair = [uni('a', 1), uni('b', 1)]
    const across = [wire('ra', 'a.out', 'g.param:gain', { depth: 0.6 }), wire('rb', 'b.out', 'g.param:gain', { depth: -0.5 })]
    expect(gainAfter(1.5, pair, across)).toBe(formula(GAIN, 1.5, 0.6 - 0.5))
    expect(gainAfter(1.5, pair, [...across].reverse())).toBe(formula(GAIN, 1.5, 0.6 - 0.5))
    expect(gainAfter(1.5, pair, across)).toBeCloseTo(1.7, 12)
    // A sum past the top stays clamped there.
    expect(gainAfter(1.5, pair, [wire('ra', 'a.out', 'g.param:gain', { depth: 1 }), wire('rb', 'b.out', 'g.param:gain', { depth: -0.5 })])).toBe(2)
  })

  it('a base the knob’s scale cannot place takes the knob’s bottom: a negative binding on a logarithmic knob, and on a linear one', () => {
    // A cutoff bound to a signal, with a route on top: 500, then −10, whose logarithm is not a number.
    const graph = running({ nodes: [node('f', 'filter', { cutoff: 1000 }), node('k', 'trackIn'), uni('u', 0.5)], connections: [wire('b', 'k.out', 'f.param:cutoff'), wire('r', 'u.out', 'f.param:cutoff', { depth: 0.1 })] })
    const feed = (value: number) => {
      graph.stage.context.input = [new Float32Array(FRAMES).fill(value)]
      graph.run()
      return graph.node('f').values[1]!
    }
    expect(feed(500)).toBe(formula(CUTOFF, 500, 0.05))
    expect(feed(-10)).toBe(CUTOFF.min)
    expect(feed(0)).toBe(CUTOFF.min) // as a base of 0 does (its logarithm is −∞)
    // A base that is not finite keeps the last target, as a binding alone does.
    expect(feed(500)).toBe(formula(CUTOFF, 500, 0.05))
    expect(feed(Number.NaN)).toBe(formula(CUTOFF, 500, 0.05))
    // A linear knob: below its bottom, clamped there.
    const gain = running({ nodes: [node('g', 'gain'), node('k', 'trackIn'), uni('u', 0.5)], connections: [wire('b', 'k.out', 'g.param:gain'), wire('r', 'u.out', 'g.param:gain', { depth: 0.1 })] })
    gain.stage.context.input = [new Float32Array(FRAMES).fill(-3)]
    gain.run()
    expect(gain.node('g').values[0]).toBe(0)
  })

  it('a bipolar route on a knob at its top loses half its swing', () => {
    const at = (source: number) => gainAfter(2, [bi('b', source)], [wire('r', 'b.out', 'g.param:gain', { depth: 1 })])
    expect(at(0.5)).toBe(2) // the upper half is clamped away
    expect(at(1)).toBe(2)
    expect(at(-0.5)).toBe(formula(GAIN, 2, -0.5))
    expect(at(-0.5)).toBeCloseTo(1, 12)
    expect(at(-1)).toBe(0)
  })

  it('takes its polarity from the source’s meaning: a unipolar source pushes up, a bipolar one swings both ways', () => {
    expect(gainAfter(1, [uni('u', 0)], [wire('r', 'u.out', 'g.param:gain', { depth: 0.5 })])).toBe(1) // at rest at 0
    expect(gainAfter(1, [bi('b', 0)], [wire('r', 'b.out', 'g.param:gain', { depth: 0.5 })])).toBe(1) // at rest in the middle
    expect(gainAfter(1, [bi('b', -1)], [wire('r', 'b.out', 'g.param:gain', { depth: 0.5 })])).toBe(formula(GAIN, 1, -0.5))
  })

  it('and by the route’s override: unipolar to bipolar is 2s − 1, bipolar to unipolar (s + 1) / 2', () => {
    expect(gainAfter(1, [uni('u', 0.25)], [wire('r', 'u.out', 'g.param:gain', { depth: 0.5, polarity: 'bipolar' })])).toBe(formula(GAIN, 1, 0.5 * (2 * 0.25 - 1)))
    expect(gainAfter(1, [bi('b', -0.5)], [wire('r', 'b.out', 'g.param:gain', { depth: 0.5, polarity: 'unipolar' })])).toBe(formula(GAIN, 1, 0.5 * ((-0.5 + 1) / 2)))
    // An override that names the source's own polarity changes nothing.
    expect(gainAfter(1, [uni('u', 0.25)], [wire('r', 'u.out', 'g.param:gain', { depth: 0.5, polarity: 'unipolar' })])).toBe(formula(GAIN, 1, 0.5 * 0.25))
  })

  it('reads a `value` and a `pitch` source raw: depth × source, whatever the override', () => {
    // A control's output is float32, as every signal is.
    expect(gainAfter(0.2, [plain('v', 0.3)], [wire('r', 'v.out', 'g.param:gain', { depth: 0.5 })])).toBe(formula(GAIN, 0.2, 0.5 * Math.fround(0.3)))
    expect(gainAfter(0.2, [plain('v', 0.3)], [wire('r', 'v.out', 'g.param:gain', { depth: 0.5, polarity: 'bipolar' })])).toBe(formula(GAIN, 0.2, 0.5 * Math.fround(0.3)))
    // Hz to MIDI carries `pitch`: 440 Hz is 69, read as 69 (a depth of 0.005 adds 0.345 of the travel).
    const pitch = [node('hz', 'control', { value: 440, min: 20, max: 20000 }), node('m', 'hzToMidi')]
    expect(gainAfter(0.2, pitch, [wire('in', 'hz.out', 'm.hz'), wire('r', 'm.out', 'g.param:gain', { depth: 0.005 })])).toBe(formula(GAIN, 0.2, 0.005 * 69))
  })

  it('records each route’s shape in the plan from its source’s meaning (every meaning a port of the registry carries)', () => {
    const plan = compileGraphPlan(
      {
        nodes: [
          node('g', 'gain'), node('in', 'trackIn'), node('l', 'lfo'), node('sc', 'schmitt'), node('e', 'edge'), node('m', 'hzToMidi'), plain('v', 1),
        ],
        connections: [
          wire('audio', 'in.out', 'g.param:gain', { depth: 0.1 }),
          wire('bipolar', 'l.out', 'g.param:gain', { depth: 0.1, polarity: 'unipolar' }),
          wire('unipolar', 'l.uni', 'g.param:gain', { depth: 0.1, polarity: 'bipolar' }),
          wire('gate', 'sc.out', 'g.param:gain', { depth: 0.1 }),
          wire('trigger', 'e.out', 'g.param:gain', { depth: 0.1, polarity: 'bipolar' }),
          wire('pitch', 'm.out', 'g.param:gain', { depth: 0.1, polarity: 'unipolar' }),
          wire('value', 'v.out', 'g.param:gain', { depth: 0.1 }),
        ],
      },
      { sampleRate: RATE },
    )
    const shapes = Object.fromEntries(plan.stage.nodes.find((candidate) => candidate.id === 'g')!.tables[0]!.routes.map((route) => [route.id, route.shape]))
    expect(shapes).toEqual({ audio: 'as-is', bipolar: 'to-unipolar', unipolar: 'to-bipolar', gate: 'as-is', trigger: 'to-bipolar', pitch: 'as-is', value: 'as-is' })
  })

  it('with bindings, the base is their sum, as it is; a binding alone is the sum with no conversion (no clamp, no snap)', () => {
    expect(gainAfter(1, [plain('a', 0.3), plain('b', 0.4)], [wire('ba', 'a.out', 'g.param:gain'), wire('bb', 'b.out', 'g.param:gain'), wire('r', 'a.out', 'g.param:gain', { depth: 0.2 })])).toBe(
      formula(GAIN, Math.fround(0.3) + Math.fround(0.4), 0.2 * Math.fround(0.3)),
    )
    expect(gainAfter(1, [plain('a', 7)], [wire('ba', 'a.out', 'g.param:gain')])).toBe(7) // past the knob's top: a binding is not clamped
    const detune = running({ nodes: [node('o', 'oscillator'), plain('a', 3.3)], connections: [wire('b', 'a.out', 'o.param:detune')] })
    detune.run()
    expect(detune.node('o').values[2]).toBe(Math.fround(3.3)) // nor snapped to the detune's step
  })

  it('does not snap a step that is the knob’s resolution: a routed pan (0.01, block rate) ramps through fractions of it', () => {
    const offStep = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) > 1e-3
    const graph = running({ nodes: [node('p', 'pan'), plain('a', 1)], connections: [wire('r', 'a.out', 'p.param:pan', { depth: 0.0123 })] })
    graph.run()
    const pan = graph.node('p')
    expect(pan.values[0]).toBe(formula(PAN, 0, 0.0123 * 1))
    expect(offStep(pan.values[0]!)).toBe(true)
    setStageParam(graph.stage, 'a', 'value', 7)
    graph.run()
    const ramp = Array.from(pan.buffers[0]!)
    expect(ramp[FRAMES - 1]).toBe(Math.fround(formula(PAN, 0, 0.0123 * 7)))
    expect(ramp.filter(offStep).length).toBeGreaterThan(FRAMES / 2)
  })

  it('nor at audio rate: a routed detune (1 cent) is the formula at every frame, through fractions of a cent', () => {
    const detune = requireNodeDefinition('oscillator').params[2]!
    expect(detune.rate).toBe('audio')
    const graph = running({ nodes: [node('o', 'oscillator'), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'o.param:detune', { depth: 0.0123 })] })
    const signal = Float32Array.from({ length: FRAMES }, (_, i) => Math.sin(i / 9))
    graph.stage.context.input = [signal]
    graph.run()
    const frames = Array.from(graph.node('o').buffers[2]!)
    // A linear knob through the lanes is `param-scale.ts`'s block arithmetic, bit for bit.
    for (let i = 0; i < FRAMES; i++) expect(frames[i], `frame ${i}`).toBe(Math.fround(formula(detune, 0, 0.0123 * signal[i]!)))
    expect(frames.filter((frame) => !Number.isInteger(frame)).length).toBeGreaterThan(FRAMES / 2)
  })

  it('snaps a stepped count, bound or routed: its target and every frame of its ramp are whole', () => {
    const index = requireNodeDefinition('selector').params[0]!
    expect([index.step, index.smoothMs]).toEqual([1, 0])
    // Bound to a signal: 1.4, then a block ending on 9.6.
    const bound = running({ nodes: [node('s', 'selector', { count: 16 }), node('k', 'trackIn')], connections: [wire('b', 'k.out', 's.param:index')] })
    bound.stage.context.input = [new Float32Array(FRAMES).fill(1.4)]
    bound.run()
    expect(bound.node('s').values[0]).toBe(1)
    bound.stage.context.input = [Float32Array.from({ length: FRAMES }, (_, i) => 1.4 + (8.2 * (i + 1)) / FRAMES)]
    bound.run()
    const steps = Array.from(bound.node('s').buffers[0]!)
    expect(steps[FRAMES - 1]).toBe(10)
    expect(new Set(steps).size).toBeGreaterThan(5) // a ramp through the counts, not a jump
    for (const frame of steps) expect(Number.isInteger(frame), String(frame)).toBe(true)
    // Routed: the formula's target, snapped, and whole frames.
    const routed = running({ nodes: [node('s', 'selector', { index: 2, count: 16 }), uni('u', 0)], connections: [wire('r', 'u.out', 's.param:index', { depth: 0.5 })] })
    routed.run()
    setStageParam(routed.stage, 'u', 'value', 1)
    routed.run()
    const routedSteps = Array.from(routed.node('s').buffers[0]!)
    expect(routedSteps[FRAMES - 1]).toBe(formula(index, 2, 0.5))
    for (const frame of routedSteps) expect(Number.isInteger(frame), String(frame)).toBe(true)
  })

  it('an option takes the block’s last frame, rounded to an index, as its value and never ramps', () => {
    // No socket reaches an option today (options have none); a wire made outside the patcher still compiles, and the rule holds.
    const graph = running({ nodes: [node('f', 'filter', { mode: 0 }), node('k', 'trackIn')], connections: [wire('b', 'k.out', 'f.param:mode')] })
    const input = new Float32Array(FRAMES)
    graph.stage.context.input = [input]
    input.fill(0.2)
    input[FRAMES - 1] = 1.6
    graph.run()
    expect(graph.node('f').values[0]).toBe(2) // rounded to an index, on a binding as on a route
    input.fill(3)
    input[FRAMES - 1] = 1
    graph.run()
    expect(graph.node('f').values[0]).toBe(1)
    expect(graph.node('f').buffers[0]).toBeNull()
    // And routed: the formula at the last frame, snapped to an option.
    const routed = running({ nodes: [node('f', 'filter', { mode: 0 }), uni('u', 0.3)], connections: [wire('r', 'u.out', 'f.param:mode', { depth: 1 })] })
    routed.run()
    setStageParam(routed.stage, 'u', 'value', 0.9)
    routed.run()
    const mode = requireNodeDefinition('filter').params[0]!
    expect(routed.node('f').values[0]).toBe(formula(mode, 0, 0.9))
    expect(Number.isInteger(routed.node('f').values[0])).toBe(true)
    expect(routed.node('f').buffers[0]).toBeNull()
  })

  it('a `bindingsOnly` parameter refuses a route, in the patcher and in the plan; it takes a binding', () => {
    const patch: Patch = { nodes: [node('add', 'add'), uni('u', 0.5)], connections: [wire('r', 'u.out', 'add.param:b', { depth: 0.5 })] }
    const unwired: Patch = { ...patch, connections: [] }
    expect(canConnect(unwired, { node: 'u', port: 'out' }, { node: 'add', port: 'param:b' }, [], { role: 'route' })).toBe(false)
    expect(canConnect(unwired, { node: 'u', port: 'out' }, { node: 'add', port: 'param:b' })).toBe(true)
    const plan = compileGraphPlan(patch, { sampleRate: RATE })
    expect(plan.stage.nodes.find((candidate) => candidate.id === 'add')!.tables).toEqual([])
    const bound = compileGraphPlan({ ...patch, connections: [wire('b', 'u.out', 'add.param:b')] }, { sampleRate: RATE })
    expect(bound.stage.nodes.find((candidate) => candidate.id === 'add')!.tables.map((table) => table.bindings.length)).toEqual([1])
  })

  it('a routed parameter keeps setParam: a set changes its base, and at block rate the next block ramps to the new target', () => {
    const graph = running({ nodes: [node('p', 'pan', { pan: 0 }), uni('u', 0.5)], connections: [wire('r', 'u.out', 'p.param:pan', { depth: 0.2 })] })
    graph.run()
    const pan = graph.node('p')
    expect(pan.values[0]).toBe(formula(PAN, 0, 0.1))
    setStageParam(graph.stage, 'p', 'pan', -0.5)
    graph.run()
    expect(pan.buffers[0]![0]).toBeCloseTo(formula(PAN, 0, 0.1) + (formula(PAN, -0.5, 0.1) - formula(PAN, 0, 0.1)) / FRAMES, 6)
    expect(pan.values[0]).toBe(formula(PAN, -0.5, 0.1))
  })

  it('and at audio rate the next block is the new formula from its first frame: a gain whose sources hold still takes it with no buffer (`setStageParam`, the jump; a set from outside ramps through `Automation`: `smoothing.test.ts`)', () => {
    const graph = running({ nodes: [node('g', 'gain', { gain: 1 }), uni('u', 0.5)], connections: [wire('r', 'u.out', 'g.param:gain', { depth: 0.2 })] })
    graph.run()
    const gain = graph.node('g')
    expect([gain.values[0], gain.buffers[0]]).toEqual([formula(GAIN, 1, 0.1), null])
    setStageParam(graph.stage, 'g', 'gain', 0.5)
    graph.run()
    expect([gain.values[0], gain.buffers[0]]).toEqual([formula(GAIN, 0.5, 0.1), null])
  })

  it('a curve on a routed block-rate parameter is its base frame by frame, and the routes’ sum ramps across the block (I2 decision 7)', () => {
    expect(scaleCurve(TIME)).toBe('log')
    const graph = running({ nodes: [node('d', 'delay', { time: 0.75 }), uni('u', 0.2)], connections: [wire('r', 'u.out', 'd.param:time', { depth: 0.5 })] })
    graph.run()
    setStageParam(graph.stage, 'u', 'value', 0.6)
    const curve = Float64Array.from({ length: FRAMES }, (_, i) => 0.5 + 0.01 * i)
    graph.automation.set('d', 'time', curve)
    graph.run()
    const buffer = graph.node('d').buffers[0]!
    const [from, to] = [0.5 * Math.fround(0.2), 0.5 * Math.fround(0.6)]
    for (const i of [0, 1, 63, FRAMES - 1]) {
      const sum = from + ((to - from) * (i + 1)) / FRAMES
      expect(buffer[i], `frame ${i}`).toBe(Math.fround(formula(TIME, curve[i]!, sum)))
    }
    expect(graph.node('d').values[0]).toBe(formula(TIME, curve[FRAMES - 1]!, to))
    // Once the curve ends, its last frame is the base.
    graph.automation.clear()
    graph.run()
    graph.run()
    expect(graph.node('d').values[0]).toBe(formula(TIME, Math.fround(curve[FRAMES - 1]!), to))
  })
})
