import { AUDIO_ROUTER_TYPE, AUDIO_SELECTOR_TYPE, CROSSFADER_TYPE, type Patch, POWER_BYPASS, POWER_IDLE, POWER_OFF, POWER_RUNNING, POWER_SLEEPING, POWER_UNFED, POWER_UNHEARD, POWER_UNREAD, type PowerCode, addNode, connect, createNode, setNodePower } from '@core'
import { describe, expect, it } from 'vitest'
import { choiceParam, moduleBanner, pairLatencyText, powerAttr, powerTip, routingChoice } from './power-look'

const node = (type: string, id: string) => ({ ...createNode(type, 0, 0), id })

describe('what a card shows for a part', () => {
  const filter = node('filter', 'f')
  const stored = (power: 'on' | 'off' | 'bypass') => setNodePower({ nodes: [filter], connections: [] }, 'f', power).nodes[0]!

  it('takes the engine\'s state where the status has one', () => {
    expect(powerAttr(filter, POWER_RUNNING)).toBeUndefined()
    expect(powerAttr(filter, POWER_OFF)).toBe('off')
    expect(powerAttr(filter, POWER_BYPASS)).toBe('bypass')
    expect(powerAttr(filter, POWER_UNHEARD)).toBe('dormant')
    expect(powerAttr(filter, POWER_UNREAD)).toBe('dormant')
    expect(powerAttr(filter, POWER_UNFED)).toBe('dormant')
    expect(powerAttr(filter, POWER_SLEEPING)).toBe('sleeping')
    // A part a wire or a use around it switched off is off whatever the patch stores.
    expect(powerAttr(stored('on'), POWER_OFF)).toBe('off')
  })

  it('falls back to the stored power with no state, and while a voice part is idle', () => {
    expect(powerAttr(stored('on'), undefined)).toBeUndefined()
    expect(powerAttr(stored('off'), undefined)).toBe('off')
    expect(powerAttr(stored('bypass'), undefined)).toBe('bypass')
    expect(powerAttr(stored('bypass'), POWER_IDLE)).toBe('bypass')
    expect(powerAttr(stored('on'), POWER_IDLE)).toBeUndefined()
  })
})

describe('a routing node\'s choice', () => {
  it('reads the effective value where there is one, else the stored one', () => {
    const selector = { ...node(AUDIO_SELECTOR_TYPE, 's'), params: { index: 2 } }
    expect(choiceParam(selector)).toBe('index')
    expect(routingChoice(selector, undefined, 0)).toBe('Input 3')
    expect(routingChoice(selector, 4, 0)).toBe('Input 5')
    const fader = node(CROSSFADER_TYPE, 'c')
    expect(routingChoice({ ...fader, params: { position: 0 } }, undefined, 0.5)).toBe('A')
    expect(routingChoice({ ...fader, params: { position: 1 } }, undefined, 0.5)).toBe('B')
    expect(routingChoice(fader, 0.25, 0.5)).toBe('75% A, 25% B')
  })

  it('has none for any other node', () => {
    expect(choiceParam(node('filter', 'f'))).toBeUndefined()
    expect(routingChoice(node('filter', 'f'), undefined, 0)).toBeUndefined()
  })
})

describe('the tooltip of a dormant part', () => {
  const build = (): Patch => {
    const nodes = [node('oscillator', 'osc'), node(AUDIO_SELECTOR_TYPE, 'sel'), node('filter', 'f')]
    const flat = nodes.reduce(addNode, { nodes: [], connections: [] } as Patch)
    return connect(connect(flat, { node: 'osc', port: 'out' }, { node: 'sel', port: 'in' }), { node: 'sel', port: 'out' }, { node: 'f', port: 'in' })
  }
  const facts = (codes: Record<string, PowerCode>) => ({ flat: build(), codeOf: (id: string) => codes[id], titleOf: (id: string) => ({ sel: 'Audio selector' })[id] ?? id })

  it('says nothing listens for a part with no path to an output, or whose readers are off', () => {
    expect(powerTip('f', POWER_UNHEARD, facts({}))).toMatch(/nothing listens/i)
    expect(powerTip('f', POWER_UNREAD, facts({}))).toMatch(/nothing listens/i)
  })

  it('says nothing arrives for a part whose feeders do not run', () => {
    expect(powerTip('f', POWER_UNFED, facts({ sel: POWER_OFF }))).toMatch(/nothing arrives/i)
  })

  it('names a routing node that runs and does not select it', () => {
    expect(powerTip('osc', POWER_UNREAD, facts({ sel: POWER_RUNNING }))).toBe('Dormant: not selected by Audio selector.')
    expect(powerTip('f', POWER_UNFED, facts({ sel: POWER_RUNNING }))).toBe('Dormant: not selected by Audio selector.')
  })

  it('names the routing node for a module use, whose wires are on the graph as shown, not on the flat one', () => {
    const use = { id: 'u', type: 'module', moduleId: 'm', x: 0, y: 0, params: {} }
    const wire = (id: string, from: string, to: string) => ({ id, from: { node: from, port: 'out' }, to: { node: to, port: 'in' } })
    const sel = node(AUDIO_SELECTOR_TYPE, 'sel')
    const router = node(AUDIO_ROUTER_TYPE, 'rt')
    const shown: Patch = { nodes: [use, sel, router], connections: [wire('a', 'u', 'sel'), wire('b', 'rt', 'u')] }
    const flat: Patch = { nodes: [sel, router], connections: [] }
    const at = (codes: Record<string, PowerCode>) => ({ flat, shown, codeOf: (id: string) => codes[id], titleOf: (id: string) => ({ sel: 'Audio selector', rt: 'Audio router' })[id] ?? id })
    expect(powerTip('u', POWER_UNREAD, at({ sel: POWER_RUNNING }))).toBe('Dormant: not selected by Audio selector.')
    expect(powerTip('u', POWER_UNFED, at({ rt: POWER_RUNNING }))).toBe('Dormant: not selected by Audio router.')
    expect(powerTip('u', POWER_UNREAD, at({ sel: POWER_OFF }))).toMatch(/nothing listens/i)
    expect(powerTip('u', POWER_UNFED, at({ rt: POWER_OFF }))).toMatch(/nothing arrives/i)
  })

  it('says a sleeping part will wake, and nothing for a part that runs', () => {
    expect(powerTip('f', POWER_SLEEPING, facts({}))).toMatch(/wakes/)
    expect(powerTip('f', POWER_RUNNING, facts({}))).toBeUndefined()
    expect(powerTip('f', undefined, facts({}))).toBeUndefined()
  })
})

describe('the module editor\'s banner', () => {
  const use = (power: 'on' | 'off' | 'bypass', id = 'u') => setNodePower({ nodes: [{ ...node('filter', id) }], connections: [] }, id, power).nodes[0]!
  const none = () => undefined

  it('says when the one use of the module is off or bypassed', () => {
    expect(moduleBanner([use('off')], none)).toMatch(/off/)
    expect(moduleBanner([use('bypass')], none)).toMatch(/bypassed/)
    expect(moduleBanner([use('on')], none)).toBeUndefined()
  })

  it('follows the status where it has a state', () => {
    expect(moduleBanner([use('on')], () => POWER_OFF)).toMatch(/off/)
    expect(moduleBanner([use('off')], () => POWER_RUNNING)).toBeUndefined()
  })

  it('says nothing where it cannot tell which of several uses was opened, and names the one it was when it can', () => {
    expect(moduleBanner([use('off', 'a'), use('off', 'b')], none)).toBeUndefined()
    expect(moduleBanner([use('on', 'a'), use('off', 'b')], none, 'b')).toMatch(/off/)
    expect(moduleBanner([use('on', 'a'), use('off', 'b')], none, 'a')).toBeUndefined()
    expect(moduleBanner([use('off', 'a')], none, 'gone')).toBeUndefined()
    expect(moduleBanner([], none)).toBeUndefined()
  })
})

describe('a pair\'s latency', () => {
  it('reads in samples, and is not shown at none', () => {
    expect(pairLatencyText(64)).toBe('latency 64 samples')
    expect(pairLatencyText(1)).toBe('latency 1 sample')
    expect(pairLatencyText(63.6)).toBe('latency 64 samples')
    expect(pairLatencyText(0)).toBeUndefined()
    expect(pairLatencyText(0.2)).toBeUndefined()
  })
})
