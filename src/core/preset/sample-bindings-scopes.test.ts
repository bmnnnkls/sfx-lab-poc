import { describe, expect, it } from 'vitest'
import { editControlBase } from '../control'
import { renderProject } from '../engine'
import { captureLibraryAsset, emptyLibrary, insertLibraryAsset } from '../library'
import { type Patch, createNode, groupIntoModule } from '../patch'
import { createClip, createEmptyProject, createNote, type InstrumentTrack, type Project } from '../project'
import { editSampleBinding, enumerateSampleTargets, recallProjectPreset, saveProjectPreset } from './index'

/*
 * A sample binding is applied to the engine's copy of a graph by flattening it (`projectWithSampleBindings`); the flat graph must keep
 * the module uses it came from (`markFlattened`), or every use's switch, `whenInactive` and bypass pairs are lost and a use switched
 * off sounds again.
 */

const sample = (letter: string) => ({ id: letter.repeat(64), name: letter, extension: 'wav', sampleRate: 8000, channels: 1, bytes: 16000, durationSeconds: 1 })

/**
 * The default voice, its filter wrapped in the module use `u` (switched off, with `whenInactive` as given), and `samplers` samplers
 * that nothing reads; one note in scene 0.
 */
const switchedOff = (samplers: number, whenInactive?: 'bypass'): Project => {
  const project = createEmptyProject(), track = project.tracks[0] as InstrumentTrack
  const filter = track.patch.nodes.find((node) => node.type === 'filter')!
  const grouped = groupIntoModule(track.patch, [filter.id], 'Filter', project.modules)!
  const nodes = grouped.patch.nodes.map((node) => (node.id === grouped.use.id ? { ...node, id: 'u', params: { ...node.params, active: 0 }, ...(whenInactive && { whenInactive }) } : node))
  const connections = grouped.patch.connections.map((c) => ({ ...c, from: c.from.node === grouped.use.id ? { ...c.from, node: 'u' } : c.from, to: c.to.node === grouped.use.id ? { ...c.to, node: 'u' } : c.to }))
  const extra = Array.from({ length: samplers }, (_, index) => ({ ...createNode('sampler', 0, 0), id: `smp${index}`, sampleId: sample('a').id }))
  const patch: Patch = { nodes: [...nodes, ...extra], connections }
  const clip = createClip('Note', 4, [createNote(60, 0, 1)])
  return { ...project, samples: [sample('a'), sample('b')], modules: [grouped.module], tracks: [{ ...track, patch, clips: track.clips.map((slot, scene) => (scene === 0 ? clip : slot)) }] }
}

/** The peak of scene 0, one bar, rendered by the engine the app uses. */
const loudness = (project: Project) => {
  const { left, right } = renderProject(project, [], { scope: { kind: 'scene', scene: 0 }, bars: 1, maxTail: 0 })
  let value = 0
  for (let i = 0; i < left.length; i++) value = Math.max(value, Math.abs(left[i] as number), Math.abs(right[i] as number))
  return value
}
const scopeOf = (project: Project) => ({ owner: { kind: 'track' as const, trackId: project.tracks[0]!.id }, domain: 'patch' as const })
/** `project` with every sampler bound to no sample. */
const unbound = (project: Project): Project => enumerateSampleTargets(project).reduce((next, target) => editSampleBinding(next, { target, sampleId: null }), project)

describe('a sample binding keeps the module uses of the graph it is applied to', () => {
  it('leaves a switched-off use silent after a binding edit, a preset save and recall, and a library insert', () => {
    const original = switchedOff(1)
    expect(loudness({ ...original, tracks: original.tracks.map((t) => (t.kind !== 'instrument' ? t : { ...t, patch: { ...t.patch, nodes: t.patch.nodes.map((n) => (n.id === 'u' ? { ...n, params: {} } : n)) } })) })).toBeGreaterThan(0.05)
    expect(loudness(original)).toBe(0)
    const bound = unbound(original)
    expect(bound.sampleBindings).toHaveLength(1)
    expect(loudness(bound)).toBe(0)
    const saved = saveProjectPreset(bound, scopeOf(bound), 'Silent')
    const recalled = recallProjectPreset(editSampleBinding(saved, { target: enumerateSampleTargets(saved)[0]!, sampleId: sample('b').id }), saved.presets![0]!)
    expect(recalled.issues).toEqual([])
    expect(recalled.project.sampleBindings).toHaveLength(1)
    expect(loudness(recalled.project)).toBe(0)
    // A library sound whose sampler holds a binding: inserting it applies the binding to the inserted graph.
    const catalog = captureLibraryAsset(emptyLibrary(), bound, scopeOf(bound), 'Silent', null)
    const item = catalog.items.find((i) => i.content.kind !== 'preset')!
    const target = switchedOff(0)
    const inserted = insertLibraryAsset(target, catalog, item, { mode: 'replace', scope: scopeOf(target) }).project
    expect(inserted.sampleBindings).toHaveLength(1)
    expect(loudness(inserted)).toBe(0)
  })

  it('leaves it silent with two bindings in one graph, and with a control value written inside the use as well', () => {
    const bound = unbound(switchedOff(2))
    expect(bound.sampleBindings).toHaveLength(2)
    expect(loudness(bound)).toBe(0)
    // The control projection flattens the graph the bindings flattened already, and must keep the uses too.
    const inner = bound.modules[0]!.patch.nodes[0]!.id
    const edited = editControlBase(bound, { kind: 'graph', owner: scopeOf(bound).owner, domain: 'patch', path: [{ nodeId: 'u', moduleId: bound.modules[0]!.id }], nodeId: inner, nodeType: 'filter', paramId: 'cutoff' }, 500)
    expect(edited.status).toBe('applied')
    expect(edited.project.controlValues).toHaveLength(1)
    expect(loudness(edited.project)).toBe(0)
  })

  it('lets a switched-off use that is bypassed pass its signal after a binding edit', () => {
    const original = switchedOff(1, 'bypass')
    const passed = loudness(original)
    expect(passed).toBeGreaterThan(0.05)
    expect(loudness(unbound(original))).toBe(passed)
  })
})
