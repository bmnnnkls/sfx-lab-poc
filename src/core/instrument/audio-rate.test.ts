import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, fromSlider, nodeDefinitions, requireNodeDefinition, toSlider } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { type RunningNode, type RunningStage, instantiateStage, restartStage, runStage, setStageParam, stageContext } from './executor'
import { RunningTable } from './param-table'
import { compileGraphPlan } from './plan'
import { heardPatch } from './fixtures/heard'
import { BufferPool } from './pool'
import { createNonFiniteCount } from './sanitize'

/*
 * Audio-rate parameters (ADR-0004 "Rates and smoothing" rule 2, I2 decision 4, step 5): the oscillator's `pitch` (its
 * `frequency` until I3b step 5) and `detune`, the filter's `cutoff`, the gain's `gain`, and the sampler's and the comb's `pitch`
 * are the formula at every frame whenever a wire moves them, with no ramp; a source that holds still through a block leaves the
 * node with no buffer and the value a knob shows.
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
 * A graph's stage whose `Track in` nodes read `signal`: `run(signal)` runs one block of its length. Every output nothing reads goes to a
 * sink (`heardPatch`): a node no sink reads does not run (ADR-0008 rule 7).
 */
const driven = (patch: Patch) => {
  const plan = compileGraphPlan(heardPatch(patch), { sampleRate: RATE })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage: RunningStage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  return {
    stage,
    automation,
    node: (id: string): RunningNode => stage.byId.get(id)!,
    /** A node's first output, as its last run left it. */
    output: (id: string): Float32Array => stage.byId.get(id)!.ios[0]!.outputs[0]![0]!,
    run: (signal: Float32Array) => {
      stage.context.frames = signal.length
      stage.context.input = [signal]
      runStage(stage)
    },
  }
}

const GAIN = requireNodeDefinition('gain').params[0]!
const CUTOFF = requireNodeDefinition('filter').params[1]!
const PITCH = requireNodeDefinition('oscillator').params[1]!
const DETUNE = requireNodeDefinition('oscillator').params[2]!

/** ADR-0004's formula through `param-scale.ts`'s own functions (`Math.log`, `**`), in doubles: the reference. */
const formula = (spec: typeof GAIN, base: number, sum: number) => fromSlider(spec, Math.min(1, Math.max(0, toSlider(spec, base) + sum)))

/** A float32 frame of the fast lanes against the reference: float32's rounding and `fast-math.ts`'s bound (exp2 3e-9, log2 through the scale 1e-9). */
const FAST = 2 ** -24 + 5e-9

const sine = (frames: number, hz: number, at = 0, amplitude = 1) => Float32Array.from({ length: frames }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * (at + i)) / RATE))

describe('the audio-rate parameters', () => {
  it('are the four of decision 4 (the oscillator’s pitch in place of its frequency since I3b step 5), the pitches of the sampler and the comb (I3b step 4) and the oscillator’s width (I5 step 5), and no other parameter of the registry', () => {
    const audio = nodeDefinitions.flatMap((definition) => definition.params.filter((spec) => spec.rate === 'audio').map((spec) => `${definition.type}.${spec.id}`))
    expect(audio.sort()).toEqual(['comb.pitch', 'filter.cutoff', 'gain.gain', 'oscillator.detune', 'oscillator.pitch', 'oscillator.width', 'sampler.pitch'])
    const plan = compileGraphPlan({ nodes: [node('g', 'gain'), node('p', 'pan'), node('k', 'trackIn')], connections: [wire('a', 'k.out', 'g.param:gain'), wire('b', 'k.out', 'p.param:pan')] }, { sampleRate: RATE })
    expect(plan.stage.nodes.flatMap((planNode) => planNode.tables.map((table) => `${planNode.id}:${table.rate}`))).toEqual(['g:audio', 'p:block'])
  })

  describe('a stepped count at audio rate (none in the registry; the rule holds) snaps every frame, on a binding as on a route (ADR-0004 rule 6)', () => {
    /** A count of 0..16 (step 1, `smoothMs: 0`) at audio rate, fed by `bindings` or by a route from `routed`, stored at 8. */
    const count = (bindings: Float32Array[], routed: Float32Array | null) => {
      const buffer = new Float32Array(FRAMES)
      const views = [...bindings, ...(routed ? [routed] : []), buffer]
      const table = new RunningTable(
        {
          param: 0,
          bindings: bindings.map((_, k) => k),
          routes: routed ? [{ id: 'r', source: bindings.length, depth: 0.5, shape: 'as-is' }] : [],
          scale: { curve: 'linear', min: 0, max: 16, step: 1 },
          whole: false,
          rate: 'audio',
          smoothMs: 0,
          curve: false,
          buffer: views.length - 1,
        },
        8,
        (index) => views[index]!,
      )
      const values = Float64Array.of(8)
      const buffers: Array<Float32Array | null> = [null]
      table.run(values, buffers, null, FRAMES, false)
      const during = values[0]!
      table.commit(values)
      return { buffer, frame: buffers[0], during, after: values[0]! }
    }
    const wave = Float32Array.from({ length: FRAMES }, (_, i) => Math.sin(i / 20))
    const whole = (frames: Float32Array) => Array.from(frames).every((frame) => Number.isInteger(frame))

    it('a route', () => {
      const { buffer, frame, after } = count([], wave)
      expect(frame).toBe(buffer)
      for (let i = 0; i < FRAMES; i++) expect(buffer[i], `frame ${i}`).toBe(Math.round(Math.min(1, Math.max(0, 0.5 + 0.5 * wave[i]!)) * 16))
      expect(new Set(buffer).size).toBeGreaterThan(8)
      expect(after).toBe(buffer[FRAMES - 1])
    })

    it('one binding that moves: its frames copied and snapped, never its own buffer handed over (3.3 + a sine commits 3, as at block rate)', () => {
      const source = Float32Array.from(wave, (s, i) => (i === FRAMES - 1 ? 3.3 : 3.3 + s))
      const { buffer, frame, during, after } = count([source], null)
      expect(frame).toBe(buffer)
      expect(frame).not.toBe(source)
      for (let i = 0; i < FRAMES; i++) expect(buffer[i], `frame ${i}`).toBe(Math.round(source[i]!))
      expect(whole(buffer)).toBe(true)
      expect([during, after]).toEqual([buffer[0], 3])
    })

    it('one binding that holds still: its value snapped, no buffer', () => {
      expect(count([new Float32Array(FRAMES).fill(3.3)], null)).toMatchObject({ frame: null, during: 3, after: 3 })
    })

    it('several bindings that move: their sum snapped at every frame', () => {
      const { buffer, frame, after } = count([wave, new Float32Array(FRAMES).fill(5.4)], null)
      expect(frame).toBe(buffer)
      for (let i = 0; i < FRAMES; i++) expect(buffer[i], `frame ${i}`).toBe(Math.round(Math.fround(0 + wave[i]! + Math.fround(5.4))))
      expect(after).toBe(buffer[FRAMES - 1])
    })
  })

  it('an option or a boolean stays a block’s value whatever its rate (no table of the registry has one; the rule holds)', () => {
    const view = () => new Float32Array(FRAMES)
    const table = (whole: boolean) => new RunningTable({ param: 0, bindings: [0], routes: [], scale: { curve: 'linear', min: 0, max: 3, step: whole ? 1 : 0 }, whole, rate: 'audio', smoothMs: 0, curve: false, buffer: 1 }, 0, view)
    expect([table(true).audio, table(false).audio]).toEqual([false, true])
  })
})

describe('a source that holds still through a block: no buffer, and the value a knob shows (ADR-0005: null when constant)', () => {
  it('one knob bound to a gain, block after block, and when it is turned by `setStageParam`, the jump: a step at the block (a set from outside ramps through `Automation`: `smoothing.test.ts`)', () => {
    const graph = driven({ nodes: [node('g', 'gain'), node('c', 'control', { value: 0.3, min: 0, max: 2 })], connections: [wire('b', 'c.out', 'g.param:gain')] })
    const gain = graph.node('g')
    for (let block = 0; block < 3; block++) {
      graph.run(new Float32Array(FRAMES))
      expect([gain.values[0], gain.buffers[0]], `block ${block}`).toEqual([Math.fround(0.3), null])
    }
    setStageParam(graph.stage, 'c', 'value', 0.8)
    graph.run(new Float32Array(FRAMES))
    expect([gain.values[0], gain.buffers[0]]).toEqual([Math.fround(0.8), null])
  })

  it('two knobs bound, and knobs bound and routed into a logarithmic cutoff: the block functions’ formula, bit for bit', () => {
    const two = driven({ nodes: [node('g', 'gain'), node('a', 'control', { value: 0.3, min: 0, max: 1 }), node('b', 'control', { value: 0.45, min: 0, max: 1 })], connections: [wire('ba', 'a.out', 'g.param:gain'), wire('bb', 'b.out', 'g.param:gain')] })
    two.run(new Float32Array(FRAMES))
    expect([two.node('g').values[0], two.node('g').buffers[0]]).toEqual([0 + Math.fround(0.3) + Math.fround(0.45), null])
    const cutoff = driven({
      nodes: [node('f', 'filter'), node('k', 'control', { value: 900, min: 20, max: 20000 }), node('u', 'control', { value: 0.4, min: 0, max: 1 })],
      connections: [wire('b', 'k.out', 'f.param:cutoff'), wire('r', 'u.out', 'f.param:cutoff', { depth: 0.25 })],
    })
    cutoff.run(new Float32Array(FRAMES))
    expect([cutoff.node('f').values[1], cutoff.node('f').buffers[1]]).toEqual([formula(CUTOFF, Math.fround(900), 0.25 * Math.fround(0.4)), null])
  })

  it('every frame is compared: a source that ends a block where it began, but moves inside it, moves the parameter', () => {
    const graph = driven({ nodes: [node('g', 'gain'), node('k', 'trackIn')], connections: [wire('b', 'k.out', 'g.param:gain')] })
    const bump = new Float32Array(FRAMES).fill(0.5)
    bump[60] = 0.7
    graph.run(bump)
    expect(graph.node('g').buffers[0]).toBe(graph.output('k'))
  })
})

describe('a source that moves: the formula at every frame', () => {
  it('one binding and no route hands the node its source’s own buffer, uncopied: the value is its first frame, then its last', () => {
    const graph = driven({ nodes: [node('g', 'gain'), node('k', 'trackIn')], connections: [wire('b', 'k.out', 'g.param:gain')] })
    const signal = sine(FRAMES, 200, 0, 0.5)
    graph.run(signal)
    const gain = graph.node('g')
    expect(gain.buffers[0]).toBe(graph.output('k'))
    expect(gain.values[0]).toBe(signal[FRAMES - 1]) // after the block
    // Before the node runs, `values` holds the block's first frame: run the table alone over the same sources.
    gain.tables[0]!.run(gain.values, gain.buffers, null, FRAMES, false)
    expect(gain.values[0]).toBe(signal[0])
  })

  it('several bindings are their sum, frame by frame, added in their order', () => {
    const graph = driven({ nodes: [node('g', 'gain'), node('k', 'trackIn'), node('l', 'lfo', { rate: 7 })], connections: [wire('ba', 'k.out', 'g.param:gain'), wire('bb', 'l.uni', 'g.param:gain')] })
    graph.run(sine(FRAMES, 300, 0, 0.3))
    const k = graph.output('k')
    const l = graph.node('l').ios[0]!.outputs[1]![0]!
    const buffer = graph.node('g').buffers[0]!
    for (let i = 0; i < FRAMES; i++) expect(buffer[i], `frame ${i}`).toBe(Math.fround(0 + k[i]! + l[i]!))
  })

  it('several bindings with no route are their sum as it is, as a binding alone: past the knob’s top, not clamped, and on a logarithmic knob not mapped', () => {
    const graph = driven({ nodes: [node('f', 'filter'), node('k', 'trackIn'), node('c', 'control', { value: 19000, min: 20, max: 20000 })], connections: [wire('ba', 'k.out', 'f.param:cutoff'), wire('bb', 'c.out', 'f.param:cutoff')] })
    const signal = Float32Array.from({ length: FRAMES }, (_, i) => 100 + 30 * i)
    signal[50] = Number.NaN
    graph.run(signal)
    const buffer = graph.node('f').buffers[1]!
    for (let i = 0; i < FRAMES; i++) expect(buffer[i], `frame ${i}`).toBe(i === 50 ? buffer[49] : Math.fround(0 + signal[i]! + 19000))
    expect(buffer[FRAMES - 1]).toBeGreaterThan(CUTOFF.max)
  })

  for (const frames of [128, 100, 7]) {
    it(`a route on a linear knob (the gain) is the formula at every frame, bit for bit, from a graph’s first block on, in blocks of ${frames}`, () => {
      const graph = driven({ nodes: [node('g', 'gain', { gain: 0.6 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'g.param:gain', { depth: 0.3 })] })
      for (let block = 0; block < 12; block++) {
        const signal = sine(frames, 900, block * frames)
        graph.run(signal)
        const gain = graph.node('g')
        const buffer = gain.buffers[0]!
        for (let i = 0; i < frames; i++) expect(buffer[i], `block ${block}, frame ${i}`).toBe(Math.fround(formula(GAIN, 0.6, 0.3 * signal[i]!)))
        expect(gain.values[0]).toBe(formula(GAIN, 0.6, 0.3 * signal[frames - 1]!))
      }
    })
  }

  it('a route on a logarithmic knob (the cutoff) is the formula at every frame within float32’s rounding and fast-math’s bound', () => {
    const graph = driven({ nodes: [node('f', 'filter', { cutoff: 1500 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'f.param:cutoff', { depth: 0.4 })] })
    for (let block = 0; block < 8; block++) {
      const signal = sine(FRAMES, 70, block * FRAMES, 1.3) // past ±1 at its peaks: the clamp at both ends of the knob
      graph.run(signal)
      const buffer = graph.node('f').buffers[1]!
      for (let i = 0; i < FRAMES; i++) {
        const exact = formula(CUTOFF, 1500, 0.4 * signal[i]!)
        expect(Math.abs(buffer[i]! - exact), `block ${block}, frame ${i}`).toBeLessThanOrEqual(exact * FAST)
      }
    }
  })

  it('a moving base under a route goes through log2 per frame; a base at or below 0 is the knob’s bottom, a base that is not a number holds the frame before', () => {
    const graph = driven({
      nodes: [node('f', 'filter'), node('k', 'trackIn'), node('l', 'lfo', { rate: 5 })],
      connections: [wire('b', 'k.out', 'f.param:cutoff'), wire('r', 'l.out', 'f.param:cutoff', { depth: 0.1 })],
    })
    const base = Float32Array.from({ length: FRAMES }, (_, i) => 300 + 20 * i)
    base[10] = 0
    base[11] = -50
    base[40] = Number.NaN
    graph.run(base)
    const l = graph.node('l').ios[0]!.outputs[0]![0]!
    const buffer = graph.node('f').buffers[1]!
    for (let i = 0; i < FRAMES; i++) {
      if (i === 10 || i === 11) expect(buffer[i], `frame ${i}`).toBe(CUTOFF.min)
      else if (i === 40) expect(buffer[i]).toBe(buffer[39])
      else expect(Math.abs(buffer[i]! - formula(CUTOFF, base[i]!, 0.1 * l[i]!)), `frame ${i}`).toBeLessThanOrEqual(formula(CUTOFF, base[i]!, 0.1 * l[i]!) * FAST)
    }
  })

  it('a routes’ sum that is not finite at a frame holds the frame before’s sum', () => {
    const graph = driven({ nodes: [node('g', 'gain', { gain: 1 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'g.param:gain', { depth: 0.2 })] })
    const signal = sine(FRAMES, 500)
    signal[30] = Number.NaN
    signal[31] = Infinity
    graph.run(signal)
    const buffer = graph.node('g').buffers[0]!
    expect(buffer[30]).toBe(buffer[29])
    expect(buffer[31]).toBe(buffer[29])
    expect(buffer[32]).toBe(Math.fround(formula(GAIN, 1, 0.2 * signal[32]!)))
  })

  it('a curve under routes is the base frame by frame, and the routes are read per frame too, not ramped (I2 decision 7)', () => {
    const graph = driven({ nodes: [node('f', 'filter', { cutoff: 1000 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'f.param:cutoff', { depth: 0.3 })] })
    const curve = Float64Array.from({ length: FRAMES }, (_, i) => 500 + 10 * i)
    graph.automation.set('f', 'cutoff', curve)
    const signal = sine(FRAMES, 375)
    graph.run(signal)
    const buffer = graph.node('f').buffers[1]!
    for (let i = 0; i < FRAMES; i++) {
      const exact = formula(CUTOFF, curve[i]!, 0.3 * signal[i]!)
      expect(Math.abs(buffer[i]! - exact), `frame ${i}`).toBeLessThanOrEqual(exact * FAST)
    }
    // Once the curve ends, its last frame is the base; with the routes holding still, the block functions’ formula.
    graph.automation.clear()
    graph.run(new Float32Array(FRAMES).fill(0.5))
    expect([graph.node('f').values[1], graph.node('f').buffers[1]]).toEqual([formula(CUTOFF, Math.fround(curve[FRAMES - 1]!), 0.3 * 0.5), null])
  })

  it('no ramp from before: a restarted stage renders what a running one does, from its first frame', () => {
    const patch: Patch = { nodes: [node('g', 'gain', { gain: 0.4 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'g.param:gain', { depth: 0.5 })] }
    const [restarted, running] = [driven(patch), driven(patch)]
    for (const graph of [restarted, running]) graph.run(new Float32Array(FRAMES).fill(-1))
    restartStage(restarted.stage)
    const signal = sine(FRAMES, 40)
    for (const graph of [restarted, running]) graph.run(signal)
    expect(Array.from(restarted.node('g').buffers[0]!)).toEqual(Array.from(running.node('g').buffers[0]!))
    expect(restarted.node('g').buffers[0]![0]).toBe(Math.fround(formula(GAIN, 0.4, 0.5 * signal[0]!)))
  })

  it('from still to moving and back: no buffer, the formula per frame, no buffer again, each where its sources are', () => {
    const graph = driven({ nodes: [node('g', 'gain', { gain: 1 }), node('k', 'trackIn')], connections: [wire('r', 'k.out', 'g.param:gain', { depth: 0.2 })] })
    const gain = graph.node('g')
    graph.run(new Float32Array(FRAMES).fill(0.25))
    expect([gain.values[0], gain.buffers[0]]).toEqual([formula(GAIN, 1, 0.2 * 0.25), null])
    const signal = sine(FRAMES, 600)
    graph.run(signal)
    expect(gain.buffers[0]![0]).toBe(Math.fround(formula(GAIN, 1, 0.2 * signal[0]!)))
    graph.run(new Float32Array(FRAMES).fill(-0.5))
    expect([gain.values[0], gain.buffers[0]]).toEqual([formula(GAIN, 1, 0.2 * -0.5), null])
  })
})

/**
 * A sweep through a route against a reference worked out independently (I2 step 5's check): the oscillator's phase integral of
 * the formula, in doubles, with `Math.pow`. The tolerance is the error budget of what the contract hands a node, a float32
 * buffer (ADR-0005 `ParamFrame.buffers`), and of `fast-math.ts`: each frame's frequency is within `FAST` of the formula's, so
 * the phase after n frames is within the sum of those errors over the rate, and the output within 2π times that, plus the
 * output's own float32 rounding. Nothing looser: the per-frame errors could all fall one way.
 */
describe('a route on the oscillator’s frequency and on its detune follows a reference sweep', () => {
  const LATE = 2
  const SECONDS = 1.5
  const BLOCKS = Math.round((SECONDS * RATE) / FRAMES)

  /** Renders `patch` (an oscillator `o` into `Track out`, a `Track in` source) over the sweep `source`, and returns the output and the frequency each frame should have. */
  const sweep = (patch: Patch, source: Float32Array, frequencyAt: (s: number) => number) => {
    const graph = fxGraphFromPatch(patch, RATE, new SampleBank(), undefined, createNonFiniteCount())
    const out = new Float32Array(BLOCKS * FRAMES)
    for (let block = 0; block < BLOCKS; block++) out.set(graph.process([source.subarray(block * FRAMES, (block + 1) * FRAMES)], FRAMES)[0]!.subarray(0, FRAMES), block * FRAMES)
    const frequencies = Float64Array.from(source, (s) => frequencyAt(s))
    // The oscillator runs two frames late in every wave (I5 step 5, its edge correction's delay; the sine delays itself the same):
    // its frame n + 2 is the reference's frame n. Its first two frames are the silence it starts from.
    expect(Array.from(out.subarray(0, LATE))).toEqual([0, 0])
    return { out: out.subarray(LATE), frequencies }
  }

  /**
   * The reference sine of a frequency per frame (phase in doubles, wrapped as the node wraps it), and each frame's bound: `fast`,
   * the relative error of a frame's frequency (`FAST` for a value in Hz or cents in a float32 buffer; a pitch's float32 buffer
   * moves the frequency by up to ln 2 / 12 times its half step, `PITCH_FAST`).
   */
  const reference = (frequencies: Float64Array, fast = FAST) => {
    const ref = new Float64Array(frequencies.length)
    const bound = new Float64Array(frequencies.length)
    let phase = 0
    let drift = 0
    for (let n = 0; n < frequencies.length; n++) {
      ref[n] = Math.sin(2 * Math.PI * phase)
      bound[n] = 2 * Math.PI * (drift + n * 1e-15) + 2 ** -24
      phase += frequencies[n]! / RATE
      if (phase >= 1) phase -= Math.floor(phase)
      drift += (frequencies[n]! * fast) / RATE
    }
    return { ref, bound }
  }
  /** A pitch below 128 held as a float32 (half its step at most 2^-18 semitones), in frequency, and `exp2`'s 3e-9. */
  const PITCH_FAST = (Math.LN2 / 12) * 2 ** -18 + 5e-9

  /** The largest error over the bound, and the largest error; and what a block ramp of the same formula would be off by. */
  const check = (out: Float32Array, frequencies: Float64Array, fast = FAST) => {
    const { ref, bound } = reference(frequencies, fast)
    let worst = 0
    let error = 0
    for (let n = 0; n < out.length; n++) {
      const e = Math.abs(out[n]! - ref[n]!)
      worst = Math.max(worst, e / bound[n]!)
      error = Math.max(error, e)
    }
    // The same formula followed at block rate: a line per block from one block's end to the next's (ADR-0004 rule 1).
    const ramped = Float64Array.from(frequencies, (_, n) => {
      const block = Math.floor(n / FRAMES)
      const end = frequencies[block * FRAMES + FRAMES - 1]!
      const start = block === 0 ? frequencies[0]! : frequencies[block * FRAMES - 1]!
      return start + ((end - start) * ((n % FRAMES) + (block === 0 ? 0 : 1))) / (FRAMES - (block === 0 ? 1 : 0))
    })
    const rampedOut = reference(ramped).ref
    let rampedOff = 0
    for (let n = 0; n < frequencies.length; n++) rampedOff = Math.max(rampedOff, Math.abs(rampedOut[n]! - ref[n]!) / bound[n]!)
    return { worst, error, rampedOff }
  }

  it('pitch: a 3 Hz sweep over 6.75 octaves, within the bound at every frame (a block ramp of it is far outside)', () => {
    const patch: Patch = { nodes: [node('k', 'trackIn'), node('o', 'oscillator', { waveform: 0, pitch: 57 }), node('out', 'trackOut')], connections: [wire('r', 'k.out', 'o.param:pitch', { depth: 0.3 }), wire('o', 'o.out', 'out.in')] }
    const source = sine(BLOCKS * FRAMES, 3)
    // pitch = 135 · (57 / 135 + 0.3 s): 57 ± 40.5 semitones, the frequency 440 · 2^((pitch − 69) / 12).
    const { out, frequencies } = sweep(patch, source, (s) => 440 * 2 ** ((PITCH.min + Math.min(1, Math.max(0, (57 - PITCH.min) / (PITCH.max - PITCH.min) + 0.3 * s)) * (PITCH.max - PITCH.min) - 69) / 12))
    expect(Math.log2(Math.max(...frequencies) / Math.min(...frequencies))).toBeGreaterThan(6.7)
    const { worst, error, rampedOff } = check(out, frequencies, PITCH_FAST)
    expect(worst, `largest error ${error}`).toBeLessThanOrEqual(1)
    expect(error).toBeGreaterThan(0)
    expect(rampedOff).toBeGreaterThan(100)
  })

  it('detune on an oscillator at 69 (440 Hz): a 2 Hz sweep of ±600 cents, within the bound at every frame', () => {
    const patch: Patch = {
      nodes: [node('k', 'trackIn'), node('o', 'oscillator', { waveform: 0, pitch: 69 }), node('out', 'trackOut')],
      connections: [wire('r', 'k.out', 'o.param:detune', { depth: 0.25 }), wire('o', 'o.out', 'out.in')],
    }
    const source = sine(BLOCKS * FRAMES, 2)
    // detune = −1200 + position × 2400 with position 0.5 + 0.25 s: 600 s cents.
    const { out, frequencies } = sweep(patch, source, (s) => 440 * 2 ** ((DETUNE.min + (0.5 + 0.25 * s) * (DETUNE.max - DETUNE.min)) / 1200))
    const { worst, error, rampedOff } = check(out, frequencies)
    expect(worst, `largest error ${error}`).toBeLessThanOrEqual(1)
    expect(rampedOff).toBeGreaterThan(100)
  })
})

/**
 * The routes that do what the oscillator's `pitch` input and the filter's `cutoff` input did (ADR-0003, ADR-0004 "In the patcher";
 * I3b step 5 took the inputs out): a route on `pitch` at a depth of A semitones over the knob's 135 moves it A semitones a unit of
 * its source, and a route on `cutoff` at A octaves over the knob's 9.97 moves it A octaves a unit, clamped at the knob's ends.
 * Moved here from `dsp/nodes/modulation.test.ts`, whose inputs they were, with the same assertions.
 */
describe('routes in place of the modulation inputs', () => {
  const FRAMES_IN = 9600
  const SEMITONE = 1 / (PITCH.max - PITCH.min)
  const OCTAVE = 1 / Math.log2(CUTOFF.max / CUTOFF.min)

  /** `patch` (a `Track in` source `k`, a node `n` into `Track out`) over `source`, `frames` frames. */
  const render = (patch: Patch, source: Float32Array, frames: number): Float32Array => {
    const graph = fxGraphFromPatch(patch, RATE, new SampleBank(), undefined, createNonFiniteCount())
    const out = new Float32Array(frames)
    for (let at = 0; at < frames; at += FRAMES) out.set(graph.process([source.subarray(at, at + FRAMES)], FRAMES)[0]!.subarray(0, FRAMES), at)
    return out
  }
  const constant = (value: number, frames: number) => new Float32Array(frames).fill(value)
  const rms = (buffer: Float32Array, from = 0, to = buffer.length) => {
    let sum = 0
    for (let i = from; i < to; i++) sum += buffer[i]! * buffer[i]!
    return Math.sqrt(sum / (to - from))
  }
  const crossings = (buffer: Float32Array) => {
    let count = 0
    for (let i = 1; i < buffer.length; i++) if (buffer[i - 1]! < 0 && buffer[i]! >= 0) count++
    return count
  }
  /** A filter on a tone (its own oscillator, at `hz`), its cutoff routed from `Track in` at `depth`, or not routed (null). */
  const filtered = (hz: number, params: Record<string, number>, depth: number | null): Patch => ({
    nodes: [node('k', 'trackIn'), node('t', 'oscillator', { waveform: 0, pitch: 69 + 12 * Math.log2(hz / 440) }), node('f', 'filter', params), node('out', 'trackOut')],
    connections: [wire('t', 't.out', 'f.in'), wire('o', 'f.out', 'out.in'), ...(depth === null ? [] : [wire('r', 'k.out', 'f.param:cutoff', { depth })])],
  })
  /** An oscillator at `pitch`, its pitch routed from `Track in` at `depth`, or not routed (null). */
  const pitched = (pitch: number, depth: number | null): Patch => ({
    nodes: [node('k', 'trackIn'), node('o', 'oscillator', { waveform: 0, pitch }), node('out', 'trackOut')],
    connections: [wire('o', 'o.out', 'out.in'), ...(depth === null ? [] : [wire('r', 'k.out', 'o.param:pitch', { depth })])],
  })

  it('a route on the cutoff opens and closes the filter (was: filter cutoff cv opens and closes the filter)', () => {
    const patch = filtered(4000, { cutoff: 1000 }, 2 * OCTAVE)
    const closed = render(patch, constant(0, FRAMES_IN), FRAMES_IN)
    const opened = render(patch, constant(1, FRAMES_IN), FRAMES_IN) // 1000 Hz × 4 = 4000 Hz
    const shut = render(patch, constant(-1, FRAMES_IN), FRAMES_IN) // 250 Hz
    expect(rms(opened, 2000)).toBeGreaterThan(rms(closed, 2000) * 4)
    expect(rms(shut, 2000)).toBeLessThan(rms(closed, 2000))
  })

  it('a route from a source at 0 matches the unrouted filter (was: a constant cv of 0)', () => {
    const plain = render(filtered(700, { cutoff: 1500 }, null), constant(0, FRAMES_IN), FRAMES_IN)
    const zero = render(filtered(700, { cutoff: 1500 }, 2 * OCTAVE), constant(0, FRAMES_IN), FRAMES_IN)
    for (let i = 0; i < FRAMES_IN; i += 53) expect(zero[i]).toBeCloseTo(plain[i]!, 5)
  })

  it('a route at depth 0 switches modulation off (was: cv amount 0)', () => {
    const plain = render(filtered(700, { cutoff: 1500 }, null), constant(0, FRAMES_IN), FRAMES_IN)
    const off = render(filtered(700, { cutoff: 1500 }, 0), constant(1, FRAMES_IN), FRAMES_IN)
    expect(Array.from(off)).toEqual(Array.from(plain))
  })

  it('an LFO routed into the cutoff makes the output level swell and fade (was: an LFO on the cutoff)', () => {
    const patch: Patch = {
      nodes: [node('l', 'lfo', { shape: 0, rate: 2 }), node('t', 'oscillator', { waveform: 0, pitch: 69 + 12 * Math.log2(3000 / 440) }), node('f', 'filter', { cutoff: 800 }), node('out', 'trackOut')],
      connections: [wire('t', 't.out', 'f.in'), wire('r', 'l.out', 'f.param:cutoff', { depth: 3 * OCTAVE }), wire('o', 'f.out', 'out.in')],
    }
    const out = render(patch, constant(0, RATE), RATE)
    const levels = Array.from({ length: 10 }, (_, k) => rms(out, k * 4800, (k + 1) * 4800))
    expect(Math.max(...levels)).toBeGreaterThan(Math.min(...levels) * 5)
  })

  it('a route on the oscillator’s pitch bends it by its depth in semitones (was: oscillator pitch cv bends the pitch by Pitch CV semitones)', () => {
    const flat = render(pitched(69, 12 * SEMITONE), constant(0, RATE), RATE)
    const up = render(pitched(69, 12 * SEMITONE), constant(1, RATE), RATE)
    const down = render(pitched(69, 12 * SEMITONE), constant(-1, RATE), RATE)
    expect(crossings(flat)).toBeGreaterThanOrEqual(439)
    expect(crossings(flat)).toBeLessThanOrEqual(441)
    expect(Math.abs(crossings(up) - 880)).toBeLessThanOrEqual(2) // an octave up
    expect(Math.abs(crossings(down) - 220)).toBeLessThanOrEqual(2)
  })

  it('a route whose source rests at 0 leaves the oscillator at its pitch (was: an unconnected pitch input leaves it unchanged)', () => {
    // Bit for bit where the pitch survives the knob's linear mapping (69 / 135 · 135 is 69); 39, 78 and 109 come back a few 1e-14 off.
    const connected = render(pitched(69, 12 * SEMITONE), constant(0, 4096), 4096)
    const unconnected = render(pitched(69, null), constant(0, 4096), 4096)
    expect(Array.from(connected)).toEqual(Array.from(unconnected))
  })

  it('a route on the cutoff is the old CV inside the knob’s range and clamped at its ends: the value per frame', () => {
    // The base 1000 Hz moved by `octaves` · s, against the CV's 1000 · 2^(octaves · s), unclamped: equal inside 20 Hz to 20 kHz, held at the ends.
    const source = Float32Array.from({ length: FRAMES }, (_, i) => -1 + (2 * i) / (FRAMES - 1))
    for (const octaves of [1, 2.5, 6]) {
      const graph = driven({ nodes: [node('k', 'trackIn'), node('f', 'filter', { cutoff: 1000 })], connections: [wire('r', 'k.out', 'f.param:cutoff', { depth: octaves * OCTAVE })] })
      graph.run(source)
      const values = graph.node('f').buffers[1]!
      for (let i = 0; i < FRAMES; i++) {
        const cv = 1000 * 2 ** (octaves * source[i]!)
        const expected = Math.min(CUTOFF.max, Math.max(CUTOFF.min, cv))
        expect(Math.abs(values[i]! / expected - 1), `${octaves} octaves, frame ${i}`).toBeLessThan(FAST)
      }
      expect(Math.max(...values)).toBe(octaves > 4 ? CUTOFF.max : Math.fround(values[FRAMES - 1]!))
    }
  })
})
