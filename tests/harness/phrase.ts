import { type Clip, type InstrumentTrack, type Note, createClip } from '../../src/core'

/*
 * The reference phrase of ADR-0015 rule 6, shared by the CPU harness (ADR-0013 rule 4) and the preset gate: at 120 BPM, a
 * held C3 for 2 bars, a C3-G3-C4-E4 chord for 2 bars, then sixteenths over C3 to C4 for 2 bars, all at velocity 0.8.
 * Data and clip helpers only: no timing here, so the preset gate can import it.
 *
 * C3 is MIDI 48. This project names pitches the scientific way (`pitchName(60)` is "C4", middle C; the Pitch parameter's
 * `midiNote` format shows 60 as "C4"), so the phrase's C3 is the C an octave below middle C.
 */

export const PHRASE_TEMPO = 120
export const PHRASE_VELOCITY = 0.8
export const BEATS_PER_BAR = 4
/** Each part is 2 bars. */
export const PART_BARS = 2
export const PART_BEATS = PART_BARS * BEATS_PER_BAR

export const C3 = 48
/** The chord, root first: C3, G3, C4, E4. Four voices, which the per-voice figure divides by. */
export const CHORD = [48, 55, 60, 64] as const
export const CHORD_VOICES = CHORD.length
/** The pattern's pitches in turn: the C major scale from C3 to C4, up and back down, repeated for 2 bars. */
export const PATTERN_SCALE = [48, 50, 52, 53, 55, 57, 59, 60] as const
export const SIXTEENTH = 0.25
/** A sixteenth sounds for 80% of its step, so a voice has released (or nearly) before the next note takes one. */
export const SIXTEENTH_GATE = 0.2

export type PhrasePart = 'held' | 'chord' | 'pattern'
export const PHRASE_PARTS: readonly PhrasePart[] = ['held', 'chord', 'pattern']
/** A part, or all three one after the other (6 bars). */
export type PhraseSelection = PhrasePart | 'phrase'

/** The note ids are fixed, so a phrase is the same data every time. */
const note = (part: PhrasePart, index: number, pitch: number, start: number, duration: number): Note => ({
  id: `phrase-${part}-${index}`,
  pitch,
  start,
  duration,
  velocity: PHRASE_VELOCITY,
})

/** Step `i` of the pattern: up the scale, then back down without repeating either end (a period of 14). */
export const patternPitch = (step: number): number => {
  const k = step % (2 * (PATTERN_SCALE.length - 1))
  return PATTERN_SCALE[k < PATTERN_SCALE.length ? k : 2 * (PATTERN_SCALE.length - 1) - k] as number
}

/** A part's notes, in beats from the start of the part. */
export const partNotes = (part: PhrasePart): Note[] => {
  switch (part) {
    case 'held':
      return [note(part, 0, C3, 0, PART_BEATS)]
    case 'chord':
      return CHORD.map((pitch, index) => note(part, index, pitch, 0, PART_BEATS))
    case 'pattern':
      return Array.from({ length: PART_BEATS / SIXTEENTH }, (_, step) => note(part, step, patternPitch(step), step * SIXTEENTH, SIXTEENTH_GATE))
  }
}

/** The whole phrase: held, then chord, then pattern, each starting where the one before ended. */
export const phraseNotes = (): Note[] => PHRASE_PARTS.flatMap((part, index) => partNotes(part).map((n) => ({ ...n, start: n.start + index * PART_BEATS })))

export const selectionBeats = (selection: PhraseSelection): number => (selection === 'phrase' ? PHRASE_PARTS.length * PART_BEATS : PART_BEATS)

/** A clip of a part, or of the whole phrase. A launched session clip loops, so a part plays on for as long as the engine renders. */
export const phraseClip = (selection: PhraseSelection): Clip => ({
  ...createClip(`Phrase ${selection}`, selectionBeats(selection), selection === 'phrase' ? phraseNotes() : partNotes(selection)),
  id: `phrase-clip-${selection}`,
})

/** The track with only the phrase clip, in `scene` (default the first); its other scenes are empty. */
export const withPhrase = (track: InstrumentTrack, selection: PhraseSelection, scene = 0): InstrumentTrack => {
  const clip = phraseClip(selection)
  return { ...track, clips: track.clips.map((_, index) => (index === scene ? clip : null)) }
}
