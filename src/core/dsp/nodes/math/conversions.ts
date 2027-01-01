import type { MathSpec } from './math-node'
import { mathNode } from './math-node'

/** Whether `a[from, to)` holds one value (a NaN never equals itself, so a run with one converts frame by frame). */
const holdsOne = (a: Float64Array, from: number, to: number): boolean => {
  const first = a[from] as number
  for (let i = from + 1; i < to; i++) if (a[i] !== first) return false
  return true
}

/** `out[from]` copied into `out[from + 1, to)`. */
const copyFirst = (out: Float64Array, from: number, to: number): void => {
  const value = out[from] as number
  for (let i = from + 1; i < to; i++) out[i] = value
}

/**
 * A unit conversion of one value: the node, its single operand and the rule. Each `make` writes its own loop over the
 * lanes (`MathRule`), so the conversion is compiled into it. A run whose input holds one value (a knob, a constant, a held
 * note: the usual operand) converts its first frame and copies it, bit for bit what converting each frame gives, since every
 * rule here is a function of its frame alone (`===` holds `0` and `−0` alike, which convert alike in every rule).
 */
const convert = (type: string, label: string, operand: { id: string; label: string; default: number }, make: MathSpec['make']) =>
  mathNode({
    type,
    label,
    operands: [operand],
    pure: true,
    make: (setup) => {
      const rule = make(setup)
      const { a, out } = setup.lanes
      const each = rule.run
      return {
        ...rule,
        run: (from, to) => {
          if (to - from > 1 && holdsOne(a, from, to)) {
            each(from, from + 1)
            copyFirst(out, from, to)
          } else each(from, to)
        },
      }
    },
  })

/** Beyond these a ratio or a gain is not a musical number, and 2 ** x would overflow. */
const MAX_SEMITONES = 1200
/** A gain of 1e-6 is -120 dB: the floor, so silence is a number and not -Infinity. */
const MIN_GAIN = 1e-6

export const semitonesToRatioNode = convert('semitonesToRatio', 'Semitones to ratio', { id: 'st', label: 'Semitones', default: 0 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    const bound = MAX_SEMITONES
    for (let i = from; i < to; i++) out[i] = 2 ** (Math.min(bound, Math.max(-bound, a[i] as number)) / 12)
  },
}))

export const ratioToSemitonesNode = convert('ratioToSemitones', 'Ratio to semitones', { id: 'ratio', label: 'Ratio', default: 1 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    const floor = MIN_GAIN
    for (let i = from; i < to; i++) out[i] = 12 * Math.log2(Math.max(floor, a[i] as number))
  },
}))

export const dbToGainNode = convert('dbToGain', 'dB to gain', { id: 'db', label: 'dB', default: 0 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    for (let i = from; i < to; i++) out[i] = 10 ** (Math.min(400, Math.max(-400, a[i] as number)) / 20)
  },
}))

export const gainToDbNode = convert('gainToDb', 'Gain to dB', { id: 'gain', label: 'Gain', default: 1 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    const floor = MIN_GAIN
    for (let i = from; i < to; i++) out[i] = 20 * Math.log10(Math.max(floor, a[i] as number))
  },
}))

/** Zero or less has no period: it gives 0 rather than Infinity. */
export const hzToMsNode = convert('hzToMs', 'Hz to ms', { id: 'hz', label: 'Hz', default: 1 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    for (let i = from; i < to; i++) {
      const hz = a[i] as number
      out[i] = hz > 0 ? 1000 / hz : 0
    }
  },
}))

export const msToHzNode = convert('msToHz', 'ms to Hz', { id: 'ms', label: 'ms', default: 1000 }, ({ lanes: { a, out } }) => ({
  run: (from, to) => {
    for (let i = from; i < to; i++) {
      const ms = a[i] as number
      out[i] = ms > 0 ? 1000 / ms : 0
    }
  },
}))
