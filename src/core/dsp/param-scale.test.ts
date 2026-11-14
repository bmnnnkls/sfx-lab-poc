import { describe, expect, it } from 'vitest'
import { createRng } from './random'
import { denormAt, denormLane, fromSlider, isLogarithmic, normAt, normLane, scaleCurve, scaleTable, snapAt, snapToStep, toSlider } from './param-scale'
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

describe('the audio-rate lanes: the knob’s mapping per frame through fast-math (I2 step 5)', () => {
  /** How far a lane may be from the block functions: fast-math's bounds (log2 1.1e-9 in octaves, exp2 3e-9 relative). */
  const POSITION = 1.1e-9
  const VALUE = 5e-9

  it('normLane is toSlider within log2’s bound on a logarithmic or exp knob, and bit for bit on a linear one', () => {
    const rng = createRng(5)
    const lane = new Float64Array(128)
    const values = new Float64Array(128)
    for (const spec of specs) {
      const table = tableOf(spec)
      const span = spec.max - spec.min
      for (let i = 0; i < 128; i++) values[i] = lane[i] = spec.min + (rng.next() * 1.4 - 0.2) * span
      normLane(table, lane, 128)
      const curve = scaleCurve(spec)
      for (let i = 0; i < 128; i++) {
        const exact = toSlider(spec, values[i]!)
        if (spec.max === spec.min) expect(lane[i], spec.id).toBe(0)
        else if (curve === 'linear') expect(lane[i], spec.id).toBe(exact)
        else if (curve === 'log' && !(values[i]! > 0)) expect(lane[i], spec.id).toBe(-Infinity)
        // Scaled to the knob's travel: log2's bound over the knob's octaves (or the exp curve's three nepers).
        else expect(Math.abs(lane[i]! - exact), `${spec.id} at ${values[i]}`).toBeLessThan(POSITION * (curve === 'log' ? 1 / Math.log2(spec.max / spec.min) : Math.LN2 / 3) + 1e-15)
      }
    }
  })

  it('denormLane is fromSlider within exp2’s bound, into a float32 buffer, and bit for bit on a linear knob', () => {
    const rng = createRng(6)
    const positions = new Float64Array(128)
    const into = new Float32Array(128)
    const held = new Float64Array(1)
    for (const spec of specs) {
      const table = tableOf(spec)
      for (let i = 0; i < 128; i++) positions[i] = rng.next()
      denormLane(table, positions, into, 128, held)
      for (let i = 0; i < 128; i++) {
        const exact = fromSlider(spec, positions[i]!)
        if (scaleCurve(spec) === 'linear') expect(into[i], spec.id).toBe(Math.fround(exact))
        // The exp curve takes 1 from exp2's result: its relative bound is an absolute one there, at most e³ / (e³ − 1) of the span.
        else if (scaleCurve(spec) === 'exp') expect(Math.abs(into[i]! - exact), `${spec.id} at ${positions[i]}`).toBeLessThanOrEqual(Math.abs(exact) * 2 ** -24 + VALUE * (spec.max - spec.min) * (Math.E ** 3 / (Math.E ** 3 - 1)))
        else expect(Math.abs(into[i]! - exact), `${spec.id} at ${positions[i]}`).toBeLessThanOrEqual(Math.abs(exact) * (2 ** -24 + VALUE))
      }
      expect(held[0], spec.id).toBe(scaleCurve(spec) === 'linear' ? fromSlider(spec, positions[127]!) : held[0])
      expect(Math.fround(held[0]!)).toBe(into[127])
    }
  })

  it('a value that is not finite has no position (NaN), and a NaN position repeats the value before it, the first from `held`', () => {
    const lane = Float64Array.from([500, Number.NaN, Infinity, -Infinity, 0, -3, 20000])
    normLane(scaleTable('log', 20, 20000, 0), lane, lane.length)
    expect(Array.from(lane.subarray(1, 6))).toEqual([Number.NaN, Number.NaN, Number.NaN, -Infinity, -Infinity])
    expect(lane[6]).toBe(1)
    const linear = Float64Array.from([Number.NaN, 0.5, Infinity])
    normLane(scaleTable('linear', 0, 2, 0), linear, 3)
    expect(Array.from(linear)).toEqual([Number.NaN, 0.25, Number.NaN])
    const positions = Float64Array.from([Number.NaN, 0.5, Number.NaN, 1])
    const into = new Float32Array(4)
    const held = Float64Array.of(1.25)
    denormLane(scaleTable('linear', 0, 2, 0), positions, into, 4, held)
    expect(Array.from(into)).toEqual([1.25, 1, 1, 2])
    expect(held[0]).toBe(2)
  })
})
