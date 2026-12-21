import { type Channels, MAX_BLOCK_FRAMES, type SendSink } from '../dsp'
import { INSTALL_FADE_SECONDS } from '../instrument'

/**
 * How long the output fades down before an install that ducks, and back up after it (I4a decision 8): the same 5 ms as a new node's
 * inputs fade in over (`INSTALL_FADE_SECONDS`).
 */
export const DUCK_SECONDS = INSTALL_FADE_SECONDS

/**
 * The dip over a graph's install (ADR-0010 rule 3, I4a decisions 7 and 8), on the output of the graph that swaps: an instrument's mix
 * before its insert graph and its tap, an insert graph's output before the strip, the master's output, and what an insert graph's
 * *Send* nodes hand to the return tracks (`sends`). `down` fades it linearly to 0 over 5 ms, where it stays (`silent`) until its owner
 * installs at a block's edge, and `up` fades it back over 5 ms, from wherever it is: a build replaced while the output fades lets it
 * come back up without a step, and the next one turns it down again from there. At rest it leaves the output as it is, bit for bit.
 * Allocates nothing once made (a *Send* hands two channels; a source of another count would grow the scratch once).
 */
export class Duck {
  /** The fade's length in frames. */
  readonly total: number
  /** Where the gain is, in frames of the fade: the gain is `level / total`, 1 at rest. */
  private level: number
  /** −1 fading down (or held at 0), +1 fading up, 0 at rest. */
  private direction = 0
  /** The gain at each frame of the block being rendered (`prepare`), while the duck moves. */
  private readonly gains = new Float64Array(MAX_BLOCK_FRAMES)
  /** `prepare` has filled `gains` for the block, which `apply` uses and then moves the level on. */
  private prepared = false
  /** What *Send* nodes hand out, through the block's gains, while the duck moves (`sendsThrough`). */
  private readonly sends = new DuckedSends(this.gains)

  constructor(sampleRate: number) {
    this.total = Math.max(1, Math.round(DUCK_SECONDS * sampleRate))
    this.level = this.total
  }

  /** Faded all the way down: an install may happen at the next block's edge. */
  get silent(): boolean {
    return this.level === 0
  }

  /** At rest: nothing ducked. */
  get idle(): boolean {
    return this.direction === 0
  }

  /** Starts (or goes on with) the fade to 0. */
  down(): void {
    this.direction = -1
  }

  /** Fades back up from where the gain is; at full level (a `down` no frame has followed yet), back at rest. */
  up(): void {
    this.direction = this.level < this.total ? 1 : 0
  }

  /**
   * The block's gains, frame by frame, before the graph renders (the level moves a frame of the fade per frame, then holds); false at
   * rest, when there are none.
   */
  prepare(frames: number): boolean {
    const direction = this.direction
    if (direction === 0) return false
    const total = this.total
    const step = 1 / total
    const gains = this.gains
    let level = this.level
    for (let i = 0; i < frames; i++) {
      level += direction
      if (level < 0) level = 0
      else if (level > total) level = total
      gains[i] = level * step
    }
    this.prepared = true
    return true
  }

  /**
   * The sink the graph's *Send* nodes add into for the block: `sink` itself at rest, or one that adds through the block's gains, so a
   * return track dips with the graph's output (call `prepare` first).
   */
  sendsThrough(sink: SendSink | undefined): SendSink | undefined {
    if (!this.prepared || sink === undefined) return sink
    this.sends.sink = sink
    return this.sends
  }

  /** The gain through `frames` frames of `channels`, in place, and the level moved on; `prepare`d first unless it was. */
  apply(channels: Channels, frames: number): void {
    if (!this.prepared && !this.prepare(frames)) return
    const gains = this.gains
    for (let c = 0; c < channels.length; c++) {
      const channel = channels[c] as Float32Array
      for (let i = 0; i < frames; i++) channel[i] = (channel[i] as number) * (gains[i] as number)
    }
    this.prepared = false
    let level = this.level + this.direction * frames
    if (level <= 0) level = 0
    else if (level >= this.total) {
      level = this.total
      this.direction = 0
    }
    this.level = level
  }
}

/** A send sink that adds each source through the duck's gains for the block, from a scratch of its own (the source is the sender's). */
class DuckedSends implements SendSink {
  sink: SendSink | null = null
  /** Scratch lists by channel count: two made here (a *Send* always hands two), another the first time that count is sent. */
  private readonly lists: Float32Array[][] = []

  constructor(private readonly gains: Float64Array) {
    this.lists[2] = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  }

  add(trackId: string, source: Channels, amount: number, frames: number, offset = 0): void {
    const count = source.length
    let list = this.lists[count]
    if (list === undefined) {
      list = Array.from({ length: count }, () => new Float32Array(MAX_BLOCK_FRAMES))
      this.lists[count] = list
    }
    const gains = this.gains
    for (let c = 0; c < count; c++) {
      const from = source[c] as Float32Array
      const to = list[c] as Float32Array
      for (let i = 0; i < frames; i++) to[i] = (from[i] as number) * (gains[i] as number)
    }
    ;(this.sink as SendSink).add(trackId, list, amount, frames, offset)
  }
}
