import { describe, expect, it } from 'vitest'
import { parseProject, serializeProject } from '../persistence'
import { createEmptyProject, editPatchAt, type InstrumentTrack, type Project, unlinkModuleNode } from '../project'
import { connect, createNode } from './edit'
import { flattenPatch, unlinkModuleUse } from './flatten'
import { createModuleUse } from './group-module'
import type { ModuleDefinition } from './module-types'
import type { Patch, PatchNode } from './types'

/*
 * Unlinking a use keeps what the user chose for its switch (ADR-0008 rule 2, I4b step 1): its stored `active` off goes to every inner
 * node that has a switch, its `whenInactive: 'bypass'` to those that offer bypass, a wire into its `param:active` to each one's. The
 * flat patch the engine plays carries none of it.
 */

/** A note module, so inner nodes offer bypass at step 1 (note effects of one in, one out): a transpose, a range split (two outs, no bypass), an echo stored off, a knob. */
const notes: ModuleDefinition = {
  id: 'n', name: 'Notes',
  patch: {
    nodes: [
      { ...createNode('transpose', 0, 0), id: 't' },
      { ...createNode('rangeSplit', 0, 0), id: 's' },
      { ...createNode('echo', 0, 0), id: 'e', params: { ...createNode('echo', 0, 0).params, active: 0 } },
      { ...createNode('control', 0, 0), id: 'k' },
    ],
    connections: [],
  },
  inputs: [{ id: 't:in', label: 'In', inner: { node: 't', port: 'in' } }], outputs: [{ id: 't:out', label: 'Out', inner: { node: 't', port: 'out' } }], knobs: [],
}

const graph = (use: Partial<PatchNode>): Patch => {
  const patch: Patch = { nodes: [{ ...createNode('control', 0, 0), id: 'drive' }, { ...createModuleUse(notes, 0, 0), id: 'u', ...use }], connections: [] }
  return connect(patch, { node: 'drive', port: 'out' }, { node: 'u', port: 'param:active' }, { modules: [notes], domain: 'notes', id: 'w' })
}

const byInner = (patch: Patch, ids: ReadonlyMap<string, string> | ((inner: string) => string)) => (inner: string) =>
  patch.nodes.find((node) => node.id === (typeof ids === 'function' ? ids(inner) : ids.get(inner)))!

describe('unlinking a use keeps its switch', () => {
  it('off and bypassed, wired: each inner node with a switch is off, bypassed where it offers bypass, and wired', () => {
    const before = graph({ params: { active: 0 }, whenInactive: 'bypass' })
    expect(before.connections).toHaveLength(1)
    const after = unlinkModuleUse(before, 'u', [notes])
    const copies = after.nodes.filter((node) => node.id !== 'drive')
    const of = (type: string) => copies.find((node) => node.type === type)!
    expect([of('transpose').params.active, of('transpose').whenInactive]).toEqual([0, 'bypass'])
    // Range split has two outputs: it offers no bypass, so it is off.
    expect([of('rangeSplit').params.active, of('rangeSplit').whenInactive]).toEqual([0, undefined])
    // The echo was stored off already: it stays off, and offers bypass like the transpose.
    expect([of('echo').params.active, of('echo').whenInactive]).toEqual([0, 'bypass'])
    // A control has no switch: as it was.
    expect(of('control').params.active).toBeUndefined()
    expect(of('control').params).toEqual(notes.patch.nodes[3]!.params)
    const wired = after.connections.filter((wire) => wire.from.node === 'drive')
    expect(wired.map((wire) => [copies.find((node) => node.id === wire.to.node)!.type, wire.to.port]).sort()).toEqual([
      ['echo', 'param:active'], ['rangeSplit', 'param:active'], ['transpose', 'param:active'],
    ])
    expect(new Set(wired.map((wire) => wire.id)).size).toBe(3)
  })

  it('on with nothing stored: the inner nodes keep their own switches; one stored off stays off', () => {
    const after = unlinkModuleUse({ nodes: [{ ...createModuleUse(notes, 0, 0), id: 'u' }], connections: [] }, 'u', [notes])
    expect(after.nodes.map((node) => [node.type, node.params.active, node.whenInactive])).toEqual([
      ['transpose', undefined, undefined], ['rangeSplit', undefined, undefined], ['echo', 0, undefined], ['control', undefined, undefined],
    ])
    const stillOn = unlinkModuleUse({ nodes: [{ ...createModuleUse(notes, 0, 0), id: 'u', params: { active: 1 }, whenInactive: 'bypass' }], connections: [] }, 'u', [notes])
    // On but bypass chosen: the choice goes over for a wire that may switch them off; nothing turns off.
    expect(stillOn.nodes.map((node) => [node.type, node.params.active, node.whenInactive])).toEqual([
      ['transpose', undefined, 'bypass'], ['rangeSplit', undefined, undefined], ['echo', 0, 'bypass'], ['control', undefined, undefined],
    ])
  })

  it('in a project, Unlink does the same; the flat patch carries none of it', () => {
    let project: Project = { ...createEmptyProject(), modules: [notes] }
    const trackId = project.tracks[0]!.id
    project = editPatchAt(project, { trackId, graph: 'notes' }, () => graph({ params: { active: 0 }, whenInactive: 'bypass' }))
    const unlinked = unlinkModuleNode(project, { trackId, graph: 'notes' }, 'u')
    const after = (unlinked.tracks[0] as InstrumentTrack).noteGraph
    const transpose = after.nodes.find((node) => node.type === 'transpose')!
    expect([transpose.params.active, transpose.whenInactive]).toEqual([0, 'bypass'])
    expect(after.connections.filter((wire) => wire.from.node === 'drive').map((wire) => wire.to.port)).toEqual(['param:active', 'param:active', 'param:active'])
    const flat = flattenPatch(graph({ params: { active: 0 }, whenInactive: 'bypass' }), [notes])
    expect(flat.nodes.every((node) => node.whenInactive === undefined)).toBe(true)
    expect(flat.nodes.find((node) => node.type === 'transpose')!.params.active).toBeUndefined()
    expect(flat.connections).toEqual([])
    expect(byInner(flat, (inner) => `u/${inner}`)('e').params.active).toBe(0)
  })

  /** A sound module: a filter whose switch a module input exposes, a gain, and (optionally) a toggle inside bound to the gain's switch. */
  const sound = (toggle: boolean): ModuleDefinition => {
    const nodes: PatchNode[] = [{ ...createNode('filter', 0, 0), id: 'f' }, { ...createNode('gain', 0, 0), id: 'g' }, ...(toggle ? [{ ...createNode('control', 0, 0), id: 'k', params: { ...createNode('control', 0, 0).params, min: 0, max: 1, step: 1, value: 0 } }] : [])]
    const inside = toggle ? connect({ nodes, connections: [] }, { node: 'k', port: 'out' }, { node: 'g', port: 'param:active' }, { id: 'kw' }) : { nodes, connections: [] }
    return {
      id: 'm', name: 'M', patch: inside,
      inputs: [{ id: 'f:in', label: 'In', inner: { node: 'f', port: 'in' } }, { id: 'f:param:active', label: 'On', inner: { node: 'f', port: 'param:active' } }],
      outputs: [{ id: 'f:out', label: 'Out', inner: { node: 'f', port: 'out' } }], knobs: [],
    }
  }
  const wiredUse = (module: ModuleDefinition, exposed: boolean): Patch => {
    let patch: Patch = { nodes: [{ ...createNode('control', 0, 0), id: 'drive' }, { ...createModuleUse(module, 0, 0), id: 'u', params: { active: 0 } }], connections: [] }
    patch = connect(patch, { node: 'drive', port: 'out' }, { node: 'u', port: 'param:active' }, { modules: [module], id: 'w' })
    return exposed ? connect(patch, { node: 'drive', port: 'out' }, { node: 'u', port: 'f:param:active' }, { modules: [module], id: 'x' }) : patch
  }

  it('never draws a wire that repeats one there: a switch an exposed input already binds keeps that wire alone, and saves and loads as it is', () => {
    const module = sound(false)
    let project: Project = { ...createEmptyProject(), modules: [module] }
    const trackId = project.tracks[0]!.id
    project = editPatchAt(project, { trackId }, () => wiredUse(module, true))
    const patch = (project.tracks[0] as InstrumentTrack).patch
    expect(patch.connections).toHaveLength(2)
    const unlinked = unlinkModuleNode(project, { trackId }, 'u')
    const after = (unlinked.tracks[0] as InstrumentTrack).patch
    const filter = after.nodes.find((node) => node.type === 'filter')!, gain = after.nodes.find((node) => node.type === 'gain')!
    const ends = after.connections.map((wire) => `${wire.from.node === 'drive' ? 'drive' : '?'}>${wire.to.node === filter.id ? 'f' : wire.to.node === gain.id ? 'g' : wire.to.node}.${wire.to.port}`)
    expect(ends.sort()).toEqual(['drive>f.param:active', 'drive>g.param:active'])
    // The filter's switch is bound by the exposed wire: the use's off does not go onto it (the wire is its value); the gain's is free.
    expect([filter.params.active, gain.params.active]).toEqual([undefined, 0])
    const loaded = parseProject(serializeProject(unlinked))
    if (!loaded.ok) throw new Error(loaded.error)
    expect(loaded.warnings).toEqual([])
    expect((loaded.project.tracks[0] as InstrumentTrack).patch.connections).toHaveLength(2)
  })

  it('an inner switch bound inside the module keeps its binding: no second wire into it, no stored off under it', () => {
    const module = sound(true)
    const after = unlinkModuleUse(wiredUse(module, false), 'u', [module])
    const gain = after.nodes.find((node) => node.type === 'gain')!, filter = after.nodes.find((node) => node.type === 'filter')!
    expect(gain.params.active).toBeUndefined()
    expect(after.connections.filter((wire) => wire.to.node === gain.id && wire.to.port === 'param:active').map((wire) => wire.from.node)).toEqual([after.nodes.find((node) => node.type === 'control' && node.id !== 'drive')!.id])
    // The filter's switch is free here (nothing exposed is wired): it takes the use's off and its wire.
    expect(filter.params.active).toBe(0)
    expect(after.connections.filter((wire) => wire.to.node === filter.id && wire.to.port === 'param:active').map((wire) => wire.from.node)).toEqual(['drive'])
  })

  it('an inner switch bound inside the module that offers bypass takes the use\'s bypass, though not its off nor its wire', () => {
    const module = sound(true)
    const after = unlinkModuleUse({ ...wiredUse(module, false), nodes: wiredUse(module, false).nodes.map((node) => (node.id === 'u' ? { ...node, whenInactive: 'bypass' as const } : node)) }, 'u', [module])
    const gain = after.nodes.find((node) => node.type === 'gain')!
    // The gain's switch is the toggle's: it keeps that binding alone and no stored off, and is bypassed when the toggle turns it off,
    // as the use was when it was off.
    expect(gain.params.active).toBeUndefined()
    expect(gain.whenInactive).toBe('bypass')
    expect(after.connections.filter((wire) => wire.to.node === gain.id && wire.to.port === 'param:active')).toHaveLength(1)
    // The free filter takes all three.
    const filter = after.nodes.find((node) => node.type === 'filter')!
    expect([filter.params.active, filter.whenInactive]).toEqual([0, 'bypass'])
  })
})
