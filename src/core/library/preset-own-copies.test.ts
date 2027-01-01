import { describe, expect, it } from 'vitest'
import { type PatchConnection } from '../patch'
import { type ProjectPreset, assetSignature, canRecallProjectPreset, deleteProjectPreset, recallProjectPreset, saveProjectPreset } from '../preset'
import { type InstrumentTrack, type Project, type VoiceSettings, createEmptyProject, defaultVoiceSettings } from '../project'
import { captureLibraryAsset, captureLibraryPreset, insertLibraryAsset } from './assets'
import { mergeLibraryBundle, selectLibraryBundle, validateLibraryCatalog } from './bundle'
import { presetLink, presetToLibrary } from './link'
import { type LibraryCatalog, type LibraryItem, emptyLibrary } from './types'

/*
 * A preset stores its own voice settings (I5 step 13, the review's fault 5): a stored copy of the graph is shared only by presets
 * whose values restore everything it differs in; otherwise a second copy under the same signature.
 */

const base = createEmptyProject()
const track = base.tracks[0] as InstrumentTrack
const scope = { owner: { kind: 'track' as const, trackId: track.id }, domain: 'patch' as const }
const node = (type: string): string => track.patch.nodes.find((n) => n.type === type)!.id
const ROUTE = 'wire_route'

/** The track with an envelope routed into the filter's cutoff at `depth`, its voices `voices`. */
const withSound = (project: Project, voices: VoiceSettings, depth: number): Project => ({
  ...project,
  tracks: project.tracks.map((t) => {
    if (t.id !== track.id || t.kind !== 'instrument') return t
    const route: PatchConnection = { id: ROUTE, from: { node: node('envelope'), port: 'out' }, to: { node: node('filter'), port: 'param:cutoff' }, role: 'route', depth }
    return { ...t, voices, patch: { ...t.patch, connections: [...t.patch.connections.filter((c) => c.id !== ROUTE), route] } }
  }),
})
const withCutoff = (project: Project, cutoff: number): Project => ({
  ...project,
  tracks: project.tracks.map((t) => (t.id !== track.id || t.kind !== 'instrument' ? t : { ...t, patch: { ...t.patch, nodes: t.patch.nodes.map((n) => (n.type === 'filter' ? { ...n, params: { ...n.params, cutoff } } : n)) } })),
})

const MONO: VoiceSettings = { ...defaultVoiceSettings(8), mode: 'mono', priority: 'low', glide: { mode: 'always', time: 0.4, unit: 'seconds' } }
const POLY: VoiceSettings = defaultVoiceSettings(8)

const presetNamed = (project: Project, name: string): ProjectPreset => project.presets!.find((p) => p.name === name)!
const inserted = (project: Project, name: string): InstrumentTrack => {
  const catalog = captureLibraryPreset(emptyLibrary(), project, presetNamed(project, name).id, null)
  const result = insertLibraryAsset(createEmptyProject(), catalog, catalog.items[0]!, { mode: 'new-track' })
  return result.project.tracks.at(-1) as InstrumentTrack
}
const routeDepth = (t: InstrumentTrack): number | undefined => t.patch.connections.find((c) => c.role === 'route')?.depth

/** Preset A saved mono with a glide and a route at 0.7; preset B, of the same patch, poly without a glide and the route at −0.2. */
const twoPresets = (): Project => {
  let project = saveProjectPreset(withSound(base, MONO, 0.7), scope, 'A')
  project = saveProjectPreset(withSound(project, POLY, -0.2), scope, 'B')
  return project
}

describe('a preset stores its own voice settings', () => {
  it('stores a second copy under the same signature when the voice settings or a route depth differ', () => {
    const project = twoPresets()
    expect(project.assetRevisions).toHaveLength(2)
    const [a, b] = project.assetRevisions!
    expect(a!.signature).toBe(b!.signature)
    expect(presetNamed(project, 'A').revisionId).toBe(a!.id)
    expect(presetNamed(project, 'B').revisionId).toBe(b!.id)
    // A depth alone makes a copy too.
    const depthOnly = saveProjectPreset(saveProjectPreset(withSound(base, POLY, 0.7), scope, 'A'), scope, 'B')
    expect(saveProjectPreset(withSound(depthOnly, POLY, 0.1), scope, 'C').assetRevisions).toHaveLength(2)
  })

  it('inserts each from the library with its own voice settings and route depth', () => {
    const project = twoPresets()
    const b = inserted(project, 'B')
    expect(b.voices).toEqual(POLY)
    expect(routeDepth(b)).toBe(-0.2)
    const a = inserted(project, 'A')
    expect(a.voices).toEqual(MONO)
    expect(routeDepth(a)).toBe(0.7)
  })

  it('shares one copy between presets that differ only in values', () => {
    let project = saveProjectPreset(withCutoff(withSound(base, MONO, 0.7), 500), scope, 'Dark')
    project = saveProjectPreset(withCutoff(project, 4000), scope, 'Bright')
    expect(project.assetRevisions).toHaveLength(1)
    expect(presetNamed(project, 'Dark').revisionId).toBe(presetNamed(project, 'Bright').revisionId)
    // Each is inserted with its own value over the shared copy.
    const cutoff = (t: InstrumentTrack) => t.patch.nodes.find((n) => n.type === 'filter')!.params.cutoff
    expect(cutoff(inserted(project, 'Dark'))).toBe(500)
    expect(cutoff(inserted(project, 'Bright'))).toBe(4000)
    // And a third with the first one's voices and depth shares it too, after a second copy was made.
    project = saveProjectPreset(withSound(project, POLY, 0.7), scope, 'Poly')
    project = saveProjectPreset(withSound(project, MONO, 0.7), scope, 'Mono again')
    expect(project.assetRevisions).toHaveLength(2)
    expect(presetNamed(project, 'Mono again').revisionId).toBe(presetNamed(project, 'Dark').revisionId)
  })

  it('recalls either preset onto the track after a change of mode or glide, the signature being the same (I3b decision 11)', () => {
    const project = twoPresets()
    const target = withSound(project, { ...POLY, mode: 'legato', glide: { mode: 'legato', time: 1, unit: 'perOctave' } }, 0.3)
    for (const name of ['A', 'B']) {
      expect(canRecallProjectPreset(target, presetNamed(target, name))).toBe(true)
      expect(recallProjectPreset(target, presetNamed(target, name)).issues).toEqual([])
    }
  })

  it('stores the present voice settings on an update, and leaves no copy behind that no preset uses', () => {
    let project = twoPresets()
    const a = presetNamed(project, 'A')
    // A updated as B's sound: it takes B's copy, and its own goes.
    project = saveProjectPreset(withSound(project, POLY, -0.2), scope, 'A', a.id)
    expect(project.assetRevisions).toHaveLength(1)
    expect(presetNamed(project, 'A').revisionId).toBe(presetNamed(project, 'B').revisionId)
    // Updated to a glide again: a new copy, and B's stays, B using it.
    project = saveProjectPreset(withSound(project, MONO, 0.7), scope, 'A', a.id)
    expect(project.assetRevisions).toHaveLength(2)
    expect(inserted(project, 'A').voices).toEqual(MONO)
    expect(inserted(project, 'B').voices).toEqual(POLY)
    // An update that keeps its copy keeps the list as it is.
    const again = saveProjectPreset(project, scope, 'A', a.id)
    expect(again.assetRevisions).toBe(project.assetRevisions)
    // Deleting B drops its copy, as before.
    expect(deleteProjectPreset(again, presetNamed(again, 'B').id).assetRevisions).toHaveLength(1)
  })

  it('counts an update that frees its copy against the limit of 64 copies after the copy is gone', () => {
    let project = withSound(base, POLY, 0)
    for (let i = 0; i < 64; i++) project = saveProjectPreset(withSound(project, POLY, i / 100), scope, `P${i}`)
    expect(project.assetRevisions).toHaveLength(64)
    expect(() => saveProjectPreset(withSound(project, POLY, 0.9), scope, 'One more')).toThrow(/64/)
    const updated = saveProjectPreset(withSound(project, MONO, 0.9), scope, 'P0', presetNamed(project, 'P0').id)
    expect(updated.assetRevisions).toHaveLength(64)
    expect(updated.assetRevisions!.every((r) => r.signature === assetSignature(r.payload))).toBe(true)
  })
})

/*
 * The library's two saves of a preset with its sound, a sound saved with its presets (`captureLibraryAsset`) and a
 * preset added to a linked sound (`presetToLibrary`), keep a preset with a revision of its own where its voice settings or depths
 * differ from its sound's, and the bundle validator lets it name one.
 */
describe('a preset saved to the library with its sound keeps its own voice settings', () => {
  /** The track's sound saved to the library with its presets A and B (`twoPresets`: the track is left as B). */
  const saved = (): LibraryCatalog => captureLibraryAsset(emptyLibrary(), twoPresets(), scope, 'Sound', null)
  const itemNamed = (catalog: LibraryCatalog, name: string): LibraryItem => catalog.items.find((i) => i.name === name)!
  const revisionOf = (catalog: LibraryCatalog, name: string): string => (itemNamed(catalog, name).content as { revisionId: string }).revisionId
  /** The item `name` of `catalog` inserted as a new track of a new project. */
  const insertedItem = (catalog: LibraryCatalog, name: string): { project: Project; track: InstrumentTrack } => {
    const project = insertLibraryAsset(createEmptyProject(), catalog, itemNamed(catalog, name), { mode: 'new-track' }).project
    return { project, track: project.tracks.at(-1) as InstrumentTrack }
  }

  it('A, mono with a glide, gets a revision of its own; B, as the sound is, keeps the sound\'s', () => {
    const catalog = saved()
    expect(catalog.revisions).toHaveLength(2)
    expect(revisionOf(catalog, 'B')).toBe(revisionOf(catalog, 'Sound'))
    expect(revisionOf(catalog, 'A')).not.toBe(revisionOf(catalog, 'Sound'))
    const [sound, a] = [revisionOf(catalog, 'Sound'), revisionOf(catalog, 'A')].map((id) => catalog.revisions.find((r) => r.id === id)!)
    expect(a!.signature).toBe(sound!.signature)
    expect(a!.payload.kind === 'instrument' && a!.payload.voices).toEqual(MONO)
    // Each preset item's state names the revision the item does.
    for (const name of ['A', 'B']) expect((itemNamed(catalog, name).content as { state: ProjectPreset }).state.revisionId).toBe(revisionOf(catalog, name))
    expect(validateLibraryCatalog(catalog)).toBe(catalog)
  })

  it('inserted into another project, each has its own voice settings and route depth', () => {
    const catalog = saved()
    const a = insertedItem(catalog, 'A').track, b = insertedItem(catalog, 'B').track
    expect([a.voices, routeDepth(a)]).toEqual([MONO, 0.7])
    expect([b.voices, routeDepth(b)]).toEqual([POLY, -0.2])
  })

  it('the sound inserted brings both presets, each kept with its own copy in the project', () => {
    const { project, track } = insertedItem(saved(), 'Sound')
    expect(track.voices).toEqual(POLY)
    const copyOf = (name: string) => project.assetRevisions!.find((r) => r.id === presetNamed(project, name).revisionId)!
    expect(project.assetRevisions).toHaveLength(2)
    expect(copyOf('B').id).toBe(copyOf('Sound').id)
    const a = copyOf('A').payload
    expect(a.kind === 'instrument' && a.voices).toEqual(MONO)
    expect(copyOf('A').signature).toBe(copyOf('Sound').signature)
    // Every copy is the inserted track's graph, its ids the track's: A recalls onto it, and saved again it is A's sound.
    expect(recallProjectPreset(project, presetNamed(project, 'A')).issues).toEqual([])
    const again = captureLibraryPreset(emptyLibrary(), project, presetNamed(project, 'A').id, null)
    const reinserted = insertLibraryAsset(createEmptyProject(), again, again.items[0]!, { mode: 'new-track' }).project.tracks.at(-1) as InstrumentTrack
    expect([reinserted.voices, routeDepth(reinserted)]).toEqual([MONO, 0.7])
  })

  it('presets that differ only in values share the sound\'s revision, as before', () => {
    let project = saveProjectPreset(withCutoff(withSound(base, MONO, 0.7), 500), scope, 'Dark')
    project = saveProjectPreset(withCutoff(project, 4000), scope, 'Bright')
    const catalog = captureLibraryAsset(emptyLibrary(), project, scope, 'Sound', null)
    expect(catalog.revisions).toHaveLength(1)
    expect(new Set(['Sound', 'Dark', 'Bright'].map((name) => revisionOf(catalog, name))).size).toBe(1)
  })

  it('through a bundle: selected, validated and imported, each still has its own', () => {
    const catalog = saved()
    // The sound selected takes its presets along, and A's revision with them.
    const selection = selectLibraryBundle(catalog, { itemIds: [itemNamed(catalog, 'Sound').id] })
    expect(selection.items.map((i) => i.name).sort()).toEqual(['A', 'B', 'Sound'])
    expect(selection.revisions).toHaveLength(2)
    const imported = mergeLibraryBundle(emptyLibrary(), validateLibraryCatalog(structuredClone(selection)), 'Imported')
    expect(imported.revisions).toHaveLength(2)
    const a = insertedItem(imported, 'A').track, b = insertedItem(imported, 'B').track
    expect([a.voices, routeDepth(a)]).toEqual([MONO, 0.7])
    expect([b.voices, routeDepth(b)]).toEqual([POLY, -0.2])
  })

  it('the validator lets a preset name a revision of its own of its sound\'s signature, and refuses one of another', () => {
    const catalog = saved()
    const a = itemNamed(catalog, 'A'), own = catalog.revisions.find((r) => r.id === revisionOf(catalog, 'A'))!
    if (own.payload.kind !== 'instrument') throw new Error('not an instrument')
    // Three voices: another count, so another signature.
    const payload = { ...own.payload, voices: { ...MONO, count: 3 } }
    const other = { ...own, id: 'revision_other', signature: assetSignature(payload), payload }
    const forged = { ...catalog, revisions: [...catalog.revisions, other], items: catalog.items.map((i) => (i === a ? { ...a, content: { ...a.content, revisionId: other.id, state: { ...(a.content as { state: ProjectPreset }).state, revisionId: other.id } } } as LibraryItem : i)) }
    expect(() => validateLibraryCatalog(forged)).toThrow(/preset asset dependency/)
  })
})

describe('a preset added to a linked library sound keeps its own voice settings', () => {
  /** The library sound of `withSound(base, POLY, -0.2)`, inserted into a new project, linked. */
  const linked = () => {
    const catalog = captureLibraryAsset(emptyLibrary(), withSound(base, POLY, -0.2), scope, 'Sound', null)
    const sound = catalog.items.find((i) => i.name === 'Sound')!
    const { project, scope: at } = insertLibraryAsset(createEmptyProject(), catalog, sound, { mode: 'new-track' })
    return { catalog, project, at }
  }
  /** The inserted track's sound set to `voices` and the route's depth to `depth`, saved as preset `name` and added to the sound. */
  const added = (voices: VoiceSettings, depth: number, name: string) => {
    const { catalog, project, at } = linked()
    const trackId = (at.owner as { trackId: string }).trackId
    const edited: Project = { ...project, tracks: project.tracks.map((t) => (t.id !== trackId || t.kind !== 'instrument' ? t : { ...t, voices, patch: { ...t.patch, connections: t.patch.connections.map((c) => (c.role === 'route' ? { ...c, depth } : c)) } })) }
    const withPreset = saveProjectPreset(edited, at, name)
    const preset = presetNamed(withPreset, name)
    const origin = presetLink(withPreset, preset)!
    expect(origin).toBeDefined()
    return { before: catalog, ...presetToLibrary(withPreset, catalog, origin, preset) }
  }

  it('a preset of other voice settings and depth gets a revision of its own, which inserts as it was saved', () => {
    const { before, catalog, item, sound } = added(MONO, 0.7, 'Mono')
    expect(catalog.revisions).toHaveLength(before.revisions.length + 1)
    const revisionId = (item.content as { revisionId: string }).revisionId
    expect(revisionId).not.toBe((sound.content as { revisionId: string }).revisionId)
    expect(validateLibraryCatalog(selectLibraryBundle(catalog, { itemIds: [sound.id] })).revisions).toHaveLength(2)
    const track = insertLibraryAsset(createEmptyProject(), catalog, item, { mode: 'new-track' }).project.tracks.at(-1) as InstrumentTrack
    expect([track.voices, routeDepth(track)]).toEqual([MONO, 0.7])
    // Its revision is the sound's graph in the library's own ids: the same signature, and the preset's targets resolve in it.
    const own = catalog.revisions.find((r) => r.id === revisionId)!
    expect(own.signature).toBe(catalog.revisions.find((r) => r.id === (sound.content as { revisionId: string }).revisionId)!.signature)
  })

  it('a preset as the sound is keeps the sound\'s revision, as before', () => {
    const { before, catalog, item, sound } = added(POLY, -0.2, 'Same')
    expect(catalog.revisions).toEqual(before.revisions)
    expect((item.content as { revisionId: string }).revisionId).toBe((sound.content as { revisionId: string }).revisionId)
  })
})
