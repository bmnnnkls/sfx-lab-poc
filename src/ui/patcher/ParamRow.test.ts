import { type ModuleDefinition, type NodeDomain, type NodeShape, type Patch, addNode, createNode, describeNode, drawWire, routesIgnoredInNotes, setWireRole, wiringDomain } from '@core'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetDisplayUnits, setPhaseUnit } from '../shared/display-units'
import { ParamRow, type WireActions } from './ParamRow'
import { rowsOf } from './property-rows'
import { wireRowsOf } from './route-rows'
import { drivenParams } from './visible-shape'

/* The property editor's row of a parameter with wires into its socket: the knob stays, each wire is listed with its role, depth and polarity. */

const graph = ['lfo', 'control', 'filter', 'oscillator', 'hzToMidi'].reduce(
  (patch, type) => addNode(patch, { ...createNode(type, 0, 0), id: { control: 'knob', oscillator: 'osc', hzToMidi: 'pitch' }[type] ?? type }),
  { nodes: [], connections: [] } as Patch,
)
const node = (patch: Patch, id: string) => patch.nodes.find((candidate) => candidate.id === id)!
const lfo = { node: 'lfo', port: 'out' }

const actions = (): WireActions => ({ onRoute: vi.fn(), onDepth: vi.fn(), onPolarity: vi.fn(), onRemove: vi.fn() })

/** The row of a parameter as the property editor builds it, drawn to markup. */
const render = (patch: Patch, nodeId: string, paramId: string, domain?: NodeDomain, routesIgnoredInNotes = false): string => {
  const target = node(patch, nodeId)
  const shape: NodeShape = describeNode(target)!
  const titles = (id: string) => (id === 'lfo' ? 'LFO' : id)
  const driven = drivenParams(nodeId, shape, patch, titles)
  const row = rowsOf(target, shape, driven, wireRowsOf(nodeId, shape, patch, [], domain, titles, routesIgnoredInNotes)).find((candidate) => candidate.spec.id === paramId)!
  return renderToStaticMarkup(createElement(ParamRow, { row, onChange: () => undefined, onCreateControl: () => undefined, onUnwire: () => undefined, onWire: actions() }))
}

describe('the row of a routed parameter', () => {
  const routed = drawWire(graph, lfo, { node: 'filter', port: 'param:cutoff' })

  it('keeps its knob and its field enabled, and says nothing is driving it', () => {
    const html = render(routed, 'filter', 'cutoff')
    expect(html).toContain('data-driven="false"')
    expect(html).not.toContain('Driven by')
    expect(html).not.toMatch(/<input[^>]*aria-label="Cutoff value"[^>]*disabled/)
    expect(html).not.toMatch(/<input[^>]*aria-label="Cutoff"[^>]*disabled/)
    expect(html).toContain('aria-label="Reset Cutoff"')
  })

  it('lists the wire with its role as a checked toggle, its depth in octaves on a logarithmic parameter, and its polarity', () => {
    const html = render(routed, 'filter', 'cutoff')
    expect(html).toContain('aria-label="Wires into Cutoff"')
    expect(html).toContain('data-wire-role="route"')
    expect(html).toMatch(/<input[^>]*checked=""[^>]*aria-label="Route from LFO Out ± into Cutoff"|<input[^>]*aria-label="Route from LFO Out ± into Cutoff"[^>]*checked=""/)
    // The travel of 20 Hz to 20 kHz is log2(1000) = 9.966 octaves, and the route is drawn at half of it.
    expect(html).toMatch(/aria-label="Depth of LFO Out ± on Cutoff"[^>]*value="4\.98289"/)
    expect(html).toContain('>oct<')
    expect(html).toMatch(/<select[^>]*aria-label="Polarity of LFO Out ± on Cutoff"/)
    expect(html).toContain('Auto (bipolar)')
  })

  it('shows the depth in the parameter\'s unit on a linear scale, and in percent where it has none', () => {
    const detune = render(drawWire(graph, lfo, { node: 'osc', port: 'param:detune' }), 'osc', 'detune')
    expect(detune).toMatch(/aria-label="Depth of LFO Out ± on Detune"[^>]*value="1200"/)
    expect(detune).toContain('>ct<')
    const keyTrack = render(drawWire(graph, lfo, { node: 'filter', port: 'param:keyTrack' }), 'filter', 'keyTrack')
    expect(keyTrack).toMatch(/aria-label="Depth of LFO Out ± on (Key track|Keytrack|Key Track)[^"]*"[^>]*value="50"/i)
    expect(keyTrack).toContain('>%<')
  })

  it('warns on a route from a pitch, in words, and lets it be', () => {
    const fromPitch = drawWire(graph, { node: 'pitch', port: 'out' }, { node: 'filter', port: 'param:cutoff' })
    expect(fromPitch.connections[0]).toMatchObject({ role: 'route' })
    const html = render(fromPitch, 'filter', 'cutoff')
    expect(html).toMatch(/<span[^>]*role="note"[^>]*>Pitch source: added raw<\/span>/)
    expect(html).toContain('key tracking')
    expect(html).toContain('aria-label="Depth of pitch on Cutoff"')
    expect(render(routed, 'filter', 'cutoff')).not.toContain('Pitch source')
    // Bound, the pitch sets the value as any binding does: there is nothing to warn of.
    expect(render(setWireRole(fromPitch, fromPitch.connections[0]!.id, 'binding'), 'filter', 'cutoff')).not.toContain('Pitch source')
  })

  it('a route where the graph takes none (a note graph\'s, a note module\'s) says it is not applied, offers no depth, and can be made a binding or removed', () => {
    const html = render(routed, 'filter', 'cutoff', 'notes')
    expect(html).toMatch(/<span[^>]*role="note"[^>]*data-tooltip="The parameters of a note graph and of a note module are set, not modulated: make this route a binding, or remove it."[^>]*>Not applied here: no routes in this graph<\/span>/)
    expect(html).not.toContain('Ignored where')
    // Inside a module of controls and math only that a note node has made a note module, it says the same.
    expect(render(routed, 'filter', 'cutoff', 'notes', true)).toContain('Not applied here: no routes in this graph')
    expect(html).not.toContain('aria-label="Depth of')
    expect(html).not.toContain('aria-label="Polarity of')
    const toggle = /<input[^>]*aria-label="Route from LFO Out ± into Cutoff"[^>]*>/.exec(html)?.[0] ?? ''
    expect(toggle).toContain('checked=""')
    expect(toggle).not.toContain('disabled')
    expect(html).toContain('aria-label="Remove wire from LFO Out ± into Cutoff"')
  })

  it('a route inside a module of controls and math only keeps its depth and polarity, and says a note graph ignores it', () => {
    const html = render(routed, 'filter', 'cutoff', 'audio', true)
    expect(html).toMatch(/<span[^>]*role="note"[^>]*data-tooltip="[^"]+"[^>]*>Ignored where this module is used in a note graph<\/span>/)
    expect(html).toMatch(/aria-label="Depth of LFO Out ± on Cutoff"[^>]*value="4\.98289"/)
    expect(html).toMatch(/<select[^>]*aria-label="Polarity of LFO Out ± on Cutoff"/)
    expect(html).not.toContain('Not applied here')
    // Not in a track's, a group's or the master's graph, nor in a module of sound.
    expect(render(routed, 'filter', 'cutoff')).not.toContain('Ignored where')
    expect(render(routed, 'filter', 'cutoff', 'audio')).not.toContain('Ignored where')
    // Nor on a binding, which sets the value in a note graph as anywhere.
    expect(render(setWireRole(routed, routed.connections[0]!.id, 'binding'), 'filter', 'cutoff', 'audio', true)).not.toContain('Ignored where')
  })

  it('a route in a module of controls and math only says it is not applied once a note node makes the module a note module', () => {
    const inside = drawWire(['multiply', 'smooth'].reduce((patch, type) => addNode(patch, { ...createNode(type, 0, 0), id: type }), { nodes: [], connections: [] } as Patch), { node: 'multiply', port: 'out' }, { node: 'smooth', port: 'param:time' })
    const definition: ModuleDefinition = { id: 'math', name: 'Math', patch: inside, inputs: [], outputs: [], knobs: [] }
    const inModule = (patch: Patch) => render(patch, 'smooth', 'time', wiringDomain(patch, [definition], undefined, definition), routesIgnoredInNotes(patch, [definition], definition))
    expect(inside.connections[0]).toMatchObject({ role: 'route' })
    expect(inModule(inside)).toContain('Ignored where this module is used in a note graph')
    const withNote = inModule(addNode(inside, { ...createNode('transpose', 0, 0), id: 'transpose' }))
    expect(withNote).toContain('Not applied here: no routes in this graph')
    expect(withNote).not.toContain('Ignored where')
    expect(withNote).not.toContain('aria-label="Depth of')
  })

  it('selects the polarity the route names', () => {
    const named = { ...routed, connections: routed.connections.map((wire) => ({ ...wire, polarity: 'unipolar' as const })) }
    expect(render(named, 'filter', 'cutoff')).toMatch(/<option value="unipolar" selected="">Unipolar<\/option>/)
  })

  it('a route turned into a binding has no depth or polarity: it says it sets the value, and the row says by what', () => {
    const bound = setWireRole(routed, routed.connections[0]!.id, 'binding')
    const html = render(bound, 'filter', 'cutoff')
    expect(html).toContain('data-wire-role="binding"')
    expect(html).toContain('Sets the value')
    expect(html).not.toContain('aria-label="Depth of')
    expect(html).not.toContain('aria-label="Polarity of')
    expect(html).toContain('Driven by LFO')
  })

  it('a parameter with no wires, or a control\'s binding alone, has no list: its row is as it was', () => {
    expect(render(graph, 'filter', 'cutoff')).not.toContain('Wires into')
    const knobbed = drawWire(graph, { node: 'knob', port: 'out' }, { node: 'filter', port: 'param:cutoff' })
    const html = render(knobbed, 'filter', 'cutoff')
    expect(html).not.toContain('Wires into')
    expect(html).toContain('Driven by knob')
  })
})

describe('the row of a structural parameter', () => {
  it('a Reverb’s Spread (read when the node is built) commits its slider on release; Size, an ordinary parameter, on every move', () => {
    const patch = addNode({ nodes: [], connections: [] }, { ...createNode('reverb', 0, 0), id: 'verb' })
    expect(render(patch, 'verb', 'spread')).toMatch(/<input[^>]*type="range"[^>]*data-commit="release"/)
    expect(render(patch, 'verb', 'size')).not.toContain('data-commit')
  })
})

describe('the row of a phase', () => {
  afterEach(() => {
    setPhaseUnit('turns')
    resetDisplayUnits()
  })
  const phaseRow = () => render(addNode(graph, { ...createNode('lfo', 0, 0), id: 'wobble', params: { ...createNode('lfo', 0, 0).params, phase: 0.25 } }), 'wobble', 'phase')

  it('shows a quarter turn as 0.25, or as 90 in degrees, and offers the Phase unit either way', () => {
    setPhaseUnit('turns')
    expect(phaseRow()).toMatch(/aria-label="Phase value"[^>]*value="0\.25"|value="0\.25"[^>]*aria-label="Phase value"/)
    expect(phaseRow()).toContain('aria-label="Phase unit"')
    setPhaseUnit('degrees')
    expect(phaseRow()).toMatch(/aria-label="Phase value"[^>]*value="90"|value="90"[^>]*aria-label="Phase value"/)
    expect(phaseRow()).toContain('aria-label="Phase unit"')
  })
})
