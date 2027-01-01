import { describe, expect, it } from 'vitest'
import { instanceMeaning, meaningPolarity } from './port-meaning'
import { requireNodeDefinition } from './registry'
import type { PortMeaning } from './types'

describe('a route’s default polarity from its source’s meaning (ADR-0004 "The value of a parameter" rule 2)', () => {
  it('bipolar and audio are bipolar; unipolar, gate, trigger and phase unipolar; pitch and value read raw', () => {
    const meanings: readonly PortMeaning[] = ['audio', 'pitch', 'bipolar', 'unipolar', 'gate', 'trigger', 'phase', 'value']
    expect(Object.fromEntries(meanings.map((meaning) => [meaning, meaningPolarity(meaning)]))).toEqual({
      audio: 'bipolar',
      pitch: null,
      bipolar: 'bipolar',
      unipolar: 'unipolar',
      gate: 'unipolar',
      trigger: 'unipolar',
      phase: 'unipolar',
      value: null,
    })
  })
})

describe('a control instance’s meaning from its stored range (ADR-0003)', () => {
  const meaningOf = (type: string, port: string, stored: Record<string, number>) => {
    const definition = requireNodeDefinition(type)
    return instanceMeaning(definition, definition.outputs.find((candidate) => candidate.id === port)!, stored)
  }

  it('a control is unipolar at 0..1 (its default), bipolar at −1..1 in either order, and a value otherwise', () => {
    expect(meaningOf('control', 'out', {})).toBe('unipolar')
    expect(meaningOf('control', 'out', { min: -1, max: 1 })).toBe('bipolar')
    expect(meaningOf('control', 'out', { min: 1, max: -1 })).toBe('bipolar')
    expect(meaningOf('control', 'out', { min: 0, max: 127 })).toBe('value')
  })

  it('the pad’s two axes each by their own range; the switch by its off and on values', () => {
    expect(meaningOf('xyPad', 'out', { xMin: -1, xMax: 1 })).toBe('bipolar')
    expect(meaningOf('xyPad', 'y', { xMin: -1, xMax: 1 })).toBe('unipolar')
    expect(meaningOf('switch', 'out', {})).toBe('unipolar')
    expect(meaningOf('switch', 'out', { offValue: 200, onValue: 2000 })).toBe('value')
  })

  it('every other port carries what it declares', () => {
    expect(meaningOf('lfo', 'out', {})).toBe('bipolar')
    expect(meaningOf('lfo', 'uni', {})).toBe('unipolar')
    expect(meaningOf('selector', 'out', { count: 2 })).toBe('value')
  })
})
