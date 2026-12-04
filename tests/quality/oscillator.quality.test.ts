import { describe, expect, it } from 'vitest'
import { FRAMES, SETTLE, aliasing, harmonicLevels, noteOf, sawIdeal, squareIdeal } from '../harness/quality'
import { SAMPLE_RATE, drive } from '../harness/quality-drive'
import { C7, waveFigure } from './figures'

/*
 * The oscillator's quality test (ADR-0005 rule 6, ADR-0011 rule 4), step 1 of I5: what holds today, no floor. Its naive waves
 * alias as a naive wave does, so the figures are held to what the measures give on a naive saw built here, and loosely to the
 * numbers in docs/measurements/engine-pi-i5/README.md. The floors (50 dB at C7, 70 dB at High) come with the oscillator's step.
 */

const naiveSaw = (hz: number): Float32Array => Float32Array.from({ length: SETTLE + FRAMES }, (_, n) => 2 * (((hz * n) / SAMPLE_RATE) % 1) - 1)

describe('the oscillator’s aliasing today', () => {
  it('is a naive saw’s at C7: the same figures as a saw computed here, within 0.5 dB', () => {
    const own = aliasing(naiveSaw(C7), SAMPLE_RATE, C7)
    const node = waveFigure('saw', C7)
    expect(Math.abs(node.inBandDb - own.inBand)).toBeLessThan(0.5)
    expect(Math.abs(node.wholeBandDb - own.wholeBand)).toBeLessThan(0.5)
    // The README: −24.1 dB in the band (1/16: harmonic 16 folded to 14 512 Hz), −21.6 over the whole band (1/12: harmonic 12 folded to 22 884 Hz).
    expect(node.inBandDb).toBeGreaterThan(-26)
    expect(node.inBandDb).toBeLessThan(-22)
  })

  it('is the square’s and the triangle’s at their notes, as the campaign README has them (−24.6 and −49.2 dB in the band)', () => {
    expect(waveFigure('square', C7).inBandDb).toBeCloseTo(-24.6, 0)
    expect(waveFigure('triangle', C7).inBandDb).toBeCloseTo(-49.2, 0)
  })

  it('reads clean for a square at exactly 2000 Hz, where 48 kHz folds every harmonic onto another: the figure cannot see it', () => {
    expect(waveFigure('square', 2000).inBandDb).toBeLessThan(-88)
    expect(waveFigure('square', 2000.5).inBandDb).toBeGreaterThan(-26)
  })

  it('has the harmonics of its saw at 1/k to 16 kHz, within 0.1 dB, so the fold is all that is wrong with it', () => {
    const rendered = drive({ type: 'oscillator', frames: SETTLE + FRAMES, params: { waveform: 1, pitch: noteOf(110) } })
    const levels = harmonicLevels(rendered, SAMPLE_RATE, 110, sawIdeal, { maxHz: 16000 })
    expect(levels.at(-1)!.hz).toBeGreaterThan(15800)
    for (const level of levels) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(0.1)
  })

  it('has the even harmonics of its square at the floor, and says so against the fundamental', () => {
    const rendered = drive({ type: 'oscillator', frames: SETTLE + FRAMES, params: { waveform: 2, pitch: noteOf(110) } })
    const levels = harmonicLevels(rendered, SAMPLE_RATE, 110, squareIdeal, { maxHz: 16000 })
    for (const level of levels.filter((one) => one.k % 2 === 0)) expect(level.relative, `k = ${level.k}`).toBeLessThan(-60)
  })
})
