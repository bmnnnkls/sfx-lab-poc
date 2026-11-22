import { describe, expect, it } from 'vitest'
import { createModuleUse, createNode, type ModuleDefinition, type Patch, type PatchNode } from '../patch'
import { assetSignature, captureAsset } from '../preset'
import { createEmptyProject, editPatchAt, type InstrumentTrack, type Project } from '../project'
import { graphShape } from './clips'

/*
 * The switch in the structural signatures (I4b decision 15): `whenInactive === 'bypass'` in the `bypassed` slot both signatures
 * already have, until I6's bump, so every pinned signature and link holds (`shipped-signatures.test.ts`); `active` is a value and
 * never signed; a module's `bypass` pairs are signed only where it declares them.
 */

const inner: ModuleDefinition = {
  id: 'm', name: 'Tone', patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'f' }], connections: [] },
  inputs: [{ id: 'f:in', label: 'In', inner: { node: 'f', port: 'in' } }], outputs: [{ id: 'f:out', label: 'Out', inner: { node: 'f', port: 'out' } }], knobs: [],
}

/** One empty project, so the note graph's ids are the same in every signature compared. */
const base = createEmptyProject()

const projectWith = (nodes: readonly PatchNode[], modules: readonly ModuleDefinition[] = [inner]): Project =>
  editPatchAt({ ...base, modules: [...modules] }, { trackId: base.tracks[0]!.id }, (): Patch => ({ nodes, connections: [] }))

const owner = (project: Project) => ({ kind: 'track' as const, trackId: (project.tracks[0] as InstrumentTrack).id })
const asset = (project: Project) => assetSignature(captureAsset(project, { owner: owner(project), domain: 'patch' }))
const flat = (project: Project) => graphShape(project, owner(project), 'patch')!.signature

const gain = (extra: Partial<PatchNode> = {}): PatchNode => ({ ...createNode('gain', 0, 0), id: 'g', ...extra, params: { ...createNode('gain', 0, 0).params, ...extra.params } })
const use = (extra: Partial<PatchNode> = {}): PatchNode => ({ ...createModuleUse(inner, 0, 0), id: 'u', ...extra, params: { ...extra.params } })

describe('the switch in the signatures (I4b decision 15)', () => {
  it('a node\'s `whenInactive: bypass` fills the `bypassed` slot of both; `active` is never signed', () => {
    const plain = projectWith([gain()])
    expect(asset(plain)).toContain('"bypassed":false')
    expect(JSON.parse(flat(plain))[0][0][2]).toBe(false)
    const bypassed = projectWith([gain({ whenInactive: 'bypass' })])
    expect(asset(bypassed)).toBe(asset(plain).replace('"bypassed":false', '"bypassed":true'))
    expect(JSON.parse(flat(bypassed))[0][0][2]).toBe(true)
    // A value: on, off or absent sign alike, bypassed or not.
    for (const params of [{ active: 0 }, { active: 1 }]) {
      expect(asset(projectWith([gain({ params })]))).toBe(asset(plain))
      expect(flat(projectWith([gain({ params })]))).toBe(flat(plain))
      expect(asset(projectWith([gain({ params, whenInactive: 'bypass' })]))).toBe(asset(bypassed))
    }
  })

  it('a use\'s `whenInactive` is in the asset signature (it signs uses), not in the flat one; its `active` in neither', () => {
    const plain = projectWith([use()])
    const bypassed = projectWith([use({ whenInactive: 'bypass' })])
    expect(asset(bypassed)).not.toBe(asset(plain))
    expect(asset(bypassed)).toBe(asset(plain).replace('"moduleId":"m","stereo":false,"bypassed":false', '"moduleId":"m","stereo":false,"bypassed":true'))
    expect(flat(bypassed)).toBe(flat(plain))
    expect(asset(projectWith([use({ params: { active: 0 } })]))).toBe(asset(plain))
    expect(flat(projectWith([use({ params: { active: 0 } })]))).toBe(flat(plain))
  })

  it('a module\'s `bypass` pairs are signed only where it declares them', () => {
    const modules = (bypass?: ModuleDefinition['bypass']) => [{ ...inner, ...(bypass === undefined ? {} : { bypass }) }]
    const without = asset(projectWith([use()], modules()))
    const signed = JSON.parse(without)[2] as unknown[][]
    expect(signed[0]).toHaveLength(5)
    const declared = asset(projectWith([use()], modules([{ input: 'f:in', output: 'f:out' }])))
    expect(declared).not.toBe(without)
    expect((JSON.parse(declared)[2] as unknown[][])[0]).toEqual([...signed[0]!, [['f:in', 'f:out']]])
    expect(asset(projectWith([use()], modules([])))).not.toBe(without)
  })
})
