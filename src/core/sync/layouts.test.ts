import { describe, expect, it } from 'vitest'
import { addTrack, createReturnTrack, groupTrack, setGroupBus } from '../project'
import { createDemoProject } from '../examples'
import type { Project } from '../project'
import { diffProject } from './diff-project'

/** The I3a plan's step 6: a layout change reaches the engine as a rebuild of the graph at the new width (ADR-0010). */

const withLayout = (project: Project, index: number, layout: 'mono' | 'stereo'): Project => ({
  ...project,
  tracks: project.tracks.map((track, at) => (at === index ? { ...track, layout } : track)),
})

describe('layouts in the diff', () => {
  it('a track added in mono carries it, a stereo one carries none', () => {
    const base = createDemoProject()
    const added = diffProject(base, withLayout(addTrack(base, createReturnTrack('R')), base.tracks.length, 'mono')).filter((command) => command.type === 'track/add')
    expect(added).toMatchObject([{ kind: 'return', layout: 'mono' }])
    const stereo = diffProject(base, addTrack(base, createReturnTrack('R'))).filter((command) => command.type === 'track/add')
    expect(stereo[0]).not.toHaveProperty('layout')
  })

  it('a track whose layout changes gets a setLayout with its graph, and nothing else rebuilds', () => {
    const base = createDemoProject()
    const commands = diffProject(base, withLayout(base, 0, 'mono'))
    expect(commands).toMatchObject([{ type: 'track/setLayout', trackId: base.tracks[0]!.id, layout: 'mono', graph: { nodes: expect.any(Array) } }])
    expect(diffProject(withLayout(base, 0, 'mono'), base)).toMatchObject([{ type: 'track/setLayout', layout: 'stereo' }])
    expect(diffProject(base, withLayout(base, 0, 'stereo'))).toEqual([])
  })

  it('a group bus’s layout change is a setLayout on the bus, and a bus added in mono carries it', () => {
    const demo = createDemoProject()
    const { project, groupId } = groupTrack(demo, demo.tracks[0]!.id)
    expect(groupId).not.toBeNull()
    const base = setGroupBus(project, groupId!, true)
    const monoBus = (project: Project): Project => ({ ...project, groups: project.groups!.map((group) => ({ ...group, bus: { ...group.bus!, layout: 'mono' as const } })) })
    expect(diffProject(base, monoBus(base))).toMatchObject([{ type: 'track/setLayout', trackId: groupId, layout: 'mono' }])
    expect(diffProject(null, monoBus(base)).filter((command) => command.type === 'track/add' && command.kind === 'group')).toMatchObject([{ layout: 'mono' }])
  })
})
