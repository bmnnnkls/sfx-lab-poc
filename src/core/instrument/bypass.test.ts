import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, ACTIVE_SPEC, type NodeDefinition, downmixInto, downmixMatrix, layoutOf } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { type RunningNode, restartStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { instrumentFromPatch } from './from-patch'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { OFF, RUNNING, switchLeftAt, switchPassed, switchState } from './switch'
import { fadeCurve } from './switch-fade'

/*
 * Bypass (ADR-0008 rules 2, 4 and 5, I4b step 3): a node with bypass pairs (decision 7) that is inactive with `whenInactive: 'bypass'`
 * passes each pair's input to its output, through the downmix table where the widths differ (ADR-0006) and delayed by its
 * `latencySamples`; the fade into bypass mixes the processed output down and the pair's source up, out of bypass the other way; its
 * paired outputs run for their readers and its unpaired outputs are silent (a binding of one holds); a node read as bypassed in a first
 * block passes its pairs from frame 0; an install that changes only `whenInactive` keeps the node and fades between the two leftovers.
 */

/**
 * A test node with 64 frames of latency (no shipped node declares any): a pure delay of 64 frames per channel, with a switch and the
 * pair `in`→`out`, its latency and its tail declared, so bypassed it passes its input 64 frames late, as it does when it runs.
 */
const LATENCY = 64
const latent: NodeDefinition = {
  type: 'latent64',
  label: 'Latent',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  latencySamples: () => LATENCY,
  // It keeps its input in its state, as a delay does (so it fades its inputs too when it switches).
  tailSeconds: (setup) => LATENCY / setup.sampleRate,
  create: () => {
    const ring = new Float32Array(LATENCY)
    let at = 0
    return {
      reset: () => {
        ring.fill(0)
        at = 0
      },
      process: (ctx, io) => {
        const input = io.inputs[0]?.[0]
        const output = io.outputs[0]?.[0] as Float32Array
        for (let i = 0; i < ctx.frames; i++) {
          output[i] = ring[at] as number
          ring[at] = input === undefined ? 0 : (input[i] as number)
          at = (at + 1) % LATENCY
        }
      },
    }
  },
}
/**
 * Two value nodes that declare block mode (one frame standing for a block), with a pair: one with a latency, one without. Only their plan
 * is read: a node whose bypass is delayed must feed its line every frame, so it never renders one frame for a block.
 */
const blockPass = (type: string, latency: boolean): NodeDefinition => ({
  type,
  label: type,
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'value' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  blockMode: true,
  bypass: [{ input: 'in', output: 'out' }],
  ...(latency ? { latencySamples: () => LATENCY } : {}),
  create: () => ({ reset: () => {}, process: (ctx, io) => (io.outputs[0]?.[0] as Float32Array).set((io.inputs[0]?.[0] as Float32Array).subarray(0, ctx.frames)) }),
})
// Hoisted with the mock: the registry is read while the modules load, before the definitions above exist.
const TEST_TYPES = vi.hoisted(() => new Map<string, NodeDefinition>())
for (const definition of [latent, blockPass('blockLatent', true), blockPass('blockPass', false)]) TEST_TYPES.set(definition.type, definition)

vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.findNodeDefinition(type),
    requireNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.requireNodeDefinition(type),
  }
})

const RATE = 48000
const BLOCK = 128
/** The 110 Hz sine's peak: −20 dBFS. */
const AMPLITUDE = 0.1
/** The default fade, in frames: 5 ms. */
const FADE = Math.round(0.005 * RATE)

const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS: a step or a corner shows there. */
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

/** A *Track in*, the node `x` of `type` set to bypass (on unless `params` says otherwise), a *Track out*. */
const insert = (type: string, params: Record<string, number> = {}, whenInactive: 'bypass' | 'off' = 'bypass'): Patch =>
  noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'x', type, params, ...(whenInactive === 'off' ? {} : { whenInactive }) }, { id: 'out', type: 'trackOut' }],
    ['in.out>x.in', 'x.out>out.in'],
  )

const SAMPLES = new SampleBank()
const fxOf = (patch: Patch, input = 1): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, input, 2), RATE, SAMPLES, 120, createNonFiniteCount())
const nodeOf = (fx: FxGraph, id: string): RunningNode => fx.running().stage.byId.get(id) as RunningNode

/**
 * Frame `n` of the 110 Hz sine at −20 dBFS, as a float32, coming up over its first 1024 frames on a raised cosine: a sine started at
 * full level has a corner at frame 0 (−56.8 dBFS), which an echo at full mix plays back as loud.
 */
const ONSET = 1024
const sine = (n: number): number => Math.fround(AMPLITUDE * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET)))
const sineBlock = (block: number, frames = BLOCK): Float32Array => Float32Array.from({ length: frames }, (_, i) => sine(block * frames + i))

/** `blocks` blocks of `frames` frames of the sine through the graph, `before(b)` called before block `b`: both channels. */
const play = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0, frames = BLOCK): [Float32Array, Float32Array] => {
  const left = new Float32Array(blocks * frames)
  const right = new Float32Array(blocks * frames)
  for (let b = 0; b < blocks; b++) {
    before?.(from + b)
    const out = fx.process([sineBlock(from + b, frames)], frames)
    left.set((out[0] as Float32Array).subarray(0, frames), b * frames)
    right.set((out[1] ?? (out[0] as Float32Array)).subarray(0, frames), b * frames)
  }
  return [left, right]
}

/** The cases of the check: the step 2 cases, set to bypass. */
const CASES: ReadonlyArray<readonly [string, Record<string, number>]> = [
  ['gain', {}],
  ['filter', { cutoff: 2000 }],
  ['delay', { time: 0.05 }],
  ['reverb', {}],
  ['pan', { pan: 0.3 }],
  ['compressor', {}],
]
/**
 * The same nodes where what they make differs from what they are given, so a crossfade between the two shows (at their defaults the
 * gain and the compressor pass the sine as it is): a gain at a quarter, a lowpass at 150 Hz, an echo and a reverb with no dry signal,
 * a compressor reducing the sine.
 */
const DIFFERING: ReadonlyArray<readonly [string, Record<string, number>]> = [
  ['gain', { gain: 0.25 }],
  ['filter', { cutoff: 150 }],
  ['delay', { time: 0.05, mix: 1 }],
  ['reverb', { mix: 1 }],
  ['compressor', { threshold: -40, ratio: 8 }],
]

describe('switching into and out of bypass crossfades the processed output and the pair\'s input', () => {
  for (const [type, params] of [...CASES, ...DIFFERING]) {
    it(`${type} ${JSON.stringify(params)}: into bypass and out on the 110 Hz sine at −20 dBFS, no corner above −60 dBFS, the input passed while bypassed`, () => {
      const fx = fxOf(insert(type, params))
      const [left, right] = play(fx, 120, (block) => {
        if (block === 40) fx.setParam('x', ACTIVE_PARAM, 0)
        if (block === 80) fx.setParam('x', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(left), `${type} left`).toBeLessThan(-60)
      expect(secondDifference(right), `${type} right`).toBeLessThan(-60)
      // Bypassed once the fade is done (read at block 40's end, faded from block 41: one fade, or two for a node that fades its inputs):
      // the sine itself, bit for bit, in both channels (a mono input into *Pan*'s stereo output heard in both, the downmix table's rule).
      const from = 46 * BLOCK
      for (let n = from; n < 80 * BLOCK; n++) {
        expect(left[n], `${type} left at ${n}`).toBe(sine(n))
        expect(right[n], `${type} right at ${n}`).toBe(sine(n))
      }
      expect(switchState(nodeOf(fx, 'x'))).toBe(RUNNING)
    })
  }

  /** Reversed at once at three block sizes, off/on/off a block apart, and flipped every block, into and out of bypass. */
  for (const [type, params] of [...CASES, ...DIFFERING]) {
    it(`${type} ${JSON.stringify(params)}: reversed at once, off/on/off a block apart and flipped every block, no corner above −60 dBFS`, () => {
      for (const frames of [120, 128, 37]) {
        const fx = fxOf(insert(type, params))
        const [left] = play(
          fx,
          120,
          (block) => {
            if (block === 40) fx.setParam('x', ACTIVE_PARAM, 0)
            if (block === 70) fx.setParam('x', ACTIVE_PARAM, 1)
            if (block === 71) fx.setParam('x', ACTIVE_PARAM, 0)
            if (block === 100) fx.setParam('x', ACTIVE_PARAM, 1)
          },
          0,
          frames,
        )
        expect(secondDifference(left), `${type} reversed at ${frames}`).toBeLessThan(-60)
      }
      const apart = fxOf(insert(type, params))
      const [left] = play(apart, 80, (block) => {
        if (block === 40 || block === 42) apart.setParam('x', ACTIVE_PARAM, 0)
        if (block === 41 || block === 60) apart.setParam('x', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(left), `${type} off/on/off`).toBeLessThan(-60)
      const flipping = fxOf(insert(type, params))
      const [chatter] = play(flipping, 120, (block) => {
        if (block >= 40 && block < 100) flipping.setParam('x', ACTIVE_PARAM, block % 2)
      })
      expect(secondDifference(chatter), `${type} every block`).toBeLessThan(-60)
    })
  }

  it('a gain into bypass: its output crossfades from the processed to the input on the fade\'s raised cosine', () => {
    // A gain at 0.25 on a constant 0.5: 0.125 processed, 0.5 bypassed; read at block 10's end, block 11 fades over 240 frames.
    const fx = fxOf(insert('gain', { gain: 0.25 }))
    const out: number[] = []
    for (let b = 0; b < 16; b++) {
      if (b === 10) fx.setParam('x', ACTIVE_PARAM, 0)
      const block = fx.process([new Float32Array(BLOCK).fill(0.5)], BLOCK)[0] as Float32Array
      for (let i = 0; i < BLOCK; i++) out.push(block[i] as number)
    }
    const curve = fadeCurve(FADE)
    const start = 11 * BLOCK
    expect(out[start - 1]).toBe(0.125)
    for (let i = 0; i < FADE; i++) {
      // The level falls a frame per frame from the top: the gain on the processed output is the curve at what is left.
      const g = curve[FADE - 1 - i] as number
      expect(out[start + i], `frame ${i} of the fade`).toBeCloseTo(0.125 * g + 0.5 * (1 - g), 6)
    }
    expect(out.slice(start + FADE).every((value) => value === 0.5)).toBe(true)
  })

  it('a node that keeps its input in its state crossfades its outputs first, its input running, and fades its inputs after, unheard', () => {
    // A delay with its echo at half mix, on a constant: into bypass, the output is the crossfade of the delay's output and the input
    // over the first fade; the node runs on through the second, its input fading (what freezes in it ends in silence), unheard.
    const fx = fxOf(insert('delay', { time: 0.01, feedback: 0, mix: 0.5 }))
    const node = nodeOf(fx, 'x')
    const taken: number[] = []
    const run = node.runs[0]!
    const process = run.process.bind(run)
    vi.spyOn(run, 'process').mockImplementation((context, io, frame) => {
      const input = io.inputs[0]![0]!
      for (let i = 0; i < context.frames; i++) taken.push(input[i] as number)
      process(context, io, frame)
    })
    for (let b = 0; b < 20; b++) {
      if (b === 10) fx.setParam('x', ACTIVE_PARAM, 0)
      fx.process([new Float32Array(BLOCK).fill(0.5)], BLOCK)
    }
    // Its input ran whole through the first fade (blocks 11 and 12 to frame 240) and fell to 0 over the second, then it stopped.
    const start = 11 * BLOCK
    expect(taken.slice(start, start + FADE).every((value) => value === 0.5)).toBe(true)
    expect(taken[start + 2 * FADE - 1]).toBe(0)
    expect(secondDifference(Float32Array.from(taken))).toBeLessThan(-60)
    expect(switchState(node)).toBe(OFF)
  })
})

describe('the dry signal through a switch into and out of bypass', () => {
  it('passes one crossfade and never dips: a lowpass, an EQ, a reverb and an echo keep a constant at its level', () => {
    // A constant passes a lowpass and an EQ at unity, and the dry part of a reverb and an echo: crossfaded with the bypass (the constant
    // itself), what comes out stays at it. Two fades in a row (its inputs down, then its outputs to the bypass) would take it down to
    // what the node's tail leaves for a fade's length (0.0003 for the lowpass, 0.25 for an echo at mix 0.3). Out of bypass the lowpass and the EQ
    // come back the same way (an echo that resumes plays, a delay later, the hole its faded input left in its line: rule 6's resume).
    const cases: ReadonlyArray<readonly [string, Record<string, number>, boolean]> = [
      ['filter', { cutoff: 2000 }, true],
      ['eq', { midGain: 6 }, true],
      ['reverb', { mix: 0.3 }, false],
      ['delay', { time: 0.05, mix: 0.5 }, false],
    ]
    for (const [type, params, back] of cases) {
      const fx = fxOf(insert(type, params))
      let lowest = Infinity
      for (let b = 0; b < 400; b++) {
        if (b === 300) fx.setParam('x', ACTIVE_PARAM, 0)
        if (b === 340) fx.setParam('x', ACTIVE_PARAM, 1)
        const out = fx.process([new Float32Array(BLOCK).fill(0.5)], BLOCK)[0] as Float32Array
        if (b >= 300 && (back || b <= 340)) for (let i = 0; i < BLOCK; i++) lowest = Math.min(lowest, out[i] as number)
      }
      expect(lowest, type).toBeGreaterThan(0.4999)
    }
  })
})

describe('a bypassed node passes its pairs', () => {
  it('through the downmix table where the widths differ: *Pan* mono and stereo into stereo, *Downmix* stereo into mono', () => {
    const noise = (seed: number) => Float32Array.from({ length: BLOCK }, (_, i) => Math.fround(Math.sin(seed * 12.9898 + i * 78.233) * 0.4))
    const cases: ReadonlyArray<readonly [string, Record<string, number>, number]> = [
      ['pan', { pan: 0.3, active: 0 }, 1],
      ['pan', { pan: -0.6, active: 0 }, 2],
      ['downmix', { layout: 0, active: 0 }, 2],
    ]
    for (const [type, params, width] of cases) {
      const plan = compileGraphPlan(insert(type, params), { sampleRate: RATE }, width, 2)
      const fx = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount())
      const x = nodeOf(fx, 'x')
      const node = plan.stage.nodes.find((candidate) => candidate.id === 'x')!
      const [inWidth, outWidth] = [plan.buffers[node.inputs[0]!]!.channels, plan.buffers[node.outputs[0]!]!.channels]
      expect([type, inWidth, outWidth]).toEqual([type, width, type === 'pan' ? 2 : 1])
      for (let b = 0; b < 4; b++) {
        const input = Array.from({ length: width }, (_, c) => noise(b * 4 + c + 1))
        fx.process(input, BLOCK)
        // What the node puts out is the table's matrix of its input, bit for bit, from the first frame (it is off from its first block).
        const expected = Array.from({ length: outWidth }, () => new Float32Array(BLOCK))
        downmixInto(downmixMatrix(layoutOf(inWidth), layoutOf(outWidth)), input, expected, BLOCK)
        const outputs = x.ios[0]!.outputs[0]!
        for (let c = 0; c < outWidth; c++) expect(Array.from(outputs[c]!.subarray(0, BLOCK)), `${type} ${width} into ${outWidth}, channel ${c}`).toEqual(Array.from(expected[c]!))
      }
      expect(switchState(x)).toBe(OFF)
    }
  })

  it('as it is where the widths are the same: EQ, comb, width and ping-pong pass their input from the first frame, never run', () => {
    const noise = (seed: number) => Float32Array.from({ length: BLOCK }, (_, i) => Math.fround(Math.sin(seed * 12.9898 + i * 78.233) * 0.4))
    const cases: ReadonlyArray<readonly [string, Record<string, number>, number]> = [
      ['eq', { midGain: 6, active: 0 }, 1],
      ['comb', { mix: 0.5, active: 0 }, 1],
      ['width', { width: 1.5, active: 0 }, 2],
      ['pingPong', { active: 0 }, 2],
    ]
    for (const [type, params, width] of cases) {
      const fx = fxOf(insert(type, params), width)
      const x = nodeOf(fx, 'x')
      const spies = x.runs.map((run) => vi.spyOn(run, 'process'))
      for (let b = 0; b < 4; b++) {
        const input = Array.from({ length: width }, (_, c) => noise(b * 4 + c + 1))
        const out = fx.process(input, BLOCK)
        for (let c = 0; c < 2; c++) expect(Array.from((out[c] as Float32Array).subarray(0, BLOCK)), `${type} channel ${c}`).toEqual(Array.from(input[Math.min(c, width - 1)]!))
      }
      expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0), type).toBe(0)
    }
  })

  it('delayed by its latency: a bypassed node with 64 frames of latency stays in line with a parallel path, the cross-correlation\'s peak at 64', () => {
    // Noise through the node; a second copy of it beside it, always active: the parallel path. Active, the two sum in line; bypassed,
    // the first passes its input 64 frames late, so the two still sum in line, as the same signal twice.
    const patch = (active: number): Patch =>
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64', params: { active }, whenInactive: 'bypass' }, { id: 'out', type: 'trackOut' }],
        ['in.out>x.in', 'x.out>out.in'],
      )
    const parallel = (active: number): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'x', type: 'latent64', params: { active }, whenInactive: 'bypass' },
          { id: 'dry', type: 'latent64' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>x.in', 'in.out>dry.in', 'x.out>out.in', 'dry.out>out.in'],
      )
    const blocks = 40
    const noise = Float32Array.from({ length: blocks * BLOCK }, (_, i) => Math.fround(Math.sin(i * 12.9898) * 43758.5453 % 1) * 0.5)
    const render = (fx: FxGraph): Float32Array => {
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) out.set((fx.process([noise.subarray(b * BLOCK, (b + 1) * BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      return out
    }
    /** The lag (0 to 200 frames) at which `out` correlates best with the input. */
    const peak = (out: Float32Array): number => {
      let best = -1
      let at = -1
      for (let lag = 0; lag <= 200; lag++) {
        let sum = 0
        for (let n = 1000; n < out.length; n++) sum += (out[n] as number) * (noise[n - lag] as number)
        if (sum > best) {
          best = sum
          at = lag
        }
      }
      return at
    }
    const active = render(fxOf(patch(1)))
    const bypassed = render(fxOf(patch(0)))
    expect(peak(active)).toBe(LATENCY)
    expect(peak(bypassed)).toBe(LATENCY)
    // Bypassed from its first frame it passes the input 64 frames late, as the node itself does: the same render, bit for bit.
    expect(Array.from(bypassed)).toEqual(Array.from(active))
    // Beside an active copy: the sum of the two is twice the input 64 frames late, bypassed or not.
    const sum = render(fxOf(parallel(0)))
    expect(peak(sum)).toBe(LATENCY)
    for (let n = LATENCY; n < sum.length; n++) expect(sum[n], `frame ${n}`).toBe(Math.fround(2 * (noise[n - LATENCY] as number)))
  })

  it('switched into bypass and out while it runs, its line holds the input\'s last frames: no step, in line with the node\'s own render', () => {
    const fx = fxOf(insert('latent64'))
    const [left] = play(fx, 60, (block) => {
      if (block === 20) fx.setParam('x', ACTIVE_PARAM, 0)
      if (block === 40) fx.setParam('x', ACTIVE_PARAM, 1)
    })
    const [reference] = play(fxOf(insert('latent64')), 60)
    // Into bypass the node and its line put out the same signal (its outputs crossfade first, its input whole), and bypassed the line
    // is the node's output exactly; the crossfade's arithmetic rounds a float32 at most.
    for (let n = 0; n < 41 * BLOCK; n++) expect(Math.abs((left[n] as number) - (reference[n] as number)), `frame ${n}`).toBeLessThan(1e-8)
    for (let n = 22 * BLOCK; n < 41 * BLOCK; n++) expect(left[n], `frame ${n} bypassed`).toBe(reference[n])
    // Out of bypass it wakes reset (off longer than its tail): its input comes up first, unheard, then its outputs crossfade back, the
    // first frames of its line from the input's fade: in line with the node's render throughout, and the node's own once the fades end.
    for (let n = 41 * BLOCK; n < left.length; n++) expect(Math.abs((left[n] as number) - (reference[n] as number)), `frame ${n}`).toBeLessThan(AMPLITUDE * 0.01)
    for (let n = 41 * BLOCK + 2 * FADE; n < left.length; n++) expect(left[n], `frame ${n} on`).toBe(reference[n])
    expect(secondDifference(left)).toBeLessThan(-60)
  })

  it('a compressor\'s `gr` is silent while it is bypassed, and a binding from it holds its last value', () => {
    // The compressor reduces the sine (a low threshold); its `gr` is bound to a pan's position on the input.
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'x', type: 'compressor', params: { threshold: -50, ratio: 8, attack: 1 }, whenInactive: 'bypass' },
        { id: 'p', type: 'pan' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>x.in', 'in.out>p.in', 'x.out>out.in', 'p.out>out.in', 'x.gr>p.param:pan'],
    )
    const fx = fxOf(patch)
    const x = nodeOf(fx, 'x')
    const p = nodeOf(fx, 'p')
    const gr = x.ios[0]!.outputs[1]![0]!
    play(fx, 30)
    expect(Math.abs(gr[BLOCK - 1] as number)).toBeGreaterThan(0.01)
    fx.setParam('x', ACTIVE_PARAM, 0)
    play(fx, 1, undefined, 30)
    // Read at block 30's end: the binding holds `gr`'s last frame of block 30.
    const last = gr[BLOCK - 1] as number
    const seen: number[] = []
    play(fx, 20, () => seen.push(p.values[0] as number), 31)
    expect(switchState(x)).toBe(OFF)
    expect(seen.every((value) => value === last)).toBe(true)
    expect(p.values[0]).toBe(last)
    expect(gr.every((value) => value === 0)).toBe(true)
    // Its paired output passes the input meanwhile.
    const out = x.ios[0]!.outputs[0]![0]!
    expect(Array.from(out.subarray(0, BLOCK))).toEqual(Array.from(sineBlock(50)))
    // On again: `gr` runs, and the binding goes back to it.
    fx.setParam('x', ACTIVE_PARAM, 1)
    play(fx, 10, undefined, 51)
    expect(p.values[0]).not.toBe(last)
    expect(p.tables[0]!.held(0)).toBe(false)
  })

  it('a binding of a paired output follows it while the node is bypassed: the output runs for its readers', () => {
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'x', type: 'gain', params: { gain: 0.25 }, whenInactive: 'bypass' },
        { id: 'p', type: 'pan' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>x.in', 'in.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'],
    )
    const fx = fxOf(patch)
    const p = nodeOf(fx, 'p')
    const constant = (value: number) => [new Float32Array(BLOCK).fill(value)]
    for (let b = 0; b < 10; b++) fx.process(constant(0.4), BLOCK)
    expect(p.values[0]).toBe(Math.fround(0.1))
    fx.setParam('x', ACTIVE_PARAM, 0)
    for (let b = 0; b < 10; b++) fx.process(constant(0.4), BLOCK)
    // Bypassed: the binding reads the input the gain passes, never a held value.
    expect(p.tables[0]!.held(0)).toBe(false)
    expect(p.values[0]).toBe(Math.fround(0.4))
    for (let b = 0; b < 4; b++) fx.process(constant(0.6), BLOCK)
    expect(p.values[0]).toBe(Math.fround(0.6))
  })
})

describe('a node with a latency line and block mode', () => {
  it('never renders one frame for a block: its line is fed every frame', () => {
    const plan = (type: string) =>
      compileGraphPlan(
        noteGraphFrom(
          [{ id: 'in', type: 'trackIn' }, { id: 'lfo', type: 'lfo' }, { id: 'x', type }, { id: 'p', type: 'pan' }, { id: 'out', type: 'trackOut' }],
          ['in.out>p.in', 'p.out>out.in', 'lfo.out>x.in', 'x.out>p.param:pan'],
        ),
        { sampleRate: RATE },
        1,
        2,
      ).stage.nodes.find((node) => node.id === 'x')!
    // Read only by a block-rate binding: the node without a latency takes block mode, the one with a latency does not.
    expect(plan('blockPass').blockMode).toBe(true)
    expect(plan('blockLatent').blockMode).toBe(false)
  })
})

describe('bypass from a first frame', () => {
  it('a node stored bypassed passes its pair from a voice\'s first frame: the voice plays what the patch without it plays', () => {
    const voice = (bypassed: boolean): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
          ...(bypassed ? [{ id: 'f', type: 'filter', params: { cutoff: 300, active: 0 }, whenInactive: 'bypass' as const }] : []),
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', ...(bypassed ? ['osc.out>f.in', 'f.out>out.in'] : ['osc.out>out.in'])],
      )
    const instrument = instrumentFromPatch(voice(true), RATE, 2, SAMPLES, undefined, undefined, createNonFiniteCount())
    const reference = instrumentFromPatch(voice(false), RATE, 2, SAMPLES, undefined, undefined, createNonFiniteCount())
    const filter = instrument.running().copies.flat().flatMap((stage) => stage.byId.get('f')!.runs)
    const spies = filter.map((run) => vi.spyOn(run, 'process'))
    const render = (of: typeof instrument, blocks: number): Float32Array => {
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) out.set((of.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      return out
    }
    for (const of of [instrument, reference]) of.noteOn(48, 0.8)
    const out = render(instrument, 10)
    const expected = render(reference, 10)
    expect(Array.from(out)).toEqual(Array.from(expected))
    expect(out.some((value) => value !== 0)).toBe(true)
    // The filter never ran: a bypassed node does not run.
    expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(0)
  })

  it('a node set to bypass without pairs is off: *Follower* reads nothing and puts out 0', () => {
    const fx = fxOf(insert('follower', { active: 0 }))
    const [left] = play(fx, 5)
    expect(left.every((value) => value === 0)).toBe(true)
    expect(switchState(nodeOf(fx, 'x'))).toBe(OFF)
  })
})

describe('an install that changes only `whenInactive`', () => {
  /** The graph built over the running one and installed (ADR-0010 rule 3), as the engine does. */
  const install = (fx: FxGraph, patch: Patch): { next: FxGraph; ducks: boolean } => {
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    return { next, ducks: build.ducks }
  }

  it('on an active node keeps every node, does not duck, and changes nothing in the output', () => {
    for (const [type, params] of [...CASES, ...DIFFERING]) {
      const reference = fxOf(insert(type, params, 'off'))
      const [expected] = play(reference, 40)
      const fx = fxOf(insert(type, params, 'off'))
      const [before] = play(fx, 20)
      const { next, ducks } = install(fx, insert(type, params))
      expect(ducks, type).toBe(false)
      expect(nodeOf(next, 'x').runs[0], type).toBe(nodeOf(fx, 'x').runs[0])
      const [after] = play(next, 20, undefined, 20)
      const rendered = new Float32Array(40 * BLOCK)
      rendered.set(before)
      rendered.set(after, 20 * BLOCK)
      expect(Array.from(rendered), type).toEqual(Array.from(expected))
    }
    // With a binding of its paired output (a gain's output bound to a pan's position, on a ramp, so a hold would show): it runs, so
    // its output is what it makes, and the binding follows it through the install, either way: bit for bit the run without it.
    const bound = (whenInactive: 'bypass' | 'off'): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'x', type: 'gain', params: { gain: 0.5 }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
          { id: 'p', type: 'pan' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>x.in', 'in.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'],
      )
    const ramp = (b: number) => Float32Array.from({ length: BLOCK }, (_, i) => Math.fround(((b * BLOCK + i) % 4800) / 4800))
    const render = (fx: FxGraph, from: number, blocks: number, out: number[], values: number[]): void => {
      for (let b = from; b < from + blocks; b++) {
        out.push(...((fx.process([ramp(b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK)))
        values.push(nodeOf(fx, 'p').values[0] as number)
      }
    }
    for (const [from, to] of [['bypass', 'off'], ['off', 'bypass']] as const) {
      const expected: number[] = []
      const expectedValues: number[] = []
      render(fxOf(bound(from)), 0, 30, expected, expectedValues)
      const fx = fxOf(bound(from))
      const out: number[] = []
      const values: number[] = []
      render(fx, 0, 10, out, values)
      const { next, ducks } = install(fx, bound(to))
      expect(ducks, `${from} to ${to}`).toBe(false)
      render(next, 10, 20, out, values)
      expect(values, `${from} to ${to}`).toEqual(expectedValues)
      expect(out, `${from} to ${to}`).toEqual(expected)
    }
  })

  it('on an inactive node fades from silence to the bypass over the fade, and back, with no corner above −60 dBFS', () => {
    for (const [type, params] of CASES) {
      const off = { ...params, active: 0 }
      const fx = fxOf(insert(type, off, 'off'))
      const [silent] = play(fx, 20)
      expect(silent.every((value) => value === 0), type).toBe(true)
      const toBypass = install(fx, insert(type, off))
      expect(toBypass.ducks, type).toBe(false)
      const [up] = play(toBypass.next, 20, undefined, 20)
      // From silence to the sine on the fade's raised cosine, then the sine itself.
      const curve = fadeCurve(FADE)
      for (let i = 0; i < FADE; i++) expect(up[i], `${type} frame ${i} up`).toBeCloseTo(sine(20 * BLOCK + i) * (curve[i + 1] as number), 6)
      for (let n = FADE; n < up.length; n++) expect(up[n], `${type} frame ${n} after`).toBe(sine(20 * BLOCK + n))
      const toOff = install(toBypass.next, insert(type, off, 'off'))
      expect(toOff.ducks, type).toBe(false)
      const [down] = play(toOff.next, 20, undefined, 40)
      for (let n = FADE; n < down.length; n++) expect(down[n], `${type} frame ${n} down`).toBe(0)
      const whole = new Float32Array(60 * BLOCK)
      whole.set(silent)
      whole.set(up, 20 * BLOCK)
      whole.set(down, 40 * BLOCK)
      expect(secondDifference(whole), type).toBeLessThan(-60)
      expect(switchState(nodeOf(toOff.next, 'x')), type).toBe(OFF)
    }
  })

  it('a binding of a paired output: to off it holds the frame before the leftover fades, to bypass it follows again', () => {
    // An inactive gain set to bypass, its output bound to a pan's position; the input a constant. Bypassed, the binding reads the input
    // the gain passes. An install to off: the leftover fades to silence, and the binding holds the last frame before that fade (the
    // input, 0.6), never a frame from inside it. An install back to bypass: the binding goes back to the output, which follows the input.
    const bound = (whenInactive: 'bypass' | 'off'): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'x', type: 'gain', params: { gain: 0.5, active: 0 }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
          { id: 'p', type: 'pan' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>x.in', 'in.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'],
      )
    const constant = (fx: FxGraph, value: number, blocks: number, seen?: number[]): void => {
      for (let b = 0; b < blocks; b++) {
        fx.process([new Float32Array(BLOCK).fill(value)], BLOCK)
        seen?.push(nodeOf(fx, 'p').values[0] as number)
      }
    }
    const fx = fxOf(bound('bypass'))
    constant(fx, 0.6, 10)
    expect(nodeOf(fx, 'p').values[0]).toBe(Math.fround(0.6))
    const toOff = install(fx, bound('off'))
    expect(toOff.ducks).toBe(false)
    const held: number[] = []
    constant(toOff.next, 0.6, 10, held)
    expect(held.every((value) => value === Math.fround(0.6))).toBe(true)
    expect(nodeOf(toOff.next, 'p').tables[0]!.held(0)).toBe(true)
    // The input moves while it holds: the binding does not.
    constant(toOff.next, 0.3, 4)
    expect(nodeOf(toOff.next, 'p').values[0]).toBe(Math.fround(0.6))
    const toBypass = install(toOff.next, bound('bypass'))
    expect(toBypass.ducks).toBe(false)
    constant(toBypass.next, 0.3, 10)
    expect(nodeOf(toBypass.next, 'p').tables[0]!.held(0)).toBe(false)
    expect(nodeOf(toBypass.next, 'p').values[0]).toBe(Math.fround(0.3))
  })

  it('a change to an inactive bypassed node ducks only when what it passes changes', () => {
    // A filter off and bypassed, reading `g` (or `h`), an LFO beside it. Its `process` never runs and only its pair is heard.
    const graph = (from: 'g' | 'h', cutoff: boolean, whenInactive: 'bypass' | 'off' = 'bypass'): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'g', type: 'gain' },
          { id: 'h', type: 'gain', params: { gain: 0.5 } },
          { id: 'lfo', type: 'lfo', params: { rate: 3 } },
          { id: 'f', type: 'filter', params: { active: 0 }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'in.out>h.in', `${from}.out>f.in`, 'f.out>out.in', ...(cutoff ? ['lfo.out>f.param:cutoff'] : [])],
      )
    const ducks = (from: Patch, to: Patch): boolean => {
      const fx = fxOf(from)
      play(fx, 10)
      return install(fx, to).ducks
    }
    // A wire into its cutoff: not heard, bypassed or off.
    expect(ducks(graph('g', false), graph('g', true))).toBe(false)
    expect(ducks(graph('g', false, 'off'), graph('g', true, 'off'))).toBe(false)
    // Its pair's input from another source: heard while it passes it; off, not.
    expect(ducks(graph('g', false), graph('h', false))).toBe(true)
    expect(ducks(graph('g', false, 'off'), graph('h', false, 'off'))).toBe(false)
  })

  it('a node with latency off and not bypassed feeds its line: an install to bypass fades in the input 64 frames late, in line', () => {
    const fx = fxOf(insert('latent64', { active: 0 }, 'off'))
    const [silent] = play(fx, 20)
    expect(silent.every((value) => value === 0)).toBe(true)
    const { next, ducks } = install(fx, insert('latent64', { active: 0 }))
    expect(ducks).toBe(false)
    const [after] = play(next, 20, undefined, 20)
    const [reference] = play(fxOf(insert('latent64')), 40)
    // From the end of the leftover's fade: the node's own render, bit for bit; during it, that render at the fade's gain.
    const curve = fadeCurve(FADE)
    for (let i = 0; i < FADE; i++) expect(after[i], `frame ${i}`).toBeCloseTo((reference[20 * BLOCK + i] as number) * (curve[i + 1] as number), 6)
    for (let n = FADE; n < after.length; n++) expect(after[n], `frame ${n}`).toBe(reference[20 * BLOCK + n])
    expect(secondDifference(Float32Array.of(...silent, ...after))).toBeLessThan(-60)
  })

  /*
   * A binding of a paired output in an instrument, through installs that change only `whenInactive` (bypass, off, bypass again): a voice
   * gain `x` on a voice LFO, its output bound in the same voice (a pan's position) or across the `newest` boundary (a shared delay's mix,
   * stored at 0.35). A node with pairs never runs in the global stage (the global nodes are controls, math and the like), so a voice
   * reader of a global node with pairs does not arise. Active, the gain's output is what it makes and the run is the run without the
   * installs, bit for bit; inactive, the binding follows the pass, holds the last frame it read before the pass fades out (never the
   * stored value, though the gain has not run since its note started), and follows again once bypassed.
   */
  for (const reader of ['voice', 'newest'] as const) {
    for (const active of [1, 0]) {
      it(`in an instrument, a ${reader === 'voice' ? 'voice' : 'shared'} binding of an ${active === 1 ? 'active' : 'inactive'} voice node's paired output, to off and back to bypass`, () => {
        const patch = (whenInactive: 'bypass' | 'off'): Patch =>
          noteGraphFrom(
            [
              { id: 'note', type: 'note' },
              { id: 'm', type: 'lfo', params: { rate: 2 } },
              { id: 'x', type: 'gain', params: { active }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
              { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
              ...(reader === 'voice' ? [{ id: 'p', type: 'pan' }] : [{ id: 'g', type: 'gain' }, { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } }]),
              { id: 'out', type: 'output' },
            ],
            [
              'note.pitch>osc.param:pitch',
              'm.uni>x.in',
              ...(reader === 'voice' ? ['osc.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'] : ['osc.out>g.in', 'g.out>d.in', 'd.out>out.in', 'x.out>d.param:mix']),
            ],
          )
        const read = (instrument: Instrument): number => {
          const node = reader === 'voice' ? instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('p')! : instrument.running().shared.byId.get('d')!
          return node.values[node.params.get(reader === 'voice' ? 'pan' : 'mix') as number] as number
        }
        const over = (running: Instrument, whenInactive: 'bypass' | 'off'): { next: Instrument; ducks: boolean } => {
          const plan = compileInstrumentPlan(patch(whenInactive), { sampleRate: RATE })
          const build = instrumentBuild(plan, RATE, 4, SAMPLES, undefined, running.running()).finish()
          const next = new Instrument(plan, RATE, 4, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
          next.adopt(running, build)
          return { next, ducks: build.ducks }
        }
        const render = (instrument: Instrument, blocks: number, out: number[], values: number[]): void => {
          for (let b = 0; b < blocks; b++) {
            out.push(...((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK)))
            values.push(read(instrument))
          }
        }
        const reference = instrumentFromPatch(patch('bypass'), RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
        reference.noteOn(60, 0.9)
        const expected: number[] = []
        const expectedValues: number[] = []
        render(reference, 40, expected, expectedValues)
        let instrument = instrumentFromPatch(patch('bypass'), RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
        instrument.noteOn(60, 0.9)
        const out: number[] = []
        const values: number[] = []
        render(instrument, 30, out, values)
        const toOff = over(instrument, 'off')
        expect(toOff.ducks).toBe(false)
        instrument = toOff.next
        render(instrument, 6, out, values)
        const toBypass = over(instrument, 'bypass')
        expect(toBypass.ducks).toBe(false)
        instrument = toBypass.next
        render(instrument, 4, out, values)
        if (active === 1) {
          expect(values).toEqual(expectedValues)
          expect(out).toEqual(expected)
          return
        }
        // Following the pass up to the install (the run without it), then holding its last frame, then following again.
        expect(values.slice(0, 30)).toEqual(expectedValues.slice(0, 30))
        expect(values.slice(30, 36).every((value) => value === values[29])).toBe(true)
        expect(values[29]).not.toBe(reader === 'newest' ? 0.35 : 0)
        expect(values[39]).toBe(expectedValues[39])
      })
    }
  }

  it('two installs within a fade turn the leftover round from its level, its slope continuous: no corner, at any block size', () => {
    // An inactive gain set to bypass by one install and back to off by another about 100 frames later, mid-fade: the leftover's level
    // slows, stops and comes back (its speed turned round over a sixteenth of a fade), as a switch reversed mid-fade does. Reversed
    // between two frames, the raised cosine would turn a corner of twice its slope there (−57.7 dBFS on a constant 0.1).
    const off = { gain: 0.5, active: 0 }
    const LENGTH = 30 * BLOCK
    for (const source of ['sine', 'constant'] as const) {
      for (const frames of [1, 37, 128]) {
        let fx = fxOf(insert('gain', off, 'off'))
        const out = new Float32Array(LENGTH)
        let installs = 0
        for (let start = 0; start < LENGTH; start += frames) {
          if (installs === 0 && start >= 10 * BLOCK) {
            fx = install(fx, insert('gain', off)).next
            installs++
          } else if (installs === 1 && start >= 10 * BLOCK + 100) {
            fx = install(fx, insert('gain', off, 'off')).next
            installs++
          }
          const count = Math.min(frames, LENGTH - start)
          const x = Float32Array.from({ length: count }, (_, i) => (source === 'sine' ? sine(start + i) : 0.1))
          out.set((fx.process([x], count)[0] as Float32Array).subarray(0, count), start)
        }
        expect(installs).toBe(2)
        // It came up, turned round below the bypass, and went back to silence.
        const peak = Math.max(...out.subarray(10 * BLOCK, 12 * BLOCK).map(Math.abs))
        expect(peak, `${source} at ${frames}`).toBeGreaterThan(0.01)
        expect(peak, `${source} at ${frames}`).toBeLessThan(0.1)
        expect(out.subarray(14 * BLOCK).every((value) => value === 0), `${source} at ${frames}`).toBe(true)
        // On the constant, the gain's own second difference times 0.1: the turn's bend, far under the bound.
        expect(secondDifference(out), `${source} at ${frames}`).toBeLessThan(source === 'constant' ? -75 : -60)
      }
    }
  })

  it('an install the block the leftover reaches silence builds no pairs, and the node stays silent', () => {
    const off = { gain: 0.5, active: 0 }
    const fx = fxOf(insert('gain', off))
    play(fx, 10)
    const toOff = install(fx, insert('gain', off, 'off'))
    // The fade down ends in the install's second block (240 frames): what it passed is cleared at the next one.
    play(toOff.next, 2, undefined, 10)
    const again = install(toOff.next, insert('gain', off, 'off'))
    expect(nodeOf(again.next, 'x').switch!.bypass).toBe(null)
    const [after] = play(again.next, 4, undefined, 12)
    expect(after.every((value) => value === 0)).toBe(true)
    expect(nodeOf(again.next, 'x').ios[0]!.outputs[0]![0]!.every((value) => value === 0)).toBe(true)
    // And bypassed again by the next install: the fade up from silence.
    const back = install(again.next, insert('gain', off))
    const [up] = play(back.next, 4, undefined, 16)
    expect(up[FADE + 10]).toBe(sine(16 * BLOCK + FADE + 10))
    expect(secondDifference(Float32Array.of(...after, ...up))).toBeLessThan(-60)
  })
})

/*
 * A binding across the `newest` boundary of a voice node whose pairs are built but whose new note's copy passes nothing (ADR-0008 rule 5:
 * "a binding that has read nothing of its source holds the stored value while the source is not at full level"): a node with latency
 * (its pairs built for its line, never bypassed), or one whose pairs an install built because its leftover still passed elsewhere. A new
 * note whose node is off from its first frame has passed nothing: the shared binding reads the stored value, not the last note's hold,
 * as it does from a node without pairs. And a binding goes back to a paired output only once that output runs at full level: while the
 * leftover still fades up into bypass after an install, it holds.
 */
describe('a binding of a paired output that has passed nothing, and one whose leftover fades up', () => {
  /** A voice LFO into `x` (of `type`), `x`'s output bound to a shared delay's mix (stored 0.35); `active` bound to velocity or stored. */
  const newest = (type: string, options: { readonly active?: number; readonly velocity?: boolean; readonly whenInactive?: 'bypass' | 'off' } = {}): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'm', type: 'lfo', params: { rate: 2 } },
        { id: 'x', type, params: { active: options.active ?? 1 }, ...(options.whenInactive === 'bypass' ? { whenInactive: 'bypass' as const } : {}) },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'g', type: 'gain' },
        { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in', 'm.uni>x.in', 'x.out>d.param:mix', ...(options.velocity === true ? ['note.velocity>x.param:active'] : [])],
    )
  const mixOf = (instrument: Instrument): number => {
    const node = instrument.running().shared.byId.get('d')!
    return node.values[node.params.get('mix') as number] as number
  }
  /** The slot of the sounding note at `pitch`. */
  const slotOf = (instrument: Instrument, pitch: number): number => instrument.voiceNotes().find((note) => note.pitch === pitch && !note.fading)!.slot
  const blocks = (instrument: Instrument, count: number, seen?: number[]): void => {
    for (let b = 0; b < count; b++) {
      instrument.render(BLOCK)
      seen?.push(mixOf(instrument))
    }
  }
  /**
   * Notes at `velocity`, 20 blocks each, until the pool has handed out a slot that had played before twice: the slots it hands out next
   * are ones that have rendered (`reused`, checked where the note starts). Returns the slots that played.
   */
  const cycle = (instrument: Instrument, velocity: number): Set<number> => {
    const played = new Set<number>()
    let repeats = 0
    for (let n = 0; n < 24 && repeats < 2; n++) {
      instrument.noteOn(36 + n, velocity)
      const slot = slotOf(instrument, 36 + n)
      if (played.has(slot)) repeats++
      played.add(slot)
      blocks(instrument, 20)
    }
    expect(repeats).toBe(2)
    return played
  }
  const over = (running: Instrument, patch: Patch, voices: number): Instrument => {
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, running.running()).finish()
    const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    return next
  }
  const pairsBuilt = (instrument: Instrument, slot: number): boolean => instrument.running().copies[slot]![0]!.byId.get('x')!.switch!.bypass !== null

  /**
   * `x` of `type` on, never bypassed, at `voices`: a note runs it, then a set turns it off (or `active` bound to velocity), and a second
   * note in a new or a reused slot is off from its first frame. Returns what the shared mix reads over that note's first 6 blocks.
   */
  const offFromItsFirstFrame = (type: string, voices: number, reused: boolean, by: 'set' | 'velocity'): number[] => {
    const instrument = instrumentFromPatch(newest(type, { velocity: by === 'velocity' }), RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
    const played = reused ? cycle(instrument, 0.9) : new Set<number>()
    instrument.noteOn(60, 0.9)
    played.add(slotOf(instrument, 60))
    const following: number[] = []
    blocks(instrument, 20, following)
    // The binding follows the node while it runs.
    expect(following.at(-1), type).not.toBe(Math.fround(0.35))
    if (by === 'set') {
      instrument.setParam('x', 'active', 0)
      const held: number[] = []
      blocks(instrument, 8, held)
      // The newest voice's node ran: its binding holds its last frame.
      expect(held.every((value) => value === held[0]), type).toBe(true)
      expect(held[0], type).not.toBe(Math.fround(0.35))
    }
    instrument.noteOn(64, by === 'velocity' ? 0.2 : 0.9)
    const slot = slotOf(instrument, 64)
    expect(played.has(slot), `${type}: the new note's slot has rendered before`).toBe(reused)
    // The node with latency has its pairs built for its line; the gain has none.
    expect(pairsBuilt(instrument, slot), type).toBe(type === 'latent64')
    const after: number[] = []
    blocks(instrument, 6, after)
    return after
  }

  for (const voices of [1, 4]) {
    for (const reused of [false, true]) {
      for (const by of ['set', 'velocity'] as const) {
        it(`a node with latency, never bypassed, ${voices} voice${voices === 1 ? '' : 's'}: a ${reused ? 'reused' : 'new'} voice off from its first frame (by ${by === 'set' ? 'a set' : 'velocity'}) reads the stored value across \`newest\`, as a gain does`, () => {
          for (const type of ['latent64', 'gain']) expect(offFromItsFirstFrame(type, voices, reused, by), type).toEqual([0, 1, 2, 3, 4, 5].map(() => Math.fround(0.35)))
        })
      }
    }
  }

  for (const voices of [1, 4]) {
    for (const reused of [false, true]) {
      for (const by of ['stored', 'set', 'velocity'] as const) {
        it(`a gain bypassed (${by}), installed to off, ${voices} voice${voices === 1 ? '' : 's'}: the old voice holds its last frame, a ${reused ? 'reused' : 'new'} voice reads the stored value`, () => {
          const patch = (whenInactive: 'bypass' | 'off'): Patch => newest('gain', { active: by === 'stored' ? 0 : 1, velocity: by === 'velocity', whenInactive })
          const velocity = by === 'velocity' ? 0.2 : 0.9
          let instrument = instrumentFromPatch(patch('bypass'), RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
          if (by === 'set') instrument.setParam('x', 'active', 0)
          const played = reused ? cycle(instrument, velocity) : new Set<number>()
          instrument.noteOn(60, velocity)
          played.add(slotOf(instrument, 60))
          const following: number[] = []
          blocks(instrument, 20, following)
          // Bypassed, the binding follows the pass: the LFO.
          expect(following.at(-1)).not.toBe(following.at(-2))
          instrument = over(instrument, patch('off'), voices)
          const held: number[] = []
          blocks(instrument, 6, held)
          // The old voice's pass fades out: the binding holds the last frame before it, never the stored value.
          expect(held.every((value) => value === held[0])).toBe(true)
          expect(held[0]).not.toBe(Math.fround(0.35))
          instrument.noteOn(64, velocity)
          const slot = slotOf(instrument, 64)
          expect(played.has(slot), 'the new note\'s slot has rendered before').toBe(reused)
          const after: number[] = []
          blocks(instrument, 4, after)
          expect(after).toEqual(after.map(() => Math.fround(0.35)))
        })
      }
    }
  }

  for (const voices of [1, 4]) {
    it(`a second install to off, 6 blocks after the leftover began to fade, builds no pairs in a voice that has not rendered since, ${voices} voice${voices === 1 ? '' : 's'}`, () => {
      const patch = (whenInactive: 'bypass' | 'off'): Patch => newest('gain', { active: 0, whenInactive })
      let instrument = instrumentFromPatch(patch('bypass'), RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 0.9)
      const first = slotOf(instrument, 60)
      blocks(instrument, 20)
      instrument = over(instrument, patch('off'), voices)
      blocks(instrument, 6)
      instrument = over(instrument, patch('off'), voices)
      // No copy builds pairs any more: the one that rendered has faded its leftover out, the others will read their plan's at their
      // first block.
      for (let slot = 0; slot < instrument.running().copies.length; slot++) expect(pairsBuilt(instrument, slot), `slot ${slot}`).toBe(false)
      instrument.noteOn(64, 0.9)
      const slot = slotOf(instrument, 64)
      expect(slot).not.toBe(first)
      expect(pairsBuilt(instrument, slot)).toBe(false)
      const after: number[] = []
      blocks(instrument, 4, after)
      expect(after).toEqual(after.map(() => Math.fround(0.35)))
    })
  }

  /*
   * An inactive gain bypassed, its output bound in its voice (a pan's position) or across `newest` (the shared delay's mix): an install to
   * off holds the binding at its last frame; an install back to bypass fades the leftover up from silence, and the binding holds until it
   * runs at full level, then blends back on the fade's curve. The LFO rises there, so what the binding reads rises: never below the held
   * value, never above the run without the installs, and the run without them at the end. Before, the binding blended back from the
   * install on, toward an output still fading up: the two fades multiplied, dipping to 0.70956 below both (0.92209 held, 0.97283 run).
   */
  for (const reader of ['voice', 'newest'] as const) {
    for (const frames of [128, 16]) {
      it(`an install back to bypass: a ${reader === 'voice' ? 'voice' : 'shared'} binding holds while the leftover fades up, then blends back, never below both ends, at blocks of ${frames}`, () => {
        const patch = (whenInactive: 'bypass' | 'off'): Patch =>
          noteGraphFrom(
            [
              { id: 'note', type: 'note' },
              { id: 'm', type: 'lfo', params: { rate: 2 } },
              { id: 'x', type: 'gain', params: { active: 0 }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
              { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
              ...(reader === 'voice' ? [{ id: 'p', type: 'pan' }] : [{ id: 'g', type: 'gain' }, { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } }]),
              { id: 'out', type: 'output' },
            ],
            [
              'note.pitch>osc.param:pitch',
              'm.uni>x.in',
              ...(reader === 'voice' ? ['osc.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'] : ['osc.out>g.in', 'g.out>d.in', 'd.out>out.in', 'x.out>d.param:mix']),
            ],
          )
        const read = (instrument: Instrument): number => {
          const node = reader === 'voice' ? instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('p')! : instrument.running().shared.byId.get('d')!
          return node.values[node.params.get(reader === 'voice' ? 'pan' : 'mix') as number] as number
        }
        const per = BLOCK / frames
        const render = (instrument: Instrument, count: number, values: number[]): void => {
          for (let b = 0; b < count * per; b++) {
            instrument.render(frames)
            values.push(read(instrument))
          }
        }
        const reference = instrumentFromPatch(patch('bypass'), RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
        reference.noteOn(60, 0.9)
        const expected: number[] = []
        render(reference, 44, expected)
        let instrument = instrumentFromPatch(patch('bypass'), RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
        instrument.noteOn(60, 0.9)
        const values: number[] = []
        render(instrument, 30, values)
        instrument = over(instrument, patch('off'), 4)
        render(instrument, 6, values)
        const held = values[30 * per - 1] as number
        expect(values.slice(30 * per, 36 * per).every((value) => value === held)).toBe(true)
        instrument = over(instrument, patch('bypass'), 4)
        render(instrument, 8, values)
        const back = values.slice(36 * per)
        const run = expected.slice(36 * per)
        // While the leftover fades up (one fade, 240 frames), the binding holds.
        const fade = Math.floor(FADE / frames)
        expect(back.slice(0, fade).every((value) => value === held), `held while the leftover fades up: ${back.slice(0, fade + 2)}`).toBe(true)
        for (let i = 0; i < back.length; i++) {
          expect(back[i]!, `${i}: ${back.slice(0, i + 1).join(' ')}`).toBeGreaterThanOrEqual(i === 0 ? held : back[i - 1]!)
          expect(back[i]!, `${i} against the run`).toBeLessThanOrEqual(run[i]!)
        }
        expect(back.at(-1)).toBe(run.at(-1))
      })
    }
  }
})

describe('a voice that starts again from silence with its switch off since its first block (`freshSwitches`\' quick path)', () => {
  /** `x`, a gain stored off, its output into a pan's position; bypassed or not as `whenInactive` says. */
  const voice = (whenInactive: 'bypass' | 'off'): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'm', type: 'lfo', params: { rate: 2 } },
        { id: 'x', type: 'gain', params: { active: 0 }, ...(whenInactive === 'bypass' ? { whenInactive } : {}) },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'p', type: 'pan' },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'm.uni>x.in', 'osc.out>p.in', 'p.out>out.in', 'x.out>p.param:pan'],
    )

  it('starts from what a first read leaves: nothing passed in this note yet, and the leftover at its plan\'s choice from frame 0', () => {
    let instrument = instrumentFromPatch(voice('off'), RATE, 1, SAMPLES, undefined, undefined, createNonFiniteCount())
    instrument.noteOn(60, 0.9)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    // An install to bypass: the leftover fades up from silence and arrives (its clock kept), its pairs passing.
    const plan = compileInstrumentPlan(voice('bypass'), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    instrument = next
    for (let b = 0; b < 6; b++) instrument.render(BLOCK)
    const copy = instrument.running().copies[0]![0]!
    const x = copy.byId.get('x')!
    expect(switchState(x)).toBe(OFF)
    expect(switchPassed(x)).toBe(1)
    expect(Number.isFinite(switchLeftAt(x))).toBe(true)
    // The voice ends and starts again from silence: its switch is not read again (unbound, stored off, off since its first block), so the
    // start leaves it as a first read would.
    restartStage(copy, false)
    expect(switchState(x)).toBe(OFF)
    expect(switchPassed(x)).toBe(0)
    expect(switchLeftAt(x)).toBe(Number.NEGATIVE_INFINITY)
  })
})
