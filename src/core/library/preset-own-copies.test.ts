import { describe, expect, it } from 'vitest'
import { type PatchConnection } from '../patch'
import { type ProjectPreset, assetSignature, canRecallProjectPreset, deleteProjectPreset, recallProjectPreset, saveProjectPreset } from '../preset'
import { type InstrumentTrack, type Project, type VoiceSettings, createEmptyProject, defaultVoiceSettings } from '../project'
import { captureLibraryPreset, insertLibraryAsset } from './assets'
import { emptyLibrary } from './types'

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
