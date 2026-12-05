import { describe, expect, it } from 'vitest'
import { kitCases, measureKit } from './cpu-kit'

describe('kit cpu harness', () => {
  it('has a case for every row, each named kit/<name> once, each running a second of blocks', () => {
    const cases = kitCases()
    expect(cases.map((kitCase) => kitCase.id)).toEqual(['kit/blep-saw', 'kit/sin-turn', 'kit/tan-pi', 'kit/adaa-tanh', 'kit/adaa-tanh-at', 'kit/halfband-2x', 'kit/halfband-4x'])
    expect(new Set(cases.map((kitCase) => kitCase.id)).size).toBe(cases.length)
    for (const kitCase of cases) {
      expect(kitCase.id).toMatch(/^kit\/[a-z0-9-]+$/)
      kitCase.run(375)
    }
  })

  it('measures each case as a row of µs a block, in the cases’ order, with a median above 0', () => {
    const rows = measureKit()
    expect(rows.map((row) => row.id)).toEqual(kitCases().map((kitCase) => kitCase.id))
    for (const row of rows) {
      expect(row.unit, row.id).toBe('us/block')
      expect(Number.isFinite(row.median) && row.median > 0, `${row.id}: ${row.median}`).toBe(true)
      expect(row.blocksPerTrial).toBeGreaterThan(0)
    }
  })
})
