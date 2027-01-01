import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { exampleProjects } from '../examples'
import { captureLibraryAsset, emptyLibrary, validateLibraryCatalog } from '../library'
import { bypassPairs, connect, createModuleUse, createNode, describeNode, type ModuleDefinition, noteGraphFrom, type Patch, type PatchNode } from '../patch'
import { createEmptyProject, editPatchAt, type InstrumentTrack, type Project } from '../project'
import { parseProject, serializeProject } from './project-file'

/*
 * The switch in files (ADR-0008 rules 1, 2 and 14; I4b step 1): `active` stored once it is set and never filled, `whenInactive`
 * kept where the shape has a switch, a v16 file's `bypassed` dropped with no reader (I4b decision 21, ADR-0002), and a module's
 * `bypass` pairs sanitized against its ports.
 */

// The fixtures saved with no switch: all but the final one, which holds one on purpose (`fixtures.test.ts`).
const fixtures = readdirSync(new URL('./fixtures/', import.meta.url)).filter((name) => name.endsWith('.sfxlab.json') && name !== 'v16-final.sfxlab.json')
const fixture = (name: string): string => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')

const parsed = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

/** Every node of every graph a project holds: tracks, buses, the master, modules and the presets' payloads. */
const everyNode = (project: Project): PatchNode[] => {
  const graphs: Patch[] = [project.master.fx, ...project.modules.map((module) => module.patch)]
  for (const track of project.tracks) graphs.push(track.fx, ...(track.kind === 'instrument' ? [track.patch, track.noteGraph] : []))
  for (const group of project.groups ?? []) if (group.bus) graphs.push(group.bus.fx)
  for (const revision of project.assetRevisions ?? []) {
    const payload = revision.payload
    graphs.push(...(payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]), ...payload.modules.map((module) => module.patch))
  }
  return graphs.flatMap((graph) => graph.nodes)
}

describe('a project from before I4b', () => {
  it.each(fixtures)('%s loads, saves and loads again as it is, with no switch filled in', (name) => {
    const first = parsed(fixture(name))
    expect(first.warnings).toEqual([])
    for (const node of everyNode(first.project)) {
      expect(node.params.active, `${name} ${node.id}`).toBeUndefined()
      expect(node.whenInactive, `${name} ${node.id}`).toBeUndefined()
    }
    const again = parsed(serializeProject(first.project))
    expect(again.project).toEqual(first.project)
  })

  it('a library record made without a switch, as every record before I4b was, passes the validator, which compares it with its sanitized form', () => {
    // Every example's track graphs captured as library assets: sound nodes that now have a switch, note effects, modules.
    let catalog = emptyLibrary()
    for (const project of exampleProjects.map((example) => example.create())) {
      for (const track of project.tracks) {
        for (const domain of track.kind === 'instrument' ? (['patch', 'fx', 'notes'] as const) : (['fx'] as const)) {
          try {
            catalog = captureLibraryAsset(catalog, project, { owner: { kind: 'track', trackId: track.id }, domain }, `${track.name} ${domain}`, null)
          } catch {
            // A graph that reads another track is no asset.
          }
        }
      }
    }
    expect(catalog.revisions.length).toBeGreaterThan(20)
    const switched = catalog.revisions.flatMap((revision) => {
      const payload = revision.payload
      return [...(payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]), ...payload.modules.map((module) => module.patch)]
    }).flatMap((graph) => graph.nodes).filter((node) => describeNode(node)?.params.some((spec) => spec.id === 'active'))
    expect(switched.length).toBeGreaterThan(50)
    expect(switched.every((node) => node.params.active === undefined)).toBe(true)
    expect(() => validateLibraryCatalog(JSON.parse(JSON.stringify(catalog)))).not.toThrow()
  })

  it('drops `bypassed` (no reader, I4b decision 21) and keeps nothing in its place', () => {
    const project = createEmptyProject()
    const trackId = project.tracks[0]!.id
    const raw = JSON.parse(serializeProject(editPatchAt(project, { trackId, graph: 'notes' }, () => noteGraphFrom([{ id: 'tr', type: 'transpose' }], []))))
    raw.project.tracks[0].noteGraph.nodes[0].bypassed = true
    const node = (parsed(JSON.stringify(raw)).project.tracks[0] as InstrumentTrack).noteGraph.nodes[0]!
    expect(node.id).toBe('tr')
    expect(node).not.toHaveProperty('bypassed')
    expect(node.whenInactive).toBeUndefined()
    expect(node.params.active).toBeUndefined()
  })
})

describe('a project with switches', () => {
  const inner: ModuleDefinition = {
    id: 'm', name: 'Tone', patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'f' }], connections: [] },
    inputs: [{ id: 'f:in', label: 'In', inner: { node: 'f', port: 'in' } }], outputs: [{ id: 'f:out', label: 'Out', inner: { node: 'f', port: 'out' } }], knobs: [],
    bypass: [{ input: 'f:in', output: 'f:out' }],
  }
  const build = (): Project => {
    let project: Project = { ...createEmptyProject(), modules: [inner] }
    const track = project.tracks[0] as InstrumentTrack
    const off = (node: PatchNode, bypass = false): PatchNode => ({ ...node, params: { ...node.params, active: 0 }, ...(bypass ? { whenInactive: 'bypass' as const } : {}) })
    project = editPatchAt(project, { trackId: track.id }, (_, modules) =>
      connect(
        {
          nodes: [
            off({ ...createNode('gain', 0, 0), id: 'g' }, true),
            off({ ...createNode('oscillator', 0, 0), id: 'o' }),
            { ...createNode('filter', 0, 0), id: 'on', params: { ...createNode('filter', 0, 0).params, active: 1 } },
            off({ ...createModuleUse(inner, 0, 0), id: 'u' }, true),
            { ...createNode('compare', 0, 0), id: 'c' },
          ],
          connections: [],
        },
        { node: 'c', port: 'out' },
        { node: 'u', port: 'param:active' },
        { modules },
      ),
    )
    return editPatchAt(project, { trackId: track.id, graph: 'notes' }, () =>
      noteGraphFrom(
        [{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'transpose', params: { active: 0 }, whenInactive: 'bypass' }, { id: 'e', type: 'echo', params: { active: 0 } }, { id: 'o', type: 'noteOut' }],
        ['c.out>t.in', 't.out>e.in', 'e.out>o.in'],
      ),
    )
  }

  it('saves and loads `active` and `whenInactive` on nodes, uses and note effects, a use\'s socket wire and a module\'s pairs unchanged', () => {
    const project = build()
    const loaded = parsed(serializeProject(project))
    expect(loaded.warnings).toEqual([])
    expect(loaded.project).toEqual(project)
    const track = loaded.project.tracks[0] as InstrumentTrack
    expect(track.patch.nodes.map((node) => [node.id, node.params.active, node.whenInactive])).toEqual([
      ['g', 0, 'bypass'], ['o', 0, undefined], ['on', 1, undefined], ['u', 0, 'bypass'], ['c', undefined, undefined],
    ])
    expect(track.patch.connections.map((wire) => wire.to)).toEqual([{ node: 'u', port: 'param:active' }])
    expect(track.noteGraph.nodes.map((node) => [node.id, node.params.active, node.whenInactive])).toEqual([
      ['c', undefined, undefined], ['t', 0, 'bypass'], ['e', 0, undefined], ['o', undefined, undefined],
    ])
    expect(loaded.project.modules[0]!.bypass).toEqual([{ input: 'f:in', output: 'f:out' }])
  })

  it('drops a switch and a `whenInactive` where the shape has no switch, and pairs that are not an input and an output alike', () => {
    const raw = JSON.parse(serializeProject(build()))
    const track = raw.project.tracks[0]
    track.patch.nodes.push({ id: 'k', type: 'control', x: 0, y: 0, params: { value: 0.5, active: 0 }, whenInactive: 'bypass' })
    track.patch.nodes.find((node: { id: string }) => node.id === 'g').whenInactive = 'off'
    raw.project.modules[0].bypass.push({ input: 'f:out', output: 'f:in' }, { input: 'f:in', output: 'nothing' }, { input: 'f:in', output: 'f:out' }, 'junk')
    const loaded = parsed(JSON.stringify(raw))
    const nodes = (loaded.project.tracks[0] as InstrumentTrack).patch.nodes
    const knob = nodes.find((node) => node.id === 'k')!
    expect([knob.params.active, knob.whenInactive]).toEqual([undefined, undefined])
    // A `whenInactive` that is not `bypass` is the default, off: stored as nothing.
    expect(nodes.find((node) => node.id === 'g')!.whenInactive).toBeUndefined()
    expect(loaded.project.modules[0]!.bypass).toEqual([{ input: 'f:in', output: 'f:out' }])
    expect(loaded.warnings.some((warning) => warning.includes('bypass pairs'))).toBe(true)
  })

  it('a list none of whose pairs holds is dropped, with the warning, so the default pair is not suppressed', () => {
    const raw = JSON.parse(serializeProject(build()))
    raw.project.modules[0].bypass = [{ input: 'f:out', output: 'f:in' }, { input: 'nothing', output: 'f:out' }]
    const loaded = parsed(JSON.stringify(raw))
    expect(loaded.project.modules[0]).not.toHaveProperty('bypass')
    expect(loaded.warnings.some((warning) => warning.includes('bypass pairs'))).toBe(true)
    expect(bypassPairs(loaded.project.modules[0]!, loaded.project.modules)).toEqual([{ input: 'f:in', output: 'f:out' }])
  })

  it('a list of malformed entries is dropped too, with the warning', () => {
    for (const bypass of [['junk'], [{ input: 'f:in' }], [null, 7, { input: 'f:in', output: 3 }]]) {
      const raw = JSON.parse(serializeProject(build()))
      raw.project.modules[0].bypass = bypass
      const loaded = parsed(JSON.stringify(raw))
      expect(loaded.project.modules[0], JSON.stringify(bypass)).not.toHaveProperty('bypass')
      expect(loaded.warnings.some((warning) => warning.includes('bypass pairs')), JSON.stringify(bypass)).toBe(true)
    }
    // One good pair among junk: the good one stays, and the junk is reported.
    const raw = JSON.parse(serializeProject(build()))
    raw.project.modules[0].bypass = ['junk', { input: 'f:in', output: 'f:out' }]
    const loaded = parsed(JSON.stringify(raw))
    expect(loaded.project.modules[0]!.bypass).toEqual([{ input: 'f:in', output: 'f:out' }])
    expect(loaded.warnings.some((warning) => warning.includes('bypass pairs'))).toBe(true)
  })

  it('a module without a `bypass` list keeps none, and one with an empty list keeps it empty', () => {
    const raw = JSON.parse(serializeProject(build()))
    delete raw.project.modules[0].bypass
    expect(parsed(JSON.stringify(raw)).project.modules[0]).not.toHaveProperty('bypass')
    raw.project.modules[0].bypass = []
    expect(parsed(JSON.stringify(raw)).project.modules[0]!.bypass).toEqual([])
  })
})
