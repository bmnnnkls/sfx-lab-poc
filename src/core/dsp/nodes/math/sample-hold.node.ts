import { mathNode } from './math-node'

/**
 * Takes a value of `in` each time `trigger` rises through 0.5 and holds it until the next: a stepped random control from
 * noise, or a note's pitch held after it ends. Until the first trigger it holds the first value it saw.
 */
export const sampleHoldNode = mathNode({
  type: 'sampleHold',
  label: 'Sample and hold',
  operands: [
    { id: 'in', label: 'In', default: 0 },
    { id: 'trigger', label: 'Trigger', default: 0, carries: 'trigger' },
  ],
  make: ({ lanes: { a, b, out } }) => {
    /** The value held: a double, so in a typed array, where writing it boxes nothing. */
    const held = new Float64Array(1)
    let primed = false
    let high = false
    return {
      run: (from, to) => {
        let value = held[0] as number
        for (let i = from; i < to; i++) {
          const now = (b[i] as number) > 0.5
          if (!primed || (now && !high)) {
            value = a[i] as number
            primed = true
          }
          high = now
          out[i] = value
        }
        held[0] = value
      },
      reset: () => {
        held[0] = 0
        primed = false
        high = false
      },
    }
  },
})
