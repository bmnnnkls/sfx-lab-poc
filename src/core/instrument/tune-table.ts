import { TUNING_KEYS } from '../tuning'

/*
 * The instrument's tuning as the voices read it (ADR-0003 "Pitch", ADR-0007 rule 6): a table of 128 pitches, the tuned pitch each
 * key plays, looked up at note-on. It is filled from the project's or the track's tuning (`core/tuning`, `track/setTuning`); until it
 * is, and for the default tuning, each key plays itself, so a tuned pitch is the key bit for bit. A key the tuning leaves out holds
 * NaN (`UNMAPPED`) and plays nothing (`VoicePool.noteOn`).
 */

/** The keys a table holds: MIDI's 0 to 127. */
export const TUNE_KEYS = TUNING_KEYS

/** A table in which every key plays itself (12-TET at A4 = 440 Hz, as a note number). */
export const createTuneTable = (): Float64Array => Float64Array.from({ length: TUNE_KEYS }, (_, key) => key)

/** Puts `target` to a tuning in place (the instrument's table is shared with its pool): `table`'s 128 entries, or each key itself without one. */
export const setTuneTable = (target: Float64Array, table?: Float64Array): void => {
  // A loop, not a view: no `subarray` in code a command reaches on the audio thread (ADR-0005 rule 1).
  if (table !== undefined && table.length >= TUNE_KEYS) for (let key = 0; key < TUNE_KEYS; key++) target[key] = table[key] as number
  else for (let key = 0; key < TUNE_KEYS; key++) target[key] = key
}

/**
 * The pitch `key` plays through `table`, written into `target[index]`: the table's entry for a whole key 0 to 127, the key itself
 * for any other (a fractional or out-of-range key from a tool or a test), as before tuning existed, and for a key the table leaves
 * out (only a key held in a mono stack can come back to it after a change of tuning: a note-on for one is skipped). Written in place rather than
 * returned: the note-on path can run unoptimised, and a double returned from a call is boxed (ADR-0005 rule 1).
 */
export const tuneInto = (table: Float64Array, key: number, target: Float64Array, index: number): void => {
  if (key >= 0 && key < TUNE_KEYS && Math.floor(key) === key) {
    target[index] = table[key] as number
    if (target[index] !== target[index]) target[index] = key
  } else target[index] = key
}
