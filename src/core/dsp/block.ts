/** Samples per processing block; every buffer a node reads or writes is this long (twice that for stereo). */
export const MAX_BLOCK_FRAMES = 128

/**
 * A block of silence, never written: a node reads an unconnected input through it (`io.inputs[i]?.[0] ?? SILENT_BLOCK`,
 * once per block) instead of `input?.[i] ?? 0` per frame, which boxes a double per frame (ADR-0005 rule 1).
 */
export const SILENT_BLOCK = new Float32Array(MAX_BLOCK_FRAMES)
