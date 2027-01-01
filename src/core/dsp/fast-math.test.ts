import { describe, expect, it } from 'vitest'
import { SINE_FIT, TAN_FIT, remez } from '../../../tests/harness/fast-math-fit'
import { harmonicLevels } from '../../../tests/harness/quality'
import { EXP2_MAX, EXP2_MIN, LOG2_MIN, SIN_TURN_COEFFICIENTS, TAN_PI_COEFFICIENTS, exp2, exp2At, log2, sinTurn, sinTurnAt, tanPi, tanPiAt } from './fast-math'

/** A thousandth of a cent as a ratio less 1: the most ADR-0005 rule 7 lets a fast pitch conversion be off by. */
const THOUSANDTH_OF_A_CENT = 2 ** (0.001 / 1200) - 1

/** The largest relative error of `exp2` against `2 **` over `inputs`, and where. */
const worst = (inputs: Iterable<number>): { error: number; at: number } => {
  let error = 0
  let at = Number.NaN
  for (const x of inputs) {
    const exact = 2 ** x
    const found = Math.abs(exp2(x) / exact - 1)
    if (found > error) {
      error = found
      at = x
    }
  }
  return { error, at }
}

function* grid(from: number, to: number, steps: number): Generator<number> {
  for (let k = 0; k <= steps; k++) yield from + ((to - from) * k) / steps
}

describe('exp2', () => {
  it('is within a thousandth of a cent of 2 ** x over its whole range, with room to spare (ADR-0005 rule 7)', () => {
    expect(THOUSANDTH_OF_A_CENT).toBeCloseTo(5.776e-7, 9)
    // Every stretch between two whole numbers, finely, and the whole range at an odd step so no point is special.
    const fine = function* (): Generator<number> {
      for (let n = EXP2_MIN; n < EXP2_MAX; n++) yield* grid(n, n + 1, 2048)
    }
    const { error, at } = worst(fine())
    expect(error, `worst at ${at}`).toBeLessThan(THOUSANDTH_OF_A_CENT)
    // What the file states: under 3e-9, two hundred times inside the limit.
    expect(error, `worst at ${at}`).toBeLessThan(3e-9)
    expect(worst(grid(EXP2_MIN, EXP2_MAX, 999_983)).error).toBeLessThan(3e-9)
  })

  it('is as close next to the reduction’s seams (the halves, where the whole part rounds the other way) and at the ends', () => {
    const seams: number[] = []
    for (let n = EXP2_MIN; n < EXP2_MAX; n++) {
      const half = n + 0.5
      for (const x of [half, half - 1e-12, half + 1e-12, Math.fround(half) - 2 ** -20, half + 2 ** -20]) seams.push(x)
    }
    expect(worst(seams).error).toBeLessThan(3e-9)
    expect(worst([EXP2_MIN, EXP2_MAX, EXP2_MIN + 1e-9, EXP2_MAX - 1e-9]).error).toBeLessThan(3e-9)
  })

  it('is exact for whole numbers: octaves, and 1 at 0', () => {
    for (let n = EXP2_MIN; n <= EXP2_MAX; n++) expect(exp2(n), `${n}`).toBe(2 ** n)
    expect(exp2(0)).toBe(1)
    expect(exp2(-0)).toBe(1)
  })

  it('covers what the nodes ask of it: a detune of ±1200 cents, a cutoff’s ten octaves, a note across MIDI', () => {
    expect(worst(grid(-1, 1, 240_000)).error).toBeLessThan(3e-9)
    for (const cents of [-1200, -700, -1, 0, 1, 7, 1200]) expect(Math.abs(exp2(cents / 1200) / 2 ** (cents / 1200) - 1)).toBeLessThan(THOUSANDTH_OF_A_CENT)
    expect(worst(grid(0, Math.log2(1000), 100_000)).error).toBeLessThan(3e-9)
    // A note to Hz as the comb converts one, 440 · 2^((note − 69) / 12).
    for (let note = 0; note <= 127; note += 0.25) expect(Math.abs((440 * exp2((note - 69) / 12)) / (440 * 2 ** ((note - 69) / 12)) - 1)).toBeLessThan(3e-9)
  })

  it('holds past its range at the nearer end, and gives NaN for NaN', () => {
    expect(exp2(-1000)).toBe(2 ** EXP2_MIN)
    expect(exp2(-Infinity)).toBe(2 ** EXP2_MIN)
    expect(exp2(1000)).toBe(2 ** EXP2_MAX)
    expect(exp2(Infinity)).toBe(2 ** EXP2_MAX)
    expect(exp2(Number.NaN)).toBeNaN()
  })

  it('rises with its input: no step at a seam, where a pitch sweep would click', () => {
    let previous = exp2(-3)
    for (const x of grid(-3, 3, 600_000)) {
      const value = exp2(x)
      expect(value >= previous, `${x}`).toBe(true)
      previous = value
    }
  }, 60_000)
})

/** A thousandth of a cent as a difference of base-2 logarithms: the most a fast conversion into octaves may be off by. */
const THOUSANDTH_OF_A_CENT_IN_OCTAVES = 0.001 / 1200

/** The largest absolute error of `log2` against `Math.log2` over `inputs`, and where. */
const worstLog = (inputs: Iterable<number>): { error: number; at: number } => {
  let error = 0
  let at = Number.NaN
  for (const x of inputs) {
    const found = Math.abs(log2(x) - Math.log2(x))
    if (found > error) {
      error = found
      at = x
    }
  }
  return { error, at }
}

describe('exp2At', () => {
  it('is exp2 bit for bit, written in place, over the range, its seams, past its ends and at NaN', () => {
    const inputs = [...grid(EXP2_MIN - 3, EXP2_MAX + 3, 99_991), ...grid(-0.5000001, -0.4999999, 64), ...grid(0.4999999, 0.5000001, 64), 0, -0, Infinity, -Infinity, Number.NaN]
    const cell = new Float64Array(3)
    for (const x of inputs) {
      cell[1] = x
      exp2At(cell, 1)
      expect(Object.is(cell[1], exp2(x)), `${x}`).toBe(true)
    }
    expect([cell[0], cell[2]]).toEqual([0, 0])
  })
})

describe('log2', () => {
  it('is within a thousandth of a cent of Math.log2 over its whole range, with room to spare (ADR-0005 rule 7)', () => {
    expect(THOUSANDTH_OF_A_CENT_IN_OCTAVES).toBeCloseTo(8.333e-7, 9)
    // The error depends on the mantissa only (the exponent is exact): one octave very finely, then every octave of the range.
    const octave = worstLog(grid(1, 2, 2_000_000))
    expect(octave.error, `worst at ${octave.at}`).toBeLessThan(THOUSANDTH_OF_A_CENT_IN_OCTAVES)
    // What the file states: under 1.1e-9, about 800 times inside the limit.
    expect(octave.error, `worst at ${octave.at}`).toBeLessThan(1.1e-9)
    const everyOctave = function* (): Generator<number> {
      for (let n = -1022; n < 1023; n++) for (const x of grid(1, 2, 256)) yield x * 2 ** n
    }
    expect(worstLog(everyOctave()).error).toBeLessThan(1.1e-9)
    expect(worstLog([LOG2_MIN, LOG2_MIN * 1.5, Number.MAX_VALUE, Number.MAX_VALUE / 3]).error).toBeLessThan(1.1e-9)
  })

  it('is as close next to the reduction’s seam (√2, where the mantissa is halved) and rises across it', () => {
    const seams: number[] = []
    for (let n = -40; n < 40; n++) {
      const seam = Math.SQRT2 * 2 ** n
      for (const x of [seam, seam * (1 - 1e-15), seam * (1 + 1e-15), seam * (1 - 2 ** -30), seam * (1 + 2 ** -30)]) seams.push(x)
    }
    expect(worstLog(seams).error).toBeLessThan(1.1e-9)
    let previous = log2(0.25)
    for (const x of grid(0.25, 8, 600_000)) {
      const value = log2(x)
      expect(value >= previous, `${x}`).toBe(true)
      previous = value
    }
  }, 60_000)

  it('is exact for whole powers of two: octaves, and 0 at 1', () => {
    for (let n = -1022; n <= 1023; n++) expect(log2(2 ** n), `${n}`).toBe(n)
    expect(log2(1)).toBe(0)
  })

  it('covers what the parameter tables ask of it: a cutoff’s or a frequency’s value over its knob’s bottom, across MIDI', () => {
    // norm on a logarithmic knob is log2(value / min) / log2(max / min): values from the bottom to the top of the travel.
    expect(worstLog(grid(1, 1000, 1_000_000)).error).toBeLessThan(1.1e-9)
    expect(worstLog(grid(1, 200, 100_000)).error).toBeLessThan(1.1e-9)
    for (let note = 0; note <= 127; note += 0.25) {
      const hz = 440 * 2 ** ((note - 69) / 12)
      expect(Math.abs(12 * log2(hz / 440) + 69 - note), `${note}`).toBeLessThan(12 * THOUSANDTH_OF_A_CENT_IN_OCTAVES)
    }
  })

  it('undoes exp2 within the two bounds together', () => {
    for (const x of grid(-10, 10, 100_000)) expect(Math.abs(log2(exp2(x)) - x)).toBeLessThan(1.1e-9 + 3e-9 / Math.LN2)
  })

  it('outside its range: the value at its bottom below it, −Infinity at 0, +Infinity at +Infinity, NaN for a negative number and NaN', () => {
    expect(log2(LOG2_MIN)).toBe(-1022)
    expect(log2(LOG2_MIN / 4)).toBe(-1022)
    expect(log2(Number.MIN_VALUE)).toBe(-1022)
    expect(log2(0)).toBe(-Infinity)
    expect(log2(-0)).toBe(-Infinity)
    expect(log2(Infinity)).toBe(Infinity)
    expect(log2(-1)).toBeNaN()
    expect(log2(-Infinity)).toBeNaN()
    expect(log2(Number.NaN)).toBeNaN()
  })
})

/** The sine of `x` turns through its exact reduction: `x` less its nearest whole number is exact, and Math.sin is right to an ulp there. */
const exactSine = (x: number): number => Math.sin(2 * Math.PI * (x - Math.round(x)))

/** The largest absolute error of `sinTurn` over `inputs`, and where. */
const worstSine = (inputs: Iterable<number>): { error: number; at: number } => {
  let error = 0
  let at = Number.NaN
  for (const x of inputs) {
    const found = Math.abs(sinTurn(x) - exactSine(x))
    if (found > error) {
      error = found
      at = x
    }
  }
  return { error, at }
}

/** What `sinTurn` states: 3.4e-9, −169 dBFS (3.338e-9 measured on every grid below). */
const SINE_BOUND = 3.4e-9

describe('sinTurn', () => {
  it('is within 3.4e-9 (−169 dBFS) of the sine over a whole turn, finely, and at every phase a node keeps', () => {
    const turn = worstSine(grid(-0.5, 0.5, 2_000_000))
    expect(turn.error, `worst at ${turn.at}`).toBeLessThan(SINE_BOUND)
    expect(20 * Math.log10(turn.error)).toBeLessThan(-169)
    // Next to the reduction's seams: the quarter turns, where |y| folds, and the half turns, where the whole part rounds the other way.
    const seams: number[] = []
    for (let quarter = -8; quarter <= 8; quarter++) {
      const seam = quarter / 4
      for (const x of [seam, seam - 1e-12, seam + 1e-12, seam - 2 ** -30, seam + 2 ** -30]) seams.push(x)
    }
    expect(worstSine(seams).error).toBeLessThan(SINE_BOUND)
    // A phase in [0, 1) as an oscillator keeps it, at an odd step; and far from 0, to 2^20 turns either way.
    expect(worstSine(grid(0, 1, 999_983)).error).toBeLessThan(SINE_BOUND)
    expect(worstSine(grid(-(2 ** 20), 2 ** 20, 999_983)).error).toBeLessThan(SINE_BOUND)
  })

  it('is 0 exactly at every half turn and ±1 within its bound at the quarters, and never past 1 by more', () => {
    for (const x of [0, -0, 0.5, -0.5, 1, -1, 1.5, 7, -12.5]) expect(sinTurn(x), `${x}`).toBe(0)
    expect(Math.abs(sinTurn(0.25) - 1)).toBeLessThan(SINE_BOUND)
    expect(Math.abs(sinTurn(-0.25) + 1)).toBeLessThan(SINE_BOUND)
    expect(Math.abs(sinTurn(0.75) + 1)).toBeLessThan(SINE_BOUND)
    let largest = 0
    for (const x of grid(0, 1, 400_000)) largest = Math.max(largest, Math.abs(sinTurn(x)))
    expect(largest).toBeLessThan(1 + SINE_BOUND)
  })

  it('is odd to the last bits (the shift by ¼ rounds), and gives NaN for NaN and ±Infinity', () => {
    for (const x of grid(-0.5, 0.5, 10_007)) expect(Math.abs(sinTurn(-x) + sinTurn(x)), `${x}`).toBeLessThan(1e-15)
    expect(sinTurn(Number.NaN)).toBeNaN()
    expect(sinTurn(Infinity)).toBeNaN()
    expect(sinTurn(-Infinity)).toBeNaN()
  })

  it('makes a sine wave with no harmonic above −120 dBFS (the plan’s bound for the oscillator’s sine)', () => {
    const rate = 48_000
    for (const hz of [110, 1000.5, 2093.0045]) {
      const signal = new Float64Array(8192 + 65536)
      for (let n = 0; n < signal.length; n++) signal[n] = sinTurn(((hz * n) / rate) % 1)
      const levels = harmonicLevels(signal, rate, hz, (k) => (k === 1 ? 1 : 0), { maxHz: 20_000 })
      expect(Math.abs(levels[0]!.dbfs), `${hz} Hz: the fundamental at 0 dBFS`).toBeLessThan(0.01)
      const loudest = Math.max(...levels.slice(1).map((level) => level.dbfs))
      expect(loudest, `${hz} Hz`).toBeLessThan(-120)
    }
  })
})

describe('sinTurnAt', () => {
  it('is sinTurn bit for bit, written in place, over a turn, its seams, far phases and NaN', () => {
    const inputs = [...grid(-2, 2, 99_991), ...grid(-0.2500001, -0.2499999, 64), ...grid(0.4999999, 0.5000001, 64), 0, -0, 2 ** 20 + 0.3, -(2 ** 20) - 0.7, Infinity, -Infinity, Number.NaN]
    const cell = new Float64Array(3)
    for (const x of inputs) {
      cell[1] = x
      sinTurnAt(cell, 1)
      expect(Object.is(cell[1], sinTurn(x)), `${x}`).toBe(true)
    }
    expect([cell[0], cell[2]]).toEqual([0, 0])
  })
})

/**
 * tan(πx) to an ulp or two: by its cofunction above a quarter, since ½ − x is exact there and π·x rounded next to the pole is off
 * by a relative 2^-53 / (½ − |x|).
 */
const exactTan = (x: number): number => (Math.abs(x) <= 0.25 ? Math.tan(Math.PI * x) : Math.sign(x) / Math.tan(Math.PI * (0.5 - Math.abs(x))))

/** The largest relative error of `tanPi` against tan(πx) over `inputs`, and where. */
const worstTan = (inputs: Iterable<number>): { error: number; at: number } => {
  let error = 0
  let at = Number.NaN
  for (const x of inputs) {
    if (x === 0) continue
    const found = Math.abs(tanPi(x) / exactTan(x) - 1)
    if (found > error) {
      error = found
      at = x
    }
  }
  return { error, at }
}

/** A hundredth of a cent as a ratio less 1: the most the plan lets a filter's cutoff be off by. */
const HUNDREDTH_OF_A_CENT = 2 ** (0.01 / 1200) - 1

describe('tanPi', () => {
  it('is within a relative 4e-8 of tan(πx) for |x| under ½, to the pole', () => {
    const half = worstTan(grid(0, 0.4999999, 2_000_000))
    expect(half.error, `worst at ${half.at}`).toBeLessThan(4e-8)
    // Close to the pole, where the factor ¼ − x² carries it, and at the bottom, where x is tiny.
    expect(worstTan([0.49999, 0.499999, 0.4999999, 0.5 - 2 ** -30, 1e-3, 1e-6, 1e-12, 1e-300]).error).toBeLessThan(4e-8)
    expect(worstTan(grid(-0.4999999, 0, 99_991)).error).toBeLessThan(4e-8)
  })

  it('puts a cutoff from 20 Hz to 20 kHz within a hundredth of a cent at 44.1, 48 and 96 kHz, with room to spare', () => {
    expect(HUNDREDTH_OF_A_CENT).toBeCloseTo(5.776e-6, 9)
    for (const rate of [44_100, 48_000, 96_000]) {
      let worst = 0
      for (let step = 0; step <= 200_000; step++) {
        const cutoff = 20 * 1000 ** (step / 200_000)
        // The cutoff the coefficient gives back, by the exact inverse of g = tan(π·fc/fs).
        const given = (rate * Math.atan(tanPi(cutoff / rate))) / Math.PI
        worst = Math.max(worst, Math.abs(1200 * Math.log2(given / cutoff)))
      }
      expect(worst, `${rate} Hz`).toBeLessThan(0.01)
      // What the file states: 6.5e-5 cent at most, 150 times inside.
      expect(worst, `${rate} Hz`).toBeLessThan(7e-5)
    }
  })

  it('is odd, 0 at 0, ±Infinity at ±½, and NaN for NaN', () => {
    for (const x of grid(-0.49, 0.49, 10_007)) expect(Object.is(tanPi(-x), -tanPi(x)), `${x}`).toBe(true)
    expect(tanPi(0)).toBe(0)
    expect(Object.is(tanPi(-0), -0)).toBe(true)
    expect(tanPi(0.25)).toBeCloseTo(1, 7)
    expect(tanPi(0.5)).toBe(Infinity)
    expect(tanPi(-0.5)).toBe(-Infinity)
    expect(tanPi(Number.NaN)).toBeNaN()
  })

  it('rises with its input over (−½, ½): a cutoff sweep never steps back', () => {
    let previous = tanPi(-0.4999)
    for (const x of grid(-0.4999, 0.4999, 600_000)) {
      const value = tanPi(x)
      expect(value >= previous, `${x}`).toBe(true)
      previous = value
    }
  }, 60_000)
})

describe('tanPiAt', () => {
  it('is tanPi bit for bit, written in place, over its range, at its pole, past it and at NaN', () => {
    const inputs = [...grid(-0.6, 0.6, 99_991), ...grid(0.4999999, 0.5000001, 64), 0, -0, 0.5, -0.5, Infinity, Number.NaN]
    const cell = new Float64Array(3)
    for (const x of inputs) {
      cell[1] = x
      tanPiAt(cell, 1)
      expect(Object.is(cell[1], tanPi(x)), `${x}`).toBe(true)
    }
    expect([cell[0], cell[2]]).toEqual([0, 0])
  })
})

describe('the fits of sinTurn and tanPi', () => {
  it('are what the fitting script gives, bit for bit: the constants are reproduced', () => {
    const sine = remez(SINE_FIT)
    const tan = remez(TAN_FIT)
    expect(SIN_TURN_COEFFICIENTS).toEqual(sine.coefficients)
    expect(TAN_PI_COEFFICIENTS).toEqual(tan.coefficients)
    // The bounds the module states, on the fits' own grids.
    expect(sine.worst).toBeLessThan(3.34e-9)
    expect(tan.worst).toBeLessThan(3.8e-8)
  })
})
