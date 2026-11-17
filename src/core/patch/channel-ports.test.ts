import { describe, expect, it } from 'vitest'
import { canConnect, connect, createDefaultFxGraph, describeNode, noteGraphFrom } from '.'

/*
 * What the patcher knows of a card's ports by channel count (ADR-0006 rules 3 and 6, I3a step 3): any width connects to any
 * width (a mono output is heard in every channel of a wider input, a wider one downmixed by the table into a narrower), a card's
 * ports show the channels its definition or its override gives them, and only the nodes that leave a port to follow it take an
 * override. The wire marks themselves are `wire-widths.test.ts`.
 */

const graph = noteGraphFrom(
  [
    { id: 'in', type: 'trackIn' },
    { id: 'pan', type: 'pan' },
    { id: 'width', type: 'width' },
    { id: 'sum', type: 'downmix' },
    { id: 'filter', type: 'filter' },
    { id: 'out', type: 'trackOut' },
    { id: 'osc', type: 'oscillator' },
  ],
  [],
)
const ref = (node: string, port: string) => ({ node, port })
/** A pan beside a note node: no wire joins the two kinds. */
const notes = noteGraphFrom([{ id: 'pan', type: 'pan' }, { id: 't', type: 'transpose' }], [])

describe('ports by channel count', () => {
  it('a mono output may feed a two-channel input (it is heard in both channels)', () => {
    expect(canConnect(graph, ref('in', 'out'), ref('width', 'in'))).toBe(true)
    expect(canConnect(graph, ref('in', 'out'), ref('out', 'in'))).toBe(true)
  })

  it('a two-channel output feeds a mono input or socket too (the table downmixes it, ADR-0006 rule 3), and is wired by `connect`', () => {
    expect(canConnect(graph, ref('pan', 'out'), ref('filter', 'in'))).toBe(true)
    // A mono node's input, the oscillator's `fm` (this was the filter's one-channel `cutoff` input until I3b step 5).
    expect(canConnect(graph, ref('width', 'out'), ref('osc', 'fm'))).toBe(true)
    expect(canConnect(graph, ref('width', 'out'), ref('filter', 'param:resonance'))).toBe(true)
    expect(canConnect(graph, ref('width', 'out'), ref('sum', 'in'))).toBe(true)
    expect(canConnect(graph, ref('sum', 'out'), ref('filter', 'in'))).toBe(true)
    const wired = connect(graph, ref('pan', 'out'), ref('filter', 'in'))
    expect(wired.connections.map((c) => `${c.from.node}.${c.from.port}>${c.to.node}.${c.to.port}`)).toEqual(['pan.out>filter.in'])
  })

  it('two channels feed two channels; sound still never meets notes', () => {
    expect(canConnect(graph, ref('pan', 'out'), ref('width', 'in'))).toBe(true)
    expect(canConnect(graph, ref('width', 'out'), ref('out', 'in'))).toBe(true)
    expect(canConnect(notes, ref('pan', 'out'), ref('t', 'in'))).toBe(false)
  })

  it('the default insert graph is a mono signal wired into Track out, which the editor shows at the default layout, stereo', () => {
    const fx = createDefaultFxGraph()
    const channels = fx.nodes.map((node) => describeNode(node)).map((shape) => [shape?.inputs[0]?.channels, shape?.outputs[0]?.channels])
    expect(channels).toEqual([[undefined, undefined], [2, undefined]])
    expect(fx.connections).toHaveLength(1)
  })

  it('the starts of the other graphs are shown at the default layout, stereo, too, with no channel override offered', () => {
    for (const type of ['returnIn', 'groupIn', 'masterIn']) {
      const shape = describeNode({ id: 'x', type, x: 0, y: 0, params: {} })
      expect(shape?.outputs[0]?.channels, type).toBe(2)
      expect(shape?.hasChannelOverride, type).toBeUndefined()
    }
  })

  it('only the nodes that leave a port to follow it take a channel override, and they say so', () => {
    const capable = (type: string) => describeNode({ id: 'x', type, x: 0, y: 0, params: {} })?.hasChannelOverride === true
    expect(['filter', 'gain', 'delay', 'trackIn', 'reverb', 'compressor', 'sampler'].every(capable)).toBe(true)
    // The converters take none (Pan and Downmix), nor graph ends, sinks and the nodes that declare every port.
    expect(['oscillator', 'lfo', 'width', 'pingPong', 'trackOut', 'output', 'downmix', 'pan'].some(capable)).toBe(false)
  })

  it('Downmix shows its Layout setting as its output’s width, and ignores an override, as the plan does', () => {
    const at = (params: Record<string, number>, channels?: number) =>
      describeNode({ id: 'd', type: 'downmix', x: 0, y: 0, params, ...(channels === undefined ? {} : { channels }) })!
    expect(at({}).outputs[0]?.channels).toBeUndefined()
    expect(at({ layout: 1 }).outputs[0]?.channels).toBe(2)
    expect(at({ layout: 1 }, 4)).toBe(at({ layout: 1 }))
    expect(at({}).inputs[0]?.channels).toBeUndefined()
  })

  it('a node fixed at 2 has two-channel ports where they follow it and keeps its modulation port one channel', () => {
    const shape = describeNode({ id: 'x', type: 'gain', x: 0, y: 0, params: {}, channels: 2 })!
    // Parameter sockets are one-channel controls whatever the node does; the node's own ports are what lift.
    expect(shape.inputs.filter((port) => port.param === undefined).map((port) => port.channels ?? 1)).toEqual([2, 1])
    expect(shape.inputs.filter((port) => port.param !== undefined).every((port) => port.kind === 'control' && port.channels === undefined)).toBe(true)
    expect(shape.outputs.map((port) => port.channels ?? 1)).toEqual([2])
    // Cached by type and count: auto and 1 are one channel, 4 is four; an override on a node it doesn't apply to changes nothing.
    expect(describeNode({ id: 'y', type: 'gain', x: 0, y: 0, params: {}, channels: 2 })).toBe(shape)
    expect(describeNode({ id: 'x', type: 'gain', x: 0, y: 0, params: {}, channels: 4 })!.outputs[0]?.channels).toBe(4)
    expect(describeNode({ id: 'x', type: 'gain', x: 0, y: 0, params: {}, channels: 1 })!.outputs[0]?.channels).toBeUndefined()
    expect(describeNode({ id: 'x', type: 'width', x: 0, y: 0, params: {}, channels: 1 })).toBe(describeNode({ id: 'x', type: 'width', x: 0, y: 0, params: {} }))
  })
})
