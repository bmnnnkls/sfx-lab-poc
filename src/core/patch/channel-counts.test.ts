import { describe, expect, it } from 'vitest'
import { type NodeDefinition, type PortSpec, findNodeDefinition } from '../dsp'
import { channelCounts, channelOverride, playedChannels } from './channel-counts'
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
  it('is the node’s `channels`, and auto (undefined) where it has none', () => {
    expect(channelOverride({ channels: 2 })).toBe(2)
    expect(channelOverride({ channels: 1 })).toBe(1)
    expect(channelOverride({})).toBeUndefined()
  })

  it('fixes a lift node’s count: 1 runs it mono under a stereo input, 4 widens a mono one', () => {
    const patch = patchOf([node('p', 'pan'), node('o', 'oscillator'), node('f', 'filter', { channels: 1 }), node('g', 'gain', { channels: 4 })], [wire('p.out', 'f.in'), wire('o.out', 'g.in')])
    const counts = channelCounts(patch, definitions)
    // The filter's one input (its one-channel `cutoff` went in I3b step 5); the gain's `cv` keeps its declared one channel.
    expect(counts.get('f')).toEqual({ channels: 1, inputs: [1], outputs: [1] })
    expect(counts.get('g')).toEqual({ channels: 4, inputs: [4, 1], outputs: [4] })
  })

  it('is held to a whole count from 1 to 16: rounded, floored at 1, capped at 16; one that is not finite is auto', () => {
    const at = (channels: number, source = 'p'): number | undefined =>
      channelCounts(patchOf([node('p', 'pan'), node('o', 'oscillator'), node('f', 'filter', { channels })], [wire(`${source}.out`, 'f.in')]), definitions).get('f')?.channels
    expect([at(2.4), at(2.5), at(3.6)]).toEqual([2, 3, 4])
    expect([at(0), at(-3), at(0.4)]).toEqual([1, 1, 1])
    expect([at(17), at(1000)]).toEqual([16, 16])
    // Auto: what reaches it, the pan's two channels or the oscillator's one.
    expect([at(Number.NaN), at(Number.POSITIVE_INFINITY), at(Number.NEGATIVE_INFINITY)]).toEqual([2, 2, 2])
    expect(at(Number.NaN, 'o')).toBe(1)
  })
})

describe('channel counts', () => {
  it('a source makes what its definition says: one for the mono sources, a declared count for the others', () => {
    const counts = channelCounts(patchOf([node('o', 'oscillator'), node('q', 'quad'), node('p', 'pan')], []), definitions)
    expect(counts.get('o')).toEqual({ channels: 1, inputs: [1, 1, 1], outputs: [1] }) // its `pm`, `fm` and `sync` (I5 step 5)
    expect(counts.get('q')?.outputs).toEqual([4])
    expect(counts.get('p')).toEqual({ channels: 1, inputs: [1], outputs: [2] }) // Pan declares both its ports
  })

  it('a lift node makes the widest of what reaches the inputs that follow it; a declared port keeps its count', () => {
    const patch = patchOf(
      [node('q', 'quad'), node('o', 'oscillator'), node('l', 'lfo'), node('f', 'filter'), node('g', 'gain'), node('d', 'delay')],
      [wire('q.out', 'f.in'), wire('o.out', 'f.in'), wire('f.out', 'g.in'), wire('l.out', 'g.cv'), wire('g.out', 'd.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect(counts.get('f')).toEqual({ channels: 4, inputs: [4], outputs: [4] })
    expect(counts.get('g')).toEqual({ channels: 4, inputs: [4, 1], outputs: [4] })
    expect(counts.get('d')).toEqual({ channels: 4, inputs: [4], outputs: [4] })
  })

  it('a lift node that nothing wide reaches stays one channel; `channels: 2` on it is an override of 2', () => {
    const patch = patchOf([node('o', 'oscillator'), node('f', 'filter'), node('g', 'gain', { channels: 2 }), node('d', 'delay')], [wire('o.out', 'f.in'), wire('o.out', 'g.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('f')?.channels).toBe(1)
    expect(counts.get('g')).toEqual({ channels: 2, inputs: [2, 1], outputs: [2] })
    expect(counts.get('d')).toEqual({ channels: 1, inputs: [1], outputs: [1] }) // nothing wired
  })

  it('the override fixes a lift node’s count under a wider input too', () => {
    const patch = patchOf([node('q', 'quad'), node('f', 'filter', { channels: 2 }), node('g', 'gain', { channels: 2 })], [wire('q.out', 'f.in'), wire('q.out', 'g.in')])
    expect(channelCounts(patch, definitions).get('f')?.inputs).toEqual([2])
    // A declared one-channel port (the gain's `cv`) keeps its count.
    expect(channelCounts(patch, definitions).get('g')?.inputs).toEqual([2, 1])
  })

  it('a mono node is one channel whatever reaches it, and under an override too', () => {
    const patch = patchOf([node('q', 'quad'), node('v', 'level', { channels: 2 }), node('a', 'abs')], [wire('q.out', 'v.in'), wire('q.out', 'a.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('v')).toEqual({ channels: 1, inputs: [1], outputs: [1] })
    expect(counts.get('a')).toEqual({ channels: 1, inputs: [1], outputs: [1] })
  })

  it('a layout node’s undeclared ports follow its input, or its override; its declared ones keep their count', () => {
    const patch = patchOf([node('q', 'quad'), node('x', 'follower'), node('y', 'follower'), node('z', 'follower', { channels: 2 })], [wire('q.out', 'x.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('x')).toEqual({ channels: 4, inputs: [4], outputs: [4, 1] })
    expect(counts.get('y')).toEqual({ channels: 1, inputs: [1], outputs: [1, 1] })
    expect(counts.get('z')).toEqual({ channels: 2, inputs: [2], outputs: [2, 1] })
  })

  it('Track in follows its override, as before; a layout node with every port declared widens nothing under it', () => {
    const patch = patchOf([node('in', 'trackIn'), node('wide', 'trackIn', { channels: 2 }), node('w', 'width', { channels: 4 }), node('p', 'pingPong', { channels: 1 })], [])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('in')?.outputs).toEqual([1])
    expect(counts.get('wide')?.outputs).toEqual([2])
    expect([counts.get('w')?.inputs, counts.get('w')?.outputs]).toEqual([[2], [2]])
    expect([counts.get('p')?.inputs, counts.get('p')?.outputs]).toEqual([[2], [2]])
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

  it("gives a Track in on auto what the graph's owner hands it, a fixed one its override, and one channel when it is handed none (I3a step 4)", () => {
    const chain = (extra: Partial<PatchNode> = {}) =>
      patchOf([node('in', 'trackIn', extra), node('f', 'filter'), node('out', 'trackOut')], [wire('in.out', 'f.in'), wire('f.out', 'out.in')])
    const widths = (patch: Patch, input?: number) => {
      const counts = channelCounts(patch, definitions, input === undefined ? undefined : { input })
      return [counts.get('in')?.outputs[0], counts.get('f')?.channels]
    }
    expect(widths(chain())).toEqual([1, 1])
    expect(widths(chain(), 1)).toEqual([1, 1])
    expect(widths(chain(), 2)).toEqual([2, 2])
    expect(widths(chain(), 4)).toEqual([4, 4])
    expect(widths(chain({ channels: 1 }), 2)).toEqual([1, 1])
    expect(widths(chain({ channels: 2 }), 1)).toEqual([2, 2])
    // Held to a whole count from 1 to 16, as an override is; what is not a finite number is one.
    for (const [input, expected] of [[0, 1], [-3, 1], [2.4, 2], [40, 16], [Number.NaN, 1], [Number.POSITIVE_INFINITY, 1]] as const) {
      expect(widths(chain(), input), String(input)).toEqual([expected, expected])
    }
    // Nothing else of the graph hears the owner: a source keeps what its definition makes.
    expect(channelCounts(patchOf([node('o', 'oscillator'), node('f', 'filter')], [wire('o.out', 'f.in')]), definitions, { input: 2 }).get('f')?.channels).toBe(1)
  })

  it("lets a wire across an instrument's voice→shared boundary carry its source's channels: nothing fixes it (I3a step 4)", () => {
    const patch = patchOf(
      [node('n', 'note'), node('o', 'oscillator'), node('p', 'pan'), node('d', 'delay'), node('out', 'output')],
      [wire('n.pitch', 'o.param:pitch'), wire('o.out', 'p.in'), wire('p.out', 'd.in'), wire('d.out', 'out.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect([counts.get('d')?.channels, counts.get('out')?.inputs[0]]).toEqual([2, 2])
  })

  it('leaves out a node of an unknown type, and counts a source not yet worked out in a cyclic patch as one channel', () => {
    const patch = patchOf([node('q', 'quad'), node('m', 'module'), node('f', 'filter'), node('g', 'gain')], [wire('q.out', 'f.in'), wire('f.out', 'g.in'), wire('g.out', 'f.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.has('m')).toBe(false)
    expect(counts.get('f')?.channels).toBe(4) // in patch order: the quad first, then the filter, which hears it
    expect(counts.get('g')?.channels).toBe(4)
  })
})

describe('the nodes of I3a step 5', () => {
  it('Pan takes what reaches it, one channel or two, and gives two', () => {
    const patch = patchOf([node('m', 'noise'), node('s', 'trackIn', { channels: 2 }), node('a', 'pan'), node('b', 'pan')], [wire('m.out', 'a.in'), wire('s.out', 'b.in')])
    const counts = channelCounts(patch, definitions)
    expect(counts.get('a')).toEqual({ channels: 1, inputs: [1], outputs: [2] })
    expect(counts.get('b')).toEqual({ channels: 2, inputs: [2], outputs: [2] })
  })

  it('Downmix takes what reaches it and gives its Layout setting’s channels, whatever reaches it', () => {
    const patch = patchOf(
      [node('q', 'quad'), node('m', 'noise'), node('d1', 'downmix'), node('d2', 'downmix', { params: { layout: 1 } }), node('d3', 'downmix', { params: { layout: 1 } }), node('d4', 'downmix', { params: { layout: 7 } })],
      [wire('q.out', 'd1.in'), wire('q.out', 'd2.in'), wire('m.out', 'd3.in'), wire('q.out', 'd4.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect(counts.get('d1')).toEqual({ channels: 4, inputs: [4], outputs: [1] })
    expect(counts.get('d2')).toEqual({ channels: 4, inputs: [4], outputs: [2] })
    expect(counts.get('d3')).toEqual({ channels: 1, inputs: [1], outputs: [2] })
    // A setting past the list is held to its last layout, stereo.
    expect(counts.get('d4')?.outputs).toEqual([2])
    // It takes no channel override: one in a graph built in code changes nothing.
    const fixed = channelCounts(patchOf([node('q', 'quad'), node('d', 'downmix', { channels: 1 })], [wire('q.out', 'd.in')]), definitions)
    expect(fixed.get('d')).toEqual({ channels: 4, inputs: [4], outputs: [1] })
  })

  it('the sampler plays two channels for a stereo file, one for any other (a file of more is kept as their average), without a sample, with one the project doesn’t list, or as an override says', () => {
    const samples = new Map([['mono', { channels: 1 }], ['stereo', { channels: 2 }], ['six', { channels: 6 }]])
    const patch = patchOf(
      [
        node('none', 'sampler'),
        node('m', 'sampler', { sampleId: 'mono' }),
        node('s', 'sampler', { sampleId: 'stereo' }),
        node('x', 'sampler', { sampleId: 'six' }),
        node('u', 'sampler', { sampleId: 'unlisted' }),
        node('o', 'sampler', { sampleId: 'stereo', channels: 1 }),
        node('f', 'filter'),
      ],
      [wire('s.out', 'f.in')],
    )
    const counts = channelCounts(patch, definitions, undefined, samples)
    expect(['none', 'm', 's', 'x', 'u', 'o', 'f'].map((id) => counts.get(id)?.outputs[0])).toEqual([1, 1, 2, 1, 1, 1, 2])
    expect(counts.get('s')?.inputs).toEqual([1])
    // Without the project's samples, every sampler plays one channel.
    expect(channelCounts(patch, definitions).get('s')?.outputs).toEqual([1])
    expect([playedChannels(undefined), playedChannels('stereo', samples), playedChannels('six', samples), playedChannels('stereo', new Map([['stereo', { channels: 0 }]]))]).toEqual([1, 2, 1, 1])
  })

  it('the compressor and Reverb follow what reaches them; the compressor’s GR stays one channel', () => {
    const patch = patchOf(
      [node('s', 'trackIn', { channels: 2 }), node('m', 'noise'), node('c', 'compressor'), node('k', 'compressor'), node('v', 'reverb')],
      [wire('s.out', 'c.in'), wire('m.out', 'k.in'), wire('s.out', 'k.sidechain'), wire('s.out', 'v.in')],
    )
    const counts = channelCounts(patch, definitions)
    expect(counts.get('c')).toEqual({ channels: 2, inputs: [2, 2], outputs: [2, 1] })
    // A stereo sidechain makes the node two channels wide: its mono input is heard in both.
    expect(counts.get('k')).toEqual({ channels: 2, inputs: [2, 2], outputs: [2, 1] })
    expect(counts.get('v')).toEqual({ channels: 2, inputs: [2], outputs: [2] })
  })
})
