import { describe, expect, it } from 'vitest'
import { type ModuleDefinition, createModuleUse, createNode, describeNode, noteNodeDefinitions, nodeDefinitions as soundDefinitions } from '@core'

const nodeDefinitions = [...soundDefinitions, ...noteNodeDefinitions]
import { targetInput } from './wire-drop'

const into = (type: string, kind: Parameters<typeof targetInput>[1], meaning?: Parameters<typeof targetInput>[2]) => targetInput(describeNode(createNode(type, 0, 0))!, kind, meaning)?.id

describe('targetInput', () => {
  it('a signal goes into a node\'s own input, not into a setting', () => {
    expect(into('filter', 'signal')).toBe('in')
    expect(into('gain', undefined)).toBe('in')
    expect(into('oscillator', 'signal')).toBe('pm') // its first own input: `pm`, `fm`, `sync` since I5 step 5 (its pitch is a parameter since I3b step 5)
  })

  it('a control with no input of its own to go to lands on a setting socket', () => {
    expect(into('oscillator', 'control')).toBe('pm') // a control also fits a signal input
    expect(into('control', 'control')).toBeUndefined() // a control has no inputs at all
    expect(into('envelope', 'control')).toBe('gate')
  })

  it('never lands on a switch (ADR-0008 rule 1): a node whose only fitting input is `active` is not offered', () => {
    expect(into('scaleLock', 'control')).toBeUndefined() // its root and scale are choices; its switch would fit
    expect(into('scaleLock', 'notes')).toBe('in')
    for (const definition of nodeDefinitions) {
      for (const kind of ['signal', 'control', 'notes', undefined] as const) {
        for (const meaning of [undefined, 'pitch'] as const) expect(into(definition.type, kind, meaning), `${definition.type} ${kind} ${meaning}`).not.toBe('param:active')
      }
    }
  })

  it('never lands on a module input that exposes an inner switch', () => {
    const filter = { ...createNode('filter', 0, 0), id: 'f' }
    const module: ModuleDefinition = {
      id: 'm', name: 'M', patch: { nodes: [filter], connections: [] },
      inputs: [{ id: 'f:param:active', label: 'On', inner: { node: 'f', port: 'param:active' } }], outputs: [], knobs: [],
    }
    const shape = describeNode(createModuleUse(module, 0, 0), [module])!
    expect(shape.inputs.map((port) => port.id)).toEqual(['f:param:active', 'param:active'])
    expect(targetInput(shape, 'control')).toBeUndefined()
    const withCutoff = { ...module, inputs: [...module.inputs, { id: 'f:param:cutoff', label: 'Cutoff', inner: { node: 'f', port: 'param:cutoff' } }] }
    expect(targetInput(describeNode(createModuleUse(withCutoff, 0, 0), [withCutoff])!, 'control')?.id).toBe('f:param:cutoff')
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
