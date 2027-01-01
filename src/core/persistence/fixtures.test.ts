import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { describeNode } from '../patch'
import { type InstrumentTrack, type Project, defaultVoiceSettings } from '../project'
import { parseProject, serializeProject } from './project-file'

/*
 * The committed fixtures hold the one shape v16 has (ADR-0002 rule 2; I6 decision 2): each reads with no repair and is written
 * back, as an export writes it (`serializeProject(project, 2)`), byte for byte. The sanitizer reports most repairs as warnings
 * but makes some silently (a field it does not know dropped, a default filled in, a pin of a removed track left out), so the
 * byte-for-byte comparison is what proves a silent one did not happen. `scripts/resave-fixtures.ts` saves the fixtures again
 * when what the writer writes changes on purpose. A shape the branch wrote before v16's final one has no reader of its own.
 */

const FIXTURES = new URL('./fixtures/', import.meta.url)
const NAMES = readdirSync(FIXTURES).filter((name) => name.endsWith('.sfxlab.json')).sort()
const text = (name: string) => readFileSync(new URL(name, FIXTURES), 'utf8')

const parseOk = (source: string) => {
  const result = parseProject(source)
  if (!result.ok) throw new Error(result.error)
  return result
}

const instrument = (project: Project, at = 0) => project.tracks[at] as InstrumentTrack
const RES_DEFAULT = describeNode({ id: 'f', type: 'filter', x: 0, y: 0, params: {} })!.params.find((spec) => spec.id === 'res')!.default

describe('the committed fixtures', () => {
  it('are read below, every file in the folder, the final one among them', () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(18)
    expect(NAMES).toContain('v16-final.sfxlab.json')
  })

  it.each(NAMES)('%s reads with no warning and writes back byte for byte', (name) => {
    const saved = text(name)
    const { project, warnings } = parseOk(saved)
    expect(warnings).toEqual([])
    expect(serializeProject(project, 2)).toBe(saved)
  })
})

describe('the final fixture', () => {
  const { project } = parseOk(text('v16-final.sfxlab.json'))
  const track = instrument(project)
  const nodeOf = (type: string) => track.patch.nodes.find((node) => node.type === type)!

  it('holds a route of each polarity with its depth', () => {
    const filter = nodeOf('filter')
    const routes = track.patch.connections.filter((wire) => wire.role === 'route')
    expect(routes.map((wire) => [track.patch.nodes.find((node) => node.id === wire.from.node)!.type, wire.to.node, wire.to.port, wire.depth, wire.polarity])).toEqual([
      ['lfo', filter.id, 'param:cutoff', -0.25, 'bipolar'],
      ['envelope', filter.id, 'param:cutoff', 0.5, 'unipolar'],
    ])
  })

  it('holds a unison in the voice settings and a filter with `res`', () => {
    expect(track.voices).toEqual({ ...defaultVoiceSettings(6), unison: { lanes: 3, detune: 15, spread: 0.6, blend: 0.8 } })
    expect(nodeOf('filter').params.res).toBe(0.4)
    expect(nodeOf('filter').params).not.toHaveProperty('resonance')
  })

  it('holds a quality, a tuning file, the project\'s tuning and a track\'s, and a layout', () => {
    expect(project.quality).toBe('high')
    expect(project.tunings?.map((file) => file.name)).toEqual(['Just major'])
    expect(project.tuning).toEqual({ kind: '12tet', a4: 432 })
    expect(track.tuning).toEqual({ kind: 'scala', tuningId: project.tunings![0]!.id })
    expect(track.layout).toBe('mono')
  })

  it('holds a node switched off and bypassed', () => {
    const delay = nodeOf('delay')
    expect(delay.params.active).toBe(0)
    expect(delay.whenInactive).toBe('bypass')
  })
})

/*
 * What the reader does with a shape the branch wrote before v16's final one: what it does with any field it does not know, or
 * with a value of the wrong kind. Both are repaired, silently: no warning, and the file loads.
 */
describe('a shape of v16 before its final one', () => {
  const final = () => JSON.parse(text('v16-final.sfxlab.json')) as { project: { tracks: Record<string, unknown>[] } }
  const filterOf = (file: ReturnType<typeof final>) =>
    (file.project.tracks[0]!.patch as { nodes: { type: string; params: Record<string, number> }[] }).nodes.find((node) => node.type === 'filter')!
  const withFilterParam = (name: string) => {
    const file = final()
    const filter = filterOf(file)
    delete filter.params.res
    filter.params[name] = 4
    return JSON.stringify(file)
  }

  it('a filter\'s `resonance` is repaired as any unknown parameter: dropped silently, `res` at its default', () => {
    const resonance = parseOk(withFilterParam('resonance'))
    expect(resonance.warnings).toEqual([])
    const filter = instrument(resonance.project).patch.nodes.find((node) => node.type === 'filter')!
    expect(filter.params).not.toHaveProperty('resonance')
    expect(filter.params.res).toBe(RES_DEFAULT)
    // The same as a parameter the filter never had, and the rest of the file as it is.
    expect(resonance.project).toEqual(parseOk(withFilterParam('notAParameter')).project)
    const expected = JSON.parse(text('v16-final.sfxlab.json'))
    filterOf(expected).params.res = RES_DEFAULT
    expect(serializeProject(resonance.project, 2)).toBe(JSON.stringify(expected, null, 2))
  })

  it('a plain-number `voices` is repaired as a value of the wrong kind: silently, the track and a preset revision take the default settings', () => {
    const file = final()
    file.project.tracks[0]!.voices = 1
    const number = parseOk(JSON.stringify(file))
    expect(number.warnings).toEqual([])
    expect(instrument(number.project).voices).toEqual(defaultVoiceSettings())
    file.project.tracks[0]!.voices = 'one'
    expect(number.project).toEqual(parseOk(JSON.stringify(file)).project)

    const presets = JSON.parse(text('v16-presets.sfxlab.json')) as { project: { assetRevisions: { payload: Record<string, unknown> }[] } }
    const revision = presets.project.assetRevisions.find((entry) => entry.payload.kind === 'instrument')!
    revision.payload.voices = 1
    const read = parseOk(JSON.stringify(presets))
    expect(read.warnings).toEqual([])
    expect(read.project.assetRevisions!.find((entry) => entry.payload.kind === 'instrument')!.payload).toMatchObject({ voices: defaultVoiceSettings() })
  })
})
