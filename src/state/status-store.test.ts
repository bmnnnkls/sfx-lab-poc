import type { EffectiveStatus, EngineStatus } from '@core'
import { beforeEach, describe, expect, it } from 'vitest'
import { effectiveValueOf, nextEffective, useStatusStore } from './status-store'
import { useWatchStore, watchOwner, watchedOwner } from './watched-params'

const report = (revision: number, values: number[], keys?: string[], owner = 't'): EffectiveStatus => ({ owner, revision, ...(keys && { keys }), values: Float32Array.from(values) })
const status = (effective?: EffectiveStatus): EngineStatus => ({ playing: false, mode: 'session', beat: 0, peak: 0, peaks: {}, nonFinite: 0, readouts: {}, tracks: {}, ...(effective && { effective }) })

describe('the status store keeps the effective values by key', () => {
  beforeEach(() => useStatusStore.setState({ status: null, effective: null }))

  it('holds nothing while no report carries any', () => {
    useStatusStore.getState().setStatus(status())
    expect(useStatusStore.getState().effective).toBeNull()
    expect(effectiveValueOf(useStatusStore.getState().effective, 't', 'a')).toBeUndefined()
  })

  it('reads a value by owner and key, from the keys of the revision held', () => {
    const { setStatus } = useStatusStore.getState()
    setStatus(status(report(1, [0.5, 2], ['a', 'b'])))
    const first = useStatusStore.getState().effective
    expect(effectiveValueOf(first, 't', 'a')).toBe(0.5)
    expect(effectiveValueOf(first, 't', 'b')).toBe(2)
    expect(effectiveValueOf(first, 't', 'c')).toBeUndefined()
    expect(effectiveValueOf(first, 'other', 'a')).toBeUndefined()
    // The next report has no keys: the same revision's are kept, and the values are the new ones.
    setStatus(status(report(1, [0.75, 3])))
    const next = useStatusStore.getState().effective
    expect(next?.keys).toBe(first?.keys)
    expect(next?.index).toBe(first?.index)
    expect(effectiveValueOf(next, 't', 'a')).toBe(0.75)
    expect(effectiveValueOf(next, 't', 'b')).toBe(3)
  })

  it('takes new keys with a new revision, and drops the readings when nothing is reported', () => {
    const { setStatus } = useStatusStore.getState()
    setStatus(status(report(1, [1], ['a'])))
    setStatus(status(report(2, [4, 5], ['b', 'c'])))
    const reading = useStatusStore.getState().effective
    expect(effectiveValueOf(reading, 't', 'a')).toBeUndefined()
    expect(effectiveValueOf(reading, 't', 'c')).toBe(5)
    setStatus(status())
    expect(useStatusStore.getState().effective).toBeNull()
  })

  it('shows nothing for a report whose keys it never saw, or that doesn\'t match them', () => {
    const held = nextEffective(null, report(1, [1], ['a']))
    expect(nextEffective(null, report(3, [1]))).toBeNull()
    expect(nextEffective(held, report(2, [1]))).toBeNull() // another revision, no keys
    expect(nextEffective(held, report(1, [1], undefined, 'other'))).toBeNull() // another owner
    expect(nextEffective(held, report(1, [1, 2]))).toBeNull() // more values than keys
    expect(nextEffective(null, report(1, [1, 2], ['a']))).toBeNull()
  })

  it('has no value for a voice parameter while no voice sounds (NaN)', () => {
    useStatusStore.getState().setStatus(status(report(1, [Number.NaN, 1], ['voice', 'shared'])))
    const reading = useStatusStore.getState().effective
    expect(effectiveValueOf(reading, 't', 'voice')).toBeUndefined()
    expect(effectiveValueOf(reading, 't', 'shared')).toBe(1)
  })
})

describe('the owners views watch', () => {
  const owners = () => watchedOwner(useWatchStore.getState())

  it('is the last one asked for, and none when every view has closed', () => {
    expect(owners()).toBeNull()
    const first = watchOwner('a')
    expect(owners()).toBe('a')
    const second = watchOwner('b')
    expect(owners()).toBe('b')
    second()
    expect(owners()).toBe('a')
    first()
    expect(owners()).toBeNull()
  })

  it('takes back the request a view made, not another view\'s of the same owner', () => {
    const first = watchOwner('a')
    const other = watchOwner('b')
    const third = watchOwner('a')
    first()
    expect(owners()).toBe('a') // the newest view, a, is still open
    third()
    expect(owners()).toBe('b')
    other()
    expect(owners()).toBeNull()
  })

  it('keeps a watch while another view of the same owner is open', () => {
    const first = watchOwner('a')
    const second = watchOwner('a')
    first()
    expect(owners()).toBe('a')
    second()
    expect(owners()).toBeNull()
  })
})
