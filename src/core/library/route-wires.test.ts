import { describe, expect, it } from 'vitest'
import { enumerateControlTargets } from '../control'
import { filterModule, moduleRoutedPatch, routedPatch } from '../examples'
import { parseProject, serializeProject } from '../persistence'
import { captureAsset, assetSignature, saveProjectPreset, type SnapshotScope } from '../preset'
import { type InstrumentTrack, type Project, createClip, createEmptyProject, createNote, setTrackPatch } from '../project'
import { mergeLibraryBundle, selectLibraryBundle, validateLibraryCatalog } from './bundle'
import { captureLibraryAsset, insertLibraryAsset, insertLibraryClip, captureLibraryClip } from './index'
import { emptyLibrary, type LibraryCatalog } from './types'

const load = (project: Project) => { const result = parseProject(serializeProject(project)); if (!result.ok) throw new Error(result.error); expect(result.warnings).toEqual([]); return result.project }

/** An instrument whose patch has routes: plain nodes, or a module whose input takes one and which holds one. */
const routed = (withModule = false): Project => {
  const empty = createEmptyProject(), module = filterModule()
  return withModule ? { ...setTrackPatch(empty, empty.tracks[0]!.id, moduleRoutedPatch(module)), modules: [module] } : setTrackPatch(empty, empty.tracks[0]!.id, routedPatch())
}
const scopeOf = (project: Project): SnapshotScope => ({ owner: { kind: 'track', trackId: project.tracks[0]!.id }, domain: 'patch' })

type Wire = { readonly role?: 'route'; readonly depth?: number; readonly polarity?: string }
/** The role, depth and polarity of every wire of the track's patch and then of each module's, in order: a library copy has node and wire ids of its own. */
const wiresOf = (project: Project): Wire[] =>
  [(project.tracks[0] as InstrumentTrack).patch, ...project.modules.map((m) => m.patch)].flatMap((patch) => patch.connections.map(({ role, depth, polarity }) => ({ role, depth, polarity })))
const routesIn = (wires: readonly Wire[]) => wires.filter((w) => w.role === 'route').map((w) => [w.role, w.depth, w.polarity])

describe('routes in the library', () => {
  it.each([false, true])('are kept when a sound is captured and inserted (module: %s)', (withModule) => {
    const source = routed(withModule)
    const catalog = captureLibraryAsset(emptyLibrary(), source, scopeOf(source), 'Wobble', null)
    const item = catalog.items.find((i) => i.content.kind !== 'preset')!
    const { project, scope } = insertLibraryAsset(createEmptyProject(), catalog, item, { mode: 'new-track' })
    const inserted = project.tracks.find((t) => t.id === (scope.owner as { trackId: string }).trackId)!
    const copy = { ...project, tracks: [inserted] }
    // The same wires in the same order with the same fields.
    expect(wiresOf(copy)).toEqual(wiresOf(source))
    expect(routesIn(wiresOf(copy)).length).toBeGreaterThan(0)
    expect(load(project)).toEqual(project)
  })

  it('are kept by the catalog stored as JSON and checked as an import is', () => {
    const source = routed(true)
    const catalog = captureLibraryAsset(emptyLibrary(), source, scopeOf(source), 'Wobble', null)
    const stored = JSON.parse(JSON.stringify(catalog)) as LibraryCatalog
    expect(validateLibraryCatalog(stored)).toBe(stored)
    const payload = stored.revisions[0]!.payload
    expect(payload.kind === 'instrument' && routesIn(payload.modules.flatMap((m) => m.patch.connections))).toEqual([['route', 0.3, 'bipolar']])
    expect(payload.kind === 'instrument' && routesIn(payload.patch.connections)).toEqual([['route', -0.5, 'unipolar']])
  })

  it('travel in a bundle: selecting, validating and merging it into another library', () => {
    const source = routed()
    const catalog = captureLibraryAsset(emptyLibrary(), source, scopeOf(source), 'Wobble', null)
    const bundle = JSON.parse(JSON.stringify(selectLibraryBundle(catalog, { itemIds: catalog.items.map((i) => i.id) }))) as LibraryCatalog
    expect(validateLibraryCatalog(bundle)).toBe(bundle)
    const merged = mergeLibraryBundle(emptyLibrary(), bundle, 'Imported')
    const payload = merged.revisions[0]!.payload
    expect(payload.kind === 'instrument' && routesIn(payload.patch.connections)).toEqual([['route', 0.4, 'unipolar'], ['route', -0.25, undefined]])
  })

  it("refuse a revision whose route the sanitizer would drop, as it refuses any wire it would repair", () => {
    const source = routed()
    const catalog = captureLibraryAsset(emptyLibrary(), source, scopeOf(source), 'Wobble', null)
    const forge = (change: (wire: Record<string, unknown>) => void) => {
      const raw = JSON.parse(JSON.stringify(catalog))
      const payload = raw.revisions[0].payload
      change(payload.patch.connections.find((w: Record<string, unknown>) => w.role === 'route'))
      return raw
    }
    expect(() => validateLibraryCatalog(forge(() => undefined))).not.toThrow()
    expect(() => validateLibraryCatalog(forge((w) => { (w.to as Record<string, unknown>).port = 'in' }))).toThrow(/Invalid library record/)
    expect(() => validateLibraryCatalog(forge((w) => { w.depth = 4 }))).toThrow(/Invalid library record/)
    expect(() => validateLibraryCatalog(forge((w) => { w.role = 'binding' }))).toThrow(/Invalid library record/)
    expect(() => validateLibraryCatalog(forge((w) => { delete w.depth }))).toThrow(/Invalid library record/)
  })
})

describe('routes in a preset revision', () => {
  it('are saved with the revision and load again; the signature has the role and polarity but not the depth', () => {
    const source = routed()
    const saved = saveProjectPreset(source, scopeOf(source), 'Wobble')
    expect(load(saved)).toEqual(saved)
    const [revision] = saved.assetRevisions!
    expect(revision!.signature).toBe(assetSignature(captureAsset(source, scopeOf(source))))

    const patch = (source.tracks[0] as InstrumentTrack).patch
    const edited = (change: (wire: (typeof patch.connections)[number]) => Record<string, unknown>) =>
      assetSignature(captureAsset(setTrackPatch(source, source.tracks[0]!.id, { ...patch, connections: patch.connections.map((w) => (w.role === 'route' && w.depth === 0.4 ? { ...w, ...change(w) } : w)) }), scopeOf(source)))
    expect(edited(() => ({ depth: -0.9 }))).toBe(revision!.signature)
    expect(edited(() => ({ polarity: 'bipolar' }))).not.toBe(revision!.signature)
    expect(edited(() => ({ polarity: undefined }))).not.toBe(revision!.signature)
    expect(edited(() => ({ role: undefined, depth: undefined, polarity: undefined }))).not.toBe(revision!.signature)
  })
})

describe('routes in a library clip', () => {
  /** A clip with a lane on the routed filter's cutoff. */
  const withLane = () => {
    const source = routed(), track = source.tracks[0] as InstrumentTrack
    const target = enumerateControlTargets(source).find((t) => t.kind === 'graph' && t.owner.kind === 'track' && t.nodeType === 'filter' && t.paramId === 'cutoff')!
    const clip = { ...createClip('Wobble', 4, [createNote(60, 0, 1)]), automation: [{ id: 'lane', enabled: true, target, points: [{ id: 'p', beat: 0, value: 0.5, interpolation: 'hold' as const }] }] }
    const project = { ...source, tracks: [{ ...track, clips: [clip, ...track.clips.slice(1)] }] }
    return { project, track, clip, catalog: captureLibraryClip(emptyLibrary(), project, track.id, clip.id, 'Wobble', null) }
  }

  it("signs the lane's graph with the route's role and polarity, passes the bundle's check and fits only a graph with the same routes", () => {
    const { project, track, catalog } = withLane()
    const content = catalog.items[0]!.content
    const signature = JSON.parse(content.kind === 'midi-clip' ? content.lanes[0]!.graphSignature! : '')
    const tuples = signature[1] as unknown[][]
    expect(tuples.filter((t) => t.length === 6).map((t) => t.slice(4)).sort()).toEqual([['route', 'unipolar'], ['route', null]].sort())
    expect(tuples.filter((t) => t.length === 4)).toHaveLength(tuples.length - 2)
    const stored = JSON.parse(JSON.stringify(catalog)) as LibraryCatalog
    expect(validateLibraryCatalog(stored)).toBe(stored)

    const inserted = insertLibraryClip(project, catalog, catalog.items[0]!, track.id, 1)
    expect(inserted.issues).toEqual([])
    // The same graph with a different polarity is another graph for the lane.
    const patch = track.patch
    const other = setTrackPatch(project, track.id, { ...patch, connections: patch.connections.map((w) => (w.role === 'route' && w.polarity === 'unipolar' ? { ...w, polarity: 'bipolar' as const } : w)) })
    expect(insertLibraryClip(other, catalog, catalog.items[0]!, track.id, 1).issues).toHaveLength(1)
    // A change of depth alone leaves the graph the same.
    const deeper = setTrackPatch(project, track.id, { ...patch, connections: patch.connections.map((w) => (w.role === 'route' ? { ...w, depth: -0.9 } : w)) })
    expect(insertLibraryClip(deeper, catalog, catalog.items[0]!, track.id, 1).issues).toEqual([])
  })

  it('refuses a signature with a malformed route tuple', () => {
    const { catalog } = withLane()
    const forge = (change: (tuple: unknown[]) => void) => {
      const raw = JSON.parse(JSON.stringify(catalog))
      const lane = raw.items[0].content.lanes[0]
      const signature = JSON.parse(lane.graphSignature)
      change(signature[1].find((t: unknown[]) => t.length === 6))
      lane.graphSignature = JSON.stringify(signature)
      return raw
    }
    expect(() => validateLibraryCatalog(forge(() => undefined))).not.toThrow()
    expect(() => validateLibraryCatalog(forge((t) => { t[4] = 'binding' }))).toThrow()
    expect(() => validateLibraryCatalog(forge((t) => { t[5] = 'both' }))).toThrow()
    expect(() => validateLibraryCatalog(forge((t) => { t.push(1) }))).toThrow()
  })
})
