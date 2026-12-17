import { describe, expect, it } from 'vitest'
import { createNode, describeNode } from '@core'
import { clampToSpec, parseNumber, rowsOf, showsSlider, withControlTarget } from './property-rows'

const rows = (type: string, patch: Partial<ReturnType<typeof createNode>> = {}, driven = new Map<string, string>()) => {
  const node = { ...createNode(type, 0, 0), ...patch }
  return rowsOf(node, describeNode(node)!, driven)
}
const row = (list: ReturnType<typeof rows>, id: string) => list.find((candidate) => candidate.spec.id === id)!

describe('property rows', () => {
  it('one row per parameter, with its stored value and a socket for numbers only', () => {
    const list = rows('filter')
    expect(list.map((r) => r.spec.id)).toEqual(['mode', 'cutoff', 'res', 'keyTrack', 'gain', 'slope', 'drive'])
    expect(row(list, 'cutoff')).toMatchObject({ value: 2000, hasSocket: true, resetTo: 2000 })
    expect(row(list, 'mode').hasSocket).toBe(false)
  })

  it('the parameters I5 added are rows by the registry, in the order of their definitions, each with a tooltip', () => {
    const ids = {
      oscillator: ['waveform', 'pitch', 'detune', 'width', 'phase', 'retrigger', 'lofi'],
      envelope: ['delay', 'attack', 'hold', 'decay', 'sustain', 'release', 'attackCurve', 'decayCurve', 'releaseCurve', 'loop', 'velocity'],
      lfo: ['shape', 'rate', 'sync', 'depth', 'phase', 'fade', 'retrigger', 'seed', 'voices'],
    }
    for (const [type, expected] of Object.entries(ids)) {
      const list = rows(type)
      expect(list.map((r) => r.spec.id), type).toEqual(expected)
      for (const r of list) expect(r.spec.description, `${type}.${r.spec.id}`).toBeTruthy()
    }
    // A phase is shown by the browser's unit (0 to 1 or degrees), the oscillator's and the LFO's alike.
    expect(row(rows('oscillator'), 'phase').spec.format).toBe('phase')
    expect(row(rows('lfo'), 'phase').spec.format).toBe('phase')
    // The switches and enums are choices, not numbers: no socket.
    expect(row(rows('envelope'), 'loop').hasSocket).toBe(false)
    expect(row(rows('lfo'), 'retrigger').hasSocket).toBe(false)
  })

  it('shows no row for the switch: the power control stands for it (ADR-0008 rule 1)', () => {
    expect(describeNode(createNode('filter', 0, 0))!.params.at(-1)!.id).toBe('active')
    expect(rows('filter', { params: { ...createNode('filter', 0, 0).params, active: 0 } }).some((r) => r.spec.id === 'active')).toBe(false)
  })

  it('a driven parameter says by what', () => {
    const list = rows('filter', {}, new Map([['cutoff', 'Control']]))
    expect(row(list, 'cutoff').drivenBy).toBe('Control')
    expect(row(list, 'res').drivenBy).toBeUndefined()
  })

  it('a parameter with wires listed carries them, and every other row has none', () => {
    const wire = { id: 'w', source: 'LFO', route: true, depth: 0.5, autoPolarity: 'bipolar' as const, pitchSource: false, routable: true, ignoredInNotes: false }
    const node = createNode('filter', 0, 0)
    const list = rowsOf(node, describeNode(node)!, new Map(), new Map([['cutoff', [wire]]]))
    expect(row(list, 'cutoff').wires).toEqual([wire])
    expect(row(list, 'cutoff').drivenBy).toBeUndefined()
    expect(row(list, 'res').wires).toEqual([])
    expect(row(rows('filter'), 'cutoff').wires).toEqual([])
  })

  it('a control shows its live range and unit, and resets to its own default', () => {
    const base = createNode('control', 0, 0)
    const list = rows('control', { unit: 'Hz', params: { ...base.params, min: 20, max: 20000, default: 440, value: 1000 } })
    expect(row(list, 'value').spec).toMatchObject({ min: 20, max: 20000, unit: 'Hz' })
    expect(row(list, 'value')).toMatchObject({ value: 1000, resetTo: 440, hasSocket: false })
    expect(row(list, 'min').resetTo).toBe(0) // an ordinary parameter: the spec's default
  })

  it('an XY pad resets each axis to its own default', () => {
    const base = createNode('xyPad', 0, 0)
    const list = rows('xyPad', { params: { ...base.params, xDefault: 0.1, yDefault: 0.9 } })
    expect([row(list, 'x').resetTo, row(list, 'y').resetTo]).toEqual([0.1, 0.9])
  })

  it('offers a slider where one is usable: not for an enum, not for the wide bounds of a control setting', () => {
    const list = rows('control')
    expect(showsSlider(row(list, 'value').spec)).toBe(true)
    expect(showsSlider(row(list, 'min').spec)).toBe(false)
    expect(showsSlider(row(list, 'curve').spec)).toBe(false)
    expect(showsSlider(row(rows('filter'), 'cutoff').spec)).toBe(true)
  })

  it('a row under its control target takes the target\'s range and value, and a bound one still names its source', () => {
    const cutoff = row(rows('filter', {}, new Map([['cutoff', 'LFO']])), 'cutoff')
    const spec = { id: 'paramId', label: 'paramId', min: 20, max: 20000, default: 2000 }
    const bound = { status: 'available', spec, baseValue: 900, automatable: false, interpolation: 'linear', reason: 'Driven by a wire; target the upstream control' } as const
    expect(withControlTarget(cutoff, bound)).toMatchObject({ spec: { id: 'cutoff', label: 'Cutoff', min: 20 }, value: 900, drivenBy: 'LFO' })
    // Where the row knows no source of its own, the target's binding still marks it driven, without its reason doubling "Driven by".
    expect(withControlTarget(row(rows('filter'), 'cutoff'), bound).drivenBy).toBe('a wire')
    const { reason: _reason, ...free } = bound
    expect(withControlTarget(row(rows('filter'), 'cutoff'), { ...free, automatable: true }).drivenBy).toBeUndefined()
    expect(withControlTarget(cutoff, { status: 'missing', reason: 'Node is missing' })).toBe(cutoff)
    expect(withControlTarget(cutoff, undefined)).toBe(cutoff)
  })
})

describe('number fields', () => {
  it('parses what a person types, with a decimal comma, and refuses the half-typed', () => {
    expect(parseNumber('12')).toBe(12)
    expect(parseNumber(' -3.5 ')).toBe(-3.5)
    expect(parseNumber('0,25')).toBe(0.25)
    expect(parseNumber('1e3')).toBe(1000)
    expect(parseNumber('.5')).toBe(0.5)
    for (const bad of ['', '-', '.', 'abc', '1.2.3', '1e', 'Infinity', '--1']) expect(parseNumber(bad), bad).toBeUndefined()
  })

  it('clamps to the range', () => {
    const spec = { id: 'x', label: 'X', min: 0, max: 2, default: 1 }
    expect([clampToSpec(spec, -5), clampToSpec(spec, 1.5), clampToSpec(spec, 9)]).toEqual([0, 1.5, 2])
  })
})
