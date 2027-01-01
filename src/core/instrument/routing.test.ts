import { describe, expect, it, vi } from 'vitest'
import { type DspNode, LIVE_INPUTS } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { atRest, dormancyOf, dormancyWalks } from './dormancy'
import type { RunningNode, RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'
import { fadeGain } from './switch-fade'

/*
 * The routing nodes in the engine (ADR-0008 rules 10 and 11, I4b step 8's check): each node's unselected branches are dormant, backward
 * for the audio selector and the crossfader at its ends (what feeds only an input it does not read), forward for the audio router's and
 * the audio switch's outputs (what an output it does not write feeds stops once its tail has passed), by counters; a choice that moves
 * is heard one block later, crossfading under the −60 dBFS click bound (`docs/dev/verification.md`), the branch it goes to having run
 * from the fade's first frame and not in the block the move arrived in; a choice that has not held for 50 ms keeps every branch running;
 * per voice, two voices with a selector bound to velocity each run only their branch from their second block, and neither's other
 * branch is heard in its first; at an install, a kept selector's choice holds its unselected branch dormant (`atRest` reads the ports),
 * and one that moves between the build and the adopt is read at the adopt (`refreshRouting`); a block an instrument splits at its own
 * note events renders as the whole block, the choice read at the block's end only.
 * A velocity-layer and an engine-slot example are here, not in the shipped content (I6 rebuilds it). The nodes alone (their fades,
 * the crossfader's equal power, their masks) are `dsp/nodes/routing.node.test.ts`'s.
 */

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()

const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS (the click measure, `verification.md`). */
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

/** Block `block` of the 110 Hz sine at −20 dBFS (I4a's click signal). */
const sineBlock = (block: number): Float32Array => {
  const x = new Float32Array(BLOCK)
  for (let i = 0; i < BLOCK; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 110 * (block * BLOCK + i)) / RATE)
  return x
}

const fxOf = (patch: Patch): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())

/** `blocks` blocks of the sine through the graph from block `from`, `before(b)` called before block `b`: the left channel. */
const play = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0): Float32Array => {
  const left = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(from + b)
    left.set((fx.process([sineBlock(from + b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return left
}

const instrumentOf = (patch: Patch, voices = 2): Instrument => new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount())

/** `blocks` blocks of the instrument's first channel. */
const renderOf = (instrument: Instrument, blocks: number, before?: (block: number) => void): Float32Array => {
  const out = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(b)
    out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return out
}

/** Each instance's `process` calls, and the calls block by block (`marks`, read with `mark`). */
const spyOn = (node: RunningNode): { readonly calls: () => number } => {
  const processes = (node.runs as DspNode[]).map((run) => vi.spyOn(run, 'process'))
  return { calls: () => processes.reduce((sum, spy) => sum + spy.mock.calls.length, 0) }
}

const nodeOf = (stage: RunningStage, id: string): RunningNode => stage.byId.get(id) as RunningNode
const indexOf = (stage: RunningStage, id: string): number => stage.nodes.findIndex((node) => node.id === id)
const stateOf = (stage: RunningStage, id: string): string => dormancyOf(stage, indexOf(stage, id))
const outputOf = (stage: RunningStage, id: string): Float32Array => nodeOf(stage, id).ios[0]!.outputs[0]![0]!
const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const peak = (signal: Float32Array, from = 0, to = signal.length): number => {
  let largest = 0
  for (let i = from; i < to; i++) largest = Math.max(largest, Math.abs(signal[i] as number))
  return largest
}

describe('the audio selector: what feeds only an input it does not read is dormant (backward)', () => {
  /**
   * The sine through a gain `ga` into input 0, and through a gain `gb` and a filter `fb` (a node that keeps its input) into input 1; a
   * third branch, an oscillator `oc` into a gain `gc`, into input 2. The selector's index set by the test.
   */
  const selected = (index: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'ga', type: 'gain', params: { gain: 1 } },
        { id: 'gb', type: 'gain', params: { gain: 0.8 } },
        { id: 'fb', type: 'filter', params: { cutoff: 4000 } },
        { id: 'oc', type: 'oscillator', params: { waveform: 0, pitch: 45 } },
        { id: 'gc', type: 'gain', params: { gain: 0.1 } },
        { id: 'sel', type: 'audioSelector', params: { index } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>ga.in', 'ga.out>sel.in', 'in.out>gb.in', 'gb.out>fb.in', 'fb.out>sel.in2', 'oc.out>gc.in', 'gc.out>sel.in3', 'sel.out>out.in'],
    )

  it('runs only the chosen branch from the second block, the others dormant by counters', () => {
    const fx = fxOf(selected(0))
    const stage = fx.running().stage
    const spies = Object.fromEntries(['gb', 'fb', 'oc', 'gc'].map((id) => [id, spyOn(nodeOf(stage, id))]))
    play(fx, 20)
    // The first block runs every part (the masks need a block's values); from the second, only what the selector reads.
    for (const id of ['gb', 'fb', 'oc', 'gc']) expect(spies[id]!.calls(), id).toBe(1)
    for (const id of ['gb', 'fb', 'oc', 'gc']) expect(stateOf(stage, id), id).toBe('dormant')
    expect(stateOf(stage, 'sel')).toBe('running')
  })

  it('the branch a move fades to does not run in the block the move arrives in, and runs from the fade\'s first frame; the crossfade is under the bound; the input it left is dormant after 50 ms', () => {
    const fx = fxOf(selected(0))
    const stage = fx.running().stage
    const filter = spyOn(nodeOf(stage, 'fb'))
    play(fx, 20)
    expect(filter.calls()).toBe(1)
    // The move arrives in block 20: the filter's branch does not run there, and what is heard is input 0 alone.
    const arrival = play(fx, 1, () => fx.setParam('sel', 'index', 1), 20)
    expect(filter.calls()).toBe(1)
    expect(sameBits(arrival, sineBlock(20))).toBe(true)
    // Woken by the walk at that block's end, so it is running when the next block, the fade's first, starts.
    expect(stateOf(stage, 'fb')).toBe('running')
    // Block 21: the filter runs from its frame 0, the fade's first frame, on the switch fade's curve.
    const fade = play(fx, 1, undefined, 21)
    expect(filter.calls()).toBe(2)
    const dry = sineBlock(21)
    const wet = outputOf(stage, 'fb')
    const total = Math.round(0.005 * RATE)
    for (const i of [0, 1, 60, 127]) {
      const gain = fadeGain(i + 1, total)
      expect(Math.abs((fade[i] as number) - ((dry[i] as number) * (1 - gain) + (wet[i] as number) * gain)), `frame ${i}`).toBeLessThan(1e-7)
    }
    const rest = play(fx, 40, undefined, 22)
    const whole = new Float32Array(arrival.length + fade.length + rest.length)
    whole.set(arrival)
    whole.set(fade, BLOCK)
    whole.set(rest, 2 * BLOCK)
    expect(secondDifference(whole)).toBeLessThan(-60)
    // After the 50 ms rule's hold the branch only the input it left reads is dormant again; what the selector reads runs.
    expect(stateOf(stage, 'ga')).toBe('dormant')
    expect(stateOf(stage, 'in')).toBe('running')
    expect(stateOf(stage, 'fb')).toBe('running')
    expect(stateOf(stage, 'oc')).toBe('dormant')
  })

  it('a choice that has not held for 50 ms keeps every wired branch running: an LFO faster than that on its index', () => {
    // A square LFO at 30 Hz bound to the index: it is 0 and 1 by turns every 16.7 ms.
    const patch = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'gb', type: 'gain', params: { gain: 0.8 } },
        { id: 'oc', type: 'oscillator', params: { waveform: 0, pitch: 45 } },
        { id: 'gc', type: 'gain', params: { gain: 0.1 } },
        { id: 'l', type: 'lfo', params: { shape: 3, rate: 30, depth: 1 } },
        { id: 'sel', type: 'audioSelector' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>sel.in', 'in.out>gb.in', 'gb.out>sel.in2', 'oc.out>gc.in', 'gc.out>sel.in3', 'l.out>sel.param:index', 'sel.out>out.in'],
    )
    const fx = fxOf(patch)
    const stage = fx.running().stage
    // Its first choice is no move (it is read as held): the rule holds from the LFO's first turn, within its first half period.
    play(fx, 8)
    const spies = ['gb', 'oc', 'gc'].map((id) => spyOn(nodeOf(stage, id)))
    const out = play(fx, 200, undefined, 8)
    // Every wired branch every block, input 2 among them though the LFO never chooses it.
    for (const spy of spies) expect(spy.calls()).toBe(200)
    for (const id of ['gb', 'oc', 'gc']) expect(stateOf(stage, id), id).toBe('running')
    expect(secondDifference(out)).toBeLessThan(-60)
    // The same index held: after 50 ms the branches it does not read stop.
    const held = fxOf(selected(1))
    const heldStage = held.running().stage
    const oscillator = spyOn(nodeOf(heldStage, 'oc'))
    play(held, 200)
    expect(oscillator.calls()).toBe(1)
  })
})

describe('the audio router: what an output it does not write feeds stops (forward)', () => {
  /** The sine into the router; output 0 through a gain `g0`, output 1 through a filter `f1` and output 2 through a delay `d2`, all summed. */
  const routed = (index: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'r', type: 'audioRouter', params: { index } },
        { id: 'g0', type: 'gain', params: { gain: 1 } },
        { id: 'f1', type: 'filter', params: { cutoff: 4000 } },
        { id: 'd2', type: 'delay', params: { time: 0.01, feedback: 0, mix: 1 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>r.in', 'r.out>g0.in', 'r.out2>f1.in', 'r.out3>d2.in', 'g0.out>out.in', 'f1.out>out.in', 'd2.out>out.in'],
    )

  it('what its other outputs feed stops from the second block (never fed: no tail to wait), the chosen one runs', () => {
    const fx = fxOf(routed(0))
    const stage = fx.running().stage
    const spies = Object.fromEntries(['g0', 'f1', 'd2'].map((id) => [id, spyOn(nodeOf(stage, id))]))
    const out = play(fx, 20)
    expect(spies.g0!.calls()).toBe(20)
    expect([spies.f1!.calls(), spies.d2!.calls()]).toEqual([1, 1])
    expect([stateOf(stage, 'f1'), stateOf(stage, 'd2')]).toEqual(['dormant', 'dormant'])
    // What is heard is the sine through the gain, bit for bit.
    for (let b = 0; b < 20; b++) expect(sameBits(out.subarray(b * BLOCK, (b + 1) * BLOCK), sineBlock(b)), `block ${b}`).toBe(true)
  })

  it('a move: what the output it goes to feeds wakes in the block the move arrives in, the fade starts a block later under the bound, and what it left stops after its tail', () => {
    const fx = fxOf(routed(0))
    const stage = fx.running().stage
    const delay = spyOn(nodeOf(stage, 'd2'))
    const gain = spyOn(nodeOf(stage, 'g0'))
    const before = play(fx, 20)
    // The move arrives in block 20: the delay wakes there (its input is live from that block, and silent in it), the fade from block 21.
    const after = play(fx, 300, (b) => (b === 20 ? fx.setParam('r', 'index', 2) : undefined), 20)
    expect(delay.calls()).toBe(1 + 300)
    const out = new Float32Array(before.length + after.length)
    out.set(before)
    out.set(after, before.length)
    expect(secondDifference(out)).toBeLessThan(-60)
    // The gain, its output no longer written once the fade and the 50 ms are over, has no tail: it stops there.
    expect(gain.calls()).toBeLessThan(20 + 30)
    expect(stateOf(stage, 'g0')).toBe('dormant')
    expect(stateOf(stage, 'f1')).toBe('dormant')
  })
})

describe('the audio switch: off, what feeds only it is dormant (backward) and what it feeds stops (forward)', () => {
  /** An oscillator through a filter `fo` into the switch, the switch into a filter `fa`, beside the sine dry. */
  const switched = (on: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 45 } },
        { id: 'fo', type: 'filter', params: { cutoff: 3000 } },
        { id: 'sw', type: 'audioSwitch', params: { on } },
        { id: 'fa', type: 'filter', params: { cutoff: 5000 } },
        { id: 'g', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>out.in', 'osc.out>fo.in', 'fo.out>sw.in', 'sw.out>fa.in', 'fa.out>g.in', 'g.out>out.in'],
    )

  it('off: its upstream dormant and its downstream stopped from the second block; on again: both run, the fade a block later, under the bound', () => {
    const fx = fxOf(switched(0))
    const stage = fx.running().stage
    const spies = Object.fromEntries(['osc', 'fo', 'fa', 'g'].map((id) => [id, spyOn(nodeOf(stage, id))]))
    const before = play(fx, 20)
    for (const id of ['osc', 'fo', 'fa', 'g']) expect(spies[id]!.calls(), id).toBe(1)
    expect([stateOf(stage, 'osc'), stateOf(stage, 'fo'), stateOf(stage, 'fa'), stateOf(stage, 'g')]).toEqual(['dormant', 'dormant', 'dormant', 'dormant'])
    // On in block 20: what feeds it wakes at that block's end, and the fade starts in block 21; what it feeds wakes there too, as what the
    // switch passes arrives (silence passes through it: in block 20 its input was still a dormant part's).
    const after = play(fx, 40, (b) => (b === 20 ? fx.setParam('sw', 'on', 1) : undefined), 20)
    expect([spies.osc!.calls(), spies.fo!.calls(), spies.fa!.calls(), spies.g!.calls()]).toEqual([1 + 39, 1 + 39, 1 + 39, 1 + 39])
    const out = new Float32Array(before.length + after.length)
    out.set(before)
    out.set(after, before.length)
    expect(secondDifference(out)).toBeLessThan(-60)
    // Block 20 is the dry sine alone; block 21 starts the fade from silence.
    expect(sameBits(after.subarray(0, BLOCK), sineBlock(20))).toBe(true)
  })
})

describe('the crossfader: at either end the other branch is dormant (backward), and a move away from an end is heard a block later', () => {
  /** The sine dry into A; an oscillator through a filter `fb` into B. */
  const faded = (position: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 45 } },
        { id: 'fb', type: 'filter', params: { cutoff: 3000 } },
        { id: 'g', type: 'gain', params: { gain: 0.1 } },
        { id: 'x', type: 'crossfader', params: { position } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>x.in', 'osc.out>fb.in', 'fb.out>g.in', 'g.out>x.in2', 'x.out>out.in'],
    )

  it('at A\'s end, B\'s branch is dormant from the second block; at B\'s end, A\'s; between, both run', () => {
    for (const [position, dormant, running] of [[0, ['osc', 'fb', 'g'], ['in']], [1, ['in'], ['osc', 'fb', 'g']], [0.5, [], ['in', 'osc', 'fb', 'g']]] as const) {
      const fx = fxOf(faded(position))
      const stage = fx.running().stage
      const spies = Object.fromEntries(['osc', 'fb', 'g'].map((id) => [id, spyOn(nodeOf(stage, id))]))
      play(fx, 20)
      for (const id of dormant) expect(stateOf(stage, id), `${position} ${id}`).toBe('dormant')
      for (const id of running) expect(stateOf(stage, id), `${position} ${id}`).toBe('running')
      for (const id of ['osc', 'fb', 'g']) expect(spies[id]!.calls(), `${position} ${id}`).toBe((dormant as readonly string[]).includes(id) ? 1 : 20)
    }
  })

  it('leaving A\'s end, B\'s branch runs from the first frame its gain is above 0, not in the block the move arrived in; under the bound', () => {
    const fx = fxOf(faded(0))
    const stage = fx.running().stage
    const filter = spyOn(nodeOf(stage, 'fb'))
    const before = play(fx, 20)
    // The position read at block 20's end: B dormant in block 20, heard from block 21, A alone in block 20.
    const arrival = play(fx, 1, () => fx.setParam('x', 'position', 0.5), 20)
    expect(filter.calls()).toBe(1)
    expect(sameBits(arrival, sineBlock(20))).toBe(true)
    const after = play(fx, 40, undefined, 21)
    expect(filter.calls()).toBe(41)
    const out = new Float32Array(before.length + arrival.length + after.length)
    out.set(before)
    out.set(arrival, before.length)
    out.set(after, before.length + arrival.length)
    expect(secondDifference(out)).toBeLessThan(-60)
  })
})

describe('a block its instrument splits at its own note events (I4a decision 13): a choice is read at the block\'s end only (I4b decision 2)', () => {
  /**
   * Two oscillators (220 Hz by the note, 440 Hz) into a routing node of `type`, its choice bound to a panel *Selector* (`pick`), through
   * a gain of 0.1 (`bound` false: the choice its own, set by the test); the audio switch reads the first only.
   */
  const routed = (type: string, params: Record<string, number>, bound = true): Patch => {
    const port = type === 'crossfader' ? 'position' : type === 'audioSwitch' ? 'on' : 'index'
    return noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'pick', type: 'selector', params: { count: 2, index: 0 } },
        { id: 'oscA', type: 'oscillator', params: { waveform: 0 } },
        { id: 'oscB', type: 'oscillator', params: { waveform: 0, pitch: 69 } },
        { id: 'r', type, params },
        { id: 'amp', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>oscA.param:pitch', 'oscA.out>r.in', ...(type === 'audioSwitch' ? [] : ['oscB.out>r.in2']), ...(bound ? [`pick.out>r.param:${port}`] : []), 'r.out>amp.in', 'amp.out>out.in'],
    )
  }
  /**
   * 60 blocks of a voice, the choice set to `to` (through `set`) in block 20, blocks 20 and 21 split at frame `split` (null: whole): the
   * output, and how often the watched node ran by the end of blocks 20 and 21.
   */
  const render = (patch: Patch, watch: string, from: number, set: (instrument: Instrument) => void, split: number | null): { readonly out: Float32Array; readonly runs: readonly number[] } => {
    const instrument = instrumentOf(patch, 1)
    instrument.setParam('pick', 'index', from)
    instrument.noteOn(57, 0.8)
    const copy = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!
    const spy = spyOn(nodeOf(copy, watch))
    const out = new Float32Array(60 * BLOCK)
    const runs: number[] = []
    for (let b = 0; b < 60; b++) {
      if (b === 20) set(instrument)
      if (split !== null && (b === 20 || b === 21)) {
        instrument.beginBlock(BLOCK)
        instrument.renderPart(0, split)
        instrument.renderPart(split, BLOCK - split)
        out.set((instrument.endBlock()[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      } else out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      if (b === 20 || b === 21) runs.push(spy.calls())
    }
    return { out, runs }
  }

  it('the selector, the switch and the crossfader: a split block renders as the whole one, bit for bit, the branch faded to waking at the block\'s end; under the bound', () => {
    const pick = (to: number) => (instrument: Instrument): void => instrument.setParam('pick', 'index', to)
    const cases = [
      { name: 'selector 0→1', patch: routed('audioSelector', {}), watch: 'oscB', from: 0, set: pick(1) },
      { name: 'selector 0→1, 1 ms fade', patch: routed('audioSelector', { fade: 1 }), watch: 'oscB', from: 0, set: pick(1) },
      { name: 'switch off→on', patch: routed('audioSwitch', {}), watch: 'oscA', from: 0, set: pick(1) },
      { name: 'switch on→off', patch: routed('audioSwitch', {}), watch: 'oscA', from: 1, set: pick(0) },
      // The crossfader halfway, by its own position (the panel selector gives 0 or 1).
      { name: 'crossfader 0→0.5', patch: routed('crossfader', { position: 0 }, false), watch: 'oscB', from: 0, set: (instrument: Instrument) => instrument.setParam('r', 'position', 0.5) },
      // A whole jump.
      { name: 'crossfader 0→1', patch: routed('crossfader', {}), watch: 'oscB', from: 0, set: pick(1) },
    ]
    for (const { name, patch, watch, from, set } of cases) {
      const whole = render(patch, watch, from, set, null)
      expect(secondDifference(whole.out, 4 * BLOCK), name).toBeLessThan(-60)
      for (const split of [8, 64, 126]) {
        const parts = render(patch, watch, from, set, split)
        expect(sameBits(parts.out, whole.out), `${name}, split at ${split}`).toBe(true)
        // A branch a move wakes ran in the voice's first block only, not in the block the move arrived in (its two segments), and runs in
        // both segments of the next; one switched off runs on through both (20 whole blocks, then two segments each).
        expect(parts.runs, `${name}, split at ${split}`).toEqual(from === 0 ? [1, 3] : [22, 24])
      }
    }
  })
})

describe('per voice (ADR-0008 rule 10): a selector bound to velocity', () => {
  /** A velocity-layer example: two layers, an oscillator through a filter each, chosen by the note's velocity (index = its rounding). */
  const layers = (keep: 'AB' | 'A' | 'B'): Patch => {
    const layer = (name: 'A' | 'B', input: string): { readonly nodes: Array<{ id: string; type: string; params: Record<string, number> }>; readonly wires: string[] } => ({
      nodes: [
        { id: `osc${name}`, type: 'oscillator', params: { waveform: 0 } },
        { id: `f${name}`, type: 'filter', params: { cutoff: name === 'A' ? 1200 : 800 } },
      ],
      wires: [`note.pitch>osc${name}.param:pitch`, `osc${name}.out>f${name}.in`, `f${name}.out>sel.${input}`],
    })
    const kept = [...(keep.includes('A') ? [layer('A', 'in')] : []), ...(keep.includes('B') ? [layer('B', 'in2')] : [])]
    return noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        ...kept.flatMap((each) => each.nodes),
        { id: 'sel', type: 'audioSelector' },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
        { id: 'amp', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.velocity>sel.param:index', ...kept.flatMap((each) => each.wires), 'sel.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
  }

  it('two voices each run only their own branch from their second block (counters per copy)', () => {
    const instrument = instrumentOf(layers('AB'))
    const copies = instrument.running().copies
    const spies = copies.map((stages) => Object.fromEntries(['oscA', 'fA', 'oscB', 'fB'].map((id) => [id, spyOn(nodeOf(stages[0] as RunningStage, id))])))
    // Velocity 0.8 rounds to input 1 (layer B), 0.3 to input 0 (layer A).
    instrument.noteOn(57, 0.8)
    instrument.noteOn(64, 0.3)
    const [high, low] = instrument.voiceNotes().map((note) => spies[note.slot] as Record<string, ReturnType<typeof spyOn>>) as [Record<string, ReturnType<typeof spyOn>>, Record<string, ReturnType<typeof spyOn>>]
    renderOf(instrument, 20)
    expect([high.oscB!.calls(), high.fB!.calls()]).toEqual([20, 20])
    expect([high.oscA!.calls(), high.fA!.calls()]).toEqual([1, 1])
    expect([low.oscA!.calls(), low.fA!.calls()]).toEqual([20, 20])
    expect([low.oscB!.calls(), low.fB!.calls()]).toEqual([1, 1])
  })

  it('neither voice\'s other branch is heard, in its first block or after: the output is the two one-layer instruments summed, bit for bit, with no click', () => {
    const both = instrumentOf(layers('AB'))
    both.noteOn(57, 0.8)
    both.noteOn(64, 0.3)
    const out = renderOf(both, 60)
    const onlyB = instrumentOf(layers('B'))
    onlyB.noteOn(57, 0.8)
    const onlyA = instrumentOf(layers('A'))
    onlyA.noteOn(64, 0.3)
    const [b, a] = [renderOf(onlyB, 60), renderOf(onlyA, 60)]
    // Each voice alone (the one-layer instruments index their only input 0 or 1 by the same velocity: the other is unwired, silence).
    expect(peak(b)).toBeGreaterThan(0.01)
    expect(peak(a)).toBeGreaterThan(0.01)
    const sum = Float32Array.from(a, (value, i) => value + (b[i] as number))
    expect(sameBits(out, sum)).toBe(true)
    expect(secondDifference(out)).toBeLessThan(-60)
  })

  it('a voice that starts again from silence on the other layer runs that layer only, from its second block', () => {
    const instrument = instrumentOf(layers('AB'), 1)
    instrument.noteOn(57, 0.8)
    const copy = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!
    renderOf(instrument, 10)
    expect(stateOf(copy, 'oscA')).toBe('dormant')
    instrument.noteOff(57)
    for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    expect(instrument.activeVoiceCount).toBe(0)
    const spies = Object.fromEntries(['oscA', 'oscB'].map((id) => [id, spyOn(nodeOf(copy, id))]))
    const walks = dormancyWalks()
    instrument.noteOn(57, 0.3)
    renderOf(instrument, 10)
    expect([spies.oscA!.calls(), spies.oscB!.calls()]).toEqual([10, 1])
    expect(stateOf(copy, 'oscB')).toBe('dormant')
    // A plan with a routing node walks at a voice's first block's end: the masks need its choice.
    expect(dormancyWalks() - walks).toBeGreaterThan(0)
  })
})

describe('an engine slot: a selector choosing one of three engines by value, as a preset would', () => {
  /** Three engines (a saw, a square through a filter, noise through a filter) into a selector, its index bound to a panel selector. */
  const slot = (): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'pick', type: 'selector', params: { count: 3, index: 0 } },
        { id: 'saw', type: 'oscillator', params: { waveform: 1 } },
        { id: 'sq', type: 'oscillator', params: { waveform: 2 } },
        { id: 'fsq', type: 'filter', params: { cutoff: 2000 } },
        { id: 'nz', type: 'noise' },
        { id: 'fnz', type: 'filter', params: { cutoff: 1500 } },
        { id: 'sel', type: 'audioSelector' },
        { id: 'amp', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>saw.param:pitch', 'note.pitch>sq.param:pitch', 'sq.out>fsq.in', 'nz.out>fnz.in', 'saw.out>sel.in', 'fsq.out>sel.in2', 'fnz.out>sel.in3', 'pick.out>sel.param:index', 'sel.out>amp.in', 'amp.out>out.in'],
    )

  it('only the chosen engine runs; a recall of another switches by value, crossfading under the bound, the one it left stopping', () => {
    const instrument = instrumentOf(slot(), 1)
    instrument.noteOn(45, 0.8)
    const copy = instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!
    const spies = Object.fromEntries(['saw', 'sq', 'fsq', 'nz', 'fnz'].map((id) => [id, spyOn(nodeOf(copy, id))]))
    const first = renderOf(instrument, 20)
    expect([spies.saw!.calls(), spies.sq!.calls(), spies.nz!.calls()]).toEqual([20, 1, 1])
    // The panel selector set to the square (a preset recall sets values like this).
    instrument.setParam('pick', 'index', 1)
    const second = renderOf(instrument, 60)
    expect(stateOf(copy, 'saw')).toBe('dormant')
    expect(stateOf(copy, 'nz')).toBe('dormant')
    expect(stateOf(copy, 'sq')).toBe('running')
    const whole = new Float32Array(first.length + second.length)
    whole.set(first)
    whole.set(second, first.length)
    // A saw's own corner is a step in its slope: the bound is read against the click the switch would add, the saw's own excluded.
    const saw = secondDifference(first, 2 * BLOCK)
    expect(secondDifference(whole, 2 * BLOCK)).toBeLessThanOrEqual(Math.max(-60, saw + 0.5))
  })
})

describe('installs: a kept routing node\'s choice holds through an install (`atRest` reads its ports)', () => {
  const install = (fx: FxGraph, patch: Patch, block: number): FxGraph => {
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    build.stage.fadeDown()
    play(fx, 1, undefined, block)
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    return next
  }
  const patch = (gain: number): Patch =>
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 45 } },
        { id: 'go', type: 'gain', params: { gain: 0.1 } },
        { id: 'sel', type: 'audioSelector' },
        { id: 'post', type: 'gain', params: { gain } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>sel.in', 'osc.out>go.in', 'go.out>sel.in2', 'sel.out>post.in', 'post.out>out.in'],
    )

  it('a stage whose selector leaves an input unread is not at rest; after an install that changes another node, the unread branch stays dormant', () => {
    const fx = fxOf(patch(1))
    play(fx, 20)
    const stage = fx.running().stage
    expect(stateOf(stage, 'osc')).toBe('dormant')
    // Every switch runs plainly and nothing else is kept from its turn but what the selector leaves: the ports say it is not at rest.
    expect(atRest(stage)).toBe(false)
    const next = install(fx, patch(0.9), 20)
    const kept = next.running().stage
    const oscillator = spyOn(nodeOf(kept, 'osc'))
    play(next, 20, undefined, 21)
    expect(oscillator.calls()).toBe(0)
    expect(stateOf(kept, 'osc')).toBe('dormant')
  })

  it('a branch of switchless parts the selector does not read stays dormant through an install (its switches say nothing: the ports do)', () => {
    // A control into a multiply into the unread input: no part of that branch has a switch whose state would show it is kept.
    const switchless = (gain: number): Patch =>
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'k', type: 'control', params: { value: 0.2 } },
          { id: 'm', type: 'multiply' },
          { id: 'sel', type: 'audioSelector' },
          { id: 'post', type: 'gain', params: { gain } },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>sel.in', 'k.out>m.a', 'm.out>sel.in2', 'sel.out>post.in', 'post.out>out.in'],
      )
    const fx = fxOf(switchless(1))
    play(fx, 20)
    expect(stateOf(fx.running().stage, 'm')).toBe('dormant')
    const next = install(fx, switchless(0.9), 20)
    const kept = next.running().stage
    const multiply = spyOn(nodeOf(kept, 'm'))
    play(next, 20, undefined, 21)
    expect(multiply.calls()).toBe(0)
    expect(stateOf(kept, 'm')).toBe('dormant')
  })

  it('a voice part read only by a shared selector at an input it does not read stays dormant in every voice through an install (`atRest` of the shared stage reads its ports)', () => {
    // The selector is shared (after the shared delay); the voice's multiply reaches its second input across the voice→shared boundary.
    const shared = (gain: number): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'm', type: 'multiply', params: { b: 0.1 } },
          { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0.5 } },
          { id: 'sel', type: 'audioSelector' },
          { id: 'post', type: 'gain', params: { gain } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'note.velocity>m.a', 'd.out>sel.in', 'm.out>sel.in2', 'sel.out>post.in', 'post.out>out.in'],
      )
    const reinstall = (instrument: Instrument, patch: Patch): Instrument => {
      const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
      const build = instrumentBuild(plan, RATE, 2, SAMPLES, undefined, instrument.running()).finish()
      const next = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
      next.adopt(instrument, build)
      return next
    }
    const instrument = instrumentOf(shared(1))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 20)
    const slot = instrument.voiceNotes()[0]!.slot
    expect(stateOf(instrument.running().copies[slot]![0]!, 'm')).toBe('dormant')
    // The shared stage: nothing kept from its turn, every switch running plainly, but its selector leaves an input unread.
    const sharedStage = instrument.running().shared
    expect(sharedStage.marked).toBe(0)
    expect(atRest(sharedStage)).toBe(false)
    const next = reinstall(instrument, shared(0.9))
    const copy = next.running().copies[slot]![0]!
    const multiply = spyOn(nodeOf(copy, 'm'))
    renderOf(next, 20)
    expect(multiply.calls()).toBe(0)
    expect(stateOf(copy, 'm')).toBe('dormant')
  })

  it('a kept selector whose choice moves between the build and the adopt: the walk at the adopt reads its mask as it is then, the branch it fades to runs; under the bound', () => {
    // At once, and sliced over several blocks (the move in the block after the build's last slice, the selector made by then).
    for (const sliced of [false, true]) {
      const fx = fxOf(patch(1))
      const before = play(fx, 20)
      const plan = compileGraphPlan(patch(0.9), { sampleRate: RATE }, 1, 2)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running())
      let block = 20
      const parts: Float32Array[] = [before]
      if (sliced) {
        while (!build.ready) {
          build.advance(1, true)
          parts.push(play(fx, 1, undefined, block++))
        }
      } else build.complete()
      expect(stateOf(fx.running().stage, 'go')).toBe('dormant')
      // The move arrives after the build took the selector's mask; the old graph's walk at that block's end wakes the branch there.
      parts.push(play(fx, 1, () => fx.setParam('sel', 'index', 1), block++))
      build.stage.fadeDown()
      parts.push(play(fx, 1, undefined, block++))
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      const kept = next.running().stage
      expect([stateOf(kept, 'osc'), stateOf(kept, 'go')], `sliced ${sliced}`).toEqual(['running', 'running'])
      const gain = spyOn(nodeOf(kept, 'go'))
      parts.push(play(next, 40, undefined, block))
      expect(gain.calls(), `sliced ${sliced}`).toBe(40)
      const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
      parts.reduce((at, part) => (out.set(part, at), at + part.length), 0)
      expect(secondDifference(out), `sliced ${sliced}`).toBeLessThan(-60)
    }
  })

  it('a voice copy\'s kept selector whose choice moves between the build and the adopt: the branch it fades to runs in the voice; under the bound', () => {
    // The selector in the voice, its index bound to a panel selector in the global stage.
    const voiced = (gain: number): Patch =>
      noteGraphFrom(
        [
          { id: 'note', type: 'note' },
          { id: 'pick', type: 'selector', params: { count: 2, index: 0 } },
          { id: 'oscA', type: 'oscillator', params: { waveform: 0 } },
          { id: 'oscB', type: 'oscillator', params: { waveform: 0, pitch: 69 } },
          { id: 'fB', type: 'filter', params: { cutoff: 3000 } },
          { id: 'sel', type: 'audioSelector' },
          { id: 'amp', type: 'gain', params: { gain } },
          { id: 'out', type: 'output' },
        ],
        ['note.pitch>oscA.param:pitch', 'oscA.out>sel.in', 'oscB.out>fB.in', 'fB.out>sel.in2', 'pick.out>sel.param:index', 'sel.out>amp.in', 'amp.out>out.in'],
      )
    for (const sliced of [false, true]) {
      const instrument = instrumentOf(voiced(0.1), 1)
      instrument.noteOn(57, 0.8)
      const slot = instrument.voiceNotes()[0]!.slot
      const parts: Float32Array[] = [renderOf(instrument, 20)]
      expect(stateOf(instrument.running().copies[slot]![0]!, 'fB')).toBe('dormant')
      const plan = compileInstrumentPlan(voiced(0.1), { sampleRate: RATE })
      const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running())
      if (sliced) {
        while (!build.finished) {
          build.advance(3, true)
          parts.push(renderOf(instrument, 1))
        }
      } else build.finish()
      parts.push(renderOf(instrument, 1, () => instrument.setParam('pick', 'index', 1)))
      const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
      next.adopt(instrument, build)
      const copy = next.running().copies[slot]![0]!
      expect([stateOf(copy, 'oscB'), stateOf(copy, 'fB')], `sliced ${sliced}`).toEqual(['running', 'running'])
      const filter = spyOn(nodeOf(copy, 'fB'))
      parts.push(renderOf(next, 40))
      expect(filter.calls(), `sliced ${sliced}`).toBe(40)
      const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0))
      parts.reduce((at, part) => (out.set(part, at), at + part.length), 0)
      expect(secondDifference(out, 4 * BLOCK), `sliced ${sliced}`).toBeLessThan(-60)
    }
  })

  it('the masks: the selector reports its input and output bits', () => {
    const fx = fxOf(patch(1))
    play(fx, 20)
    const selector = nodeOf(fx.running().stage, 'sel')
    expect((selector.runs[0] as DspNode).live).toBe(1 | (1 << LIVE_INPUTS))
    expect(outputOf(fx.running().stage, 'sel').length).toBe(BLOCK)
  })
})
