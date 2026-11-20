import { describe, expect, it } from 'vitest'
import { layoutOf } from './layout'
import { nodeDefinitions } from './registry'
import type { NodeDefinition, NodeSetup } from './types'
import { defaultNodeSetup, warmNodeCreates } from './warm-creates'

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
