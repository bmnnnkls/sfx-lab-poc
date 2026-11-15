import { type NodeShape, type Patch, addNode, createNode, describeNode, drawWire, withRouteDepth } from '@core'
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
