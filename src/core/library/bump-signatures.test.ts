import { describe, expect, it } from 'vitest'
import { createNode, type Patch, type PatchNode } from '../patch'
import { canonicalPortableSignature, parseProject, serializeProject } from '../persistence'
import { assetSignature, captureAsset } from '../preset'
import { createEmptyProject, editPatchAt, type InstrumentTrack, type Project } from '../project'
import { graphShape } from './clips'

/*
 * What catalog and bundle 3 sign that 2 did not tell apart, or signed in another shape: a node's channel override under its own
 * key, its `whenInactive` under its own, and an XY pad's ranges (its type is `xyPad`, where 2 tested `'xy'`). Each of the three signature
 * functions: the preset and link signature (`assetSignature`), a lane's graph signature (`graphShape`) and its canonical form in
 * a bundle (`canonicalPortableSignature`, which a bundle's lane must already be in).
 */

/** One empty project, so the note graph's ids are the same in every signature compared. */
const base = createEmptyProject()
const owner = { kind: 'track' as const, trackId: (base.tracks[0] as InstrumentTrack).id }

const node = (type: string, id: string, extra: Partial<PatchNode> = {}): PatchNode => {
  const made = createNode(type, 0, 0)
  return { ...made, id, ...extra, params: { ...made.params, ...extra.params } }
}

/** A sound patch of a filter, a gain and an XY pad, each changed by `change` where given. */
const projectWith = (change: { filter?: Partial<PatchNode>; gain?: Partial<PatchNode>; pad?: Partial<PatchNode> } = {}): Project =>
  editPatchAt(base, { trackId: owner.trackId }, (patch): Patch => ({
    nodes: [...patch.nodes, node('filter', 'f', change.filter), node('gain', 'g', change.gain), node('xyPad', 'pad', change.pad)],
    connections: patch.connections,
  }))

/** The three signatures of the sound patch. */
const signatures = (project: Project) => {
  const lane = graphShape(project, owner, 'patch')!.signature
  return { asset: assetSignature(captureAsset(project, { owner, domain: 'patch' })), lane, portable: canonicalPortableSignature(lane) }
}

const pairs: ReadonlyArray<[string, Project, Project]> = [
  ['channels: auto and 2', projectWith(), projectWith({ filter: { channels: 2 } })],
  ['channels: 1 and 2', projectWith({ filter: { channels: 1 } }), projectWith({ filter: { channels: 2 } })],
  ['channels: 2 and 4', projectWith({ filter: { channels: 2 } }), projectWith({ filter: { channels: 4 } })],
  ['whenInactive: off and bypass', projectWith(), projectWith({ filter: { whenInactive: 'bypass' } })],
  ['an XY pad\'s x range', projectWith(), projectWith({ pad: { params: { xMax: 10 } } })],
  ['an XY pad\'s y range', projectWith(), projectWith({ pad: { params: { yMin: -1 } } })],
  ['an XY pad\'s step', projectWith(), projectWith({ pad: { params: { yStep: 0.25 } } })],
]

describe('the signatures at catalog 3', () => {
  it.each(pairs)('two graphs that differ only in %s sign differently, in each of the three', (_name, a, b) => {
    const [one, two] = [signatures(a), signatures(b)]
    expect(one.asset).not.toBe(two.asset)
    expect(one.lane).not.toBe(two.lane)
    expect(one.portable).not.toBe(two.portable)
    // A lane's signature is already in the bundle's canonical form.
    expect(one.portable).toBe(one.lane)
    expect(two.portable).toBe(two.lane)
  })

  it('two graphs that are the same sign the same, and an XY pad\'s position is a value, as a knob\'s', () => {
    expect(signatures(projectWith({ filter: { channels: 4, whenInactive: 'bypass' } }))).toEqual(signatures(projectWith({ filter: { channels: 4, whenInactive: 'bypass' } })))
    // Its x and y, and the filter's cutoff, are values: they do not sign.
    expect(signatures(projectWith({ pad: { params: { x: 0.1, y: 0.9 } }, filter: { params: { cutoff: 300 } } }))).toEqual(signatures(projectWith()))
  })

  it('signs a channel override and `whenInactive` under their own keys, and nothing of `stereo` or `bypassed`', () => {
    const { asset, lane } = signatures(projectWith({ filter: { channels: 2, whenInactive: 'bypass' } }))
    expect(asset).toContain('{"id":"f","type":"filter","channels":2,"whenInactive":"bypass"}')
    expect(asset).not.toMatch(/"stereo"|"bypassed"/)
    expect(JSON.parse(lane)[0]).toContainEqual(['filter', 2, 'bypass', null])
    // Where neither is set, neither is signed: `null` in the lane's slots, no key in the asset's.
    const plain = signatures(projectWith())
    expect(plain.asset).toContain('{"id":"f","type":"filter"}')
    expect(JSON.parse(plain.lane)[0]).toContainEqual(['filter', null, null, null])
    // The XY pad's configuration is there, its x and y not.
    const pad = (JSON.parse(plain.lane)[0] as unknown[][]).find((entry) => entry[0] === 'xyPad')!
    expect((pad[3] as [string, number][]).map(([key]) => key).sort()).toEqual(['xCurve', 'xDefault', 'xMax', 'xMin', 'xStep', 'yCurve', 'yDefault', 'yMax', 'yMin', 'yStep'])
  })

  it('a graph signs the same after a save and a reload', () => {
    const project = projectWith({ filter: { channels: 1, whenInactive: 'bypass' }, pad: { params: { xMin: -2, xMax: 2, yStep: 0.5 } } })
    const read = parseProject(serializeProject(project))
    if (!read.ok) throw new Error(read.error)
    expect(read.warnings).toEqual([])
    const reloaded = (read.project.tracks[0] as InstrumentTrack).patch.nodes.find((n) => n.id === 'f')!
    expect([reloaded.channels, reloaded.whenInactive]).toEqual([1, 'bypass'])
    expect(signatures(read.project)).toEqual(signatures(project))
  })
})
