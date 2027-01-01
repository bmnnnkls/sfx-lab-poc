import { expect, it } from 'vitest'
import { type Patch, noteGraphFrom } from '../patch'
import { NoteControlGraph } from './note-control-graph'

const patch = () => noteGraphFrom([
  { id: 'v', type: 'control', params: { value: 0 } },
  { id: 'a', type: 'smooth', params: { time: 0.01 } },
  { id: 'b', type: 'smooth', params: { time: 0.02 } },
  { id: 'tr', type: 'transpose' },
], ['v.out>a.in', 'a.out>b.in', 'b.out>tr.param:semitones'])

for (const rate of [8000, 44100, 48000, 96000]) for (const chunk of [1, 97, 128, 173]) {
  it(`clocks chained helpers chronologically at ${rate} Hz with caller chunk ${chunk}`, () => {
    const graph = new NoteControlGraph(patch(), rate)
    let actual = NaN
    const write = (_node: string, _param: string, value: number) => { actual = value }
    graph.process(write)
    expect(actual).toBe(0) // first sample primes both helpers with their input
    graph.setParam('v', 'value', 1)
    let a = 0, b = 0
    const frames = Math.round(rate * .025)
    for (let start = 0; start < frames; start += chunk) {
      for (let i = start; i < Math.min(frames, start + chunk); i++) {
        a += (1 - a) * (1 - Math.exp(-1 / (.01 * rate)))
        b += (Math.fround(a) - b) * (1 - Math.exp(-1 / (.02 * rate)))
        graph.process(write)
        expect(actual).toBeCloseTo(Math.fround(b), 6)
      }
    }
  })
}

it('configuration-only updates do not advance state; compatible edits keep state and wires own parameters', () => {
  const graph = new NoteControlGraph(patch(), 8000)
  let actual = NaN
  const write = (_n: string, _p: string, v: number) => { actual = v }
  graph.process(write)
  const updated = patch()
  const nodes = updated.nodes.map(n => n.id === 'v' ? { ...n, params: { ...n.params, value: 1 } } : n)
  expect(graph.sync({ ...updated, nodes })).toBe(true)
  expect(actual).toBe(0)
  graph.setParam('b', 'in', 99) // driven socket ignores scalar writes
  graph.process(write)
  const a = Math.fround(1 - Math.exp(-1 / 80))
  expect(actual).toBeCloseTo(Math.fround(a * (1 - Math.exp(-1 / 160))), 7)
  expect(graph.sync({ ...updated, connections: [] })).toBe(false)
})

it('reads a route as no wire (ADR-0004 rule 8), among the helpers and into a fed note parameter, whoever built the graph', () => {
  // `noteControlGraph` strips a note graph's routes before this class sees it; built directly here from a graph that still holds
  // them, the helpers set the same values as without them. The module of `draw-wire.test.ts`: Hz to MIDI of its own 440 Hz less 60
  // sets a Transpose's semitones to 9; a route from a constant (440 Hz a semitone up) into its tuning, or into the semitones, would
  // move them.
  const constant = (id: string, value: number) => ({ id, type: 'constant', params: { value } })
  const bound = noteGraphFrom([
    constant('a4', 440 * 2 ** (1 / 12)), constant('c', 60), { id: 'h', type: 'hzToMidi' }, { id: 's', type: 'subtract' }, { id: 'tr', type: 'transpose' },
  ], ['h.out>s.a', 'c.out>s.b', 's.out>tr.param:semitones'])
  const route = (id: string, to: { node: string; port: string }) => ({ id, from: { node: 'a4', port: 'out' }, to, role: 'route' as const, depth: 0.5 })
  const routed = (...routes: ReturnType<typeof route>[]) => ({ ...bound, connections: [...bound.connections, ...routes] })
  const semitones = (patch: Patch): number => {
    const graph = new NoteControlGraph(patch, 48000)
    let value = Number.NaN
    for (let i = 0; i < 4; i++) graph.process((node, param, v) => { if (node === 'tr' && param === 'semitones') value = v })
    return value
  }
  expect(semitones(bound)).toBeCloseTo(9, 4)
  // Among the helpers: a route into Hz to MIDI's tuning.
  expect(semitones(routed(route('helper', { node: 'h', port: 'param:tuning' })))).toBe(semitones(bound))
  // Into the note parameter the helpers feed.
  expect(semitones(routed(route('fed', { node: 'tr', port: 'param:semitones' })))).toBe(semitones(bound))
})
