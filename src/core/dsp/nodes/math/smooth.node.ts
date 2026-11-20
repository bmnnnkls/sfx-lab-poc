import { mathNode } from './math-node'
import { fixedUnits } from '../build-units'

/** Below this the signal passes untouched: a time constant shorter than a sample is no smoothing. */
const MIN_TIME = 1e-5

export const smoothNode = mathNode({
  type: 'smooth',
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  label: 'Smooth',
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    { id: 'mode', label: 'Mode', min: 0, max: 1, default: 0, step: 1, options: ['smooth', 'slew'] },
    { id: 'time', label: 'Time', min: 0, max: 20, default: 0.05, unit: 's' },
    // Wide bounds, no real knob range: bindings only (ADR-0004 "The value of a parameter" rule 7).
    { id: 'rate', label: 'Rate', min: 0, max: 100000, default: 1, unit: '/s', bindingsOnly: true },
  ],
  // Time makes the coefficient through an `exp`: sampled under a buffer (ADR-0005 rule 3). Mode and Rate are read per frame.
  sampled: ['time'],
  // `smooth` is a one-pole lowpass with the given time constant; `slew` moves at most `rate` units per second.
  // The first sample is taken as it is, so a node does not glide up from zero when it starts.
  make: ({ held, indexOf, sampleRate, lanes: { a, out } }) => {
    const modeAt = indexOf('mode')
    const rateAt = indexOf('rate')
    const timeAt = indexOf('time')
    /**
     * The output so far, the slew's limit a sample, and how far towards the input each sample moves (1: all the way, no
     * smoothing): doubles, so in a typed array, where writing them boxes nothing.
     */
    const state = Float64Array.of(0, 0, 1)
    let primed = false
    let slew = false
    return {
      block: () => {
        slew = Math.round(held[modeAt] as number) === 1
        state[1] = (held[rateAt] as number) / sampleRate
        const time = held[timeAt] as number
        state[2] = time < MIN_TIME ? 1 : 1 - Math.exp(-1 / (time * sampleRate))
      },
      run: (from, to) => {
        let y = state[0] as number
        const limit = state[1] as number
        const coefficient = state[2] as number
        for (let i = from; i < to; i++) {
          const value = a[i] as number
          if (!primed) {
            primed = true
            y = value
          } else if (slew) y += Math.min(limit, Math.max(-limit, value - y))
          else y = coefficient === 1 ? value : y + (value - y) * coefficient
          // The state feeds itself, so one NaN (or, in `smooth`, one infinite) input would hold it at NaN for good (ADR-0005
          // rule 4). It starts over as if new: the next finite input is taken as it is. Finite values never reach this.
          if (!Number.isFinite(y)) {
            y = 0
            primed = false
          }
          out[i] = y
        }
        state[0] = y
      },
      reset: () => {
        state[0] = 0
        primed = false
      },
    }
  },
})
