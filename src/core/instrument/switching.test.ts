import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, type DspNode, type NodeSetup, requireNodeDefinition } from '../dsp'
import { type Patch, connect, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import type { RunningNode, RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { instrumentFromPatch } from './from-patch'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { matchPlans } from './install-match'
import { type PlanNode, compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { BLEND, ENTERING, LEAVING, OFF, RUNNING, switchState } from './switch'
import { fadeCurve } from './switch-fade'

/*
 * Switching nodes off and on (ADR-0008 rules 1 and 4 to 6, I4b step 2): read at a block's end and applied from the next block's start
 * with a fade at the node's outputs, or read as the order reaches the node in a first block; a node that is off is skipped and leaves
 * silence on audio and on a route and its last value on a binding; a node that wakes after its tail is reset first.
 */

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

/** A *Track in*, the node `x` of `type`, a *Track out*. */
const insert = (type: string, params: Record<string, number> = {}): Patch =>
  noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'x', type, params }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>out.in'])

const fxOf = (patch: Patch): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, new SampleBank(), 120, createNonFiniteCount())

const stageOf = (fx: FxGraph): RunningStage => fx.running().stage
const nodeOf = (fx: FxGraph, id: string): RunningNode => stageOf(fx).byId.get(id) as RunningNode

/** Block `block` of the 110 Hz sine at −20 dBFS, one channel. */
const sineBlock = (block: number): Float32Array[] => {
  const x = new Float32Array(BLOCK)
  for (let i = 0; i < BLOCK; i++) x[i] = AMPLITUDE * Math.sin((2 * Math.PI * 110 * (block * BLOCK + i)) / RATE)
  return [x]
}

/** `blocks` blocks of the sine through the graph, from block `from`, `before(b)` called before block `b`: both channels. */
const play = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0): [Float32Array, Float32Array] => {
  const left = new Float32Array(blocks * BLOCK)
  const right = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(from + b)
    const out = fx.process(sineBlock(from + b), BLOCK)
    left.set((out[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    right.set((out[1] ?? out[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return [left, right]
}

/** `blocks` blocks of `frames` frames of the sine through the graph, `before(b)` called before block `b`: the left channel. */
const playSized = (fx: FxGraph, blocks: number, frames: number, before?: (block: number) => void): Float32Array => {
  const left = new Float32Array(blocks * frames)
  for (let b = 0; b < blocks; b++) {
    before?.(b)
    const x = new Float32Array(frames)
    for (let i = 0; i < frames; i++) x[i] = AMPLITUDE * Math.sin((2 * Math.PI * 110 * (b * frames + i)) / RATE)
    left.set((fx.process([x], frames)[0] as Float32Array).subarray(0, frames), b * frames)
  }
  return left
}

/** Counts each instance's `process` calls (test-only: a spy on the instances, nothing in the engine). */
const countProcess = (runs: readonly DspNode[]): { readonly calls: () => number } => {
  const spies = runs.map((run) => vi.spyOn(run, 'process'))
  return { calls: () => spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0) }
}

const allZero = (views: readonly Float32Array[]): boolean => views.every((view) => view.every((value) => value === 0))

describe('switching a node off and on fades its outputs', () => {
  const cases: ReadonlyArray<readonly [string, Record<string, number>]> = [
    ['gain', {}],
    ['filter', { cutoff: 2000 }],
    ['delay', { time: 0.05 }],
    ['reverb', {}],
    ['pan', { pan: 0.3 }],
    ['compressor', {}],
  ]
  for (const [type, params] of cases) {
    it(`${type}: off and on again on the 110 Hz sine at −20 dBFS, no corner above −60 dBFS, silent while off`, () => {
      const fx = fxOf(insert(type, params))
      const [left, right] = play(fx, 120, (block) => {
        if (block === 40) fx.setParam('x', ACTIVE_PARAM, 0)
        if (block === 80) fx.setParam('x', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(left), `${type} left`).toBeLessThan(-60)
      expect(secondDifference(right), `${type} right`).toBeLessThan(-60)
      // Off: nothing out once the fade is down (set before block 40, read at its end, faded from block 41: 240 frames, or 480 for a node
      // that fades its inputs and then its outputs).
      expect(left.subarray(46 * BLOCK, 80 * BLOCK).every((value) => value === 0)).toBe(true)
      // On again: sound from the block after the read, coming up from silence over the fade.
      expect(Math.max(...left.subarray(85 * BLOCK, 90 * BLOCK).map(Math.abs))).toBeGreaterThan(0.01)
      expect(switchState(nodeOf(fx, 'x'))).toBe(RUNNING)
    })
  }

  /** Reversed at once, off/on/off a block apart, and flipped every block: no corner above −60 dBFS on the 110 Hz sine at −20 dBFS. */
  const turnedRound = (patch: Patch, label: string): void => {
    for (const frames of [120, 128, 37]) {
      const fx = fxOf(patch)
      const left = playSized(fx, 120, frames, (block) => {
        if (block === 40) fx.setParam('x', ACTIVE_PARAM, 0)
        if (block === 70) fx.setParam('x', ACTIVE_PARAM, 1)
        if (block === 71) fx.setParam('x', ACTIVE_PARAM, 0)
        if (block === 100) fx.setParam('x', ACTIVE_PARAM, 1)
      })
      expect(secondDifference(left), `${label} reversed at ${frames}`).toBeLessThan(-60)
    }
    const apart = fxOf(patch)
    const [left] = play(apart, 80, (block) => {
      if (block === 40 || block === 42) apart.setParam('x', ACTIVE_PARAM, 0)
      if (block === 41) apart.setParam('x', ACTIVE_PARAM, 1)
      if (block === 60) apart.setParam('x', ACTIVE_PARAM, 1)
    })
    expect(secondDifference(left), `${label} off/on/off`).toBeLessThan(-60)
    const flipping = fxOf(patch)
    const [chatter] = play(flipping, 120, (block) => {
      if (block >= 40 && block < 100) flipping.setParam('x', ACTIVE_PARAM, block % 2)
    })
    expect(secondDifference(chatter), `${label} every block`).toBeLessThan(-60)
  }

  // A node that fades its inputs and its outputs fades them one after the other, so the signal through it (its dry path) takes one
  // fade, not their product: reversals, at block sizes that put the turn anywhere, and a switch flipped every block.
  const chattering: ReadonlyArray<readonly [string, Record<string, number>]> = [
    ['eq', {}],
    ['eq', { midGain: 6 }],
    ['delay', { time: 0.05, mix: 0 }],
    ['reverb', { mix: 0 }],
    ['reverb', {}],
    ['comb', { mix: 0.5 }],
    ['gain', {}],
  ]
  for (const [type, params] of chattering) {
    it(`${type} ${JSON.stringify(params)}: reversed at once, off/on/off a block apart and flipped every block, no corner above −60 dBFS`, () => {
      turnedRound(insert(type, params), type)
    })
  }

  /*
   * Resonant settings, where the fade's shape shows most: a lowpass ringing near the sine, the same into a plain gain (whose own fade
   * then carries the louder ring), a 24 dB lowpass at 300 Hz, and a short delay at high feedback. Each is bounded against its own render
   * with no switch, `margin` above it and never looser than −60 dBFS: there a corner shows far below −60 (a linear fade, or a reversal
   * between two frames, reads 10 to 30 dB over the raised cosine with its turn). The patterns put the switch at fixed frame times
   * whatever the block size, from 1 frame to 128, so the turn and the fade's ends fall anywhere in a block. The sine comes up over its
   * first 1024 frames on a raised cosine and the second difference is read from four blocks before the first switch, so the render with
   * no switch is the steady state: a sine started at full level has a corner at frame 0, which the delay echoes at its mix for some 50
   * blocks (−92 dBFS at block 36, against −100 steady).
   */
  const RESONANT_SIZES = [1, 2, 7, 16, 37, 64, 97, 120, 128]
  const MEASURED_FROM = 36 * BLOCK
  const LENGTH = 120 * BLOCK
  /** The sine's level at frame `n`: up from 0 over its first `ONSET` frames on a raised cosine. */
  const ONSET = 1024
  const onset = (n: number): number => (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET))
  const at = (block: number): number => block * BLOCK
  const flipping: Array<readonly [number, number]> = []
  for (let block = 40; block < 100; block++) flipping.push([at(block), block % 2])
  /** The switch's value set at each frame time (before the block it falls in): off and on, reversed, off/on/off, flipped every 128 frames. */
  const RESONANT_PATTERNS: ReadonlyArray<readonly [string, ReadonlyArray<readonly [number, number]>]> = [
    ['off and on', [[at(40), 0], [at(80), 1]]],
    ['reversed', [[at(40), 0], [at(70), 1], [at(71), 0], [at(100), 1]]],
    ['off/on/off', [[at(40), 0], [at(41), 1], [at(42), 0], [at(60), 1]]],
    ['every block', flipping],
  ]

  /** The sine through the graph in blocks of `frames`, `events` set on `x` before the block their frame falls in: the left channel. */
  const renderEvents = (patch: Patch, frames: number, events: ReadonlyArray<readonly [number, number]>): Float32Array => {
    const fx = fxOf(patch)
    const out = new Float32Array(LENGTH)
    let next = 0
    for (let start = 0; start < LENGTH; start += frames) {
      const count = Math.min(frames, LENGTH - start)
      while (next < events.length && (events[next] as readonly [number, number])[0] < start + count) {
        fx.setParam('x', ACTIVE_PARAM, (events[next] as readonly [number, number])[1])
        next++
      }
      const x = new Float32Array(count)
      for (let i = 0; i < count; i++) x[i] = AMPLITUDE * Math.sin((2 * Math.PI * 110 * (start + i)) / RATE) * onset(start + i)
      out.set((fx.process([x], count)[0] as Float32Array).subarray(0, count), start)
    }
    return out
  }

  /*
   * Flipped every block, a switch amplitude-modulates the sine: its gain swings from full level down one block of fade and back every two
   * blocks (187.5 Hz), so sidebands sit at 110 ± 187.5 Hz, and a resonance near one rings it up (the 24 dB lowpass at 300 Hz against
   * 297.5 Hz: about −57 dBFS with no switch at all, the modulation alone). That is the modulation's sideband ringing, not a corner, and no
   * fade's shape takes it away; so the every-block pattern may also reach this reference plus 3 dB (the bound the binding test uses). The
   * reference is the patch with no switch, its fade's place (`place`) under a smooth modulation with the switch's own phase and depth at
   * 128-frame blocks: from block 41 (the first flip, set at block 40, is read at its end), down one block and up the next, 30 times, each
   * half a half-cosine; at the bottom one block of fade below full level less the turn's run-on, at the top the level the next block's
   * rise reaches plus that run-on (the speed turns round over a sixteenth of the fade, so the level runs on that far before it comes
   * back); from full level at the start and back to it at the end. Off the 128-frame timing (smaller blocks read the flip sooner) only
   * its phase differs, not the ring's level. A cornered fade still fails it: a linear fade, or a reversal between two frames, reads about
   * −48 dBFS at 37-frame blocks.
   */
  const smoothChatter = (patch: Patch, place: 'inputs' | 'outputs'): number => {
    const gain = (level: number): number => 0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, level / FADE)))
    const turn = Math.max(1, Math.round(FADE / 16))
    let runOn = 0
    for (let k = 1; k <= turn; k++) runOn += Math.max(0, 1 - (2 * k) / turn)
    // A turn moves the level on by one frame net, then the block's other frames at full speed.
    const low = gain(FADE - BLOCK - runOn)
    const high = gain(FADE - BLOCK + 1 + (BLOCK - turn) + runOn)
    const depth = (n: number): number => {
      if (n < at(41) || n >= at(101)) return 1
      const half = Math.floor((n - at(41)) / BLOCK)
      const u = ((n - at(41)) % BLOCK) / BLOCK
      const top = half === 0 || half === 59 ? 1 : high
      return low + (top - low) * (half % 2 === 0 ? 1 + Math.cos(Math.PI * u) : 1 - Math.cos(Math.PI * u)) * 0.5
    }
    const fx = fxOf(patch)
    const out = new Float32Array(LENGTH)
    for (let b = 0; b < LENGTH / BLOCK; b++) {
      const x = sineBlock(b)[0] as Float32Array
      for (let i = 0; i < BLOCK; i++) x[i] = (x[i] as number) * onset(b * BLOCK + i) * (place === 'inputs' ? depth(b * BLOCK + i) : 1)
      out.set((fx.process([x], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    if (place === 'outputs') for (let n = 0; n < out.length; n++) out[n] = Math.fround((out[n] as number) * depth(n))
    return secondDifference(out, MEASURED_FROM)
  }

  // Where the switch's fade sits, for the reference: on the node's audio inputs (a node that keeps its input in its state, whose outputs
  // stay at full level while a switch flipped every block keeps its level in the inputs' fade), or on its outputs (the gain after the
  // filter). The 24 dB lowpass at 300 Hz takes a wider margin: any 5 ms envelope reaches its resonance and rings it, a raised cosine with
  // no corner included (about 18 dB over its render with no switch off and on, 23 dB off/on/off), and a linear fade 8 dB more.
  const resonant: ReadonlyArray<readonly [string, Patch, number, 'inputs' | 'outputs']> = [
    ['filter at 150 Hz, resonance 15', insert('filter', { cutoff: 150, resonance: 15 }), 20, 'inputs'],
    [
      'gain after a filter at 150 Hz, resonance 15',
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 150, resonance: 15 } }, { id: 'x', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['in.out>f.in', 'f.out>x.in', 'x.out>out.in'],
      ),
      20,
      'outputs',
    ],
    ['24 dB filter at 300 Hz, resonance 8', insert('filter', { cutoff: 300, resonance: 8, slope: 1 }), 28, 'inputs'],
    ['delay at 3 ms, feedback 0.9', insert('delay', { time: 0.003, feedback: 0.9 }), 20, 'inputs'],
  ]
  for (const [label, patch, margin, place] of resonant) {
    it(`${label}: off and on, reversed, off/on/off and flipped every block at block sizes from 1 to 128, within ${margin} dB of its render with no switch`, () => {
      const dry = secondDifference(renderEvents(patch, BLOCK, []), MEASURED_FROM)
      const bound = Math.min(-60, dry + margin)
      const chatterBound = Math.max(bound, smoothChatter(patch, place) + 3)
      for (const [pattern, events] of RESONANT_PATTERNS) {
        for (const frames of RESONANT_SIZES) {
          const measured = secondDifference(renderEvents(patch, frames, events), MEASURED_FROM)
          expect(measured, `${label} ${pattern} at ${frames}`).toBeLessThan(pattern === 'every block' ? chatterBound : bound)
        }
      }
    })
  }

  it('a switch reversed mid-fade turns the fade round from its level, with no corner', () => {
    const fx = fxOf(insert('gain'))
    const twin = fxOf(insert('gain'))
    const [left] = play(fx, 30, (block) => {
      if (block === 10) fx.setParam('x', ACTIVE_PARAM, 0)
      if (block === 11) fx.setParam('x', ACTIVE_PARAM, 1)
    })
    const [dry] = play(twin, 30)
    expect(secondDifference(left)).toBeLessThan(-60)
    // Read off at block 10's end: block 11 fades down 128 frames, to FADE − 128; read on at block 11's end: block 12 comes up from that
    // level, its speed turned round over a sixteenth of the fade (15 frames, in which the level goes down 3.27 frames and back up 4.27),
    // so 51 frames in it is 1 + 36 frames above where it turned. The gain is the raised cosine of the level.
    const level = (frame: number): number => (left[frame] as number) / (dry[frame] as number)
    const at = 12 * BLOCK + 50
    expect(level(at)).toBeCloseTo(0.5 - 0.5 * Math.cos(Math.PI * ((FADE - BLOCK + 37) / FADE)), 3)
    expect(left.subarray(16 * BLOCK)).toEqual(dry.subarray(16 * BLOCK))
    // The turn alone, on a constant 0.1 (the gain's own second difference, times 0.1): reversed between two frames, the raised cosine
    // would turn a corner of twice its slope there (−57.7 dBFS at the middle); turned over 15 frames it reads about −81, at every block
    // size that puts the turn elsewhere.
    for (const frames of [128, 120, 100, 37]) {
      const turning = fxOf(insert('gain'))
      const constant = new Float32Array(frames).fill(AMPLITUDE)
      const out = new Float32Array(30 * frames)
      for (let b = 0; b < 30; b++) {
        if (b === 10) turning.setParam('x', ACTIVE_PARAM, 0)
        if (b === 11) turning.setParam('x', ACTIVE_PARAM, 1)
        out.set((turning.process([constant], frames)[0] as Float32Array).subarray(0, frames), b * frames)
      }
      expect(secondDifference(out), `turned round at blocks of ${frames}`).toBeLessThan(-78)
    }
  })

  it('an off node\'s process is not called after its fade, and its outputs are zeros', () => {
    const fx = fxOf(insert('gain'))
    const node = nodeOf(fx, 'x')
    const count = countProcess(node.runs)
    play(fx, 10)
    expect(count.calls()).toBe(10)
    fx.setParam('x', ACTIVE_PARAM, 0)
    // The block the set arrives in runs, then the two blocks of the fade (240 frames), then nothing.
    play(fx, 3, undefined, 10)
    expect(count.calls()).toBe(13)
    expect(switchState(node)).toBe(OFF)
    play(fx, 20, undefined, 13)
    expect(count.calls()).toBe(13)
    expect(allZero(node.ios[0]!.outputs.flat())).toBe(true)
  })
})

describe('what an off node leaves its readers (rule 5)', () => {
  /** An LFO bound to one pan's position and a gain's level (block and audio rate), routed into another pan's position. */
  const patch = (): Patch =>
    connect(
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'lfo', type: 'lfo', params: { rate: 3 } },
          { id: 'bound', type: 'pan' },
          { id: 'routed', type: 'pan' },
          { id: 'g', type: 'gain' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>bound.in', 'in.out>routed.in', 'in.out>g.in', 'bound.out>out.in', 'routed.out>out.in', 'g.out>out.in', 'lfo.out>bound.param:pan', 'lfo.uni>g.param:gain'],
      ),
      { node: 'lfo', port: 'out' },
      { node: 'routed', port: 'param:pan' },
      { role: 'route', depth: 0.5 },
    )

  it('a binding from an off LFO holds its last value; a route from it falls to its base over the fade', () => {
    const fx = fxOf(patch())
    const bound = nodeOf(fx, 'bound'), routed = nodeOf(fx, 'routed'), gain = nodeOf(fx, 'g')
    const gainParam = gain.params.get('gain') as number
    play(fx, 20)
    const held = bound.values[0] as number
    const lfo = nodeOf(fx, 'lfo')
    expect(Math.abs(routed.values[0] as number)).toBeGreaterThan(0.01)
    fx.setParam('lfo', ACTIVE_PARAM, 0)
    play(fx, 1, undefined, 20)
    // Read at block 20's end: the LFO ran on through block 20, so each binding takes block 20's last frame of its output (block mode:
    // its frame at the block's last place).
    const heldAt20 = bound.values[0] as number
    expect(heldAt20).not.toBe(held)
    const lastOut = lfo.ios[0]!.outputs[0]![0]![BLOCK - 1] as number
    const lastUni = lfo.ios[0]!.outputs[1]![0]![BLOCK - 1] as number
    const routedBefore = Math.abs(routed.values[0] as number)
    const trace: number[] = []
    play(fx, 6, () => trace.push(Math.abs(routed.values[0] as number)), 21)
    // The binding holds what it read last, at block rate and at audio rate (no buffer: the source holds still).
    expect(bound.values[0]).toBe(heldAt20)
    expect(bound.values[0]).toBe(lastOut)
    expect(gain.buffers[gainParam]).toBe(null)
    expect(gain.values[gainParam]).toBe(lastUni)
    expect(switchState(lfo)).toBe(OFF)
    // The route falls to the base (0) over the fade: lower each block, then the base itself.
    expect(Math.abs(routed.values[0] as number)).toBe(0)
    expect(trace[1]!).toBeLessThan(routedBefore)
    // The LFO's outputs are silent, and a route reads them as they are.
    expect(allZero(lfo.ios[0]!.outputs.flat())).toBe(true)
  })

  it('a binding takes the source again once the source is back at full level', () => {
    const fx = fxOf(patch())
    const bound = nodeOf(fx, 'bound')
    play(fx, 10)
    fx.setParam('lfo', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 10)
    const held = bound.values[0] as number
    fx.setParam('lfo', ACTIVE_PARAM, 1)
    // Read at block 20's end; it fades on over blocks 21 and 22 (the binding still holds), runs at full level from block 23's first frame,
    // and from there the binding goes from the value it held to the LFO over a fade (blocks 23 and 24).
    play(fx, 3, undefined, 20)
    expect(bound.values[0]).toBe(held)
    play(fx, 3, undefined, 23)
    expect(bound.values[0]).not.toBe(held)
    expect(switchState(nodeOf(fx, 'lfo'))).toBe(RUNNING)
    expect(bound.tables[0]!.held(0)).toBe(false)
  })

  it('a parameter never jumps when its binding\'s source stops or starts again: no corner above −60 dBFS on a gain it moves', () => {
    // An LFO bound to a gain's level (audio rate) on the 110 Hz sine at −20 dBFS, switched off and on again: the gain's output against
    // the bound, the held and the blended values.
    for (const source of ['lfo', 'oscillator'] as const) {
      const patch = noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'src', type: source, params: source === 'lfo' ? { rate: 3 } : { waveform: 0, pitch: 12 } },
          { id: 'g', type: 'gain' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>out.in', source === 'lfo' ? 'src.uni>g.param:gain' : 'src.out>g.param:gain'],
      )
      const fx = fxOf(patch)
      const [left] = play(fx, 160, (block) => {
        if (block === 20 || block === 90) fx.setParam('src', ACTIVE_PARAM, 0)
        if (block === 60 || block === 120) fx.setParam('src', ACTIVE_PARAM, 1)
      })
      const reference = fxOf(patch)
      const [dry] = play(reference, 160)
      expect(secondDifference(left), source).toBeLessThan(Math.max(-60, secondDifference(dry) + 3))
    }
  })
})

describe('a binding going back to its source (rule 5)', () => {
  /** A gain `s` on the input, bound to the level of a gain `g` on the input (audio rate): `s` makes the input, so it holds still on a constant. */
  const bound = (): Patch =>
    noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 's', type: 'gain' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>s.in', 'in.out>g.in', 'g.out>out.in', 's.out>g.param:gain'],
    )

  it('crossfades from the value it held to its source on the fade\'s raised cosine, frame by frame', () => {
    const fx = fxOf(bound())
    const gain = nodeOf(fx, 'g')
    const p = gain.params.get('gain') as number
    const seen: number[] = []
    const run = gain.runs[0]!
    const process = run.process.bind(run)
    vi.spyOn(run, 'process').mockImplementation((context, io, frame) => {
      const buffer = frame.buffers[p]
      for (let i = 0; i < context.frames; i++) seen.push(buffer ? (buffer[i] as number) : (frame.values[p] as number))
      process(context, io, frame)
    })
    // The source makes 0.5, then 0.2 while it is off. Off: set before block 10, read at its end, the binding holds block 10's last frame
    // (0.5). On: set before block 20, read at its end, it fades on over blocks 21 and 22 and runs at full level from block 23's first frame,
    // where the binding goes from 0.5 to 0.2 over one fade.
    for (let b = 0; b < 30; b++) {
      if (b === 10) fx.setParam('s', ACTIVE_PARAM, 0)
      if (b === 20) fx.setParam('s', ACTIVE_PARAM, 1)
      fx.process([new Float32Array(BLOCK).fill(b < 14 ? 0.5 : 0.2)], BLOCK)
    }
    const held = 0.5
    const source = Math.fround(0.2)
    const curve = fadeCurve(FADE)
    const start = 23 * BLOCK
    expect(seen[start - 1]).toBe(held)
    for (let i = 0; i < FADE; i++) {
      const at = i + 1
      const expected = Math.fround(held + (source - held) * (at < FADE ? (curve[at] as number) : 1))
      expect(seen[start + i], `frame ${at} of the blend`).toBeCloseTo(expected, 6)
    }
    expect(seen.slice(start + FADE).every((value) => value === source)).toBe(true)
  })

  it('an install while it crossfades carries the crossfade on: what it renders is the run without the install, bit for bit', () => {
    // An LFO bound to a gain's level, off at block 10 and on at block 20 (the binding blends back over blocks 23 and 24); the install,
    // right after block 23, changes only a spare gain that nothing hears, so it does not duck and keeps every other node and its tables.
    const patch = (spare: number): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'lfo', type: 'lfo', params: { rate: 3 } },
          { id: 'g', type: 'gain' },
          { id: 'spare', type: 'gain', params: { gain: spare } },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>out.in', 'lfo.uni>g.param:gain'],
      )
    const switched = (block: number, fx: FxGraph): void => {
      if (block === 10) fx.setParam('lfo', ACTIVE_PARAM, 0)
      if (block === 20) fx.setParam('lfo', ACTIVE_PARAM, 1)
    }
    const plain = fxOf(patch(1))
    const [reference] = play(plain, 40, (block) => switched(block, plain))
    const fx = fxOf(patch(1))
    const [before] = play(fx, 24, (block) => switched(block, fx))
    expect(nodeOf(fx, 'g').tables[0]!.mode(0)).toBe(BLEND)
    const plan = compileGraphPlan(patch(0.5), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, new SampleBank(), fx.running()).complete()
    expect(build.ducks).toBe(false)
    const next = new FxGraph(plan, RATE, new SampleBank(), 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    expect(nodeOf(next, 'g').tables[0]).not.toBe(nodeOf(fx, 'g').tables[0])
    const [after] = play(next, 16, undefined, 24)
    const rendered = new Float32Array(40 * BLOCK)
    rendered.set(before)
    rendered.set(after, 24 * BLOCK)
    expect(rendered).toEqual(reference)
  })
})

describe('what a switch reads', () => {
  it('a switch bound to a stereo source hears it downmixed, as a socket does: the mean of its two channels above 0.5', () => {
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in', 'in.out>g.param:active'])
    const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 2, 2), RATE, new SampleBank(), 120, createNonFiniteCount())
    const block = (left: number, right: number): Float32Array[] => [new Float32Array(BLOCK).fill(left), new Float32Array(BLOCK).fill(right)]
    for (let b = 0; b < 4; b++) fx.process(block(1, 0.2), BLOCK)
    expect(switchState(nodeOf(fx, 'g'))).toBe(RUNNING)
    // (1 + 0) / 2 is 0.5: not above it, off.
    for (let b = 0; b < 4; b++) fx.process(block(1, 0), BLOCK)
    expect(switchState(nodeOf(fx, 'g'))).toBe(OFF)
  })

  it('a node set to bypass and switched off passes its pair (I4b step 3); one without pairs is off', () => {
    const patch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'gain', params: { gain: 0.5, active: 0 }, whenInactive: 'bypass' }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>out.in'])
    const fx = fxOf(patch)
    const count = countProcess(nodeOf(fx, 'x').runs)
    const [left] = play(fx, 5)
    // The input itself from the first frame, the gain never run.
    expect(left.every((value, n) => value === (sineBlock(Math.floor(n / BLOCK))[0] as Float32Array)[n % BLOCK])).toBe(true)
    expect(left.some((value) => value !== 0)).toBe(true)
    expect(count.calls()).toBe(0)
    // *Follower* has a switch and no pairs: set to bypass, it is off.
    const follower = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'follower', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>out.in'])
    const [silent] = play(fxOf(follower), 5)
    expect(silent.every((value) => value === 0)).toBe(true)
  })
})

describe('a reader\'s sum while a source is off', () => {
  it('leaves the off source out, bit for bit as before, and takes it again when it runs', () => {
    const patch = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain', params: { gain: 0.5 } }, { id: 'b', type: 'gain', params: { gain: 0.25 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>a.in', 'in.out>b.in', 'a.out>out.in', 'b.out>out.in'],
    )
    const fx = fxOf(patch)
    const sum = nodeOf(fx, 'out').sums[0]!
    const skip = sum.skip!
    expect(Array.from(skip)).toEqual([0, 0, 0])
    play(fx, 5)
    fx.setParam('a', ACTIVE_PARAM, 0)
    play(fx, 3, undefined, 5)
    // Off and cleared at block 8, its first skipped: from then on the sum leaves it out (a flag per source, then the count).
    play(fx, 1, undefined, 8)
    expect(Array.from(skip)).toEqual([1, 0, 1])
    // What the graph renders while `a` is off is `b` alone, read as the patch without `a` reads it.
    const alone = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'b', type: 'gain', params: { gain: 0.25 } }, { id: 'out', type: 'trackOut' }], ['in.out>b.in', 'b.out>out.in']))
    const [left] = play(fx, 10, undefined, 9)
    const [reference] = play(alone, 10, undefined, 9)
    expect(left.every((value, i) => value === reference[i])).toBe(true)
    fx.setParam('a', ACTIVE_PARAM, 1)
    play(fx, 1, undefined, 19)
    expect(Array.from(skip)).toEqual([0, 0, 0])
  })
})

describe('a reader whose input sum has one source left', () => {
  const sameBits = (a: Float32Array, b: Float32Array): boolean => {
    const x = new Int32Array(a.buffer, a.byteOffset, a.length)
    const y = new Int32Array(b.buffer, b.byteOffset, b.length)
    return x.length === y.length && x.every((bits, i) => bits === y[i])
  }
  const mixed = (): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'a', type: 'gain', params: { gain: 0.5 } },
        { id: 'b', type: 'gain', params: { gain: 0.25 } },
        { id: 'mix', type: 'gain', params: { gain: 0.8 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>a.in', 'in.out>b.in', 'a.out>mix.in', 'b.out>mix.in', 'mix.out>out.in'],
    )

  it('reads it in place, its sum not run, bit for bit what the patch without the others renders; and sums again when they run', () => {
    const fx = fxOf(mixed())
    const mix = nodeOf(fx, 'mix')
    const sum = mix.sums[0]!
    play(fx, 5)
    expect(mix.aliased).toBe(0)
    fx.setParam('a', ACTIVE_PARAM, 0)
    play(fx, 4, undefined, 5)
    expect(mix.aliased).toBe(1)
    expect(sum.alias!.active).toBe(true)
    // The sum's own buffer is not written while the input is read in place.
    const target = sum.targets[0]!
    target.fill(7)
    const alone = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'b', type: 'gain', params: { gain: 0.25 } }, { id: 'mix', type: 'gain', params: { gain: 0.8 } }, { id: 'out', type: 'trackOut' }], ['in.out>b.in', 'b.out>mix.in', 'mix.out>out.in']))
    const [left, right] = play(fx, 10, undefined, 9)
    const [refLeft, refRight] = play(alone, 10, undefined, 9)
    expect(Math.max(...left.map(Math.abs))).toBeGreaterThan(0.01)
    expect(sameBits(left, refLeft) && sameBits(right, refRight)).toBe(true)
    expect(target.every((value) => value === 7)).toBe(true)
    // Back on: the sum runs again from the block it fades on in.
    fx.setParam('a', ACTIVE_PARAM, 1)
    play(fx, 2, undefined, 19)
    expect(mix.aliased).toBe(0)
    expect(sum.alias!.active).toBe(false)
    expect(mix.ios[0]!.inputs[0]).toBe(mix.aliasIos[0]!.inputs[0])
  })
})

describe('a binding across the voice→shared boundary (rule 5)', () => {
  /** A voice LFO, its switch on the velocity when `velocity`, bound to a shared delay's mix. */
  const patch = (velocity: boolean): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { rate: 5 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>out.in', 'lfo.uni>d.param:mix', ...(velocity ? ['note.velocity>lfo.param:active'] : [])],
    )
  const instrumentOf = (velocity: boolean) => instrumentFromPatch(patch(velocity), RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())
  const mixOf = (instrument: Instrument): number => {
    const delay = instrument.running().shared.byId.get('d')!
    return delay.values[delay.params.get('mix') as number] as number
  }
  const blocks = (instrument: Instrument, count: number): number[] => Array.from({ length: count }, () => (instrument.render(BLOCK), mixOf(instrument)))

  it('holds the stored value while the newest voice\'s node has not run, and follows it again in a newer voice where it is on', () => {
    const instrument = instrumentOf(true)
    instrument.noteOn(60, 0.9)
    const moving = blocks(instrument, 20)
    expect(new Set(moving.slice(5)).size).toBeGreaterThan(5)
    // A newer voice whose LFO reads off from its first frame: the shared binding takes the stored value, not the LFO's zeros.
    instrument.noteOn(64, 0.3)
    const stored = blocks(instrument, 10)
    expect(stored.slice(1).every((value) => value === Math.fround(0.35))).toBe(true)
    // A newer one where it is on: the binding reads it again.
    instrument.noteOn(67, 0.9)
    const again = blocks(instrument, 20)
    expect(new Set(again.slice(2)).size).toBeGreaterThan(5)
    expect(again.slice(2).every((value) => value !== Math.fround(0.35))).toBe(true)
  })

  it('a re-off while the shared binding blends back holds what it reads, at blocks of 128, 37 and 97, off again 1 to 5 blocks after the on', () => {
    for (const size of [128, 37, 97]) {
      for (let again = 1; again <= 5; again++) {
        const instrument = instrumentOf(false)
        instrument.noteOn(60, 0.9)
        const run = (count: number): number[] => Array.from({ length: count }, () => (instrument.render(size), mixOf(instrument)))
        run(40)
        instrument.setParam('lfo', ACTIVE_PARAM, 0)
        run(30)
        instrument.setParam('lfo', ACTIVE_PARAM, 1)
        run(again)
        instrument.setParam('lfo', ACTIVE_PARAM, 0)
        const after = run(40)
        // It never falls into the fading target: once held, it stays where it was.
        const settled = after.slice(10)
        expect(settled.every((value) => value === settled[0]), `${size} ${again}`).toBe(true)
        expect(after.every((value) => value > 0.05), `${size} ${again}`).toBe(true)
      }
    }
  })

  it('holds what it read last when the newest voice\'s node is switched off while it runs', () => {
    const instrument = instrumentOf(false)
    instrument.noteOn(60, 0.9)
    blocks(instrument, 20)
    instrument.setParam('lfo', ACTIVE_PARAM, 0)
    const after = blocks(instrument, 10)
    // Read at the set's block's end: the binding holds from the block after, at the last frame it read.
    const held = after[1] as number
    expect(after.slice(1).every((value) => value === held)).toBe(true)
    expect(held).not.toBe(0)
    expect(held).not.toBe(Math.fround(0.35))
  })
})

describe('a switch in a block the track splits (decision 2: read at the block\'s end)', () => {
  /** A global random and a voice oscillator, each with a curve on its switch: on, then off from frame 110 of the block. */
  const patch = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'rnd', type: 'random', params: { min: 0.5, max: 0.5 } },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'g', type: 'gain' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>out.in', 'rnd.out>g.param:gain'],
  )
  const ones = new Float64Array(BLOCK).fill(1)
  const offLate = new Float64Array(BLOCK).fill(1).fill(0, 110)
  const states = (split: boolean): number[][] => {
    const instrument = instrumentFromPatch(patch, RATE, 2, new SampleBank(), undefined, undefined, createNonFiniteCount())
    instrument.noteOn(60, 0.8)
    const curve = (values: Float64Array) => {
      instrument.clearAutomation()
      instrument.setAutomationCurve('rnd', ACTIVE_PARAM, values)
      instrument.setAutomationCurve('osc', ACTIVE_PARAM, values)
    }
    const read = () => {
      const voice = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!
      return [switchState(instrument.running().global.byId.get('rnd')!), switchState(voice.byId.get('osc')!)]
    }
    const out: number[][] = []
    for (let b = 0; b < 4; b++) {
      curve(ones)
      instrument.render(BLOCK)
    }
    curve(offLate)
    if (split) {
      instrument.beginBlock(BLOCK)
      instrument.renderPart(0, 100)
      instrument.renderPart(100, 28)
      instrument.endBlock()
    } else instrument.render(BLOCK)
    out.push(read())
    // Back on in the next block's curve: it was read off at the last block's end, so it fades back on.
    curve(ones)
    instrument.render(BLOCK)
    out.push(read())
    return out
  }

  it('a curve that turns off in a later segment is read at the block\'s end, as an unsplit block reads it, global and voice', () => {
    const whole = states(false)
    expect(whole[0]).toEqual([LEAVING, LEAVING])
    expect(states(true)).toEqual(whole)
  })
})

describe('an install and a node that is off', () => {
  const SAMPLES = new SampleBank()
  const graph = (filterActive: number, from: 'g' | 'h', extra: readonly string[] = []): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'g', type: 'gain' },
        { id: 'h', type: 'gain', params: { gain: 0.5 } },
        { id: 'f', type: 'filter', params: { active: filterActive } },
        { id: 'k', type: 'control', params: { value: 0.5 } },
        { id: 'spare', type: 'gain' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>g.in', 'in.out>h.in', `${from}.out>f.in`, 'f.out>out.in', ...extra],
    )

  it('a kept node that is off, whose input the install changes, does not hold the install\'s fade down', () => {
    for (const active of [1, 0]) {
      const fx = fxOf(graph(active, 'g'))
      play(fx, 10)
      const plan = compileGraphPlan(graph(active, 'h'), { sampleRate: RATE }, 1, 2)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      play(fx, 4, undefined, 10)
      expect(build.stage.fadedDown, `active ${active}`).toBe(true)
    }
  })

  it('a node fading its inputs for an install and for its switch at once takes in a continuous signal down to silence before it stops', () => {
    const fx = fxOf(graph(1, 'g'))
    play(fx, 10)
    const plan = compileGraphPlan(graph(1, 'h'), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    build.stage.fadeDown()
    let block = 10
    while (!build.stage.fadedDown) play(fx, 1, undefined, block++)
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    const filter = nodeOf(next, 'f')
    expect(filter.fadeDir).toBe(1)
    // Every frame the filter takes in, block after block.
    const taken: number[] = []
    const run = filter.runs[0]!
    const process = run.process.bind(run)
    vi.spyOn(run, 'process').mockImplementation((context, io, frame) => {
      const input = io.inputs[0]![0]!
      for (let i = 0; i < context.frames; i++) taken.push(input[i] as number)
      process(context, io, frame)
    })
    next.setParam('f', ACTIVE_PARAM, 0)
    play(next, 8, undefined, block)
    expect(switchState(filter)).toBe(OFF)
    // The install's fade up and the switch's fade down meet in a block: what enters its state has no step, and ends at 0.
    expect(taken[taken.length - 1]).toBe(0)
    expect(secondDifference(Float32Array.from(taken))).toBeLessThan(-60)
  })

  it('a node an install makes new that reads off leaves no input fade running', () => {
    const fx = fxOf(graph(1, 'g'))
    play(fx, 10)
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'g', type: 'gain' },
        { id: 'h', type: 'gain', params: { gain: 0.5 } },
        { id: 'f', type: 'filter' },
        { id: 'k', type: 'control', params: { value: 0.5 } },
        { id: 'spare', type: 'gain' },
        { id: 'fresh', type: 'delay', params: { active: 0 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>g.in', 'in.out>h.in', 'g.out>f.in', 'f.out>fresh.in', 'fresh.out>out.in'],
    )
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    play(next, 5, undefined, 10)
    expect(stageOf(next).fading).toBe(0)
  })

  it('a node rebuilt in place that reads off leaves its readers\' carried holds as they are', () => {
    const bound = (spread: number, active?: number): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'r', type: 'reverb', params: { mix: 1, spread, ...(active === undefined ? {} : { active }) } },
          { id: 'p', type: 'pan' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>r.in', 'in.out>p.in', 'p.out>out.in', 'r.out>p.param:pan'],
      )
    const fx = fxOf(bound(0))
    play(fx, 30)
    fx.setParam('r', ACTIVE_PARAM, 0)
    play(fx, 6, undefined, 30)
    const held = nodeOf(fx, 'p').values[0] as number
    expect(held).not.toBe(0)
    const plan = compileGraphPlan(bound(0.5, 0), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    expect(nodeOf(next, 'r').runs[0]).not.toBe(nodeOf(fx, 'r').runs[0])
    play(next, 4, undefined, 36)
    expect(switchState(nodeOf(next, 'r'))).toBe(OFF)
    expect(nodeOf(next, 'p').values[0]).toBe(held)
  })
})

describe('a hold in a block the track splits', () => {
  it('takes the last frame of the block for a voice and a shared holder, as the block put back whole reads it', () => {
    // A control's value (ramping) is a global random's range; the random is bound to a shared delay's mix and a voice gain's level.
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'k', type: 'control', params: { value: 0.1 } },
        { id: 'rnd', type: 'random' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'g', type: 'gain' },
        { id: 'd', type: 'delay', params: { time: 0.05 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in', 'k.out>rnd.param:min', 'k.out>rnd.param:max', 'rnd.out>d.param:mix', 'rnd.out>g.param:gain'],
    )
    const run = (switching: boolean) => {
      const instrument = instrumentFromPatch(patch, RATE, 2, new SampleBank(), undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 0.8)
      for (let b = 0; b < 4; b++) instrument.render(BLOCK)
      instrument.setParam('k', 'value', 0.9)
      instrument.beginBlock(BLOCK)
      instrument.renderPart(0, 100)
      if (switching) instrument.setParam('rnd', ACTIVE_PARAM, 0)
      instrument.renderPart(100, 28)
      instrument.endBlock()
      const delay = instrument.running().shared.byId.get('d')!
      const gain = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('g')!
      const read = () => [delay.values[delay.params.get('mix') as number] as number, gain.values[gain.params.get('gain') as number] as number]
      const atSplit = read()
      for (let b = 0; b < 3; b++) instrument.render(BLOCK)
      return { atSplit, after: read() }
    }
    const twin = run(false)
    const switched = run(true)
    // What both read at the split block's end is its last frame, the value the switched one holds from then on.
    expect(switched.atSplit).toEqual(twin.atSplit)
    expect(switched.after).toEqual(twin.atSplit)
    expect(twin.atSplit[0]).toBeGreaterThan(0.2)
  })
})

describe('a binding across the stages', () => {
  it('a voice\'s binding from a global node holds while that node is off', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'rnd', type: 'random', params: { min: 0.7, max: 0.7 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'p', type: 'pan' },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>out.in', 'rnd.out>p.param:pan'],
    )
    const instrument = instrumentFromPatch(patch, RATE, 2, new SampleBank(), undefined, undefined, createNonFiniteCount())
    instrument.noteOn(60, 0.8)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    const slot = instrument.voiceNotes()[0]!.slot
    const pan = instrument.running().copies[slot]![0]!.byId.get('p')!
    expect(pan.values[0]).toBe(Math.fround(0.7))
    instrument.setParam('rnd', ACTIVE_PARAM, 0)
    for (let b = 0; b < 6; b++) instrument.render(BLOCK)
    expect(switchState(instrument.running().global.byId.get('rnd')!)).toBe(OFF)
    expect(pan.values[0]).toBe(Math.fround(0.7))
  })
})

describe('one hold for every binding, whatever stages its reader and its source are in (rule 5)', () => {
  const SAMPLES = new SampleBank()

  /** Every frame of parameter `param` as `node`'s first instance reads it in its `process` (a spy, nothing in the engine). */
  const framesSeen = (node: RunningNode, param: string): number[] => {
    const p = node.params.get(param) as number
    const frames: number[] = []
    const run = node.runs[0]!
    const process = run.process.bind(run)
    vi.spyOn(run, 'process').mockImplementation((context, io, frame) => {
      const buffer = frame.buffers[p]
      for (let i = 0; i < context.frames; i++) frames.push(buffer ? (buffer[i] as number) : (frame.values[p] as number))
      process(context, io, frame)
    })
    return frames
  }
  const largestStep = (frames: readonly number[]): number => {
    let largest = 0
    for (let i = 1; i < frames.length; i++) largest = Math.max(largest, Math.abs((frames[i] as number) - (frames[i - 1] as number)))
    return largest
  }

  /** The instrument `patch` makes over `running`, installed by identity as the engine installs it, and whether the install ducks. */
  const installOver = (running: Instrument, patch: Patch, voices: number): { readonly next: Instrument; readonly ducks: boolean } => {
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, running.running()).finish()
    const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    return { next, ducks: build.ducks }
  }
  const sharedValue = (instrument: Instrument, id: string, param: string): number => {
    const node = instrument.running().shared.byId.get(id)!
    return node.values[node.params.get(param) as number] as number
  }

  it('a source in the global stage switched off again while a voice\'s or the shared stage\'s binding blends back: it holds the blend\'s last frame, no step', () => {
    // A global random at 0.9, held while it is off; set to 0.1 and on, it fades on and the binding blends from 0.9 to 0.1 over a fade,
    // then it is switched off again 1 to 5 blocks after the on: in the fade on (the hold goes on), at its end, in the blend, after it.
    const patch = (reader: 'g' | 'd'): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'rnd', type: 'random', params: { min: 0.9, max: 0.9 } },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'g', type: 'gain' },
          { id: 'd', type: 'delay', params: { time: 0.05 } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in', reader === 'g' ? 'rnd.out>g.param:gain' : 'rnd.out>d.param:mix'],
      )
    for (const reader of ['g', 'd'] as const) {
      for (let again = 1; again <= 5; again++) {
        const instrument = instrumentFromPatch(patch(reader), RATE, 2, SAMPLES, undefined, undefined, createNonFiniteCount())
        instrument.noteOn(60, 0.8)
        for (let b = 0; b < 10; b++) instrument.render(BLOCK)
        expect(instrument.running().global.byId.has('rnd')).toBe(true)
        const node = reader === 'g' ? instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('g')! : instrument.running().shared.byId.get('d')!
        const seen = framesSeen(node, reader === 'g' ? 'gain' : 'mix')
        instrument.setParam('rnd', ACTIVE_PARAM, 0)
        for (let b = 0; b < 6; b++) instrument.render(BLOCK)
        instrument.setParam('rnd', 'min', 0.1)
        instrument.setParam('rnd', 'max', 0.1)
        instrument.setParam('rnd', ACTIVE_PARAM, 1)
        for (let b = 0; b < again; b++) instrument.render(BLOCK)
        instrument.setParam('rnd', ACTIVE_PARAM, 0)
        for (let b = 0; b < 8; b++) instrument.render(BLOCK)
        const label = `${reader} off again ${again} blocks after the on`
        // No frame moves more than the blend's steepest step (0.8 over one fade on the raised cosine: π/2 · 0.8 / FADE at its middle)
        // and the random's own glide to its new range, under twice 0.8 / FADE: the parameter never jumps (holding the last block's value
        // instead would step by 0.43).
        expect(largestStep(seen), label).toBeLessThanOrEqual((2 * 0.8) / FADE)
        // Held from the block after the re-off is read, at what it read last: the last blocks are one value, the one before them.
        const settled = seen.slice(-4 * BLOCK)
        expect(settled.every((value) => value === settled[0]), label).toBe(true)
        expect(seen[seen.length - 5 * BLOCK - 1], label).toBe(settled[0])
      }
    }
  })

  it('across `newest`, the shared binding holds the last frame the newest voice\'s node made before it began leaving', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { rate: 5 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>out.in', 'lfo.uni>d.param:mix'],
    )
    for (const size of [128, 37, 97]) {
      const instrument = instrumentFromPatch(patch, RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 0.9)
      for (let b = 0; b < 20; b++) instrument.render(size)
      const lfo = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('lfo')!
      instrument.setParam('lfo', ACTIVE_PARAM, 0)
      // Read off at this block's end: the last frame it makes at full level.
      instrument.render(size)
      const last = lfo.ios[0]!.outputs[1]![0]![size - 1] as number
      const after = Array.from({ length: 6 }, () => (instrument.render(size), sharedValue(instrument, 'd', 'mix')))
      expect(after.every((value) => value === last), `${size}`).toBe(true)
    }
  })

  it('across `newest`, a shared parameter never jumps when the newest voice\'s node stops or starts again (audio rate, frame by frame)', () => {
    // A voice LFO bound across `newest` to a shared gain's level (an audio-rate parameter: each frame as the gain reads it).
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { rate: 5 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'd', type: 'delay', params: { mix: 0.35, time: 0.05 } },
        { id: 'sg', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>sg.in', 'sg.out>out.in', 'lfo.uni>sg.param:gain'],
    )
    for (const size of [128, 37]) {
      const instrument = instrumentFromPatch(patch, RATE, 4, SAMPLES, undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 0.9)
      for (let b = 0; b < 20; b++) instrument.render(size)
      const gain = instrument.running().shared.byId.get('sg')!
      const seen = framesSeen(gain, 'gain')
      const blocks = (ms: number) => Math.ceil((ms / 1000) * (RATE / size))
      instrument.setParam('lfo', ACTIVE_PARAM, 0)
      for (let b = 0; b < blocks(100); b++) instrument.render(size)
      instrument.setParam('lfo', ACTIVE_PARAM, 1)
      for (let b = 0; b < blocks(100); b++) instrument.render(size)
      // The LFO's own slope is under 1e-3 a frame. It resumes where it froze, so the blend from the held value covers only what it moved
      // while fading on (under 0.25), its steepest step π/2 · 0.25 / FADE on the raised cosine: under 1 / FADE more.
      expect(largestStep(seen), `${size}`).toBeLessThan(1e-3 + 1 / FADE)
      expect(new Set(seen.slice(-blocks(50) * size)).size, `${size}`).toBeGreaterThan(10)
    }
  })

  it('a voice that starts from silence reads the stored value for a global source that is off, never the last note\'s hold, and follows one that is on at once', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'rnd', type: 'random', params: { min: 0.7, max: 0.7 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'env', type: 'envelope', params: { attack: 0.001, decay: 0.01, sustain: 1, release: 0.002 } },
        { id: 'a', type: 'gain' },
        { id: 'p', type: 'pan', params: { pan: 0.3 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>a.in', 'note.gate>env.gate', 'env.out>a.cv', 'a.out>p.in', 'p.out>out.in', 'rnd.out>p.param:pan'],
    )
    const instrument = instrumentFromPatch(patch, RATE, 1, SAMPLES, undefined, undefined, createNonFiniteCount())
    const pan = () => instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('p')!.values[0] as number
    const end = () => {
      instrument.noteOff(instrument.voiceNotes()[0]!.pitch)
      for (let b = 0; b < 400 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
      expect(instrument.activeVoiceCount).toBe(0)
    }
    instrument.noteOn(60, 0.8)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    instrument.setParam('rnd', ACTIVE_PARAM, 0)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    expect(pan()).toBe(Math.fround(0.7))
    end()
    instrument.noteOn(62, 0.8)
    instrument.render(BLOCK)
    expect(pan()).toBe(Math.fround(0.3))
    end()
    // Back on while no voice sounds: the next note reads it from its first frame.
    instrument.setParam('rnd', ACTIVE_PARAM, 1)
    for (let b = 0; b < 4; b++) instrument.render(BLOCK)
    instrument.noteOn(64, 0.8)
    instrument.render(BLOCK)
    expect(pan()).toBe(Math.fround(0.7))
  })

  describe('installs', () => {
    /** A voice node `m` (an LFO) bound to a shared delay's mix (stored 0.35); the delay `delayType` (a reverb rebuilds it in place). */
    const acrossNewest = (type: string, params: Record<string, number>, wires: readonly string[] = ['m.out>d.param:mix'], delayType = 'delay'): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'm', type, params },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'g', type: 'gain' },
          { id: 'd', type: delayType, params: delayType === 'delay' ? { mix: 0.35, time: 0.05 } : { mix: 0.35 } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in', ...wires],
      )
    /** An instrument of `patch`, its note's LFO switched off after 30 blocks and 8 more played. */
    const offAfterPlaying = (patch: Patch, voices: number): Instrument => {
      const instrument = instrumentFromPatch(patch, RATE, voices, SAMPLES, undefined, undefined, createNonFiniteCount())
      instrument.noteOn(60, 0.9)
      for (let b = 0; b < 30; b++) instrument.render(BLOCK)
      expect(instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.has('m')).toBe(true)
      instrument.setParam('m', ACTIVE_PARAM, 0)
      for (let b = 0; b < 8; b++) instrument.render(BLOCK)
      return instrument
    }

    it('a voice node an install rebuilds in place reading off leaves the shared binding\'s hold across `newest` as it is, with no duck', () => {
      const running = offAfterPlaying(acrossNewest('lfo', { rate: 2 }), 4)
      const held = sharedValue(running, 'd', 'mix')
      expect(held).not.toBe(Math.fround(0.35))
      const { next, ducks } = installOver(running, acrossNewest('oscillator', { waveform: 0, active: 0 }), 4)
      expect(ducks).toBe(false)
      const after = Array.from({ length: 4 }, () => (next.render(BLOCK), sharedValue(next, 'd', 'mix')))
      const voice = next.running().copies[next.voiceNotes()[0]!.slot]![0]!
      expect(switchState(voice.byId.get('m')!)).toBe(OFF)
      expect(after).toEqual([held, held, held, held])
    })

    it('the first note after an install that rebuilt a node stored off in a kept voice reads the stored value, not the last note\'s hold', () => {
      // A voice LFO bound to a voice gain's level (stored 0.35), off and held while the note plays, the note ended.
      const patch = (type: string, params: Record<string, number>): Patch =>
        noteGraphFrom(
          [
            { id: 'note', type: 'note' },
            { id: 'm', type, params },
            { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
            { id: 'g', type: 'gain', params: { gain: 0.35 } },
            { id: 'env', type: 'envelope', params: { release: 0.01 } },
            { id: 'a', type: 'gain' },
            { id: 'out', type: 'output' },
          ],
          ['note.pitch>osc.param:pitch', 'note.pitch>m.param:frequency', 'osc.out>g.in', 'g.out>a.in', 'a.out>out.in', 'env.out>a.param:gain', 'm.out>g.param:gain'],
        )
      for (const install of [false, true]) {
        let instrument = offAfterPlaying(patch('lfo', { rate: 2 }), 1)
        const gain = () => {
          const node = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('g')!
          return node.values[node.params.get('gain') as number] as number
        }
        expect(gain()).not.toBe(Math.fround(0.35))
        instrument.noteOff(60)
        for (let b = 0; b < 400 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
        expect(instrument.activeVoiceCount).toBe(0)
        if (install) instrument = installOver(instrument, patch('oscillator', { waveform: 0, active: 0 }), 1).next
        instrument.noteOn(64, 0.9)
        instrument.render(BLOCK)
        expect(gain(), `install ${install}`).toBe(Math.fround(0.35))
      }
    })

    it('a binding an install adds across `newest` from a voice node that is off reads the stored value', () => {
      const running = offAfterPlaying(acrossNewest('lfo', { rate: 2 }, ['m.out>g.param:gain']), 2)
      const { next } = installOver(running, acrossNewest('lfo', { rate: 2 }, ['m.out>g.param:gain', 'm.out>d.param:mix']), 2)
      const after = Array.from({ length: 4 }, () => (next.render(BLOCK), sharedValue(next, 'd', 'mix')))
      expect(after.every((value) => value === Math.fround(0.35))).toBe(true)
    })

    it('a shared reader an install rebuilds across `newest` from a voice node that is off reads the stored value', () => {
      const running = offAfterPlaying(acrossNewest('lfo', { rate: 2 }), 2)
      const { next } = installOver(running, acrossNewest('lfo', { rate: 2 }, ['m.out>d.param:mix'], 'reverb'), 2)
      expect(next.running().shared.byId.get('d')!.runs[0]).not.toBe(running.running().shared.byId.get('d')!.runs[0])
      const after = Array.from({ length: 4 }, () => (next.render(BLOCK), sharedValue(next, 'd', 'mix')))
      expect(after.every((value) => value === Math.fround(0.35))).toBe(true)
    })
  })
})

describe('a binding holding the stored value (rule 5) reads the stored value as it is now', () => {
  const SAMPLES = new SampleBank()
  const panOf = (fx: FxGraph): number => nodeOf(fx, 'p').values[0] as number
  /** An LFO stored off bound to a pan's position, the pan stored at `pan`. */
  const boundPan = (pan: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
        { id: 'p', type: 'pan', params: { pan } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>p.in', 'p.out>out.in', 'lfo.out>p.param:pan'],
    )

  it('after a set on the bound parameter and after an install that stores another value, as a whole build reads it', () => {
    const fx = fxOf(boundPan(0.3))
    play(fx, 4)
    expect(panOf(fx)).toBe(Math.fround(0.3))
    // A set: the parameter is bound and takes none, but its stored value is what the binding holds.
    fx.setParam('p', 'pan', -0.6)
    play(fx, 2, undefined, 4)
    const storedThere = fxOf(boundPan(-0.6))
    play(storedThere, 2)
    expect(panOf(fx)).toBe(panOf(storedThere))
    // An install that stores another value: the table carried on takes it, as the same plan built whole reads it.
    const plan = compileGraphPlan(boundPan(0.45), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    play(next, 4, undefined, 6)
    const whole = fxOf(boundPan(0.45))
    play(whole, 4)
    expect(panOf(next)).toBe(panOf(whole))
    expect(panOf(next)).toBe(Math.fround(0.45))
  })

  it('a set made while an install builds is newer than the plan: the bound parameter keeps it', () => {
    const fx = fxOf(boundPan(0.3))
    play(fx, 4)
    const plan = compileGraphPlan(boundPan(0.45), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    // As the engine plays a set kept during the build: on the running graph at once, then onto the build (`GraphBuild.setTarget`).
    fx.setParam('p', 'pan', -0.2)
    build.setTarget.setParamAt('p', 'pan', Float64Array.of(-0.2))
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    play(next, 4, undefined, 4)
    expect(panOf(next)).toBe(Math.fround(-0.2))
  })

  it('a switch bound to a part that has not run reads its own stored value, a set on it included', () => {
    // A gain whose switch, stored off, is bound to an LFO stored off: off; a set stores it on, and the switch reads that.
    const fx = fxOf(
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'lfo', type: 'lfo', params: { rate: 3, active: 0 } },
          { id: 'g', type: 'gain', params: { active: 0 } },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>out.in', 'lfo.uni>g.param:active'],
      ),
    )
    play(fx, 4)
    expect(switchState(nodeOf(fx, 'g'))).toBe(OFF)
    fx.setParam('g', ACTIVE_PARAM, 1)
    play(fx, 4, undefined, 4)
    expect(switchState(nodeOf(fx, 'g'))).toBe(RUNNING)
  })

  it('a voice\'s next note after an install that stores another value reads it, as a whole build does', () => {
    const patch = (gain: number): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'm', type: 'lfo', params: { rate: 2, active: 0 } },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'g', type: 'gain', params: { gain } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'note.pitch>m.param:frequency', 'osc.out>g.in', 'g.out>out.in', 'm.out>g.param:gain'],
      )
    const gainOf = (instrument: Instrument): number => {
      const node = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('g')!
      return node.values[node.params.get('gain') as number] as number
    }
    const running = instrumentFromPatch(patch(0.35), RATE, 1, SAMPLES, undefined, undefined, createNonFiniteCount())
    running.noteOn(60, 0.9)
    for (let b = 0; b < 4; b++) running.render(BLOCK)
    expect(gainOf(running)).toBe(Math.fround(0.35))
    running.noteOff(60)
    for (let b = 0; b < 400 && running.activeVoiceCount > 0; b++) running.render(BLOCK)
    const plan = compileInstrumentPlan(patch(0.8), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, running.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    next.noteOn(64, 0.9)
    next.render(BLOCK)
    const whole = instrumentFromPatch(patch(0.8), RATE, 1, SAMPLES, undefined, undefined, createNonFiniteCount())
    whole.noteOn(64, 0.9)
    whole.render(BLOCK)
    expect(gainOf(next)).toBe(gainOf(whole))
    expect(gainOf(next)).toBe(Math.fround(0.8))
  })

  it('a parameter whose every binding holds the stored value reads it; one coming back takes over from it with no step; one live beside one held adds alone', () => {
    // A gain stored at 0.5 bound to two LFOs stored off (ADR-0004: the bindings' sum is the base, else the stored value).
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'a', type: 'lfo', params: { rate: 3, active: 0 } },
        { id: 'b', type: 'lfo', params: { rate: 3, active: 0, phase: 0.25 } },
        { id: 'g', type: 'gain', params: { gain: 0.5 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>g.in', 'g.out>out.in', 'a.uni>g.param:gain', 'b.uni>g.param:gain'],
    )
    const fx = fxOf(patch)
    const gain = nodeOf(fx, 'g')
    const p = gain.params.get('gain') as number
    const seen: number[] = []
    const run = gain.runs[0]!
    const process = run.process.bind(run)
    vi.spyOn(run, 'process').mockImplementation((context, io, frame) => {
      const buffer = frame.buffers[p]
      for (let i = 0; i < context.frames; i++) seen.push(buffer ? (buffer[i] as number) : (frame.values[p] as number))
      process(context, io, frame)
    })
    play(fx, 4)
    expect(gain.values[p]).toBe(Math.fround(0.5))
    // One comes back: the parameter goes from the stored value to that LFO alone (the other adds nothing), over a fade on the raised
    // cosine: 0.5 at most, its steepest step π/2 · 0.5 / FADE, under 1 / FADE beside the LFO's own slope (under 1e-3 a frame).
    fx.setParam('a', ACTIVE_PARAM, 1)
    play(fx, 20, undefined, 4)
    let largest = 0
    for (let i = 1; i < seen.length; i++) largest = Math.max(largest, Math.abs((seen[i] as number) - (seen[i - 1] as number)))
    expect(largest).toBeLessThan(1e-3 + 1 / FADE)
    const lfo = nodeOf(fx, 'a')
    expect(gain.values[p]).toBe(lfo.ios[0]!.outputs[1]![0]![BLOCK - 1])
  })
})

describe('a kept node whose audio inputs an install wires or unwires (its fade\'s span changes)', () => {
  const SAMPLES = new SampleBank()
  const graph = (wired: boolean, type: string, params: Record<string, number>): Patch =>
    noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'h', type: 'gain', params: { gain: 0.5 } }, { id: 'd', type, params }, { id: 'out', type: 'trackOut' }],
      wired ? ['in.out>h.in', 'h.out>out.in', 'in.out>d.in', 'd.out>out.in'] : ['in.out>h.in', 'h.out>out.in', 'd.out>out.in'],
    )

  it('switches with no corner above −60 dBFS after the install and across it, at rest, mid-fade off and mid-fade on', () => {
    for (const [type, params] of [['delay', { time: 0.05, mix: 0.3 }], ['filter', { cutoff: 2000 }], ['reverb', { mix: 0.3 }]] as const) {
      for (const wire of [true, false]) {
        for (const moment of ['rest', 'off', 'on'] as const) {
          let fx = fxOf(graph(!wire, type, params))
          const out: number[] = []
          let block = 0
          const step = (graphNow: FxGraph) => out.push(...play(graphNow, 1, undefined, block++)[0])
          for (let b = 0; b < 30; b++) step(fx)
          if (moment === 'on') {
            fx.setParam('d', ACTIVE_PARAM, 0)
            for (let b = 0; b < 10; b++) step(fx)
          }
          const plan = compileGraphPlan(graph(wire, type, params), { sampleRate: RATE }, 1, 2)
          const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
          build.stage.fadeDown()
          while (!build.stage.fadedDown) step(fx)
          // Switched a block before the install, which then falls in the fade.
          if (moment !== 'rest') {
            fx.setParam('d', ACTIVE_PARAM, moment === 'on' ? 1 : 0)
            step(fx)
            step(fx)
          }
          const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
          next.adopt(fx, build)
          build.stage.startFades()
          fx = next
          for (let b = 0; b < 30; b++) step(fx)
          if (moment === 'rest') {
            // Off at rest after the install: its fade is the new span's (one fade, or inputs then outputs), no later.
            fx.setParam('d', ACTIVE_PARAM, 0)
            const fades = wire ? 2 : 1
            for (let b = 0; b <= Math.ceil((fades * FADE) / BLOCK); b++) step(fx)
            expect(switchState(nodeOf(fx, 'd')), `${type} ${wire} ${moment}`).toBe(OFF)
            for (let b = 0; b < 10; b++) step(fx)
          }
          const label = `${type} ${wire ? 'wired' : 'unwired'} ${moment}`
          expect(secondDifference(Float32Array.from(out)), label).toBeLessThan(-60)
          expect(switchState(nodeOf(fx, 'd')), label).toBe(moment === 'on' ? RUNNING : OFF)
        }
      }
    }
  })
})

describe('waking (rule 6)', () => {
  it('a reverb\'s tail comes from the size it holds: built large and turned small it is reset, built small and turned large it resumes', () => {
    const offFor = (built: number, live: number): number => {
      const fx = fxOf(insert('reverb', { size: built }))
      const reset = vi.spyOn(nodeOf(fx, 'x').runs[0]!, 'reset')
      fx.setParam('x', 'size', live)
      play(fx, 40)
      fx.setParam('x', ACTIVE_PARAM, 0)
      const off = Math.ceil((12.15 * RATE) / BLOCK)
      play(fx, off, undefined, 40)
      fx.setParam('x', ACTIVE_PARAM, 1)
      play(fx, 6, undefined, 40 + off)
      return reset.mock.calls.length
    }
    // Size 1 rings 22.65 s, size 0.1 1.65 s: off 12.15 s.
    expect(offFor(1, 0.1)).toBe(1)
    expect(offFor(0.1, 1)).toBe(0)
  })

  it('a bound parameter counts in the tail at the value the node holds, not its stored one', () => {
    // A reverb's size bound to a control: stored 0.1 and bound to 1 it rings about 22 s, so off for 5 s it resumes; stored 1 and bound
    // to 0.1 it rings under 2 s, so it is reset.
    for (const [stored, bound, resets] of [[0.1, 1, 0], [1, 0.1, 1]] as const) {
      const fx = fxOf(
        noteGraphFrom(
          [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: bound } }, { id: 'x', type: 'reverb', params: { size: stored, mix: 1 } }, { id: 'out', type: 'trackOut' }],
          ['in.out>x.in', 'x.out>out.in', 'k.out>x.param:size'],
        ),
      )
      const reset = vi.spyOn(nodeOf(fx, 'x').runs[0]!, 'reset')
      play(fx, 20)
      fx.setParam('x', ACTIVE_PARAM, 0)
      const off = Math.ceil((5 * RATE) / BLOCK)
      play(fx, off, undefined, 20)
      fx.setParam('x', ACTIVE_PARAM, 1)
      play(fx, 3, undefined, 20 + off)
      expect(reset, `stored ${stored}, bound to ${bound}`).toHaveBeenCalledTimes(resets)
    }
  })

  it('works the tail out from the values the node holds when it stops, not the stored ones', () => {
    // A delay of 0.3 s at feedback 0.4 rings about 3 s; set to 0.9 before it stops, about 26 s. Off for 10 s between them: it resumes.
    const fx = fxOf(insert('delay', { time: 0.3, feedback: 0.4 }))
    const reset = vi.spyOn(nodeOf(fx, 'x').runs[0]!, 'reset')
    play(fx, 5)
    fx.setParam('x', 'feedback', 0.9)
    play(fx, 20, undefined, 5)
    fx.setParam('x', ACTIVE_PARAM, 0)
    const off = Math.ceil((10 * RATE) / BLOCK)
    play(fx, off, undefined, 25)
    fx.setParam('x', ACTIVE_PARAM, 1)
    play(fx, 3, undefined, 25 + off)
    expect(reset).not.toHaveBeenCalled()
    // The same at the stored feedback: off longer than its tail, it is reset.
    const stored = fxOf(insert('delay', { time: 0.3, feedback: 0.4 }))
    const storedReset = vi.spyOn(nodeOf(stored, 'x').runs[0]!, 'reset')
    play(stored, 5)
    stored.setParam('x', ACTIVE_PARAM, 0)
    play(stored, off, undefined, 5)
    stored.setParam('x', ACTIVE_PARAM, 1)
    play(stored, 3, undefined, 5 + off)
    expect(storedReset).toHaveBeenCalledTimes(1)
  })

  /** The reverb's tail at its values, in blocks. */
  const tailBlocks = (): number => {
    const definition = requireNodeDefinition('reverb')
    const values = Float64Array.from(definition.params, (spec) => spec.default)
    const setup: NodeSetup = { sampleRate: RATE, structural: values, channels: 1, layout: 'mono', channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 }
    return Math.ceil(((definition.tailSeconds as NonNullable<typeof definition.tailSeconds>)(setup, values) * RATE) / BLOCK)
  }

  const offFor = (blocks: number): number => {
    const fx = fxOf(insert('reverb'))
    const runs = nodeOf(fx, 'x').runs
    const resets = runs.map((run) => vi.spyOn(run, 'reset'))
    play(fx, 20)
    fx.setParam('x', ACTIVE_PARAM, 0)
    play(fx, 3 + blocks, undefined, 20)
    fx.setParam('x', ACTIVE_PARAM, 1)
    play(fx, 6, undefined, 23 + blocks)
    expect(switchState(nodeOf(fx, 'x'))).toBe(RUNNING)
    return resets.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
  }

  it('a reverb off for longer than its tail is reset before it runs again; off for less, it resumes where it froze', () => {
    const tail = tailBlocks()
    expect(tail).toBeGreaterThan(10)
    expect(offFor(tail + 10)).toBe(1)
    expect(offFor(Math.floor(tail / 2))).toBe(0)
  })

  it('a node with no declared tail resumes however long it was off; one declaring `wake: reset` is reset at every wake', () => {
    const fx = fxOf(insert('gain'))
    const reset = vi.spyOn(nodeOf(fx, 'x').runs[0]!, 'reset')
    play(fx, 5)
    fx.setParam('x', ACTIVE_PARAM, 0)
    play(fx, 2000, undefined, 5)
    fx.setParam('x', ACTIVE_PARAM, 1)
    play(fx, 3, undefined, 2005)
    expect(reset).not.toHaveBeenCalled()
    // No definition declares `wake: 'reset'` yet: the running switch is given it, as its build would from the definition.
    const waking = fxOf(insert('gain'))
    const sw = nodeOf(waking, 'x').switch!
    Object.assign(sw, { spec: { ...sw.spec, wakeReset: true } })
    const wakeReset = vi.spyOn(nodeOf(waking, 'x').runs[0]!, 'reset')
    play(waking, 5)
    waking.setParam('x', ACTIVE_PARAM, 0)
    play(waking, 4, undefined, 5)
    waking.setParam('x', ACTIVE_PARAM, 1)
    play(waking, 3, undefined, 9)
    expect(wakeReset).toHaveBeenCalledTimes(1)
  })
})

describe('when a switch is read (decision 2)', () => {
  it('a curve that switches off mid-block is heard from the next block, a set before a block from the block after it', () => {
    const curve = new Float64Array(BLOCK).fill(1)
    curve.fill(0, 64)
    const ones = new Float64Array(BLOCK).fill(1)
    const zeros = new Float64Array(BLOCK)
    const fx = fxOf(insert('gain'))
    const twin = fxOf(insert('gain'))
    const [left] = play(fx, 20, (block) => {
      fx.clearAutomation()
      fx.setAutomationCurve('x', ACTIVE_PARAM, block < 10 ? ones : block === 10 ? curve : zeros)
    })
    const [dry] = play(twin, 20)
    // Block 10 as it was, its curve read at its end; block 11 fades from its first frame.
    expect(left.subarray(0, 11 * BLOCK)).toEqual(dry.subarray(0, 11 * BLOCK))
    expect(left[11 * BLOCK]).toBe(Math.fround((dry[11 * BLOCK] as number) * (0.5 - 0.5 * Math.cos(Math.PI * ((FADE - 1) / FADE)))))
    expect(left.subarray(13 * BLOCK).every((value) => value === 0)).toBe(true)
  })
})

describe('a voice\'s first block (decision 2)', () => {
  const instrumentOf = (patch: Patch, voices = 4): Instrument => instrumentFromPatch(patch, RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())

  /** Two sines into the Output; the first's switch as given (stored, or a wire from the velocity). */
  const twoOscillators = (first: { stored?: number; velocity?: boolean }): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'a', type: 'oscillator', params: { waveform: 1, ...(first.stored === undefined ? {} : { active: first.stored }) } },
        { id: 'b', type: 'oscillator', params: { waveform: 0 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>a.param:pitch', 'note.pitch>b.param:pitch', 'a.out>out.in', 'b.out>out.in', ...(first.velocity === true ? ['note.velocity>a.param:active'] : [])],
    )
  const without = (): Patch =>
    noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'b', type: 'oscillator', params: { waveform: 0 } }, { id: 'out', type: 'output' }], ['note.pitch>b.param:pitch', 'b.out>out.in'])

  /** Every voice copy's stages. */
  const copies = (instrument: Instrument): RunningStage[] => instrument.running().copies.flat()
  const countIn = (instrument: Instrument, id: string) => countProcess(copies(instrument).flatMap((stage) => stage.byId.get(id)!.runs))

  const renderBlocks = (instrument: Instrument, blocks: number): Float32Array => {
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    return out
  }
  const sameValues = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => value === b[i])

  it('a node stored off never runs in a new voice, and the voice plays from frame 0 what the patch without it plays', () => {
    const instrument = instrumentOf(twoOscillators({ stored: 0 }))
    const reference = instrumentOf(without())
    const count = countIn(instrument, 'a')
    for (const voice of [instrument, reference]) for (const [pitch, at] of [[48, 0], [55, 0], [60, 0]] as const) voice.noteOn(pitch, 0.8 + at)
    const out = renderBlocks(instrument, 20)
    const expected = renderBlocks(reference, 20)
    expect(count.calls()).toBe(0)
    expect(sameValues(out, expected)).toBe(true)
  })

  it('a node whose switch is bound to the velocity runs only in the voices whose velocity reads on, from their first frame', () => {
    const instrument = instrumentOf(twoOscillators({ velocity: true }))
    const reference = instrumentOf(without())
    const count = countIn(instrument, 'a')
    instrument.noteOn(48, 0.4)
    reference.noteOn(48, 0.4)
    const out = renderBlocks(instrument, 10)
    expect(count.calls()).toBe(0)
    expect(sameValues(out, renderBlocks(reference, 10))).toBe(true)
    // A second voice above 0.5: it runs there from its first block, and only there.
    instrument.noteOn(55, 0.9)
    renderBlocks(instrument, 5)
    expect(count.calls()).toBe(5)
    const states = copies(instrument).map((stage) => switchState(stage.byId.get('a')!))
    expect(states.filter((state) => state === RUNNING).length).toBeGreaterThan(0)
    expect(instrument.voiceNotes().map(({ slot }) => switchState(copies(instrument)[slot]!.byId.get('a')!))).toEqual([OFF, RUNNING])
  })

  it('a voice reused by a note of another velocity reads its switches again: off for the first note, on from the second\'s first frame', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'a', type: 'oscillator', params: { waveform: 1 } },
        { id: 'env', type: 'envelope', params: { attack: 0.002, decay: 0.01, sustain: 1, release: 0.002 } },
        { id: 'amp', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>a.param:pitch', 'a.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in', 'note.velocity>a.param:active'],
    )
    const instrument = instrumentOf(patch, 1)
    instrument.noteOn(48, 0.4)
    renderBlocks(instrument, 4)
    const slot = instrument.voiceNotes()[0]!.slot
    const node = instrument.running().copies[slot]![0]!.byId.get('a')!
    expect(switchState(node)).toBe(OFF)
    instrument.noteOff(48)
    for (let b = 0; b < 200 && instrument.activeVoiceCount > 0; b++) renderBlocks(instrument, 1)
    expect(instrument.activeVoiceCount).toBe(0)
    const count = countProcess(node.runs)
    instrument.noteOn(50, 0.9)
    renderBlocks(instrument, 1)
    expect(instrument.voiceNotes()[0]!.slot).toBe(slot)
    expect(switchState(node)).toBe(RUNNING)
    expect(count.calls()).toBe(1)
  })

  it('a binding from a node off since its voice started reads the parameter\'s stored value', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'lfo', type: 'lfo', params: { active: 0, rate: 4 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'p', type: 'pan', params: { pan: 0.3 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>out.in', 'lfo.out>p.param:pan'],
    )
    const instrument = instrumentOf(patch, 2)
    instrument.noteOn(60, 0.8)
    renderBlocks(instrument, 3)
    const slot = instrument.voiceNotes()[0]!.slot
    const pan = instrument.running().copies[slot]![0]!.byId.get('p')!
    // The stored value as a binding delivers it: a float32 frame.
    expect(pan.values[0]).toBe(Math.fround(0.3))
  })

  it('a mono note change is no first block: a switch fading off goes on fading, it is not read again', () => {
    const instrument = instrumentOf(twoOscillators({}), 1)
    instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
    instrument.noteOn(48, 0.8)
    renderBlocks(instrument, 5)
    const slot = instrument.voiceNotes()[0]!.slot
    const node = instrument.running().copies[slot]![0]!.byId.get('a')!
    instrument.setParam('a', ACTIVE_PARAM, 0)
    renderBlocks(instrument, 1)
    expect(switchState(node)).toBe(LEAVING)
    // The same voice restarts while it sounds: its fade goes on (read as a first block, it would be off at once).
    instrument.noteOn(55, 0.8)
    renderBlocks(instrument, 1)
    expect(instrument.voiceNotes().map((voice) => voice.slot)).toEqual([slot])
    expect(switchState(node)).toBe(LEAVING)
    renderBlocks(instrument, 1)
    expect(switchState(node)).toBe(OFF)
  })
})

describe('installs and switches', () => {
  const SAMPLES = new SampleBank()

  /** The graph built over `fx` from `patch`, installed by identity as the engine installs it. */
  const install = (fx: FxGraph, patch: Patch): { readonly next: FxGraph; readonly ducks: boolean } => {
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    return { next, ducks: build.ducks }
  }
  const chain = (gain: Record<string, number>, extra: readonly string[] = []): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'g', type: 'gain', params: gain },
        { id: 'f', type: 'filter', params: { cutoff: 3000 } },
        { id: 'k', type: 'control', params: { value: 0.5 } },
        { id: 'spare', type: 'gain' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>g.in', 'g.out>f.in', 'f.out>out.in', ...extra],
    )

  it('a kept node that is off stays off: it does not run in the block after an install', () => {
    const fx = fxOf(chain({ active: 0 }))
    play(fx, 10)
    const runs = nodeOf(fx, 'g').runs
    const { next } = install(fx, chain({ active: 0 }, ['k.out>spare.param:gain']))
    expect(nodeOf(next, 'g').runs[0]).toBe(runs[0])
    const count = countProcess(runs)
    play(next, 3, undefined, 10)
    expect(count.calls()).toBe(0)
    expect(switchState(nodeOf(next, 'g'))).toBe(OFF)
  })

  it('a kept node mid-fade goes on fading off through the install', () => {
    const fx = fxOf(chain({}))
    play(fx, 10)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 2, undefined, 10)
    expect(switchState(nodeOf(fx, 'g'))).toBe(LEAVING)
    const { next } = install(fx, chain({}, ['k.out>spare.param:gain']))
    expect(switchState(nodeOf(next, 'g'))).toBe(LEAVING)
    play(next, 2, undefined, 12)
    expect(switchState(nodeOf(next, 'g'))).toBe(OFF)
  })

  it('a kept node whose stored switch changes takes it at the install, and a set during the build wins over the plan', () => {
    const fx = fxOf(chain({}))
    play(fx, 10)
    const { next } = install(fx, chain({ active: 0 }, ['k.out>spare.param:gain']))
    play(next, 4, undefined, 10)
    expect(switchState(nodeOf(next, 'g'))).toBe(OFF)
    // The same edit with a set made while it builds: the set reaches the running graph, and the plan's value is older.
    const other = fxOf(chain({}))
    play(other, 10)
    const plan = compileGraphPlan(chain({ active: 0 }, ['k.out>spare.param:gain']), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, other.running()).complete()
    // As the engine plays a set kept during the build: on the running graph at once, then onto the build (`KeptSets`).
    other.setParam('g', ACTIVE_PARAM, 1)
    build.automation.setParam('g', ACTIVE_PARAM, 1)
    const after = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    after.adopt(other, build)
    play(after, 4, undefined, 10)
    expect(switchState(nodeOf(after, 'g'))).toBe(RUNNING)
  })

  it('a changed node that is off in the running graph and in the new plan does not duck the install; on, it does', () => {
    const off = fxOf(chain({ active: 0 }))
    play(off, 5)
    expect(install(off, chain({ active: 0 }, ['k.out>g.cv'])).ducks).toBe(false)
    const on = fxOf(chain({}))
    play(on, 5)
    expect(install(on, chain({}, ['k.out>g.cv'])).ducks).toBe(true)
    // Off now but on in the new plan's values: heard after the install.
    const coming = fxOf(chain({ active: 0 }))
    play(coming, 5)
    expect(install(coming, chain({}, ['k.out>g.cv'])).ducks).toBe(true)
  })

  it('a node that gains or loses a wire into its switch is rewired, not kept on its old sources', () => {
    const before = compileGraphPlan(chain({}), { sampleRate: RATE }, 1, 2)
    const after = compileGraphPlan(chain({}, ['k.out>g.param:active']), { sampleRate: RATE }, 1, 2)
    const match = matchPlans([before.stage], [after.stage])!
    const at = after.stage.nodes.findIndex((node: PlanNode) => node.id === 'g')
    expect(match.stages[0]!.from[at]).toBeGreaterThanOrEqual(0)
    expect(match.stages[0]!.rewired[at]).toBe(1)
    const back = matchPlans([after.stage], [before.stage])!
    expect(back.stages[0]!.rewired[before.stage.nodes.findIndex((node: PlanNode) => node.id === 'g')]).toBe(1)
  })

  it('a node an install makes new reads its switch as in a first block: stored off, it never runs', () => {
    const fx = fxOf(chain({}))
    play(fx, 5)
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'g', type: 'gain' },
        { id: 'f', type: 'filter', params: { cutoff: 3000 } },
        { id: 'k', type: 'control', params: { value: 0.5 } },
        { id: 'spare', type: 'gain' },
        { id: 'fresh', type: 'delay', params: { active: 0 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>g.in', 'g.out>f.in', 'f.out>fresh.in', 'fresh.out>out.in'],
    )
    const { next } = install(fx, patch)
    const count = countProcess(nodeOf(next, 'fresh').runs)
    play(next, 5, undefined, 5)
    expect(count.calls()).toBe(0)
    expect(switchState(nodeOf(next, 'fresh'))).toBe(OFF)
  })
})

describe('the states', () => {
  it('a set to off while the node fades on turns it round (ENTERING to LEAVING)', () => {
    const fx = fxOf(insert('gain'))
    play(fx, 5)
    fx.setParam('x', ACTIVE_PARAM, 0)
    play(fx, 4, undefined, 5)
    expect(switchState(nodeOf(fx, 'x'))).toBe(OFF)
    fx.setParam('x', ACTIVE_PARAM, 1)
    play(fx, 1, undefined, 9)
    expect(switchState(nodeOf(fx, 'x'))).toBe(ENTERING)
    fx.setParam('x', ACTIVE_PARAM, 0)
    play(fx, 1, undefined, 10)
    expect(switchState(nodeOf(fx, 'x'))).toBe(LEAVING)
  })
})
