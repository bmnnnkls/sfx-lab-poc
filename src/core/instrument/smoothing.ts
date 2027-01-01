import { MAX_BLOCK_FRAMES, type ScaleTable, clampOnScale, denormInPlace, isStraightScale, normLane } from '../dsp'

/*
 * Smoothing (ADR-0004 "Rates and smoothing" rule 4): a value set from outside the graph (a command, an override, a lane
 * handing its value back) does not step; it starts a ramp from where the value is to the new one, over the parameter's
 * `smoothMs` (ADR-0005; 10 ms by default, 0 for one that jumps), counted in frames across blocks, linear on the knob's scale:
 * a cutoff or a frequency glides by equal intervals, a linear parameter by equal steps of its own unit. A set during a ramp
 * starts a new one from where it is. `LinearRamp` is that line, written into a buffer a block at a time; the executor's
 * `Automation` keeps one per parameter, route depth and graph, written once per block for every voice, and the channel strip
 * one for its volume, its pan and each send, whose knobs are linear.
 *
 * Nothing here allocates once made, and no double passes through an argument (a value comes in an array element, ADR-0005
 * rule 1).
 */

/** Frames of a ramp of `smoothMs` at `sampleRate`: 480 for 10 ms at 48 kHz; 0 for a value that jumps. */
export const smoothingFrames = (smoothMs: number, sampleRate: number): number => (smoothMs > 0 ? Math.max(1, Math.round((smoothMs * sampleRate) / 1000)) : 0)

/** The ramp time of a mixer level: the parameters' default (ADR-0004 "Rates and smoothing" rule 4). */
export const MIXER_SMOOTH_MS = 10

/**
 * `state` slots: the value at the last frame written (or set), where a new ramp starts; the ramp's start and its distance in
 * the parameter's unit; its end, which is also the value the parameter holds while no ramp runs; and on a knob that isn't
 * straight, its start and distance in positions (0 to 1, `norm`).
 */
export const RAMP_HELD = 0
const FROM = 1
const DELTA = 2
export const RAMP_TO = 3
const AT = 4
const MOVE = 5
const HELD = RAMP_HELD
const TO = RAMP_TO

/** Where a block of a ramp is worked out before it is copied out (no ramp is worked out inside another). */
const SCRATCH = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * One value's ramp. Frame `k` of it (from 1, the first frame after the set) is `k / total` of the way, on the knob's scale:
 * `from + delta × k / total` on a straight knob, the position `at + move × k / total` mapped back through `exp2` on a logarithmic
 * or exponential one, its ends moved onto the knob's range first. From frame `total` on it is the new value itself, bit for
 * bit. `fill` writes a block of it, `peek` the frames ahead without moving on; a block after the ramp's last frame ends it.
 */
export class LinearRamp {
  readonly state = new Float64Array(6)
  /** The ramp's length in frames; 0: every set jumps. */
  readonly total: number
  /** Frames written since the set; below 0 while the set waits for its frame (`handBack`). */
  private done = 0
  /** A set is being followed: `fill` has frames to write, or has written the last and has yet to say so. */
  active = false
  /**
   * The knob's mapping, or null for a straight one. Read when a ramp starts (a control's, which follows the instance's own range
   * and curve, is refilled then: `Automation`); a ramp keeps the mapping it started with.
   */
  private readonly scale: ScaleTable | null
  /** This ramp moves in positions (`AT`, `MOVE`). */
  private onKnob = false
  /** The two ends, mapped to positions when a ramp starts. */
  private readonly ends = new Float64Array(2)

  constructor(total: number, initial: Float64Array, index: number, scale: ScaleTable | null = null) {
    this.total = total
    this.scale = scale
    this.state[HELD] = initial[index] as number
    this.state[TO] = initial[index] as number
  }

  /**
   * A value set from outside, in `values[index]`: a ramp to it from where the value is, or, with `smooth` false or a `total` of
   * 0, the value at once. A value equal to the one the ramp already goes to changes nothing (an override sent again).
   */
  set(values: Float64Array, index: number, smooth: boolean): void {
    const state = this.state
    const value = values[index] as number
    if (!smooth || this.total === 0) {
      this.hold(values, index)
      return
    }
    if (value === state[TO]) return
    this.start(values, index)
  }

  /**
   * A lane handing its value back inside a planning horizon: `values[0]` is where the lane left the value, `values[1]` the value
   * handed back, and `values[2]` the frame of the coming block the ramp starts after (the frames before it are the lane's). With
   * `smooth` false or a `total` of 0, the value at once.
   */
  handBack(values: Float64Array, smooth: boolean): void {
    this.hold(values, 0)
    if (!smooth || this.total === 0 || values[1] === values[0]) {
      this.hold(values, 1)
      return
    }
    this.start(values, 1)
    this.done = -(values[2] as number)
  }

  private start(values: Float64Array, index: number): void {
    const state = this.state
    const value = values[index] as number
    const from = state[HELD] as number
    state[FROM] = from
    state[DELTA] = value - from
    state[TO] = value
    this.done = 0
    this.active = true
    this.onKnob = false
    const scale = this.scale
    if (scale === null || isStraightScale(scale)) return
    const ends = this.ends
    ends[0] = from
    ends[1] = value
    // An end off the knob's range (a float32 frame a hair past it, a value set beyond it) moves from or to the knob's end: the
    // path is the knob's, and the ends themselves are the values exactly (`work`), as the node clamps the rest.
    clampOnScale(scale, ends, 0)
    clampOnScale(scale, ends, 1)
    normLane(scale, ends, 2)
    const at = ends[0] as number
    const to = ends[1] as number
    if (at - at !== 0 || to - to !== 0) return
    state[AT] = at
    state[MOVE] = to - at
    this.onKnob = true
  }

  /** The value is `values[index]` from now on, with no ramp: a jump, or a curve that took the value over. */
  hold(values: Float64Array, index: number): void {
    const state = this.state
    state[HELD] = values[index] as number
    state[TO] = values[index] as number
    this.done = this.total
    this.active = false
  }

  /**
   * The next `frames` frames of the ramp into `into`, and true; false, writing nothing, once the last frame has been written
   * in an earlier block (the ramp is over, the value is `target` from here on, and `active` turns false).
   */
  fill32(into: Float32Array, frames: number): boolean {
    if (this.done >= this.total) {
      this.active = false
      return false
    }
    this.work(this.done + 1, frames)
    const scratch = SCRATCH
    for (let i = 0; i < frames; i++) into[i] = scratch[i] as number
    this.advance(frames)
    return true
  }

  /** `fill32` into doubles. */
  fill64(into: Float64Array, frames: number): boolean {
    if (this.done >= this.total) {
      this.active = false
      return false
    }
    this.work(this.done + 1, frames)
    const scratch = SCRATCH
    for (let i = 0; i < frames; i++) into[i] = scratch[i] as number
    this.advance(frames)
    return true
  }

  /**
   * The frames `fill` would write, `ahead` frames on, into `into[at, at + count)`, without moving on: a curve that takes the
   * value over in a coming block carries the ramp in its frames before the lane's first one, so where a render is split never
   * matters. After the ramp's end they are its value.
   */
  peek64(into: Float64Array, at: number, ahead: number, count: number): void {
    this.work(this.done + ahead + 1, count)
    const scratch = SCRATCH
    for (let i = 0; i < count; i++) into[at + i] = scratch[i] as number
  }

  /**
   * The ramp `frames` further on without writing it (a value read only at the block's end: a block-rate route's depth; or a
   * block whose curve carried the ramp's frames), and true; false once it is over, as `fill32`.
   */
  skip(frames: number): boolean {
    if (this.done >= this.total) {
      this.active = false
      return false
    }
    this.advance(frames)
    return true
  }

  /** Frames `first` to `first + count − 1` of the ramp into `SCRATCH`: before frame 1 its start, from `total` on its end. */
  private work(first: number, count: number): void {
    const state = this.state
    const total = this.total
    const scratch = SCRATCH
    const from = state[FROM] as number
    const to = state[TO] as number
    if (this.onKnob) {
      const at = state[AT] as number
      const move = state[MOVE] as number
      for (let i = 0; i < count; i++) {
        const k = first + i
        scratch[i] = k <= 0 ? at : k >= total ? at + move : at + (move * k) / total
      }
      denormInPlace(this.scale as ScaleTable, scratch, count)
      // The ends exactly: the value the ramp started from, and the value set.
      for (let i = 0; i < count; i++) {
        const k = first + i
        if (k <= 0) scratch[i] = from
        else if (k >= total) scratch[i] = to
      }
      return
    }
    const delta = state[DELTA] as number
    for (let i = 0; i < count; i++) {
      const k = first + i
      scratch[i] = k <= 0 ? from : k >= total ? to : from + (delta * k) / total
    }
  }

  private advance(frames: number): void {
    const state = this.state
    const done = this.done + frames
    this.done = done
    if (done >= this.total) state[HELD] = state[TO] as number
    else {
      this.work(done, 1)
      state[HELD] = SCRATCH[0] as number
    }
  }
}
