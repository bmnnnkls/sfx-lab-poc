import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { enumerateControlTargets } from '../control'
import { exampleProjects } from '../examples'
import { type AssetPayload, assetSignature } from '../preset'
import type { Patch, PatchNode } from '../patch'
import { createEmptyProject, defaultVoiceSettings, type InstrumentTrack, type Project, type VoiceSettings } from '../project'
import { captureLibraryClip, graphShape } from './clips'
import { emptyLibrary } from './types'
import { stableHash64 } from './link'

/** The graphs of a project as the presets would hold them, without `captureAsset`'s refusal of the examples' sends. */
const payloadsOf = (project: Project): AssetPayload[] =>
  project.tracks.flatMap((track): AssetPayload[] => [
    ...(track.kind === 'instrument' ? [{ kind: 'instrument' as const, patch: track.patch, noteGraph: track.noteGraph, voices: track.voices, modules: project.modules, sampleIds: [] }] : []),
    { kind: 'audio-effect' as const, graph: track.fx, modules: project.modules, sampleIds: [] },
  ])

/**
 * The project with the nodes I3a step 5 replaced read back as the ones they replaced (ADR-0014 rule 4): the examples' *Downmix* as
 * *Mono sum* and their *Reverb* (all at Spread 1) as *Stereo reverb*. Signatures hold no parameter values, so everything else
 * about a graph's signature is held to what it was.
 */
const asBeforeStep5 = (project: Project): Project => {
  const renamed = <T extends { readonly nodes: readonly PatchNode[] }>(graph: T): T => ({
    ...graph,
    nodes: graph.nodes.map((node) => (node.type === 'downmix' ? { ...node, type: 'monoSum' } : node.type === 'reverb' ? { ...node, type: 'stereoReverb' } : node)),
  })
  return {
    ...project,
    modules: project.modules.map((module) => ({ ...module, patch: renamed(module.patch) })),
    tracks: project.tracks.map((track) => (track.kind === 'instrument' ? { ...track, patch: renamed(track.patch), fx: renamed(track.fx) } : { ...track, fx: renamed(track.fx) })),
  }
}

const shapes = (project: Project): string => stableHash64(payloadsOf(asBeforeStep5(project)).map(assetSignature).join())

const laneSignature = (project: Project): string => {
  const track = project.tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
  const target = enumerateControlTargets(project).find((t) => t.kind === 'graph' && t.owner.kind === 'track' && t.owner.trackId === track.id && t.domain === 'patch' && !['send', 'trackAudio', 'trackNotes'].includes(t.nodeType))!
  const clip = { ...track.clips.find((c) => c !== null)!, automation: [{ id: 'lane', enabled: true, target, points: [] }] }
  const catalog = captureLibraryClip(emptyLibrary(), { ...project, tracks: project.tracks.map((t) => (t === track ? { ...track, clips: [clip, ...track.clips.slice(1)] } : t)) }, track.id, clip.id, 'Pin', null)
  const content = catalog.items[0]!.content
  if (content.kind !== 'midi-clip') throw new Error('not a clip')
  return stableHash64(content.lanes[0]!.graphSignature!)
}

/**
 * Frozen graphs without a route (`fixtures/route-free-graphs.json`: two insert graphs with bindings from knobs and an LFO, and a
 * note graph with a bound knob), and the preset signature of each, pinned at catalog 3 (`scripts/engine-harness/pin-route-free-signatures.ts`
 * on the code as it is). Until catalog 3 they were pinned at `747cd63`, the commit before I2 step 2 (`f75fbd2`) gave a wire its
 * route fields, to hold that a graph without routes signed as it did before routes existed (bc0de82ce57efb59, 59db2c8f2ed185b7,
 * 1776c1fa71f709c7); catalog 3 signs a node in another shape, so every signature moved.
 */
const ROUTE_FREE = JSON.parse(readFileSync(new URL('./fixtures/route-free-graphs.json', import.meta.url), 'utf8')) as Record<string, { kind: 'audio-effect' | 'note-effect'; graph: Patch }>
const ROUTE_FREE_PINNED: Readonly<Record<string, string>> = {
  'insert-chain': '19f0ec7d4686831c',
  'insert-tone': 'c20f134e5c5a7498',
  'notes-transpose': '9f936de378257fda',
}

describe('signatures of graphs without routes', () => {
  const signOf = (kind: 'audio-effect' | 'note-effect', graph: Patch) => stableHash64(assetSignature({ kind, graph, modules: [], sampleIds: [] }))

  it('sign as pinned at catalog 3 (frozen graphs)', () => {
    expect(Object.fromEntries(Object.entries(ROUTE_FREE).map(([name, { kind, graph }]) => [name, signOf(kind, graph)]))).toEqual(ROUTE_FREE_PINNED)
  })

  it('and a route makes one sign otherwise: the guard can fail', () => {
    const { kind, graph } = ROUTE_FREE['insert-chain']!
    const routed = { ...graph, connections: graph.connections.map((wire) => (wire.id === 'w5' ? { ...wire, role: 'route' as const, depth: 0.5 } : wire)) }
    expect(signOf(kind, routed)).not.toBe(ROUTE_FREE_PINNED['insert-chain'])
  })
})

/**
 * The same frozen graphs as a lane's graph signature (`graphShape`, hashed) and as the parts of an instrument payload, pinned at the
 * values the code had when this was added (I3b step 8), and again at catalog 3, which signs a node in another shape (the lanes were
 * f1e80448ae624325, 01d9d01dc252dc01 and e0d04f2fd5061c07, the instruments de083aba41753d18, d5bd6802742c9eac and b9e2846c680c4aef).
 * The fixture holds no sound patch, so a frozen graph stands in for one: a signature holds a graph's nodes and wires and no
 * parameter value, whatever the graph is for. An instrument's signature also holds its voices (`voicesShape`: the count alone at
 * one lane, as the number was).
 */
const FROZEN_CURRENT: Readonly<{
  lanes: Readonly<Record<string, string>>
  instruments: Readonly<Record<string, string>>
}> = {
  lanes: { 'insert-chain': '5a7030780cc170b7', 'insert-tone': '901646eca51b282c', 'notes-transpose': 'e1f3c89dc2575788' },
  instruments: { 'eight voices': '16cb2b06e2d57c45', 'twelve voices': 'c484ba18cc7c8b06', 'two lanes': '23c7e31c7d49185f' },
}

describe('signatures of frozen graphs as a lane and as an instrument', () => {
  const laneOf = (kind: 'audio-effect' | 'note-effect', graph: Patch): string => {
    const base = createEmptyProject()
    const track = base.tracks[0] as InstrumentTrack
    const project = { ...base, tracks: [kind === 'audio-effect' ? { ...track, fx: graph } : { ...track, noteGraph: graph }] }
    return stableHash64(graphShape(project, { kind: 'track', trackId: track.id }, kind === 'audio-effect' ? 'fx' : 'notes')!.signature)
  }

  it('a lane\'s graph signature is what it was when it was pinned', () => {
    expect(Object.fromEntries(Object.entries(ROUTE_FREE).map(([name, { kind, graph }]) => [name, laneOf(kind, graph)]))).toEqual(FROZEN_CURRENT.lanes)
  })

  it('an instrument payload signs as it did: eight voices, twelve, and two lanes', () => {
    const patch = ROUTE_FREE['insert-chain']!.graph
    const noteGraph = ROUTE_FREE['notes-transpose']!.graph
    const signOf = (voices: VoiceSettings) => stableHash64(assetSignature({ kind: 'instrument', patch, noteGraph, voices, modules: [], sampleIds: [] }))
    const settings = defaultVoiceSettings(12)
    expect({
      'eight voices': signOf(defaultVoiceSettings()),
      'twelve voices': signOf(settings),
      'two lanes': signOf({ ...settings, unison: { ...settings.unison, lanes: 2 } }),
    }).toEqual(FROZEN_CURRENT.instruments)
  })

  it('and a route, another count or a lane makes one sign otherwise: the guard can fail', () => {
    const { kind, graph } = ROUTE_FREE['insert-chain']!
    const routed = { ...graph, connections: graph.connections.map((wire) => (wire.id === 'w5' ? { ...wire, role: 'route' as const, depth: 0.5 } : wire)) }
    expect(laneOf(kind, routed)).not.toBe(FROZEN_CURRENT.lanes['insert-chain'])
    const patch = graph
    const noteGraph = ROUTE_FREE['notes-transpose']!.graph
    const sign = (count: number, lanes: number) => stableHash64(assetSignature({ kind: 'instrument', patch, noteGraph, voices: { ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings().unison, lanes } }, modules: [], sampleIds: [] }))
    expect(sign(8, 1)).not.toBe(sign(12, 1))
    expect(sign(12, 1)).not.toBe(sign(12, 2))
  })
})

/**
 * The examples' preset signatures and a lane's graph signature, as I3b step 5 left them: the rewire put routes (the cutoff and
 * pitch CVs) and pitch bindings in them and gave two tracks more voices. Before it (taken at I2 step 2, when no graph of the
 * examples had a route) they were Low Light ab441199f7ae2eac / 867f07a50867323f and Glass Rain 939890e8e1acef65 /
 * 9e0d5381efd94811. A change that moves one moves a saved link or preset of the examples: change these on purpose only.
 * I5 step 5 rewired the Mallet's FM to the oscillator's new `fm` (a share of the frequency: the multiply by the note's frequency
 * went), and every preset of Glass Rain carries the project's modules, so its shapes moved (6becf4bc08029628 before); its lane,
 * and everything of Low Light, held. I5 step 6 renamed the filter's `resonance` to `res`: every graph with a wire into it moved,
 * Low Light's shapes and lane (0698bdbcc318f94e and ee2bd0c7d8227c9b before) and Glass Rain's shapes (452d7d2689735763); Glass
 * Rain's lane held. Its rework wrote the curve the knobs bound to `res` over a range from 0 have (linear: a log curve needs a minimum
 * above 0), so Low Light's shapes moved again (0882ff4944f040e2 after the rename); nothing else did. Catalog 3 signs a node in
 * another shape, so all four moved (Low Light 52eaf963382eda75 / 99757446bdb6cd7d and Glass Rain 810a57aea725c222 /
 * 0d8b4a626acf9ef9 before). I6 steps 8 and 9 rebuilt the two examples: Low Light's shapes moved (b1810e7c7d04affd before) and its lane
 * held; Glass Rain's shapes and lane moved (5ab37d995d3837ad and 4791f02959efb4a3 before).
 */
const AT_I3B_STEP_5: Readonly<Record<string, { graphs: number; shapes: string; lane: string }>> = {
  'low-light': { graphs: 29, shapes: 'ea98116697a22a9c', lane: '649b7d411a827368' },
  'glass-rain': { graphs: 20, shapes: '7ef43f072b0ab029', lane: 'e91136bbc3fd6a91' },
}

describe('signatures of the examples', () => {
  it.each(exampleProjects)('$title: the preset signature of every graph and a lane\'s graph signature are as pinned at catalog 3', (example) => {
    const project = example.create()
    expect({ graphs: payloadsOf(project).length, shapes: shapes(project), lane: laneSignature(project) }).toEqual(AT_I3B_STEP_5[example.id])
  })
})
