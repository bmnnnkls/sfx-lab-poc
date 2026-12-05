import { ADAA_STATE, tanhAdaa, tanhAdaaAt } from '../../src/core/dsp/aa/adaa'
import { Oversampler } from '../../src/core/dsp/aa/halfband'
import { createRng } from '../../src/core/dsp/random'
import { BLOCK_SIZE } from './cpu'
import type { KitCase } from './cpu-kit'

/*
 * The kit's rows for the shapers and the oversampler: `kit/adaa-tanh` (the block form), `kit/adaa-tanh-at` (the per-frame form
 * inside a node-like frame loop, as the filter's drive will run it), `kit/halfband-2x`, `kit/halfband-4x`. Each runs its helper
 * over the same blocks of seeded input again and again, the arrays made here, so `run` allocates nothing.
 */

/** How many different blocks of input a case cycles through: enough that no branch is learned from one block's values. */
const BLOCKS = 16

/** `BLOCKS` blocks of seeded noise, from −`peak` to `peak`. */
const noise = (seed: number, peak: number): Float64Array => {
  const rng = createRng(seed)
  const values = new Float64Array(BLOCKS * BLOCK_SIZE)
  for (let i = 0; i < values.length; i++) values[i] = peak * (2 * rng.next() - 1)
  return values
}

/** `values` cut into its blocks, as views made once (a `subarray` in `run` would allocate a view a block). */
const blocksOf = <T extends Float32Array | Float64Array>(values: T): T[] => {
  const views: T[] = []
  for (let b = 0; b < BLOCKS; b++) views.push(values.subarray(b * BLOCK_SIZE, (b + 1) * BLOCK_SIZE) as T)
  return views
}

/** The curve on noise at +18 dB (a peak of 7.9), where both of its paths run: the quotient, and the midpoint now and then. */
class AdaaTanhCase implements KitCase {
  readonly id = 'kit/adaa-tanh'
  readonly what = 'tanh with first-order ADAA, 128 frames of noise at a peak of 7.9 (+18 dB)'
  private readonly inputs = blocksOf(noise(1, 10 ** (18 / 20)))
  private readonly output = new Float64Array(BLOCK_SIZE)
  private readonly state = new Float64Array(ADAA_STATE)
  private block = 0

  run(blocks: number): void {
    for (let b = 0; b < blocks; b++) {
      tanhAdaa(this.state, this.inputs[this.block] as Float64Array, this.output, BLOCK_SIZE)
      this.block = (this.block + 1) % BLOCKS
    }
  }
}

/**
 * The curve frame by frame through `tanhAdaaAt`, in a loop that does other per-frame work around it (a gain before the curve and
 * one after, as a drive does), in a method called once a block, so V8 optimises it as it does a node's `process` (`kit-edges.ts`'s
 * `SineBlock` says why). The probe's row for it is the check that the in-place form passes no double.
 */
class AdaaTanhAtCase implements KitCase {
  readonly id = 'kit/adaa-tanh-at'
  readonly what = 'tanh with first-order ADAA frame by frame (tanhAdaaAt) in a node-like loop, 128 frames of noise at +18 dB'
  private readonly inputs = blocksOf(noise(1, 10 ** (18 / 20)))
  private readonly values = new Float64Array(BLOCK_SIZE)
  private readonly output = new Float32Array(BLOCK_SIZE)
  private readonly state = new Float64Array(ADAA_STATE)
  /** The gain before the curve and after it, as doubles in an array (a double field can box, `gotchas.md`). */
  private readonly gains = Float64Array.of(1.25, 0.8)
  private block = 0

  run(blocks: number): void {
    for (let b = 0; b < blocks; b++) {
      this.render(this.inputs[this.block] as Float64Array)
      this.block = (this.block + 1) % BLOCKS
    }
  }

  private render(input: Float64Array): void {
    const values = this.values
    const output = this.output
    const state = this.state
    const before = this.gains[0] as number
    const after = this.gains[1] as number
    for (let j = 0; j < BLOCK_SIZE; j++) {
      values[j] = before * (input[j] as number)
      tanhAdaaAt(state, values, j)
      output[j] = after * (values[j] as number)
    }
  }
}

/**
 * The oversampler's two directions over a block, with no core between them: 128 frames up into its input, and its output (noise
 * written once) down into 128 frames. What a node pays to run its core at `factor` times the rate, beside the core itself.
 */
class HalfbandCase implements KitCase {
  readonly id: string
  readonly what: string
  private readonly oversampler: Oversampler
  private readonly inputs: Float32Array[]
  private readonly output = new Float32Array(BLOCK_SIZE)
  private block = 0

  constructor(factor: number) {
    this.id = `kit/halfband-${factor}x`
    this.what = `the halfband up and down at ${factor}x, 128 frames of noise each way, no core`
    this.oversampler = new Oversampler(factor)
    this.inputs = blocksOf(Float32Array.from(noise(2, 0.5)))
    this.oversampler.output.set(noise(3, 0.5).subarray(0, BLOCK_SIZE * factor))
  }

  run(blocks: number): void {
    for (let b = 0; b < blocks; b++) {
      this.oversampler.up(this.inputs[this.block] as Float32Array, BLOCK_SIZE)
      this.oversampler.down(this.output, BLOCK_SIZE)
      this.block = (this.block + 1) % BLOCKS
    }
  }
}

/** The four rows, in this order. */
export const shaperKitCases = (): KitCase[] => [new AdaaTanhCase(), new AdaaTanhAtCase(), new HalfbandCase(2), new HalfbandCase(4)]
