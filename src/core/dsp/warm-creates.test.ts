import { describe, expect, it } from 'vitest'
import { layoutOf } from './layout'
import { nodeDefinitions } from './registry'
import type { NodeDefinition, NodeSetup } from './types'
import { TAIL_WARM_CALLS, defaultNodeSetup, warmNodeCreates } from './warm-creates'

describe('warming every node type’s create', () => {
  it('creates every registered type once, at the rate given, with the setup a plan makes at its defaults', () => {
    const made: Array<readonly [string, NodeSetup]> = []
    const recording = nodeDefinitions.map((definition): NodeDefinition => ({
      ...definition,
      create: (setup) => {
        made.push([definition.type, setup])
        return definition.create(setup)
      },
    }))
    expect(warmNodeCreates(44100, recording)).toBe(nodeDefinitions.length)
    expect(made.map(([type]) => type)).toEqual(nodeDefinitions.map((definition) => definition.type))
    for (const [type, setup] of made) {
      const definition = nodeDefinitions.find((candidate) => candidate.type === type) as NodeDefinition
      expect(setup).toEqual(defaultNodeSetup(definition, 44100))
    }
  })

  it('warms the registry by default', () => {
    expect(warmNodeCreates(8000)).toBe(nodeDefinitions.length)
  })

  it('makes a mono setup outside a voice, every structural parameter at its default and the others 0', () => {
    const delay = nodeDefinitions.find((definition) => definition.type === 'delay') as NodeDefinition
    const setup = defaultNodeSetup(delay, 96000)
    expect(setup).toMatchObject({ sampleRate: 96000, channels: 1, layout: layoutOf(1), channel: 0, quality: 'normal', voiceSalt: 0, lane: 0 })
    expect([...setup.structural]).toEqual(delay.params.map((spec) => (spec.structural === true ? spec.default : 0)))
    // The setup's keys in the order a plan's have (`compileStage`), so a `create` sees one shape of setup.
    expect(Object.keys(setup)).toEqual(['sampleRate', 'structural', 'channels', 'layout', 'channel', 'quality', 'voiceSalt', 'lane'])
  })
})

describe('warming every node type’s tail declaration', () => {
  const declaring = nodeDefinitions.filter((definition) => definition.tailSeconds !== undefined)

  it('runs each one with its own defaults and setup, and nothing else', () => {
    const calls = new Map<string, number>()
    const wrong: string[] = []
    const recording = nodeDefinitions.map((definition): NodeDefinition => {
      const declare = definition.tailSeconds
      if (declare === undefined) return definition
      const expected = definition.params.map((spec) => spec.default)
      const setupExpected = JSON.stringify(defaultNodeSetup(definition, 44100))
      return {
        ...definition,
        tailSeconds: (setup, values) => {
          const count = calls.get(definition.type) ?? 0
          calls.set(definition.type, count + 1)
          if (!(values instanceof Float64Array) || values.length !== expected.length || !expected.every((value, p) => Object.is(values[p], value))) wrong.push(`${definition.type} values`)
          if (count === 0 && JSON.stringify(setup) !== setupExpected) wrong.push(`${definition.type} setup`)
          return declare(setup, values)
        },
      }
    })
    warmNodeCreates(44100, recording)
    expect(wrong).toEqual([])
    expect([...calls].sort()).toEqual(declaring.map((definition) => [definition.type, TAIL_WARM_CALLS] as const).map(([type, count]) => [type, count]).sort())
    expect(declaring.length).toBeGreaterThan(5)
  })

  it('finds no declaration that throws at its defaults, gives no number, or writes into what it is handed, at any registered type and rate', () => {
    for (const definition of declaring) {
      for (const rate of [8000, 44100, 48000, 96000, 192000]) {
        const setup = defaultNodeSetup(definition, rate)
        const defaults = definition.params.map((spec) => spec.default)
        expect(defaults.every((value) => typeof value === 'number' && Number.isFinite(value)), definition.type).toBe(true)
        const values = Float64Array.from(defaults)
        const before = JSON.stringify(setup)
        const first = definition.tailSeconds!(setup, values)
        expect(first >= 0, `${definition.type} at ${rate}: ${first}`).toBe(true)
        // The same again however often it ran before: it keeps nothing a later call reads.
        for (let call = 0; call < 3; call++) expect(definition.tailSeconds!(setup, values), definition.type).toBe(first)
        expect([...values], definition.type).toEqual(defaults)
        expect(JSON.stringify(setup), definition.type).toBe(before)
      }
    }
  })
})
