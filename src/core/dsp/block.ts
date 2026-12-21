/** Samples per processing block; every buffer a node reads or writes is this long (twice that for stereo). */
export const MAX_BLOCK_FRAMES = 128

/**
 * How many frames share one derive under a parameter buffer or a modulation input (ADR-0005 rule 3): a coefficient, an
 * `exp`, a `sin` or a table is worked out again at most this often, never only at the block's start. A power of two, so a
 * node finds a stretch's first frame with `(i & (MODULATION_BLOCK - 1)) === 0`.
 */
export const MODULATION_BLOCK = 16

/**
 * The frame a stretch of `MODULATION_BLOCK` frames starting at `start` takes its sampled parameters from: its last, so a
 * block's last stretch ends on the buffer's last frame, the value the executor holds after the block (and the target a ramp
 * ends on), and nothing is worked out again at the next block's start.
 */
export const stretchEnd = (start: number, frames: number): number => (start + MODULATION_BLOCK < frames ? start + MODULATION_BLOCK : frames) - 1

/**
 * A block of silence, never written: a node reads an unconnected input through it (`io.inputs[i]?.[0] ?? SILENT_BLOCK`,
 * once per block) instead of `input?.[i] ?? 0` per frame, which boxes a double per frame (ADR-0005 rule 1).
 */
export const SILENT_BLOCK = new Float32Array(MAX_BLOCK_FRAMES)
