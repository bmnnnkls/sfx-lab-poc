import { describe, expect, it } from 'vitest'
import { EXP2_MAX, EXP2_MIN, exp2 } from './fast-math'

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
    // A note to Hz as the sampler converts one, 440 · 2^((note − 69) / 12).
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
  })
})
