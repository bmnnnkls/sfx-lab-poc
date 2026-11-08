import { type ParamSpec, type ScaleValue, fromSlider, fromSliderAt, snapToStep, toSlider } from '../dsp'
const bounded = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export const clampControlValue = (spec: ParamSpec, value: number): number => {
  const finite = Number.isFinite(value) ? value : spec.default
  return bounded(spec.options ? Math.round(finite) : snapToStep(spec, finite), spec.min, spec.max)
}
export const controlToNormalized = (spec: ParamSpec, value: number): number => bounded(toSlider(spec, clampControlValue(spec, value)), 0, 1)
export const controlFromNormalized = (spec: ParamSpec, position: number): number =>
  clampControlValue(spec, fromSlider(spec, bounded(Number.isFinite(position) ? position : 0, 0, 1)))
/**
 * `controlFromNormalized` in place, for the per-frame evaluation (see `ScaleValue`): `io[0]` is the position, and
 * becomes the value. The same arithmetic, written out, bit for bit.
 */
export const controlFromNormalizedAt = (spec: ParamSpec, io: ScaleValue): void => {
  const position = io[0]!
  io[0] = Math.min(1, Math.max(0, Number.isFinite(position) ? position : 0))
  fromSliderAt(spec, io)
  // Each step stored back in `io` rather than picked into a local: a number that is either a computed one or a spec's
  // field is boxed.
  if (!Number.isFinite(io[0]!)) io[0] = spec.default
  if (spec.options) io[0] = Math.round(io[0]!)
  else if (spec.step) io[0] = Math.round(io[0]! / spec.step) * spec.step
  io[0] = Math.min(spec.max, Math.max(spec.min, io[0]!))
}
