import { type ControlOwner, type ControlTarget, editControlBase } from '../control'
import type { Patch } from '../patch'
import { EXTERNAL_ROUTING, assetSignature, saveProjectPreset, editSampleBinding, resolveSampleTarget, type AssetPayload, type AssetRevision, type ProjectPreset, type SampleTarget, type SnapshotScope } from '../preset'
import { type Project, createTrack } from '../project'
import { createId } from '../shared'
import { saveLibraryItem } from './catalog'
import { copyAsset } from './copy-asset'
import { insertedOrigin } from './link'
import { presetRevision } from './preset-revision'
import type { LibraryCatalog, LibraryItem } from './types'

/**
 * Save the current authored state plus every compatible embedded preset, not unrelated owners' sounds. A preset is kept with the
 * sound's revision where that restores it, else with a revision of its own (`presetRevision`), so it keeps its
 * voice settings and depths.
 */
export const captureLibraryAsset = (catalog: LibraryCatalog, project: Project, scope: SnapshotScope, name: string, folderId: string | null): LibraryCatalog => {
  const captured = saveProjectPreset({ ...project, presets: [], assetRevisions: [] }, scope, name)
  const state = captured.presets![0]!, revision = captured.assetRevisions![0]!, id = createId('item')
  const presets = (project.presets ?? []).filter(p => p.scope.domain === scope.domain && JSON.stringify(p.scope.owner) === JSON.stringify(scope.owner) && project.assetRevisions?.find(r => r.id === p.revisionId)?.signature === revision.signature)
  const sampleIds = new Set([...revision.payload.sampleIds, ...state.samples.flatMap(s => s.sampleId ? [s.sampleId] : []), ...presets.flatMap(p => p.samples.flatMap(s => s.sampleId ? [s.sampleId] : []))])
  const complete = { ...revision, payload: { ...revision.payload, sampleIds: [...sampleIds] } }
  const stored: AssetRevision[] = [complete]
  const kept = presets.map(preset => {
    const chosen = presetRevision(stored, project.assetRevisions!.find(r => r.id === preset.revisionId)!, preset)
    if (chosen.added) stored.push(chosen.added)
    return { preset, revisionId: chosen.revision.id }
  })
  const needed = new Set(stored.flatMap(r => r.payload.sampleIds))
  const missing = [...needed].filter(id => !project.samples.some(s => s.id === id))
  if (missing.length) throw new Error(`Missing sample metadata: ${missing.join(', ')}`)
  let next: LibraryCatalog = { ...catalog, revisions: [...catalog.revisions, ...stored], samples: [...catalog.samples, ...project.samples.filter(s => needed.has(s.id) && !catalog.samples.some(known => known.id === s.id))] }
  next = saveLibraryItem(next, { id, name, folderId, content: { kind: revision.payload.kind, revisionId: revision.id, state } })
  for (const { preset, revisionId } of kept) next = saveLibraryItem(next, { id: createId('item'), name: preset.name, folderId, content: { kind: 'preset', assetId: id, revisionId, state: { ...preset, revisionId } } })
  return next
}

/** The graphs of a revision's payload, its modules' included. */
const payloadGraphs = (payload: AssetPayload): readonly Patch[] =>
  [...(payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]), ...payload.modules.map(m => m.patch)]

/**
 * Save one project preset on its own: a new library sound built from the preset's own revision, whose state is the
 * preset, with no other presets. It never reads the current graph, so it works after the preset's owner was rewired.
 */
export const captureLibraryPreset = (catalog: LibraryCatalog, project: Project, presetId: string, folderId: string | null): LibraryCatalog => {
  const preset = project.presets?.find(p => p.id === presetId)
  if (!preset) throw new Error('The preset is no longer in the project')
  const revision = project.assetRevisions?.find(r => r.id === preset.revisionId)
  if (!revision) throw new Error('The preset has lost its revision')
  if (payloadGraphs(revision.payload).some(graph => graph.nodes.some(node => EXTERNAL_ROUTING.includes(node.type)))) throw new Error('Presets require graphs without external track routing')
  const sampleIds = new Set([...revision.payload.sampleIds, ...preset.samples.flatMap(s => s.sampleId ? [s.sampleId] : [])])
  const missing = [...sampleIds].filter(id => !project.samples.some(s => s.id === id))
  if (missing.length) throw new Error(`Missing sample metadata: ${missing.join(', ')}`)
  // A fresh id, as every capture's: the project's revision id may already be in the catalog from an earlier save.
  const stored = { ...revision, id: createId('revision'), payload: { ...revision.payload, sampleIds: [...sampleIds] } }
  const next: LibraryCatalog = { ...catalog, revisions: [...catalog.revisions, stored], samples: [...catalog.samples, ...project.samples.filter(s => sampleIds.has(s.id) && !catalog.samples.some(known => known.id === s.id))] }
  return saveLibraryItem(next, { id: createId('item'), name: preset.name, folderId, content: { kind: revision.payload.kind, revisionId: stored.id, state: { ...preset, revisionId: stored.id } } })
}

/** The start nodes of insert graphs: an effect made from one fits only an owner that starts there. */
export const EFFECT_INPUTS: readonly string[] = ['masterIn', 'returnIn', 'trackIn', 'groupIn']


/**
 * Where an insert goes. `carry`: the scope of this project the item was captured from (a project graph copied to
 * another owner), whose library link the copy carries, composed with the copy's maps, in place of a link to the
 * throwaway item.
 */
export interface AssetDestination { readonly mode: 'new-track' | 'replace'; readonly scope?: SnapshotScope; readonly carry?: SnapshotScope }
export const insertLibraryAsset = (project: Project, catalog: LibraryCatalog, item: LibraryItem, destination: AssetDestination): { project: Project; scope: SnapshotScope } => {
  const content = item.content
  if (!('revisionId' in content)) throw new Error('Choose an instrument, effect or preset')
  const original = catalog.revisions.find(r => r.id === content.revisionId)
  if (!original) throw new Error('Asset revision is missing')
  const graphs = original.payload.kind === 'instrument' ? [original.payload.patch, original.payload.noteGraph] : [original.payload.graph]
  if ([...graphs, ...original.payload.modules.map(m => m.patch)].some(g => g.nodes.some(n => ['send', 'trackAudio', 'trackNotes'].includes(n.type)))) throw new Error('Asset contains unresolved external routing')
  for (const id of original.payload.sampleIds) if (!catalog.samples.some(s => s.id === id) && !project.samples.some(s => s.id === id)) throw new Error(`Sample metadata missing: ${id}`)
  const domain = original.payload.kind === 'instrument' ? 'patch' : original.payload.kind === 'note-effect' ? 'notes' : 'fx'
  let next = project, scope: SnapshotScope
  if (destination.mode === 'new-track') {
    if (domain !== 'patch') throw new Error('Effects require an explicit replacement scope')
    if (project.tracks.length >= 64) throw new Error('Project track limit reached')
    const track = createTrack(item.name.slice(0, 40), project.sceneCount)
    next = { ...next, tracks: [...next.tracks, track] }; scope = { owner: { kind: 'track', trackId: track.id }, domain }
  } else {
    if (!destination.scope || destination.scope.domain !== domain) throw new Error(`Choose a compatible ${domain} replacement scope`)
    scope = destination.scope
  }
  const copy = copyAsset(original.payload, scope.owner), payload = copy.payload
  const owner = scope.owner, track = owner.kind === 'track' ? next.tracks.find(t => t.id === owner.trackId) : undefined
  const bus = owner.kind === 'group' ? next.groups?.find(g => g.id === owner.groupId)?.bus : undefined
  if (payload.kind === 'audio-effect') {
    const input = owner.kind === 'master' ? 'masterIn' : owner.kind === 'group' ? 'groupIn' : track?.kind === 'return' ? 'returnIn' : 'trackIn'
    const incompatible = [payload.graph, ...payload.modules.map(m => m.patch)].flatMap(g => g.nodes).find(n => EFFECT_INPUTS.includes(n.type) && n.type !== input)
    if (incompatible) throw new Error(`Effect requires ${incompatible.type} routing; destination provides ${input}`)
  }
  if ((domain !== 'fx' && track?.kind !== 'instrument') || (owner.kind === 'track' && !track) || (owner.kind === 'group' && !bus)) throw new Error('Destination graph is unavailable')
  const revisionId = createId('revision')
  const associated = catalog.items.filter(i => !i.trashed && i.content.kind === 'preset' && i.content.assetId === (content.kind === 'preset' ? content.assetId : item.id))
  const sounds = [item, ...associated.filter(i => i.id !== item.id)].filter(i => 'state' in i.content)
  const signature = assetSignature(payload)
  // A state kept with a revision of its own gets a copy of it, its ids mapped as the inserted graph's; one copy per
  // library revision. A copy that does not sign as the inserted graph does (it cannot, as the validator holds) takes the graph's.
  const own = new Map<string, AssetRevision>()
  const revisionOf = (libraryRevisionId: string): string => {
    if (libraryRevisionId === original.id) return revisionId
    const known = own.get(libraryRevisionId)
    if (known) return known.id
    const stored = catalog.revisions.find(r => r.id === libraryRevisionId)
    const copied = stored && copyAsset(stored.payload, owner, copy).payload
    if (!copied || assetSignature(copied) !== signature) return revisionId
    const revision: AssetRevision = { id: createId('revision'), payload: copied, signature }
    own.set(libraryRevisionId, revision)
    return revision.id
  }
  if ((next.presets?.length ?? 0) + sounds.length > 128 || next.modules.length + payload.modules.length > 128) throw new Error('Project preset/revision/module limit reached')
  const presets: ProjectPreset[] = sounds.map(i => {
    const state = (i.content as typeof content).state
    const domains = payload.kind === 'instrument' ? ['patch', 'notes'] : [domain]
    const belongs = (target: ControlTarget | SampleTarget) => target.kind === 'graph' && domains.includes(target.domain) && JSON.stringify(target.owner) === JSON.stringify(state.scope.owner)
    if (state.scope.domain !== domain || state.values.some(v => !belongs(v.target)) || state.samples.some(b => !belongs(b.target))) throw new Error('Preset contains unresolved external routing or controls outside its asset scope')
    return { ...state, id: createId('preset'), revisionId: revisionOf((i.content as typeof content).revisionId), scope: { ...state.scope, owner }, values: state.values.map(v => ({ ...v, target: copy.target(v.target) })), samples: state.samples.map(s => ({ ...s, target: copy.target(s.target) })) }
  })
  if ((next.assetRevisions?.length ?? 0) + 1 + own.size > 64) throw new Error('Project preset/revision/module limit reached')
  const sampleIds = new Set([payload, ...[...own.values()].map(r => r.payload)].flatMap(p => p.sampleIds))
  for (const id of sampleIds) if (!catalog.samples.some(s => s.id === id) && !project.samples.some(s => s.id === id)) throw new Error(`Sample metadata missing: ${id}`)
  const affected = (target: { owner: ControlOwner; domain?: string }) => JSON.stringify(target.owner) === JSON.stringify(owner) && (target.domain === domain || payload.kind === 'instrument' && target.domain === 'notes')
  next = { ...next,
    tracks: next.tracks.map(t => owner.kind === 'track' && t.id === owner.trackId ? payload.kind === 'instrument' && t.kind === 'instrument' ? { ...t, patch: payload.patch, noteGraph: payload.noteGraph, voices: payload.voices } : payload.kind === 'note-effect' && t.kind === 'instrument' ? { ...t, noteGraph: payload.graph } : payload.kind === 'audio-effect' ? { ...t, fx: payload.graph } : t : t),
    master: owner.kind === 'master' && payload.kind === 'audio-effect' ? { ...next.master, fx: payload.graph } : next.master,
    ...(owner.kind === 'group' && payload.kind === 'audio-effect' && { groups: next.groups?.map(g => g.id === owner.groupId && g.bus ? { ...g, bus: { ...g.bus, fx: payload.graph } } : g) }),
    modules: [...next.modules, ...payload.modules],
    samples: [...next.samples, ...catalog.samples.filter(s => sampleIds.has(s.id) && !next.samples.some(known => known.id === s.id))],
    controlValues: next.controlValues?.filter(v => !affected(v.target)), sampleBindings: next.sampleBindings?.filter(b => !affected(b.target)),
    assetRevisions: [...(next.assetRevisions ?? []), { id: revisionId, payload, signature }, ...own.values()], presets: [...(next.presets ?? []), ...presets],
    libraryOrigins: [...(next.libraryOrigins ?? []), insertedOrigin(project, item.id, original.id, { owner, domain }, copy, destination.carry)],
  }
  if ((next.libraryOrigins?.length ?? 0) > 4096 || (next.controlValues?.length ?? 0) > 4096 || (next.sampleBindings?.length ?? 0) > 4096) throw new Error('Project library/control collection limit reached (4096)')
  if (next.samples.length > 256) throw new Error('Project sample limit reached')
  // Apply the saved sound after the complete graph/module/sample closure is installed.
  const state = presets[0]!
  for (const value of state.values) { const result = editControlBase(next, value.target, value.value); if (result.status !== 'applied') throw new Error(`Saved control is unavailable: ${result.reason}`); next = result.project }
  for (const binding of state.samples) {
    if (resolveSampleTarget(next, binding.target).status !== 'available' || binding.sampleId !== null && !next.samples.some(s => s.id === binding.sampleId)) throw new Error('Saved sample binding is unavailable')
    next = editSampleBinding(next, binding)
  }
  if ((next.controlValues?.length ?? 0) > 4096) throw new Error('Project control value limit reached (4096)')
  return { project: next, scope }
}
/** Dependency preview is also used to preflight blob availability before a project transaction. */
export const libraryDependencies = (catalog: LibraryCatalog, item: LibraryItem) => {
  const c = item.content, revision = 'revisionId' in c ? catalog.revisions.find(r => r.id === c.revisionId) : undefined
  // An insert takes the sound's presets along, each with its revision: their samples are dependencies too.
  const presets = 'revisionId' in c ? catalog.items.filter(i => !i.trashed && i.content.kind === 'preset' && i.content.assetId === (c.kind === 'preset' ? c.assetId : item.id)) : []
  const presetRevisions = presets.flatMap(i => {
    const own = 'revisionId' in i.content ? catalog.revisions.find(r => r.id === (i.content as { revisionId: string }).revisionId) : undefined
    return own && own !== revision ? [own] : []
  })
  const sampleIds = revision ? [...new Set([...revision.payload.sampleIds, ...presetRevisions.flatMap(r => r.payload.sampleIds)])] : (c.kind === 'sample' ? [c.sampleId] : c.kind === 'audio-clip' ? [c.clip.sampleId] : [])
  return { sampleIds, modules: revision?.payload.modules.length ?? 0, presets: catalog.items.filter(i => !i.trashed && i.content.kind === 'preset' && i.content.assetId === item.id).length, routing: 'Project sends and track taps excluded; external routing graphs cannot be saved.' }
}
