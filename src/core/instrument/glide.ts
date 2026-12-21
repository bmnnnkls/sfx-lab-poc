/*
 * Glide (ADR-0007 rule 2): a slew of the tuned pitch at a constant rate in semitones. A glide is three numbers in a
 * `Float64Array` (where it is now, where it goes, how far it moves a frame), so the voice and the run's record (`voice-run.ts`)
 * step it alike, bit for bit, and nothing is boxed on the way (ADR-0005 rule 1).
 */

/** Where the pitch is now, in semitones (a note number). */
export const GLIDE_NOW = 0
/** Where it goes: the note's key (the tuned pitch, the key itself until tuning). */
export const GLIDE_TARGET = 1
/** Semitones a frame; 0 when it does not glide. */
export const GLIDE_RATE = 2
export const GLIDE_FIELDS = 3

/** A glide at rest on `pitch`. */
export const createGlide = (pitch = 0): Float64Array => Float64Array.of(pitch, pitch, 0)

/**
 * Moves the glide on by `frames` frames, stopping on its target. A glide at its target stays exactly there, so a note that does
 * not glide is its key, bit for bit.
 */
export const glideStep = (glide: Float64Array, frames: number): void => {
  const now = glide[GLIDE_NOW] as number
  const target = glide[GLIDE_TARGET] as number
  if (now === target) return
  const step = (glide[GLIDE_RATE] as number) * frames
  if (now < target) {
    const next = now + step
    glide[GLIDE_NOW] = next < target ? next : target
  } else {
    const next = now - step
    glide[GLIDE_NOW] = next > target ? next : target
  }
}
