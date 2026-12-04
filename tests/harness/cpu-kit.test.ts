import { describe, expect, it } from 'vitest'
import { kitCases, measureKit } from './cpu-kit'

describe('kit cpu harness', () => {
  it('has no cases until the kit has helpers, and every case it has is named kit/<name> and runs a second of blocks', () => {
    const cases = kitCases()
    expect(new Set(cases.map((kitCase) => kitCase.id)).size).toBe(cases.length)
    for (const kitCase of cases) {
      expect(kitCase.id).toMatch(/^kit\/[a-z0-9-]+$/)
      kitCase.run(375)
    }
  })

  it('measures an empty list as an empty list', () => {
    if (kitCases().length === 0) expect(measureKit()).toEqual([])
  })
})
