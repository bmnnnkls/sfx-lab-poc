/** A running total of frames replaced at stage boundaries; the engine owns one and every instrument and graph it builds adds to it. */
export interface NonFiniteCount {
  frames: number
}

export const createNonFiniteCount = (): NonFiniteCount => ({ frames: 0 })

/**
 * Replaces every non-finite frame (NaN, +Infinity, -Infinity) among the first `frames` of `buffer` with 0 and returns how
 * many it replaced. A finite frame is not written to, so -0 and denormals stay as they were. `x - x` is 0 for every
 * finite x and NaN otherwise, which keeps the common case to one subtraction and one compare.
 */
export const sanitizeFrames = (buffer: Float32Array, frames: number): number => {
  let replaced = 0
  for (let i = 0; i < frames; i++) {
    const x = buffer[i] as number
    if (x - x !== 0) {
      buffer[i] = 0
      replaced++
    }
  }
  return replaced
}
