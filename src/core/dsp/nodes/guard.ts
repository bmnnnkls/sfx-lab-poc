/*
 * ADR-0005 rule 4 for the filters and effects: feedback state that is not a finite number goes back to 0. The scrub
 * (`scrubNonFinite`) touches only state that is not finite, and from such state the node (in I0 too) would put out nothing
 * but NaN or infinities for good, so no finite output changes. The flush (`flushTiny`) sets finite values under 1e-20 to 0,
 * which moves an output by less than those values' own size and by a little more where the state rings on (see the EQ's and
 * the delay's notes). Nodes check their scalar state once per block and, when an input frame was not finite or a
 * state went bad, clear the samples of their lines that are not finite. The denormal flush (a state under 1e-20 to 0) is
 * written out in each node's own code where its state is in locals (I5 step 10); for a line, `flushTiny` below.
 */

/** Rule 4's bound: a feedback state under this is set to 0. */
const TINY = 1e-20

/** Sets every sample of `buffer` that is not a finite number to 0; the others stay as they are. For the rare block that needs it. */
export const scrubNonFinite = (buffer: Float32Array | Float64Array): void => {
  for (let i = 0; i < buffer.length; i++) {
    const value = buffer[i] as number
    if (value - value !== 0) buffer[i] = 0
  }
}

/**
 * Sets every sample under 1e-20 (and over −1e-20) to 0 in the `frames` samples of `line` from `from` on, wrapping at its end: what a
 * block wrote into a delay's line. Small integers in, nothing out, so no double crosses the call (rule 1). A node calls it at a
 * block's end only when the block wrote such a value (the smallest it wrote, `Math.min` of each value's magnitude, under 1e-20): a
 * test per frame in the loop itself cost a delay 2.5 times its row (I5 step 10), the smallest and this pass almost nothing.
 */
export const flushTiny = (line: Float32Array, from: number, frames: number): void => {
  const size = line.length
  let at = from
  for (let i = 0; i < frames; i++) {
    const value = line[at] as number
    if (value < TINY && value > -TINY) line[at] = 0
    at++
    if (at === size) at = 0
  }
}
