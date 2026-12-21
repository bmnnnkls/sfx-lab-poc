import type { KeyboardMap, Scale, TuningResult } from './scala'

/*
 * A tuning as the voices read it (ADR-0003 "Pitch"): a table of 128 pitches, the pitch each MIDI key plays, as a note number in which
 * 69 is 440 Hz and a unit is a semitone of 12-TET. A pitch is always converted at 440 Hz for 69, so a reference of 432 Hz is a table
 * shifted by `12 · log2(432 / 440)` and the oscillator needs no tuning of its own. A key the tuning leaves out is `UNMAPPED`.
 */

/** The keys a table holds: MIDI's 0 to 127. */
export const TUNING_KEYS = 128

/** What a table holds for a key that plays nothing (a scale's mapping leaves it out). */
export const UNMAPPED = Number.NaN

/** The lowest and highest reference pitch of a 12-TET tuning, in Hz (A4). */
export const MIN_A4 = 400
export const MAX_A4 = 480
export const DEFAULT_A4 = 440

/** Whether `table` plays `key`: a whole key 0 to 127 whose entry is a pitch. Any other key is its own pitch, as before tuning existed. */
export const isMapped = (table: Float64Array, key: number): boolean => !(key >= 0 && key < TUNING_KEYS && Math.floor(key) === key) || (table[key] as number) === (table[key] as number)

/** 12-TET with `a4` for key 69: each key is itself, shifted by the semitones `a4` is from 440 Hz. At 440 every entry is its key, exactly. */
export const equalTemperamentTable = (a4: number = DEFAULT_A4): Float64Array => {
  const shift = a4 === DEFAULT_A4 ? 0 : 12 * Math.log2(a4 / DEFAULT_A4)
  return Float64Array.from({ length: TUNING_KEYS }, (_, key) => key + shift)
}

/**
 * The range a tuned pitch may take, as note numbers. The oscillator and the sampler read 0 to 135; this allows 240 semitones (20
 * octaves) either side of it, wide enough for any scale a keyboard plays (a one-note scale of an octave over 128 keys spans 128
 * octaves, which is not a scale anyone plays), narrow enough that nothing near an overflow, an infinity or a NaN reaches the engine.
 */
export const MIN_TUNED_PITCH = -240
export const MAX_TUNED_PITCH = 375

/** Middle C at 12-TET's 440 Hz, 261.6255653 Hz: Scala's reference for a scale with no keyboard mapping. */
const MIDDLE_C = 440 * 2 ** (-9 / 12)

/**
 * What a scale with no mapping gets, as Scala has it: its degrees in order from key 60, which is degree 0 at middle C (pitch 60), every
 * key mapped, and the scale's own last degree as the period.
 */
const LINEAR: KeyboardMap = { size: 0, first: 0, last: 127, middle: 60, reference: 60, frequency: MIDDLE_C, octaveDegree: 0, degrees: [] }

/**
 * The table of a scale on a keyboard mapping. A key rises by a repetition of the mapping (or of the scale, without one or with a size of 0)
 * through the period, from the key the mapping's first entry sits on; the pitch is worked out in cents from the reference key, so a ratio
 * is exact to the last bit of its logarithm. The period is the scale's last degree for a size of 0, and for any size when the mapping's
 * octave degree is 0; else that degree. Refused when the mapping names a degree the scale lacks, when the period is not above 0
 * cents, when the reference key plays nothing, or when the reference itself is not a finite pitch within `MIN_TUNED_PITCH` to
 * `MAX_TUNED_PITCH` (its cents overflowing, or its frequency's shift out of range). A key whose own pitch is not finite or lies
 * outside that range is unmapped and plays nothing, as a key the mapping leaves out does: a far key does not spoil the file.
 */
export const scalaTable = (scale: Scale, mapping: KeyboardMap = LINEAR): TuningResult<Float64Array> => {
  const count = scale.cents.length
  const centsOf = (degree: number): number => (degree === 0 ? 0 : (scale.cents[degree - 1] as number))
  const octaveDegree = mapping.size === 0 || mapping.octaveDegree === 0 ? count : mapping.octaveDegree
  if (octaveDegree > count) return { ok: false, error: `The mapping's octave is degree ${octaveDegree} and the scale has ${count} notes` }
  const period = centsOf(octaveDegree)
  if (!(period > 0)) return { ok: false, error: 'The scale\'s octave must be above 0 cents' }
  for (const degree of mapping.degrees) if (degree > count) return { ok: false, error: `The mapping uses degree ${degree} and the scale has ${count} notes` }
  const span = mapping.size === 0 ? count : mapping.size
  const centsAt = (key: number): number => {
    if (key < mapping.first || key > mapping.last) return UNMAPPED
    const offset = key - mapping.middle
    const repeat = Math.floor(offset / span)
    const index = offset - repeat * span
    const degree = mapping.size === 0 ? index : (mapping.degrees[index] as number)
    return degree < 0 ? UNMAPPED : repeat * period + centsOf(degree)
  }
  const reference = centsAt(mapping.reference)
  if (reference !== reference) return { ok: false, error: `The reference key ${mapping.reference} plays nothing in the mapping` }
  // Infinity minus Infinity would read every key as unmapped, so a reference whose cents overflow is refused.
  if (!Number.isFinite(reference)) return { ok: false, error: `The reference key ${mapping.reference} is out of range: its pitch overflows` }
  const shift = 12 * Math.log2(mapping.frequency / DEFAULT_A4)
  // The reference key's pitch: 69 at 440 Hz, shifted by the frequency; exactly 60 for Scala's default (middle C).
  const base = mapping === LINEAR ? 60 : 69 + shift
  if (!(base >= MIN_TUNED_PITCH && base <= MAX_TUNED_PITCH)) return { ok: false, error: 'The reference frequency is out of range' }
  const table = Float64Array.from({ length: TUNING_KEYS }, (_, key) => {
    const pitch = base + (centsAt(key) - reference) / 100
    // Not finite (a NaN, an overflow) or out of range: the key plays nothing.
    return pitch >= MIN_TUNED_PITCH && pitch <= MAX_TUNED_PITCH ? pitch : UNMAPPED
  })
  return { ok: true, value: table }
}
