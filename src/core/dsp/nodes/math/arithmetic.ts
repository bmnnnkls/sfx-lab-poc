import { mathNode } from './math-node'

const A = { id: 'a', label: 'A' }
const B = { id: 'b', label: 'B' }

export const addNode = mathNode({
  type: 'add',
  label: 'Add',
  pure: true,
  operands: [{ ...A, default: 0 }, { ...B, default: 0 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = (a[i] as number) + (b[i] as number)
    },
  }),
})

export const multiplyNode = mathNode({
  type: 'multiply',
  label: 'Multiply',
  pure: true,
  operands: [{ ...A, default: 1 }, { ...B, default: 1 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = (a[i] as number) * (b[i] as number)
    },
  }),
})

export const invertNode = mathNode({
  type: 'invert',
  label: 'Invert',
  pure: true,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  make: ({ lanes: { a, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = -(a[i] as number)
    },
  }),
})

export const minNode = mathNode({
  type: 'min',
  label: 'Min',
  pure: true,
  operands: [{ ...A, default: 0 }, { ...B, default: 0 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = Math.min(a[i] as number, b[i] as number)
    },
  }),
})

export const maxNode = mathNode({
  type: 'max',
  label: 'Max',
  pure: true,
  operands: [{ ...A, default: 0 }, { ...B, default: 0 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = Math.max(a[i] as number, b[i] as number)
    },
  }),
})

export const clampNode = mathNode({
  type: 'clamp',
  label: 'Clamp',
  pure: true,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  extra: [
    // Wide bounds, no real knob range: bindings only (ADR-0004 "The value of a parameter" rule 7).
    { id: 'min', label: 'Min', min: -100000, max: 100000, default: 0, bindingsOnly: true },
    { id: 'max', label: 'Max', min: -100000, max: 100000, default: 1, bindingsOnly: true },
  ],
  // Reversed limits are swapped rather than refused, so a typo cannot make the output jump.
  make: ({ held, indexOf, lanes: { a, out } }) => {
    const min = indexOf('min')
    const max = indexOf('max')
    /** The lower and the upper limit. */
    const limits = Float64Array.of(0, 1)
    return {
      block: () => {
        limits[0] = Math.min(held[min] as number, held[max] as number)
        limits[1] = Math.max(held[min] as number, held[max] as number)
      },
      run: (from, to) => {
        const low = limits[0] as number
        const high = limits[1] as number
        for (let i = from; i < to; i++) out[i] = Math.min(high, Math.max(low, a[i] as number))
      },
    }
  },
})

export const compareNode = mathNode({
  type: 'compare',
  label: 'Compare',
  carries: 'gate',
  pure: true,
  operands: [{ ...A, default: 0 }, { id: 'b', label: 'Threshold', default: 0.5 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = (a[i] as number) > (b[i] as number) ? 1 : 0
    },
  }),
})

export const subtractNode = mathNode({
  type: 'subtract',
  label: 'Subtract',
  pure: true,
  operands: [{ ...A, default: 0 }, { ...B, default: 0 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = (a[i] as number) - (b[i] as number)
    },
  }),
})

/** Dividing by zero gives 0, not Infinity: a control that is dragged through 0 must not blow the sound up. */
export const divideNode = mathNode({
  type: 'divide',
  label: 'Divide',
  pure: true,
  operands: [{ ...A, default: 1 }, { ...B, default: 1 }],
  make: ({ lanes: { a, b, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) {
        const divisor = b[i] as number
        out[i] = divisor === 0 ? 0 : (a[i] as number) / divisor
      }
    },
  }),
})

export const absNode = mathNode({
  type: 'abs',
  label: 'Abs',
  pure: true,
  operands: [{ id: 'in', label: 'In', default: 0 }],
  make: ({ lanes: { a, out } }) => ({
    run: (from, to) => {
      for (let i = from; i < to; i++) out[i] = Math.abs(a[i] as number)
    },
  }),
})

/** A fixed value: the same as a control nobody turns, as a node a patch can read like a number. */
export const constantNode = mathNode({
  type: 'constant',
  label: 'Constant',
  pure: true,
  operands: [],
  // Wide bounds, no real knob range: bindings only (ADR-0004 "The value of a parameter" rule 7).
  extra: [{ id: 'value', label: 'Value', min: -100000, max: 100000, default: 1, bindingsOnly: true }],
  make: ({ held, indexOf, lanes: { out } }) => {
    const input = indexOf('value')
    const value = new Float64Array(1)
    return {
      block: () => {
        value[0] = held[input] as number
      },
      run: (from, to) => {
        const v = value[0] as number
        for (let i = from; i < to; i++) out[i] = v
      },
    }
  },
})
