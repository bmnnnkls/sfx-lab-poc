import { describe, expect, it } from 'vitest'
import { ACTIVE_SPEC, liveSpec, nodeDefinitions, paramOfPort, paramPortId, paramSockets, requireNodeDefinition } from '.'

describe('parameter sockets', () => {
  it('a socketed parameter without a real knob range (the ±100000 bounds, or 0 to 100000) takes bindings only (ADR-0004 "The value of a parameter" rule 7)', () => {
    const BOUND = 100000
    const wide = nodeDefinitions.flatMap((definition) =>
      paramSockets(definition)
        .map((port) => definition.params.find((spec) => spec.id === port.param)!)
        .filter((spec) => (spec.min === -BOUND || spec.min === 0) && spec.max === BOUND)
        .map((spec) => ({ id: `${definition.type}.${spec.id}`, bindingsOnly: spec.bindingsOnly === true })),
    )
    expect(wide.length).toBeGreaterThan(20)
    expect(wide.filter((entry) => !entry.bindingsOnly).map((entry) => entry.id)).toEqual([])
  })

  it('a socket is named param:<id> and the name round-trips', () => {
    expect(paramPortId('cutoff')).toBe('param:cutoff')
    expect(paramOfPort('param:cutoff')).toBe('cutoff')
    expect(paramOfPort('cutoff')).toBeUndefined()
    expect(paramOfPort('in')).toBeUndefined()
  })

  it('every numeric parameter gets one input, in parameter order, and enums get none', () => {
    const filter = requireNodeDefinition('filter')
    const sockets = paramSockets(filter)
    const numeric = filter.params.filter((spec) => spec.options === undefined)
    expect(sockets.map((port) => port.param)).toEqual(numeric.map((spec) => spec.id))
    expect(sockets.every((port) => port.kind === 'audio' && port.id === `param:${port.param}`)).toBe(true)
    expect(filter.params.some((spec) => spec.options !== undefined)).toBe(true)
    expect(sockets.some((port) => filter.params.find((spec) => spec.id === port.param)?.options)).toBe(false)
  })

  it('no socket shares an id with a port of its node, and none is generated for the control nodes', () => {
    for (const definition of nodeDefinitions) {
      const own = new Set(definition.inputs.map((port) => port.id))
      for (const socket of paramSockets(definition)) expect(own.has(socket.id), `${definition.type} ${socket.id}`).toBe(false)
    }
    for (const type of ['control', 'xyPad', 'selector']) expect(paramSockets(requireNodeDefinition(type))).toEqual([])
  })

  it('a switch has sockets for the two values it outputs, not for its state or its pulse-making mode', () => {
    expect(paramSockets(requireNodeDefinition('switch')).map((socket) => socket.param)).toEqual(['offValue', 'onValue', 'pulse'])
  })

  it('a socket carries the parameter label, so a card and a tooltip can name it', () => {
    const gain = paramSockets(requireNodeDefinition('gain'))
    expect(gain).toEqual([
      {
        id: 'param:gain',
        label: 'Gain',
        kind: 'audio',
        carries: 'value',
        param: 'gain',
        description: requireNodeDefinition('gain').params[0]!.description,
        range: { min: 0, max: 2, default: 1 },
      },
      // The switch the registry appends (ADR-0008 rule 1), its socket last.
      {
        id: 'param:active',
        label: 'Active',
        kind: 'audio',
        carries: 'value',
        param: 'active',
        description: ACTIVE_SPEC.description,
        range: { min: 0, max: 1, default: 1 },
      },
    ])
  })
})

describe('liveSpec', () => {
  const value = requireNodeDefinition('control').params.find((spec) => spec.id === 'value')!

  it('takes a control value range from the node own min, max and step', () => {
    const live = liveSpec(value, { min: 20, max: 20000, step: 5 })
    expect([live.min, live.max, live.step]).toEqual([20, 20000, 5])
    expect(liveSpec(value, { min: 20000, max: 20, step: 0 })).toMatchObject({ min: 20, max: 20000, step: undefined })
  })

  it('is the spec itself when it has no range, or the node does not have the parameters', () => {
    const cutoff = requireNodeDefinition('filter').params.find((spec) => spec.id === 'cutoff')!
    expect(liveSpec(cutoff, { min: 1, max: 2 })).toBe(cutoff)
    expect(liveSpec(value, {})).toBe(value)
    expect(liveSpec(value, { min: Number.NaN, max: 1 })).toBe(value)
  })
})
