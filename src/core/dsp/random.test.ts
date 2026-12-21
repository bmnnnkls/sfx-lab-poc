import { describe, expect, it } from 'vitest'
import { SeededRng, createRng, noteRandom, noteRandomInto, noteSeed } from './random'

describe('SeededRng', () => {
  it("is createRng's sequence, and nextInto draws the same values as next, in turn", () => {
    for (const seed of [0, 1, 7, 9999]) {
      const reference = createRng(seed)
      const rng = new SeededRng(seed)
      const into = new Float64Array(3)
      for (let i = 0; i < 1000; i++) {
        // Alternate the two draws: both advance the one state.
        if (i % 3 === 0) {
          rng.nextInto(into, 1)
          expect(Object.is(into[1], reference.next())).toBe(true)
        } else expect(Object.is(rng.next(), reference.next())).toBe(true)
      }
      rng.reseed(seed)
      reference.reseed(seed)
      rng.nextInto(into, 2)
      expect(into[2]).toBe(reference.next())
    }
  })
})

describe('a note’s seed', () => {
  it('is its number and its lane: the first draw of that seed, made without a generator', () => {
    for (let note = 0; note < 200; note++) {
      for (let lane = 0; lane < 8; lane++) expect(noteRandom(note, lane)).toBe(new SeededRng(noteSeed(note, lane)).next())
    }
  })

  it('is written in place by `noteRandomInto`, the same value as `noteRandom` returns', () => {
    const into = new Float64Array(3)
    for (let note = 0; note < 200; note++) {
      for (let lane = 0; lane < 8; lane++) {
        noteRandomInto(into, 1, note, lane)
        expect(into[1]).toBe(noteRandom(note, lane))
      }
    }
    expect([into[0], into[2]]).toEqual([0, 0])
  })

  it('differs between neighbouring notes and lanes, and covers [0, 1) evenly', () => {
    const values = new Set<number>()
    const bins = new Array(10).fill(0)
    for (let note = 0; note < 1000; note++) {
      for (let lane = 0; lane < 8; lane++) {
        const value = noteRandom(note, lane)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThan(1)
        values.add(value)
        bins[Math.floor(value * 10)]++
      }
    }
    expect(values.size).toBe(8000)
    for (const count of bins) expect(Math.abs(count - 800)).toBeLessThan(120)
  })
})
