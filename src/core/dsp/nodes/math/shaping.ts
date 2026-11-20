import type { ParamSpec } from '../../types'
import { CURVE_OPTIONS } from '../control-value'
import { mathNode } from './math-node'
import { fixedUnits } from '../build-units'

/** Wide bounds: no real knob range, so bindings only (ADR-0004 "The value of a parameter" rule 7). */
const BOUND = 100000
const range = (id: string, label: string, initial: number): ParamSpec => ({ id, label, min: -BOUND, max: BOUND, default: initial, bindingsOnly: true })

/** How far the `exp` curve bends: 0 is straight, larger starts slower and ends faster. */
const BEND = 3

export const mapRangeNode = mathNode({
  type: 'mapRange',
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  label: 'Map range',
  pure: true,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    range('inMin', 'In min', 0),
    range('inMax', 'In max', 1),
    range('outMin', 'Out min', 0),
    range('outMax', 'Out max', 1),
    { id: 'curve', label: 'Curve', min: 0, max: CURVE_OPTIONS.length - 1, default: 0, step: 1, options: CURVE_OPTIONS },
  ],
  make: ({ held, indexOf, lanes: { a, out } }) => {
    const inMinAt = indexOf('inMin')
    const inMaxAt = indexOf('inMax')
    const outMinAt = indexOf('outMin')
    const outMaxAt = indexOf('outMax')
    const curveAt = indexOf('curve')
    /** In min, the span of the input range, out min, out max and the curve's index. */
    const settings = Float64Array.of(0, 1, 0, 1, 0)
    return {
      block: () => {
        const inMin = held[inMinAt] as number
        settings[0] = inMin
        settings[1] = (held[inMaxAt] as number) - inMin
        settings[2] = held[outMinAt] as number
        settings[3] = held[outMaxAt] as number
        settings[4] = Math.round(held[curveAt] as number)
      },
      run: (from, to) => {
        const inMin = settings[0] as number
        const span = settings[1] as number
        const outMin = settings[2] as number
        const outMax = settings[3] as number
        const curve = settings[4] as number
        // `log` is equal ratios per step (a cutoff sweep), which only exists between two positive numbers; otherwise straight.
        const log = curve === 1 && outMin > 0 && outMax > 0
        for (let i = from; i < to; i++) {
          const t = span === 0 ? 0 : Math.min(1, Math.max(0, ((a[i] as number) - inMin) / span))
          if (log) out[i] = outMin * (outMax / outMin) ** t
          // `exp` bends the 0..1 position; `log` without two positive ends, and `linear`, keep it straight.
          else out[i] = outMin + (outMax - outMin) * (curve === 2 ? (Math.exp(BEND * t) - 1) / (Math.exp(BEND) - 1) : t)
        }
      },
    }
  },
})

export const quantizeNode = mathNode({
  type: 'quantize',
  label: 'Quantize',
  pure: true,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    { id: 'step', label: 'Step', min: 0, max: BOUND, default: 1, bindingsOnly: true },
    range('offset', 'Offset', 0),
  ],
  // A step of 0 means no steps: the signal passes.
  make: ({ held, indexOf, lanes: { a, out } }) => {
    const stepAt = indexOf('step')
    const offsetAt = indexOf('offset')
    /** The step and the offset. */
    const settings = Float64Array.of(1, 0)
    return {
      block: () => {
        settings[0] = held[stepAt] as number
        settings[1] = held[offsetAt] as number
      },
      run: (from, to) => {
        const step = settings[0] as number
        const offset = settings[1] as number
        for (let i = from; i < to; i++) {
          const value = a[i] as number
          out[i] = step > 0 ? offset + Math.round((value - offset) / step) * step : value
        }
      },
    }
  },
})

export const mixNode = mathNode({
  type: 'mix',
  label: 'Mix',
  pure: true,
  operands: [
    { id: 'a', label: 'A', default: 0 },
    { id: 'b', label: 'B', default: 1 },
    { id: 't', label: 'Mix', default: 0.5 },
  ],
  make: ({ lanes: { a, b, c, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) {
        const amount = Math.min(1, Math.max(0, c[i] as number))
        out[i] = (a[i] as number) * (1 - amount) + (b[i] as number) * amount
      }
    },
  }),
})
