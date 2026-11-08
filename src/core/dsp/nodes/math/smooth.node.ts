import { mathNode } from './math-node'

/** Below this the signal passes untouched: a time constant shorter than a sample is no smoothing. */
const MIN_TIME = 1e-5

export const smoothNode = mathNode({
  type: 'smooth',
  label: 'Smooth',
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    { id: 'mode', label: 'Mode', min: 0, max: 1, default: 0, step: 1, options: ['smooth', 'slew'] },
    { id: 'time', label: 'Time', min: 0, max: 20, default: 0.05, unit: 's' },
    { id: 'rate', label: 'Rate', min: 0, max: 100000, default: 1, unit: '/s' },
  ],
  // `smooth` is a one-pole lowpass with the given time constant; `slew` moves at most `rate` units per second.
  // The first sample is taken as it is, so a node does not glide up from zero when it starts.
  make: ({ read, sampleRate }) => {
    const modeValue = read('mode')
    const rateValue = read('rate')
    const timeValue = read('time')
    let y = 0
    let primed = false
    let slew = false
    let limit = 0
    /** How far towards the input each sample moves (1: all the way, no smoothing). */
    let coefficient = 1
    return {
      block: () => {
        slew = Math.round(modeValue()) === 1
        limit = rateValue() / sampleRate
        const time = timeValue()
        coefficient = time < MIN_TIME ? 1 : 1 - Math.exp(-1 / (time * sampleRate))
      },
      sample: (a) => {
        if (!primed) {
          primed = true
          y = a
        } else if (slew) y += Math.min(limit, Math.max(-limit, a - y))
        else y = coefficient === 1 ? a : y + (a - y) * coefficient
        // The state feeds itself, so one NaN (or, in `smooth`, one infinite) input would hold it at NaN for good (ADR-0005
        // rule 4). It starts over as if new: the next finite input is taken as it is. Finite values never reach this.
        if (!Number.isFinite(y)) {
          y = 0
          primed = false
        }
        return y
      },
      reset: () => {
        y = 0
        primed = false
      },
    }
  },
})
