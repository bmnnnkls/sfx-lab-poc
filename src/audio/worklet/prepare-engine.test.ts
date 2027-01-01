import { afterEach, expect, it, vi } from 'vitest'
import { nodeDefinitions } from '@core'
import { prepareEngine } from './prepare-engine'

afterEach(() => { vi.restoreAllMocks() })

it('creates every registered node type at the rate, those its commands don’t use too', () => {
  const creates = nodeDefinitions.map((definition) => vi.spyOn(definition, 'create'))
  prepareEngine([], 44100)
  nodeDefinitions.forEach((definition, index) => {
    const calls = (creates[index] as (typeof creates)[number]).mock.calls
    expect(calls.length, definition.type).toBeGreaterThanOrEqual(1)
    expect(calls.every(([setup]) => setup.sampleRate === 44100), definition.type).toBe(true)
  })
})
