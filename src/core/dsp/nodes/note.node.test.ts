import { describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { probeOf } from '../probe'
import { requireNodeDefinition } from '../registry'
import type { DspNode, VoiceState } from '../types'
import { voiceFacts } from '../voice-facts'
import { defaultNodeSetup } from '../warm-creates'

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

  it('plays the pitch as the glided key’s ramp plus the offset’s own ramp (bend times range, plus detune), each from its own start (I4a decision 15)', () => {
    const out = run(voiceFacts({ pitch: 62, pitchFrom: 60, pitchDone: 100, offset: 1, offsetFrom: 0, offsetDone: 20, gate: true, trigger: 1 }), 64)
    const expected = Array.from({ length: 64 }, (_, i) => {
      const k = 100 + i + 1
      const o = 20 + i + 1
      const key = k >= 128 ? 62 : 60 + 2 * (k / 128)
      const offset = o >= 128 ? 1 : o / 128
      return Math.fround(key + offset)
    })
    expect(Array.from(out.pitch!)).toEqual(expected)
    // Both done: the sounding pitch's target, 62 and the offset of 1; the frequency is that pitch's.
    const still = run(voiceFacts({ pitch: 62, offset: 1, gate: true, trigger: 1 }), 8)
    expect(Array.from(still.pitch!)).toEqual(constant(63, 8))
    expect(Array.from(still.frequency!)).toEqual(constant(440 * 2 ** ((63 - 69) / 12), 8))
    // An offset at rest at 0: the glided key's ramp alone.
    const key = Array.from({ length: 8 }, (_, i) => Math.fround(60 + 2 * ((100 + i + 1) / 128)))
    expect(Array.from(run(voiceFacts({ pitch: 62, pitchFrom: 60, pitchDone: 100, gate: true, trigger: 1 }), 8).pitch!)).toEqual(key)
    // The glided key at rest and the offset moving: the key and the offset's ramp.
    const moving = run(voiceFacts({ pitch: 62, offset: 1, offsetFrom: 0, offsetDone: 20, gate: true, trigger: 1 }), 8)
    expect(Array.from(moving.pitch!)).toEqual(Array.from({ length: 8 }, (_, i) => Math.fround(62 + (20 + i + 1) / 128)))
  })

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

describe('the Note node by what something reads (`NodeIO.read`)', () => {
  const voice = voiceFacts({ note: 61, pitch: 61.5, gate: true, trigger: 1, velocity: 0.7, pressure: 0.4, bend: 0.25, slide: 0.6, random: 0.123, lane: -0.5, age: 0.25 })
  const context = (frames: number) => ({ frames, hop: 1, midBlock: false, sampleRate: RATE, tempo: 120, samples: new SampleBank(), voice })
  const UNWRITTEN = 77
  /** One call with the outputs in `read` read; every output, filled with `UNWRITTEN` before it. */
  const call = (node: DspNode, read: readonly string[], frames = 128): Record<string, Float32Array> => {
    const outputs = ids.map(() => [new Float32Array(128).fill(UNWRITTEN)])
    node.process(context(frames), { inputs: [], outputs, read: Uint8Array.from(ids, (id) => (read.includes(id) ? 1 : 0)) }, { values: new Float64Array(0), buffers: [], latched: new Uint16Array(0) })
    return Object.fromEntries(ids.map((id, at) => [id, outputs[at]![0] as Float32Array]))
  }
  const make = (): DspNode => definition.create(defaultNodeSetup(definition, RATE))

  it('writes every output when all are read, and for any set read, each alone included, those frames and no other output', () => {
    const all = call(make(), ids)
    for (const id of ids) expect(all[id]!.includes(UNWRITTEN), id).toBe(false)
    const sets = [...ids.map((id) => [id]), ['pitch', 'gate', 'velocity'], ids.filter((id) => id !== 'gate'), []]
    for (const frames of [128, 100]) {
      const full = call(make(), ids, frames)
      for (const read of sets) {
        const out = call(make(), read, frames)
        for (const id of ids) expect(Array.from(out[id]!), `${id} of ${read.join()}`).toEqual(read.includes(id) ? Array.from(full[id]!) : Array.from({ length: 128 }, () => UNWRITTEN))
      }
    }
  })

  it('an output read again after blocks in which it was not is written whole in its first block, its value unchanged since or not', () => {
    const node = make()
    const first = call(node, ids)
    call(node, ['pitch'])
    const again = call(node, ids)
    for (const id of ids.filter((each) => each !== 'gate')) expect(Array.from(again[id]!), id).toEqual(Array.from(first[id]!))
  })

  it('takes a new trigger whether the gate is read or not: the gate dips in the block it comes in, never in the block it gains a reader', () => {
    const node = make()
    call(node, ['pitch'])
    expect(Array.from(call(node, ['gate']).gate!)).toEqual(constant(1))
    expect(call(make(), ['gate']).gate![0]).toBe(0)
  })
})
