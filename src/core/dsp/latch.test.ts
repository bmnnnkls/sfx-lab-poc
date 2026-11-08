import { describe, expect, it } from 'vitest'
import { initialLatchEvents, latchEvents, paramSocketsV2, portedDefinitions } from '.'

describe('the parameter latch (ADR-0005)', () => {
  it('a rise latch counts a set that crosses 0.5 upwards from the value the parameter had, and nothing else', () => {
    expect(latchEvents('rise', 0, 1)).toBe(1)
    expect(latchEvents('rise', 0.49999, 0.5)).toBe(1)
    expect(latchEvents('rise', -3, 7)).toBe(1)
    expect(latchEvents('rise', 1, 1)).toBe(0)
    expect(latchEvents('rise', 0.5, 0.9)).toBe(0)
    expect(latchEvents('rise', 1, 0)).toBe(0)
    expect(latchEvents('rise', 0, 0.4)).toBe(0)
  })

  it('a set latch counts every set, equal values included; no latch counts nothing', () => {
    expect(latchEvents('set', 7, 7)).toBe(1)
    expect(latchEvents('set', 7, 8)).toBe(1)
    expect(latchEvents(undefined, 0, 1)).toBe(0)
  })

  it('a stored value counts as one set on the default at creation; none stored, none counted', () => {
    expect(initialLatchEvents({ latch: 'rise', default: 0 }, 1)).toBe(1)
    expect(initialLatchEvents({ latch: 'rise', default: 0 }, 0)).toBe(0)
    expect(initialLatchEvents({ latch: 'rise', default: 0 }, undefined)).toBe(0)
    expect(initialLatchEvents({ latch: 'set', default: 1 }, 1)).toBe(1)
    expect(initialLatchEvents({ latch: 'set', default: 1 }, Number.NaN)).toBe(0)
    expect(initialLatchEvents({ default: 0 }, 1)).toBe(0)
  })

  it('a latched parameter has no v2 socket, even one that does not opt out with `socket: false`', () => {
    const params = [
      { id: 'seed', label: 'Seed', min: 0, max: 9, default: 1, latch: 'set' as const },
      { id: 'level', label: 'Level', min: 0, max: 1, default: 1 },
    ]
    expect(paramSocketsV2({ params }).map((socket) => socket.param)).toEqual(['level'])
    const switchNode = portedDefinitions.find((definition) => definition.type === 'switch')!
    expect(paramSocketsV2(switchNode).map((socket) => socket.param)).toEqual(['offValue', 'onValue', 'pulse'])
  })
})
