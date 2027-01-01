import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type ControlOwner, controlGraph } from '../control'
import type { ModuleDefinition, Patch } from '../patch'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type AssetPayload, assetSignature } from '../preset'
import { type Project, addTrack, busGroups, createAudioTrack, createEmptyProject, createReturnTrack, createTrack, groupTrack } from '../project'
import { createDemoProject } from '../examples'
import { graphShape } from './clips'

/*
 * The library's signatures of every graph the content ships, as they were before `PatchNode.channels` replaced
 * `PatchNode.stereo` (I3a step 3, decision 7): the preset and link signature (`assetSignature`, which `linkShape` hashes) of
 * every track's sound patch and insert graph, the master's, the returns' and the group buses', and the graph signature a
 * clip's lane carries (`graphShape`) of each; the examples, the demo project, the Starters, a project of the default graphs
 * (an instrument, an audio and a return track, a bus group), and every signature the Factory catalog holds. The expectation
 * was taken from HEAD (4edb99d) before the field changed (`fixtures/shipped-signatures.json`, each signature's sha256). Ids
 * made with `createId` come from a seeded `Math.random`, so the default graphs sign the same each run.
 * Written again at I3b step 5, which rewired the content (signatures hold port ids): 131 of the 272 moved, the graphs holding a
 * bound or routed oscillator or a routed cutoff, every asset of the two examples (an asset carries the project's modules, and the
 * Organ, the Mallet and *Scale note* were rewired), and their Factory revisions; the Pad's and the Stab's voice count went to 16.
 * I5 step 5 rewired the two FM graphs, the Mallet module and the FM bell Starter, to the oscillator's new `fm` (a share of the
 * frequency, so the multiply by the note's frequency went): only the signatures of what holds one of them were retaken, in a
 * fixture of their own (`fixtures/shipped-signatures-i5-step5.json`, 38 of the 272), and the test shows that every other one holds
 * as the fixture above has it. The oscillator's new parameters and ports moved none: a signature holds wires, not a definition.
 * I5 step 6 renamed the filter's `resonance` to `res` (decision 14): the signatures of what holds a wire into it, or a module port on
 * it, were retaken in a second fixture (`fixtures/shipped-signatures-i5-step6.json`), over the two before; every other one holds.
 * Catalog and bundle 3 sign a node's channel override and its `whenInactive` under their own keys and an XY pad's ranges: every
 * signature moved, and all of them were taken again in one fixture (`fixtures/shipped-signatures-v3.json`, `WRITE_SIGNATURES=1`),
 * which the content was held to; the three before it are what the content signed at catalog 2.
 * I6 steps 7 to 10 rebuilt Low Light, Glass Rain, the Starters and the demo project: 127 of the 272 moved, and only those are in
 * `fixtures/shipped-signatures-i6-content.json` (`WRITE_SIGNATURES=1` writes it); every other one holds as catalog 3's fixture has
 * it, which the test shows by merging the two. The two examples' graphs moved where nodes went or were rewired (5 and 13), and every
 * asset of theirs did (43 and 30), since an asset carries its project's modules; the Starters moved 6 graphs and 6 assets, and 14
 * Factory revisions. The demo's graphs sign as before, but its 10 assets moved: they hold node ids, which the builder fixes now,
 * and the modules of the rebuilt project.
 */

/** A seeded stand-in for `Math.random` (a 32-bit LCG), so the ids a project is built with are the same on every run. */
const seeded = () => {
  let state = 0x2545f491
  vi.spyOn(Math, 'random').mockImplementation(() => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

const sha = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Every owner of a graph in a project, with its name in the fixture. */
const ownersOf = (project: Project): Array<[string, ControlOwner]> => [
  ...project.tracks.map((track, at): [string, ControlOwner] => [`${at}:${track.kind}`, { kind: 'track', trackId: track.id }]),
  ...busGroups(project).map((group, at): [string, ControlOwner] => [`group${at}`, { kind: 'group', groupId: group.id }]),
  ['master', { kind: 'master' }],
]

/** The signatures of every graph of a project, by `project/owner/domain/signature kind`. */
const projectSignatures = (name: string, project: Project, fm?: Set<string>, res?: Set<string>): Array<[string, string]> => {
  const found: Array<[string, string]> = []
  for (const [at, owner] of ownersOf(project)) {
    const track = owner.kind === 'track' ? project.tracks.find((candidate) => candidate.id === owner.trackId) : undefined
    for (const domain of ['patch', 'notes', 'fx'] as const) {
      const shape = graphShape(project, owner, domain)
      if (!shape) continue
      found.push([`${name}/${at}/${domain}/graph`, sha(shape.signature)])
      const graph = domain === 'patch' && track?.kind === 'instrument' ? track.patch : controlGraph(project, owner, domain)
      if (graph && holdsFm(graph, project.modules)) fm?.add(`${name}/${at}/${domain}/graph`)
      if (graph && holdsRes(graph, project.modules)) res?.add(`${name}/${at}/${domain}/graph`)
      // A preset holds the graph as the project has it (modules not flattened), with the project's modules.
      const payload: AssetPayload =
        domain === 'patch' && track?.kind === 'instrument'
          ? { kind: 'instrument', patch: track.patch, noteGraph: track.noteGraph, voices: track.voices, modules: project.modules, sampleIds: [] }
          : { kind: domain === 'notes' ? 'note-effect' : 'audio-effect', graph: controlGraph(project, owner, domain)!, modules: project.modules, sampleIds: [] }
      found.push([`${name}/${at}/${domain}/asset`, sha(assetSignature(payload))])
      if ((graph && holdsFm(graph, project.modules)) || project.modules.some((module) => holdsFm(module.patch, project.modules))) fm?.add(`${name}/${at}/${domain}/asset`)
      if ((graph && holdsRes(graph, project.modules)) || project.modules.some((module) => moduleHoldsRes(module, project.modules))) res?.add(`${name}/${at}/${domain}/asset`)
    }
  }
  return found
}

/**
 * Whether a graph has a wire into a filter's `res` (into `param:res`, or into a module use's port on one), itself or in a module it uses,
 * or uses a module with a port on one (I5 step 6).
 */
const holdsRes = (graph: Patch, modules: readonly ModuleDefinition[], depth = 0): boolean =>
  graph.connections.some((wire) => wire.to.port === 'param:res' || wire.to.port.endsWith(':param:res')) ||
  (depth < 16 && graph.nodes.some((node) => node.type === 'module' && modules.some((module) => module.id === node.moduleId && moduleHoldsRes(module, modules, depth + 1))))

const moduleHoldsRes = (module: ModuleDefinition, modules: readonly ModuleDefinition[], depth = 0): boolean =>
  module.inputs.some((port) => port.inner.port === 'param:res') || holdsRes(module.patch, modules, depth)

/** Whether a graph has a wire into an oscillator's `fm`, itself or in a module it uses (the two FM graphs of I5 step 5). */
const holdsFm = (graph: Patch, modules: readonly ModuleDefinition[], depth = 0): boolean =>
  graph.connections.some((wire) => wire.to.port === 'fm') ||
  (depth < 16 && graph.nodes.some((node) => node.type === 'module' && modules.some((module) => module.id === node.moduleId && holdsFm(module.patch, modules, depth + 1))))

/** A project of the graphs a new instrument, audio and return track, a bus group and the master start with. */
const defaultsProject = (): Project => {
  const withTracks = addTrack(addTrack(addTrack(createEmptyProject(), createTrack('Synth', 4)), createAudioTrack('Audio', 4)), createReturnTrack('Return'))
  return groupTrack(withTracks, withTracks.tracks[0]!.id).project
}

/** Every signature string the Factory catalog holds (a revision's `signature`, a link's `shape`, a lane's `graphSignature`), by its path. */
const catalogSignatures = (value: unknown, path: string, found: Array<[string, string]>): Array<[string, string]> => {
  if (Array.isArray(value)) value.forEach((entry, at) => catalogSignatures(entry, `${path}/${at}`, found))
  else if (value !== null && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'string' && ['signature', 'shape', 'graphSignature'].includes(key)) found.push([`${path}/${key}`, sha(entry)])
      else catalogSignatures(entry, `${path}/${key}`, found)
    }
  }
  return found
}

const built = (create: () => Project): Project => {
  seeded()
  const project = create()
  vi.restoreAllMocks()
  return project
}

const shippedSignatures = async (): Promise<Record<string, string>> => {
  const factory = await loadFactoryModule()
  return Object.fromEntries([
    ...exampleProjects.flatMap((example) => projectSignatures(example.id, built(example.create))),
    ...projectSignatures('demo', built(createDemoProject)),
    ...projectSignatures('starters', built(factory.createStarters)),
    ...projectSignatures('default', built(defaultsProject)),
    ...catalogSignatures(factory.createFactoryCatalog(), 'factory', []),
  ])
}

const FIXTURE = new URL('./fixtures/shipped-signatures.json', import.meta.url)

const RETAKEN = new URL('./fixtures/shipped-signatures-i5-step5.json', import.meta.url)

const RETAKEN_STEP_6 = new URL('./fixtures/shipped-signatures-i5-step6.json', import.meta.url)

const AT_CATALOG_3 = new URL('./fixtures/shipped-signatures-v3.json', import.meta.url)

const I6_CONTENT = new URL('./fixtures/shipped-signatures-i6-content.json', import.meta.url)

/** What the shipped graphs signed at catalog 2: the first fixture, with what I5 steps 5 and 6 retook over it. */
const atCatalog2 = (): Record<string, string> => ({ ...read(FIXTURE), ...read(RETAKEN), ...read(RETAKEN_STEP_6) })

const read = (url: URL): Record<string, string> => JSON.parse(readFileSync(url, 'utf8')) as Record<string, string>

/** The keys of the signatures whose graph, or the modules an asset carries, holds a wire into `fm`; and the Factory revisions of one. */
const fmKeys = async (): Promise<Set<string>> => {
  const fm = new Set<string>()
  for (const example of exampleProjects) projectSignatures(example.id, built(example.create), fm)
  projectSignatures('demo', built(createDemoProject), fm)
  const factory = await loadFactoryModule()
  projectSignatures('starters', built(factory.createStarters), fm)
  projectSignatures('default', built(defaultsProject), fm)
  factory.createFactoryCatalog().revisions.forEach((revision, at) => {
    const payload = revision.payload
    const graphs = payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]
    if ([...graphs, ...payload.modules.map((module) => module.patch)].some((graph) => holdsFm(graph, payload.modules))) fm.add(`factory/revisions/${at}/signature`)
  })
  return fm
}

/** The keys of the signatures whose graph, or the modules an asset carries, holds a wire or a module port into a filter's `res`; and the Factory revisions of one. */
const resKeys = async (): Promise<Set<string>> => {
  const res = new Set<string>()
  for (const example of exampleProjects) projectSignatures(example.id, built(example.create), undefined, res)
  projectSignatures('demo', built(createDemoProject), undefined, res)
  const factory = await loadFactoryModule()
  projectSignatures('starters', built(factory.createStarters), undefined, res)
  projectSignatures('default', built(defaultsProject), undefined, res)
  factory.createFactoryCatalog().revisions.forEach((revision, at) => {
    const payload = revision.payload
    const graphs = payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]
    if (graphs.some((graph) => holdsRes(graph, payload.modules)) || payload.modules.some((module) => moduleHoldsRes(module, payload.modules))) res.add(`factory/revisions/${at}/signature`)
  })
  return res
}

describe('the shipped graphs', () => {
  it('sign as the fixtures hold: the catalog 3 one, and over it what I6 steps 7 to 10 moved', async () => {
    const signatures = await shippedSignatures()
    const atCatalog3 = read(AT_CATALOG_3)
    // Only the signatures that differ from catalog 3 (or are new) are stored, so the fixture shows what moved.
    if (process.env.WRITE_SIGNATURES === '1') {
      const moved = Object.fromEntries(Object.entries(signatures).filter(([key, value]) => value !== atCatalog3[key]))
      writeFileSync(I6_CONTENT, `${JSON.stringify(moved, null, 1)}\n`)
    }
    const moved = read(I6_CONTENT)
    expect(Object.keys(signatures).length).toBeGreaterThan(100)
    // Every stored one moved (none repeats catalog 3's), and every other one still signs as it did.
    for (const [key, value] of Object.entries(moved)) expect(value, key).not.toBe(atCatalog3[key])
    expect(signatures).toEqual({ ...atCatalog3, ...moved })
  })

  it('moved, every one, at catalog 3, and the graphs that signed alike before sign alike now, and only those', () => {
    const before = atCatalog2(), now = read(AT_CATALOG_3)
    expect(Object.keys(now).sort()).toEqual(Object.keys(before).sort())
    for (const [key, value] of Object.entries(now)) expect(value, key).not.toBe(before[key])
    // The new signatures sign what the old ones did, an XY pad's ranges besides: no two shipped graphs that signed alike
    // differ only in a pad's range, so the graphs that share a signature are the same as before.
    const classes = (signatures: Record<string, string>) => {
      const byValue = new Map<string, string[]>()
      for (const [key, value] of Object.entries(signatures)) byValue.set(value, [...(byValue.get(value) ?? []), key])
      return [...byValue.values()].map((keys) => keys.sort().join(' ')).sort()
    }
    expect(classes(now)).toEqual(classes(before))
  })

  it('at catalog 2, the fixtures I5 steps 5 and 6 retook moved from the one before, and only for what holds an FM graph or a wire into `res`', async () => {
    const pinned = read(FIXTURE), retaken = read(RETAKEN), step6 = read(RETAKEN_STEP_6)
    const before = { ...pinned, ...retaken }
    // Step 5's: every one moved from the pinned, and none but those of what holds an FM graph.
    for (const [key, value] of Object.entries(retaken)) expect(value, key).not.toBe(pinned[key])
    expect(Object.keys(retaken).sort()).toEqual([...(await fmKeys())].sort())
    // Step 6's: every one moved from what step 5 left, and none but those of what holds a wire or a port into a filter's `res`.
    for (const [key, value] of Object.entries(step6)) expect(value, key).not.toBe(before[key])
    expect(Object.keys(step6).sort()).toEqual([...(await resKeys())].sort())
  })
})

describe('a channel override', () => {
  it('signs differently for auto, 1, 2, 4 and 16, under its own key, in the preset and link signature and in a lane’s graph signature', async () => {
    const project = exampleProjects[0]!.create()
    const filter = project.master.fx.nodes.find((node) => node.channels === 2 && node.type === 'filter')!
    const at = (channels: number | undefined): Project => {
      const fx = { ...project.master.fx, nodes: project.master.fx.nodes.map((node) => (node === filter ? (channels === undefined ? (({ channels: _, ...rest }) => rest)(node) : { ...node, channels }) : node)) }
      return { ...project, master: { ...project.master, fx } }
    }
    const signs = (channels: number | undefined): [string, string] => {
      const changed = at(channels)
      return [assetSignature({ kind: 'audio-effect', graph: changed.master.fx, modules: changed.modules, sampleIds: [] }), graphShape(changed, { kind: 'master' }, 'fx')!.signature]
    }
    const counts = [undefined, 1, 2, 4, 16]
    const signed = counts.map(signs)
    for (const kind of [0, 1]) expect(new Set(signed.map((pair) => pair[kind])).size, kind === 0 ? 'asset' : 'graph').toBe(counts.length)
    // The count under `channels`, 2 as any other; auto has no key in the asset signature and `null` in the lane's slot.
    expect(signed[2]![0]).toContain(`{"id":"${filter.id}","type":"filter","channels":2}`)
    expect(signed[1]![0]).toContain(`{"id":"${filter.id}","type":"filter","channels":1}`)
    expect(signed[0]![0]).toContain(`{"id":"${filter.id}","type":"filter"}`)
    expect(signed[3]![1]).toContain('["filter",4,null,null]')
    expect(signed[0]![1]).toContain('["filter",null,null,null]')
  })
})
