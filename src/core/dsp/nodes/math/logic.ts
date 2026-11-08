import { mathNode } from './math-node'

/** A signal counts as high at or above this: the same threshold every trigger and gate in the app uses. */
const HIGH = 0.5

/** The longest a control can be delayed, in seconds (the buffer is made for this much). */
export const MAX_CONTROL_DELAY = 2

/**
 * Two levels with a gap between them: the output goes to 1 when the input reaches High and back to 0 only when it falls to Low,
 * so a wobbling input near one threshold does not chatter. Turns any signal into a clean gate.
 */
export const schmittNode = mathNode({
  type: 'schmitt',
  label: 'Schmitt trigger',
  carries: 'gate',
  inNotes: false,
  operands: [
    { id: 'in', label: 'In', default: 0 },
    { id: 'high', label: 'High', default: 0.6 },
    { id: 'low', label: 'Low', default: 0.4 },
  ],
  make: () => {
    let on = false
    return {
      sample: (value, high, low) => {
        // Given the wrong way round the two still mean "the upper" and "the lower".
        const upper = Math.max(high, low)
        const lower = Math.min(high, low)
        if (value >= upper) on = true
        else if (value <= lower) on = false
        return on ? 1 : 0
      },
      reset: () => (on = false),
    }
  },
})

const EDGE_MODES = ['rising', 'falling', 'both'] as const

/** A short pulse each time the input crosses 0.5. The first sample it sees is not an edge, so nothing fires at the start. */
export const edgeNode = mathNode({
  type: 'edge',
  label: 'Edge detect',
  carries: 'trigger',
  inNotes: false,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    { id: 'mode', label: 'Edge', min: 0, max: EDGE_MODES.length - 1, default: 0, step: 1, options: EDGE_MODES },
    { id: 'pulse', label: 'Pulse', min: 0.0001, max: 1, default: 0.005, unit: 's' },
  ],
  make: ({ read, sampleRate }) => {
    const modeValue = read('mode')
    const pulseValue = read('pulse')
    let high: boolean | undefined
    let left = 0
    let mode: (typeof EDGE_MODES)[number] | undefined = 'rising'
    let pulse = 1
    return {
      block: () => {
        mode = EDGE_MODES[Math.round(modeValue())]
        pulse = Math.max(1, Math.round(pulseValue() * sampleRate))
      },
      sample: (value) => {
        const now = value >= HIGH
        if (high !== undefined && now !== high) {
          if (mode === 'both' || (mode === 'rising' && now) || (mode === 'falling' && !now)) left = pulse
        }
        high = now
        if (left > 0) {
          left--
          return 1
        }
        return 0
      },
      reset: () => {
        high = undefined
        left = 0
      },
    }
  },
})

/** Flips between 0 and 1 on every rise of Trigger; a rise of Reset sets it back to 0. A push button into this is a toggle you can wire anywhere. */
export const flipFlopNode = mathNode({
  type: 'flipFlop',
  label: 'Flip-flop',
  carries: 'gate',
  inNotes: false,
  operands: [
    { id: 'trigger', label: 'Trigger', default: 0, carries: 'trigger' },
    { id: 'reset', label: 'Reset', default: 0, carries: 'trigger' },
  ],
  make: () => {
    let on = false
    let triggerHigh = false
    let resetHigh = false
    return {
      sample: (trigger, reset) => {
        const t = trigger >= HIGH
        const r = reset >= HIGH
        if (r && !resetHigh) on = false
        else if (t && !triggerHigh) on = !on
        triggerHigh = t
        resetHigh = r
        return on ? 1 : 0
      },
      reset: () => {
        on = false
        triggerHigh = false
        resetHigh = false
      },
    }
  },
})

/** Counts the rises of Trigger (0, 1, 2, ...), wrapping to 0 at Limit (0 for no limit); a rise of Reset goes back to 0. */
export const counterNode = mathNode({
  type: 'counter',
  label: 'Counter',
  inNotes: false,
  operands: [
    { id: 'trigger', label: 'Trigger', default: 0, carries: 'trigger' },
    { id: 'reset', label: 'Reset', default: 0, carries: 'trigger' },
  ],
  extra: [{ id: 'limit', label: 'Limit', min: 0, max: 1000, default: 0, step: 1 }],
  make: ({ read }) => {
    const limitValue = read('limit')
    let count = 0
    let triggerHigh = false
    let resetHigh = false
    let limit = 0
    return {
      block: () => (limit = Math.round(limitValue())),
      sample: (trigger, reset) => {
        const t = trigger >= HIGH
        const r = reset >= HIGH
        if (r && !resetHigh) count = 0
        else if (t && !triggerHigh) count = limit > 0 ? (count + 1) % limit : count + 1
        triggerHigh = t
        resetHigh = r
        return count
      },
      reset: () => {
        count = 0
        triggerHigh = false
        resetHigh = false
      },
    }
  },
})

const CLOCK_UNITS = ['Hz', 'BPM', 'beat'] as const

/** Cycles per second for a Rate, by the Per choice: Hz as it is, BPM over sixty, beat times the beats the tempo has in a second. */
const CLOCK_PER_SECOND: ReadonlyArray<(rate: number, tempo: number) => number> = [(rate) => rate, (rate) => rate / 60, (rate, tempo) => (rate * tempo) / 60]

/**
 * A steady on/off square: Rate times a second (Hz), a minute (BPM), or a beat of the project's tempo (beat: 1 is once per beat, 4 is
 * sixteenths), high for Width of each cycle. A rise of Reset restarts the cycle. In beats it follows the tempo, which is read again
 * every block, so changing the project's tempo changes the clock without touching the node.
 */
export const clockNode = mathNode({
  type: 'clock',
  label: 'Clock',
  carries: 'gate',
  inNotes: false,
  operands: [{ id: 'reset', label: 'Reset', default: 0, carries: 'trigger' }],
  extra: [
    { id: 'rate', label: 'Rate', min: 0.01, max: 2000, default: 2 },
    { id: 'unit', label: 'Per', min: 0, max: CLOCK_UNITS.length - 1, default: 0, step: 1, options: CLOCK_UNITS },
    { id: 'width', label: 'Width', min: 0.01, max: 0.99, default: 0.5, step: 0.01 },
  ],
  make: ({ read, sampleRate, block }) => {
    const widthValue = read('width')
    const unitValue = read('unit')
    const rateValue = read('rate')
    let phase = 0
    let resetHigh = false
    let width = 0.5
    let step = 0
    return {
      block: () => {
        width = widthValue()
        const perSecond = (CLOCK_PER_SECOND[Math.round(unitValue())] ?? CLOCK_PER_SECOND[0]!)(rateValue(), block.tempo)
        step = perSecond / sampleRate
      },
      sample: (reset) => {
        const now = reset >= HIGH
        if (now && !resetHigh) phase = 0
        resetHigh = now
        const out = phase < width ? 1 : 0
        phase += step
        if (phase >= 1) phase -= Math.floor(phase)
        return out
      },
      reset: () => {
        phase = 0
        resetHigh = false
      },
    }
  },
})

/** Lets through every Nth cycle of a clock (its first, then each Nth after): half-time, a bar marker, a rhythm from a steady beat. */
export const dividerNode = mathNode({
  type: 'divider',
  label: 'Clock divider',
  carries: 'gate',
  inNotes: false,
  operands: [
    { id: 'in', label: 'In', default: 0, carries: 'gate' },
    { id: 'reset', label: 'Reset', default: 0, carries: 'trigger' },
  ],
  extra: [{ id: 'by', label: 'Divide by', min: 1, max: 64, default: 2, step: 1 }],
  make: ({ read }) => {
    const byValue = read('by')
    let count = -1
    let inHigh = false
    let resetHigh = false
    let open = false
    let by = 2
    return {
      block: () => (by = Math.max(1, Math.round(byValue()))),
      sample: (input, reset) => {
        const i = input >= HIGH
        const r = reset >= HIGH
        if (r && !resetHigh) count = -1
        if (i && !inHigh) {
          count = (count + 1) % by
          open = count === 0
        }
        inHigh = i
        resetHigh = r
        return i && open ? 1 : 0
      },
      reset: () => {
        count = -1
        inHigh = false
        resetHigh = false
        open = false
      },
    }
  },
})

/** The input, a little later: Time seconds ago. It starts as the first value it sees, so there is no jump up from zero. */
export const controlDelayNode = mathNode({
  type: 'controlDelay',
  label: 'Control delay',
  inNotes: false,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [{ id: 'time', label: 'Time', min: 0, max: MAX_CONTROL_DELAY, default: 0.1, unit: 's' }],
  make: ({ read, sampleRate }) => {
    const timeValue = read('time')
    const size = Math.ceil(MAX_CONTROL_DELAY * sampleRate) + 2
    const history = new Float32Array(size)
    let write = 0
    let primed = false
    let back = 0
    return {
      block: () => (back = Math.min(size - 1, Math.max(0, Math.round(timeValue() * sampleRate)))),
      sample: (value) => {
        if (!primed) {
          history.fill(value)
          primed = true
        }
        history[write] = value
        const out = history[(write - back + size) % size] ?? 0
        write = (write + 1) % size
        return out
      },
      reset: () => {
        history.fill(0)
        write = 0
        primed = false
      },
    }
  },
})
