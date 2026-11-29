import { clamp } from '../../shared'
import type { ParamSpec } from '../types'

/*
 * How long a node keeps sounding after its input stops (ADR-0005 `tailSeconds`), and the longest silence it can leave
 * before it sounds again (`gapSeconds`), at the parameter values it is given (the stored ones in a
 * patch, the held ones at runtime): until what it rings with has died away to −80 dB, capped at 30 s.
 */

/** The level a tail has died away to when it is over: −80 dB. */
export const TAIL_LEVEL = 1e-4

/** No declared tail is longer: the longest a bounce renders after its last bar (`MAX_TAIL_LIMIT` in `engine/bounce.ts`). */
export const MAX_TAIL_SECONDS = 30

/** A tail within 0 and `MAX_TAIL_SECONDS`. */
export const cappedTail = (seconds: number): number => Math.min(MAX_TAIL_SECONDS, Math.max(0, seconds))

/**
 * A parameter's value as the node would hold it: inside its range, and the default for a value that is not a finite number
 * (or a list too short to have it). For the tail and gap declarations, not for `process`.
 */
export const heldValue = (values: Float64Array, specs: readonly ParamSpec[], index: number): number => {
  const spec = specs[index] as ParamSpec
  const value = values[index]
  return value !== undefined && Number.isFinite(value) ? clamp(value, spec.min, spec.max) : spec.default
}

/** Each parameter's range and default, three numbers apiece (min, max, default), for `heldIn`: made once, where a node type is defined. */
export const limitsOf = (specs: readonly ParamSpec[]): Float64Array => {
  const limits = new Float64Array(3 * specs.length)
  specs.forEach((spec, p) => {
    limits[3 * p] = spec.min
    limits[3 * p + 1] = spec.max
    limits[3 * p + 2] = spec.default
  })
  return limits
}

/**
 * `heldValue` from `limitsOf`'s numbers: for a declaration that runs on the audio thread (I4b), where reading a range from the parameter
 * specs (objects of several shapes) gives each number as a new heap number.
 */
export const heldIn = (values: Float64Array, limits: Float64Array, index: number): number => {
  if (index >= values.length) return limits[3 * index + 2] as number
  const value = values[index] as number
  if (!(value - value === 0)) return limits[3 * index + 2] as number
  const min = limits[3 * index] as number
  if (value < min) return min
  const max = limits[3 * index + 1] as number
  if (value > max) return max
  return value
}

/**
 * The tail of a feedback loop that comes round every `loopSeconds` with a gain of at most `gain` per round (|gain| < 1):
 * the first return after one round, and as many more rounds as it takes to fall to −80 dB of the input. `level` is how loud
 * the loop gets for an input at 1: by default as loud as it can build up, 1 / (1 − |gain|), for an input that keeps coming
 * round in step with it; the tail has that much further to fall. A gain of 0 returns once.
 */
export const feedbackTailSeconds = (loopSeconds: number, gain: number, level?: number): number => {
  const g = Math.abs(gain)
  if (!(g < 1)) return MAX_TAIL_SECONDS
  const fall = TAIL_LEVEL / Math.max(level ?? 1 / (1 - g), TAIL_LEVEL)
  const rounds = g === 0 ? 0 : Math.log(fall) / Math.log(g)
  return cappedTail(loopSeconds * (1 + rounds))
}
