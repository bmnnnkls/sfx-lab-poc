import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { createNonFiniteCount } from './sanitize'
import { FADE_SECONDS } from './voice'
import { SPARE_VOICES } from './voice-pool'

/*
 * Stealing (ADR-0007 rule 4) on real voices: the 3 ms fade measured as a discontinuity, the cuts, the order, and the reset.
 */

const RATE = 48000
const BLOCK = 128
const FADE = Math.round(FADE_SECONDS * RATE)

const instrumentOf = (patch: Patch, voices: number) => instrumentFromPatch(patch, RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())

/** A sine at the note's frequency, its level the note's velocity: velocity 0.1 is −20 dBFS, and a note of velocity 0 is silent. */
const sinePatch = (): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'note.velocity>g.cv', 'g.out>out.in'],
  )

/** A sine through an envelope with a long release, so a released voice goes on sounding at its velocity's level. */
const envelopePatch = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.7, release: 2 } },
      { id: 'vel', type: 'gain' }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>vel.in', 'note.velocity>vel.cv', 'vel.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )

/** `envelopePatch` with a release of `release` seconds. */
const releasingPatch = (release: number): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.7, release } },
      { id: 'vel', type: 'gain' }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>vel.in', 'note.velocity>vel.cv', 'vel.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )

/** Renders `frames` in pieces of at most `piece` frames into `into` from `at`; returns the frame after. */
const renderInto = (instrument: Instrument, into: Float32Array, at: number, frames: number, piece = BLOCK): number => {
  for (let done = 0; done < frames; ) {
    const count = Math.min(piece, frames - done)
    into.set(instrument.render(count)[0]!.subarray(0, count), at + done)
    done += count
  }
  return at + frames
}

/** The largest second difference |x[i+1] − 2x[i] + x[i−1]| over frames `from` to `to`. */
const largestSecondDifference = (x: Float32Array, from: number, to: number): number => {
  let largest = 0
  for (let i = Math.max(1, from); i < Math.min(x.length - 1, to); i++) largest = Math.max(largest, Math.abs((x[i + 1] as number) - 2 * (x[i] as number) + (x[i - 1] as number)))
  return largest
}

const dbfs = (value: number): number => 20 * Math.log10(value)

describe('a steal fades the stolen voice out', () => {
  it('a one-voice instrument holding a 110 Hz sine at −20 dBFS, stolen by a note of velocity 0: no corner above −60 dBFS through the fade', () => {
    const results: number[] = []
    // Stolen at a block's edge and inside one (the engine splits a render at a note event), at several phases of the sine.
    for (const [before, piece] of [[20 * BLOCK, BLOCK], [20 * BLOCK + 37, BLOCK], [12345, 97], [24000 + 7, 7]] as const) {
      const instrument = instrumentOf(sinePatch(), 1)
      const out = new Float32Array(before + 4 * BLOCK)
      instrument.noteOn(45, 0.1) // 110 Hz
      let at = renderInto(instrument, out, 0, before, piece)
      instrument.noteOn(57, 0)
      at = renderInto(instrument, out, at, 4 * BLOCK, piece)
      // The window: a block of the held sine, the fade, and silence after it.
      const corner = largestSecondDifference(out, before - BLOCK, before + FADE + BLOCK)
      results.push(dbfs(corner))
      expect(dbfs(corner), `stolen after ${before} frames`).toBeLessThan(-60)
      // The fade is over after 3 ms: the new note is silent, the stolen voice gone.
      expect(out.subarray(before + FADE).every((value) => value === 0)).toBe(true)
      // And it did fade: halfway through, the stolen voice is about half as loud as the sine it was.
      expect(Math.abs(out[before + FADE / 2 - 1]!)).toBeLessThan(0.051)
      expect(instrument.activeVoiceCount).toBe(1)
    }
    // The held sine's own curvature is far below (0.1 · (2π · 110 / 48000)² ≈ −94 dBFS): what is measured is the ramp's corners.
    expect(Math.max(...results)).toBeGreaterThan(-70)
  })

  it('a steal within 3 ms of as many steals as there are spares, every spare fading, cuts the voice it steals: a step as loud as the sine', () => {
    const instrument = instrumentOf(sinePatch(), 1)
    const out = new Float32Array(30 * BLOCK)
    instrument.noteOn(57, 0.1)
    let at = renderInto(instrument, out, 0, 20 * BLOCK)
    // One steal per spare, all inside the first one's fade: each fades its victim (silent and 220 Hz sines in turn, the last a sine) in a
    // spare's place, so at the last every spare is fading.
    const gap = Math.floor(FADE / (SPARE_VOICES + 1))
    for (let steal = 0; steal < SPARE_VOICES; steal++) {
      instrument.noteOn(57, steal % 2 === 0 ? 0 : 0.1)
      at = renderInto(instrument, out, at, gap)
    }
    const cutAt = at
    instrument.noteOn(57, 0) // every spare fading: this note is cut, its voice reset and restarted silent in place
    expect(instrument.voiceNotes().map(({ slot, fading }) => [slot, fading])).toEqual([...Array.from({ length: SPARE_VOICES }, (_, slot) => [slot, true]), [SPARE_VOICES, false]])
    renderInto(instrument, out, at, 8 * BLOCK)
    // The cut voice was at about 0.07 (28 frames into a 220 Hz sine at 0.1): the step's corner is near −23 dBFS, where a fade's is near −63.
    expect(dbfs(largestSecondDifference(out, cutAt - 2, cutAt + 2))).toBeGreaterThan(-26)
    expect(out.subarray(cutAt + 2 * FADE).every((value) => value === 0)).toBe(true)
  })

  it('a victim that never rendered a frame is cut in place without a spare: a chord on too few voices', () => {
    const instrument = instrumentOf(sinePatch(), 1)
    instrument.noteOn(60, 0.1)
    instrument.noteOn(64, 0.1) // 60 never sounded
    expect(instrument.voiceNotes()).toEqual([{ slot: 0, pitch: 64, number: 1, fading: false, released: false }])
    instrument.render(BLOCK)
    instrument.noteOn(67, 0.1) // every spare still free: 64 fades in its place, 67 starts in the first spare
    expect(instrument.voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading])).toEqual([[0, 64, true], [1, 67, false]])
  })
})

describe('the steal order on real voices', () => {
  it('a quieter released voice goes before an older louder one', () => {
    const instrument = instrumentOf(envelopePatch(), 3)
    instrument.noteOn(60, 1)
    instrument.noteOn(64, 0.2)
    instrument.noteOn(67, 1)
    for (let block = 0; block < 20; block++) instrument.render(BLOCK)
    instrument.noteOff(60)
    instrument.noteOff(64)
    for (let block = 0; block < 4; block++) instrument.render(BLOCK)
    instrument.noteOn(72, 1)
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([64])
  })

  it('a quieter released voice goes first whatever the last render before the note-on was: its level is a block’s peak, not one frame’s', () => {
    // Two released sines 12 dB apart (velocities 1 and 0.25); an instrument splits its block at its own note events and a host may render
    // one frame, so the render just before the stealing note can be a frame long, where the louder voice may sit near a zero crossing.
    let cases = 0
    for (const short of [1, 4, 16]) {
      for (let phase = 0; phase < 2 * BLOCK; phase += 3) {
        const instrument = instrumentOf(envelopePatch(), 2)
        instrument.noteOn(60, 1)
        instrument.noteOn(64, 0.25)
        for (let block = 0; block < 10; block++) instrument.render(BLOCK)
        instrument.noteOff(60)
        instrument.noteOff(64)
        for (let left = 3 * BLOCK + phase; left > 0; left -= Math.min(BLOCK, left)) instrument.render(Math.min(BLOCK, left))
        instrument.render(short)
        instrument.noteOn(72, 1)
        expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch), `${short} frames, phase ${phase}`).toEqual([64])
        cases++
      }
    }
    expect(cases).toBe(3 * Math.ceil((2 * BLOCK) / 3))
  })

  it('a voice released a moment ago keeps the peak of its last block held: staggered note-offs after a 1-frame render', () => {
    // 60 is 12 dB quieter than 64. The render just before a release can be a frame long (the engine splits at every note event), and
    // one frame of the louder voice near a zero crossing must not make it the quietest.
    let cases = 0
    for (const staggered of [true, false]) {
      for (let phase = 0; phase < 2 * BLOCK; phase++) {
        const instrument = instrumentOf(envelopePatch(), 2)
        instrument.noteOn(60, 0.25)
        instrument.noteOn(64, 1)
        for (let left = 10 * BLOCK + phase; left > 0; left -= Math.min(BLOCK, left)) instrument.render(Math.min(BLOCK, left))
        if (staggered) {
          instrument.noteOff(60)
          instrument.render(1)
          instrument.noteOff(64)
        } else {
          instrument.render(1)
          instrument.noteOff(60)
          instrument.noteOff(64)
        }
        instrument.noteOn(72, 1)
        expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch), `${staggered ? 'staggered' : 'together'}, phase ${phase}`).toEqual([60])
        cases++
      }
    }
    expect(cases).toBe(4 * BLOCK)
  })

  it('a released voice’s level follows its decay: the window turns over every block, so a long-released voice is measured as it is now', () => {
    const instrument = instrumentOf(releasingPatch(1), 2)
    instrument.noteOn(60, 1)
    instrument.noteOn(64, 0.1)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOff(60)
    for (let block = 0; block < 300; block++) instrument.render(BLOCK) // 0.8 s of a 1 s release: 60 has decayed far below 64
    instrument.noteOff(64)
    for (let block = 0; block < 3; block++) instrument.render(BLOCK)
    instrument.noteOn(72, 1)
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([60])
  })

  it('a voice never carries an old note’s level: a mono restart starts the level again, as a reset does', () => {
    // Mono: a loud note, released and still ringing, then a quiet note in the same voice. In poly again, a louder note beside it;
    // both released, a steal takes the quiet one, measured on its own note, not on the loud tail before it.
    const instrument = instrumentOf(envelopePatch(), 2)
    instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
    instrument.noteOn(60, 1)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOff(60)
    for (let block = 0; block < 3; block++) instrument.render(BLOCK)
    instrument.noteOn(62, 0.05) // the mono voice starts again, quiet
    const pool = (instrument as unknown as { voices: ReadonlyArray<{ readonly active: boolean; readonly level: Float64Array }> }).voices
    // The restart clears the level: nothing of the loud note's tail is left in it.
    expect(pool.filter((voice) => voice.active).map((voice) => Array.from(voice.level))).toEqual([[0, 0, 0]])
    // Its velocity ramps from the loud note's over its first 128 frames (a mono retrigger): two blocks later its level is its own.
    for (let block = 0; block < 2; block++) instrument.render(BLOCK)
    instrument.render(32)
    instrument.setVoiceSettings({ mode: 'poly', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
    instrument.noteOn(64, 0.5)
    instrument.render(32)
    instrument.noteOff(62)
    instrument.noteOff(64)
    instrument.noteOn(67, 1)
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([62])
    // A stolen voice comes back from its fade reset: its level is 0 until its next note renders.
    for (let block = 0; block < 4; block++) instrument.render(BLOCK)
    const spares = pool.filter((voice) => !voice.active)
    expect(spares.length).toBeGreaterThan(0)
    for (const spare of spares) expect(Array.from(spare.level)).toEqual([0, 0, 0])
  })

  it('the level a steal compares includes the window still being gathered: a voice that has just grown loud is measured so', () => {
    // 57 starts loud 100 frames before the releases: those frames are only in the window being gathered, not yet in a whole one.
    const instrument = instrumentOf(sinePatch(), 2)
    instrument.noteOn(45, 0.1)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOn(57, 1)
    instrument.render(100)
    instrument.noteOff(45)
    instrument.noteOff(57)
    instrument.noteOn(60, 1)
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([45])
  })

  it('a released voice ends on the silence of its own renders, not on the steal’s window: 50 ms of silence from the release on', () => {
    // A sine gated by the note: silent from the first frame after the release. Renders of 100 frames, so the steal's window (whole at
    // 128 frames) straddles the release and still holds the held frames' peak for a while; the end must not wait for it.
    const gated = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'note.gate>g.cv', 'g.out>out.in'],
    )
    const PIECE = 100
    const silent = Math.round(0.05 * RATE) // 2400 frames: the voice's SILENT_SECONDS
    for (const held of [10, 11, 13]) {
      const instrument = instrumentOf(gated, 1)
      instrument.noteOn(57, 1)
      for (let piece = 0; piece < held; piece++) instrument.render(PIECE)
      instrument.noteOff(57)
      let frames = 0
      while (instrument.activeVoiceCount > 0 && frames < 10 * silent) {
        instrument.render(PIECE)
        frames += PIECE
      }
      // Freed by the render that completes 2400 silent frames: the 24th of 100.
      expect(frames, `${held} pieces held`).toBe(Math.ceil(silent / PIECE) * PIECE)
    }
  })

  it('a voice released a moment ago, not rendered since, is measured on its last block held', () => {
    const instrument = instrumentOf(envelopePatch(), 2)
    instrument.noteOn(60, 1)
    instrument.noteOn(64, 0.25)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOff(60)
    instrument.noteOff(64)
    instrument.noteOn(72, 1) // neither has rendered since its release: the louder 60 is kept
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([64])
  })

  it('of the held voices, the oldest but the lowest and the highest notes', () => {
    const instrument = instrumentOf(envelopePatch(), 4)
    for (const pitch of [48, 84, 60, 67]) {
      instrument.noteOn(pitch, 1)
      instrument.render(BLOCK)
    }
    instrument.noteOn(72, 1)
    expect(instrument.voiceNotes().filter(({ fading }) => fading).map(({ pitch }) => pitch)).toEqual([60])
  })
})

describe('a stolen voice starts from reset()', () => {
  it('a note in a spare whose last note was stolen and faded sounds as a new instrument’s first note, bit for bit', () => {
    const instrument = instrumentOf(envelopePatch(), 1)
    instrument.noteOn(60, 1)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOn(64, 1) // 60 fades in slot 0, then is reset and becomes a spare
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    instrument.noteOn(67, 0.7) // 64 fades in slot 1; 67 starts in slot 0, the first spare, reset
    expect(instrument.voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading])).toEqual([[0, 67, false], [1, 64, true]])
    const stolen = new Float32Array(6 * BLOCK)
    renderInto(instrument, stolen, 0, stolen.length)

    const fresh = instrumentOf(envelopePatch(), 1)
    fresh.noteOn(67, 0.7)
    const alone = new Float32Array(6 * BLOCK)
    renderInto(fresh, alone, 0, alone.length)
    // Past 64's fade, the output is 67 alone: its oscillator from phase 0 and its envelope from 0, as in a new voice.
    expect(Array.from(stolen.subarray(2 * BLOCK))).toEqual(Array.from(alone.subarray(2 * BLOCK)))
  })

  it('a cut voice restarts reset in place', () => {
    const instrument = instrumentOf(envelopePatch(), 1)
    instrument.noteOn(60, 1)
    for (let block = 0; block < 10; block++) instrument.render(BLOCK)
    // One steal per spare inside the first fade: 60, then each stealer but the last, fade out in the spares.
    const gap = Math.floor(FADE / (SPARE_VOICES + 1))
    for (let steal = 0; steal < SPARE_VOICES; steal++) {
      instrument.noteOn(62 + steal, 1)
      instrument.render(gap)
    }
    instrument.noteOn(67, 0.7) // every spare fading: the last stealer's voice (the last spare) is cut, reset, and plays 67
    expect(instrument.voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading]).at(-1)).toEqual([SPARE_VOICES, 67, false])
    expect(instrument.voiceNotes().filter(({ fading }) => fading)).toHaveLength(SPARE_VOICES)
    const cut = new Float32Array(6 * BLOCK)
    renderInto(instrument, cut, 0, cut.length)
    const fresh = instrumentOf(envelopePatch(), 1)
    fresh.noteOn(67, 0.7)
    const alone = new Float32Array(6 * BLOCK)
    renderInto(fresh, alone, 0, alone.length)
    expect(Array.from(cut.subarray(2 * BLOCK))).toEqual(Array.from(alone.subarray(2 * BLOCK)))
  })
})
