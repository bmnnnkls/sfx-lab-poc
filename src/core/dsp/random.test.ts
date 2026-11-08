import { describe, expect, it } from 'vitest'
import { SeededRng, createRng } from './random'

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
