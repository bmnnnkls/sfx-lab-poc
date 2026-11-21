import { describe, expect, it } from 'vitest'
import { type NoteGraphNodeSpec, type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import type { RunningNode } from './executor'
import { createNonFiniteCount } from './sanitize'
import { compileInstrumentPlan } from './plan'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { instrumentFromPatch } from './from-patch'

/*
 * What a build shares between the copies of a node instead of making it per copy (I4a step 4's follow-up): a parameter table's routes'
 * shapes and ids and its scale (one per plan table), the empty lists of a node with no tables, no sums or no block-mode frame views,
 * a sum's matrices and a block-mode frame's null buffers. Each is only read: through notes, sets, route depths that ramp, a curve and
 * an install by identity, every shared part keeps what it held, and the copies hold the same object.
 */

const RATE = 48000

/**
 * A saw and a sine summed into a filter (a sum: two sources into one input) whose cutoff an LFO and the velocity route, an enveloped
 * gain, a knob bound to the gain's level, and a second LFO routed onto the envelope's sustain alone (a block-rate parameter: the LFO
 * renders in block mode).
 */
const patch = (): Patch => {
  const nodes: NoteGraphNodeSpec[] = [
    { id: 'note', type: 'note' },
    { id: 'lfo', type: 'lfo', params: { rate: 3 } },
    { id: 'knob', type: 'control', params: { value: 0.5 } },
    { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
    { id: 'osc2', type: 'oscillator', params: { waveform: 0 } },
    { id: 'slow', type: 'lfo', params: { rate: 0.5 } },
    { id: 'filt', type: 'filter', params: { cutoff: 2000 } },
    { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.1 } },
    { id: 'amp', type: 'gain', params: { gain: 0.2 } },
    { id: 'out', type: 'output' },
  ]
  const wired = noteGraphFrom(nodes, ['note.pitch>osc.param:pitch', 'note.pitch>osc2.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'osc2.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in', 'knob.out>amp.param:gain'])
  return {
    ...wired,
    connections: [
      ...wired.connections,
      { id: 'r', from: { node: 'lfo', port: 'out' }, to: { node: 'filt', port: 'param:cutoff' }, role: 'route', depth: 0.2 },
      { id: 'v', from: { node: 'note', port: 'velocity' }, to: { node: 'filt', port: 'param:cutoff' }, role: 'route', depth: 0.1 },
      { id: 's', from: { node: 'slow', port: 'out' }, to: { node: 'env', port: 'param:sustain' }, role: 'route', depth: 0.1 },
    ],
  }
}

/** Every running node of the instrument's voices built so far, voice by voice and lane by lane. */
const voiceNodes = (instrument: Instrument): RunningNode[] => instrument.running().copies.flatMap((stages) => stages.flatMap((stage) => [...stage.nodes]))

/** What a node's shared parts hold now, as plain values. */
const contents = (node: RunningNode) => ({
  tables: node.tables.map((table) => ({ shapes: [...table.shapes], ids: [...table.ids], scale: [...table.scale] })),
  tablesLength: node.tables.length,
  sums: node.sums.map((sum) => sum.downmix.map((matrix) => matrix === null)),
  frames: [node.frameSources.length, node.frameInputs.length, node.lastFrame.buffers.map((buffer) => buffer === null)],
})

describe('the parts a build shares between copies are only read', () => {
  it('through notes, sets, ramping route depths, a curve and an install by identity, they hold what they held, one object for every copy', () => {
    const samples = new SampleBank()
    const instrument = instrumentFromPatch(patch(), RATE, 4, samples, undefined, undefined, createNonFiniteCount())
    const before = voiceNodes(instrument).map(contents)
    const filters = voiceNodes(instrument).filter((node) => node.id === 'filt')
    // One plan table's fixed parts in every copy, and one empty list for every node with no tables.
    expect(new Set(filters.map((node) => node.tables[0]!.shapes)).size).toBe(1)
    expect(new Set(filters.map((node) => node.tables[0]!.scale)).size).toBe(1)
    expect(new Set(filters.map((node) => node.tables[0]!.ids)).size).toBe(1)
    expect(new Set(voiceNodes(instrument).filter((node) => node.tables.length === 0).map((node) => node.tables)).size).toBe(1)
    // The filter's sum: its matrices, one list for every copy; the block-mode LFO's frame: one list of nulls for every copy.
    expect(filters.every((node) => node.sums.length === 1)).toBe(true)
    expect(new Set(filters.map((node) => node.sums[0]!.downmix)).size).toBe(1)
    const slow = voiceNodes(instrument).filter((node) => node.id === 'slow')
    expect(slow.every((node) => node.blockMode)).toBe(true)
    expect(new Set(slow.map((node) => node.lastFrame.buffers)).size).toBe(1)
    // A node not in block mode: one empty list of frame views for every node.
    expect(new Set(voiceNodes(instrument).filter((node) => !node.blockMode).flatMap((node) => [node.frameSources, node.frameInputs])).size).toBe(1)
    for (const pitch of [48, 52, 55]) instrument.noteOn(pitch, 0.7)
    const curve = Float64Array.from({ length: 128 }, (_, i) => 0.2 + i / 1000)
    for (let block = 0; block < 40; block++) {
      if (block % 7 === 0) instrument.setRouteDepth('r', 0.1 + block / 100)
      if (block % 5 === 0) instrument.setParam('amp', 'gain', 0.1 + block / 200)
      if (block === 20) instrument.setAutomationCurve('env', 'sustain', curve)
      instrument.render(128)
    }
    instrument.noteOff(52)
    // An install by identity over it, every copy kept: the kept nodes' tables are new over the running ones.
    const plan = compileInstrumentPlan(patch(), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, 4, samples, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 4, samples, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    for (let block = 0; block < 20; block++) {
      if (block % 3 === 0) next.setRouteDepth('v', 0.05 + block / 100)
      next.render(128)
    }
    expect(voiceNodes(instrument).map(contents)).toEqual(before)
    expect(voiceNodes(next).map(contents)).toEqual(before)
  })
})
