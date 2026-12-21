import { describe, expect, it } from 'vitest'
import { pitchName } from '../../src/core'
import { C3, CHORD, PART_BEATS, PHRASE_PARTS, PHRASE_VELOCITY, partNotes, patternPitch, phraseClip, phraseNotes } from './phrase'

describe('the reference phrase', () => {
  it('names its pitches the way the project does: C3 is the C below middle C', () => {
    expect(pitchName(C3)).toBe('C3')
    expect(CHORD.map(pitchName)).toEqual(['C3', 'G3', 'C4', 'E4'])
  })

  it('is a held note, a four-note chord and 32 sixteenths, 2 bars each, all at velocity 0.8', () => {
    expect(partNotes('held').map((n) => [n.pitch, n.start, n.duration])).toEqual([[48, 0, 8]])
    expect(partNotes('chord').map((n) => [n.pitch, n.start, n.duration])).toEqual(CHORD.map((pitch) => [pitch, 0, 8]))
    const pattern = partNotes('pattern')
    expect(pattern).toHaveLength(32)
    expect(pattern.map((n) => n.start)).toEqual(Array.from({ length: 32 }, (_, i) => i * 0.25))
    expect(Math.min(...pattern.map((n) => n.pitch))).toBe(48)
    expect(Math.max(...pattern.map((n) => n.pitch))).toBe(60)
    expect(pattern.slice(0, 16).map((n) => pitchName(n.pitch))).toEqual(['C3', 'D3', 'E3', 'F3', 'G3', 'A3', 'B3', 'C4', 'B3', 'A3', 'G3', 'F3', 'E3', 'D3', 'C3', 'D3'])
    expect(patternPitch(14)).toBe(48)
    for (const part of PHRASE_PARTS) for (const n of partNotes(part)) expect(n.velocity).toBe(PHRASE_VELOCITY)
  })

  it('lays the three parts end to end in the whole phrase, with notes that are the same every time', () => {
    const notes = phraseNotes()
    expect(notes).toHaveLength(1 + 4 + 32)
    expect(notes.filter((n) => n.start < PART_BEATS).map((n) => n.id)).toEqual(['phrase-held-0'])
    expect(phraseClip('phrase').lengthBeats).toBe(3 * PART_BEATS)
    expect(phraseClip('chord').lengthBeats).toBe(PART_BEATS)
    expect(JSON.stringify(phraseClip('phrase'))).toBe(JSON.stringify(phraseClip('phrase')))
  })
})
