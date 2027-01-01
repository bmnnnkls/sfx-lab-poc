import { clamp } from '../shared'
import type { ParamSpec } from '../dsp'

/**
 * The parameters of a note processor, each kept inside its range. The values are in a typed array (by the spec's place), so
 * a set from automation every frame allocates nothing (a number stored by key in an object would be boxed). Note processors
 * set parameters by id from outside (`NoteProcessor.setParam`), unlike the DSP nodes, whose parameters arrive by index in a
 * `ParamFrame`.
 */
export class ParamStore {
  private readonly specs = new Map<string, ParamSpec>()
  private readonly index = new Map<string, number>()
  /** The values, by the place of their spec: read straight from here where a call per read would box (`get` returns a double). */
  readonly values: Float64Array
  /** Each parameter's range, for `setAt` (a spec's numbers read from specs of many shapes can be boxed). */
  private readonly mins: Float64Array
  private readonly maxs: Float64Array

  constructor(specs: readonly ParamSpec[]) {
    this.values = new Float64Array(specs.length)
    this.mins = new Float64Array(specs.length)
    this.maxs = new Float64Array(specs.length)
    specs.forEach((spec, i) => {
      this.specs.set(spec.id, spec)
      this.index.set(spec.id, i)
      this.values[i] = spec.default
      this.mins[i] = spec.min
      this.maxs[i] = spec.max
    })
  }

  /** Returns false when the parameter is unknown. */
  set(id: string, value: number): boolean {
    const spec = this.specs.get(id)
    if (!spec) return false
    this.values[this.index.get(id)!] = clamp(value, spec.min, spec.max)
    return true
  }

  /** `set` with the value in `io[0]` (see `ScaleValue`). */
  setAt(id: string, io: Float64Array): boolean {
    const i = this.index.get(id)
    if (i === undefined) return false
    // `clamp(value, min, max)`, that is `Math.min(max, Math.max(min, value))`, written out to the same result (NaN in,
    // NaN out; of two equal zeros `max` gives +0 unless both are −0, `min` −0 if either is): this set runs every frame and
    // can run in a tier that calls the `Math` builtins out of line, each call boxing its result.
    const value = io[0]!, min = this.mins[i]!, max = this.maxs[i]!
    let raised: number
    if (value !== value || min !== min) raised = Number.NaN
    else if (value > min) raised = value
    else if (value < min) raised = min
    else raised = value === 0 ? (1 / value < 0 && 1 / min < 0 ? -0 : 0) : value
    let clamped: number
    if (raised !== raised || max !== max) clamped = Number.NaN
    else if (raised < max) clamped = raised
    else if (raised > max) clamped = max
    else clamped = raised === 0 ? (1 / raised < 0 || 1 / max < 0 ? -0 : 0) : raised
    this.values[i] = clamped
    return true
  }

  get(id: string): number {
    const i = this.index.get(id)
    return i === undefined ? 0 : (this.values[i] as number)
  }
}
