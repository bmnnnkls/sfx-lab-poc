import { MAX_BLOCK_FRAMES } from '../block'

/**
 * Writes one value into the first frames of an output, block after block, without `Float32Array.fill`, which boxes a double
 * that is not a small integer (about 16 bytes a call, ADR-0005 rule 1). It keeps a block filled with the value, refilled by
 * a loop when the value changes (`Object.is`, so -0 stays -0), and copies it whole with `set` for a full block; a shorter
 * one is written by a loop. One per output, made in `create`.
 */
export class ConstantBlock {
  private readonly block = new Float32Array(MAX_BLOCK_FRAMES)
  private value = 0

  write(out: Float32Array, value: number, frames: number): void {
    if (!Object.is(value, this.value)) {
      this.value = value
      const block = this.block
      for (let i = 0; i < MAX_BLOCK_FRAMES; i++) block[i] = value
    }
    if (frames === MAX_BLOCK_FRAMES && out.length === MAX_BLOCK_FRAMES) out.set(this.block)
    else for (let i = 0; i < frames; i++) out[i] = value
  }
}
