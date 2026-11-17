import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { probeOf } from '../probe'
import { requireNodeDefinition } from '../registry'
import type { VoiceState } from '../types'
import { voiceFacts } from '../voice-facts'

/*
 * The Note node alone (ADR-0007 rule 6): every output against the facts it is handed, the four that ramp across a block (and the
 * velocity) as a line from their start to their end, a constant where they did not change, and all zeros outside a voice.
 */

const RATE = 48000
const definition = requireNodeDefinition('note')
const ids = definition.outputs.map((port) => port.id)

/** One call of `frames` frames with `voice` (none: outside a voice); every output by id. */
const run = (voice: VoiceState | undefined, frames = 128, node = probeOf(definition, RATE)): Record<string, Float32Array> => {
  const outputs = ids.map(() => new Float32Array(frames))
  node.process({ frames, sampleRate: RATE, samples: new SampleBank(), ...(voice ? { voice } : {}) }, [], outputs)
  return Object.fromEntries(ids.map((id, at) => [id, outputs[at] as Float32Array]))
}

const constant = (value: number, frames = 128) => Array.from({ length: frames }, () => Math.fround(value))

describe('the Note node', () => {
  it('has the pitch first and every fact ADR-0007 names, the old ids kept', () => {
    expect(ids).toEqual(['pitch', 'note', 'gate', 'velocity', 'pressure', 'bend', 'slide', 'random', 'lane', 'age', 'frequency'])
    expect(definition.outputs.map((port) => port.carries)).toEqual(['pitch', 'pitch', 'gate', 'unipolar', 'unipolar', 'bipolar', 'unipolar', 'unipolar', 'bipolar', 'value', 'value'])
  })

  it('outputs each fact as it is handed: constants where a fact did not change in the block, age frame by frame', () => {
    const voice = voiceFacts({ note: 61, pitch: 61.5, gate: true, trigger: 1, velocity: 0.7, pressure: 0.4, bend: 0.25, slide: 0.6, random: 0.123, lane: -0.5, age: 0.25 })
    const node = probeOf(definition, RATE)
    run(voice, 128, node) // the first call sees a new trigger and dips the gate
    const out = run(voice, 128, node)
    expect(Array.from(out.pitch!)).toEqual(constant(61.5))
    expect(Array.from(out.note!)).toEqual(constant(61))
    expect(Array.from(out.gate!)).toEqual(constant(1))
    expect(Array.from(out.velocity!)).toEqual(constant(0.7))
    expect(Array.from(out.pressure!)).toEqual(constant(0.4))
    expect(Array.from(out.bend!)).toEqual(constant(0.25))
    expect(Array.from(out.slide!)).toEqual(constant(0.6))
    expect(Array.from(out.random!)).toEqual(constant(0.123))
    expect(Array.from(out.lane!)).toEqual(constant(-0.5))
    expect(Array.from(out.age!)).toEqual(Array.from({ length: 128 }, (_, i) => Math.fround(0.25 + i / RATE)))
    expect(Array.from(out.frequency!)).toEqual(constant(440 * 2 ** ((61.5 - 69) / 12)))
  })

  // Each ramp from where it started to its target over 128 frames, carried on from the frames played before the call: a call that
  // starts at frame 0, one that starts 100 frames in (the ramp arrives inside it and the rest is the target), and short ones.
  for (const [done, frames] of [[0, 128], [0, 100], [100, 128], [60, 7], [127, 7], [0, 1]] as const) {
    it(`ramps the pitch, bend, pressure, slide and velocity over 128 frames, ${done} of them played before a call of ${frames}`, () => {
      const voice = voiceFacts({
        pitch: 62, pitchFrom: 60, pitchDone: done, bend: -0.5, bendFrom: 0.5, bendDone: done, pressure: 0.9, pressureFrom: 0.1, pressureDone: done,
        slide: 0.2, slideFrom: 0.8, slideDone: done, velocity: 1, velocityFrom: 0.25, velocityDone: done, gate: true, trigger: 1,
      })
      const out = run(voice, frames)
      for (const [id, from, to] of [['pitch', 60, 62], ['bend', 0.5, -0.5], ['pressure', 0.1, 0.9], ['slide', 0.8, 0.2], ['velocity', 0.25, 1]] as const) {
        const line = Array.from({ length: frames }, (_, i) => {
          const k = done + i + 1
          return Math.fround(k >= 128 ? to : from + (to - from) * (k / 128))
        })
        expect(Array.from(out[id]!), id).toEqual(line)
      }
    })
  }

  it('a ramp that is done, or that starts where it ends, is its target throughout', () => {
    const out = run(voiceFacts({ pitch: 62, pitchFrom: 60, pitchDone: 128, bend: 0.3, bendFrom: 0.3, bendDone: 5, gate: true, trigger: 1 }), 64)
    expect(Array.from(out.pitch!)).toEqual(constant(62, 64))
    expect(Array.from(out.bend!)).toEqual(constant(0.3, 64))
  })

  it('writes the arrival frame as the target itself, where the line’s arithmetic would round to the next float32', () => {
    // `to` is halfway between two float32 values (0.75 and the one above it): `from + (to − from)` lands a double step above it and
    // rounds up, where the target itself rounds to 0.75.
    const to = 0.7500000298023224
    const from = -0.3050726115050758
    expect(Math.fround(from + (to - from) * 1)).not.toBe(Math.fround(to))
    const out = run(voiceFacts({ velocity: to, velocityFrom: from, velocityDone: 0, gate: true, trigger: 1 }), 128)
    expect(out.velocity![127]).toBe(Math.fround(to))
  })

  it('outside a voice every output is 0, the age and the gate included', () => {
    const out = run(undefined, 64)
    for (const id of ids) expect(Array.from(out[id]!), id).toEqual(constant(0, 64))
  })

  it('writes nothing into an output left out (a zero-length buffer), and the others as usual', () => {
    const node = probeOf(definition, RATE)
    const pitch = new Float32Array(16)
    const voice = voiceFacts({ pitch: 64, pitchFrom: 60, pitchDone: 0, gate: true, trigger: 1 })
    node.process({ frames: 16, sampleRate: RATE, samples: new SampleBank(), voice }, [], [pitch])
    expect(pitch[15]).toBe(60 + 4 * (16 / 128))
  })
})
