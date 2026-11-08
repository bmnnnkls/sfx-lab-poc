/*
 * ADR-0005 rule 4 for the filters and effects: feedback state that is not a finite number goes back to 0. Only state that
 * is not finite is touched, and from such state the node (in I0 too) would put out nothing but NaN or infinities for good,
 * so no finite output changes. Nodes check their scalar state once per block and, when an input frame was not finite or a
 * state went bad, clear the samples of their lines that are not finite. No denormal flush here: that would change bits.
 */

/** Sets every sample of `buffer` that is not a finite number to 0; the others stay as they are. For the rare block that needs it. */
export const scrubNonFinite = (buffer: Float32Array | Float64Array): void => {
  for (let i = 0; i < buffer.length; i++) {
    const value = buffer[i] as number
    if (value - value !== 0) buffer[i] = 0
  }
}
