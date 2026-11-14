import type { ParamSpec } from './types'
import { isWideRange } from './param-sockets'

/** The `exp` curve's bend: 0 is straight, larger starts slower and ends faster (the same as the Map range node). */
const BEND = 3

/**
 * A control's own `curve` decides how it is scaled; without one, wide positive ranges (e.g. 20 Hz - 20 kHz) feel right
 * on a logarithmic slider. A log curve needs a positive range, so anything else falls back to straight.
 */
export const isLogarithmic = (spec: ParamSpec): boolean =>
  spec.min > 0 && (spec.curve === undefined ? isWideRange(spec) : spec.curve === 'log')

const isExponential = (spec: ParamSpec): boolean => spec.curve === 'exp'

/** Maps a parameter value to a 0..1 slider position. */
export const toSlider = (spec: ParamSpec, value: number): number => {
  if (spec.max === spec.min) return 0
  if (isLogarithmic(spec)) {
    return Math.log(value / spec.min) / Math.log(spec.max / spec.min)
  }
  const straight = spec.max === spec.min ? 0 : (value - spec.min) / (spec.max - spec.min)
  return isExponential(spec) ? Math.log(1 + Math.min(1, Math.max(0, straight)) * (Math.exp(BEND) - 1)) / BEND : straight
}

/** Inverse of `toSlider`. */
export const fromSlider = (spec: ParamSpec, position: number): number => {
  if (isLogarithmic(spec)) return spec.min * (spec.max / spec.min) ** position
  const t = isExponential(spec) ? (Math.exp(BEND * position) - 1) / (Math.exp(BEND) - 1) : position
  return spec.min + t * (spec.max - spec.min)
}

/**
 * A number handed in and out of the evaluation functions that run per frame (`fromSliderAt`, `controlFromNormalizedAt`,
 * `automationValueAt`), in its first element: an array the caller reuses, since a double passed to or returned from a
 * call the optimiser doesn't inline is boxed, an allocation per call (and a typed array's element is never boxed).
 */
export type ScaleValue = Float64Array

/** `fromSlider` in place: `io[0]` is the position, and becomes the value. The same arithmetic, bit for bit. */
export const fromSliderAt = (spec: ParamSpec, io: ScaleValue): void => {
  const position = io[0]!
  if (isLogarithmic(spec)) {
    io[0] = spec.min * (spec.max / spec.min) ** position
    return
  }
  const t = isExponential(spec) ? (Math.exp(BEND * position) - 1) / (Math.exp(BEND) - 1) : position
  io[0] = spec.min + t * (spec.max - spec.min)
}

/** Rounds to the parameter's step (e.g. whole MIDI notes), when it declares one. */
export const snapToStep = (spec: ParamSpec, value: number): number =>
  spec.step ? Math.round(value / spec.step) * spec.step : value

/** How a knob maps its position onto a parameter's range, as `toSlider` and `fromSlider` decide it. */
export type ScaleCurve = 'linear' | 'log' | 'exp'

/**
 * The curve `toSlider` and `fromSlider` use for a spec: `isLogarithmic`'s and `isWideRange`'s rule (a positive range at least
 * 50 wide is logarithmic unless its `curve` says otherwise), written apart. Compiling a plan reads the specs of every node, and
 * through those two functions it widened what they see to many shapes of spec, so the lanes that call them every frame
 * (`fromSliderAt`) boxed a double per frame (ADR-0005 rule 1; the engine PI's allocation probe). `param-scale.test.ts` holds
 * the two rules equal over every spec of the registry.
 */
export const scaleCurve = (spec: ParamSpec): ScaleCurve => {
  const min = spec.min
  const max = spec.max
  const curve = spec.curve
  if (min > 0 && (curve === undefined ? max / min >= 50 : curve === 'log')) return 'log'
  return curve === 'exp' ? 'exp' : 'linear'
}

/**
 * A parameter's knob mapping as numbers, for code that runs every block (the engine's parameter tables, ADR-0004 "The value of a parameter" rule 4):
 * the curve (0 linear, 1 log, 2 exp), `min`, `max`, the constants `toSlider` and `fromSlider` work out on every call
 * (`max − min`, `log(max / min)`, `max / min`, `exp(BEND) − 1`), and the step (0 for none). Read through `normAt`,
 * `denormAt` and `snapAt`, which give `toSlider`, `fromSlider` and `snapToStep` bit for bit without reading a spec's fields
 * (a double field read from objects of many shapes is copied, an allocation per read).
 */
export type ScaleTable = Float64Array

const CURVE = 0
const MIN = 1
const MAX = 2
const SPAN = 3
const LOG_RATIO = 4
const RATIO = 5
const BEND_SPAN = 6
const STEP = 7

export const scaleTable = (curve: ScaleCurve, min: number, max: number, step: number): ScaleTable => {
  const table = new Float64Array(8)
  table[CURVE] = curve === 'log' ? 1 : curve === 'exp' ? 2 : 0
  table[MIN] = min
  table[MAX] = max
  table[SPAN] = max - min
  table[LOG_RATIO] = Math.log(max / min)
  table[RATIO] = max / min
  table[BEND_SPAN] = Math.exp(BEND) - 1
  table[STEP] = step
  return table
}

/** `toSlider` in place: `io[0]` is the value, and becomes the position. */
export const normAt = (table: ScaleTable, io: ScaleValue): void => {
  const min = table[MIN]!
  if (table[MAX] === min) {
    io[0] = 0
    return
  }
  const curve = table[CURVE]!
  if (curve === 1) {
    io[0] = Math.log(io[0]! / min) / table[LOG_RATIO]!
    return
  }
  const straight = (io[0]! - min) / table[SPAN]!
  io[0] = curve === 2 ? Math.log(1 + Math.min(1, Math.max(0, straight)) * table[BEND_SPAN]!) / BEND : straight
}

/** `fromSlider` in place: `io[0]` is the position, and becomes the value. */
export const denormAt = (table: ScaleTable, io: ScaleValue): void => {
  const position = io[0]!
  const curve = table[CURVE]!
  if (curve === 1) {
    io[0] = table[MIN]! * table[RATIO]! ** position
    return
  }
  const t = curve === 2 ? (Math.exp(BEND * position) - 1) / table[BEND_SPAN]! : position
  io[0] = table[MIN]! + t * table[SPAN]!
}

/** `snapToStep` in place: `io[0]` rounded to the table's step, when it has one. */
export const snapAt = (table: ScaleTable, io: ScaleValue): void => {
  const step = table[STEP]!
  if (step) io[0] = Math.round(io[0]! / step) * step
}
