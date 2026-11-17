import { describe, expect, it } from 'vitest'
import { createNode, describeNode } from '@core'
import { targetInput } from './wire-drop'

const into = (type: string, kind: Parameters<typeof targetInput>[1], meaning?: Parameters<typeof targetInput>[2]) => targetInput(describeNode(createNode(type, 0, 0))!, kind, meaning)?.id

describe('targetInput', () => {
  it('a signal goes into a node\'s own input, not into a setting', () => {
    expect(into('filter', 'signal')).toBe('in')
    expect(into('gain', undefined)).toBe('in')
    expect(into('oscillator', 'signal')).toBe('fm') // its own input since I3b step 5 (its pitch is a parameter)
  })

  it('a control with no input of its own to go to lands on a setting socket', () => {
    expect(into('oscillator', 'control')).toBe('fm') // a control also fits a signal input
    expect(into('control', 'control')).toBeUndefined() // a control has no inputs at all
    expect(into('envelope', 'control')).toBe('gate')
  })

  it('notes go to note inputs only; sound does not go to a note node, nor notes to a sound node', () => {
    expect(into('transpose', 'notes')).toBe('in')
    expect(into('transpose', 'signal')).toBe('param:semitones')
    expect(into('filter', 'notes')).toBeUndefined()
    expect(into('noteOut', 'notes')).toBe('in')
    expect(into('output', 'notes')).toBeUndefined()
  })

  it('a signal of any width goes into a node\'s own input, a stereo one as a mono one (the table downmixes it)', () => {
    expect(into('width', 'signal')).toBe('in')
    expect(into('filter', 'signal')).toBe('in')
    expect(into('trackOut', 'signal')).toBe('in')
  })

  it('a pitch lands on the node\'s pitch parameter, where it has one (I3b decision 15): the Oscillator\'s, the Sampler\'s and the Comb\'s, not their FM, Gate or In', () => {
    const pitch = describeNode(createNode('note', 0, 0))!.outputs.find((port) => port.id === 'pitch')!.kind
    expect(into('oscillator', pitch, 'pitch')).toBe('param:pitch')
    expect(into('sampler', pitch, 'pitch')).toBe('param:pitch')
    expect(into('comb', pitch, 'pitch')).toBe('param:pitch')
    // Without a pitch it goes where any signal goes; a node without a pitch parameter takes a pitch there too.
    expect(into('sampler', pitch, 'value')).toBe('gate')
    expect(into('comb', pitch)).toBe('in')
    expect(into('filter', pitch, 'pitch')).toBe('in')
    expect(into('note', pitch, 'pitch')).toBeUndefined()
  })

  it('a node with nothing that fits is undefined', () => {
    expect(into('note', 'signal')).toBeUndefined()
    expect(into('clipNotes', 'notes')).toBeUndefined()
  })
})
