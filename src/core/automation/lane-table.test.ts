import { describe, expect, it } from 'vitest'
import { controlFromNormalized, controlFromNormalizedAt } from '../control'
import { type ParamSpec, fromSlider, fromSliderAt } from '../dsp'
import { ParamStore } from '../notefx'
import { automationPosition, automationValue, laneTable, tablePositionAt, tableValueAt } from './evaluate'
import type { AutomationPoint } from './types'

/*
 * The evaluation that runs per frame passes its numbers in place (`ScaleValue`) and reads lanes from tables; it must give
 * what the plain functions give, bit for bit (`Object.is`, so −0 and NaN count).
 */

const SPECS: ParamSpec[] = [
  { id: 'volume', label: 'volume', min: 0, max: 1, default: 1 },
  { id: 'pan', label: 'pan', min: -1, max: 1, default: 0 },
  { id: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 1000 },
  { id: 'scale', label: 'Scale', min: 0, max: 2, default: 1, step: 0.01 },
  { id: 'mode', label: 'Mode', min: 0, max: 3, default: 0, step: 1, options: ['a', 'b', 'c', 'd'] },
  { id: 'exp', label: 'Exp', min: 0, max: 10, default: 2, curve: 'exp' },
  { id: 'log', label: 'Log', min: 0.5, max: 4, default: 1, curve: 'log' },
  { id: 'lin', label: 'Lin', min: 20, max: 20000, default: 50, curve: 'linear' },
  { id: 'semis', label: 'Semitones', min: -24, max: 24, default: 0, step: 1 },
]

const POSITIONS = [-1, -0, 0, 1e-12, 0.1, 0.25, 1 / 3, 0.5, 0.999, 1, 1.5, Number.NaN, Infinity, -Infinity]

const point = (id: string, beat: number, value: number, interpolation: AutomationPoint['interpolation']): AutomationPoint => ({ id, beat, value, interpolation })

const LANES: { enabled: boolean; points: AutomationPoint[] }[] = [
  { enabled: true, points: [] },
  { enabled: false, points: [point('a', 0, 0.2, 'linear'), point('b', 1, 0.8, 'linear')] },
  { enabled: true, points: [point('a', 0, 0.2, 'linear'), point('b', 1, 0.8, 'linear'), point('c', 2, 0.1, 'hold'), point('d', 3, 0.9, 'linear')] },
  { enabled: true, points: [point('a', 0.5, 0.7, 'hold')] },
  { enabled: true, points: [point('a', 0, 0, 'linear'), point('b', 0, 1, 'linear'), point('c', 4, 0.5, 'linear')] },
  { enabled: true, points: [point('a', 0, 0.25, 'linear'), point('b', 1e-11, 0.75, 'linear'), point('c', 2, -0, 'linear')] },
]

const BEATS = [-1, 0, 1e-11, 0.25, 0.5, 1, 1.5, 1.9999999999, 2, 2.5, 3, 3.5, 4, 9, Number.NaN, Infinity]

describe('the per-frame evaluation', () => {
  it('scales as fromSlider and controlFromNormalized do', () => {
    const io = new Float64Array(1)
    for (const spec of SPECS) for (const position of POSITIONS) {
      io[0] = position
      fromSliderAt(spec, io)
      expect(Object.is(io[0], fromSlider(spec, position)), `${spec.id} ${position}`).toBe(true)
      io[0] = position
      controlFromNormalizedAt(spec, io)
      expect(Object.is(io[0], controlFromNormalized(spec, position)), `${spec.id} ${position}`).toBe(true)
    }
  })

  it('evaluates a lane table as automationPosition and automationValue do', () => {
    const io = new Float64Array(1)
    for (const spec of SPECS) for (const { enabled, points } of LANES) for (const discrete of [false, true]) {
      const lane = { id: 'l', enabled, points, target: { kind: 'mixer' as const, owner: { kind: 'master' as const }, control: 'volume' as const }, spec, baseValue: spec.default, discrete }
      const table = laneTable(lane)
      for (const beat of BEATS) {
        io[0] = beat
        const position = automationPosition(lane, beat, discrete)
        expect(tablePositionAt(table, io, discrete)).toBe(position !== undefined)
        if (position !== undefined) expect(Object.is(io[0], position), `${spec.id} ${beat}`).toBe(true)
        io[0] = beat
        const value = automationValue(lane, beat)
        expect(tableValueAt(table, io)).toBe(value !== undefined)
        if (value !== undefined) expect(Object.is(io[0], value), `${spec.id} ${beat} ${discrete}`).toBe(true)
      }
    }
  })

  it('sets a parameter in place as Params.set does', () => {
    const values = [-5, -1, -0, 0, 0.3, 1, 2, 3, 30000, Number.NaN, Infinity, -Infinity]
    const specs: ParamSpec[] = [...SPECS, { id: 'zero', label: 'Zero', min: -0, max: 0, default: 0 }, { id: 'negzero', label: 'Neg', min: -1, max: -0, default: -0.5 }]
    const io = new Float64Array(1)
    for (const value of values) {
      const plain = new ParamStore(specs), inPlace = new ParamStore(specs)
      for (const spec of specs) {
        plain.set(spec.id, value)
        io[0] = value
        inPlace.setAt(spec.id, io)
        expect(Object.is(inPlace.get(spec.id), plain.get(spec.id)), `${spec.id} ${value}`).toBe(true)
      }
      expect(inPlace.setAt('unknown', io)).toBe(false)
    }
  })
})
