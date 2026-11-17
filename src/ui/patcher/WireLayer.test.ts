import { type NodeShape, type Patch, addNode, createNode, describeNode, drawWire, wireWidths, withRouteDepth } from '@core'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WireLayer, carriesClass } from './WireLayer'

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

/* A wire takes its colour from what its source carries (ADR-0003 "Meaning"): one class per token, and the meaning on the group. */
describe('wires by what they carry', () => {
  const patch = ['note', 'oscillator', 'lfo', 'filter', 'control', 'trackOut'].reduce(
    (current, type, index) => addNode(current, { ...createNode(type, index * 200, 0), id: type }),
    { nodes: [], connections: [] } as Patch,
  )
  const wire = (from: [string, string], to: [string, string]) => drawWire(patch, { node: from[0], port: from[1] }, { node: to[0], port: to[1] })
  // The class names are the module's, hashed; the group's own class is the one that names a token.
  const group = (html: string) => {
    const [, classes, carries] = html.match(/<g class="([^"]*)" data-carries="([^"]*)"/) ?? []
    return [classes?.match(/carries\w+?(?=_[0-9a-f]{6}|$)/)?.[0]?.replace(/^_/, ''), carries]
  }
  const draw = (drawn: Patch) =>
    renderToStaticMarkup(createElement(WireLayer, { patch: drawn, shapes: new Map(drawn.nodes.map((node) => [node.id, describeNode(node)!])), pending: null, onDisconnect: () => undefined }))

  it('pitch, gate, audio and a plain value each take their own colour', () => {
    expect(group(draw(wire(['note', 'pitch'], ['oscillator', 'param:pitch'])))).toEqual(['carriesPitch', 'pitch'])
    expect(group(draw(wire(['note', 'gate'], ['filter', 'in'])))).toEqual(['carriesGate', 'gate'])
    expect(group(draw(wire(['oscillator', 'out'], ['filter', 'in'])))).toEqual(['carriesAudio', 'audio'])
    expect(group(draw(wire(['note', 'velocity'], ['filter', 'in'])))).toEqual(['carriesMod', 'unipolar'])
    expect(group(draw(wire(['note', 'frequency'], ['filter', 'in'])))).toEqual(['carriesControl', 'value'])
  })

  it('a modulator’s wire is the modulation colour, a route too', () => {
    expect(group(draw(wire(['lfo', 'out'], ['filter', 'param:cutoff'])))?.[0]).toBe('carriesMod')
  })

  it('every meaning has a class of its own token, and a stream of notes is notes whatever the port declares', () => {
    const named = (meaning: Parameters<typeof carriesClass>[0], notes = false) => carriesClass(meaning, notes).replace(/^_|_[0-9a-f]{6}$/g, '')
    expect(['audio', 'pitch', 'gate', 'trigger', 'bipolar', 'unipolar', 'phase', 'value'].map((meaning) => named(meaning as never))).toEqual([
      'carriesAudio', 'carriesPitch', 'carriesGate', 'carriesGate', 'carriesMod', 'carriesMod', 'carriesMod', 'carriesControl',
    ])
    expect(named('audio', true)).toBe('carriesNotes')
    expect(named(undefined)).toBe('')
  })
})
