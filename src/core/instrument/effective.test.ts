import { describe, expect, it } from 'vitest'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { type Patch, effectiveParamKey, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { FxGraph } from './fx-graph'
import { createNonFiniteCount } from './sanitize'
import type { RunningNode, RunningStage } from './executor'

/*
 * Effective values (`effective.ts`; the plan's Telemetry): a graph lists the parameters a wire moves as keys, and reads each one's
 * value after the block, the voice stage's from the newest sounding voice, NaN while none sounds.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128

const instrumentOf = (patch: Patch, voices = 3) => instrumentFromPatch(patch, SAMPLE_RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
const stageOf = (instrument: Instrument, which: 'global' | 'shared'): RunningStage => (instrument as unknown as Record<string, RunningStage>)[which] as RunningStage

/** Turns the wire from `from` into `to` into a route at `depth`, as the DSL's `@depth` does. */
const routed = (patch: Patch, from: string, to: string, depth: number): Patch => ({
  ...patch,
  connections: patch.connections.map((wire) =>
    `${wire.from.node}.${wire.from.port}` === from && `${wire.to.node}.${wire.to.port}` === to ? { ...wire, role: 'route' as const, depth } : wire,
  ),
})

const keysOf = (source: Instrument | FxGraph, domain: 'patch' | 'fx' = 'patch'): string[] => {
  const keys: string[] = []
  source.effectiveKeys(domain, keys)
  return keys
}

const read = (source: Instrument | FxGraph, count: number): Float32Array => {
  const values = new Float32Array(count)
  expect(source.readEffective(values, 0)).toBe(count)
  return values
}

/**
 * A shared Add whose `b` a voice's LFO is bound to (block rate: its output is the parameter), a shared Gain and a shared Pan that the LFO is
 * routed into (audio rate and block rate). The Add's `b` takes bindings only (ADR-0004 rule 7).
 */
const modulated = (): Patch =>
  routed(
    routed(
      noteGraphFrom(
        [
          { id: 'l', type: 'lfo', params: { rate: 3 } },
          { id: 'd', type: 'delay' },
          { id: 'f', type: 'add' },
          { id: 'one', type: 'add', params: { b: 1 } },
          { id: 'g', type: 'gain' },
          { id: 'p', type: 'pan' },
          { id: 'out', type: 'output' },
        ],
        ['d.out>f.a', 'f.out>out.in', 'd.out>one.a', 'one.out>g.in', 'g.out>p.in', 'l.out>f.param:b', 'l.out>g.param:gain', 'l.out>p.param:pan'],
      ),
      'l.out',
      'g.param:gain',
      0.25,
    ),
    'l.out',
    'p.param:pan',
    0.5,
  )

describe('effective values of an instrument', () => {
  it('lists a graph\'s bound and routed parameters, in node order, and nothing else', () => {
    const instrument = instrumentOf(modulated())
    expect(keysOf(instrument)).toEqual([effectiveParamKey('patch', 'f', 'b'), effectiveParamKey('patch', 'g', 'gain'), effectiveParamKey('patch', 'p', 'pan')])
    expect(keysOf(instrumentOf(noteGraphFrom([{ id: 'g', type: 'gain' }, { id: 'out', type: 'output' }], ['g.out>out.in'])))).toEqual([])
  })

  it('reads each parameter as the engine holds it after the block: the block-rate target at the output\'s last frame, the audio-rate parameter\'s last frame', () => {
    const instrument = instrumentOf(modulated())
    const shared = stageOf(instrument, 'shared')
    const direct = (id: string, param: string): number => {
      const node = shared.byId.get(id) as RunningNode
      return node.values[node.params.get(param) as number] as number
    }
    const seen = new Set<number>()
    // The LFO is a voice node: the shared parameters read the newest sounding voice's.
    instrument.noteOn(60)
    for (let block = 0; block < 60; block++) {
      const mix = instrument.render(BLOCK)[0]!
      const values = read(instrument, 3)
      // Exactly what the node's frame holds, as a float32.
      expect(values[0]).toBe(Math.fround(direct('f', 'b')))
      expect(values[1]).toBe(Math.fround(direct('g', 'gain')))
      expect(values[2]).toBe(Math.fround(direct('p', 'pan')))
      // And what the sound shows: the Add's output is its `b`, which ramps to the target at the block's last frame.
      expect(values[0]).toBeCloseTo(mix[BLOCK - 1] as number, 6)
      seen.add(values[0] as number)
    }
    expect(seen.size).toBeGreaterThan(20)
  })

  it('keeps one entry for every parameter, a voice parameter included, in the order of its keys', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'probe', type: 'add' }, { id: 'k', type: 'control', params: { value: 0.5, max: 1 } }, { id: 'd', type: 'delay' }, { id: 'f', type: 'add' }, { id: 'out', type: 'output' }],
      ['note.gate>probe.a', 'note.frequency>probe.param:b', 'd.out>f.a', 'k.out>f.param:b', 'f.out>out.in'],
    )
    const instrument = instrumentOf(patch)
    // The global stage's, the shared stage's, then the voice stage's.
    expect(keysOf(instrument)).toEqual([effectiveParamKey('patch', 'f', 'b'), effectiveParamKey('patch', 'probe', 'b')])
  })
})

/** A note's frequency in Hz, as a float32. */
const hz = (pitch: number): number => Math.fround(440 * 2 ** ((pitch - 69) / 12))

describe('the newest voice', () => {
  /**
   * A tone (at the oscillator's own pitch: a bound pitch would be a reported parameter too) through an envelope to the output, and a voice
   * Add whose `b` is bound to the note's frequency (no audio of its own), shown on a *Display* so it is heard (a node no sink reads does not
   * run, ADR-0008 rule 7).
   */
  const patch = (): Patch =>
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.01, sustain: 1, release: 0.02 } },
        { id: 'amp', type: 'gain' },
        { id: 'probe', type: 'add' },
        { id: 'show', type: 'display' },
        { id: 'out', type: 'output' },
      ],
      ['note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in', 'note.gate>probe.a', 'note.frequency>probe.param:b', 'probe.out>show.in'],
    )

  /** What the report reads after rendering `blocks` blocks. */
  const after = (instrument: Instrument, blocks: number): number => {
    for (let i = 0; i < blocks; i++) instrument.render(BLOCK)
    return read(instrument, 1)[0] as number
  }

  it('is NaN while no voice sounds, before the first note and after the last voice has ended', () => {
    const instrument = instrumentOf(patch())
    expect(after(instrument, 2)).toBeNaN()
    instrument.noteOn(60)
    expect(after(instrument, 2)).toBe(hz(60))
    instrument.noteOff(60)
    expect(after(instrument, 400)).toBeNaN()
  })

  it('follows the newest voice over a chord, a steal and a release', () => {
    const instrument = instrumentOf(patch(), 3)
    instrument.noteOn(60)
    expect(after(instrument, 2)).toBe(hz(60))
    instrument.noteOn(64)
    expect(after(instrument, 2)).toBe(hz(64))
    instrument.noteOn(67)
    expect(after(instrument, 2)).toBe(hz(67))
    // The pool is full: this note steals the oldest held voice but the lowest and the highest, 64's, which fades out while the
    // stealer, in a spare, is the newest from its first frame.
    instrument.noteOn(72)
    expect(after(instrument, 2)).toBe(hz(72))
    // A releasing voice sounds until its audio falls silent, so it is still the newest.
    instrument.noteOff(72)
    expect(after(instrument, 1)).toBe(hz(72))
    // Once it is freed the newest of the rest takes over, and a note released while others hold is not the newest.
    expect(after(instrument, 400)).toBe(hz(67))
    instrument.noteOff(60)
    expect(after(instrument, 400)).toBe(hz(67))
    instrument.noteOff(67)
    expect(after(instrument, 400)).toBeNaN()
  })
})

describe('an insert graph', () => {
  it('reads its bound and routed parameters the same way, and none for a voice stage it does not have', () => {
    const patch = routed(
      noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo', params: { rate: 2 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain']),
      'l.out',
      'g.param:gain',
      0.4,
    )
    const graph = fxGraphFromPatch(patch, SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    expect(keysOf(graph, 'fx')).toEqual([effectiveParamKey('fx', 'g', 'gain')])
    const input = [new Float32Array(BLOCK), new Float32Array(BLOCK)]
    const seen = new Set<number>()
    for (let block = 0; block < 30; block++) {
      graph.process(input, BLOCK)
      seen.add(read(graph, 1)[0] as number)
    }
    expect(seen.size).toBeGreaterThan(10)
    for (const value of seen) expect(value).toBeGreaterThanOrEqual(0)
  })
})
