import { describe, expect, it } from 'vitest'
import { noteGraphFrom } from '../patch'
import { addAudioTrackWithClip, addTrack, createReturnTrack, createTrack, setGroupBus } from './index'
import { createDemoProject } from '../examples'
import { graphEnds } from './graph-ends'
import { setGroupLayout } from './group-bus'
import { setTrackLayout } from './edit'
import type { Project, Track } from './types'

/*
 * What the patcher is told of an owner's graph so that it counts as the engine does (I3a step 7): what is handed to the *Track in*
 * (an instrument's output, an audio track's two, a board slot at the owner's layout) and the width of the end.
 */

const PAN_PATCH = noteGraphFrom(
  [{ id: 'n', type: 'note' }, { id: 'o', type: 'oscillator' }, { id: 'p', type: 'pan' }, { id: 'out', type: 'output' }],
  ['n.pitch>o.param:pitch', 'o.out>p.in', 'p.out>out.in'],
)

const withPatch = (project: Project, id: string, patch: typeof PAN_PATCH): Project => ({
  ...project,
  tracks: project.tracks.map((track) => (track.id === id && track.kind === 'instrument' ? { ...track, patch } : track)),
})

describe('graphEnds', () => {
  const base = addTrack(addTrack({ ...createDemoProject(), tracks: [], groups: undefined }, { ...createTrack('A', 4), id: 'A' }), { ...createReturnTrack('R'), id: 'R' })
  const track = (project: Project, id: string): Track => project.tracks.find((candidate) => candidate.id === id)!

  it('hands an instrument’s insert graph what its patch outputs, ended at the track’s layout', () => {
    expect(graphEnds(base, track(base, 'A'), 'fx')).toEqual({ input: 1, output: 2 })
    const panned = withPatch(base, 'A', PAN_PATCH)
    expect(graphEnds(panned, track(panned, 'A'), 'fx')).toEqual({ input: 2, output: 2 })
    const mono = setTrackLayout(panned, 'A', 'mono')
    expect(graphEnds(mono, track(mono, 'A'), 'fx')).toEqual({ input: 2, output: 1 })
  })

  it('gives an instrument’s own patch and a note graph none', () => {
    expect(graphEnds(base, track(base, 'A'), 'patch')).toBeUndefined()
    expect(graphEnds(base, track(base, 'A'), 'notes')).toBeUndefined()
    expect(graphEnds(base, 'master', 'notes')).toBeUndefined()
  })

  it('hands an audio track two channels, whatever its layout', () => {
    const sample = { id: 's'.repeat(64), name: 's', extension: 'wav', sampleRate: 48000, channels: 1, bytes: 44, durationSeconds: 1 }
    const project = addAudioTrackWithClip(base, sample)
    const audio = project.tracks.find((candidate) => candidate.kind === 'audio')!
    expect(graphEnds(project, audio, 'fx')).toEqual({ input: 2, output: 2 })
    const mono = setTrackLayout(project, audio.id, 'mono')
    expect(graphEnds(mono, mono.tracks.find((candidate) => candidate.id === audio.id)!, 'fx')).toEqual({ input: 2, output: 1 })
  })

  it('gives a return its board slot at its layout, and the master two', () => {
    expect(graphEnds(base, track(base, 'R'), 'fx')).toEqual({ input: 2, output: 2 })
    const mono = setTrackLayout(base, 'R', 'mono')
    expect(graphEnds(mono, track(mono, 'R'), 'fx')).toEqual({ input: 1, output: 1 })
    expect(graphEnds(base, 'master', 'fx')).toEqual({ input: 2, output: 2 })
  })

  it('gives a group bus its slot at the bus’s layout', () => {
    const grouped = setGroupBus({ ...base, groups: [{ id: 'g', name: 'G', colour: 'red' }] }, 'g', true)
    const bus = (project: Project) => project.groups!.find((group) => group.id === 'g') as Required<NonNullable<Project['groups']>[number]>
    expect(graphEnds(grouped, bus(grouped), 'fx')).toEqual({ input: 2, output: 2 })
    const mono = setGroupLayout(grouped, 'g', 'mono')
    expect(graphEnds(mono, bus(mono), 'fx')).toEqual({ input: 1, output: 1 })
  })
})
