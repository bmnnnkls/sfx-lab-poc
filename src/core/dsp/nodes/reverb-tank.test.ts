import { describe, expect, it } from 'vitest'
import { SPREAD_SAMPLES, spreadOffset } from './reverb-tank'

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
