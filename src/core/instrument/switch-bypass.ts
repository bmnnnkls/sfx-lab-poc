import { type DownmixMatrix, MAX_BLOCK_FRAMES } from '../dsp'
import type { RunningSum } from './executor'

/*
 * A node's bypass pairs, running (ADR-0008 rule 2, ADR-0005 `bypass` and `latencySamples`; I4b decision 7): what a bypassed node puts
 * out on each paired output while its switch is off or fading. Each pair passes its input to its output, through the downmix table where
 * their widths differ (ADR-0006: *Pan*'s mono in and stereo out heard in both channels, *Downmix*'s wider in folded), and delayed by the
 * node's `latencySamples` so a parallel dry path stays aligned (a line per pair, at the output's width, made with the node).
 *
 * With no latency and the same width the pass is a copy of each input channel into its output, one `set` per channel per block. A line
 * is fed every block the stage reaches its node, whatever its switch says, so it holds the input's last frames whenever the bypass is
 * heard (a switch into bypass, or an install that makes an inactive node bypassed); a line not fed in the block before (a voice that did
 * not sound, a reset) starts from silence. Its readers read the paired output as they read any running output (`switch.ts`). Nothing
 * here allocates in a block.
 */

/** A delay line per output channel of a pair (`latency` frames), and where it writes next and the stage's clock it expects next. */
export class BypassLine {
  /** Per output channel, a ring of `latency + MAX_BLOCK_FRAMES` frames: a block's writes never reach what it still reads. */
  readonly rings: readonly Float32Array[]
  /** [the next write's index in the rings, the stage's clock at the next block's start when it was fed in the last one] */
  readonly at = new Float64Array(2)

  constructor(
    readonly latency: number,
    channels: number,
  ) {
    this.rings = Array.from({ length: channels }, () => new Float32Array(latency + MAX_BLOCK_FRAMES))
    this.at[1] = Number.NaN
  }

  /** Back to silence (a voice reset). Allocates nothing. */
  clear(): void {
    const rings = this.rings
    for (let c = 0; c < rings.length; c++) (rings[c] as Float32Array).fill(0)
    this.at[0] = 0
  }
}

/** One pair of one copy of a node: every channel of its input buffer and of its output buffer, the table between them, its line. */
export interface BypassPair {
  readonly inputs: readonly Float32Array[]
  readonly outputs: readonly Float32Array[]
  /** The downmix table's matrix from the input's width to the output's (ADR-0006), null where they are the same. */
  readonly matrix: DownmixMatrix | null
  /** Null when the node declares no latency. */
  readonly line: BypassLine | null
  /**
   * What the pair is, across installs: its ports and its input's wiring (a node's), or its part's identity (`PlanScopePair.key`, a use's).
   * A kept node or use keeps a pair's line only for the pair with the same key: a line holds what its own input fed it.
   */
  readonly key: string
}

/** A copy of a node's pairs (`PlanBypass`), and the sums of its own that write their inputs, which run while it passes them. */
export class RunningBypass {
  /** The node's sums whose target is a pair's input: set once the node's sums are made (`StageBuild.step`). */
  sums: readonly RunningSum[] = []
  /**
   * While a use around the node fades its inner inputs (`innerInputGains`), set for the node's block: each line takes its whole input at
   * these gains, so what it keeps comes up and goes down unheard, as a running node's input does (ADR-0008 rule 3). Null otherwise.
   */
  inGains: Float64Array | null = null

  constructor(
    readonly pairs: readonly BypassPair[],
    /** Some pair has a line: the node's pair inputs are read every block, to feed it. */
    readonly latent: boolean,
  ) {}
}

/** A pair's source for one output channel, when it is not its input's view: shared by every node (filled just before it is read). */
const SOURCE = new Float32Array(MAX_BLOCK_FRAMES)

/**
 * Output channel `o`'s source of `pair` for a block of `frames`: the input's channel `o` itself (the same width, no line), or its
 * downmix (`SOURCE`), through the line when it has one (written at `start`, read `latency` frames back). Does not move the line on
 * (`moveLines`): every channel of a block writes at the same place.
 */
const sourceOf = (pair: BypassPair, o: number, frames: number, inGains: Float64Array | null): Float32Array => {
  const matrix = pair.matrix
  const line = pair.line
  if (matrix === null && line === null) return pair.inputs[o] as Float32Array
  const source = SOURCE
  if (matrix === null) {
    const input = pair.inputs[o] as Float32Array
    for (let i = 0; i < frames; i++) source[i] = input[i] as number
  } else {
    // `downmixInto`'s taps and arithmetic for row `o` (its average for stereo into mono).
    const inputs = pair.inputs
    if (matrix.average) {
      const left = inputs[0] as Float32Array, right = inputs[1] as Float32Array
      for (let i = 0; i < frames; i++) source[i] = ((left[i] as number) + (right[i] as number)) * 0.5
    } else {
      const { tapStart, tapInput, tapGain } = matrix
      const first = tapStart[o] as number, end = tapStart[o + 1] as number
      for (let i = 0; i < frames; i++) {
        let sum = 0
        for (let t = first; t < end; t++) sum += (tapGain[t] as number) * ((inputs[tapInput[t] as number] as Float32Array)[i] as number)
        source[i] = sum
      }
    }
  }
  if (line !== null) {
    const ring = line.rings[o] as Float32Array
    const size = ring.length
    const latency = line.latency
    let write = line.at[0] as number
    let read = write - latency
    if (read < 0) read += size
    for (let i = 0; i < frames; i++) {
      ring[write] = inGains === null ? (source[i] as number) : (source[i] as number) * (inGains[i] as number)
      source[i] = ring[read] as number
      if (++write === size) write = 0
      if (++read === size) read = 0
    }
  }
  return source
}

/**
 * Before a block whose pairs' sources are read, at the stage's clock `clock`: a line not fed in the block before starts from silence
 * (what it holds is from before a gap). Allocates nothing.
 */
const readyLines = (bypass: RunningBypass, clock: number): void => {
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const line = (pairs[p] as BypassPair).line
    if (line !== null && line.at[1] !== clock) line.clear()
  }
}

/** After a block of `frames` whose pairs' sources were read at the stage's clock `clock`: each line moved on, expecting the next block. */
const moveLines = (bypass: RunningBypass, frames: number, clock: number): void => {
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const line = (pairs[p] as BypassPair).line
    if (line === null) continue
    line.at[0] = ((line.at[0] as number) + frames) % ((line.rings[0] as Float32Array).length)
    line.at[1] = clock + frames
  }
}

/** A running node's block: its lines fed (their output not read), so they hold the input's last frames when the bypass is heard. */
export const feedLines = (bypass: RunningBypass, frames: number, clock: number): void => {
  readyLines(bypass, clock)
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p] as BypassPair
    if (pair.line === null) continue
    for (let o = 0; o < pair.outputs.length; o++) sourceOf(pair, o, frames, bypass.inGains)
  }
  moveLines(bypass, frames, clock)
}

/**
 * Each paired output is its source (`gain` 1), or its source scaled by `gain`, or frame by frame by `gains` (`gain` below 0): an off
 * node's leftover (ADR-0008 rule 2), whole or fading between two leftovers at an install. Same width and no line at a gain of 1: one
 * `set` per channel. Allocates nothing.
 */
export const passPairs = (bypass: RunningBypass, frames: number, clock: number, gain: number, gains: Float64Array): void => {
  readyLines(bypass, clock)
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p] as BypassPair
    const outputs = pair.outputs
    for (let o = 0; o < outputs.length; o++) {
      const out = outputs[o] as Float32Array
      const source = sourceOf(pair, o, frames, bypass.inGains)
      if (gain === 1) {
        if (source.length === out.length) out.set(source)
        else for (let i = 0; i < frames; i++) out[i] = source[i] as number
      } else if (gain >= 0) for (let i = 0; i < frames; i++) out[i] = (source[i] as number) * gain
      else for (let i = 0; i < frames; i++) out[i] = (source[i] as number) * (gains[i] as number)
    }
  }
  moveLines(bypass, frames, clock)
}

/**
 * A fading node's paired outputs, after it has run (ADR-0008 rule 4): at each frame its output at the fade's gain (`gains`) and the
 * leftover at the rest (its source at `gain`, or frame by frame at `leftovers` for `gain` below 0), so the fade into bypass mixes the
 * processed output down and the pair's source up, and out of bypass the other way. At full gain the output is as the node made it, at
 * none the leftover alone. Allocates nothing.
 */
export const mixPairs = (bypass: RunningBypass, frames: number, clock: number, gains: Float64Array, gain: number, leftovers: Float64Array): void => {
  readyLines(bypass, clock)
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const pair = pairs[p] as BypassPair
    const outputs = pair.outputs
    for (let o = 0; o < outputs.length; o++) {
      const out = outputs[o] as Float32Array
      const source = sourceOf(pair, o, frames, bypass.inGains)
      for (let i = 0; i < frames; i++) {
        const g = gains[i] as number
        if (g >= 1) continue
        const left = (source[i] as number) * (gain >= 0 ? gain : (leftovers[i] as number))
        out[i] = g <= 0 ? left : (out[i] as number) * g + left * (1 - g)
      }
    }
  }
  moveLines(bypass, frames, clock)
}

/** Every paired output, every frame, to 0: once, when the pairs stop passing (an install that leaves the inactive node off). */
export const clearPairs = (bypass: RunningBypass): void => {
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const outputs = (pairs[p] as BypassPair).outputs
    for (let o = 0; o < outputs.length; o++) (outputs[o] as Float32Array).fill(0)
  }
}

/**
 * Every line of the pairs starts from silence at its next block, as after a gap (`readyLines`): a voice that starts from silence holds
 * nothing of its last note, whose clock its idle copy did not move on. Allocates nothing.
 */
export const restartLines = (bypass: RunningBypass): void => {
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) {
    const line = (pairs[p] as BypassPair).line
    if (line !== null) line.at[1] = Number.NaN
  }
}

/** Every line of the pairs to silence (a voice reset). */
export const clearLines = (bypass: RunningBypass): void => {
  const pairs = bypass.pairs
  for (let p = 0; p < pairs.length; p++) (pairs[p] as BypassPair).line?.clear()
}
