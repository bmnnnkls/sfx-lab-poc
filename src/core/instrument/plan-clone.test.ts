import { describe, expect, it } from 'vitest'
import { flagshipPatch } from '../../../tests/harness/patches'
import { noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import { Instrument } from './instrument'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * A plan crosses to the worklet as a structured clone (ADR-0010 rule 1: plain data, posted with its command). It is equal to its
 * clone, and what is made from the clone renders bit for bit as what is made from the plan.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128

/** The same bytes: 0 and −0 told apart. */
const sameBits = (a: Float32Array, b: Float32Array): boolean => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))

describe('a plan and its structured clone', () => {
  it('the flagship voice at four spread lanes: equal, and an instrument made from the clone renders bit for bit as one made from the plan', () => {
    const voices = { count: 8, unison: { lanes: 4, detune: 18, spread: 0.7, blend: 0.8 } }
    const plan = compileInstrumentPlan(flagshipPatch(), { sampleRate: SAMPLE_RATE, voiceWidth: 2 })
    const clone = structuredClone(plan)
    expect(clone).not.toBe(plan)
    expect(clone).toEqual(plan)
    const [a, b] = [plan, clone].map((each) => new Instrument(each, SAMPLE_RATE, voices, new SampleBank(), 97, undefined, createNonFiniteCount()))
    let loudest = 0
    for (let block = 0; block < 300; block++) {
      // A chord, a note stolen past the count, releases: every stage, lane and boundary runs.
      if (block % 20 === 0) for (const instrument of [a!, b!]) instrument.noteOn(48 + ((block / 20) * 5) % 24, 0.6 + (block % 3) * 0.1)
      if (block % 20 === 13) for (const instrument of [a!, b!]) instrument.noteOff(48 + (((block - 13) / 20) * 5) % 24)
      const left = a!.render(BLOCK)
      const right = b!.render(BLOCK)
      expect(left.length).toBe(2)
      for (let channel = 0; channel < left.length; channel++) {
        if (!sameBits(left[channel]!.subarray(0, BLOCK), right[channel]!.subarray(0, BLOCK))) expect.fail(`block ${block}, channel ${channel}`)
        for (let i = 0; i < BLOCK; i++) loudest = Math.max(loudest, Math.abs(left[channel]![i]!))
      }
    }
    expect(loudest).toBeGreaterThan(0.01)
  })

  it('an insert graph with state: equal, and a graph made from the clone processes bit for bit as one made from the plan', () => {
    const fx = noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'f', type: 'filter', params: { cutoff: 1200, resonance: 3 } },
        { id: 'd', type: 'delay', params: { time: 0.031, feedback: 0.6, mix: 0.5 } },
        { id: 'l', type: 'lfo', params: { rate: 3 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>f.in', 'f.out>d.in', 'd.out>out.in', 'l.out>f.param:cutoff@0.2'],
    )
    const plan = compileGraphPlan(fx, { sampleRate: SAMPLE_RATE }, 2, 2)
    const clone = structuredClone(plan)
    expect(clone).toEqual(plan)
    const [a, b] = [plan, clone].map((each) => new FxGraph(each, SAMPLE_RATE, new SampleBank(), 120, createNonFiniteCount()))
    let state = 7
    const noise = () => Float32Array.from({ length: BLOCK }, () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 31 - 1) * 0.5)
    for (let block = 0; block < 200; block++) {
      const input = [noise(), noise()]
      const left = a!.process(input, BLOCK).map((channel) => channel.slice(0, BLOCK))
      const right = b!.process(input, BLOCK)
      for (let channel = 0; channel < 2; channel++) if (!sameBits(left[channel]!, right[channel]!.subarray(0, BLOCK))) expect.fail(`block ${block}, channel ${channel}`)
    }
  })
})
