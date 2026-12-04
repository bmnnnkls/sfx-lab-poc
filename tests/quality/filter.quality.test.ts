import { describe, expect, it } from 'vitest'
import { filterFigures } from './figures'

/*
 * The filter's quality test (ADR-0005 rule 6), step 1 of I5: what holds today, and the thump probe's figure, held to nothing
 * yet. The block rate's lines are the zipper test's (src/core/instrument/zipper.test.ts), seen through the measures; the thump
 * is BACKLOG X8's: a cutoff that takes a large step at a block start. Step 6 holds the thump to the input's peak.
 */

describe('the filter’s cutoff sweep today', () => {
  const { sweeps, thumps } = filterFigures()

  it('leaves the multiples of 375 Hz below −80 dBFS, the multiples of 3000 Hz (its own design rate) below −75, at ±2 and ±4 octaves', () => {
    for (const sweep of sweeps) {
      expect(sweep.at375.db, `±${sweep.octaves} octaves, 375 Hz lines`).toBeLessThan(-80)
      expect(sweep.at3000.db, `±${sweep.octaves} octaves, 3000 Hz lines`).toBeLessThan(-75)
      expect(sweep.multiplesOf3000).toHaveLength(7)
    }
  }, 60_000)

  it('thumps on a large downward step of the cutoff, which the input does not: the output’s peak is many times the input’s', () => {
    for (const thump of thumps) {
      expect(thump.steps).toBeGreaterThan(100)
      expect(thump.largestFallOctaves).toBeGreaterThan(3)
      // Today's figures, 8 to 27 (the campaign README). Step 6's check is a ratio of at most 1.
      expect(thump.ratio, `seed ${thump.seed}, ${thump.lowHz} to ${thump.highHz} Hz`).toBeGreaterThan(2)
    }
  })
})
