import { type EffectiveStatus, type EngineStatus, POWER_BYPASS, POWER_UNFED, type PowerStatus, powerNodeKey } from '@core'
import { beforeEach, describe, expect, it } from 'vitest'
import { effectiveValueOf, nextEffective, nextPower, powerCodeOf, useStatusStore } from './status-store'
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

const powerReport = (revision: number, codes: number[], keys?: string[], owner = 't'): PowerStatus => ({ owner, revision, ...(keys && { keys }), codes: Uint8Array.from(codes) })

describe('the status store keeps the parts\' power states by key', () => {
  const a = powerNodeKey('patch', 'a')
  const b = powerNodeKey('fx', 'u/b')
  beforeEach(() => useStatusStore.setState({ status: null, power: null }))

  it('holds nothing while no report carries any', () => {
    useStatusStore.getState().setStatus(status())
    expect(useStatusStore.getState().power).toBeNull()
    expect(powerCodeOf(useStatusStore.getState().power, 't', 'patch', 'a')).toBeUndefined()
  })

  it('reads a code by owner, graph and node, the keys kept from the first report of a revision', () => {
    useStatusStore.getState().setStatus({ ...status(), power: powerReport(1, [POWER_BYPASS, POWER_UNFED], [a, b]) })
    const first = useStatusStore.getState().power
    expect(powerCodeOf(first, 't', 'patch', 'a')).toBe(POWER_BYPASS)
    expect(powerCodeOf(first, 't', 'fx', 'u/b')).toBe(POWER_UNFED)
    // The same id in the other graph, another owner and an unreported node have no state.
    expect(powerCodeOf(first, 't', 'fx', 'a')).toBeUndefined()
    expect(powerCodeOf(first, 'other', 'patch', 'a')).toBeUndefined()
    expect(powerCodeOf(first, 't', 'patch', 'zz')).toBeUndefined()
    useStatusStore.getState().setStatus({ ...status(), power: powerReport(1, [0, POWER_UNFED]) })
    const next = useStatusStore.getState().power
    expect(next?.keys).toBe(first?.keys)
    expect(powerCodeOf(next, 't', 'patch', 'a')).toBe(0)
  })

  it('keeps the reading it holds while the codes are the same, so a card does not render for a status that repeats itself', () => {
    const first = nextPower(null, powerReport(1, [1, 2], [a, b]))
    expect(nextPower(first, powerReport(1, [1, 2]))).toBe(first)
    expect(nextPower(first, powerReport(1, [1, 3]))).not.toBe(first)
  })

  it('reads nothing from a report whose keys never arrived, whose revision or owner changed, or whose length does not match', () => {
    const first = nextPower(null, powerReport(1, [1, 2], [a, b]))
    expect(nextPower(null, powerReport(1, [1, 2]))).toBeNull()
    expect(nextPower(first, powerReport(2, [1, 2]))).toBeNull()
    expect(nextPower(first, powerReport(1, [1, 2], undefined, 'other'))).toBeNull()
    expect(nextPower(first, powerReport(1, [1]))).toBeNull()
    expect(nextPower(null, powerReport(1, [1], [a, b]))).toBeNull()
    expect(nextPower(first, undefined)).toBeNull()
  })

  it('copies the codes, since the engine hands over the same array every time', () => {
    const shared = Uint8Array.from([1, 2])
    const first = nextPower(null, { owner: 't', revision: 1, keys: [a, b], codes: shared })
    shared[0] = 5
    expect(first?.codes[0]).toBe(1)
  })
})
