import { describe, expect, it } from 'vitest'
import { fadeCurve, fadeGain, fadeTurn } from './switch-fade'

/* The switch fade's shape (ADR-0008 rule 4): a raised cosine of the fade's progress, read from one table per fade length. */

describe('the switch fade\'s shape', () => {
  it('is a raised cosine: 0 at the start, 1 at the end, a half at the middle, and the same either way round', () => {
    for (const total of [1, 2, 240, 241, 960]) {
      expect(fadeGain(0, total)).toBe(0)
      expect(fadeGain(-3, total)).toBe(0)
      expect(fadeGain(total, total)).toBe(1)
      expect(fadeGain(total + 5, total)).toBe(1)
      for (let level = 0; level <= total; level++) {
        expect(fadeGain(level, total)).toBeCloseTo((1 - Math.cos((Math.PI * level) / total)) / 2, 15)
        // A fade down and a fade up at the same point sum to 1 (a crossfade keeps a correlated signal's level).
        expect(fadeGain(level, total) + fadeGain(total - level, total)).toBeCloseTo(1, 15)
      }
    }
    expect(fadeGain(120, 240)).toBeCloseTo(0.5, 15)
  })

  it('has no corner at its ends: its first step is the slope\'s square, against a linear fade\'s whole slope', () => {
    const total = 240
    // A linear fade steps 1/240 at its first frame; the raised cosine (π/240)²/4, about 1/23 000 of it.
    expect(fadeGain(1, total)).toBeLessThan(5e-5)
    expect(1 - fadeGain(total - 1, total)).toBeLessThan(5e-5)
    // Its steepest step, at the middle, is π/2 times the linear fade's.
    expect(fadeGain(121, total) - fadeGain(120, total)).toBeCloseTo(Math.PI / 2 / total, 6)
  })

  it('reads the same table for every switch of a length, equal to the function at every frame', () => {
    for (const total of [1, 240, 480, 960]) {
      const curve = fadeCurve(total)
      expect(fadeCurve(total)).toBe(curve)
      expect(curve.length).toBe(total + 1)
      for (let level = 0; level <= total; level++) expect(curve[level]).toBe(fadeGain(level, total))
    }
  })

  it('turns a reversed fade\'s speed round over a sixteenth of a fade, at once for a fade of a frame', () => {
    expect(fadeTurn(240)).toBe(2 / 15)
    expect(fadeTurn(960)).toBe(2 / 60)
    expect(fadeTurn(1)).toBe(2)
    expect(fadeTurn(8)).toBe(2)
  })
})
