import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { GATE, LANE, PITCH, RANDOM, balanceGains, lanePhase, noteRandom } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument, type InstrumentVoices } from './instrument'
import { LANE_GAIN_MS, laneLevels, lanePositions } from './lanes'
import { createNonFiniteCount } from './sanitize'
import { FADE_SECONDS } from './voice'

/*
 * Unison as lanes inside a voice (ADR-0007 rule 3; I3b step 6, decisions 1, 6, 8 and 13): the positions and detunes, the levels and
 * `blend`, the sum and the width with `spread`, the lanes' seeds and phases, and that one note-on, release and steal covers them all.
 */

const RATE = 48000
const BLOCK = 128

const unison = (lanes: number, detune = 0, spread = 0, blend = 1): InstrumentVoices['unison'] => ({ lanes, detune, spread, blend })
const instrumentOf = (patch: Patch, count: number, lanes = unison(1)) =>
  instrumentFromPatch(patch, RATE, { count, unison: lanes }, new SampleBank(), undefined, undefined, createNonFiniteCount())

/** Noise straight out, no envelope: `same` makes every voice and lane the same noise, `differ` each its own. */
const noisePatch = (voices: 'differ' | 'same'): Patch =>
  noteGraphFrom([{ id: 'noise', type: 'noise', params: { level: 0.5, voices: voices === 'same' ? 1 : 0 } }, { id: 'out', type: 'output' }], ['noise.out>out.in'])

/** A saw on the Note's pitch, through a gain the Note's gate opens: each lane its own phase and detune, silent once released. */
const sawPatch = (): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'g', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'note.gate>g.cv', 'g.out>out.in'],
  )

/** A Note output straight out: each lane's own value of it. */
const factPatch = (port: string): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], [`note.${port}>out.in`])

/** `blocks` blocks of every channel of the instrument's output, one after the other per channel. */
const play = (instrument: Instrument, blocks: number): Float32Array[] => {
  const out = instrument.output.map(() => new Float32Array(blocks * BLOCK))
  for (let block = 0; block < blocks; block++) {
    const channels = instrument.render(BLOCK)
    channels.forEach((channel, c) => (out[c] as Float32Array).set(channel.subarray(0, BLOCK), block * BLOCK))
  }
  return out
}

const same = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

describe('lane positions, detunes and levels', () => {
  it('spreads the lanes evenly over −1 to 1, ordered from the centre outwards, the first right of it for an even count', () => {
    const expected: Record<number, number[]> = {
      1: [0],
      2: [1, -1],
      3: [0, 1, -1],
      4: [1 / 3, -1 / 3, 1, -1],
      5: [0, 0.5, -0.5, 1, -1],
      6: [0.2, -0.2, 0.6, -0.6, 1, -1],
      7: [0, 1 / 3, -1 / 3, 2 / 3, -2 / 3, 1, -1],
      8: [1 / 7, -1 / 7, 3 / 7, -3 / 7, 5 / 7, -5 / 7, 1, -1],
    }
    for (let lanes = 1; lanes <= 8; lanes++) {
      const positions = [...lanePositions(lanes)]
      expect(positions.length).toBe(lanes)
      positions.forEach((position, lane) => expect(position, `${lanes} lanes, lane ${lane}`).toBeCloseTo(expected[lanes]![lane]!, 14))
      // Every place from −1 to 1 once.
      expect([...positions].sort((a, b) => a - b).map((p) => p.toFixed(12))).toEqual(
        Array.from({ length: lanes }, (_, k) => (lanes === 1 ? 0 : -1 + (2 * k) / (lanes - 1)).toFixed(12)),
      )
    }
  })

  it('gives each lane its position as its `lane` fact and position × detune cents on its pitch, for 1 to 8 lanes', () => {
    for (let lanes = 1; lanes <= 8; lanes++) {
      const instrument = instrumentOf(sawPatch(), 2, unison(lanes, 30))
      instrument.noteOn(60)
      play(instrument, 1)
      const facts = instrument.laneFacts(0)
      expect(facts.length).toBe(lanes)
      const positions = lanePositions(lanes)
      facts.forEach((lane, index) => {
        expect(lane[LANE], `${lanes} lanes, lane ${index}`).toBe(positions[index])
        expect(lane[PITCH], `${lanes} lanes, lane ${index}`).toBeCloseTo(60 + (positions[index]! * 30) / 100, 12)
      })
      // The centre lane is undetuned, bit for bit.
      if (lanes % 2 === 1) expect(facts[0]![PITCH]).toBe(60)
    }
  })

  it('weighs the centre lane, or the centre pair, 1 and the others by `blend`, power-normalized', () => {
    for (let lanes = 1; lanes <= 8; lanes++) {
      for (const blend of [0, 0.3, 1]) {
        const levels = [...laneLevels(lanes, blend)]
        expect(levels.reduce((sum, level) => sum + level * level, 0), `${lanes} lanes at ${blend}`).toBeCloseTo(1, 14)
        const centre = lanes % 2 === 1 ? 1 : Math.min(2, lanes)
        levels.forEach((level, lane) => expect(level / levels[0]!).toBeCloseTo(lane < centre ? 1 : blend, 14))
      }
      // `blend` 1 is ADR-0007's 1/√N.
      for (const level of laneLevels(lanes, 1)) expect(level).toBeCloseTo(1 / Math.sqrt(lanes), 15)
    }
  })
})

describe('the sum of the lanes', () => {
  it('one lane is the voice as it was: no sum of its own, its stage handed on', () => {
    const one = play(instrumentOf(sawPatch(), 4), 0)
    expect(one.length).toBe(1)
    const a = instrumentOf(sawPatch(), 4)
    const b = instrumentFromPatch(sawPatch(), RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())
    for (const instrument of [a, b]) instrument.noteOn(57)
    expect(same(play(a, 8)[0]!, play(b, 8)[0]!)).toBe(true)
  })

  it('N lanes at detune 0, spread 0 and equal phases are √N times one lane', () => {
    const one = instrumentOf(noisePatch('same'), 2)
    one.noteOn(60)
    const reference = play(one, 6)[0]!
    for (let lanes = 2; lanes <= 8; lanes++) {
      const instrument = instrumentOf(noisePatch('same'), 2, unison(lanes, 0, 0))
      instrument.noteOn(60)
      const out = play(instrument, 6)
      expect(out.length, `${lanes} lanes`).toBe(1)
      let worst = 0
      out[0]!.forEach((value, i) => (worst = Math.max(worst, Math.abs(value - Math.sqrt(lanes) * reference[i]!))))
      // Each lane added as a float32, N roundings of a value under 0.5 · √N.
      expect(worst, `${lanes} lanes`).toBeLessThan(lanes * 2 ** -23)
      expect(Math.max(...reference.map(Math.abs))).toBeGreaterThan(0.3)
    }
  })

  it('`blend` 0 is the centre lane alone: an odd count is one lane bit for bit, its other lanes silent however detuned', () => {
    const one = instrumentOf(sawPatch(), 2)
    one.noteOn(60)
    const reference = play(one, 10)[0]!
    for (const lanes of [3, 5, 7]) {
      const instrument = instrumentOf(sawPatch(), 2, unison(lanes, 50, 0, 0))
      instrument.noteOn(60)
      expect(same(play(instrument, 10)[0]!, reference), `${lanes} lanes`).toBe(true)
    }
    // An even count's centre is a pair, each at 1/√2: two lanes of the same noise are √2 times one, whatever the blend.
    const noise = instrumentOf(noisePatch('same'), 2)
    noise.noteOn(60)
    const single = play(noise, 4)[0]!
    for (const lanes of [2, 4]) {
      const pair = instrumentOf(noisePatch('same'), 2, unison(lanes, 0, 0, 0))
      pair.noteOn(60)
      play(pair, 4)[0]!.forEach((value, i) => expect(Math.abs(value - Math.SQRT2 * single[i]!)).toBeLessThan(4 * 2 ** -23))
    }
  })

  it('keeps a mono patch one channel at `spread` 0, and makes it two above 0, each lane at its `balanceGains`', () => {
    expect(instrumentOf(noisePatch('same'), 2, unison(4, 20, 0)).output.length).toBe(1)
    const one = instrumentOf(noisePatch('same'), 2)
    one.noteOn(60)
    const reference = play(one, 4)[0]!
    for (const [lanes, spread, blend] of [[3, 0.5, 1], [4, 0.8, 0.6], [8, 0.3, 1]] as const) {
      const instrument = instrumentOf(noisePatch('same'), 2, unison(lanes, 0, spread, blend))
      expect(instrument.output.length).toBe(2)
      instrument.noteOn(60)
      const [left, right] = play(instrument, 4)
      // The same noise in every lane: each channel is the noise times the sum of the lanes' gains on that side.
      const levels = laneLevels(lanes, blend)
      const pair = new Float64Array(2)
      let towardsLeft = 0
      let towardsRight = 0
      lanePositions(lanes).forEach((position, lane) => {
        balanceGains(position * spread, pair)
        towardsLeft += levels[lane]! * pair[0]!
        towardsRight += levels[lane]! * pair[1]!
      })
      reference.forEach((value, i) => {
        expect(Math.abs(left![i]! - towardsLeft * value)).toBeLessThan(lanes * 2 ** -22)
        expect(Math.abs(right![i]! - towardsRight * value)).toBeLessThan(lanes * 2 ** -22)
      })
    }
  })

  it('sits a hard-spread pair on its own channels', () => {
    // Each lane's position as its sound: the left lane is −1, the right one 1.
    const instrument = instrumentOf(factPatch('lane'), 2, unison(2, 0, 1))
    instrument.noteOn(60)
    const [left, right] = play(instrument, 2)
    for (let i = 0; i < 2 * BLOCK; i++) {
      expect(left![i]).toBeCloseTo(-1, 6)
      expect(right![i]).toBeCloseTo(1, 6)
    }
  })

  it('widens a shared node behind a spread unison to the voice sum’s two channels, and a mono one keeps it one', () => {
    const shared = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }, { id: 'delay', type: 'delay', params: { time: 0.01, mix: 0 } }],
      ['note.lane>delay.in', 'delay.out>out.in'],
    )
    expect(instrumentOf(shared, 2, unison(2, 0, 0)).output.length).toBe(1)
    const spread = instrumentOf(shared, 2, unison(2, 0, 1))
    expect(spread.output.length).toBe(2)
    spread.noteOn(60)
    const [left, right] = play(spread, 2)
    expect(left![BLOCK]).toBeCloseTo(-1, 6)
    expect(right![BLOCK]).toBeCloseTo(1, 6)
  })

  it('ramps the gains over 10 ms when the blend is set on the running instrument, and a detune reaches each lane’s pitch', () => {
    // The gate in every lane: the sum is the sum of the levels.
    const instrument = instrumentOf(factPatch('gate'), 2, unison(3, 0, 0, 1))
    instrument.noteOn(60)
    play(instrument, 2)
    const before = instrument.output[0]![BLOCK - 1]!
    expect(before).toBeCloseTo(Math.sqrt(3), 6)
    instrument.setVoiceSettings({ mode: 'poly', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' }, unison: unison(3, 40, 0, 0) })
    const ramp = play(instrument, 5)[0]!
    const frames = Math.round((LANE_GAIN_MS * RATE) / 1000)
    for (let k = 1; k <= frames; k++) expect(ramp[k - 1]!, `frame ${k}`).toBeCloseTo(Math.sqrt(3) + ((1 - Math.sqrt(3)) * k) / frames, 5)
    for (let i = frames; i < ramp.length; i++) expect(ramp[i]).toBe(1)
    const facts = instrument.laneFacts(0)
    const positions = lanePositions(3)
    facts.forEach((lane, index) => expect(lane[PITCH]).toBeCloseTo(60 + (positions[index]! * 40) / 100, 12))
  })
})

describe('a unison set on the running instrument', () => {
  const RAMP = Math.round((LANE_GAIN_MS * RATE) / 1000)
  const settingsOf = (lanes: number, detune: number, spread: number, blend: number) => ({
    mode: 'poly' as const, priority: 'last' as const, glide: { mode: 'off' as const, time: 0, unit: 'seconds' as const }, unison: unison(lanes, detune, spread, blend),
  })
  /** Decision 1's levels written out: the centre lane (or pair) 1, the others `blend`, over the root of the squares' sum. */
  const decisionLevels = (lanes: number, blend: number): number[] => {
    const centre = lanes % 2 === 1 ? 1 : 2
    const weights = Array.from({ length: lanes }, (_, lane) => (lane < centre ? 1 : blend))
    const norm = Math.sqrt(weights.reduce((sum, weight) => sum + weight * weight, 0))
    return weights.map((weight) => weight / norm)
  }
  /** The gate in every lane, so each channel is the sum of the lanes' gains on that side. */
  const sides = (levels: readonly number[], positions: Float64Array, spread: number): [number, number] => {
    const pair = new Float64Array(2)
    let left = 0
    let right = 0
    positions.forEach((position, lane) => {
      balanceGains(position * spread, pair)
      left += levels[lane]! * pair[0]!
      right += levels[lane]! * pair[1]!
    })
    return [left, right]
  }

  it('places the lanes at the new spread on `balanceGains` when the spread alone is set', () => {
    const instrument = instrumentOf(factPatch('gate'), 2, unison(3, 20, 0.5, 0.7))
    instrument.noteOn(60)
    play(instrument, 2)
    instrument.setVoiceSettings(settingsOf(3, 20, 0.9, 0.7))
    const [left, right] = play(instrument, 6)
    const [towardsLeft, towardsRight] = sides(decisionLevels(3, 0.7), lanePositions(3), 0.9)
    const [before] = sides(decisionLevels(3, 0.7), lanePositions(3), 0.5)
    expect(Math.abs(towardsLeft - before)).toBeGreaterThan(0.05)
    expect(left![6 * BLOCK - 1]).toBeCloseTo(towardsLeft, 6)
    expect(right![6 * BLOCK - 1]).toBeCloseTo(towardsRight, 6)
  })

  it('weighs the lanes by decision 1 at the new blend when the blend alone is set', () => {
    const instrument = instrumentOf(factPatch('gate'), 2, unison(5, 20, 0.6, 1))
    instrument.noteOn(60)
    play(instrument, 2)
    instrument.setVoiceSettings(settingsOf(5, 20, 0.6, 0.3))
    const [left, right] = play(instrument, 6)
    const [towardsLeft, towardsRight] = sides(decisionLevels(5, 0.3), lanePositions(5), 0.6)
    expect(left![6 * BLOCK - 1]).toBeCloseTo(towardsLeft, 6)
    expect(right![6 * BLOCK - 1]).toBeCloseTo(towardsRight, 6)
    // And the shared formula is decision 1's.
    laneLevels(5, 0.3).forEach((level, lane) => expect(level).toBeCloseTo(decisionLevels(5, 0.3)[lane]!, 15))
  })

  it('starts a second set made while the gains still ramp from where they are, without a step', () => {
    const instrument = instrumentOf(factPatch('gate'), 2, unison(3, 0, 0, 1))
    instrument.noteOn(60)
    play(instrument, 2)
    const sum = (blend: number): number => decisionLevels(3, blend).reduce((total, level) => total + level, 0)
    instrument.setVoiceSettings(settingsOf(3, 0, 0, 0))
    const first = play(instrument, 2)[0]!
    // 256 frames into the 480 of the first ramp.
    const where = first[2 * BLOCK - 1]!
    expect(where).toBeCloseTo(sum(1) + ((sum(0) - sum(1)) * 2 * BLOCK) / RAMP, 5)
    instrument.setVoiceSettings(settingsOf(3, 0, 0, 0.5))
    const second = play(instrument, 5)[0]!
    // Frame k of the new ramp is k / RAMP of the way from where the first one was to the new sum: no step at the set.
    for (let k = 1; k <= RAMP; k++) expect(second[k - 1]!, `frame ${k}`).toBeCloseTo(where + ((sum(0.5) - where) * k) / RAMP, 5)
    expect(Math.abs(second[0]! - where)).toBeLessThan(Math.abs(sum(0.5) - where) / RAMP + 1e-5)
    expect(second[5 * BLOCK - 1]).toBeCloseTo(sum(0.5), 6)
  })
})

describe('the lanes’ seeds and phases', () => {
  it('starts each lane’s oscillators at its own time offset, its fixed draw times 50 ms (0 for lane 0), the same in two builds', () => {
    const draws = Array.from({ length: 8 }, (_, lane) => lanePhase(lane))
    expect(draws[0]).toBe(0)
    expect(new Set(draws).size).toBe(8)
    for (const draw of draws) expect(draw >= 0 && draw < 1).toBe(true)
    // A Lo-fi saw's first frame is 2 · phase − 1 (no correction, no delay), the phase the frequency times the lane's offset
    // (I5 step 5, X22): each lane's own, read through a hard-spread pair's two channels.
    const saw = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1, lofi: 1 } }, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>out.in'])
    const build = () => {
      const instrument = instrumentOf(saw, 2, unison(2, 0, 1))
      instrument.noteOn(60)
      return play(instrument, 4)
    }
    const [first, second] = [build(), build()]
    expect(same(first[0]!, second[0]!) && same(first[1]!, second[1]!)).toBe(true)
    const start = (lane: number): number => {
      const turns = 440 * 2 ** ((60 - 69) / 12) * lanePhase(lane) * 0.05
      return turns - Math.floor(turns)
    }
    // Lane 0 is right of centre in a pair, lane 1 left; the level 1/√2 and the balance's √2 at a hard side make 1.
    expect(first[1]![0]).toBeCloseTo(2 * start(0) - 1, 5)
    expect(first[0]![0]).toBeCloseTo(2 * start(1) - 1, 5)
    expect(start(1)).not.toBeCloseTo(lanePhase(1), 2)
  })

  it('draws each lane’s noise from its own salt, lane 0 the slot’s', () => {
    const one = instrumentOf(noisePatch('differ'), 2)
    one.noteOn(60)
    const single = play(one, 2)[0]!
    // At blend 0 only lane 0 sounds: its noise is the voice's own, as without unison.
    const centre = instrumentOf(noisePatch('differ'), 2, unison(3, 0, 0, 0))
    centre.noteOn(60)
    expect(same(play(centre, 2)[0]!, single)).toBe(true)
    // At blend 1 the three are different noise: their sum is not √3 times one.
    const three = instrumentOf(noisePatch('differ'), 2, unison(3, 0, 0, 1))
    three.noteOn(60)
    const sum = play(three, 2)[0]!
    expect(sum.some((value, i) => Math.abs(value - Math.sqrt(3) * single[i]!) > 0.01)).toBe(true)
  })

  it('gives each lane a `random` value from the note’s number and the lane, identical with 8 and with 32 voices, though the notes land on other voices', () => {
    /** Each note's lanes' random values as its first block shows them, and the slot the note took. */
    const play16 = (count: number) => {
      const instrument = instrumentOf(sawPatch(), count, unison(4, 10))
      const values: number[][] = []
      const slots: number[] = []
      for (let n = 0; n < 16; n++) {
        instrument.noteOn(48 + ((n * 5) % 24), 1)
        play(instrument, 1)
        const sounding = instrument.voiceNotes().find(({ number, fading }) => number === n && !fading)
        slots.push(sounding?.slot ?? -1)
        values.push(sounding ? instrument.laneFacts(sounding.slot).map((facts) => facts[RANDOM]!) : [])
      }
      return { values, slots }
    }
    const eight = play16(8)
    const many = play16(32)
    expect(eight.values).toEqual(many.values)
    expect(eight.values).toEqual(Array.from({ length: 16 }, (_, n) => Array.from({ length: 4 }, (_, lane) => noteRandom(n, lane))))
    // The allocation differs (8 voices steal from the ninth note on), so a value drawn from the slot would differ too.
    expect(eight.slots).not.toEqual(many.slots)
    for (const lanes of eight.values) expect(new Set(lanes).size).toBe(4)
  })
})

describe('one note-on, release and steal covers every lane', () => {
  it('releases every lane: each gate falls, and the voice ends once its sum is silent', () => {
    const instrument = instrumentOf(sawPatch(), 2, unison(5, 20, 0.5))
    instrument.noteOn(60)
    play(instrument, 4)
    expect(instrument.laneFacts(0).every((facts) => facts[GATE] === 1)).toBe(true)
    instrument.noteOff(60)
    const after = play(instrument, 2)
    expect(instrument.laneFacts(0).every((facts) => facts[GATE] === 0)).toBe(true)
    // The gate closes the gain in every lane at once: nothing of any lane sounds after the release's first block.
    for (const channel of after) for (let i = BLOCK; i < 2 * BLOCK; i++) expect(channel[i]).toBe(0)
    play(instrument, Math.ceil((0.06 * RATE) / BLOCK))
    expect(instrument.activeVoiceCount).toBe(0)
  })

  it('a steal fades the whole voice and resets every lane: the voice restarts where it was built', () => {
    const fade = Math.round(FADE_SECONDS * RATE)
    // One voice, three lanes of their own noise (`differ`): a lane not reset would go on with its sequence where it was.
    const instrument = instrumentOf(noisePatch('differ'), 1, unison(3, 0, 0, 1))
    instrument.noteOn(60)
    const first = play(instrument, 4)[0]!
    // B steals A, which fades in slot 0 and is reset, then is a spare; C steals B and starts in slot 0, reset.
    instrument.noteOn(62)
    play(instrument, 4)
    expect(instrument.voiceNotes().map(({ slot }) => slot)).toEqual([1])
    instrument.noteOn(64)
    expect(instrument.voiceNotes().find(({ fading }) => !fading)?.slot).toBe(0)
    const third = play(instrument, 4)[0]!
    expect(fade).toBeLessThan(2 * BLOCK)
    // After B's fade, C alone: frame for frame A's sound from the same point of its note.
    expect(same(third.subarray(2 * BLOCK), first.subarray(2 * BLOCK))).toBe(true)
  })
})
