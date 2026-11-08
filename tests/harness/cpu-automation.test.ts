import { describe, expect, it } from 'vitest'
import { AUTOMATED, FLOOR_ID, automationCases } from './cpu-automation'

describe('the automated-parameter cases', () => {
  it('are the floor, then a constant and an automated case per node, with stable ids', () => {
    expect(automationCases().map((automationCase) => automationCase.id)).toEqual([
      FLOOR_ID,
      ...AUTOMATED.flatMap(({ type }) => [`automation/${type}/constant`, `automation/${type}/automated`]),
    ])
  })

  it('the curve reaches the node: an automated case sounds unlike its constant one, and every case is finite and audible', () => {
    const cases = automationCases()
    for (const automationCase of cases) automationCase.run(200)
    for (const automationCase of cases) {
      expect(automationCase.last.every(Number.isFinite), automationCase.id).toBe(true)
      expect(automationCase.last.some((value) => value !== 0), automationCase.id).toBe(true)
    }
    for (const { type } of AUTOMATED) {
      const constant = cases.find((automationCase) => automationCase.id === `automation/${type}/constant`)!
      const automated = cases.find((automationCase) => automationCase.id === `automation/${type}/automated`)!
      expect(Array.from(automated.last), type).not.toEqual(Array.from(constant.last))
    }
  })
})
