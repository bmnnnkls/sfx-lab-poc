import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import { AUTOMATED, FLOOR_ID, ROUTED, automationCases, curveRange, curvedCases, isModulated, modulationCases, operandsOf, routeCases, unmodulatedTypes } from './cpu-modulation'

describe('the modulated-parameter cases', () => {
  const cases = modulationCases()

  it('are, for every type with a numeric parameter, a constant case and one per such parameter, with stable ids', () => {
    const expected = [
      ...nodeDefinitions.flatMap((definition) => {
        const params = definition.params.filter(isModulated)
        return params.length === 0 ? [] : [`modulation/${definition.type}/constant`, ...params.map((spec) => `modulation/${definition.type}/${spec.id}`)]
      }),
      // Then the math types again with nothing wired, each operand under a curve.
      ...nodeDefinitions.flatMap((definition) => {
        const operands = operandsOf(definition).map((index) => definition.params[index]!.id)
        return operands.length === 0 ? [] : [`modulation/${definition.type}/unwired`, ...operands.map((id) => `modulation/${definition.type}/${id}/unwired`)]
      }),
    ]
    expect(cases.map((modulated) => modulated.id)).toEqual(expected)
    expect(new Set(expected).size).toBe(expected.length)
    // The unwired rows are the math types' (an input and a parameter of one id), with no input wired.
    expect(operandsOf(nodeDefinitions.find((definition) => definition.type === 'mapRange')!).map((index) => nodeDefinitions.find((definition) => definition.type === 'mapRange')!.params[index]!.id)).toEqual(['in'])
    expect(nodeDefinitions.filter((definition) => operandsOf(definition).length > 0)).toHaveLength(30)
    expect(operandsOf(nodeDefinitions.find((definition) => definition.type === 'filter')!)).toEqual([])
    const unwired = cases.find((modulated) => modulated.id === 'modulation/add/a/unwired')!
    unwired.run(10)
    expect(unwired.unwired).toBe(true)
    // Every registered type is either measured or listed as having nothing to modulate.
    const measured = new Set(cases.map((modulated) => modulated.type))
    expect(nodeDefinitions.every((definition) => measured.has(definition.type) !== unmodulatedTypes().includes(definition.type))).toBe(true)
  })

  it('leaves out the switch (ADR-0008 rule 1): no row, no curve and no replayed set names `active`, so the rows are the baseline\'s', () => {
    expect(cases.filter((modulated) => modulated.id.split('/').includes('active'))).toEqual([])
    expect(isModulated(nodeDefinitions.find((definition) => definition.type === 'filter')!.params.at(-1)!)).toBe(false)
    // A type whose only numeric parameter would be its switch has no rows, as before it had one.
    expect(unmodulatedTypes()).toEqual(nodeDefinitions.filter((definition) => !definition.params.some((spec) => spec.id !== 'active' && isModulated(spec))).map((definition) => definition.type))
  })

  it('leaves out enums, structural and latched parameters', () => {
    const ids = new Set(cases.map((modulated) => modulated.id))
    for (const id of ['modulation/filter/mode', 'modulation/noise/seed', 'modulation/switch/on', 'modulation/lfo/shape']) expect(ids.has(id), id).toBe(false)
    for (const id of ['modulation/filter/cutoff', 'modulation/switch/pulse', 'modulation/noise/level', 'modulation/smooth/time']) expect(ids.has(id), id).toBe(true)
  })

  it('swings a fifth of the knob around the default: in octaves on a logarithmic cutoff, kept inside the range at an end', () => {
    const spec = (type: string, id: string) => nodeDefinitions.find((definition) => definition.type === type)?.params.find((param) => param.id === id)
    const cutoff = curveRange(spec('filter', 'cutoff')!)
    expect(cutoff.from).toBeLessThan(2000)
    expect(cutoff.to).toBeGreaterThan(2000)
    expect(Math.log2(cutoff.to / cutoff.from)).toBeCloseTo(0.2 * Math.log2(20000 / 20), 6)
    // Default at the bottom of its range: the curve starts there.
    expect(curveRange(spec('sampler', 'start')!)).toEqual({ from: 0, to: expect.closeTo(0.19, 9) })
  })

  it('the curve reaches the node: a modulated case sounds unlike its constant one, and every case is finite', () => {
    for (const modulated of cases) modulated.run(400)
    for (const modulated of cases) expect(modulated.finite, modulated.id).toBe(true)
    // An unwired operand under a curve is the signal: the output follows it.
    {
      const modulated = cases.find((candidate) => candidate.id === 'modulation/add/a/unwired')!
      const constant = cases.find((candidate) => candidate.id === 'modulation/add/unwired')!
      expect(Array.from(modulated.output ?? [])).not.toEqual(Array.from(constant.output ?? []))
    }
    // Nodes whose parameter shows in the output within a block or two (a gain, a cutoff, a pitch and a detune, a control's value).
    for (const id of ['modulation/gain/gain', 'modulation/filter/cutoff', 'modulation/oscillator/pitch', 'modulation/oscillator/detune', 'modulation/eq/midGain', 'modulation/control/value', 'modulation/smooth/time', 'modulation/compressor/threshold']) {
      const modulated = cases.find((candidate) => candidate.id === id)!
      const constant = cases.find((candidate) => candidate.id === `modulation/${modulated.type}/constant`)!
      expect(Array.from(modulated.output ?? []), id).not.toEqual(Array.from(constant.output ?? []))
    }
  })
})

describe('the allocation probe’s nodes under a curve', () => {
  it('are one per type with a numeric parameter, every such parameter under its curve, and they run finite', () => {
    const cases = curvedCases()
    expect(cases.map((curved) => curved.id)).toEqual(nodeDefinitions.filter((definition) => definition.params.some(isModulated)).map((definition) => `node/${definition.type}/curve`))
    for (const curved of cases) curved.run(400)
    expect(cases.every((curved) => curved.row.type === curved.id.split('/')[1])).toBe(true)
  }, 60_000)
})

describe('the executor cases (I1’s)', () => {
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

describe('the audio-rate route cases (I2 step 5)', () => {
  it('are the audio-rate parameters of the registry, each a constant case and a routed one, with stable ids', () => {
    const audio = nodeDefinitions.flatMap((definition) => definition.params.filter((spec) => spec.rate === 'audio').map((spec) => ({ type: definition.type, param: spec.id })))
    expect([...ROUTED].sort((a, b) => `${a.type}.${a.param}`.localeCompare(`${b.type}.${b.param}`))).toEqual(audio.sort((a, b) => `${a.type}.${a.param}`.localeCompare(`${b.type}.${b.param}`)))
    expect(routeCases().map((routed) => routed.id)).toEqual(ROUTED.flatMap(({ type, param }) => [`route/${type}/${param}/constant`, `route/${type}/${param}`]))
  })

  it('the route moves the parameter in the routed case only: each sounds unlike its constant, and every case is finite and audible', () => {
    const cases = routeCases()
    for (const routed of cases) routed.run(200)
    for (const routed of cases) {
      expect(routed.last.every(Number.isFinite), routed.id).toBe(true)
      expect(routed.last.some((value) => value !== 0), routed.id).toBe(true)
    }
    for (const { type, param } of ROUTED) {
      const constant = cases.find((routed) => routed.id === `route/${type}/${param}/constant`)!
      const moving = cases.find((routed) => routed.id === `route/${type}/${param}`)!
      expect(Array.from(moving.last), `${type}.${param}`).not.toEqual(Array.from(constant.last))
    }
    // The constant gain sounds as the gain at its default with nothing wired: the route adds 0 and the formula gives 1 back.
    const automation = automationCases().find((automated) => automated.id === 'automation/gain/constant')!
    automation.run(200)
    expect(Array.from(cases.find((routed) => routed.id === 'route/gain/gain/constant')!.last)).toEqual(Array.from(automation.last))
  })
})
