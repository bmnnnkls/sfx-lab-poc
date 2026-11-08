import type { ParamFrame, ParamSpecV2 } from '../types'

/** Stands in for a buffer in the list of those a block runs under, so the list never holds anything else. */
const EMPTY = new Float32Array(0)

/**
 * The values a v2 node holds for its parameters, as the v1 node's `Params` held them: each kept inside its range, and the
 * last finite one when it is handed something that isn't (the executor does not clamp, and a feed or a curve that gave no
 * number leaves the value where it was). The node reads `current` by index, in the order of its `params`.
 *
 * A block starts with `begin`, which takes the values and says how many parameters are under a buffer; with none the
 * node reads `current` once, outside its loop (ADR-0005 rule 2), otherwise it calls `frame(i)` first in every iteration.
 * Everything is allocated in the constructor. `clamp` is written out (the same expression): a call with doubles that
 * V8 doesn't inline boxes them, and what it inlines depends on the engine around the node (ADR-0005 rule 1).
 */
export class HeldParams {
  readonly current: Float64Array
  private readonly initial: Float64Array
  private readonly low: Float64Array
  private readonly high: Float64Array
  /** The parameters under a buffer in this block and their buffers, refilled every `begin`; `varying` of them count. */
  private readonly active: Int32Array
  private readonly activeBuffers: Float32Array[]
  private varying = 0

  constructor(specs: readonly ParamSpecV2[]) {
    this.initial = Float64Array.from(specs, (spec) => spec.default)
    this.current = Float64Array.from(this.initial)
    this.low = Float64Array.from(specs, (spec) => spec.min)
    this.high = Float64Array.from(specs, (spec) => spec.max)
    this.active = new Int32Array(specs.length)
    this.activeBuffers = specs.map(() => EMPTY)
  }

  /** The defaults again, as in a node made now. */
  reset(): void {
    this.current.set(this.initial)
  }

  /** Takes the block's start values; returns how many parameters are under a buffer. */
  begin(params: ParamFrame): number {
    const { values, buffers } = params
    const { current, low, high, active, activeBuffers } = this
    let varying = 0
    for (let i = 0; i < current.length; i++) {
      const buffer = buffers[i]
      if (buffer) {
        active[varying] = i
        activeBuffers[varying++] = buffer
      }
      const value = values[i] as number
      if (Number.isFinite(value)) current[i] = Math.min(high[i] as number, Math.max(low[i] as number, value))
    }
    this.varying = varying
    return varying
  }

  /** Takes frame `i` of every buffer of this block; a frame that is not a finite number leaves the held value. */
  frame(i: number): void {
    const { current, low, high, active, activeBuffers } = this
    for (let k = 0; k < this.varying; k++) {
      const value = (activeBuffers[k] as Float32Array)[i] as number
      if (!Number.isFinite(value)) continue
      const p = active[k] as number
      current[p] = Math.min(high[p] as number, Math.max(low[p] as number, value))
    }
  }
}
