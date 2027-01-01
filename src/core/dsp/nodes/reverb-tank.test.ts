import { describe, expect, it } from 'vitest'
import { REVERB_PARAMS, SPREAD_SAMPLES, reverbTailByHelpers, reverbTailSeconds, spreadOffset } from './reverb-tank'

describe('spreadOffset: how much longer channel k’s tank is, round(k · spread · 23) samples at 44.1 kHz', () => {
  it('is 0 for channel 0 and at Spread 0, Freeverb’s 23 for channel 1 at Spread 1, and grows by channel', () => {
    expect(SPREAD_SAMPLES).toBe(23)
    expect([0, 1, 2, 15].map((channel) => spreadOffset(1, channel))).toEqual([0, 23, 46, 345])
    expect([0, 1, 3].map((channel) => spreadOffset(0, channel))).toEqual([0, 0, 0])
    expect(spreadOffset(0.5, 1)).toBe(12) // 11.5 rounds up
    expect(spreadOffset(0.01, 1)).toBe(0)
  })

  it('holds a Spread outside 0 to 1 inside it, and takes one that is not a finite number as 0', () => {
    expect(spreadOffset(2, 1)).toBe(23)
    expect(spreadOffset(-1, 3)).toBe(0)
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) expect(spreadOffset(bad, 2), String(bad)).toBe(0)
  })
})

describe('reverbTailSeconds, written out for the audio thread (I4b step 7)', () => {
  it('is the tail the shared helpers give, bit for bit, over the parameters\' ranges, their ends, values outside them and values that are no numbers', () => {
    const sizes = [0, -0, 0.01, 0.3, 0.6, 0.9, 0.99, 1, -1, 2, Number.NaN, Number.POSITIVE_INFINITY]
    const mixes = [0, -0, 1e-6, 0.3, 1, 5, Number.NaN]
    const predelays = [0, 1, 37.5, 100, 500, -3, Number.NaN]
    let compared = 0
    for (const rate of [44100, 48000, 96000]) {
      for (const spread of [0, 12, 23, 345]) {
        for (const size of sizes) {
          for (const mix of mixes) {
            for (const predelay of predelays) {
              const values = Float64Array.from(REVERB_PARAMS, (spec) => (spec.id === 'size' ? size : spec.id === 'mix' ? mix : spec.id === 'predelay' ? predelay : spec.default))
              const written = reverbTailSeconds(rate, values, spread)
              if (!Object.is(written, reverbTailByHelpers(rate, values, spread))) throw new Error(`rate ${rate}, spread ${spread}, size ${size}, mix ${mix}, predelay ${predelay}: ${written} against ${reverbTailByHelpers(rate, values, spread)}`)
              compared++
            }
          }
        }
      }
    }
    expect(compared).toBe(3 * 4 * sizes.length * mixes.length * predelays.length)
    // A list too short to hold a parameter: its default, as the helpers read it.
    expect(reverbTailSeconds(48000, new Float64Array(0))).toBe(reverbTailByHelpers(48000, new Float64Array(0)))
  })
})
