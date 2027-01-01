import { describe, expect, it } from 'vitest'
import { type InstrumentTrack, importTuning, setProjectTuning, setTrackTuning } from '../project'
import { createDemoProject } from '../examples'
import { CURRENT_VERSION } from './format'
import { parseProject, serializeProject } from './project-file'

/** The I3b plan's step 7: the fields a tuning adds to a saved project (ADR-0003 "Pitch", ADR-0002 rule 2: read under the same version, no bump). */

const JUST = `!\njust\n 12\n 16/15\n 9/8\n 6/5\n 5/4\n 4/3\n 45/32\n 3/2\n 8/5\n 5/3\n 9/5\n 15/8\n 2/1\n`
const WHITE = `12\n0\n127\n60\n69\n440\n12\n0\nx\n2\nx\n4\n5\nx\n7\nx\n9\nx\n11\n`

const parseOk = (text: string) => {
  const result = parseProject(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

/** A saved demo project, changed by `change`, as text. */
const saved = (change: (project: Record<string, any>) => void): string => {
  const project = JSON.parse(serializeProject(createDemoProject())).project
  change(project)
  return JSON.stringify({ format: 'sfx-lab-project', version: CURRENT_VERSION, project })
}

const entry = (id: string, extra: Record<string, unknown> = {}) => ({ id, name: `Tuning ${id}`, scl: JUST, ...extra })

describe('a saved project\'s tunings', () => {
  it('reads an old file, with none of the fields, as 12-TET at 440 Hz with no files, under the same version', () => {
    const { project, warnings } = parseOk(saved(() => undefined))
    expect(warnings).toEqual([])
    expect(project.tunings).toBeUndefined()
    expect(project.tuning).toBeUndefined()
    expect(project.tracks.every((track) => !('tuning' in track))).toBe(true)
    const written = JSON.parse(serializeProject(project))
    expect(written.version).toBe(CURRENT_VERSION)
    expect('tunings' in written.project || 'tuning' in written.project).toBe(false)
  })

  it('keeps valid files and choices, and round-trips them', () => {
    const { project: filed, id } = (() => {
      const result = importTuning(createDemoProject(), 'White keys', JUST, WHITE)
      if (!result.ok) throw new Error(result.error)
      return result.value
    })()
    const project = setTrackTuning(setProjectTuning(filed, { kind: '12tet', a4: 432 }), filed.tracks[0]!.id, { kind: 'scala', tuningId: id })
    const { project: read, warnings } = parseOk(serializeProject(project))
    expect(warnings).toEqual([])
    expect(read.tunings).toEqual([{ id, name: 'White keys', scl: JUST, kbm: WHITE }])
    expect(read.tuning).toEqual({ kind: '12tet', a4: 432 })
    expect((read.tracks[0] as InstrumentTrack).tuning).toEqual({ kind: 'scala', tuningId: id })
    // The same project again (the field order of the text differs, the content does not).
    expect(JSON.parse(serializeProject(read))).toEqual(JSON.parse(serializeProject(project)))
  })

  it('drops a file whose texts do not parse, with a warning that says why, and keeps the others', () => {
    const { project, warnings } = parseOk(saved((p) => { p.tunings = [entry('a'), entry('b', { scl: 'not a scale' }), entry('c', { kbm: '12\n' }), entry('d', { kbm: WHITE })] }))
    expect(project.tunings?.map((file) => file.id)).toEqual(['a', 'd'])
    expect(warnings).toEqual([expect.stringMatching(/Tuning "Tuning b": dropped, Scale: /), expect.stringMatching(/Tuning "Tuning c": dropped, Mapping: /)])
  })

  it('drops a file whose cents overflow, with a warning, and keeps a file whose far keys are out of range', () => {
    const { project, warnings } = parseOk(saved((p) => { p.tunings = [entry('a'), entry('inf', { scl: `d\n1\n ${'9'.repeat(400)}.0\n` }), entry('far', { scl: 'd\n1\n 2/1\n' })] }))
    expect(project.tunings?.map((file) => file.id)).toEqual(['a', 'far'])
    expect(warnings).toEqual([expect.stringMatching(/"Tuning inf": dropped, Scale: Line \d+.*out of range/)])
  })

  it('drops an entry that is malformed, without an id, a repeat, with texts that are not text, or past the limit', () => {
    const many = Array.from({ length: 70 }, (_, index) => entry(`f${index}`))
    const { project, warnings } = parseOk(saved((p) => { p.tunings = [entry('a'), 'nope', entry(''), entry('a'), { id: 'x', scl: 5 }, { id: 'y', scl: JUST, kbm: 7 }, ...many] }))
    expect(project.tunings).toHaveLength(64)
    expect(project.tunings?.[0]?.id).toBe('a')
    expect(warnings.some((warning) => /malformed tuning/.test(warning))).toBe(true)
    expect(warnings.filter((warning) => /no usable id/.test(warning))).toHaveLength(2)
    expect(warnings.filter((warning) => /not text/.test(warning))).toHaveLength(2)
    expect(warnings.some((warning) => /at most 64/.test(warning))).toBe(true)
  })

  it('names a file by its id when it has no name, and cuts a long one', () => {
    const { project } = parseOk(saved((p) => { p.tunings = [{ id: 'a', scl: JUST }, { id: 'b', name: 'n'.repeat(200), scl: JUST }] }))
    expect(project.tunings?.map((file) => file.name)).toEqual(['Tuning 1', 'n'.repeat(60)])
  })

  it('reads a non-list as no files', () => {
    expect(parseOk(saved((p) => { p.tunings = 'many' })).project.tunings).toBeUndefined()
    expect(parseOk(saved((p) => { p.tunings = [] })).project.tunings).toBeUndefined()
  })

  it('falls back to the default for a project choice that is not valid, with a warning: 12-TET at 440 Hz', () => {
    for (const choice of [{ kind: '12tet' }, { kind: '12tet', a4: 'high' }, { kind: '12tet', a4: 399.9 }, { kind: '12tet', a4: 480.1 }, { kind: '12tet', a4: null }, { kind: 'scala' }, { kind: 'scala', tuningId: '' }, { kind: 'scala', tuningId: 5 }, { kind: 'just' }, 'scala', 440, [], null]) {
      const { project, warnings } = parseOk(saved((p) => { p.tuning = choice }))
      expect(project.tuning, JSON.stringify(choice)).toBeUndefined()
      expect(warnings, JSON.stringify(choice)).toEqual([expect.stringMatching(/^The project: invalid tuning dropped; it plays 12-TET at 440 Hz/)])
    }
  })

  it('keeps a 12-TET reference from 400 to 480 Hz, both ends included', () => {
    for (const a4 of [400, 415, 432, 440, 466.16, 480]) expect(parseOk(saved((p) => { p.tuning = { kind: '12tet', a4 } })).project.tuning).toEqual({ kind: '12tet', a4 })
  })

  it('drops a Scala choice that names a file the project does not hold, a dropped one included', () => {
    const { project, warnings } = parseOk(saved((p) => { p.tunings = [entry('a', { scl: 'bad' })]; p.tuning = { kind: 'scala', tuningId: 'a' }; p.tracks[0].tuning = { kind: 'scala', tuningId: 'zzz' } }))
    expect(project.tuning).toBeUndefined()
    expect((project.tracks[0] as InstrumentTrack).tuning).toBeUndefined()
    expect(warnings.filter((warning) => /not in the project/.test(warning))).toHaveLength(2)
  })

  it('falls back to following the project for a track choice that is not valid, and keeps a valid one', () => {
    const { project, warnings } = parseOk(saved((p) => {
      p.tunings = [entry('a')]
      p.tracks[0].tuning = { kind: '12tet', a4: 5 }
      p.tracks[1].tuning = { kind: 'scala', tuningId: 'a' }
      p.tracks[2].tuning = { kind: '12tet', a4: 432 }
    }))
    expect(project.tracks.map((track) => (track as InstrumentTrack).tuning)).toEqual([undefined, { kind: 'scala', tuningId: 'a' }, { kind: '12tet', a4: 432 }])
    expect(warnings).toEqual([expect.stringMatching(/invalid tuning dropped; it follows the project/)])
  })

  it('keeps a node\'s tuning file on a Tuning node, and no other node\'s', () => {
    const { project } = parseOk(saved((p) => {
      p.tracks[0].patch.nodes.push({ id: 'tn', type: 'tuning', x: 0, y: 0, params: {}, tuningId: 'a' }, { id: 'tx', type: 'tuning', x: 0, y: 0, params: {}, tuningId: 7 })
      p.tracks[0].patch.nodes[0].tuningId = 'a'
    }))
    const nodes = (project.tracks[0] as InstrumentTrack).patch.nodes
    expect(nodes.find((node) => node.id === 'tn')?.tuningId).toBe('a')
    expect(nodes.find((node) => node.id === 'tx')?.tuningId).toBeUndefined()
    expect(nodes.filter((node) => node.type !== 'tuning').every((node) => node.tuningId === undefined)).toBe(true)
  })
})
