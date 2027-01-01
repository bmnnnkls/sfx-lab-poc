import { describe, expect, it } from 'vitest'
import { addTrack, createReturnTrack, createTrack, setGroupBus } from './index'
import { createDemoProject } from '../examples'
import { setGroupLayout } from './group-bus'
import { setTrackLayout } from './edit'
import type { Project } from './types'

/*
 * The layout setters behind the editor's Layout select (ADR-0006 rule 5, I3a step 7): one edit of the owner's `layout`, stereo
 * (the default) never saved, anything but mono and stereo refused.
 */

const fixture = (): Project => {
  let project: Project = { ...createDemoProject(), tracks: [], groups: undefined }
  project = addTrack(project, { ...createTrack('A', 4), id: 'A' })
  project = addTrack(project, { ...createReturnTrack('R'), id: 'R' })
  project = { ...project, groups: [{ id: 'g', name: 'G', colour: 'red' }], tracks: project.tracks.map((track) => (track.id === 'A' ? { ...track, groupId: 'g' } : track)) }
  return setGroupBus(project, 'g', true)
}

describe('setTrackLayout', () => {
  it('saves mono on a track and a return, and takes the key off again at stereo', () => {
    const base = fixture()
    for (const id of ['A', 'R']) {
      const mono = setTrackLayout(base, id, 'mono')
      expect(mono.tracks.find((track) => track.id === id)?.layout).toBe('mono')
      const back = setTrackLayout(mono, id, 'stereo')
      expect(back.tracks.find((track) => track.id === id)).toEqual(base.tracks.find((track) => track.id === id))
      expect('layout' in back.tracks.find((track) => track.id === id)!).toBe(false)
    }
  })

  it('keeps the same project when nothing changes, for a track that is not there, and refuses a layout the editor cannot offer', () => {
    const base = fixture()
    expect(setTrackLayout(base, 'A', 'stereo')).toBe(base)
    expect(setTrackLayout(base, 'missing', 'mono')).toBe(base)
    expect(setTrackLayout(base, 'A', 'quad' as never)).toBe(base)
    const mono = setTrackLayout(base, 'A', 'mono')
    expect(setTrackLayout(mono, 'A', 'mono')).toBe(mono)
  })
})

describe('setGroupLayout', () => {
  it('saves mono on a bus and takes the key off at stereo', () => {
    const base = fixture()
    const mono = setGroupLayout(base, 'g', 'mono')
    expect(mono.groups!.find((group) => group.id === 'g')!.bus!.layout).toBe('mono')
    expect(setGroupLayout(mono, 'g', 'stereo')).toEqual(base)
    expect('layout' in setGroupLayout(mono, 'g', 'stereo').groups![0]!.bus!).toBe(false)
  })

  it('keeps the same project for no change, a folder (no bus), an unknown group and a layout it cannot offer', () => {
    const base = fixture()
    expect(setGroupLayout(base, 'g', 'stereo')).toBe(base)
    expect(setGroupLayout(base, 'missing', 'mono')).toBe(base)
    expect(setGroupLayout(base, 'g', '5.1' as never)).toBe(base)
    const folder = setGroupBus(base, 'g', false)
    expect(setGroupLayout(folder, 'g', 'mono')).toBe(folder)
  })
})
