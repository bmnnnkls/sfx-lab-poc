import type { ParamSpec } from './types'
import { exp2, log2 } from './fast-math'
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

/**
 * A boolean parameter: a stepped 0 or 1 (whatever its options say). It never ramps, like an option (ADR-0004 "The value of a
 * parameter" rule 6), and holds to a morph's midpoint, then switches (ADR-0008 rule 1).
 */
export const isBooleanParam = (spec: Pick<ParamSpec, 'step' | 'min' | 'max'>): boolean => spec.step === 1 && spec.min === 0 && spec.max === 1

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
/** `log2(max / min)`, for the audio-rate lanes (`normLane`, `denormLane`), which work in octaves. */
const LOG2_RATIO = 8

export const scaleTable = (curve: ScaleCurve, min: number, max: number, step: number): ScaleTable => {
  const table = new Float64Array(9)
  table[CURVE] = curve === 'log' ? 1 : curve === 'exp' ? 2 : 0
  table[MIN] = min
  table[MAX] = max
  table[SPAN] = max - min
  table[LOG_RATIO] = Math.log(max / min)
  table[RATIO] = max / min
  table[BEND_SPAN] = Math.exp(BEND) - 1
  table[STEP] = step
  table[LOG2_RATIO] = Math.log2(max / min)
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

/*
 * The knob mapping per frame, for the engine's audio-rate parameters (ADR-0004 "The value of a parameter" rule 4 and "Rates
 * and smoothing" rule 2): `normAt` and `denormAt` over a lane of frames, in place, with a logarithm and a power through
 * `fast-math.ts` (`log2`, `exp2`, within a thousandth of a cent) instead of `Math.log` and `**`. They agree with the block
 * functions within that bound, not bit for bit: a knob shows the block functions' value, and a parameter that holds still is
 * worked out with them once per block (`param-table.ts`). Typed arrays and a count in, nothing out, so no double crosses a
 * call (ADR-0005 rule 1); the conversions are inlined into the loops.
 */

/** `BEND` · log2(e) and ln 2 / `BEND`, so the `exp` curve goes through `exp2` and `log2`; module locals (`gotchas.md`). */
const BEND_OCTAVES = BEND / Math.LN2
const LOG_TO_BEND = Math.LN2 / BEND

/**
 * `toSlider` over `lane[0, frames)`, in place: each value becomes its position, not clamped. A value that is not finite
 * becomes NaN (no position: the caller holds the frame before); on a logarithmic knob a value at or below 0 becomes −Infinity
 * (below the bottom, as `normAt` gives −Infinity or NaN there, which the formula's clamp takes to the bottom).
 */
export const normLane = (table: ScaleTable, lane: Float64Array, frames: number): void => {
  const min = table[MIN]!
  const curve = table[CURVE]!
  if (table[MAX] === min) {
    for (let i = 0; i < frames; i++) {
      const value = lane[i]!
      lane[i] = value - value === 0 ? 0 : Number.NaN
    }
    return
  }
  if (curve === 1) {
    const inverse = 1 / min
    const octaves = 1 / table[LOG2_RATIO]!
    for (let i = 0; i < frames; i++) {
      const value = lane[i]!
      lane[i] = value - value !== 0 ? Number.NaN : value > 0 ? log2(value * inverse) * octaves : -Infinity
    }
    return
  }
  const span = table[SPAN]!
  if (curve === 2) {
    const bendSpan = table[BEND_SPAN]!
    for (let i = 0; i < frames; i++) {
      const value = lane[i]!
      if (value - value !== 0) {
        lane[i] = Number.NaN
        continue
      }
      let straight = (value - min) / span
      if (straight < 0) straight = 0
      else if (straight > 1) straight = 1
      lane[i] = log2(1 + straight * bendSpan) * LOG_TO_BEND
    }
    return
  }
  for (let i = 0; i < frames; i++) {
    const value = lane[i]!
    lane[i] = value - value === 0 ? (value - min) / span : Number.NaN
  }
}

/**
 * `fromSlider` over `positions[0, frames)` (0 to 1, as the formula clamps them) into `into`, a parameter's float32 buffer. A
 * position that is NaN (no position) repeats the value before it, and `exp2` never sees it: `held[0]` is the value before the
 * first frame, and is left at the last frame's value, as a double.
 */
export const denormLane = (table: ScaleTable, positions: Float64Array, into: Float32Array, frames: number, held: Float64Array): void => {
  const min = table[MIN]!
  const curve = table[CURVE]!
  let value = held[0]!
  if (curve === 1) {
    const octaves = table[LOG2_RATIO]!
    for (let i = 0; i < frames; i++) {
      const position = positions[i]!
      if (position === position) value = min * exp2(position * octaves)
      into[i] = value
    }
  } else if (curve === 2) {
    const span = table[SPAN]!
    const bendSpan = table[BEND_SPAN]!
    for (let i = 0; i < frames; i++) {
      const position = positions[i]!
      if (position === position) value = min + ((exp2(BEND_OCTAVES * position) - 1) / bendSpan) * span
      into[i] = value
    }
  } else {
    // `denormAt`'s own arithmetic: a linear knob agrees with the block functions bit for bit.
    const span = table[SPAN]!
    for (let i = 0; i < frames; i++) {
      const position = positions[i]!
      if (position === position) value = min + position * span
      into[i] = value
    }
  }
  held[0] = value
}

/**
 * `fromSlider` over `lane[0, frames)` in place, positions in and values out as doubles, through `exp2` as `denormLane` (the same
 * arithmetic, before its float32 store): for a ramp on a knob's scale (`instrument/smoothing.ts`), whose positions are finite.
 */
export const denormInPlace = (table: ScaleTable, lane: Float64Array, frames: number): void => {
  const min = table[MIN]!
  const curve = table[CURVE]!
  if (curve === 1) {
    const octaves = table[LOG2_RATIO]!
    for (let i = 0; i < frames; i++) lane[i] = min * exp2(lane[i]! * octaves)
  } else if (curve === 2) {
    const span = table[SPAN]!
    const bendSpan = table[BEND_SPAN]!
    for (let i = 0; i < frames; i++) lane[i] = min + ((exp2(BEND_OCTAVES * lane[i]!) - 1) / bendSpan) * span
  } else {
    const span = table[SPAN]!
    for (let i = 0; i < frames; i++) lane[i] = min + lane[i]! * span
  }
}

/** `values[index]` moved onto the knob, between its `min` and `max` (which may be either way round), in place. */
export const clampOnScale = (table: ScaleTable, values: Float64Array, index: number): void => {
  const value = values[index]!
  const a = table[MIN]!
  const b = table[MAX]!
  const low = a < b ? a : b
  const high = a < b ? b : a
  values[index] = value < low ? low : value > high ? high : value
}

/** Whether the knob is straight (`linear`): a line in its own unit is a line on the knob, so a ramp needs no mapping. */
export const isStraightScale = (table: ScaleTable): boolean => table[CURVE] === 0 || table[MAX] === table[MIN]

/**
 * A control's own mapping (`liveSpec`, then `scaleCurve`) into `table`, in place: its range is the instance's `values[min]` and
 * `values[max]` (either way round), its curve `values[curve]` as an index of `CURVE_OPTIONS` (linear, log, exp; any other index
 * gives the wide-range rule), and a log curve needs a positive range, else it is straight. A range that is not finite leaves the
 * spec's own, which is straight. The ramp of a set of the control's value reads it (`instrument/automation.ts`): the knob being
 * turned is the instance's. Indices in, nothing out, so no double crosses the call; the logarithms only for a log curve.
 */
export const controlScaleAt = (table: ScaleTable, values: Float64Array, min: number, max: number, curve: number): void => {
  const a = values[min]!
  const b = values[max]!
  if (a - a !== 0 || b - b !== 0) {
    table[CURVE] = 0
    return
  }
  const low = a < b ? a : b
  const high = a < b ? b : a
  const index = values[curve]!
  const named = index - index === 0 ? Math.round(index) : -1
  const wide = low > 0 && high / low >= 50
  const kind = named === 1 || ((named < 0 || named > 2) && wide) ? (low > 0 ? 1 : 0) : named === 2 ? 2 : 0
  table[CURVE] = kind
  table[MIN] = low
  table[MAX] = high
  table[SPAN] = high - low
  table[RATIO] = high / low
  table[STEP] = 0
  if (kind === 1) {
    table[LOG_RATIO] = Math.log(high / low)
    table[LOG2_RATIO] = Math.log2(high / low)
  }
}
