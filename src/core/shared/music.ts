/**
 * How many beats a bar has until the project carries a time signature (BACKLOG G7). The transport holds the live value
 * (`beatsPerBar`); the launches, the count-in, the metronome and the bounce read it from there, not from this constant.
 */
export const DEFAULT_BEATS_PER_BAR = 4

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

/** MIDI pitch to scientific name: 60 -> "C4". */
export const pitchName = (pitch: number): string =>
  `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`
