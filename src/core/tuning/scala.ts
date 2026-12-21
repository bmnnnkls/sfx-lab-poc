/*
 * Scala's two file formats (ADR-0003 "Pitch"): `.scl`, a scale as the pitches of its degrees above the first, and `.kbm`, a keyboard
 * mapping that puts the scale on the keys. Both are text, line by line, with `!` starting a comment line. A malformed file is refused
 * with a message that says which line and what is wrong, never half read.
 */

/** A parse that worked, or the message that says why it did not. */
export type TuningResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string }

const fail = (error: string): { readonly ok: false; readonly error: string } => ({ ok: false, error })

/** The most degrees a scale has and the most entries a mapping holds. */
export const MAX_DEGREES = 1024

/** A scale: its description and the pitch of each degree above the first (1/1), in cents; the last is the period, the formal octave. */
export interface Scale {
  readonly description: string
  readonly cents: readonly number[]
}

/** Where a scale sits on the keys (`.kbm`); the first and last key and the keys of the reference are MIDI keys, 0 to 127. */
export interface KeyboardMap {
  /** How many keys the mapping repeats over; 0 maps the scale's degrees onto the keys in order. */
  readonly size: number
  readonly first: number
  readonly last: number
  /** The key the mapping's first entry (degree 0) sits on. */
  readonly middle: number
  readonly reference: number
  /** The frequency of the reference key in Hz. */
  readonly frequency: number
  /** The degree one repetition of the mapping rises by: 0 means the scale's last degree (the period); 12 on a scale of 12 notes is the same. */
  readonly octaveDegree: number
  /** The degree of each key of the mapping, or -1 where it plays nothing (`x`); empty when `size` is 0. */
  readonly degrees: readonly number[]
}

/** The lines of a text without its BOM and its comment lines, each with its line number (1-based) for a message. */
const linesOf = (text: string): Array<{ readonly number: number; readonly text: string }> =>
  text
    .replace(/^﻿/, '')
    .split(/\r\n|\r|\n/)
    .map((line, index) => ({ number: index + 1, text: line }))
    .filter((line) => !line.text.trimStart().startsWith('!'))

/** The first word of a line: what follows it is a comment in both formats. */
const wordOf = (line: string): string => line.trim().split(/\s+/)[0] ?? ''

const INTEGER = /^[+-]?\d+$/
const CENTS = /^[+-]?(\d+\.\d*|\.\d+)$/
const RATIO = /^([+-]?\d+)(?:\/([+-]?\d+))?$/

/**
 * A pitch line of a scale: cents when it holds a period (`701.955`), else a ratio (`3/2`, or a whole number `2`); returns the pitch in
 * cents. A ratio is positive, and its denominator is not 0.
 */
const pitchOf = (word: string, number: number): TuningResult<number> => {
  if (CENTS.test(word)) {
    const cents = Number(word)
    return Number.isFinite(cents) ? { ok: true, value: cents } : fail(`Line ${number}: the cents value "${word.slice(0, 24)}" is out of range`)
  }
  const ratio = RATIO.exec(word)
  if (!ratio) return fail(`Line ${number}: "${word}" is neither cents (with a period) nor a ratio`)
  const top = Number(ratio[1])
  const bottom = ratio[2] === undefined ? 1 : Number(ratio[2])
  if (!(top > 0) || !(bottom > 0)) return fail(`Line ${number}: the ratio "${word}" must be above 0`)
  const cents = 1200 * Math.log2(top / bottom)
  return Number.isFinite(cents) ? { ok: true, value: cents } : fail(`Line ${number}: the ratio "${word}" is out of range`)
}

/** Reads a `.scl` file: the description, the count of notes, then that many pitches. */
export const parseScl = (text: string): TuningResult<Scale> => {
  const lines = linesOf(text)
  // The description may be empty, so the first line left is always it; trailing blank lines are not content.
  while (lines.length > 0 && (lines[lines.length - 1] as { text: string }).text.trim() === '') lines.pop()
  const description = lines[0]
  if (description === undefined) return fail('The scale file is empty')
  const countLine = lines[1]
  if (countLine === undefined) return fail('The scale file has no count of notes')
  const countWord = wordOf(countLine.text)
  if (!INTEGER.test(countWord)) return fail(`Line ${countLine.number}: the count of notes "${countWord}" is not a whole number`)
  const count = Number(countWord)
  if (count < 1) return fail(`Line ${countLine.number}: a scale needs at least one note after 1/1`)
  if (count > MAX_DEGREES) return fail(`Line ${countLine.number}: ${count} notes is more than the ${MAX_DEGREES} a scale may hold`)
  const pitches = lines.slice(2)
  if (pitches.length !== count) return fail(`The scale says ${count} notes but holds ${pitches.length} pitch lines`)
  const cents: number[] = []
  for (const line of pitches) {
    const pitch = pitchOf(wordOf(line.text), line.number)
    if (!pitch.ok) return pitch
    cents.push(pitch.value)
  }
  if (!((cents[cents.length - 1] as number) > 0)) return fail('The last note, the period of the scale, must be above 0 cents')
  return { ok: true, value: { description: description.text.trim(), cents } }
}

/** A whole number within `[low, high]` from a line of a mapping, or a message. */
const keyOf = (word: string, number: number, what: string, low: number, high: number): TuningResult<number> => {
  if (!INTEGER.test(word)) return fail(`Line ${number}: the ${what} "${word}" is not a whole number`)
  const value = Number(word)
  return value >= low && value <= high ? { ok: true, value } : fail(`Line ${number}: the ${what} ${value} is outside ${low} to ${high}`)
}

/**
 * Reads a `.kbm` file: seven numbers (size, first key, last key, middle key, reference key, its frequency, the octave's degree), then
 * one entry per key of the mapping, a degree or `x`. Entries left out at the end are unmapped and lines past the size are ignored.
 */
export const parseKbm = (text: string): TuningResult<KeyboardMap> => {
  const lines = linesOf(text).filter((line) => line.text.trim() !== '')
  if (lines.length === 0) return fail('The keyboard mapping file is empty')
  if (lines.length < 7) return fail(`The keyboard mapping needs 7 header lines and holds ${lines.length}`)
  const header = (index: number, what: string, low: number, high: number): TuningResult<number> => {
    const line = lines[index] as { number: number; text: string }
    return keyOf(wordOf(line.text), line.number, what, low, high)
  }
  const size = header(0, 'size of the map', 0, MAX_DEGREES)
  if (!size.ok) return size
  const first = header(1, 'first key', 0, 127)
  if (!first.ok) return first
  const last = header(2, 'last key', 0, 127)
  if (!last.ok) return last
  if (first.value > last.value) return fail(`The first key ${first.value} is above the last key ${last.value}`)
  const middle = header(3, 'middle key', 0, 127)
  if (!middle.ok) return middle
  const reference = header(4, 'reference key', 0, 127)
  if (!reference.ok) return reference
  const frequencyLine = lines[5] as { number: number; text: string }
  const frequency = Number(wordOf(frequencyLine.text))
  if (!(frequency >= 1 && frequency <= 20000)) return fail(`Line ${frequencyLine.number}: the reference frequency "${wordOf(frequencyLine.text)}" is not a number from 1 to 20000 Hz`)
  const octaveDegree = header(6, 'degree of the octave', 0, MAX_DEGREES)
  if (!octaveDegree.ok) return octaveDegree
  // As Scala has it: unmapped keys at the end may be left out, and lines past the size are ignored.
  const entries = lines.slice(7, 7 + size.value)
  const degrees: number[] = []
  for (const line of entries) {
    const word = wordOf(line.text)
    if (word === 'x' || word === 'X') {
      degrees.push(-1)
      continue
    }
    const degree = keyOf(word, line.number, 'degree', 0, MAX_DEGREES)
    if (!degree.ok) return degree
    degrees.push(degree.value)
  }
  while (degrees.length < size.value) degrees.push(-1)
  return {
    ok: true,
    value: { size: size.value, first: first.value, last: last.value, middle: middle.value, reference: reference.value, frequency, octaveDegree: octaveDegree.value, degrees },
  }
}
