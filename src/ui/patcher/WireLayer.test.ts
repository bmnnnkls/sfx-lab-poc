import { type NodeShape, type Patch, addNode, createNode, describeNode, drawWire, wireWidths, withRouteDepth } from '@core'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WireLayer } from './WireLayer'

/* A route is drawn dashed in the modulation colour with its depth at the socket; a binding is drawn as before. */

const graph = ['lfo', 'control', 'filter'].reduce(
  (patch, type, index) => addNode(patch, { ...createNode(type, index * 200, 0), id: type === 'control' ? 'knob' : type }),
  { nodes: [], connections: [] } as Patch,
)
const shapes = new Map<string, NodeShape>(graph.nodes.map((node) => [node.id, describeNode(node)!]))
// Every socket of the filter shows, as with the Sockets toggle on.
const render = (patch: Patch): string => renderToStaticMarkup(createElement(WireLayer, { patch, shapes, pending: null, onDisconnect: () => undefined }))
const paths = (html: string) => html.match(/<path[^>]*>/g) ?? []

describe('wires in the layer', () => {
  const routed = drawWire(graph, { node: 'lfo', port: 'out' }, { node: 'filter', port: 'param:cutoff' })
  const withKnob = drawWire(routed, { node: 'knob', port: 'out' }, { node: 'filter', port: 'param:resonance' })

  it('a route has the route class, says so, and carries its depth at the socket', () => {
    const html = render(routed)
    const [drawn, hit] = paths(html)
    expect(drawn).toContain('routeWire')
    expect(hit).toContain('data-role="route"')
    expect(html).toMatch(new RegExp(`<text[^>]*data-testid="depth-${routed.connections[0]!.id}"[^>]*>\\+50%</text>`))
  })

  it('the tag follows the depth, with its sign', () => {
    const html = render(withRouteDepth(routed, routed.connections[0]!.id, -0.3))
    expect(html).toContain('−30%')
  })

  it('a wire from a control is a binding: the control class, no route class, no tag', () => {
    const html = render(withKnob)
    const [, , binding, hit] = paths(html)
    expect(binding).toContain('controlWire')
    expect(binding).not.toContain('routeWire')
    expect(hit).toContain('data-role="binding"')
    expect(html.match(/<text/g)).toHaveLength(1)
  })
})

/* A sound wire is drawn by the channels the patch's counts give it, and a downmix is marked where it ends. */
describe('wires by width', () => {
  const sound = ['oscillator', 'pan', 'filter', 'trackOut'].reduce(
    (patch, type, index) => addNode(patch, { ...createNode(type, index * 200, 0), id: type }),
    { nodes: [], connections: [] } as Patch,
  )
  const wired = drawWire(drawWire(drawWire(sound, { node: 'oscillator', port: 'out' }, { node: 'pan', port: 'in' }), { node: 'pan', port: 'out' }, { node: 'filter', port: 'in' }), { node: 'filter', port: 'out' }, { node: 'trackOut', port: 'in' })
  const soundShapes = new Map<string, NodeShape>(wired.nodes.map((node) => [node.id, describeNode(node)!]))
  const draw = (patch: Patch, widths?: ReturnType<typeof wireWidths>) =>
    renderToStaticMarkup(createElement(WireLayer, { patch, shapes: soundShapes, widths, pending: null, onDisconnect: () => undefined }))
  const intoEnd = wired.connections[2]

  it('draws a wire from an auto node carrying two channels wide, which its shape alone says is one', () => {
    expect(describeNode(wired.nodes.find((node) => node.id === 'filter')!)?.outputs[0]?.channels).toBeUndefined()
    const html = draw(wired, wireWidths(wired, [], { input: 1, output: 2 }))
    // The oscillator's wire is thin; the Pan's, and the filter's after it, are wide.
    const drawn = paths(html).filter((path) => !path.includes('wireHit'))
    expect(drawn.map((path) => path.includes('wideWire'))).toEqual([false, true, true])
  })

  it('without widths it keeps the old rule, the output’s declared count', () => {
    expect(draw(wired).match(/wideWire/g)).toHaveLength(1)
  })

  it('marks a downmix at the input it reaches, with the channels in its tooltip, and nowhere else', () => {
    const html = draw(wired, wireWidths(wired, [], { input: 1, output: 1 }))
    expect(html.match(/data-testid="downmix-/g)).toHaveLength(1)
    expect(html).toContain(`data-testid="downmix-${intoEnd!.id}"`)
    expect(html).toContain('Downmixed: 2 channels into 1')
    expect(draw(wired, wireWidths(wired, [], { input: 1, output: 2 }))).not.toContain('downmix-')
  })
})
