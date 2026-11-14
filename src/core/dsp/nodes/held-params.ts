import type { ParamFrame, ParamSpec } from '../types'

/** Stands in for a buffer in the lists of those a block runs under, so the lists never hold anything else. */
const EMPTY = new Float32Array(0)

/** Every parameter's id: for a node that reads them all per frame under a buffer (each enters the signal, or what it derives is cheap). */
export const everyParam = (specs: readonly ParamSpec[]): string[] => specs.map((spec) => spec.id)

/**
 * The values a node holds for its parameters: each kept inside its range, and the
 * last finite one when it is handed something that isn't (the executor does not clamp, and a feed or a curve that gave no
 * number leaves the value where it was). The node reads `current` by index, in the order of its `params`.
 *
 * A block starts with `begin`, which takes the values and says how many parameters are under a buffer; with none the
 * node reads `current` once, outside its loop (ADR-0005 rule 2). Under a buffer the node names, when it is made, the
 * parameters it reads per frame (`perFrame`: those that enter the signal directly, a gain, a mix, a frequency; rule 3), and
 * takes them with `frame(i)` in every iteration; the others it takes with `sample(i)` once per stretch of
 * `MODULATION_BLOCK` frames (`block.ts`), at the frame `stretchEnd` names, and works out what it derives from them there:
 * a coefficient, an `exp`, a `sin`, a table, at most every 16 frames. `framed` and `sampled` say how many of the block's
 * buffers each takes, so a node can leave out a call that has nothing to do.
 *
 * Everything is allocated in the constructor. `clamp` is written out (the same expression): a call with doubles that
 * V8 doesn't inline boxes them, and what it inlines depends on the engine around the node (ADR-0005 rule 1).
 */
export class HeldParams {
  readonly current: Float64Array
  private readonly initial: Float64Array
  private readonly low: Float64Array
  private readonly high: Float64Array
  /** 1 for a parameter the node reads per frame under a buffer, 0 for one it samples. */
  private readonly perFrame: Uint8Array
  /** The parameters under a buffer in this block that are read per frame, and their buffers, refilled every `begin`; `framed` of them count. */
  private readonly framedParams: Int32Array
  private readonly framedBuffers: Float32Array[]
  /** The same for the sampled ones; `sampled` of them count. */
  private readonly sampledParams: Int32Array
  private readonly sampledBuffers: Float32Array[]
  /** This block's `ParamFrame.buffers` (`isBuffered`, `lane`): kept as the list it is, one store a block. */
  private buffers: ReadonlyArray<Float32Array | null> = []
  /** How many of this block's buffers `frame` takes. */
  framed = 0
  /** How many of this block's buffers `sample` takes. */
  sampled = 0

  /** `perFrame` lists the ids of the parameters read per frame under a buffer; an id the specs don't have is an error. */
  constructor(specs: readonly ParamSpec[], perFrame: readonly string[]) {
    this.initial = Float64Array.from(specs, (spec) => spec.default)
    this.current = Float64Array.from(this.initial)
    this.low = Float64Array.from(specs, (spec) => spec.min)
    this.high = Float64Array.from(specs, (spec) => spec.max)
    for (const id of perFrame) if (!specs.some((spec) => spec.id === id)) throw new Error(`HeldParams: no parameter ${id} to read per frame`)
    this.perFrame = Uint8Array.from(specs, (spec) => (perFrame.includes(spec.id) ? 1 : 0))
    this.framedParams = new Int32Array(specs.length)
    this.framedBuffers = specs.map(() => EMPTY)
    this.sampledParams = new Int32Array(specs.length)
    this.sampledBuffers = specs.map(() => EMPTY)
  }

  /** The defaults again, as in a node made now. */
  reset(): void {
    this.current.set(this.initial)
  }

  /** Takes the block's start values; returns how many parameters are under a buffer. */
  begin(params: ParamFrame): number {
    const { values, buffers } = params
    const { current, low, high, perFrame, framedParams, framedBuffers, sampledParams, sampledBuffers } = this
    this.buffers = buffers
    let framed = 0
    let sampled = 0
    for (let i = 0; i < current.length; i++) {
      const buffer = buffers[i]
      if (buffer) {
        if (perFrame[i] === 1) {
          framedParams[framed] = i
          framedBuffers[framed++] = buffer
        } else {
          sampledParams[sampled] = i
          sampledBuffers[sampled++] = buffer
        }
      }
      const value = values[i] as number
      if (Number.isFinite(value)) current[i] = Math.min(high[i] as number, Math.max(low[i] as number, value))
    }
    this.framed = framed
    this.sampled = sampled
    return framed + sampled
  }

  /** Takes frame `i` of the buffers of the parameters read per frame; a frame that is not a finite number leaves the held value. */
  frame(i: number): void {
    const { current, low, high, framedParams, framedBuffers } = this
    for (let k = 0; k < this.framed; k++) {
      const value = (framedBuffers[k] as Float32Array)[i] as number
      if (!Number.isFinite(value)) continue
      const p = framedParams[k] as number
      current[p] = Math.min(high[p] as number, Math.max(low[p] as number, value))
    }
  }

  /** Whether parameter `p` is under a buffer in this block. */
  isBuffered(p: number): boolean {
    return this.buffers[p] != null
  }

  /**
   * Parameter `p`'s values for frames `[0, frames)` into `into`, as `frame` would take them one by one: from its buffer (each
   * finite frame held inside the range, one that isn't keeping the value before), or the held value throughout; `current[p]`
   * is left at the last. For a node whose work per frame is about as cheap as `frame(i)` itself (a gain, a width): one tight
   * loop here, and the node's own loop reads the lane. `into` may be a scratch array shared by every node of a type, since
   * no `process` runs inside another.
   */
  lane(p: number, into: Float64Array, frames: number): void {
    const buffer = this.buffers[p]
    const current = this.current
    let value = current[p] as number
    if (!buffer) {
      for (let i = 0; i < frames; i++) into[i] = value
      return
    }
    const lowest = this.low[p] as number
    const highest = this.high[p] as number
    for (let i = 0; i < frames; i++) {
      const frame = buffer[i] as number
      if (Number.isFinite(frame)) value = Math.min(highest, Math.max(lowest, frame))
      into[i] = value
    }
    current[p] = value
  }

  /** Takes frame `i` of the buffers of the sampled parameters, as `frame` does. A node calls it once per stretch, at `stretchEnd`. */
  sample(i: number): void {
    const { current, low, high, sampledParams, sampledBuffers } = this
    for (let k = 0; k < this.sampled; k++) {
      const value = (sampledBuffers[k] as Float32Array)[i] as number
      if (!Number.isFinite(value)) continue
      const p = sampledParams[k] as number
      current[p] = Math.min(high[p] as number, Math.max(low[p] as number, value))
    }
  }
}
