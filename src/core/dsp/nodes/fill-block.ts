import { MAX_BLOCK_FRAMES } from '../block'

/**
 * Writes one value into the first frames of an output, block after block, without `Float32Array.fill`, which boxes a double
 * that is not a small integer (about 16 bytes a call, ADR-0005 rule 1). It keeps a block filled with the value, refilled by
 * a loop when the value changes (`Object.is`, so -0 stays -0), and copies it whole with `set` for a full block; a shorter
 * one is written by a loop. One per output, made in `create`.
 */
export class ConstantBlock {
  private readonly block = new Float32Array(MAX_BLOCK_FRAMES)
  /** The value the block holds, in an element: a field that takes a fraction every block can box it on each store. */
  private readonly current = new Float64Array(1)

  write(out: Float32Array, value: number, frames: number): void {
    if (!Object.is(value, this.current[0])) {
      this.current[0] = value
      const block = this.block
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) block[i] = value
    }
    if (frames === MAX_BLOCK_FRAMES && out.length === MAX_BLOCK_FRAMES) out.set(this.block)
    else for (let i = 0; i < frames; i++) out[i] = value
  }

  /**
   * `write` with the value in `values[index]`: where the call may stay out of line (the Note node's, after many node types
   * have run), a double passed as an argument would be boxed every block. The same writes.
   */
  writeAt(out: Float32Array, values: Float64Array, index: number, frames: number): void {
    const value = values[index] as number
    if (!Object.is(value, this.current[0])) {
      this.current[0] = value
      const block = this.block
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) block[i] = value
    }
    if (frames === MAX_BLOCK_FRAMES && out.length === MAX_BLOCK_FRAMES) out.set(this.block)
    else for (let i = 0; i < frames; i++) out[i] = value
  }
}
