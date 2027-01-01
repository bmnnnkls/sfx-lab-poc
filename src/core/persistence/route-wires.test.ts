import { describe, expect, it } from 'vitest'
import { filterModule, moduleRoutedPatch, routedPatch } from '../examples'
import { type ModuleDefinition, type Patch, addNode, connect, createModuleUse, createNode, engineNoteGraph, flattenPatch, noteGraphFrom, resolveParams } from '../patch'
import { type InstrumentTrack, type Project, setTrackPatch } from '../project'
import { createDemoProject } from '../examples'
import { parseProject, serializeProject } from './project-file'

const parseOk = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

const demo = createDemoProject()
const track = demo.tracks[0] as InstrumentTrack
type RawPatch = { nodes: Array<Record<string, unknown>>; connections: Array<Record<string, unknown>> }

/** The demo's first track with a patch of an LFO, a filter and a multiply, and a note graph of a knob and a transpose. */
const base = (): Project => {
  const patch = ['lfo', 'filter', 'multiply', 'osc'].reduce((next: Patch, id) => addNode(next, { ...createNode(id === 'osc' ? 'oscillator' : id, 0, 0), id }), { nodes: [], connections: [] })
  const notes = addNode(noteGraphFrom([{ id: 'transpose', type: 'transpose' }], []), { ...createNode('control', 0, 0), id: 'knob' })
  return { ...setTrackPatch(demo, track.id, patch), tracks: [{ ...setTrackPatch(demo, track.id, patch).tracks[0]!, noteGraph: notes } as InstrumentTrack, ...demo.tracks.slice(1)] }
}

const wireOf = (from: string, port: string, to: string, into: string, more: Record<string, unknown> = {}) => ({ id: `${from}-${to}-${into}`, from: { node: from, port }, to: { node: to, port: into }, ...more })

/** The base project as JSON with first track's patch (and note graph) edited by `change`, parsed back. */
const loaded = (change: (patch: RawPatch, notes: RawPatch) => void) => {
  const raw = JSON.parse(serializeProject(base()))
  change(raw.project.tracks[0].patch, raw.project.tracks[0].noteGraph)
  const result = parseOk(JSON.stringify(raw))
  const track = result.project.tracks[0] as InstrumentTrack
  return { ...result, patch: track.patch, notes: track.noteGraph }
}
const cutoff = (more: Record<string, unknown>) => wireOf('lfo', 'out', 'filter', 'param:cutoff', more)

describe('routes in a saved project', () => {
  it('survive saving and loading, with their depth and polarity, in a track and inside a module', () => {
    const module = filterModule()
    const project: Project = { ...setTrackPatch(demo, track.id, moduleRoutedPatch(module)), modules: [module] }
    const result = parseOk(serializeProject(project))
    expect(result.warnings).toEqual([])
    expect(result.project).toEqual(project)
    const routes = (result.project.tracks[0] as InstrumentTrack).patch.connections.filter((c) => c.role === 'route')
    expect(routes.map((c) => [c.depth, c.polarity])).toEqual([[-0.5, 'unipolar']])
    expect(result.project.modules[0]!.patch.connections.map((c) => [c.role, c.depth, c.polarity])).toEqual([['route', 0.3, 'bipolar']])
  })

  it('survive in a patch of plain nodes, a binding next to them staying a binding', () => {
    const project = setTrackPatch(demo, track.id, routedPatch())
    const result = parseOk(serializeProject(project))
    expect(result.warnings).toEqual([])
    expect(result.project).toEqual(project)
  })
})

describe("the sanitizer's reading of a wire's fields", () => {
  it('keeps a well-formed route exactly', () => {
    const { patch, warnings } = loaded((raw) => raw.connections.push(cutoff({ role: 'route', depth: 0.25, polarity: 'bipolar' })))
    expect(warnings).toEqual([])
    expect(patch.connections).toEqual([cutoff({ role: 'route', depth: 0.25, polarity: 'bipolar' })])
  })

  it('drops a wire whose role is not "route", and does not make a binding of it', () => {
    for (const role of ['binding', 'Route', '', 7, null, true, { role: 'route' }]) {
      const { patch, warnings } = loaded((raw) => raw.connections.push(cutoff({ role })))
      expect(patch.connections, JSON.stringify(role)).toEqual([])
      expect(warnings.join(), JSON.stringify(role)).toMatch(/dropped 1 invalid connection/)
    }
  })

  it('clamps a depth to -1..1 and reads a missing or not finite one as 0', () => {
    const depthOf = (depth: unknown) => {
      const { patch } = loaded((raw) => raw.connections.push(cutoff(depth === undefined ? { role: 'route' } : { role: 'route', depth })))
      return patch.connections[0]?.depth
    }
    expect([depthOf(2), depthOf(-9), depthOf(0.5), depthOf(undefined), depthOf('0.5'), depthOf(null), depthOf({}), depthOf(0)]).toEqual([1, -1, 0.5, 0, 0, 0, 0, 0])
    // A number too big for a double is Infinity once parsed.
    const huge = parseOk(serializeProject(base()).replace(/"connections":\[\]/, `"connections":[${JSON.stringify(cutoff({ role: 'route' })).replace('}', ',"depth":1e999}')}]`))
    expect(((huge.project.tracks[0] as InstrumentTrack).patch.connections[0] as { depth?: number }).depth).toBe(0)
  })

  it('reads a polarity other than unipolar or bipolar as none, with a warning, and keeps the route', () => {
    const { patch, warnings } = loaded((raw) => raw.connections.push(cutoff({ role: 'route', depth: 0.5, polarity: 'both' })))
    expect(patch.connections).toEqual([cutoff({ role: 'route', depth: 0.5 })])
    expect(warnings).toEqual([expect.stringMatching(/1 route\(s\) had a polarity that is neither unipolar nor bipolar/)])
  })

  it('keeps a polarity or a depth on a binding out of the file, the wire staying a binding', () => {
    const { patch, warnings } = loaded((raw) => raw.connections.push(cutoff({ polarity: 'unipolar', depth: 0.5 })))
    expect(warnings).toEqual([])
    expect(patch.connections).toEqual([cutoff({})])
  })

  it('drops a route into anything but a socket, never turning it into a binding', () => {
    const { patch, warnings } = loaded((raw) => raw.connections.push(wireOf('lfo', 'out', 'filter', 'in', { role: 'route', depth: 0.5 }), wireOf('lfo', 'out', 'filter', 'cutoff', { role: 'route', depth: 0.5 })))
    expect(patch.connections).toEqual([])
    expect(warnings.join()).toMatch(/dropped 2 invalid connection/)
  })

  it('drops a route into a bindingsOnly parameter, which a binding may drive', () => {
    const route = loaded((raw) => raw.connections.push(wireOf('lfo', 'out', 'multiply', 'param:a', { role: 'route', depth: 0.5 })))
    expect(route.patch.connections).toEqual([])
    const binding = loaded((raw) => raw.connections.push(wireOf('lfo', 'out', 'multiply', 'param:a')))
    expect(binding.patch.connections).toHaveLength(1)
  })

  it('drops a route in a note graph, which a binding may drive', () => {
    const route = loaded((_, notes) => notes.connections.push(wireOf('knob', 'out', 'transpose', 'param:semitones', { role: 'route', depth: 0.5 })))
    expect(route.notes.connections).toEqual([])
    expect(route.warnings.join()).toMatch(/dropped 1 invalid connection/)
    const binding = loaded((_, notes) => notes.connections.push(wireOf('knob', 'out', 'transpose', 'param:semitones')))
    expect(binding.notes.connections).toHaveLength(1)
  })

  it('keeps the first of two wires between the same ports, whichever role either has', () => {
    const routeFirst = loaded((raw) => raw.connections.push(cutoff({ id: 'a', role: 'route', depth: 0.5 }), cutoff({ id: 'b' })))
    expect(routeFirst.patch.connections.map((c) => [c.id, c.role])).toEqual([['a', 'route']])
    const bindingFirst = loaded((raw) => raw.connections.push(cutoff({ id: 'a' }), cutoff({ id: 'b', role: 'route', depth: 0.5 })))
    expect(bindingFirst.patch.connections.map((c) => [c.id, c.role])).toEqual([['a', undefined]])
    expect(bindingFirst.warnings.join()).toMatch(/dropped 1 invalid connection/)
  })
})

describe('a route in a module that a note graph uses', () => {
  /** A module of a control and a node with a socket, the control routed into it (modules are domain-free, so the route is kept). */
  const moduleWith = (id: string, type: string, socket: string): ModuleDefinition => {
    const patch = connect(
      [{ ...createNode('control', 0, 0), id: 'k', params: { ...createNode('control', 0, 0).params, value: 0.75 } }, { ...createNode(type, 0, 0), id: 's' }].reduce(addNode, { nodes: [], connections: [] } as Patch),
      { node: 'k', port: 'out' },
      { node: 's', port: socket },
      { id: 'route', role: 'route', depth: 0.5 },
    )
    return { id, name: id, patch, inputs: [], outputs: [], knobs: [] }
  }
  const inNoteGraph = (module: ModuleDefinition): Project => {
    const use = { ...createModuleUse(module, 0, 0), id: 'use' }
    return { ...demo, modules: [module], tracks: [{ ...track, noteGraph: addNode(track.noteGraph, use) } as InstrumentTrack, ...demo.tracks.slice(1)] }
  }

  it('loads, and the note graph reads the route as no wire: the helper is gone and the stored value stands', () => {
    const module = moduleWith('smoother', 'smooth', 'param:time')
    const project = inNoteGraph(module)
    const result = parseOk(serializeProject(project))
    expect(result.warnings).toEqual([])
    expect(result.project.modules[0]!.patch.connections).toEqual([{ id: 'route', from: { node: 'k', port: 'out' }, to: { node: 's', port: 'param:time' }, role: 'route', depth: 0.5 }])
    const noteGraph = (result.project.tracks[0] as InstrumentTrack).noteGraph
    // The flattened graph still has the route; the baked one has no wire from the control and `time` is what the node stores.
    const flat = flattenPatch(noteGraph, result.project.modules)
    expect(flat.connections.some((c) => c.from.node === 'use/k')).toBe(true)
    expect(resolveParams(flat, 'use/s').values.time).toBe(createNode('smooth', 0, 0).params.time)
    const baked = engineNoteGraph(noteGraph, result.project.modules)
    expect(baked.connections.some((c) => c.from.node === 'use/k' || c.to.node === 'use/s')).toBe(false)
    expect(baked.nodes.map((node) => node.id)).toEqual(noteGraph.nodes.map((node) => node.id).filter((id) => id !== 'use'))
  })

  it("leaves a note node's own setting alone, not summing the route into it", () => {
    const module = moduleWith('shifter', 'transpose', 'param:semitones')
    const result = parseOk(serializeProject(inNoteGraph(module)))
    expect(result.warnings).toEqual([])
    const baked = engineNoteGraph((result.project.tracks[0] as InstrumentTrack).noteGraph, result.project.modules)
    expect(baked.nodes.find((node) => node.id === 'use/s')?.params.semitones).toBe(createNode('transpose', 0, 0).params.semitones)
    expect(baked.connections.filter((c) => c.to.node === 'use/s' && c.to.port.startsWith('param:'))).toEqual([])
  })
})
