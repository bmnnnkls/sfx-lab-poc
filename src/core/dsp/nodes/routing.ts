import { LIVE_INPUTS } from '../types'

/*
 * What the four routing nodes share (ADR-0008 rule 11, I4b decisions 8, 9, 10 and 19): their type ids, the gain tables their fades
 * read, and the choice of the audio selector, the audio router and the audio switch, which moves one block late.
 *
 * **The choice** (`Choice`) is a block parameter: read at the block's last frame (a binding's, a route's, a curve's or a set's ramp's
 * end; the stepped index snapped), and at frame 0 in a node's first block (made, or reset at its voice's start from silence), which it
 * takes at once with no fade. Only the block's last call reads it (`ProcessContext.midBlock` false): a block its instrument splits at
 * its own note events is a call per segment, and the walk that wakes what a choice goes to runs once, at the block's end (I4b decision
 * 2). A choice that moves is **pending** for the rest of that block, in which the node goes on as it was and reports what it goes to as
 * live; its fade starts at the next block's start, when the engine has woken what it goes to, which then runs from that block's first
 * frame (the walk reads the live ports at the block's end). A choice that moves during a fade waits for
 * the fade's end, so a fade never turns round with a corner; the latest one read is the one taken. A choice that has not held for
 * `HOLD_SECONDS` reports every port live (the 50 ms rule), so CPU does not depend on a modulation's phase.
 *
 * **The fade** is the engine's switch fade (ADR-0008 rule 4, `instrument/switch-fade.ts`): a raised cosine over `fade` ms (0 to 100, 5
 * by default), the two gains summing to 1, so two copies of one signal pass at constant level. The crossfader's gains are equal power
 * (a quarter sine and its mirror). Both are read from tables here with the line between two entries, so no gain needs a call in a
 * frame loop (a `Math.cos` called out of line boxes its double).
 */

export const AUDIO_SELECTOR_TYPE = 'audioSelector'
export const AUDIO_ROUTER_TYPE = 'audioRouter'
export const CROSSFADER_TYPE = 'crossfader'
export const AUDIO_SWITCH_TYPE = 'audioSwitch'

/** The selector's inputs and the router's outputs: eight, fixed (I4b decision 8). An unwired port costs nothing. */
export const ROUTING_PORTS = 8

/** The fade of the selector, the router and the switch, in ms: 5 by default, 0 to 100 (I4b decision 9). */
export const ROUTING_FADE_MS = 5
export const MAX_ROUTING_FADE_MS = 100

/** A choice that has not held this long keeps every wired port live (ADR-0008 rule 11's 50 ms). */
export const HOLD_SECONDS = 0.05

/** The gain tables' steps over 0 to 1; each table has two entries more (its end, and one for the line from it). */
export const GAIN_STEPS = 4096

const tableOf = (gain: (x: number) => number): Float64Array => {
  const table = new Float64Array(GAIN_STEPS + 2)
  for (let i = 0; i <= GAIN_STEPS; i++) table[i] = gain(i / GAIN_STEPS)
  table[GAIN_STEPS + 1] = table[GAIN_STEPS] as number
  return table
}

/** The switch fade's gain at `x` of the fade: (1 − cos(π·x)) / 2, 0 at 0 and 1 at 1 exactly (`switch-fade.ts`'s `fadeGain`). */
export const RAISED_COSINE = tableOf((x) => (x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * x)))

/** sin(π·x / 2): the crossfader's gain on B at position `x`, and on A at 1 − `x` (equal power); 0 at 0, 1 at 1, √½ at ½. */
export const QUARTER_SINE = tableOf((x) => (x <= 0 ? 0 : x >= 1 ? 1 : Math.sin((Math.PI / 2) * x)))

/** No parameter buffers: a read of the value alone. */
const NO_BUFFERS: ReadonlyArray<Float32Array | null> = []

/** ADR-0003's name of the `k`th audio port of a side (`in`, `in2`, … or `out`, `out2`, …), from 0: what port `k` of a routing node is called. */
export const portId = (side: 'in' | 'out', k: number): string => (k === 0 ? side : `${side}${k + 1}`)

/** `DspNode.live`'s bit for output port `o`. */
export const OUTPUT_BIT = (o: number): number => 1 << (LIVE_INPUTS + o)

/**
 * The choice parameter `index` holds at frame `at` of the block (its buffer's frame where it moves in the block, else its value): rounded,
 * held to 0 to `count − 1`; one that is not a number keeps `fallback` (0 where there is none). Reads the double here, so only small
 * integers cross the call (a double handed to a call that is not inlined is boxed).
 */
export const choiceAt = (values: Float64Array, buffers: ReadonlyArray<Float32Array | null>, index: number, at: number, count: number, fallback: number): number => {
  const buffer = buffers[index]
  const value = buffer !== null && buffer !== undefined && at >= 0 ? (buffer[at] as number) : (values[index] as number)
  if (value - value !== 0) return fallback < 0 ? 0 : fallback
  const chosen = Math.round(value)
  return chosen < 0 ? 0 : chosen >= count ? count - 1 : chosen
}

/**
 * The choice of a selector, a router or a switch, and its fade (see the header). Every field is a small integer, so nothing boxes. A node
 * calls `begin` before its frames, moves `level` on in its loop while `target` is set (a frame of the fade per frame, up to `total`), and
 * calls `end` after them.
 */
export class Choice {
  /** The choice heard, and the fade's source while one runs; −1 before the first block. */
  current = -1
  /** Where a fade goes, −1 for none. */
  target = -1
  /** A choice read and not taken yet: its fade starts at the next block's start. −1 for none. */
  pending = -1
  /** Frames of the fade done, 0 to `total`. */
  level = 0
  total = 0
  /** Frames since the choice last moved, up to `hold`. */
  held = 0
  /** The choice a fade left, or an instant switch replaced, in this block: still read or written in it. −1 for none. */
  ended = -1
  /** `HOLD_SECONDS` in frames. */
  private hold = 0
  /** Frames per ms, read where a fade starts. */
  private framesPerMs = 0

  constructor(
    sampleRate: number,
    /** How many choices there are. */
    private readonly count: number,
  ) {
    this.hold = Math.max(1, Math.round(HOLD_SECONDS * sampleRate))
    this.held = this.hold
    this.framesPerMs = sampleRate / 1000
  }

  /** As made: no choice read yet, so the next block takes its choice at frame 0, at once. */
  reset(): void {
    this.current = -1
    this.target = -1
    this.pending = -1
    this.level = 0
    this.total = 0
    this.held = this.hold
    this.ended = -1
  }

  /**
   * Before a block: in the first block, the choice at its frame 0 (parameter `index` of `values`) taken at once; else a fade toward a choice
   * read in an earlier block begins at frame 0, over parameter `fade` in ms (0: the choice is taken at once, at the block's start).
   */
  begin(values: Float64Array, index: number, fade: number): void {
    this.ended = -1
    if (this.current < 0) {
      this.current = choiceAt(values, NO_BUFFERS, index, -1, this.count, 0)
      return
    }
    if (this.target >= 0 || this.pending < 0) return
    const fadeMs = values[fade] as number
    const ms = fadeMs > 0 ? (fadeMs < MAX_ROUTING_FADE_MS ? fadeMs : MAX_ROUTING_FADE_MS) : 0
    const total = Math.round(ms * this.framesPerMs)
    if (total <= 0) {
      this.ended = this.current
      this.current = this.pending
    } else {
      this.target = this.pending
      this.level = 0
      this.total = total
    }
    this.pending = -1
  }

  /**
   * After a call of `frames`: a fade that reached its end ends (its target is the choice heard); then, where the call is its block's last
   * (`midBlock` false), the choice at the block's last frame (parameter `index`) read: one that moves is pending, and the choice has held
   * for none of `HOLD_SECONDS`. A segment before a block's last reads nothing: its frames count as held.
   */
  end(values: Float64Array, buffers: ReadonlyArray<Float32Array | null>, index: number, frames: number, midBlock: boolean): void {
    if (this.target >= 0 && this.level >= this.total) {
      this.ended = this.current
      this.current = this.target
      this.target = -1
    }
    const settled = this.target >= 0 ? this.target : this.current
    const latest = this.pending >= 0 ? this.pending : settled
    const read = midBlock ? latest : choiceAt(values, buffers, index, frames - 1, this.count, latest)
    if (read !== latest) {
      this.pending = read === settled ? -1 : read
      this.held = 0
    } else if (this.held < this.hold) {
      const held = this.held + frames
      this.held = held < this.hold ? held : this.hold
    }
  }

  /** The choices read or written from here on, a bit each (this block's too); `all` while the choice has not held `HOLD_SECONDS`. */
  bits(all: number): number {
    if (this.held < this.hold) return all
    let bits = 1 << this.current
    if (this.target >= 0) bits |= 1 << this.target
    if (this.pending >= 0) bits |= 1 << this.pending
    if (this.ended >= 0) bits |= 1 << this.ended
    return bits
  }
}
