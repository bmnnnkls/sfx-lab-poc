import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { createNonFiniteCount } from './sanitize'
import type { PoolSettings } from './voice-pool'

/*
 * Mono, legato and glide (ADR-0007 rules 1 and 2) on real voices, read through the Note node: its gate, velocity and frequency wired
 * to the output (one voice), or its frequency into an indicator (the newest voice's, `readouts`).
 */

const RATE = 48000
const BLOCK = 128

const instrumentOf = (patch: Patch, voices: number, settings: Partial<Omit<PoolSettings, 'glide'>> & { glide?: Partial<PoolSettings['glide']> } = {}) => {
  const instrument = instrumentFromPatch(patch, RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
  instrument.setVoiceSettings({
    mode: settings.mode ?? 'poly',
    priority: settings.priority ?? 'last',
    glide: { mode: 'off', time: 0.1, unit: 'seconds', ...settings.glide },
  })
  return instrument
}

const factPatch = (fact: 'gate' | 'velocity' | 'frequency'): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], [`note.${fact}>out.in`])
const shownPatch = (): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'show', type: 'display' }], ['note.frequency>show.in'])

const block = (instrument: Instrument, frames = BLOCK): Float32Array => instrument.render(frames)[0]!.slice(0, frames)
const hz = (pitch: number) => Math.fround(440 * 2 ** ((pitch - 69) / 12))
const pitchOf = (frequency: number) => 69 + 12 * Math.log2(frequency / 440)
/** The newest voice's pitch at the end of the next block. */
const shownPitch = (instrument: Instrument): number => {
  instrument.render(BLOCK)
  return pitchOf(instrument.readouts().show!)
}

describe('mono and legato', () => {
  it('mono starts the voice again on a change of note: the gate dips for a frame; legato does not', () => {
    for (const mode of ['mono', 'legato'] as const) {
      const instrument = instrumentOf(factPatch('gate'), 4, { mode })
      instrument.noteOn(60, 1)
      expect(block(instrument)[0]).toBe(0) // a first note dips the gate, as a new voice always has
      instrument.noteOn(64, 1)
      const change = block(instrument)
      expect([change[0], change[1]]).toEqual(mode === 'mono' ? [0, 1] : [1, 1])
      instrument.noteOff(64) // back to 60, still held
      const back = block(instrument)
      expect([back[0], back[1]]).toEqual(mode === 'mono' ? [0, 1] : [1, 1])
      expect(instrument.activeVoiceCount).toBe(1)
    }
  })

  it('legato changes the pitch and mono too; a returned-to note sounds at its own velocity in mono, legato keeps the first note’s', () => {
    // The velocity is read at the block's last frame: across a mono retrigger's block it ramps there from the sounding note's.
    const last = BLOCK - 1
    for (const mode of ['mono', 'legato'] as const) {
      const frequency = instrumentOf(factPatch('frequency'), 4, { mode })
      const velocity = instrumentOf(factPatch('velocity'), 4, { mode })
      for (const instrument of [frequency, velocity]) instrument.noteOn(60, 0.5)
      expect([block(frequency)[5], block(velocity)[last]]).toEqual([hz(60), 0.5])
      for (const instrument of [frequency, velocity]) instrument.noteOn(64, 1)
      expect([block(frequency)[5], block(velocity)[last]]).toEqual([hz(64), mode === 'mono' ? 1 : 0.5])
      for (const instrument of [frequency, velocity]) instrument.noteOff(64)
      expect([block(frequency)[5], block(velocity)[last]]).toEqual([hz(60), 0.5])
    }
  })

  it('a returned-to note takes its own number in mono; legato keeps the phrase’s first number (and velocity)', () => {
    for (const mode of ['mono', 'legato'] as const) {
      const instrument = instrumentOf(factPatch('velocity'), 4, { mode })
      instrument.noteOn(60, 0.25) // number 0, the phrase's first
      instrument.noteOn(64, 0.5) // number 1
      instrument.noteOn(67, 1) // number 2
      block(instrument)
      expect(instrument.voiceNotes().map(({ pitch, number }) => [pitch, number])).toEqual([[67, mode === 'mono' ? 2 : 0]])
      instrument.noteOff(67) // back to 64, still held
      const back = block(instrument)
      expect(instrument.voiceNotes().map(({ pitch, number }) => [pitch, number])).toEqual([[64, mode === 'mono' ? 1 : 0]])
      // At the block's last frame: in mono the velocity ramps there from the sounding note's.
      expect(back[BLOCK - 1]).toBe(mode === 'mono' ? 0.5 : 0.25)
    }
  })

  it('low and high priority keep the lowest or the highest held note sounding', () => {
    for (const priority of ['low', 'high'] as const) {
      const instrument = instrumentOf(factPatch('frequency'), 4, { mode: 'mono', priority })
      for (const pitch of [60, 55, 67]) instrument.noteOn(pitch, 1)
      expect(block(instrument)[5]).toBe(hz(priority === 'low' ? 55 : 67))
      instrument.noteOff(priority === 'low' ? 55 : 67)
      expect(block(instrument)[5]).toBe(hz(60))
    }
  })

  it('a scoped all-notes-off takes that scope’s held notes out, and the voice goes to what is left', () => {
    const instrument = instrumentOf(factPatch('frequency'), 4, { mode: 'mono' })
    // Two sources by their numbers (I4a decision 17): the keys' 1, the clip's 2.
    instrument.noteOn(60, 1, { source: 1, channel: 0, origin: 1, place: 0 })
    instrument.noteOn(64, 1, { source: 2, channel: 0, origin: 1, place: 0 })
    instrument.allNotesOff({ source: 2 })
    expect(block(instrument)[5]).toBe(hz(60))
  })
})

describe('glide', () => {
  /** The block (counted from 1 after the note-on) whose end first reaches `target`. */
  const arrival = (instrument: Instrument, target: number, blocks: number): number => {
    for (let b = 1; b <= blocks; b++) if (Math.abs(shownPitch(instrument) - target) < 1e-4) return b
    return -1
  }

  for (const mode of ['poly', 'legato'] as const) {
    it(`reaches its target within one block of the set time, by time and per octave (${mode})`, () => {
      for (const [unit, time, from, to, seconds] of [['seconds', 0.1, 60, 72, 0.1], ['seconds', 0.25, 72, 65, 0.25], ['perOctave', 0.1, 60, 84, 0.2], ['perOctave', 0.2, 67, 61, 0.1]] as const) {
        const instrument = instrumentOf(shownPatch(), 4, { mode, glide: { mode: mode === 'poly' ? 'always' : 'legato', time, unit } })
        instrument.noteOn(from, 1)
        expect(shownPitch(instrument)).toBeCloseTo(from, 4) // the run's first note does not glide
        instrument.noteOn(to, 1) // a key held: legato glides too
        const blocks = arrival(instrument, to, 200)
        const expected = (seconds * RATE) / BLOCK
        expect(Math.abs(blocks - expected), `${unit} ${time}: ${blocks} blocks for ${expected}`).toBeLessThanOrEqual(1)
      }
    })
  }

  it('moves at a constant rate in semitones: the same step every block', () => {
    const instrument = instrumentOf(shownPatch(), 4, { glide: { mode: 'always', time: 0.5 } })
    instrument.noteOn(48, 1)
    shownPitch(instrument)
    instrument.noteOn(72, 1)
    const pitches = Array.from({ length: 20 }, () => shownPitch(instrument))
    const steps = pitches.slice(1).map((pitch, i) => pitch - pitches[i]!)
    for (const step of steps) expect(step).toBeCloseTo((24 / (0.5 * RATE)) * BLOCK, 4)
  })

  it('a note arriving mid-glide starts where the glide is, in poly', () => {
    const instrument = instrumentOf(shownPatch(), 4, { glide: { mode: 'always', time: 0.2 } })
    instrument.noteOn(60, 1)
    shownPitch(instrument)
    instrument.noteOn(72, 1)
    let last = 0
    for (let b = 0; b < 20; b++) last = shownPitch(instrument)
    expect(last).toBeGreaterThan(62) // 20 blocks of 75: about 63.2
    expect(last).toBeLessThan(65)
    instrument.noteOn(48, 1)
    const first = shownPitch(instrument)
    // One block's step from where 72's glide was, towards 48 at its own rate: no jump.
    const step = ((last - 48) / (0.2 * RATE)) * BLOCK
    expect(first).toBeCloseTo(last - step, 3)
  })

  it('a note arriving mid-glide starts where the glide is, in legato: the held voice turns from where its pitch is', () => {
    const instrument = instrumentOf(shownPatch(), 4, { mode: 'legato', glide: { mode: 'always', time: 0.2 } })
    instrument.noteOn(60, 1)
    shownPitch(instrument)
    instrument.noteOn(72, 1) // 60 still held: a legato change, gliding
    let last = 0
    for (let b = 0; b < 20; b++) last = shownPitch(instrument)
    expect(last).toBeGreaterThan(62)
    expect(last).toBeLessThan(65)
    instrument.noteOn(48, 1)
    const first = shownPitch(instrument)
    const step = ((last - 48) / (0.2 * RATE)) * BLOCK
    expect(first).toBeCloseTo(last - step, 3)
    expect(instrument.activeVoiceCount).toBe(1)
  })

  it('legato glide in poly glides only while a key is held', () => {
    const instrument = instrumentOf(shownPatch(), 4, { glide: { mode: 'legato', time: 0.2 } })
    instrument.noteOn(60, 1)
    shownPitch(instrument)
    instrument.noteOn(67, 1)
    expect(shownPitch(instrument)).toBeLessThan(61)
    instrument.allNotesOff()
    shownPitch(instrument)
    instrument.noteOn(72, 1)
    expect(shownPitch(instrument)).toBeCloseTo(72, 4)
  })

  it('a note that does not glide is its key, bit for bit: the frequency the Note node gives is the one before glide existed', () => {
    for (const pitch of [21, 60, 61, 69, 108, 127]) {
      const instrument = instrumentOf(factPatch('frequency'), 4)
      instrument.noteOn(pitch, 1)
      expect(block(instrument)[0]).toBe(hz(pitch))
    }
  })
})
