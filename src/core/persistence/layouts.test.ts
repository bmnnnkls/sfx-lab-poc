import { describe, expect, it } from 'vitest'
import { addTrack, createReturnTrack } from '../project'
import { createDemoProject } from '../examples'
import { CURRENT_VERSION } from './format'
import { parseProject, serializeProject } from './project-file'

/** The I3a plan's step 6: the fields a layout adds to a saved project (ADR-0006 rule 5, ADR-0002 rule 2: no bump). */

const parseOk = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

/** A saved demo project with a return, changed by `change`, as text. Tracks have ids `t1`..`t3` and the return `r`. */
const saved = (change: (project: Record<string, any>) => void): string => {
  const project = JSON.parse(serializeProject(addTrack(createDemoProject(), createReturnTrack('Return A')))).project
  project.tracks = project.tracks.map((track: Record<string, unknown>, index: number) => ({ ...track, id: index === 3 ? 'r' : `t${index + 1}` }))
  change(project)
  return JSON.stringify({ format: 'sfx-lab-project', version: CURRENT_VERSION, project })
}

describe('layouts of tracks, returns and group buses', () => {
  it('keeps mono and drops stereo silently (the default is never saved) on a track and a return', () => {
    const { project, warnings } = parseOk(saved((p) => { p.tracks[0].layout = 'mono'; p.tracks[1].layout = 'stereo'; p.tracks[3].layout = 'mono' }))
    expect(warnings).toEqual([])
    expect(project.tracks.map((track) => track.layout)).toEqual(['mono', undefined, undefined, 'mono'])
    const written = JSON.parse(serializeProject(project)).project
    expect(written.tracks.map((track: { layout?: string }) => track.layout)).toEqual(['mono', undefined, undefined, 'mono'])
  })

  it('drops any other layout with a warning', () => {
    const { project, warnings } = parseOk(saved((p) => { p.tracks[0].layout = 'quad'; p.tracks[1].layout = 2; p.tracks[2].layout = { discrete: 3 } }))
    expect(project.tracks.every((track) => track.layout === undefined)).toBe(true)
    expect(warnings.filter((warning) => warning.includes('invalid layout dropped'))).toHaveLength(3)
  })

  it('keeps a group bus’s mono layout and drops the rest', () => {
    const groupOf = (layout: unknown) => ({ id: 'g', name: 'G', colour: 'red', bus: { volume: 0.5, sends: {}, layout } })
    const mono = parseOk(saved((p) => { p.tracks[0].groupId = 'g'; p.groups = [groupOf('mono')] }))
    expect(mono.project.groups?.[0]?.bus?.layout).toBe('mono')
    const odd = parseOk(saved((p) => { p.tracks[0].groupId = 'g'; p.groups = [groupOf('5.1')] }))
    expect(odd.project.groups?.[0]?.bus?.layout).toBeUndefined()
    expect(odd.warnings.some((warning) => warning.includes('invalid layout dropped'))).toBe(true)
  })

  it('keeps outputLayout stereo only: it is never saved, and any other value is dropped with a warning', () => {
    const stereo = parseOk(saved((p) => { p.outputLayout = 'stereo' }))
    expect(stereo.warnings).toEqual([])
    expect(stereo.project.outputLayout).toBeUndefined()
    const mono = parseOk(saved((p) => { p.outputLayout = 'mono' }))
    expect(mono.project.outputLayout).toBeUndefined()
    expect(mono.warnings.some((warning) => warning.includes('Output layout'))).toBe(true)
  })
})
