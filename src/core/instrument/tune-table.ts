/*
 * The instrument's tuning as the voices read it (ADR-0003 "Pitch", ADR-0007 rule 6): a table of 128 pitches, the tuned pitch each
 * key plays, looked up at note-on. Until the tuning step fills it from the project's or the track's tuning, each key plays itself,
 * so a tuned pitch is the key bit for bit.
 */

/** The keys a table holds: MIDI's 0 to 127. */
export const TUNE_KEYS = 128

/** A table in which every key plays itself (12-TET at A4 = 440 Hz, as a note number). */
export const createTuneTable = (): Float64Array => Float64Array.from({ length: TUNE_KEYS }, (_, key) => key)

/**
 * The pitch `key` plays through `table`, written into `target[index]`: the table's entry for a whole key 0 to 127, the key itself
 * for any other (a fractional or out-of-range key from a tool or a test), as before tuning existed. Written in place rather than
 * returned: the note-on path can run unoptimised, and a double returned from a call is boxed (ADR-0005 rule 1).
 */
export const tuneInto = (table: Float64Array, key: number, target: Float64Array, index: number): void => {
  if (key >= 0 && key < TUNE_KEYS && Math.floor(key) === key) target[index] = table[key] as number
  else target[index] = key
}
