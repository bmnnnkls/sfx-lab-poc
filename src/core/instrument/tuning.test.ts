import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { equalTemperamentTable, tuningTableOf } from '../tuning'
import { Instrument } from './instrument'
import { createNonFiniteCount } from './sanitize'

/*
 * The instrument's tuning table (ADR-0003 "Pitch", I3b step 7): looked up at note-on, heard from the next note, the notes that
 * sound keeping their pitch, a key the tuning leaves out playing nothing. Read through the Note node's frequency.
 */

const RATE = 48000
const BLOCK = 128

const JUST = `!\njust\n 12\n 16/15\n 9/8\n 6/5\n 5/4\n 4/3\n 45/32\n 3/2\n 8/5\n 5/3\n 9/5\n 15/8\n 2/1\n`
const WHITE = `12\n0\n127\n60\n69\n440\n12\n0\nx\n2\nx\n4\n5\nx\n7\nx\n9\nx\n11\n`
const tableOf = (scl: string, kbm?: string): Float64Array => {
  const result = tuningTableOf({ scl, ...(kbm !== undefined && { kbm }) })
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const frequencyPatch = (): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }], ['note.frequency>out.in'])
const instrumentOf = (voices = 4, mode: 'poly' | 'mono' | 'legato' = 'poly') => {
  const instrument = instrumentFromPatch(frequencyPatch(), RATE, voices, new SampleBank(), undefined, undefined, createNonFiniteCount())
  instrument.setVoiceSettings({ mode, priority: 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds' } })
  return instrument
}
const block = (instrument: Instrument): Float32Array => instrument.render(BLOCK)[0]!.slice(0, BLOCK)
/** The frequency of a pitch as the Note node writes it (a note number in 12-TET at 440). */
const hz = (pitch: number) => Math.fround(440 * 2 ** ((pitch - 69) / 12))

describe('the instrument\'s tuning', () => {
  it('is each key itself until it is given a table, and again without one', () => {
    const instrument = instrumentOf()
    instrument.noteOn(64, 1)
    expect(block(instrument)[5]).toBe(hz(64))
    instrument.setTuning(equalTemperamentTable(432))
    instrument.setTuning(undefined)
    instrument.noteOn(65, 1)
    expect(block(instrument)[5]).toBeCloseTo(hz(64) + hz(65), 2)
  })

  it('plays a note at its key\'s pitch in the table: 12-TET at 432 Hz is the key shifted by its constant', () => {
    const instrument = instrumentOf()
    instrument.setTuning(equalTemperamentTable(432))
    instrument.noteOn(69, 1)
    expect(block(instrument)[5]).toBe(Math.fround(432))
    expect(block(instrument)[5]).toBe(hz(69 + 12 * Math.log2(432 / 440)))
  })

  it('plays a scale: just intonation puts the fifth above key 60 at 3/2 of it', () => {
    const instrument = instrumentOf()
    instrument.setTuning(tableOf(JUST))
    instrument.noteOn(60, 1)
    const root = block(instrument)[5]!
    instrument.allNotesOff()
    const low = instrumentOf()
    low.setTuning(tableOf(JUST))
    low.noteOn(67, 1)
    expect(block(low)[5]! / root).toBeCloseTo(1.5, 6)
  })

  it('leaves the notes that sound at their pitch and tunes the next note: a change is heard from the next note', () => {
    const instrument = instrumentOf()
    instrument.noteOn(64, 1)
    expect(block(instrument)[5]).toBe(hz(64))
    instrument.setTuning(equalTemperamentTable(432))
    expect(block(instrument)[5]).toBe(hz(64)) // the sounding note, not retuned
    instrument.noteOn(65, 1)
    expect(block(instrument)[5]).toBeCloseTo(hz(64) + hz(65 + 12 * Math.log2(432 / 440)), 2)
    instrument.noteOff(64)
    instrument.noteOff(65)
    expect(instrument.voiceNotes().map(({ pitch }) => pitch).sort()).toEqual([64, 65]) // the keys stay the notes' identity
  })

  it('plays nothing for a key the table leaves out: no voice, a note number taken all the same, and its note-off finds nothing', () => {
    const instrument = instrumentOf()
    instrument.setTuning(tableOf(JUST, WHITE))
    instrument.noteOn(61, 1)
    expect(instrument.activeVoiceCount).toBe(0)
    instrument.noteOn(62, 1)
    expect(block(instrument)[5]).not.toBe(0)
    // The skipped note took number 0, so a change of tuning does not renumber the notes after it (ADR-0003, ADR-0012).
    expect(instrument.voiceNotes()).toEqual([expect.objectContaining({ pitch: 62, number: 1 })])
    instrument.noteOff(61)
    instrument.noteOff(61, { sourceId: 'k', channel: 0, noteId: 'x' } as never)
    expect(instrument.voiceNotes()).toEqual([expect.objectContaining({ pitch: 62, released: false })])
    instrument.noteOff(62)
    expect(instrument.voiceNotes()).toEqual([expect.objectContaining({ pitch: 62, released: true })])
  })

  it('releases a note whose key became unmapped while it sounded', () => {
    const instrument = instrumentOf()
    instrument.noteOn(61, 1)
    block(instrument)
    instrument.setTuning(tableOf(JUST, WHITE))
    instrument.noteOff(61)
    expect(instrument.voiceNotes()).toEqual([expect.objectContaining({ pitch: 61, released: true })])
  })

  it('in mono, a key the table leaves out does not take the voice or the stack', () => {
    for (const mode of ['mono', 'legato'] as const) {
      const instrument = instrumentOf(4, mode)
      instrument.setTuning(tableOf(JUST, WHITE))
      instrument.noteOn(62, 1)
      const sounding = block(instrument)[5]
      instrument.noteOn(61, 1)
      instrument.noteOn(63, 1)
      expect(block(instrument)[5]).toBe(sounding)
      instrument.noteOff(61)
      instrument.noteOff(63)
      expect(block(instrument)[5]).toBe(sounding)
      expect(instrument.activeVoiceCount).toBe(1)
    }
  })

  it('in mono, a held key that has become unmapped comes back as itself, a finite pitch', () => {
    const instrument = instrumentOf(4, 'mono')
    instrument.noteOn(61, 1)
    instrument.noteOn(64, 1)
    block(instrument)
    instrument.setTuning(tableOf(JUST, WHITE))
    instrument.noteOff(64)
    expect(block(instrument)[5]).toBe(hz(61))
  })

  it('glides to the tuned pitch', () => {
    const instrument = instrumentOf(4, 'mono')
    instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'always', time: 0.01, unit: 'seconds' } })
    instrument.setTuning(equalTemperamentTable(432))
    instrument.noteOn(60, 1)
    block(instrument)
    instrument.noteOn(72, 1)
    for (let index = 0; index < 20; index++) block(instrument)
    expect(block(instrument)[5]).toBe(hz(72 + 12 * Math.log2(432 / 440)))
  })
})
