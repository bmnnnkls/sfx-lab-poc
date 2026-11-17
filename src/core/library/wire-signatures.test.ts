import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { enumerateControlTargets } from '../control'
import { exampleProjects } from '../examples'
import { type AssetPayload, assetSignature } from '../preset'
import type { Patch, PatchNode } from '../patch'
import type { InstrumentTrack, Project } from '../project'
import { captureLibraryClip } from './clips'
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
 * note graph with a bound knob), and the preset signature of each as the code at `747cd63` worked it out, the commit before I2 step
 * 2 (`f75fbd2`) gave a wire its route fields (`scripts/engine-harness/pin-route-free-signatures.ts 747cd63`): a graph without
 * routes signs as it did before routes existed.
 */
const ROUTE_FREE = JSON.parse(readFileSync(new URL('./fixtures/route-free-graphs.json', import.meta.url), 'utf8')) as Record<string, { kind: 'audio-effect' | 'note-effect'; graph: Patch }>
const BEFORE_ROUTE_FIELDS: Readonly<Record<string, string>> = {
  'insert-chain': 'bc0de82ce57efb59',
  'insert-tone': '59db2c8f2ed185b7',
  'notes-transpose': '1776c1fa71f709c7',
}

describe('signatures of graphs without routes', () => {
  const signOf = (kind: 'audio-effect' | 'note-effect', graph: Patch) => stableHash64(assetSignature({ kind, graph, modules: [], sampleIds: [] }))

  it('sign as the code before routes existed signed them (frozen graphs, pinned at 747cd63)', () => {
    expect(Object.fromEntries(Object.entries(ROUTE_FREE).map(([name, { kind, graph }]) => [name, signOf(kind, graph)]))).toEqual(BEFORE_ROUTE_FIELDS)
  })

  it('and a route makes one sign otherwise: the guard can fail', () => {
    const { kind, graph } = ROUTE_FREE['insert-chain']!
    const routed = { ...graph, connections: graph.connections.map((wire) => (wire.id === 'w5' ? { ...wire, role: 'route' as const, depth: 0.5 } : wire)) }
    expect(signOf(kind, routed)).not.toBe(BEFORE_ROUTE_FIELDS['insert-chain'])
  })
})

/**
 * The examples' preset signatures and a lane's graph signature, as I3b step 5 left them: the rewire put routes (the cutoff and
 * pitch CVs) and pitch bindings in them and gave two tracks more voices. Before it (taken at I2 step 2, when no graph of the
 * examples had a route) they were Low Light ab441199f7ae2eac / 867f07a50867323f and Glass Rain 939890e8e1acef65 /
 * 9e0d5381efd94811. A change that moves one moves a saved link or preset of the examples: change these on purpose only.
 */
const AT_I3B_STEP_5: Readonly<Record<string, { graphs: number; shapes: string; lane: string }>> = {
  'low-light': { graphs: 29, shapes: '0698bdbcc318f94e', lane: 'ee2bd0c7d8227c9b' },
  'glass-rain': { graphs: 20, shapes: '6becf4bc08029628', lane: '0d8b4a626acf9ef9' },
}

describe('signatures of the examples', () => {
  it.each(exampleProjects)('$title: the preset signature of every graph and a lane\'s graph signature are what I3b step 5 left them', (example) => {
    const project = example.create()
    expect({ graphs: payloadsOf(project).length, shapes: shapes(project), lane: laneSignature(project) }).toEqual(AT_I3B_STEP_5[example.id])
  })
})
