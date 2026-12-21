import { describe, expect, it } from 'vitest'
import { FIRST_STAGE, SECOND_STAGE, designHalfband } from '../../../../tests/harness/halfband-design'
import { levelAt } from '../../../../tests/harness/quality'
import { createFft } from '../../spectrum'
import {
  HALFBAND_4X_COEFFICIENTS,
  HALFBAND_4X_STATE,
  HALFBAND_COEFFICIENTS,
  HALFBAND_LATENCY,
  HALFBAND_STATE,
  type OversampledCore,
  Oversampler,
  downHalfband,
  upHalfband,
} from './halfband'

const RATES = [44100, 48000] as const
/** The FFT's size for a response: 1.4 Hz a bin at 96 kHz. */
const SIZE = 65536

/** The response, in dB, of `factor`× up: the oversampler's input after one impulse, over the gain of the zeros it stuffs. */
const upResponse = (factor: number): Float64Array => {
  const frames = SIZE / factor
  const oversampler = new Oversampler(factor, frames)
  const impulse = new Float32Array(frames)
  impulse[0] = 1
  oversampler.up(impulse, frames)
  const re = new Float64Array(SIZE / 2 + 1)
  const im = new Float64Array(SIZE / 2 + 1)
  createFft(SIZE).forward(oversampler.input, re, im)
  return Float64Array.from(re, (_, k) => 20 * Math.log10(Math.hypot(re[k] as number, im[k] as number) / factor))
}

/** The response's least and greatest, in dB, from `lowHz` to `highHz` at a rate of `rate`. */
const span = (response: Float64Array, rate: number, lowHz: number, highHz: number): { readonly low: number; readonly high: number } => {
  let low = Infinity
  let high = -Infinity
  for (let k = Math.ceil((lowHz / rate) * SIZE); k <= Math.floor((highHz / rate) * SIZE); k++) {
    low = Math.min(low, response[k] as number)
    high = Math.max(high, response[k] as number)
  }
  return { low, high }
}

/** Where `hz` lands after a fall to `rate`: folded into 0 to rate / 2. */
const folded = (hz: number, rate: number): number => {
  const wrapped = hz % rate
  return wrapped > rate / 2 ? rate - wrapped : wrapped
}

/** `factor`× down of a sine of `hz` at amplitude 1 at the higher rate: the level, in dB, of what comes out at the base rate where it lands. */
const downLevel = (factor: number, rate: number, hz: number): number => {
  const frames = 8192
  const settle = 1024
  const oversampler = new Oversampler(factor, frames)
  for (let i = 0; i < frames * factor; i++) oversampler.output[i] = Math.sin((2 * Math.PI * hz * i) / (rate * factor))
  const output = new Float32Array(frames)
  oversampler.down(output, frames)
  return levelAt(output.subarray(settle), rate, folded(hz, rate))
}

/** Up `factor`×, straight down again: the core is a copy. */
class Copy implements OversampledCore {
  frames = 0
  renderOversampled(input: Float64Array, output: Float64Array, frames: number): void {
    this.frames = frames
    output.set(input.subarray(0, frames))
  }
}

/** Seeded noise in −0.5 to 0.5. */
const noise = (frames: number, seed = 1): Float32Array => {
  let state = seed
  return Float32Array.from({ length: frames }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32 - 0.5
  })
}

/** `input` up and down through a copy at `factor`×, block by block (`sizes` repeated). */
const roundTrip = (oversampler: Oversampler, input: Float32Array, sizes: readonly number[] = [128]): Float32Array => {
  const output = new Float32Array(input.length)
  const copy = new Copy()
  for (let at = 0, k = 0; at < input.length; k++) {
    const frames = Math.min(sizes[k % sizes.length] as number, input.length - at)
    oversampler.run(copy, input.subarray(at, at + frames), output.subarray(at, at + frames), frames)
    at += frames
  }
  return output
}

describe('the halfband’s design', () => {
  it('is what the design script gives, bit for bit: the constants are reproduced', () => {
    const first = designHalfband(FIRST_STAGE)
    const second = designHalfband(SECOND_STAGE)
    expect(HALFBAND_COEFFICIENTS).toEqual(first.coefficients)
    expect(HALFBAND_4X_COEFFICIENTS).toEqual(second.coefficients)
    // The loops are written out for these counts: a design of another order needs them rewritten.
    expect(first.order).toBe(13)
    expect(HALFBAND_COEFFICIENTS).toHaveLength(6)
    expect(HALFBAND_STATE).toBe(8)
    expect(second.order).toBe(7)
    expect(HALFBAND_4X_COEFFICIENTS).toHaveLength(3)
    expect(HALFBAND_4X_STATE).toBe(5)
    expect(first.attenuation).toBeGreaterThan(78)
    expect(second.attenuation).toBeGreaterThan(83)
  })

  it('reports no latency: nothing is compensated (ADR-0011 rule 3)', () => {
    expect(HALFBAND_LATENCY).toBe(0)
  })
})

describe('the halfband 2×', () => {
  const response = upResponse(2)

  for (const rate of RATES) {
    it(`up, at ${rate / 1000} kHz: rejects at least 70 dB from 28 kHz (75 held), and from the mirror of 20 kHz; within ±0.1 dB to 20 kHz`, () => {
      const high = 2 * rate
      // Measured: 78.2 dB from 28 kHz and from the mirror (rate − 20 kHz), at both rates, held 3 dB under (decision 3); flat to 1e-7 dB.
      expect(span(response, high, 28000, rate).high).toBeLessThan(-75)
      expect(span(response, high, rate - 20000, rate).high).toBeLessThan(-75)
      const passband = span(response, high, 0, 20000)
      expect(passband.low).toBeGreaterThan(-0.1)
      expect(passband.high).toBeLessThan(0.1)
      expect(passband.low).toBeGreaterThan(-1e-6)
    })

    it(`down, at ${rate / 1000} kHz: what lies from 28 kHz folds back at least 70 dB down (75 held); within ±0.1 dB to 20 kHz`, () => {
      // Measured: 78.2 dB at worst at 48 kHz, 78.3 at 44.1, held 3 dB under (decision 3).
      for (let hz = 28000; hz < rate; hz += 1009) expect(downLevel(2, rate, hz), `${hz} Hz`).toBeLessThan(-75)
      for (const hz of [rate - 20000, rate - 19000, rate - 1000]) expect(downLevel(2, rate, hz), `${hz} Hz`).toBeLessThan(-75)
      for (const hz of [100, 1000, 5003, 10000, 15000, 19000, 20000]) expect(Math.abs(downLevel(2, rate, hz)), `${hz} Hz`).toBeLessThan(0.1)
    })
  }

  it('up and down again is one allpass: a 1 kHz sine keeps its level within 0.01 dB, and every frequency to 20 kHz its own', () => {
    for (const rate of RATES) {
      for (const hz of [1000, 100, 10000, 20000]) {
        const input = Float32Array.from({ length: 16384 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate))
        const output = roundTrip(new Oversampler(2), input)
        const difference = levelAt(output.subarray(2048), rate, hz) - levelAt(input.subarray(2048), rate, hz)
        expect(Math.abs(difference), `${rate} Hz, ${hz} Hz`).toBeLessThan(hz === 1000 ? 0.01 : 0.001)
      }
    }
  })

  /*
   * For the record (latency 0 is declared): the round trip's group delay, at the base rate, from the phase of its impulse response.
   * Measured 2.32 frames at 1 kHz at both rates (the same at 100 Hz), 2.98 at 10 kHz and 8.44 at 20 kHz at 48 kHz; 3.13 at 10 kHz and
   * 13.08 at 20 kHz at 44.1 kHz, nearer the edge.
   */
  it('delays a round trip by about 2.3 frames low in the band, more near its top', () => {
    const frames = 4096
    const impulse = new Float32Array(frames)
    impulse[0] = 1
    const response = roundTrip(new Oversampler(2, frames), impulse, [frames])
    const phaseAt = (hz: number, rate: number): number => {
      let re = 0
      let im = 0
      for (let n = 0; n < frames; n++) {
        re += (response[n] as number) * Math.cos((2 * Math.PI * hz * n) / rate)
        im -= (response[n] as number) * Math.sin((2 * Math.PI * hz * n) / rate)
      }
      return Math.atan2(im, re)
    }
    const delayAt = (hz: number, rate: number): number => {
      let turn = phaseAt(hz + 0.5, rate) - phaseAt(hz - 0.5, rate)
      if (turn > Math.PI) turn -= 2 * Math.PI
      if (turn < -Math.PI) turn += 2 * Math.PI
      return -turn / ((2 * Math.PI) / rate)
    }
    for (const rate of RATES) {
      expect(delayAt(1000, rate)).toBeCloseTo(2.32, 1)
      expect(delayAt(20000, rate)).toBeGreaterThan(5)
      expect(delayAt(20000, rate)).toBeLessThan(20)
    }
  })
})

describe('a dry path beside the oversampled one', () => {
  /** The response in dB at `hz` (48 kHz) of an impulse response `h`. */
  const responseAt = (h: (n: number) => number, frames: number, hz: number): number => {
    let re = 0
    let im = 0
    for (let n = 0; n < frames; n++) {
      re += h(n) * Math.cos((2 * Math.PI * hz * n) / 48000)
      im -= h(n) * Math.sin((2 * Math.PI * hz * n) / 48000)
    }
    return 20 * Math.log10(Math.hypot(re, im))
  }

  it('notches when summed 50/50 with its round trip as it is (−91.8 dB at 9584 Hz), and is flat through the same chains', () => {
    const frames = 8192
    const impulse = new Float32Array(frames)
    impulse[0] = 1
    const wet = roundTrip(new Oversampler(2, frames), impulse, [frames])
    // The dry side through an up and a down of its own: the same allpass.
    const dry = roundTrip(new Oversampler(2, frames), impulse, [frames])
    expect(responseAt((n) => 0.5 * (impulse[n] as number) + 0.5 * (wet[n] as number), frames, 9584)).toBeLessThan(-91.8 + 3)
    for (let hz = 20; hz <= 20000; hz += 97) expect(Math.abs(responseAt((n) => 0.5 * (dry[n] as number) + 0.5 * (wet[n] as number), frames, hz)), `${hz} Hz`).toBeLessThan(0.01)
  })
})

describe('the halfband 4×: two in series', () => {
  const response = upResponse(4)

  for (const rate of RATES) {
    it(`up, at ${rate / 1000} kHz: rejects at least 70 dB from 28 kHz to twice the rate (75 held); within ±0.1 dB to 20 kHz`, () => {
      const high = 4 * rate
      // Measured: 78.2 dB at both rates, held 3 dB under (decision 3).
      expect(span(response, high, 28000, 2 * rate).high).toBeLessThan(-75)
      const passband = span(response, high, 0, 20000)
      expect(passband.low).toBeGreaterThan(-0.1)
      expect(passband.high).toBeLessThan(0.1)
    })

    it(`down, at ${rate / 1000} kHz: what lies from 28 kHz to twice the rate folds back at least 70 dB down (75 held); within ±0.1 dB to 20 kHz`, () => {
      // Measured: 78.6 dB at worst at 48 kHz, 78.3 at 44.1, held 3 dB under (decision 3).
      for (let hz = 28000; hz < 2 * rate; hz += 2003) {
        if (Math.abs(folded(hz, rate) - rate / 2) < 200 || folded(hz, rate) < 200) continue
        expect(downLevel(4, rate, hz), `${hz} Hz`).toBeLessThan(-75)
      }
      for (const hz of [100, 1000, 10000, 20000]) expect(Math.abs(downLevel(4, rate, hz)), `${hz} Hz`).toBeLessThan(0.1)
    })
  }

  it('up and down again keeps a 1 kHz sine’s level within 0.01 dB, and runs the core at four times the frames', () => {
    for (const rate of RATES) {
      const input = Float32Array.from({ length: 16384 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 1000 * i) / rate))
      const output = roundTrip(new Oversampler(4), input)
      expect(Math.abs(levelAt(output.subarray(2048), rate, 1000) - levelAt(input.subarray(2048), rate, 1000))).toBeLessThan(0.01)
    }
    const copy = new Copy()
    new Oversampler(4).run(copy, new Float32Array(128), new Float32Array(128), 100)
    expect(copy.frames).toBe(400)
  })

  it('refuses a factor but 2 and 4', () => {
    expect(() => new Oversampler(3)).toThrow()
    expect(() => new Oversampler(1)).toThrow()
  })
})

describe('the oversampler’s state', () => {
  for (const factor of [2, 4]) {
    it(`at ${factor}×: carries its state across blocks of any size, bit for bit`, () => {
      const input = noise(3000)
      const whole = roundTrip(new Oversampler(factor, 3000), input, [3000])
      for (const sizes of [[128], [7], [1, 128, 3, 64, 100, 7]]) expect(roundTrip(new Oversampler(factor), input, sizes)).toEqual(whole)
    })

    it(`at ${factor}×: a reset leaves no state; what follows is what a new one makes`, () => {
      const used = new Oversampler(factor)
      roundTrip(used, noise(1000, 7))
      used.reset()
      const input = noise(1000, 9)
      expect(roundTrip(used, input)).toEqual(roundTrip(new Oversampler(factor), input))
      // Silence after a reset is silence, exactly.
      used.reset()
      expect(roundTrip(used, new Float32Array(256)).every((value) => value === 0)).toBe(true)
    })

    it(`at ${factor}×: flushes a dying state to 0 at a block’s end, and a NaN frame spoils only its own block (ADR-0005 rule 4)`, () => {
      const oversampler = new Oversampler(factor)
      const copy = new Copy()
      const block = new Float32Array(128)
      block[5] = 1
      const output = new Float32Array(128)
      oversampler.run(copy, block, output, 128)
      block[5] = 0
      // An impulse's ring falls under 1e-20 within a few hundred frames; then the state is 0 and silence comes out exactly.
      for (let b = 0; b < 40; b++) oversampler.run(copy, block, output, 128)
      expect(output.every((value) => value === 0)).toBe(true)

      block[17] = Number.NaN
      oversampler.run(copy, block, output, 128)
      expect(output.some((value) => Number.isNaN(value))).toBe(true)
      block[17] = 0
      oversampler.run(copy, block, output, 128)
      expect(output.every((value) => value === 0)).toBe(true)
    })
  }

  it('up and down each run alone, as an oscillator runs down alone: down of what up made is the round trip', () => {
    const input = noise(512, 4)
    const upState = new Float64Array(HALFBAND_STATE)
    const downState = new Float64Array(HALFBAND_STATE)
    const high = new Float64Array(1024)
    const output = new Float32Array(512)
    upHalfband(upState, input, high, 512)
    downHalfband(downState, high, output, 512)
    expect(output).toEqual(roundTrip(new Oversampler(2, 512), input, [512]))
  })
})
