import { beforeEach, describe, expect, it } from 'vitest'
import { canvasKey, flatUseId, graphKey, livePath, useGraphViewStore } from './graph-view-store'

describe('graph view store', () => {
  beforeEach(() => useGraphViewStore.setState({ viewports: {}, paths: {}, uses: {} }))

  it('keys a graph by its track and kind, and a canvas by the sub-patch open in it', () => {
    expect(graphKey('bass', 'patch')).toBe('bass:patch')
    expect(graphKey('master', 'fx')).toBe('master:fx')
    expect(canvasKey('bass:patch', [])).toBe('bass:patch')
    expect(canvasKey('bass:patch', ['m1', 'm2'])).toBe('bass:patch/m1/m2')
  })

  it("keeps each graph's path and each canvas's view apart", () => {
    const store = useGraphViewStore.getState()
    store.setPath('bass:patch', ['m1'])
    store.setPath('lead:patch', [])
    store.setViewport('bass:patch', { x: 10, y: 20, zoom: 1.5 })
    store.setViewport('bass:patch/m1', { x: 0, y: 0, zoom: 0.5 })
    const { paths, viewports } = useGraphViewStore.getState()
    expect(paths).toEqual({ 'bass:patch': ['m1'], 'lead:patch': [] })
    expect(viewports['bass:patch']).toEqual({ x: 10, y: 20, zoom: 1.5 })
    expect(viewports['bass:patch/m1']?.zoom).toBe(0.5)
    expect(viewports['lead:patch']).toBeUndefined()
  })

  it('cuts a kept path at the first module that is gone', () => {
    const exists = (id: string) => id !== 'gone'
    expect(livePath(['a', 'b'], exists)).toEqual(['a', 'b'])
    expect(livePath(['a', 'gone', 'b'], exists)).toEqual(['a'])
    expect(livePath(['gone'], exists)).toEqual([])
  })

  it('remembers the use each level was entered through, and keeps those of the levels that stay', () => {
    const store = useGraphViewStore.getState()
    store.setPath('bass:patch', ['m1', 'm2'], ['u1', 'u2'])
    expect(useGraphViewStore.getState().uses['bass:patch']).toEqual(['u1', 'u2'])
    // Going back up keeps the first; a path set without uses knows none of the new levels.
    store.setPath('bass:patch', ['m1'])
    expect(useGraphViewStore.getState().uses['bass:patch']).toEqual(['u1'])
    store.setPath('bass:patch', ['m1', 'm3'])
    expect(useGraphViewStore.getState().uses['bass:patch']).toEqual(['u1', ''])
    // Another module at a level has not the use its predecessor was entered through.
    store.setPath('bass:patch', ['m2'])
    expect(useGraphViewStore.getState().uses['bass:patch']).toEqual([''])
  })

  it('names a use by its flat id only while every use on the way is known', () => {
    expect(flatUseId(['u1', 'u2'], 2)).toBe('u1/u2')
    expect(flatUseId(['u1', 'u2'], 1)).toBe('u1')
    expect(flatUseId(['u1', ''], 2)).toBeUndefined()
    expect(flatUseId(['u1'], 2)).toBeUndefined()
    expect(flatUseId([], 0)).toBeUndefined()
  })
})
