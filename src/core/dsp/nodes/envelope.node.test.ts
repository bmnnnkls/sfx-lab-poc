import { afterAll, describe, expect, it } from 'vitest'
import { SampleBank } from '../../sample'
import { MAX_BLOCK_FRAMES } from '../block'
import { type NodeProbe, probeOf } from '../probe'
import { createRng } from '../random'
import { requireNodeDefinition } from '../registry'
import type { VoiceState } from '../types'
import { NO_VOICE, RAMP_FRAMES, voiceFacts } from '../voice-facts'

/*
 * The envelope of I5 step 7 (the plan's Design, decisions 18 to 20): DAHDSR, a curve per moving segment, a loop and a velocity
 * amount. Its defaults are the envelope before I5 bit for bit (`Before` below is that node's arithmetic, both paths); block mode
 * is bit for bit with the full render with every new setting in play; each segment ends on its target at its time; a retrigger
 * in every stage starts from the level it finds; the loop cycles and releases; velocity scales from the voice's fact; a curve
 * under a buffer gives what the same curve set gives.
 */

const RATE = 48000
const definition = requireNodeDefinition('envelope')
const samples = new SampleBank()
const index = (id: string): number => definition.params.findIndex((spec) => spec.id === id)

/** Printed with `ENVELOPE_TABLE=1`: the figures the step's report quotes. */
const table: string[] = []
afterAll(() => {
  if (process.env.ENVELOPE_TABLE) console.log(table.join('\n'))
})

/**
 * The envelope before I5 step 7 (`envelope.node.ts` at 5216f57), its arithmetic as it was: the steps at the block's start from the
 * values held, per frame from the lanes under a buffer, and the same stage machine. Values held inside their ranges as `HeldParams`
 * holds them.
 */
class Before {
  private stage = 0
  private level = 0
  private gateWasOn = false

  process(frames: number, gate: Float32Array, values: Record<string, number>, buffers: Record<string, Float32Array | undefined>, out: Float32Array): void {
    const hold = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
    const lane = (id: string, min: number, max: number, i: number) => hold(buffers[id] !== undefined ? (buffers[id] as Float32Array)[i] as number : (values[id] as number), min, max)
    const varying = Object.values(buffers).some((buffer) => buffer !== undefined)
    let attackStep = 1 / (hold(values.attack as number, 0.001, 4) * RATE)
    let decayStep = (1 - hold(values.sustain as number, 0, 1)) / (hold(values.decay as number, 0.001, 4) * RATE)
    let releaseStep = 1 / (hold(values.release as number, 0.001, 6) * RATE)
    let sustain = hold(values.sustain as number, 0, 1)
    for (let i = 0; i < frames; i++) {
      if (varying) {
        attackStep = 1 / (lane('attack', 0.001, 4, i) * RATE)
        decayStep = (1 - lane('sustain', 0, 1, i)) / (lane('decay', 0.001, 4, i) * RATE)
        releaseStep = 1 / (lane('release', 0.001, 6, i) * RATE)
        sustain = lane('sustain', 0, 1, i)
      }
      const gateOn = (gate[i] as number) > 0.5
      if (gateOn && !this.gateWasOn) this.stage = 1
      if (!gateOn && this.gateWasOn) this.stage = 4
      this.gateWasOn = gateOn
      if (this.stage === 1) {
        this.level += attackStep
        if (this.level >= 1) {
          this.level = 1
          this.stage = 2
        }
      } else if (this.stage === 2) {
        this.level -= decayStep
        if (this.level <= sustain) {
          this.level = sustain
          this.stage = 3
        }
      } else if (this.stage === 3) this.level = sustain
      else if (this.stage === 4) {
        this.level -= releaseStep
        if (this.level <= 0) {
          this.level = 0
          this.stage = 0
        }
      }
      out[i] = this.level
    }
  }
}

/** Puts `buffer` (or none) on parameter `id` of the probe for its next call. */
const setBuffer = (probe: NodeProbe, id: string, buffer: Float32Array | null): void => {
  ;(probe.frame.buffers as Array<Float32Array | null>)[index(id)] = buffer
}

/** A render of `gate` in blocks of `block`, the parameters in `values` set once, in a voice when `voice` is given. */
const render = (gate: Float32Array, values: Record<string, number>, block = 128, voice?: Readonly<VoiceState>): Float32Array => {
  const probe = probeOf(definition, RATE)
  for (const [id, value] of Object.entries(values)) probe.set(id, value)
  const out = new Float32Array(gate.length)
  for (let at = 0; at < gate.length; at += block) {
    const frames = Math.min(block, gate.length - at)
    probe.process({ frames, sampleRate: RATE, samples, ...(voice === undefined ? {} : { voice }) }, [gate.subarray(at, at + frames)], [out.subarray(at, at + frames)])
  }
  return out
}

/** A gate high from `from` to `to` (exclusive) in `frames` frames, low elsewhere. */
const gateOf = (frames: number, ...spans: ReadonlyArray<readonly [number, number]>): Float32Array => {
  const gate = new Float32Array(frames)
  for (const [from, to] of spans) gate.fill(1, from, to)
  return gate
}

const dbfs = (value: number): number => 20 * Math.log10(value)

describe('the envelope (I5 step 7)', () => {
  it('has the Design’s parameters, in its order, ids and ranges, the four of before as they were', () => {
    // `active` is the registry's, appended after the definition's own (ADR-0008 rule 1).
    expect(definition.params.filter((spec) => spec.id !== 'active').map((spec) => [spec.id, spec.min, spec.max, spec.default])).toEqual([
      ['delay', 0, 4, 0],
      ['attack', 0.001, 4, 0.01],
      ['hold', 0, 4, 0],
      ['decay', 0.001, 4, 0.15],
      ['sustain', 0, 1, 0.6],
      ['release', 0.001, 6, 0.25],
      ['attackCurve', -1, 1, 0],
      ['decayCurve', -1, 1, 0],
      ['releaseCurve', -1, 1, 0],
      ['loop', 0, 1, 0],
      ['velocity', 0, 1, 0],
    ])
    expect(definition.params[index('loop')]?.options).toEqual(['off', 'on'])
    expect(definition.inputs.map((port) => port.id)).toEqual(['gate'])
    expect(definition.outputs.map((port) => port.id)).toEqual(['out'])
    expect(definition.blockMode).toBe(true)
  })

  it('with the new settings at their defaults is the envelope before I5 bit for bit, at random settings, gates and block lengths, with and without buffers', () => {
    const draw = createRng(77).next
    let compared = 0
    for (let run = 0; run < 40; run++) {
      const probe = probeOf(definition, RATE)
      const before = new Before()
      const values: Record<string, number> = { attack: 0.01, decay: 0.15, sustain: 0.6, release: 0.25 }
      const out = new Float32Array(MAX_BLOCK_FRAMES)
      const expected = new Float32Array(MAX_BLOCK_FRAMES)
      const gate = new Float32Array(MAX_BLOCK_FRAMES)
      let held = 0
      for (let b = 0; b < 400; b++) {
        const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
        // Settings now and then, some past the range's ends; times short enough that every stage comes round.
        if (draw() < 0.1) {
          values.attack = draw() < 0.05 ? -1 : 0.0005 + draw() * 0.02
          values.decay = 0.0005 + draw() * 0.03
          values.sustain = draw() < 0.05 ? 1.5 : draw()
          values.release = 0.0005 + draw() * 0.03
          for (const id of ['attack', 'decay', 'sustain', 'release']) probe.set(id, values[id] as number)
        }
        for (let i = 0; i < frames; i++) {
          if (draw() < 1 / 900) held = 1 - held
          gate[i] = held
        }
        // A block in four under buffers: a ramp on one or more of the four, as the executor hands them.
        const buffers: Record<string, Float32Array | undefined> = {}
        if (draw() < 0.25) {
          for (const [id, min, max] of [['attack', 0.001, 0.02], ['decay', 0.001, 0.03], ['sustain', 0, 1], ['release', 0.001, 0.03]] as const) {
            if (draw() < 0.5) continue
            const from = min + draw() * (max - min)
            const to = min + draw() * (max - min)
            const buffer = Float32Array.from({ length: frames }, (_, i) => from + ((to - from) * (i + 1)) / frames)
            buffers[id] = buffer
            setBuffer(probe, id, buffer)
          }
        }
        probe.process({ frames, sampleRate: RATE, samples }, [gate.subarray(0, frames)], [out.subarray(0, frames)])
        before.process(frames, gate, values, buffers, expected)
        for (const id of Object.keys(buffers)) {
          values[id] = (buffers[id] as Float32Array)[frames - 1] as number
          probe.set(id, values[id] as number)
          setBuffer(probe, id, null)
        }
        for (let i = 0; i < frames; i++) expect(out[i], `run ${run} block ${b} frame ${i}`).toBe(expected[i])
        compared += frames
      }
    }
    expect(compared).toBeGreaterThan(1_000_000)
  }, 60_000)

  describe('each segment ends on its target at its time, within one frame', () => {
    for (const curve of [-1, 0, 1]) {
      it(`at curve ${curve}`, () => {
        // Frame i holds the level after the step of frame i. A segment's end is read where the next one starts, since a curved
        // segment's last frames round to its target in a float32 output: the attack's where a straight decay first falls (hold 0),
        // the hold's as that start moved, the decay's where a straight attack rises again (the loop), the release's where it is 0.
        const attack = 0.01
        const hold = 0.002
        const decay = 0.02
        const sustain = 0.25
        const release = 0.03
        const frames = 6000
        const gate = gateOf(frames, [0, 4000])
        const firstBelow = (out: Float32Array) => out.findIndex((value, i) => i > 0 && value < 1 && out[i - 1] === 1)
        const attacked = render(gate, { attack, decay, sustain, release, attackCurve: curve })
        const held = render(gate, { attack, hold, decay, sustain, release, attackCurve: curve })
        // The decay's first step lands at frame N_attack (+ N_hold): the attack's last at N_attack − 1.
        const attackEnd = firstBelow(attacked)
        const holdEnd = firstBelow(held)
        expect(attacked[attackEnd - 1], 'the attack ends on 1').toBe(1)
        expect(Math.abs(attackEnd - attack * RATE), 'attack').toBeLessThanOrEqual(1)
        expect(Math.abs(holdEnd - attackEnd - hold * RATE), 'hold').toBeLessThanOrEqual(1)
        // The decay at the curve, looping into a straight attack: its last frame is the trough before the rise.
        const looped = render(gate, { attack, decay, sustain, release, decayCurve: curve, loop: 1 })
        // Where it starts: where a straight decay after the same straight attack first falls (a decay below 0 rounds to 1 at first).
        const decayStart = firstBelow(render(gate, { attack, decay, sustain, release, loop: 1 }))
        const decayEnd = looped.findIndex((value, i) => i > decayStart && (looped[i + 1] as number) > value)
        expect(looped[decayEnd], 'the decay ends on the sustain').toBe(Math.fround(sustain))
        expect(Math.abs(decayEnd + 1 - decayStart - decay * RATE), 'decay').toBeLessThanOrEqual(1)
        // The release from 1 (sustain 1, its whole way) at the curve.
        const second = render(gateOf(frames, [0, 2000]), { attack, sustain: 1, release, releaseCurve: curve })
        expect(second[1999]).toBe(1)
        const releaseEnd = second.findIndex((value, i) => i >= 2000 && value === 0)
        expect(Math.abs(releaseEnd + 1 - 2000 - release * RATE), 'release').toBeLessThanOrEqual(1)
        // Each segment moves one way only and stays between its ends.
        for (let i = 1; i < attackEnd; i++) expect(attacked[i]).toBeGreaterThanOrEqual(attacked[i - 1] as number)
        for (let i = decayStart; i <= decayEnd; i++) expect(looped[i]).toBeLessThanOrEqual(looped[i - 1] as number)
        for (let i = 2001; i <= releaseEnd; i++) expect(second[i]).toBeLessThanOrEqual(second[i - 1] as number)
        for (const out of [attacked, held, looped, second]) {
          expect(Math.min(...out)).toBeGreaterThanOrEqual(0)
          expect(Math.max(...out)).toBeLessThanOrEqual(1)
        }
        // The shape: at ±1 about 99% of the way after a fifth of the time (above 0), or 1% after four fifths (below 0); half at 0.
        const fifth = attacked[Math.round((attack * RATE) / 5) - 1] as number
        const fourFifths = attacked[Math.round((4 * attack * RATE) / 5) - 1] as number
        if (curve === 1) expect(fifth).toBeCloseTo(0.99, 3)
        if (curve === -1) expect(fourFifths).toBeCloseTo(0.01, 3)
        if (curve === 0) expect(attacked[Math.round((attack * RATE) / 2) - 1]).toBeCloseTo(0.5, 6)
        table.push(`curve ${String(curve).padStart(2)}: attack ${attackEnd} frames of ${attack * RATE}, hold ${holdEnd - attackEnd} of ${hold * RATE}, decay ${decayEnd + 1 - decayStart} of ${decay * RATE}, release ${releaseEnd + 1 - 2000} of ${release * RATE}; a fifth in ${fifth.toFixed(5)}, four fifths ${fourFifths.toFixed(5)}`)
      })
    }

    it('from a level inside its way, a segment goes on along its own shape at its own rate (the straight line: the same slope)', () => {
      for (const curve of [-1, -0.3, 0, 0.3, 1]) {
        // The release from 1 and from the sustain 0.5 at the same curve: from 0.5 it follows the same line from where that line is 0.5.
        const whole = render(gateOf(9000, [0, 2000]), { attack: 0.001, sustain: 1, release: 0.1, releaseCurve: curve })
        const half = render(gateOf(9000, [0, 2000]), { attack: 0.001, decay: 0.001, sustain: 0.5, release: 0.1, releaseCurve: curve })
        const at = whole.findIndex((value, i) => i >= 2000 && value <= 0.5)
        const end = whole.findIndex((value, i) => i >= 2000 && value === 0)
        const halfEnd = half.findIndex((value, i) => i >= 2000 && value === 0)
        expect(Math.abs(halfEnd - 2000 - (end - at)), `curve ${curve}`).toBeLessThanOrEqual(2)
      }
    })
  })

  it('a retrigger in every stage starts from the level it finds: on a 1 kHz carrier the largest step is under −60 dBFS', () => {
    // A retrigger as a voice makes one: the gate low for one frame. Segments of a second, so a shape's own steepest frame at ±1 (about
    // 23 / 48000 of the way) is under the bound too; the delay and the hold at 0.3 s. A retrigger starts the delay, through which the
    // release runs on: the step is the release's, from the level found.
    const base = { delay: 0.3, attack: 1, hold: 0.3, decay: 1, sustain: 0.4, release: 1 }
    const carrier = (i: number) => Math.sin((2 * Math.PI * 1000 * i) / RATE)
    const results: string[] = []
    let largest = 0
    for (const curve of [-1, 0, 1]) {
      for (const loop of [0, 1]) {
        // Where the first note is at each retrigger, from its start at frame 0 (a delay of 0.3 s first), its gate falling at 4.4 s:
        // a dip of one frame while it is held; in the release 10 ms after the fall; in a delay that a rise 5 ms into the release
        // started, 10 ms on (the release running on through it); and in silence.
        const fall = Math.round(4.4 * RATE)
        const ms = RATE / 1000
        // At ±1 a segment is mostly at one of its ends, so it is retriggered at its middle too, where its level is halfway (its
        // steepest part at +1, its slow part just past at −1): `ln 2 / λ` of its time in at +1, `1 − ln 2 / λ` at −1. The attack
        // starts at 0.3 s and the decay at 1.6 s; the release from 1 starts at a fall in the hold, at 1.45 s.
        const lambda = 5 * Math.log(100)
        const mid = curve === 1 ? Math.LN2 / lambda : 1 - Math.LN2 / lambda
        const holdFall = Math.round(1.45 * RATE)
        const middles: ReadonlyArray<readonly [string, number, number]> =
          curve === 0 ? [] : [['attack at its middle', 0.3 + mid, 0.5], ['decay at its middle', 1.6 + mid, 0.7], ['release from 1 at its middle', 1.45 + mid, 0.5]]
        const stages: ReadonlyArray<readonly [string, number]> = [
          ['delay', 0.15], ['attack', 0.8], ['hold', 1.45], ['decay', 2.1], [loop === 1 ? 'loop' : 'sustain', 3.4], ['release', 4.41], ['delay in a release', 4.415], ['idle', 6.5],
          ...middles.map(([stage, seconds]) => [stage, seconds] as const),
        ]
        for (const [stage, seconds] of stages) {
          const at = Math.round(seconds * RATE)
          const frames = at + RATE
          const spans: Array<readonly [number, number]> =
            stage === 'release' || stage === 'idle'
              ? [[0, fall], [at, frames]]
              : stage === 'delay in a release'
                ? [[0, fall], [fall + 5 * ms, at - 1], [at, frames]]
                : stage === 'release from 1 at its middle'
                  ? [[0, holdFall], [at, frames]]
                  : [[0, at - 1], [at, frames]]
          const out = render(gateOf(frames, ...spans), { ...base, attackCurve: curve, decayCurve: curve, releaseCurve: curve, loop })
          let step = 0
          for (let i = at - 2; i < at + 256; i++) step = Math.max(step, Math.abs(((out[i] as number) - (out[i - 1] as number)) * carrier(i)))
          largest = Math.max(largest, step)
          results.push(`curve ${curve} loop ${loop} ${stage}: level ${(out[at - 2] as number).toFixed(4)}, step ${dbfs(step).toFixed(1)} dBFS`)
          expect(dbfs(step), `curve ${curve}, loop ${loop}, retriggered in the ${stage}`).toBeLessThan(-60)
          // The middles are where they mean to be: the level found halfway along the segment's way.
          const middle = middles.find(([name]) => name === stage)
          if (middle !== undefined) expect(out[at - 2] as number, `curve ${curve}, loop ${loop}, ${stage}`).toBeCloseTo(middle[2], 2)
        }
      }
    }
    table.push(`retrigger: largest step ${dbfs(largest).toFixed(1)} dBFS`, ...results)
  })

  it('a loop cycles attack, hold and decay while the gate is held, from the sustain level, and releases from where it is at the fall', () => {
    const attack = 0.004
    const hold = 0.001
    const decay = 0.006
    const sustain = 0.3
    const release = 0.01
    const fall = 9000
    const out = render(gateOf(12000, [0, fall]), { delay: 0.002, attack, hold, decay, sustain, release, loop: 1 })
    // Peaks at 1, troughs at the sustain: a cycle is the attack from the sustain (0.7 of its time), the hold and the decay.
    const peaks: number[] = []
    const troughs: number[] = []
    for (let i = 1; i < fall; i++) {
      if (out[i] === 1 && out[i - 1] !== 1) peaks.push(i)
      if (out[i] === Math.fround(sustain) && out[i - 1] !== Math.fround(sustain)) troughs.push(i)
    }
    const cycle = ((1 - sustain) * attack + hold + decay) * RATE
    expect(peaks.length).toBeGreaterThanOrEqual(Math.floor((fall - (0.002 + attack + hold + decay) * RATE) / cycle))
    for (let n = 2; n < peaks.length; n++) expect(Math.abs((peaks[n] as number) - (peaks[n - 1] as number) - cycle), `cycle ${n}`).toBeLessThanOrEqual(2)
    expect(troughs.length).toBeGreaterThanOrEqual(peaks.length - 1)
    // Never under the sustain while it cycles, and the delay only once, at the start.
    expect(Math.min(...out.subarray(peaks[0] as number, fall))).toBeGreaterThanOrEqual(Math.fround(sustain))
    expect(out.subarray(0, 0.002 * RATE).every((value) => value === 0)).toBe(true)
    // The fall: from the level it is at, down to 0, never up again.
    const before = out[fall - 1] as number
    expect(Math.abs((out[fall] as number) - before)).toBeLessThanOrEqual(1 / (release * RATE) + 1e-7)
    for (let i = fall + 1; i < 12000; i++) expect(out[i]).toBeLessThanOrEqual(out[i - 1] as number)
    expect(out[11999]).toBe(0)
    // Off: the same settings sustain.
    const plain = render(gateOf(12000, [0, fall]), { delay: 0.002, attack, hold, decay, sustain, release })
    expect(plain.subarray(0.02 * RATE, fall).every((value) => value === Math.fround(sustain))).toBe(true)
  })

  it('velocity 1 at a note of velocity 0.5 gives half the level; at 0 it is whole; outside a voice the level is whole', () => {
    const gate = gateOf(20000, [0, 12000])
    const values = { attack: 0.005, hold: 0.01, decay: 0.05, sustain: 0.5, release: 0.05, decayCurve: 0.5 }
    const whole = render(gate, values, 128, voiceFacts({ frequency: 440, velocity: 0.5, gate: true }))
    const half = render(gate, { ...values, velocity: 1 }, 128, voiceFacts({ frequency: 440, velocity: 0.5, gate: true }))
    const quarter = render(gate, { ...values, velocity: 0.5 }, 128, voiceFacts({ frequency: 440, velocity: 0.5, gate: true }))
    for (let i = 0; i < gate.length; i++) {
      expect(half[i], `frame ${i}`).toBe((whole[i] as number) / 2)
      // 0.75 of the level, rounded once to float32 (the whole render's frame is itself rounded): within a float32 step.
      expect(Math.abs((quarter[i] as number) - (whole[i] as number) * 0.75), `frame ${i}`).toBeLessThanOrEqual(2 ** -24)
    }
    expect(Math.max(...whole)).toBe(1)
    expect(Math.max(...half)).toBe(0.5)
    // Outside a voice: no voice, or the facts of none (`NO_VOICE`, as a tool evaluating a patch passes them).
    expect(render(gate, { ...values, velocity: 1 })).toEqual(whole)
    expect(render(gate, { ...values, velocity: 1 }, 128, NO_VOICE)).toEqual(whole)
  })

  it('follows the velocity fact along its ramp, so a mono retrigger’s new velocity glides and does not step', () => {
    // The sustain held at 1 while the voice's velocity goes from 0.2 to 1 over its ramp, the ramp's block rendered in two pieces
    // (32 frames, then 96 carrying on from them), as an instrument splits a block at a note event.
    const probe = probeOf(definition, RATE)
    for (const [id, value] of Object.entries({ attack: 0.001, sustain: 1, velocity: 1 })) probe.set(id, value)
    const gate = new Float32Array(MAX_BLOCK_FRAMES).fill(1)
    const out = new Float32Array(4 * MAX_BLOCK_FRAMES)
    const steady = voiceFacts({ frequency: 440, velocity: 0.2, gate: true })
    for (let b = 0; b < 2; b++) probe.process({ frames: 128, sampleRate: RATE, samples, voice: steady }, [gate], [out.subarray(128 * b, 128 * b + 128)])
    for (const [at, frames, done] of [[256, 32, 0], [288, 96, 32], [384, 128, 128]] as const) {
      const voice = voiceFacts({ frequency: 440, velocity: 1, velocityFrom: 0.2, velocityDone: done, gate: true })
      probe.process({ frames, sampleRate: RATE, samples, voice }, [gate.subarray(0, frames)], [out.subarray(at, at + frames)])
    }
    expect(out[255]).toBeCloseTo(0.2, 6)
    expect(out[383]).toBe(1)
    expect(out[511]).toBe(1)
    let largest = 0
    for (let i = 256; i < 512; i++) largest = Math.max(largest, Math.abs((out[i] as number) - (out[i - 1] as number)))
    expect(largest).toBeLessThanOrEqual(0.8 / RAMP_FRAMES + 1e-6)
  })

  it('a curve under a buffer gives what the same curve set gives, within 1e-4, through every stage (and a time under a buffer at a set curve)', () => {
    const gate = gateOf(24000, [100, 9000], [9001, 16000])
    let largest = 0
    for (const [curve, buffered] of [[0.3, 'attackCurve'], [-0.7, 'decayCurve'], [1, 'releaseCurve'], [-0.45, 'attack'], [0.85, 'release'], [0.6, 'sustain']] as const) {
      const values: Record<string, number> = { delay: 0.01, attack: 0.03, hold: 0.01, decay: 0.05, sustain: 0.4, release: 0.08, attackCurve: curve, decayCurve: curve, releaseCurve: curve }
      // The set value is what the buffer holds, a float32.
      for (const id of Object.keys(values)) values[id] = Math.fround(values[id] as number)
      const set = render(gate, values)
      const probe = probeOf(definition, RATE)
      for (const [id, value] of Object.entries(values)) probe.set(id, value)
      const out = new Float32Array(gate.length)
      for (let at = 0; at < gate.length; at += 128) {
        setBuffer(probe, buffered, new Float32Array(128).fill(values[buffered] as number))
        probe.process({ frames: 128, sampleRate: RATE, samples }, [gate.subarray(at, at + 128)], [out.subarray(at, at + 128)])
        setBuffer(probe, buffered, null)
      }
      let difference = 0
      for (let i = 0; i < gate.length; i++) difference = Math.max(difference, Math.abs((out[i] as number) - (set[i] as number)))
      largest = Math.max(largest, difference)
      expect(difference, buffered).toBeLessThanOrEqual(1e-4)
      table.push(`under a buffer: ${buffered} (curves ${curve}) ${difference.toExponential(2)} from the same set`)
    }
    table.push(`under a buffer: largest ${largest.toExponential(2)}`)
  })

  it('under a buffer that holds still, curves, delay, hold and loop included, is bit for bit what the same values set give, at random gates and blocks of 1 to 128', () => {
    // The path under a buffer (`processVarying`) against the plain one (`process`): a constant buffer on one parameter at a time,
    // each the value set (a float32), in a voice whose velocity holds.
    const SETTINGS: ReadonlyArray<Record<string, number>> = [
      { delay: 0.003, attack: 0.004, hold: 0.002, decay: 0.01, sustain: 0.4, release: 0.006, attackCurve: 1, decayCurve: -1, releaseCurve: 0.5, velocity: 0.7 },
      { delay: 0, attack: 0.006, hold: 0.003, decay: 0.008, sustain: 0.2, release: 0.009, attackCurve: -0.6, decayCurve: 0.8, releaseCurve: -1, loop: 1, velocity: 1 },
      { delay: 0.002, attack: 0.003, hold: 0, decay: 0.012, sustain: 0.7, release: 0.005, loop: 1, velocity: 0.3 },
      { delay: 0.004, attack: 0.002, hold: 0.001, decay: 0.006, sustain: 0.5, release: 0.004, attackCurve: 0.25, decayCurve: 0, releaseCurve: 1, loop: 1, velocity: 0 },
    ]
    const voice = voiceFacts({ frequency: 440, velocity: 0.6, gate: true })
    let compared = 0
    for (const [s, settings] of SETTINGS.entries()) {
      for (const buffered of ['delay', 'hold', 'attack', 'velocity', 'attackCurve']) {
        const values = Object.fromEntries(Object.entries(settings).map(([id, value]) => [id, Math.fround(value)]))
        const plain = probeOf(definition, RATE)
        const under = probeOf(definition, RATE)
        for (const probe of [plain, under]) for (const [id, value] of Object.entries(values)) probe.set(id, value)
        const constant = new Float32Array(MAX_BLOCK_FRAMES).fill(values[buffered] ?? (definition.params[index(buffered)]?.default as number))
        const draw = createRng(31 + s).next
        const gate = new Float32Array(MAX_BLOCK_FRAMES)
        const expected = new Float32Array(MAX_BLOCK_FRAMES)
        const out = new Float32Array(MAX_BLOCK_FRAMES)
        let held = 0
        for (let b = 0; b < 1500; b++) {
          const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
          for (let i = 0; i < frames; i++) {
            if (draw() < 1 / 400) held = 1 - held
            gate[i] = held
          }
          plain.process({ frames, sampleRate: RATE, samples, voice }, [gate.subarray(0, frames)], [expected.subarray(0, frames)])
          setBuffer(under, buffered, constant.subarray(0, frames))
          under.process({ frames, sampleRate: RATE, samples, voice }, [gate.subarray(0, frames)], [out.subarray(0, frames)])
          setBuffer(under, buffered, null)
          for (let i = 0; i < frames; i++) if (out[i] !== expected[i]) expect(out[i], `setting ${s}, ${buffered}, block ${b}, frame ${i}`).toBe(expected[i])
          compared += frames
        }
      }
    }
    expect(compared).toBeGreaterThan(1_000_000)
  })

  it('plain blocks after buffered ones keep the right constants as the curves switch between 0 and curved: bit for bit a render of plain blocks only', () => {
    // A straight segment under a buffer takes no derive and leaves `segments` and `seen` as they were; a plain block after it must
    // still find each segment's constants for the curves set now. Half the blocks under a constant `attack` buffer, the curves set
    // again now and then among 0 and curved values, the loop on in every other run.
    const draw = createRng(5).next
    const voice = voiceFacts({ frequency: 440, velocity: 0.6, gate: true })
    const attack = Math.fround(0.004)
    const constant = new Float32Array(MAX_BLOCK_FRAMES).fill(attack)
    let compared = 0
    let buffered = 0
    for (let run = 0; run < 20; run++) {
      const plain = probeOf(definition, RATE)
      const mixed = probeOf(definition, RATE)
      const values = { delay: 0.002, attack, hold: 0.001, decay: 0.008, sustain: 0.4, release: 0.006, velocity: 0.5, loop: run % 2 }
      for (const probe of [plain, mixed]) for (const [id, value] of Object.entries(values)) probe.set(id, Math.fround(value))
      const gate = new Float32Array(MAX_BLOCK_FRAMES)
      const expected = new Float32Array(MAX_BLOCK_FRAMES)
      const out = new Float32Array(MAX_BLOCK_FRAMES)
      let held = 0
      for (let b = 0; b < 2000; b++) {
        if (draw() < 0.05) {
          for (const id of ['attackCurve', 'decayCurve', 'releaseCurve']) {
            const curve = Math.fround([0, 0, 1, -1, 0.5, -0.3][Math.floor(draw() * 6)] as number)
            plain.set(id, curve)
            mixed.set(id, curve)
          }
        }
        const frames = 1 + Math.floor(draw() * MAX_BLOCK_FRAMES)
        for (let i = 0; i < frames; i++) {
          if (draw() < 1 / 300) held = 1 - held
          gate[i] = held
        }
        plain.process({ frames, sampleRate: RATE, samples, voice }, [gate.subarray(0, frames)], [expected.subarray(0, frames)])
        const under = draw() < 0.5
        if (under) {
          buffered++
          setBuffer(mixed, 'attack', constant.subarray(0, frames))
        }
        mixed.process({ frames, sampleRate: RATE, samples, voice }, [gate.subarray(0, frames)], [out.subarray(0, frames)])
        setBuffer(mixed, 'attack', null)
        for (let i = 0; i < frames; i++) if (out[i] !== expected[i]) expect(out[i], `run ${run}, block ${b} (${under ? 'buffered' : 'plain'}), frame ${i}`).toBe(expected[i])
        compared += frames
      }
    }
    expect(buffered).toBeGreaterThan(15_000)
    expect(compared).toBeGreaterThan(2_000_000)
  })

  it('a curve moving under a buffer moves the shape smoothly: no frame steps further than the segment’s steepest', () => {
    // The decay's curve swept from −1 to 1 over a long decay: the level keeps falling and stays between its ends.
    const probe = probeOf(definition, RATE)
    for (const [id, value] of Object.entries({ attack: 0.001, decay: 2, sustain: 0.1, release: 0.1 })) probe.set(id, value)
    const blocks = Math.ceil((2.1 * RATE) / 128)
    const out = new Float32Array(blocks * 128)
    const gate = new Float32Array(128).fill(1)
    for (let b = 0; b < blocks; b++) {
      const curve = Float32Array.from({ length: 128 }, (_, i) => -1 + (2 * (b * 128 + i + 1)) / (blocks * 128))
      setBuffer(probe, 'decayCurve', curve)
      probe.process({ frames: 128, sampleRate: RATE, samples }, [gate], [out.subarray(b * 128, b * 128 + 128)])
      setBuffer(probe, 'decayCurve', null)
      probe.set('decayCurve', curve[127] as number)
    }
    for (let i = 100; i < out.length; i++) expect(out[i], `frame ${i}`).toBeLessThanOrEqual(out[i - 1] as number)
    expect(Math.min(...out.subarray(100))).toBeGreaterThanOrEqual(Math.fround(0.1))
  })
})

/*
 * Block mode at the node, as `block-mode.test.ts` checks the envelope with its gate held per block, here with every new setting in
 * play: one frame for the block is the full render's last frame bit for bit, at blocks of 128, 100, 7 and of mixed lengths, through
 * every stage, in a voice whose velocity ramps now and then.
 */
describe('the envelope in block mode, curves, delay, hold, loop and velocity included', () => {
  const LENGTHS: ReadonlyArray<readonly [string, readonly number[]]> = [
    ['128', [128]],
    ['100', [100]],
    ['7', [7]],
    ['mixed', [128, 100, 7, 1, 64, 33, 128, 2, 127]],
  ]
  const SETTINGS: ReadonlyArray<Record<string, number>> = [
    { delay: 0.003, attack: 0.004, hold: 0.002, decay: 0.01, sustain: 0.4, release: 0.006, attackCurve: 1, decayCurve: -1, releaseCurve: 0.5 },
    { delay: 0, attack: 0.006, hold: 0.003, decay: 0.008, sustain: 0.2, release: 0.009, attackCurve: -0.6, decayCurve: 0.8, releaseCurve: -1, loop: 1 },
    { delay: 0.002, attack: 0.003, hold: 0, decay: 0.012, sustain: 0.7, release: 0.005, loop: 1, velocity: 0.8 },
    // Curves and velocity together, the fact ramping now and then as above.
    { delay: 0.001, attack: 0.005, hold: 0.002, decay: 0.009, sustain: 0.5, release: 0.007, attackCurve: -1, decayCurve: 1, releaseCurve: -0.4, velocity: 1 },
  ]
  for (const [name, lengths] of LENGTHS) {
    it(`bit for bit at blocks of ${name}`, () => {
      const stages = new Set<string>()
      let largest = 0
      for (const [s, settings] of SETTINGS.entries()) {
        const full = probeOf(definition, 44100)
        const block = probeOf(definition, 44100)
        for (const probe of [full, block]) for (const [id, value] of Object.entries(settings)) probe.set(id, value)
        const draw = createRng(11 + s).next
        const gate = new Float32Array(MAX_BLOCK_FRAMES)
        const lastGate = new Float32Array(1)
        const out = new Float32Array(MAX_BLOCK_FRAMES)
        const lastOut = new Float32Array(1)
        let held = 0
        let velocity = 0.6
        let done = RAMP_FRAMES
        let from = velocity
        let before = 0
        for (let b = 0; b < 3000; b++) {
          const frames = lengths[b % lengths.length] as number
          if (draw() < frames / 1500) held = 1 - held
          // Now and then a new velocity, on its ramp from where it is, as a mono retrigger has it.
          if (draw() < 0.01) {
            from = done >= RAMP_FRAMES ? velocity : from + ((velocity - from) * done) / RAMP_FRAMES
            velocity = draw()
            done = 0
          }
          const voice = voiceFacts({ frequency: 440, velocity, velocityFrom: from, velocityDone: done, gate: held === 1 })
          gate.fill(held)
          lastGate[0] = held
          full.process({ frames, sampleRate: 44100, samples, voice }, [gate], [out])
          block.process({ frames: 1, hop: frames, sampleRate: 44100, samples, voice }, [lastGate], [lastOut])
          done = Math.min(RAMP_FRAMES, done + frames)
          const after = out[frames - 1] as number
          stages.add(held === 1 ? (after === before ? 'flat' : after > before ? 'rising' : 'falling') : after > 0 ? 'releasing' : 'idle')
          before = after
          largest = Math.max(largest, Math.abs(after - (lastOut[0] as number)))
        }
      }
      table.push(`block mode ${name.padStart(5)}: largest difference ${largest}`)
      expect(largest, name).toBe(0)
      expect([...stages].sort(), name).toEqual(['falling', 'flat', 'idle', 'releasing', 'rising'])
    })
  }
})
