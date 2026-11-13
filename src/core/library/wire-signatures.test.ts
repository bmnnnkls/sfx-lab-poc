import { describe, expect, it } from 'vitest'
import { enumerateControlTargets } from '../control'
import { exampleProjects } from '../examples'
import { type AssetPayload, assetSignature } from '../preset'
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

const shapes = (project: Project): string => stableHash64(payloadsOf(project).map(assetSignature).join())

const laneSignature = (project: Project): string => {
  const track = project.tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
  const target = enumerateControlTargets(project).find((t) => t.kind === 'graph' && t.owner.kind === 'track' && t.owner.trackId === track.id && t.domain === 'patch' && !['send', 'trackAudio', 'trackNotes'].includes(t.nodeType))!
  const clip = { ...track.clips.find((c) => c !== null)!, automation: [{ id: 'lane', enabled: true, target, points: [] }] }
  const catalog = captureLibraryClip(emptyLibrary(), { ...project, tracks: project.tracks.map((t) => (t === track ? { ...track, clips: [clip, ...track.clips.slice(1)] } : t)) }, track.id, clip.id, 'Pin', null)
  const content = catalog.items[0]!.content
  if (content.kind !== 'midi-clip') throw new Error('not a clip')
  return stableHash64(content.lanes[0]!.graphSignature!)
}

/** Taken from the code before wires had fields (I2 step 2): a graph without routes must hash the same. */
const BEFORE_ROUTES: Readonly<Record<string, { graphs: number; shapes: string; lane: string }>> = {
  'low-light': { graphs: 29, shapes: 'ab441199f7ae2eac', lane: '867f07a50867323f' },
  'glass-rain': { graphs: 20, shapes: '939890e8e1acef65', lane: '9e0d5381efd94811' },
}

describe('signatures of graphs without routes', () => {
  it.each(exampleProjects)('$title: the preset signature of every graph and a lane\'s graph signature are what they were', (example) => {
    const project = example.create()
    expect({ graphs: payloadsOf(project).length, shapes: shapes(project), lane: laneSignature(project) }).toEqual(BEFORE_ROUTES[example.id])
  })
})
