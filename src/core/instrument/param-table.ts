import { type ScaleTable, denormAt, normAt, scaleTable, snapAt } from '../dsp'
import type { PlanTable } from './plan'

/*
 * A parameter that a wire moves, running (ADR-0004 "The value of a parameter" and "Rates and smoothing" rule 1; the plan's
 * `PlanTable`): once per block its target is worked out from the last frame of each source,
 *
 *   value = snap(denorm(clamp01(norm(base) + Σ depth × shape(source))))
 *
 * with `param-scale.ts`'s arithmetic (`normAt`, `denormAt`, `snapAt`: a knob and the engine agree bit for bit), and the
 * parameter ramps linearly from the value the last block ended on to the target, which its last frame holds. The base is the
 * bindings' sum, else the stored value. With no routes the target is the bindings' sum as it is, without the knob's mapping
 * or the clamp, as a wire into a socket was before routes. `snap` is for a parameter that means whole steps, bound or routed
 * (rule 6): options and booleans are rounded to their index and never ramp, and a stepped count (a `step` with
 * `smoothMs: 0`) snaps its target and each frame of its ramp; any other `step` is the knob's resolution and is not snapped.
 * A voice's first block and a graph's first block (`fresh`) ramp from the formula at each source's first frame, which that
 * frame holds, to the target, never from the previous block's value. A curve on a routed parameter is its base frame by
 * frame, and the routes' sum ramps across the block in normalized space (I2 decision 7). A target that is not finite keeps
 * the last one.
 *
 * Audio-rate parameters (`PlanTable.rate`) are not read yet: every table is block rate. Nothing here allocates.
 */

const AS_IS = 0
const TO_BIPOLAR = 1
const TO_UNIPOLAR = 2

/**
 * `state` slots: the stored value (the base of a parameter without a binding), the routes' sum the last block ended on,
 * this block's target, and where the routes' sum starts under a curve. Doubles live in elements, never in fields or
 * arguments, which box (ADR-0005 rule 1).
 */
const BASE = 0
const ROUTES = 1
const TARGET = 2
const FROM = 3

export class RunningTable {
  readonly param: number
  /** The bindings' first channels. */
  readonly bindings: readonly Float32Array[]
  /** The routes' sources' first channels, their shapes, depths and wire ids, in the plan's order. */
  readonly sources: readonly Float32Array[]
  readonly shapes: Uint8Array
  readonly depths: Float64Array
  readonly ids: readonly string[]
  readonly scale: ScaleTable
  readonly whole: boolean
  /** A curve is the base (`PlanTable.curve`): the executor hands it over. */
  readonly curve: boolean
  /** Where the ramp is written; handed to the node as the parameter's buffer in a block that ramps. */
  readonly buffer: Float32Array
  /** A stepped count snaps each frame of its ramp (`PlanTable.scale.step`, 0 for any other parameter). */
  private readonly snaps: boolean
  readonly state = new Float64Array(4)
  /** The value at a frame (`valueAt`), in and out of the scale functions, and the routes' sum there (a double passed to or from a call is boxed; an element is not). */
  private readonly io = new Float64Array(2)

  constructor(plan: PlanTable, stored: number, view: (index: number) => Float32Array) {
    this.param = plan.param
    this.bindings = plan.bindings.map(view)
    this.sources = plan.routes.map((route) => view(route.source))
    this.shapes = Uint8Array.from(plan.routes, (route) => (route.shape === 'to-bipolar' ? TO_BIPOLAR : route.shape === 'to-unipolar' ? TO_UNIPOLAR : AS_IS))
    this.depths = Float64Array.from(plan.routes, (route) => route.depth)
    this.ids = plan.routes.map((route) => route.id)
    this.scale = scaleTable(plan.scale.curve, plan.scale.min, plan.scale.max, plan.scale.step)
    this.whole = plan.whole
    this.curve = plan.curve
    this.buffer = view(plan.buffer)
    this.snaps = plan.scale.step !== 0 && !plan.whole
    this.state[BASE] = stored
    this.state[TARGET] = stored
  }

  /** The stored value: the base until something binds the parameter, read from the next block on. */
  setBase(value: number): void {
    this.state[BASE] = value
  }

  /** After the node has run: the parameter holds the target from now on (it already does unless the block ramped). */
  commit(values: Float64Array): void {
    values[this.param] = this.state[TARGET]!
  }

  /**
   * Fills the parameter's frame for a block of `frames`: `values[p]` is the value at the block's start (the value the last
   * block ended on, or in a first block the formula at frame 0), and `buffers[p]` is the ramp or null. `curve` is the
   * automation curve under it, or null.
   */
  run(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number, fresh: boolean): void {
    // The common case first, small enough to be inlined: one binding whose value has not moved.
    const bindings = this.bindings
    if (!fresh && bindings.length === 1 && this.sources.length === 0 && !this.snaps) {
      const p = this.param
      const value = (bindings[0] as Float32Array)[frames - 1] as number
      if (value === values[p]) {
        buffers[p] = null
        return
      }
    }
    this.evaluate(values, buffers, curve, frames, fresh)
  }

  /**
   * The formula at frame `index` of the sources into `io[0]` (not a number when a binding's base is not), and the routes'
   * sum there into `io[1]` (a sum that is not finite is the last block's). `curve` is the base when given.
   */
  private valueAt(index: number, curve: Float64Array | null): void {
    const state = this.state
    const io = this.io
    let base = state[BASE] as number
    const bindings = this.bindings
    if (bindings.length > 0) {
      base = 0
      for (let k = 0; k < bindings.length; k++) base += (bindings[k] as Float32Array)[index] as number
    } else if (curve !== null) base = curve[index] as number
    const sources = this.sources
    let sum = 0
    if (sources.length > 0) {
      const shapes = this.shapes
      const depths = this.depths
      for (let k = 0; k < sources.length; k++) {
        const s = (sources[k] as Float32Array)[index] as number
        const shape = shapes[k]
        sum += (depths[k] as number) * (shape === TO_BIPOLAR ? 2 * s - 1 : shape === TO_UNIPOLAR ? (s + 1) / 2 : s)
      }
      if (!Number.isFinite(sum)) sum = state[ROUTES] as number
      // A base that is not finite (a binding's) keeps the last target, as a binding alone does.
      if (Number.isFinite(base)) {
        io[0] = base
        normAt(this.scale, io)
        // Clamped once; a position that is not a number (a base at or below 0 on a logarithmic knob) is the knob's bottom.
        let position = (io[0] as number) + sum
        if (!(position >= 0)) position = 0
        else if (position > 1) position = 1
        io[0] = position
        denormAt(this.scale, io)
      } else io[0] = Number.NaN
    } else io[0] = base
    io[1] = sum
    snapAt(this.scale, io)
  }

  private evaluate(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number, fresh: boolean): void {
    const p = this.param
    const state = this.state
    const io = this.io
    const last = frames - 1
    const whole = this.whole
    // A first block starts where the sources start: the formula at frame 0.
    let first = Number.NaN
    let firstSum = 0
    if (fresh && last > 0) {
      this.valueAt(0, whole ? curve : null)
      first = io[0] as number
      firstSum = io[1] as number
    }
    this.valueAt(last, whole ? curve : null)
    let target = io[0] as number
    if (this.sources.length > 0) {
      const sum = io[1] as number
      state[FROM] = fresh ? (last > 0 ? firstSum : sum) : (state[ROUTES] as number)
      state[ROUTES] = sum
      if (curve !== null) {
        // The curve's last frame is the base once it ends, as an unrouted parameter keeps a curve's last frame.
        state[BASE] = Math.fround(curve[last] as number)
        if (!whole) {
          this.runCurve(values, buffers, curve, frames, fresh)
          return
        }
      }
    }
    const previous = values[p] as number
    if (!Number.isFinite(target)) target = previous
    state[TARGET] = target
    const start = fresh ? (Number.isFinite(first) ? first : target) : previous
    if (whole || target === start) {
      values[p] = target
      buffers[p] = null
      return
    }
    values[p] = start
    // The line to the target, on it at the last frame: from where the last block ended, or in a first block from frame 0.
    const buffer = this.buffer
    const offset = fresh ? 0 : 1
    const step = (target - start) / (last + offset)
    if (this.snaps) {
      const scale = this.scale
      for (let i = 0; i < last; i++) {
        io[0] = start + step * (i + offset)
        snapAt(scale, io)
        buffer[i] = io[0] as number
      }
    } else for (let i = 0; i < last; i++) buffer[i] = start + step * (i + offset)
    buffer[last] = target
    buffers[p] = buffer
  }

  /**
   * A curve as the base, frame by frame, with the routes' sum ramping from `state[FROM]` to `state[ROUTES]` across the block
   * (in a first block from frame 0, where the sum starts).
   */
  private runCurve(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array, frames: number, fresh: boolean): void {
    const buffer = this.buffer
    const io = this.io
    const scale = this.scale
    const state = this.state
    const from = state[FROM] as number
    const offset = fresh ? 0 : 1
    const span = frames - 1 + offset
    const step = span > 0 ? ((state[ROUTES] as number) - from) / span : 0
    let value = values[this.param] as number
    for (let i = 0; i < frames; i++) {
      io[0] = curve[i] as number
      normAt(scale, io)
      let position = (io[0] as number) + from + step * (i + offset)
      if (!(position >= 0)) position = 0
      else if (position > 1) position = 1
      io[0] = position
      denormAt(scale, io)
      snapAt(scale, io)
      if (Number.isFinite(io[0] as number)) value = io[0] as number
      buffer[i] = value
    }
    if (fresh) values[this.param] = buffer[0] as number
    state[TARGET] = value
    buffers[this.param] = buffer
  }
}
