import { MAX_BLOCK_FRAMES } from '../block'

/*
 * The 2× halfband pair and the oversampler that wraps a node's core in it (ADR-0011 rule 3).
 *
 * A halfband here is polyphase IIR: two chains of first-order allpass sections, run at the lower rate, whose sum is an elliptic
 * lowpass at the higher rate with its band edges mirrored about a quarter of that rate. Going up, one input frame gives two
 * output frames, the first chain's output then the second's. Going down, two input frames give one, the mean of the first
 * chain fed the second frame and the second chain fed the first; that pairing makes the round trip one allpass at the base
 * rate (the two chains in series), so a signal that goes up and comes straight down keeps its level at every frequency and
 * only its phase moves.
 *
 * The first stage's design: a passband to 20 kHz at a 44.1 kHz base rate, the stopband from its mirror, 24.1 kHz, at least
 * 70 dB down (78.2 dB by its order, 13); at 48 kHz the same filter runs to 21.8 kHz and rejects from 26.2. The second stage,
 * from 2× to 4×, has a far wider transition to cover and three coefficients (83.3 dB). The coefficients are the design
 * script's output (`scripts/engine-harness/design-halfband.ts`, from `tests/harness/halfband-design.ts`), written out below;
 * the halfband's test checks that the design gives them bit for bit.
 *
 * **The round trip is an allpass, declared as latency 0.** Up and straight down again is the two chains in series at the base
 * rate: every frequency keeps its level and only its phase moves, with a group delay of 2.32 frames from DC to a few kHz that
 * grows near the top of the band, to 2.98 frames at 10 kHz and 8.44 at 20 kHz at 48 kHz (3.13 and 13.08 at 44.1 kHz, nearer
 * the band's edge; measured, `halfband.test.ts`). Nothing is compensated and the node declares no latency for it
 * (`HALFBAND_LATENCY` is 0): ADR-0011 rule 3's "near-zero latency at the cost of some phase shift". A delay of 2.3 frames is not
 * a whole frame count a `latencySamples` could state, and the top of the band would still be off by six more.
 *
 * **A dry path must take the same chains.** A node that mixes its input with its oversampled core's output (a dry/wet blend, a
 * parallel path) must run the dry side through an up and a down of the same oversampler (its own instance, with no core between),
 * or the sum is a comb of the allpass's phase against none: a 50/50 mix of an impulse and its round trip notches to below −60 dB
 * near 9.58 kHz at 48 kHz (−91.8 dB at 9584 Hz, read in steps of 1 Hz), and through the same chains it is flat.
 *
 * The kit's shape: the state of each direction of each stage is a `Float64Array` the caller makes in `create`, the functions
 * fill a caller's arrays over a block, and the loops keep the state in locals. The chains are feedback, so at a block's end a
 * state under 1e-20 is set to 0, and a NaN too (ADR-0005 rule 4). The base rate's side is the engine's `Float32Array`; the
 * higher rate's is `Float64Array`.
 */

/** The first stage's six coefficients, in rising order: the 1st, 3rd and 5th the first chain's, the others the second's. */
export const HALFBAND_COEFFICIENTS: readonly number[] = [
  0.06282492510444714, 0.22381639742037138, 0.42439855020719625, 0.6165594353837534, 0.7818857566237475, 0.9274844554444897,
]

/** The second stage's three (2× to 4×): the 1st and 3rd the first chain's, the 2nd the second's. */
export const HALFBAND_4X_COEFFICIENTS: readonly number[] = [0.07486076398735957, 0.29792699027484826, 0.6953522393861451]

/** The state of one direction (up or down) of the first stage: each chain's last input and each section's last output. */
export const HALFBAND_STATE = 8
/** The state of one direction of the second stage. */
export const HALFBAND_4X_STATE = 5

/** What an oversampled node declares as its latency (ADR-0005 `latencySamples`): none, since nothing is compensated (ADR-0011 rule 3). */
export const HALFBAND_LATENCY = 0

const FIRST = Float64Array.from(HALFBAND_COEFFICIENTS)
const SECOND = Float64Array.from(HALFBAND_4X_COEFFICIENTS)

/** Below this a chain's state is set to 0 at a block's end (ADR-0005 rule 4); a local, not an import, so it never boxes. */
const TINY = 1e-20

/**
 * The first stage up: `frames` frames of `input` at the base rate become `2 · frames` of `output` at twice it. `state` is
 * `HALFBAND_STATE` long, zeros at rest.
 */
export const upHalfband = (state: Float64Array, input: Float32Array, output: Float64Array, frames: number): void => {
  const c0 = FIRST[0] as number
  const c1 = FIRST[1] as number
  const c2 = FIRST[2] as number
  const c3 = FIRST[3] as number
  const c4 = FIRST[4] as number
  const c5 = FIRST[5] as number
  // The first chain (c0, c2, c4): its last input, then each section's last output; the same for the second (c1, c3, c5).
  let a0 = state[0] as number
  let a1 = state[1] as number
  let a2 = state[2] as number
  let a3 = state[3] as number
  let b0 = state[4] as number
  let b1 = state[5] as number
  let b2 = state[6] as number
  let b3 = state[7] as number
  for (let i = 0; i < frames; i++) {
    const x = input[i] as number
    const p = c0 * (x - a1) + a0
    a0 = x
    const q = c2 * (p - a2) + a1
    a1 = p
    const r = c4 * (q - a3) + a2
    a2 = q
    a3 = r
    const s = c1 * (x - b1) + b0
    b0 = x
    const t = c3 * (s - b2) + b1
    b1 = s
    const u = c5 * (t - b3) + b2
    b2 = t
    b3 = u
    output[2 * i] = r
    output[2 * i + 1] = u
  }
  state[0] = a0 >= TINY || a0 <= -TINY ? a0 : 0
  state[1] = a1 >= TINY || a1 <= -TINY ? a1 : 0
  state[2] = a2 >= TINY || a2 <= -TINY ? a2 : 0
  state[3] = a3 >= TINY || a3 <= -TINY ? a3 : 0
  state[4] = b0 >= TINY || b0 <= -TINY ? b0 : 0
  state[5] = b1 >= TINY || b1 <= -TINY ? b1 : 0
  state[6] = b2 >= TINY || b2 <= -TINY ? b2 : 0
  state[7] = b3 >= TINY || b3 <= -TINY ? b3 : 0
}

/**
 * The first stage down: `2 · frames` frames of `input` at twice the base rate become `frames` of `output` at the base rate.
 * `state` is `HALFBAND_STATE` long, zeros at rest, and not the up's.
 */
export const downHalfband = (state: Float64Array, input: Float64Array, output: Float32Array, frames: number): void => {
  const c0 = FIRST[0] as number
  const c1 = FIRST[1] as number
  const c2 = FIRST[2] as number
  const c3 = FIRST[3] as number
  const c4 = FIRST[4] as number
  const c5 = FIRST[5] as number
  let a0 = state[0] as number
  let a1 = state[1] as number
  let a2 = state[2] as number
  let a3 = state[3] as number
  let b0 = state[4] as number
  let b1 = state[5] as number
  let b2 = state[6] as number
  let b3 = state[7] as number
  for (let i = 0; i < frames; i++) {
    const even = input[2 * i] as number
    const odd = input[2 * i + 1] as number
    const p = c0 * (odd - a1) + a0
    a0 = odd
    const q = c2 * (p - a2) + a1
    a1 = p
    const r = c4 * (q - a3) + a2
    a2 = q
    a3 = r
    const s = c1 * (even - b1) + b0
    b0 = even
    const t = c3 * (s - b2) + b1
    b1 = s
    const u = c5 * (t - b3) + b2
    b2 = t
    b3 = u
    output[i] = 0.5 * (r + u)
  }
  state[0] = a0 >= TINY || a0 <= -TINY ? a0 : 0
  state[1] = a1 >= TINY || a1 <= -TINY ? a1 : 0
  state[2] = a2 >= TINY || a2 <= -TINY ? a2 : 0
  state[3] = a3 >= TINY || a3 <= -TINY ? a3 : 0
  state[4] = b0 >= TINY || b0 <= -TINY ? b0 : 0
  state[5] = b1 >= TINY || b1 <= -TINY ? b1 : 0
  state[6] = b2 >= TINY || b2 <= -TINY ? b2 : 0
  state[7] = b3 >= TINY || b3 <= -TINY ? b3 : 0
}

/** The second stage up, from twice the base rate to four times: `frames` frames of `input` become `2 · frames`. `HALFBAND_4X_STATE`. */
export const upHalfband4x = (state: Float64Array, input: Float64Array, output: Float64Array, frames: number): void => {
  const c0 = SECOND[0] as number
  const c1 = SECOND[1] as number
  const c2 = SECOND[2] as number
  let a0 = state[0] as number
  let a1 = state[1] as number
  let a2 = state[2] as number
  let b0 = state[3] as number
  let b1 = state[4] as number
  for (let i = 0; i < frames; i++) {
    const x = input[i] as number
    const p = c0 * (x - a1) + a0
    a0 = x
    const q = c2 * (p - a2) + a1
    a1 = p
    a2 = q
    const s = c1 * (x - b1) + b0
    b0 = x
    b1 = s
    output[2 * i] = q
    output[2 * i + 1] = s
  }
  state[0] = a0 >= TINY || a0 <= -TINY ? a0 : 0
  state[1] = a1 >= TINY || a1 <= -TINY ? a1 : 0
  state[2] = a2 >= TINY || a2 <= -TINY ? a2 : 0
  state[3] = b0 >= TINY || b0 <= -TINY ? b0 : 0
  state[4] = b1 >= TINY || b1 <= -TINY ? b1 : 0
}

/** The second stage down, from four times the base rate to twice: `2 · frames` frames of `input` become `frames`. `HALFBAND_4X_STATE`. */
export const downHalfband4x = (state: Float64Array, input: Float64Array, output: Float64Array, frames: number): void => {
  const c0 = SECOND[0] as number
  const c1 = SECOND[1] as number
  const c2 = SECOND[2] as number
  let a0 = state[0] as number
  let a1 = state[1] as number
  let a2 = state[2] as number
  let b0 = state[3] as number
  let b1 = state[4] as number
  for (let i = 0; i < frames; i++) {
    const even = input[2 * i] as number
    const odd = input[2 * i + 1] as number
    const p = c0 * (odd - a1) + a0
    a0 = odd
    const q = c2 * (p - a2) + a1
    a1 = p
    a2 = q
    const s = c1 * (even - b1) + b0
    b0 = even
    b1 = s
    output[i] = 0.5 * (q + s)
  }
  state[0] = a0 >= TINY || a0 <= -TINY ? a0 : 0
  state[1] = a1 >= TINY || a1 <= -TINY ? a1 : 0
  state[2] = a2 >= TINY || a2 <= -TINY ? a2 : 0
  state[3] = b0 >= TINY || b0 <= -TINY ? b0 : 0
  state[4] = b1 >= TINY || b1 <= -TINY ? b1 : 0
}

/**
 * What an oversampler wraps: a node's core, run over a block at the higher rate. A node implements it as a method and hands
 * itself to `Oversampler.run`, so no closure is made per block.
 */
export interface OversampledCore {
  /** Renders `frames` frames at the higher rate from `input` into `output`, both the oversampler's own arrays. */
  renderOversampled(input: Float64Array, output: Float64Array, frames: number): void
}

/**
 * A node's core at 2× or 4×: the input taken up through the halfband (`up`), the core run at the higher rate, its output taken
 * back down (`down`); 4× is the two stages in series. Made in `create`, with every array it needs for blocks of up to
 * `maxFrames` frames at the base rate (no call may ask for more). A node whose inputs are not audio (an oscillator, whose
 * parameters it steps up itself) writes into `output` and calls `down` alone.
 */
export class Oversampler {
  /** The core's input at the higher rate: `factor` frames for each frame at the base rate, filled by `up`. */
  readonly input: Float64Array
  /** The core's output at the higher rate, which `down` reads. */
  readonly output: Float64Array
  /** Between the two stages at 4×: twice the base rate. Empty at 2×. */
  private readonly middle: Float64Array
  private readonly upFirst = new Float64Array(HALFBAND_STATE)
  private readonly downFirst = new Float64Array(HALFBAND_STATE)
  private readonly upSecond = new Float64Array(HALFBAND_4X_STATE)
  private readonly downSecond = new Float64Array(HALFBAND_4X_STATE)

  constructor(
    /** 2 or 4. */
    readonly factor: number,
    maxFrames: number = MAX_BLOCK_FRAMES,
  ) {
    if (factor !== 2 && factor !== 4) throw new Error(`An oversampler runs at 2× or 4×, not ${factor}×`)
    this.input = new Float64Array(maxFrames * factor)
    this.output = new Float64Array(maxFrames * factor)
    this.middle = new Float64Array(factor === 4 ? maxFrames * 2 : 0)
  }

  /** `frames` frames of `input` at the base rate into `this.input`, `frames · factor` of them. */
  up(input: Float32Array, frames: number): void {
    if (this.factor === 2) {
      upHalfband(this.upFirst, input, this.input, frames)
    } else {
      upHalfband(this.upFirst, input, this.middle, frames)
      upHalfband4x(this.upSecond, this.middle, this.input, frames * 2)
    }
  }

  /** `frames · factor` frames of `this.output` down into `frames` of `output` at the base rate. */
  down(output: Float32Array, frames: number): void {
    if (this.factor === 2) {
      downHalfband(this.downFirst, this.output, output, frames)
    } else {
      downHalfband4x(this.downSecond, this.output, this.middle, frames * 2)
      downHalfband(this.downFirst, this.middle, output, frames)
    }
  }

  /** Up, `core` over `frames · factor` frames at the higher rate, down. `input` and `output` may be the same array. */
  run(core: OversampledCore, input: Float32Array, output: Float32Array, frames: number): void {
    this.up(input, frames)
    core.renderOversampled(this.input, this.output, frames * this.factor)
    this.down(output, frames)
  }

  /** Back to rest: every chain's state to 0. Allocates nothing. */
  reset(): void {
    this.upFirst.fill(0)
    this.downFirst.fill(0)
    this.upSecond.fill(0)
    this.downSecond.fill(0)
  }
}
