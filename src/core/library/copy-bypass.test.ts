import { describe, expect, it } from 'vitest'
import { renderProject } from '../engine'
import { type ModuleBypassPair, type ModuleDefinition, type Patch, addBypassPair, bypassPairs, createModuleUse, createNode, groupIntoModule, removeBypassPair } from '../patch'
import { parseProject, serializeProject } from '../persistence'
import { saveProjectPreset } from '../preset'
import { createClip, createEmptyProject, createNote, type InstrumentTrack, type Project } from '../project'
import { copyAsset } from './copy-asset'
import { captureLibraryAsset, emptyLibrary, insertLibraryAsset, linkOf, linkedSounds, presetLink, presetToLibrary } from './index'

/*
 * A library copy gives a module's ports new ids (`copyAsset`); the pairs the module declares for its bypass name those ports, so they
 * are put through the same mapping, or a use of the copy that is bypassed passes nothing and the file drops its pairs on a reload.
 */

const MODULE = 'two-filters'

/** The default voice with its filter replaced by a use `u` of `module` (switched off and bypassed), wired from `input` to `output`. */
const voiceWith = (module: ModuleDefinition, input: string, output: string): Project => {
  const project = createEmptyProject(), track = project.tracks[0] as InstrumentTrack
  const filter = track.patch.nodes.find((node) => node.type === 'filter')!
  const use = { ...createModuleUse(module, filter.x, filter.y), id: 'u', params: { active: 0 }, whenInactive: 'bypass' as const }
  const patch: Patch = {
    nodes: [...track.patch.nodes.filter((node) => node !== filter), use],
    connections: track.patch.connections.map((c) => (c.to.node === filter.id ? { ...c, to: { node: 'u', port: input } } : c.from.node === filter.id ? { ...c, from: { node: 'u', port: output } } : c)),
  }
  const clip = createClip('Note', 4, [createNote(60, 0, 1)])
  return { ...project, modules: [module], tracks: [{ ...track, patch, clips: track.clips.map((slot, scene) => (scene === 0 ? clip : slot)) }] }
}

/** A module holding the filters `f` and `g`, each with its input and output exposed, with `bypass` as given. */
const twoFilters = (bypass?: readonly ModuleBypassPair[]): ModuleDefinition => ({
  id: MODULE,
  name: 'Two filters',
  patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'f' }, { ...createNode('filter', 0, 0), id: 'g' }], connections: [] },
  inputs: [{ id: 'f:in', label: 'F in', inner: { node: 'f', port: 'in' } }, { id: 'g:in', label: 'G in', inner: { node: 'g', port: 'in' } }],
  outputs: [{ id: 'f:out', label: 'F out', inner: { node: 'f', port: 'out' } }, { id: 'g:out', label: 'G out', inner: { node: 'g', port: 'out' } }],
  knobs: [],
  ...(bypass && { bypass }),
})

/** The peak of scene 0, one bar, rendered by the engine the app uses. */
const loudness = (project: Project) => {
  const { left, right } = renderProject(project, [], { scope: { kind: 'scene', scene: 0 }, bars: 1, maxTail: 0 })
  let value = 0
  for (let i = 0; i < left.length; i++) value = Math.max(value, Math.abs(left[i] as number), Math.abs(right[i] as number))
  return value
}
const scopeOf = (project: Project) => ({ owner: { kind: 'track' as const, trackId: project.tracks[0]!.id }, domain: 'patch' as const })
const load = (project: Project) => { const result = parseProject(serializeProject(project)); if (!result.ok) throw new Error(result.error); expect(result.warnings).toEqual([]); return result.project }

/** `source`'s instrument through the library onto a fresh project's track, which plays one note in scene 0. */
const throughLibrary = (source: Project) => {
  const catalog = captureLibraryAsset(emptyLibrary(), source, scopeOf(source), 'Sound', null)
  const item = catalog.items.find((i) => i.content.kind !== 'preset')!
  const empty = createEmptyProject(), first = empty.tracks[0] as InstrumentTrack
  const target = { ...empty, tracks: [{ ...first, clips: first.clips.map((slot, scene) => (scene === 0 ? createClip('Note', 4, [createNote(60, 0, 1)]) : slot)) }] }
  const inserted = insertLibraryAsset(target, catalog, item, { mode: 'replace', scope: scopeOf(target) })
  const copy = inserted.project.modules.find((m) => m.name === source.modules[0]!.name)!
  return { catalog, item, project: inserted.project, scope: inserted.scope, copy }
}

/** `pairs` of `original` named by the ports of `copy` at the same indices. */
const mapped = (pairs: readonly ModuleBypassPair[], original: ModuleDefinition, copy: ModuleDefinition) => pairs.map((pair) => ({
  input: copy.inputs[original.inputs.findIndex((p) => p.id === pair.input)]!.id,
  output: copy.outputs[original.outputs.findIndex((p) => p.id === pair.output)]!.id,
}))

describe('a library copy of a module keeps its declared bypass pairs', () => {
  it('maps a declared pair onto the copied ports, so the bypassed use still passes its signal and the file keeps the pair', () => {
    const original = twoFilters([{ input: 'g:in', output: 'g:out' }])
    const source = voiceWith(original, 'g:in', 'g:out')
    expect(bypassPairs(original, source.modules)).toEqual([{ input: 'g:in', output: 'g:out' }])
    const passed = loudness(source)
    expect(passed).toBeGreaterThan(0.05)
    const { project, copy } = throughLibrary(source)
    expect(copy.inputs[1]!.id).not.toBe('g:in')
    expect(copy.bypass).toEqual(mapped(original.bypass!, original, copy))
    expect(bypassPairs(copy, project.modules)).toEqual(mapped(bypassPairs(original, source.modules), original, copy))
    expect(loudness(project)).toBe(passed)
    const reloaded = load(project)
    expect(reloaded.modules.find((m) => m.id === copy.id)!.bypass).toEqual(copy.bypass)
    expect(loudness(reloaded)).toBe(passed)
  })

  it('leaves an absent list absent and an empty list empty', () => {
    const absent = throughLibrary(voiceWith(twoFilters(), 'g:in', 'g:out')).copy
    expect('bypass' in absent).toBe(false)
    const empty = throughLibrary(voiceWith(twoFilters([]), 'g:in', 'g:out')).copy
    expect(empty.bypass).toEqual([])
  })

  it('drops a pair whose end is no port of the module, as the loader does, and the list with it when none is left', () => {
    const payload = (bypass: readonly ModuleBypassPair[]) => ({ kind: 'audio-effect' as const, graph: { nodes: [], connections: [] }, modules: [twoFilters(bypass)], sampleIds: [] })
    const owner = { kind: 'master' as const }
    const kept = copyAsset(payload([{ input: 'g:in', output: 'g:out' }, { input: 'gone:in', output: 'g:out' }]), owner).payload.modules[0]!
    expect(kept.bypass).toEqual([{ input: kept.inputs[1]!.id, output: kept.outputs[1]!.id }])
    expect('bypass' in copyAsset(payload([{ input: 'g:in', output: 'gone:out' }]), owner).payload.modules[0]!).toBe(false)
  })

  it('keeps a declared default pair: the inserted sound sounds the same before and after a reload', () => {
    const project = createEmptyProject(), track = project.tracks[0] as InstrumentTrack
    const filter = track.patch.nodes.find((node) => node.type === 'filter')!
    const grouped = groupIntoModule(track.patch, [filter.id], 'Filter', project.modules)!
    const [pair] = bypassPairs(grouped.module, [])
    // The editor declares the default pair by taking it out (an empty list) and putting it back.
    const declared = addBypassPair(removeBypassPair(grouped.module, pair!, []), pair!, [])
    expect(declared.bypass).toEqual([pair])
    const source = voiceWith({ ...declared, id: MODULE }, grouped.module.inputs[0]!.id, grouped.module.outputs[0]!.id)
    const passed = loudness(source)
    expect(passed).toBeGreaterThan(0.05)
    const inserted = throughLibrary(source).project
    expect(loudness(inserted)).toBe(passed)
    expect(loudness(load(inserted))).toBe(passed)
  })

  it('maps the pairs back through a link, so a preset saved into the library keeps the sound it came from', () => {
    const original = twoFilters([{ input: 'g:in', output: 'g:out' }])
    const source = voiceWith(original, 'g:in', 'g:out')
    const { catalog, item, project, scope } = throughLibrary(source)
    const saved = saveProjectPreset(project, scope, 'Again'), preset = saved.presets!.at(-1)!
    const origin = presetLink(saved, preset)!
    expect(origin.itemId).toBe(item.id)
    // The copy back onto the library's ids, as `presetToLibrary` makes it: the pairs are the library's own again.
    const back = { nodes: new Map(origin.link.nodes.map(([library, copy]) => [copy, library])), modules: new Map(origin.link.modules.map(([library, copy]) => [copy, library])) }
    const revision = saved.assetRevisions!.find((r) => r.id === preset.revisionId)!
    const returned = copyAsset(revision.payload, scopeOf(source).owner, back).payload.modules[0]!
    expect(returned.bypass).toEqual(original.bypass)
    const stored = presetToLibrary(saved, catalog, origin, preset)
    expect(stored.catalog.revisions).toHaveLength(catalog.revisions.length)
    const again = insertLibraryAsset(createEmptyProject(), stored.catalog, linkedSounds(stored.catalog, linkOf(project, scope.owner, 'patch')!.origin).states.find((i) => i.name === 'Again')!, { mode: 'new-track' }).project
    const copied = again.modules.find((m) => m.name === original.name)!
    expect(copied.bypass).toEqual(mapped(original.bypass!, original, copied))
  })
})
