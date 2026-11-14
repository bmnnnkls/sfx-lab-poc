import { describe, expect, it } from 'vitest'
import { createRng } from './random'
import { denormAt, fromSlider, isLogarithmic, normAt, scaleCurve, scaleTable, snapAt, snapToStep, toSlider } from './param-scale'
import { nodeDefinitions } from './registry'
import type { ParamSpec } from './types'

/** Every numeric parameter of the registry, and a few made up for the edges (an exp curve, a range of one value). */
const specs: readonly ParamSpec[] = [
  ...nodeDefinitions.flatMap((definition) => definition.params).filter((spec) => spec.options === undefined),
  { id: 'exp', label: 'Exp', min: 0, max: 10, default: 1, curve: 'exp' },
  { id: 'log', label: 'Log', min: 1, max: 2, default: 1, curve: 'log' },
  { id: 'flat', label: 'Flat', min: 3, max: 3, default: 3 },
  { id: 'stepped', label: 'Stepped', min: -5, max: 5, default: 0, step: 0.25 },
]

const tableOf = (spec: ParamSpec) => scaleTable(scaleCurve(spec), spec.min, spec.max, spec.step ?? 0)

describe('the scale table: the knob’s mapping for code that runs every block', () => {
  it('normAt, denormAt and snapAt give toSlider, fromSlider and snapToStep bit for bit', () => {
    const rng = createRng(11)
    const io = new Float64Array(1)
    let checked = 0
    for (const spec of specs) {
      const table = tableOf(spec)
      const span = spec.max - spec.min
      for (let k = 0; k < 40; k++) {
        // Inside the range, at its ends and past them.
        const value = spec.min + (rng.next() * 1.4 - 0.2) * span
        io[0] = value
        normAt(table, io)
        expect(Object.is(io[0], toSlider(spec, value)), `${spec.id} norm ${value}`).toBe(true)
        const position = rng.next() * 1.2 - 0.1
        io[0] = position
        denormAt(table, io)
        expect(Object.is(io[0], fromSlider(spec, position)), `${spec.id} denorm ${position}`).toBe(true)
        io[0] = value
        snapAt(table, io)
        expect(Object.is(io[0], snapToStep(spec, value)), `${spec.id} snap ${value}`).toBe(true)
        checked++
      }
    }
    expect(checked).toBeGreaterThan(4000)
  })

  it('places any finite value on a linear or exp knob (exp clamps to its travel first); only a log knob gives no number, below 0', () => {
    const io = new Float64Array(1)
    for (const curve of ['linear', 'exp'] as const) {
      for (const value of [-1e9, -10, 0, 3, 1e9]) {
        io[0] = value
        normAt(scaleTable(curve, 0, 10, 0), io)
        expect(Number.isFinite(io[0]), `${curve} ${value}`).toBe(true)
      }
    }
    io[0] = -10
    normAt(scaleTable('log', 20, 20000, 0), io)
    expect(io[0]).toBeNaN() // the engine's table takes this to the knob's bottom (param-table.ts)
  })

  it('names the curve the knob uses: logarithmic for a wide positive range, the spec’s own otherwise', () => {
    for (const spec of specs) expect(scaleCurve(spec) === 'log', spec.id).toBe(isLogarithmic(spec))
    for (const curve of ['linear', 'log', 'exp'] as const) {
      for (const [min, max] of [[1, 100], [1, 2], [-1, 1], [0, 1000]] as const) {
        const spec = { id: 'x', label: 'X', min, max, default: min, curve }
        expect(scaleCurve(spec) === 'log', `${curve} ${min}..${max}`).toBe(isLogarithmic(spec))
      }
    }
    const cutoff = nodeDefinitions.find((definition) => definition.type === 'filter')!.params.find((spec) => spec.id === 'cutoff')!
    const gain = nodeDefinitions.find((definition) => definition.type === 'gain')!.params[0]!
    expect([scaleCurve(cutoff), scaleCurve(gain), scaleCurve(specs.find((spec) => spec.id === 'exp')!)]).toEqual(['log', 'linear', 'exp'])
  })
})
