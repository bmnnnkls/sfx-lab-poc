import { describe, expect, it } from 'vitest'
import { type NodeDefinition, type PortSpec, findNodeDefinition } from '../dsp'
import { channelCounts, channelOverride } from './channel-counts'
import type { Patch, PatchConnection, PatchNode } from './types'

/*
 * `channelCounts` (ADR-0006 rules 2 and 6, I3a step 2): every port's channels from the sources forward. The registered types
 * give mono and stereo; the four- and sixteen-channel sources are test definitions passed in, as the plan passes the registry.
 */

const audio = (id: string, channels?: number): PortSpec => ({ id, label: id, kind: 'audio', carries: 'audio', ...(channels === undefined ? {} : { channels }) })
const definition = (type: string, channels: NodeDefinition['channels'], inputs: PortSpec[], outputs: PortSpec[]): NodeDefinition => ({
  type,
  label: type,
  inputs,
  outputs,
  params: [],
  channels,
  create: () => ({ reset: () => {}, process: () => {} }),
})
const TEST_TYPES: ReadonlyMap<string, NodeDefinition> = new Map(
  [
    definition('quad', 'layout', [], [audio('out', 4)]),
    definition('wide16', 'layout', [], [audio('out', 16)]),
    definition('follower', 'layout', [audio('in')], [audio('out'), audio('side', 1)]),
  ].map((entry) => [entry.type, entry]),
)
const definitions = (type: string): NodeDefinition | undefined => TEST_TYPES.get(type) ?? findNodeDefinition(type)

const node = (id: string, type: string, extra: Partial<PatchNode> = {}): PatchNode => ({ id, type, x: 0, y: 0, params: {}, ...extra })
let wires = 0
const wire = (from: string, to: string): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', toPort = ''] = to.split('.')
  return { id: `w${wires++}`, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } }
}
const patchOf = (nodes: PatchNode[], connections: PatchConnection[]): Patch => ({ nodes, connections })

describe('the channel override', () => {
  it('is 2 for a node marked stereo and auto otherwise, until the field is renamed (I3a step 3)', () => {
    expect(channelOverride({ stereo: true })).toBe(2)
    expect(channelOverride({ stereo: false })).toBeUndefined()
    expect(channelOverride({})).toBeUndefined()
  })
})

describe('channel counts', () => {
  it('a source makes what its definition says: one for the mono sources, a declared count for the others', () => {
    const counts = channelCounts(patchOf([node('o', 'oscillator'), node('q', 'quad'), node('p', 'pan')], []), definitions)
    expect(counts.get('o')).toEqual({ channels: 1, inputs: [1, 1], outputs: [1] })
    expect(counts.get('q')?.outputs).toEqual([4])
    expect(counts.get('p')).toEqual({ channels: 1, inputs: [1], outputs: [2] }) // Pan declares both its ports
  })

  it('a lift node makes the widest of what reaches the inputs that follow it; a declared port keeps its count', () => {
    const patch = patchOf(
      [node('q', 'quad'), node('o', 'oscillator'), node('l', 'lfo'), node('f', 'filter'), node('g', 'gain'), node('d', 'delay')],
      [wire('q.out', 'f.in'), wire('o.out', 'f.in'), wire('l.out', 'f.cutoff'), wire('f.out', 'g.in'), wire('l.out', 'g.cv'), wire('g.out', 'd.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect(counts.get('f')).toEqual({ channels: 4, inputs: [4, 1], outputs: [4] })
    expect(counts.get('g')).toEqual({ channels: 4, inputs: [4, 1], outputs: [4] })
    expect(counts.get('d')).toEqual({ channels: 4, inputs: [4], outputs: [4] })
  })

  it('a lift node that nothing wide reaches stays one channel; stereo on it is an override of 2', () => {
    const patch = patchOf([node('o', 'oscillator'), node('f', 'filter'), node('g', 'gain', { stereo: true }), node('d', 'delay')], [wire('o.out', 'f.in'), wire('o.out', 'g.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('f')?.channels).toBe(1)
    expect(counts.get('g')).toEqual({ channels: 2, inputs: [2, 1], outputs: [2] })
    expect(counts.get('d')).toEqual({ channels: 1, inputs: [1], outputs: [1] }) // nothing wired
  })

  it('the override fixes a lift node’s count under a wider input too', () => {
    const patch = patchOf([node('q', 'quad'), node('f', 'filter', { stereo: true })], [wire('q.out', 'f.in')])
    expect(channelCounts(patch, definitions).get('f')?.inputs).toEqual([2, 1])
  })

  it('a mono node is one channel whatever reaches it, and under stereo too', () => {
    const patch = patchOf([node('q', 'quad'), node('v', 'reverb', { stereo: true }), node('a', 'abs')], [wire('q.out', 'v.in'), wire('q.out', 'a.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('v')).toEqual({ channels: 1, inputs: [1], outputs: [1] })
    expect(counts.get('a')).toEqual({ channels: 1, inputs: [1], outputs: [1] })
  })

  it('a layout node’s undeclared ports follow its input, or its override; its declared ones keep their count', () => {
    const patch = patchOf([node('q', 'quad'), node('x', 'follower'), node('y', 'follower'), node('z', 'follower', { stereo: true })], [wire('q.out', 'x.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('x')).toEqual({ channels: 4, inputs: [4], outputs: [4, 1] })
    expect(counts.get('y')).toEqual({ channels: 1, inputs: [1], outputs: [1, 1] })
    expect(counts.get('z')).toEqual({ channels: 2, inputs: [2], outputs: [2, 1] })
  })

  it('Track in follows its override, as before; a layout node with every port declared widens nothing under it', () => {
    const patch = patchOf([node('in', 'trackIn'), node('wide', 'trackIn', { stereo: true }), node('p', 'pan', { stereo: true }), node('s', 'monoSum', { stereo: true })], [])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('in')?.outputs).toEqual([1])
    expect(counts.get('wide')?.outputs).toEqual([2])
    expect([counts.get('p')?.inputs, counts.get('p')?.outputs]).toEqual([[1], [2]])
    expect([counts.get('s')?.inputs, counts.get('s')?.outputs]).toEqual([[2], [1]])
  })

  it('carries a count down a chain, and an input that hears several sources hears the widest', () => {
    const patch = patchOf(
      [node('p', 'pan'), node('q', 'quad'), node('f', 'filter'), node('g', 'gain'), node('d', 'delay')],
      [wire('p.out', 'f.in'), wire('f.out', 'g.in'), wire('g.out', 'd.in'), wire('q.out', 'd.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect([counts.get('f')?.channels, counts.get('g')?.channels, counts.get('d')?.channels]).toEqual([2, 2, 4])
  })

  it('caps N at 16', () => {
    const patch = patchOf([node('w', 'wide16'), node('f', 'filter')], [wire('w.out', 'f.in')])
    expect(channelCounts(patch, definitions).get('f')?.channels).toBe(16)
  })

  it('a wire whose width an end fixes delivers that: the voice→shared boundary is one channel until I3a step 4', () => {
    const patch = patchOf([node('q', 'quad'), node('f', 'filter'), node('d', 'delay')], [wire('q.out', 'f.in'), wire('f.out', 'd.in')])
    const counts = channelCounts(patch, definitions, { wire: (connection) => (connection.to.node === 'd' ? 1 : undefined) })
    expect([counts.get('f')?.channels, counts.get('d')?.channels]).toEqual([4, 1])
  })

  it('leaves out a node of an unknown type, and counts a source not yet worked out in a cyclic patch as one channel', () => {
    const patch = patchOf([node('q', 'quad'), node('m', 'module'), node('f', 'filter'), node('g', 'gain')], [wire('q.out', 'f.in'), wire('f.out', 'g.in'), wire('g.out', 'f.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.has('m')).toBe(false)
    expect(counts.get('f')?.channels).toBe(4) // in patch order: the quad first, then the filter, which hears it
    expect(counts.get('g')?.channels).toBe(4)
  })
})
