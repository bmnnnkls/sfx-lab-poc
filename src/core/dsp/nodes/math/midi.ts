import { mathNode } from './math-node'

const TUNING = { id: 'tuning', label: 'Tuning (A4)', min: 400, max: 480, default: 440, unit: 'Hz', step: 0.01 }
const A4 = 69

/** Keeps the exponent finite: far outside any instrument, so no musical value is touched. */
const MIN_NOTE = -120
const MAX_NOTE = 260

export const midiToHzNode = mathNode({
  type: 'midiToHz',
  label: 'MIDI to Hz',
  pure: true,
  operands: [{ id: 'note', label: 'Note', default: A4, carries: 'pitch' }],
  extra: [TUNING],
  // Fractional notes work: 60.5 is a quarter tone above middle C.
  make: ({ held, indexOf, lanes: { a, out } }) => {
    const input = indexOf('tuning')
    const tuning = Float64Array.of(440)
    return {
      block: () => {
        tuning[0] = held[input] as number
      },
      run: (from, to) => {
        const hz = tuning[0] as number
        for (let i = from; i < to; i++) out[i] = hz * 2 ** ((Math.min(MAX_NOTE, Math.max(MIN_NOTE, a[i] as number)) - A4) / 12)
      },
    }
  },
})

/** Note 0's frequency over A4's, worked out once: Tuning enters the output directly, and its `block` is one multiply by this. */
const NOTE_ZERO = 2 ** (-A4 / 12)

export const hzToMidiNode = mathNode({
  type: 'hzToMidi',
  label: 'Hz to MIDI',
  carries: 'pitch',
  pure: true,
  operands: [{ id: 'hz', label: 'Hz', default: 440 }],
  extra: [TUNING],
  // Zero and below (and anything under note 0) give note 0, the lowest, rather than -Infinity or NaN.
  make: ({ held, indexOf, lanes: { a, out } }) => {
    const input = indexOf('tuning')
    /** The tuning, and the frequency of note 0 under it. */
    const settings = Float64Array.of(440, 440 * NOTE_ZERO)
    return {
      block: () => {
        const tuning = held[input] as number
        settings[0] = tuning
        settings[1] = tuning * NOTE_ZERO
      },
      run: (from, to) => {
        const tuning = settings[0] as number
        const lowest = settings[1] as number
        for (let i = from; i < to; i++) out[i] = A4 + 12 * Math.log2(Math.max(a[i] as number, lowest) / tuning)
      },
    }
  },
})
