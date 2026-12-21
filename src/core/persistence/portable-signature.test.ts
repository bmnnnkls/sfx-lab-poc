import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { enumerateControlTargets } from '../control'
import { captureLibraryClip, emptyLibrary, insertLibraryClip, validateLibraryCatalog } from '../library'
import { createClip, createEmptyProject, createNote, type InstrumentTrack, type Project } from '../project'
import { assetSignature, captureAsset, recallProjectPreset } from '../preset'
import { parseProject } from './project-file'
import { canonicalPortableSignature } from './index'

const portableFixture = () => {
  let project: Project = createEmptyProject(), track = project.tracks[0] as InstrumentTrack
  const target = enumerateControlTargets(project).find(t => t.kind === 'graph' && t.owner.kind === 'track' && t.owner.trackId === track.id)
  if (!target || target.kind !== 'graph') throw new Error('Expected graph control target')
  const clip = { ...createClip('MIDI', 4, [createNote(60, 0, 1)]), automation: [{ id: 'lane', enabled: true, target, points: [] }] }
  track = { ...track, clips: [clip, ...track.clips.slice(1)] }
  project = { ...project, tracks: [track] }
  const catalog = captureLibraryClip(emptyLibrary(), project, track.id, clip.id, 'Clip', null)
  const item = catalog.items[0]!
  if (item.content.kind !== 'midi-clip') throw new Error('Expected MIDI clip')
  const lane = item.content.lanes[0]!
  if (lane.target.kind !== 'graph') throw new Error('Expected graph lane')
  return { project, track, clip, catalog, item, lane }
}

describe('a portable lane’s graph signature', () => {
  it('canonicalizes portable config and connection order while retaining flattened node order and indexes', () => {
    const unsorted = JSON.stringify([
      [
        ['control', null, null, [['z-key', 10], ['A-key', 1], ['a-key', 2]]],
        ['filter', null, null, null],
        ['switch', 2, null, [['offValue', 0], ['mode', 1]]],
      ],
      [[1, 'out', 0, 'value'], [2, 'out', 1, 'in']],
    ])
    const canonical = canonicalPortableSignature(unsorted)
    const [nodes, connections] = JSON.parse(canonical)
    expect(nodes.map((node: unknown[]) => node[0])).toEqual(['control', 'filter', 'switch'])
    expect(nodes[0]![3]).toEqual([['A-key', 1], ['a-key', 2], ['z-key', 10]])
    expect(connections).toEqual([[1, 'out', 0, 'value'], [2, 'out', 1, 'in']])
    expect(canonicalPortableSignature(JSON.stringify([nodes, [...connections].reverse()]))).toBe(canonical)

    const malformed = [
      [[['filter', null, null, null]], [[1, 'out', 0, 'in']]],
      [[['control', null, null, [['min', 1], ['min', 2]]]], []],
      [[['control', null, null, [['min', 'bad']]]], []],
    ]
    for (const value of malformed) expect(() => canonicalPortableSignature(JSON.stringify(value))).toThrow(/portable graph signature/)
  })

  it('takes a node as its type, its channel override, its `whenInactive` and its configuration, and nothing else', () => {
    const signature = (node: unknown[]) => JSON.stringify([[node], []])
    for (const count of [1, 2, 3, 4, 16]) {
      expect(JSON.parse(canonicalPortableSignature(signature(['filter', count, null, null])))[0][0]).toEqual(['filter', count, null, null])
    }
    expect(JSON.parse(canonicalPortableSignature(signature(['gain', null, 'bypass', null])))[0][0]).toEqual(['gain', null, 'bypass', null])
    expect(JSON.parse(canonicalPortableSignature(signature(['control', 1, null, [['min', 2], ['max', 1]]])))[0][0]).toEqual(['control', 1, null, [['max', 1], ['min', 2]]])
    // The XY pad is configured: its ranges are in its signature, sorted.
    expect(JSON.parse(canonicalPortableSignature(signature(['xyPad', null, null, [['yMin', 0], ['xMax', 1]]])))[0][0]).toEqual(['xyPad', null, null, [['xMax', 1], ['yMin', 0]]])
    const malformed: unknown[][] = [
      ['filter', false, false, null], // the shape before catalog 3: `stereo` and `bypassed`
      ['filter', false, false, null, 4],
      ['filter', 0, null, null],
      ['filter', 17, null, null],
      ['filter', 1.5, null, null],
      ['filter', '4', null, null],
      ['filter', null, 'off', null],
      ['filter', null, true, null],
      ['filter', null, null, []],
      ['xyPad', null, null, null],
      ['filter', null, null, null, 1],
      ['filter', null, null],
    ]
    for (const node of malformed) expect(() => canonicalPortableSignature(signature(node)), JSON.stringify(node)).toThrow(/portable graph signature/)
  })

  it('strict catalog validation rejects opaque current portable signatures', () => {
    const { catalog, item, lane } = portableFixture()
    const opaque = { ...catalog, items: [{ ...item, content: { ...item.content, lanes: [{ ...lane, graphSignature: 'opaque' }] } }] }
    expect(() => validateLibraryCatalog(opaque)).toThrow(/portable|signature|Invalid library/)
  })

  it('strict catalog validation rejects a lane whose index or node type does not match its signature', () => {
    const { catalog, item, lane } = portableFixture()
    if (item.content.kind !== 'midi-clip') throw new Error('Expected MIDI clip')
    expect(validateLibraryCatalog(catalog)).toBe(catalog)
    const badIndex = { ...catalog, items: [{ ...item, content: { ...item.content, lanes: [{ ...lane, nodeIndex: 9999 }] } }] }
    const badType = { ...catalog, items: [{ ...item, content: { ...item.content, lanes: [{ ...lane, target: { ...lane.target, nodeType: 'forged' } }] } }] }
    expect(() => validateLibraryCatalog(badIndex)).toThrow(/portable signature/)
    expect(() => validateLibraryCatalog(badType)).toThrow(/portable signature/)
  })

  it('a validated portable clip inserts its lane into a compatible destination', () => {
    const { project, track, catalog } = portableFixture()
    const validated = validateLibraryCatalog(catalog)
    const inserted = insertLibraryClip(project, validated, validated.items[0]!, track.id, 1)
    expect(inserted.issues).toEqual([])
    const destination = inserted.project.tracks.find(t => t.id === track.id) as InstrumentTrack
    expect(destination.clips[1]?.automation).toHaveLength(1)
  })
})

describe('asset signatures in a project file', () => {
  it('reads a project fixture, recomputes its signatures, and recalls its preset', () => {
    const raw = JSON.parse(readFileSync(new URL('./fixtures/v16-presets.sfxlab.json', import.meta.url), 'utf8'))
    const oldSignature = raw.project.assetRevisions[0].signature
    const parsed = parseProject(JSON.stringify(raw))
    if (!parsed.ok) throw new Error(parsed.error)
    expect(typeof oldSignature).toBe('string')
    expect(parsed.project.assetRevisions?.[0]?.signature).toBe(assetSignature(parsed.project.assetRevisions![0]!.payload))
    const preset = parsed.project.presets?.[0]
    if (!preset) throw new Error('Fixture has no preset')
    expect(recallProjectPreset(parsed.project, preset).issues).toEqual([])
  })

  it('asset signatures never call localeCompare', () => {
    const project = createEmptyProject(), track = project.tracks[0] as InstrumentTrack
    const payload = captureAsset(project, { owner: { kind: 'track', trackId: track.id }, domain: 'patch' })
    const spy = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(() => { throw new Error('localeCompare must not be used') })
    try {
      expect(assetSignature(payload)).toContain('"instrument"')
    } finally {
      spy.mockRestore()
    }
  })
})
