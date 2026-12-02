import { describe, expect, it } from 'vitest'
import { noteNodeDefinitions } from '../notefx'
import { ACTIVE_PARAM, ACTIVE_SPEC, defaultValues, switchable } from './active'
import { nodeDefinitions } from './registry'

/** The definitions I4b decision 25 gives a switch: what makes or processes sound, modulation or notes, but no end of a graph. */
const SWITCHED_SOUND = [
  'oscillator', 'noise', 'geiger', 'sampler',
  'envelope', 'gain', 'filter', 'comb', 'lfo', 'perlin', 'random',
  'delay', 'reverb', 'compressor', 'eq', 'pan', 'width', 'pingPong',
  'downmix', 'send', 'trackAudio',
  'follower', 'level', 'pitch',
  // The routing nodes (I4b step 8).
  'audioSelector', 'audioRouter', 'crossfader', 'audioSwitch',
]
const SWITCHED_NOTES = ['scaleLock', 'transpose', 'chord', 'velocity', 'arpeggiator', 'echo', 'rangeSplit']

describe('the active switch (ADR-0008 rule 1, I4b decision 25)', () => {
  it('is the spec the plan names, documented once', () => {
    expect(ACTIVE_SPEC).toEqual({
      id: 'active',
      label: 'Active',
      description: expect.any(String),
      min: 0,
      max: 1,
      step: 1,
      default: 1,
      bindingsOnly: true,
      smoothMs: 0,
      rate: 'block',
    })
  })

  it('is appended last, once, to the sound definitions that make or process sound or modulation, and to nothing else', () => {
    const switched = nodeDefinitions.filter((definition) => definition.params.some((spec) => spec.id === ACTIVE_PARAM))
    expect(switched.map((definition) => definition.type).sort()).toEqual([...SWITCHED_SOUND].sort())
    for (const definition of switched) {
      expect(definition.params.filter((spec) => spec.id === ACTIVE_PARAM), definition.type).toHaveLength(1)
      // Last, so no other parameter's index moves; the same object for every definition.
      expect(definition.params.at(-1), definition.type).toBe(ACTIVE_SPEC)
      expect(switchable(definition), definition.type).toBe(true)
    }
  })

  it('has none on a control, an indicator, math or logic, nor on any end of a graph', () => {
    const without = nodeDefinitions.filter((definition) => !SWITCHED_SOUND.includes(definition.type))
    for (const definition of without) {
      expect(definition.params.some((spec) => spec.id === ACTIVE_PARAM), definition.type).toBe(false)
      expect(switchable(definition), definition.type).toBe(false)
    }
    const categories = new Set(without.map((definition) => definition.category))
    expect([...categories].sort()).toEqual(['Controls', 'Indicators', 'Logic', 'Math', 'Routing', 'Sources'])
    // The Routing and Sources nodes without one are the ends.
    expect(without.filter((definition) => definition.category === 'Routing' || definition.category === 'Sources').map((definition) => definition.type).sort()).toEqual(
      ['groupIn', 'masterIn', 'midiCC', 'note', 'output', 'returnIn', 'trackIn', 'trackOut'],
    )
  })

  it('is appended to the seven note effects, not to a note graph\'s sources or its sink', () => {
    const switched = noteNodeDefinitions.filter((definition) => definition.params.some((spec) => spec.id === ACTIVE_PARAM))
    expect(switched.map((definition) => definition.type).sort()).toEqual([...SWITCHED_NOTES].sort())
    for (const definition of switched) expect(definition.params.at(-1)).toBe(ACTIVE_SPEC)
    expect(noteNodeDefinitions.filter((definition) => !SWITCHED_NOTES.includes(definition.type)).map((definition) => definition.role).sort()).toEqual(['sink', 'source', 'source'])
  })

  it('is never filled: a new node\'s values leave it out', () => {
    const filter = nodeDefinitions.find((definition) => definition.type === 'filter')!
    const values = defaultValues(filter.params)
    expect(values.active).toBeUndefined()
    expect(Object.keys(values)).toEqual(filter.params.slice(0, -1).map((spec) => spec.id))
  })
})
