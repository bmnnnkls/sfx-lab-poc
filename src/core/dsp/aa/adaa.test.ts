import { describe, expect, it } from 'vitest'
import { aliasing } from '../../../../tests/harness/quality'
import { ADAA_EPSILON, ADAA_STATE, clearAdaa, logCosh, tanhAdaa, tanhAdaaAt } from './adaa'
import { Oversampler } from './halfband'

/** The mean of `tanh` over the line from `a` to `b`: Gauss–Legendre at five points on each panel of at most 0.01, past a double's precision. */
const meanTanh = (a: number, b: number): number => {
  const nodes = [0, -0.5384693101056831, 0.5384693101056831, -0.906179845938664, 0.906179845938664]
  const weights = [0.5688888888888889, 0.47862867049936647, 0.47862867049936647, 0.23692688505618908, 0.23692688505618908]
  const panels = Math.max(1, Math.ceil(Math.abs(b - a) / 0.01))
  const width = (b - a) / panels
  let sum = 0
  for (let p = 0; p < panels; p++) {
    const centre = a + (p + 0.5) * width
    for (let k = 0; k < 5; k++) sum += (weights[k] as number) * Math.tanh(centre + 0.5 * width * (nodes[k] as number))
  }
  return sum / (2 * panels)
}

/** The curve over a whole signal from rest, as a node runs it block by block (`sizes` repeated). */
const curveOf = (input: Float64Array, sizes: readonly number[] = [input.length]): Float64Array => {
  const state = new Float64Array(ADAA_STATE)
  const output = new Float64Array(input.length)
  for (let at = 0, k = 0; at < input.length; k++) {
    const frames = Math.min(sizes[k % sizes.length] as number, input.length - at)
    tanhAdaa(state, input.subarray(at, at + frames), output.subarray(at, at + frames), frames)
    at += frames
  }
  return output
}

/** A sine of `hz` at `db` dBFS, `frames` long, at 48 kHz. */
const sine = (hz: number, db: number, frames: number, rate = 48000): Float64Array => {
  const amplitude = 10 ** (db / 20)
  return Float64Array.from({ length: frames }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate))
}

/** A signal that runs every path: steps large and small, equal frames, both signs, the threshold's either side. */
const mixed = (): Float64Array => {
  const values = [0, 0, 0.3, 0.3, -0.3, 2, 2 + ADAA_EPSILON * 0.5, 2 + ADAA_EPSILON * 2, -7.9, 7.9, 1e-9, -1e-9, 40, 41, 1e6, -1e6, 1e6, 1e6, 0.5]
  for (let i = 0; i < 300; i++) values.push(8 * Math.sin(i * 0.731) * Math.cos(i * 0.193))
  return Float64Array.from(values)
}

describe('logCosh', () => {
  it('is log(cosh x) where that can be computed, within a few ulps', () => {
    for (let x = -20; x <= 20; x += 0.0137) {
      const reference = Math.log(Math.cosh(x))
      if (reference < 1e-3) continue
      expect(Math.abs(logCosh(x) - reference)).toBeLessThan(4e-16 * Math.max(1, reference))
    }
  })

  it('is within an ulp of x near 0 (where it is x² / 2), which the form with log 2 is not: a quotient over a small step keeps its precision', () => {
    // log cosh's series to x¹², whose next term is under 1e-17 of it below 0.05.
    const series = (x: number): number => {
      const y = x * x
      return y * (1 / 2 + y * (-1 / 12 + y * (1 / 45 + y * (-17 / 2520 + y * (31 / 14175 + y * (-691 / 935550))))))
    }
    const withLog2 = (x: number): number => Math.abs(x) + Math.log1p(Math.exp(-2 * Math.abs(x))) - Math.LN2
    let worstWithLog2 = 0
    for (let exponent = -20; exponent <= Math.log10(0.05); exponent += 0.001) {
      for (const x of [10 ** exponent, -(10 ** exponent)]) {
        expect(Math.abs(logCosh(x) - series(x)), `${x}`).toBeLessThan(3e-16 * Math.abs(x))
        worstWithLog2 = Math.max(worstWithLog2, Math.abs(withLog2(x) - series(x)) / Math.abs(x))
      }
    }
    // Measured 2.1e-16 · |x| here, against up to 2 · |x| for the form with log 2.
    expect(worstWithLog2).toBeGreaterThan(1)
    expect(logCosh(0)).toBe(0)
  })

  it('never overflows: |x| − log 2 for large x, finite up to the largest double', () => {
    for (const x of [710, 1000, 1e6, -1e6, 1e300, -Number.MAX_VALUE]) {
      expect(Number.isFinite(logCosh(x))).toBe(true)
      expect(logCosh(x)).toBe(Math.abs(x) - Math.LN2)
    }
  })

  it('is even, and its slope is tanh', () => {
    for (let x = -12; x <= 12; x += 0.25) {
      expect(logCosh(-x)).toBe(logCosh(x))
      const h = 1e-5
      expect(Math.abs((logCosh(x + h) - logCosh(x - h)) / (2 * h) - Math.tanh(x))).toBeLessThan(1e-9)
    }
  })
})

describe('tanhAdaa', () => {
  it('is the mean of tanh over each frame’s step from the one before, within 1e-9, from 1e-3 to beyond +36 dB', () => {
    const input = mixed()
    const output = curveOf(input)
    let previous = 0
    for (let i = 0; i < input.length; i++) {
      const x = input[i] as number
      // The steps to and from ±1e6 are the next test's (finite, within the curve's range): too long to integrate here.
      if (Math.abs(x) <= 1e5 && Math.abs(previous) <= 1e5) expect(Math.abs((output[i] as number) - meanTanh(previous, x)), `frame ${i}: ${previous} to ${x}`).toBeLessThan(1e-9)
      previous = x
    }
    for (const db of [-60, -20, 0, 18, 36]) {
      const signal = sine(997, db, 4000)
      const curved = curveOf(signal)
      for (let i = 1; i < signal.length; i++) expect(Math.abs((curved[i] as number) - meanTanh(signal[i - 1] as number, signal[i] as number)), `${db} dB, frame ${i}`).toBeLessThan(1e-9)
    }
  })

  it('reads the curve at the midpoint where two frames are within the threshold, and the two rules meet there without a step', () => {
    const state = new Float64Array(ADAA_STATE)
    for (const x of [-30, -2, -0.4, 0, 0.7, 3, 25]) {
      for (const step of [0, ADAA_EPSILON * 0.999, -ADAA_EPSILON * 0.999]) {
        state[0] = x
        state[1] = logCosh(x)
        const values = Float64Array.of(x + step)
        tanhAdaaAt(state, values, 0)
        expect(values[0]).toBe(Math.tanh(0.5 * (x + (x + step))))
      }
      // Just past the threshold, the quotient: within 1e-10 of the midpoint's value (the meeting has no audible step).
      state[0] = x
      state[1] = logCosh(x)
      const past = Float64Array.of(x + ADAA_EPSILON * 1.001)
      tanhAdaaAt(state, past, 0)
      expect(Math.abs((past[0] as number) - Math.tanh(x + ADAA_EPSILON * 0.5005))).toBeLessThan(1e-10)
    }
  })

  it('is finite for inputs up to 1e6 and for two equal frames, and stays within the curve’s range', () => {
    const values: number[] = []
    for (const magnitude of [1e-3, 1, 63, 1e3, 1e5, 1e6]) values.push(magnitude, magnitude, -magnitude, -magnitude, magnitude, magnitude * 0.999999, 0, magnitude)
    const input = Float64Array.from(values)
    const output = curveOf(input)
    for (let i = 0; i < input.length; i++) {
      expect(Number.isFinite(output[i]), `frame ${i}`).toBe(true)
      expect(Math.abs(output[i] as number)).toBeLessThanOrEqual(1 + 1e-9)
      // Two equal frames: the curve itself, exactly.
      if (i > 0 && input[i] === input[i - 1]) expect(output[i]).toBe(Math.tanh(input[i] as number))
    }
  })

  it('is half a frame late: a slow ramp comes out as the curve half a frame back', () => {
    const input = Float64Array.from({ length: 2000 }, (_, i) => -4 + i * 0.004)
    const output = curveOf(input)
    for (let i = 1; i < input.length; i++) expect(Math.abs((output[i] as number) - Math.tanh(-4 + (i - 0.5) * 0.004))).toBeLessThan(2e-6)
  })

  it('carries its state across blocks of any size: 128, 7 and mixed are the whole signal bit for bit', () => {
    const input = Float64Array.from({ length: 1000 }, (_, i) => 6 * Math.sin(i * 0.37) + (i % 11 === 0 ? 0 : 0.01 * i))
    const whole = curveOf(input)
    for (const sizes of [[128], [7], [1, 128, 3, 64, 100, 7]]) expect(curveOf(input, sizes)).toEqual(whole)
  })

  it('works in place: input and output the same array', () => {
    const input = mixed()
    const expected = curveOf(input)
    const state = new Float64Array(ADAA_STATE)
    const values = input.slice()
    tanhAdaa(state, values, values, values.length)
    expect(values).toEqual(expected)
  })

  it('is tanhAdaaAt bit for bit, frame by frame, the state included', () => {
    const input = mixed()
    const blockState = new Float64Array(ADAA_STATE)
    const frameState = new Float64Array(ADAA_STATE)
    const block = new Float64Array(input.length)
    tanhAdaa(blockState, input, block, input.length)
    const frames = input.slice()
    for (let i = 0; i < frames.length; i++) tanhAdaaAt(frameState, frames, i)
    expect(frames).toEqual(block)
    expect(frameState).toEqual(blockState)
  })

  it('leaves no state after a clear: what follows is what a new one makes', () => {
    const state = new Float64Array(ADAA_STATE)
    const scratch = new Float64Array(512)
    tanhAdaa(state, sine(3000, 12, 512), scratch, 512)
    clearAdaa(state)
    expect(Array.from(state)).toEqual([0, 0])
    const after = new Float64Array(256)
    tanhAdaa(state, sine(440, 0, 256), after, 256)
    expect(after).toEqual(curveOf(sine(440, 0, 256)))
  })

  /*
   * The step's check, a 5003 Hz sine at +18 dB (a peak of 7.9) at 48 kHz, measured by the aliasing figure (`quality.ts`), whose
   * folds of this tone all lie off the harmonic grid (`hidden` is −Infinity). Measured, in the band (20 Hz to 16 kHz):
   *
   *   plain tanh at 1×  −19.5 dB (−15.3 whole, at 22 986 Hz)   ADAA at 1×  −29.8 (−19.7 whole): 10.3 dB better
   *   plain tanh at 2×  −37.2 dB                                ADAA at 2×  −56.1: 18.95 dB better than plain at 2×,
   *                                                                                     36.6 dB better than plain at 1×
   *   plain tanh at 4×  −71.3 dB                                ADAA at 4×  −89.5, near the figure's floor
   *
   * The loudest fold of both at 1× is the 7th harmonic's, 35 021 Hz folded to 12 979 Hz. First-order ADAA smooths what lies above
   * the Nyquist frequency by a box one frame wide, only −9.7 dB at 35 kHz, so this tone cannot be had 20 dB cleaner at 1×; the
   * owner kept first order (2026-12-05; second order is BACKLOG X32) and the plan's check reads: at least 7 dB better at 1×, and
   * at least 20 dB better through the 2× oversampler against plain tanh at 1×. Each figure is also held 3 dB under what it
   * measured (decision 3).
   */
  it('a 5003 Hz sine at +18 dB, at 1×: ADAA folds 10.3 dB less than plain tanh (held to 7.3)', () => {
    const rate = 48000
    const input = sine(5003, 18, 8192 + 65536, rate)
    const plain = aliasing(input.map(Math.tanh), rate, 5003)
    const curved = aliasing(curveOf(input), rate, 5003)
    expect(plain.hidden).toBe(-Infinity)
    expect(curved.hidden).toBe(-Infinity)
    expect(plain.inBand).toBeGreaterThan(-21)
    expect(curved.inBand).toBeLessThan(-29.8 + 3)
    expect(plain.inBand - curved.inBand).toBeGreaterThan(10.3 - 3)
  })

  it('a 5003 Hz sine at +18 dB, ADAA through the 2× oversampler against plain tanh at 1×: 36.6 dB less (the plan’s 20 dB)', () => {
    const rate = 48000
    const frames = 8192 + 65536
    const input = sine(5003, 18, frames, rate)
    const plain = aliasing(input.map(Math.tanh), rate, 5003)
    const state = new Float64Array(ADAA_STATE)
    const doubled = new Float32Array(frames)
    new Oversampler(2, frames).run({ renderOversampled: (high, out, count) => tanhAdaa(state, high, out, count) }, Float32Array.from(input), doubled, frames)
    const twice = aliasing(doubled, rate, 5003)
    expect(twice.hidden).toBe(-Infinity)
    expect(twice.inBand).toBeLessThan(-56.1 + 3)
    expect(plain.inBand - twice.inBand).toBeGreaterThan(20)
  })

  it('for the record, both at 2×: ADAA folds 18.95 dB less than plain tanh at 2× (held to 15.95)', () => {
    const rate = 48000
    const frames = 8192 + 65536
    const input = Float32Array.from(sine(5003, 18, frames, rate))
    const state = new Float64Array(ADAA_STATE)
    const curved = new Float32Array(frames)
    new Oversampler(2, frames).run({ renderOversampled: (high, out, count) => tanhAdaa(state, high, out, count) }, input, curved, frames)
    const plain = new Float32Array(frames)
    const tanhAll = (high: Float64Array, out: Float64Array, count: number): void => {
      for (let i = 0; i < count; i++) out[i] = Math.tanh(high[i] as number)
    }
    new Oversampler(2, frames).run({ renderOversampled: tanhAll }, input, plain, frames)
    const withAdaa = aliasing(curved, rate, 5003)
    const without = aliasing(plain, rate, 5003)
    expect(without.inBand).toBeGreaterThan(-37.16 - 3)
    expect(without.inBand - withAdaa.inBand).toBeGreaterThan(18.95 - 3)
  })
})
