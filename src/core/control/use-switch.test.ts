import { describe, expect, it } from 'vitest'
import { compileAutomation, setClipAutomation } from '../automation'
import { connect, createModuleUse, createNode, describeNode, type ModuleDefinition, noteGraphFrom, type Patch } from '../patch'
import { captureSnapshot, morphSnapshots, recallSnapshot } from '../preset'
import { createClip, createEmptyProject, editPatchAt, type InstrumentTrack, type Project } from '../project'
import { editControlBase } from './edit'
import { controlTargetForGraphParam } from './graph-param'
import { enumerateAutomationTargets, enumerateControlTargets, resolveControlTarget } from './resolve'
import { type ControlTarget, controlTargetKey } from './types'

/*
 * A module use's `active` as a control target (ADR-0008 rule 12, I4b step 1), booleans holding at a morph's midpoint (ADR-0008
 * rule 1), and the nodes that have no switch (I4b decision 25).
 */

type GraphTarget = Extract<ControlTarget, { kind: 'graph' }>

/** An inner module (a filter) used inside an outer one (a gain and the inner use), the outer used twice on an instrument. */
const setup = () => {
  let project = createEmptyProject()
  const track = project.tracks[0] as InstrumentTrack
  const inner: ModuleDefinition = {
    id: 'inner', name: 'Tone', patch: { nodes: [{ ...createNode('filter', 0, 0), id: 'f' }], connections: [] },
    inputs: [{ id: 'f:in', label: 'In', inner: { node: 'f', port: 'in' } }], outputs: [{ id: 'f:out', label: 'Out', inner: { node: 'f', port: 'out' } }], knobs: [],
  }
  const outer: ModuleDefinition = {
    id: 'outer', name: 'Layer', patch: { nodes: [{ ...createNode('gain', 0, 0), id: 'g' }, { ...createModuleUse(inner, 0, 0), id: 'tone' }], connections: [] },
    inputs: [], outputs: [], knobs: [],
  }
  const patch: Patch = { nodes: [{ ...createModuleUse(outer, 0, 0), id: 'a' }, { ...createModuleUse(outer, 0, 0), id: 'b' }], connections: [] }
  project = editPatchAt({ ...project, modules: [inner, outer] }, { trackId: track.id }, () => patch)
  const owner = { kind: 'track' as const, trackId: track.id }
  const use = (nodeId: string, path: GraphTarget['path'] = []): GraphTarget => ({ kind: 'graph', owner, domain: 'patch', path, nodeId, nodeType: 'module', paramId: 'active' })
  return { project, trackId: track.id, owner, use, scope: { owner, domain: 'patch' as const } }
}

const keys = (targets: readonly ControlTarget[]) => targets.map(controlTargetKey)
const patchOf = (project: Project) => (project.tracks[0] as InstrumentTrack).patch

describe("a module use's active", () => {
  it('is enumerated for every use at any depth, before what is inside it, as a control and an automation target', () => {
    const { project, use } = setup()
    const nested = (at: string) => use('tone', [{ nodeId: at, moduleId: 'outer' }])
    for (const targets of [enumerateControlTargets(project), enumerateAutomationTargets(project)]) {
      const all = keys(targets)
      for (const target of [use('a'), use('b'), nested('a'), nested('b')]) expect(all).toContain(controlTargetKey(target))
      expect(all.indexOf(controlTargetKey(use('a')))).toBeLessThan(all.indexOf(controlTargetKey(nested('a'))))
    }
    // The use's knobs are its inner nodes' targets: the use itself has no other.
    expect(enumerateControlTargets(project).filter((target) => target.kind === 'graph' && target.nodeType === 'module').every((target) => target.kind === 'graph' && target.paramId === 'active')).toBe(true)
  })

  it('resolves as a switch: on when nothing is stored, held at a morph, automatable until a wire drives it', () => {
    const { project, use, trackId } = setup()
    expect(resolveControlTarget(project, use('a'))).toMatchObject({ status: 'available', baseValue: 1, automatable: true, interpolation: 'hold', spec: { id: 'active', bindingsOnly: true } })
    expect(resolveControlTarget(project, { ...use('a'), paramId: 'gain' })).toMatchObject({ status: 'missing' })
    // A wire into the use's socket drives it (the socket is the use's own, ADR-0008 rule 12).
    const wired = editPatchAt(project, { trackId }, (patch, modules) => connect({ ...patch, nodes: [...patch.nodes, { ...createNode('control', 0, 0), id: 'k' }] }, { node: 'k', port: 'out' }, { node: 'a', port: 'param:active' }, { modules }))
    expect(patchOf(wired).connections).toHaveLength(1)
    expect(resolveControlTarget(wired, use('a'))).toMatchObject({ status: 'available', automatable: false })
    expect(describeNode(patchOf(project).nodes[0]!, project.modules)!.inputs.map((port) => port.id)).toEqual(['param:active'])
  })

  it('is edited in the use\'s params at the root and as a control value inside another use, each use on its own', () => {
    const { project, use } = setup()
    const top = editControlBase(project, use('a'), 0)
    expect(top.status).toBe('applied')
    expect(patchOf(top.project).nodes.find((node) => node.id === 'a')!.params.active).toBe(0)
    expect(patchOf(top.project).nodes.find((node) => node.id === 'b')!.params.active).toBeUndefined()
    const inside = editControlBase(project, use('tone', [{ nodeId: 'b', moduleId: 'outer' }]), 0).project
    expect(inside.controlValues).toEqual([{ target: use('tone', [{ nodeId: 'b', moduleId: 'outer' }]), value: 0 }])
    expect(inside.modules).toBe(project.modules)
    expect(resolveControlTarget(inside, use('tone', [{ nodeId: 'b', moduleId: 'outer' }]))).toMatchObject({ baseValue: 0 })
    expect(resolveControlTarget(inside, use('tone', [{ nodeId: 'a', moduleId: 'outer' }]))).toMatchObject({ baseValue: 1 })
  })

  it('is captured in a snapshot, recalled, and morphed holding to the midpoint', () => {
    const { project, use, scope } = setup()
    const nested = use('tone', [{ nodeId: 'a', moduleId: 'outer' }])
    const on = captureSnapshot(project, scope, 'On')
    const offProject = editControlBase(editControlBase(project, use('a'), 0).project, nested, 0).project
    const off = captureSnapshot(offProject, scope, 'Off')
    const value = (snapshot: typeof on, target: GraphTarget) => snapshot.values.find((entry) => controlTargetKey(entry.target) === controlTargetKey(target))?.value
    expect([value(on, use('a')), value(on, nested), value(off, use('a')), value(off, nested)]).toEqual([1, 1, 0, 0])
    const recalled = recallSnapshot(offProject, on)
    expect(recalled.issues).toEqual([])
    expect(patchOf(recalled.project).nodes.find((node) => node.id === 'a')!.params.active).toBe(1)
    expect(resolveControlTarget(recalled.project, nested)).toMatchObject({ baseValue: 1 })
    for (const [amount, expected] of [[0, 1], [0.49, 1], [0.5, 0], [1, 0]] as const) {
      const morphed = morphSnapshots(project, on, off, amount)
      expect([value(morphed, use('a')), value(morphed, nested)], `at ${amount}`).toEqual([expected, expected])
    }
  })

  it('is given a lane: kept on a clip and compiled as a discrete one', () => {
    const { project, use, trackId } = setup()
    const clip = createClip('Clip', 4)
    const withClip = { ...project, tracks: project.tracks.map((track) => (track.id === trackId && track.kind === 'instrument' ? { ...track, clips: [clip] } : track)) }
    const lane = { id: 'lane', enabled: true, target: use('a'), points: [{ id: 'p0', beat: 0, value: 1, interpolation: 'hold' as const }, { id: 'p1', beat: 2, value: 0, interpolation: 'hold' as const }] }
    const automated = setClipAutomation(withClip, trackId, clip.id, [lane])
    expect((automated.tracks[0] as InstrumentTrack).clips[0]!.automation).toHaveLength(1)
    const compiled = compileAutomation(automated).find((track) => track.trackId === trackId)!.clips[0]!.lanes
    expect(compiled).toHaveLength(1)
    expect(compiled[0]).toMatchObject({ discrete: true, baseValue: 1, spec: { id: 'active' } })
  })

  it('is what the property editor\'s row for the use\'s switch addresses', () => {
    const { project, owner, use } = setup()
    expect(controlTargetForGraphParam(project, owner, 'patch', 'a', 'active')).toEqual(use('a'))
  })
})

describe('booleans in a morph (ADR-0008 rule 1)', () => {
  it('a boolean of a node holds to the midpoint, then switches, either way', () => {
    let project = createEmptyProject()
    const track = project.tracks[0] as InstrumentTrack
    const knob = { ...createNode('control', 0, 0), id: 'k', params: { ...createNode('control', 0, 0).params, min: 0, max: 1, step: 1, value: 0 } }
    project = editPatchAt(project, { trackId: track.id }, () => ({ nodes: [{ ...createNode('filter', 0, 0), id: 'f' }, knob], connections: [] }))
    const owner = { kind: 'track' as const, trackId: track.id }
    const target = (nodeId: string, nodeType: string, paramId: string): GraphTarget => ({ kind: 'graph', owner, domain: 'patch', path: [], nodeId, nodeType, paramId })
    const filterSwitch = target('f', 'filter', 'active'), toggle = target('k', 'control', 'value')
    expect(resolveControlTarget(project, filterSwitch)).toMatchObject({ interpolation: 'hold' })
    // A control whose own range is 0 to 1 in whole steps is a boolean too.
    expect(resolveControlTarget(project, toggle)).toMatchObject({ interpolation: 'hold' })
    const scope = { owner, domain: 'patch' as const }
    const a = captureSnapshot(project, scope, 'A')
    const b = captureSnapshot(editControlBase(editControlBase(project, filterSwitch, 0).project, toggle, 1).project, scope, 'B')
    const at = (amount: number, from = a, to = b) => {
      const morphed = morphSnapshots(project, from, to, amount)
      return [filterSwitch, toggle].map((t) => morphed.values.find((entry) => controlTargetKey(entry.target) === controlTargetKey(t))!.value)
    }
    expect([at(0.49), at(0.5)]).toEqual([[1, 0], [0, 1]])
    // From on to off as from off to on: at the midpoint it is the far end's, never a rounding of a value between.
    expect([at(0.49, b, a), at(0.5, b, a)]).toEqual([[0, 1], [1, 0]])
  })

  it('a snapshot from before the switches morphs with one from after: a missing switch reads as on', () => {
    const { project, use, scope } = setup()
    const after = captureSnapshot(editControlBase(project, use('a'), 0).project, scope, 'After')
    const before = { ...after, id: 'before', values: after.values.filter((entry) => entry.target.kind !== 'graph' || entry.target.paramId !== 'active') }
    expect(before.values.length).toBeLessThan(after.values.length)
    const switchOf = (snapshot: typeof after) => snapshot.values.find((entry) => controlTargetKey(entry.target) === controlTargetKey(use('a')))?.value
    expect(switchOf(morphSnapshots(project, before, after, 0.25))).toBe(1)
    expect(switchOf(morphSnapshots(project, before, after, 0.75))).toBe(0)
    expect(switchOf(morphSnapshots(project, after, before, 0.75))).toBe(1)
    expect(morphSnapshots(project, before, after, 0.25).values).toHaveLength(after.values.length)
    // Any other missing target is still refused.
    const short = { ...before, values: before.values.slice(1) }
    expect(() => morphSnapshots(project, short, after, 0.5)).toThrow(/identical scopes and targets/)
  })
})

describe('the nodes without a switch (I4b decision 25)', () => {
  it('a control, a math node, an indicator and each end of a graph have no active in their shape, no socket and no target', () => {
    let project = createEmptyProject()
    const track = project.tracks[0] as InstrumentTrack
    const sound = ['control', 'add', 'led', 'note', 'midiCC', 'output'].map((type) => ({ ...createNode(type, 0, 0), id: type }))
    const fx = ['trackIn', 'trackOut', 'returnIn', 'groupIn', 'masterIn'].map((type) => ({ ...createNode(type, 0, 0), id: type }))
    const notes = noteGraphFrom([{ id: 'clipNotes', type: 'clipNotes' }, { id: 'trackNotes', type: 'trackNotes' }, { id: 'noteOut', type: 'noteOut' }], [])
    project = editPatchAt(project, { trackId: track.id }, () => ({ nodes: [...sound, { ...createNode('gain', 0, 0), id: 'gain' }], connections: [] }))
    project = editPatchAt(project, { trackId: track.id, graph: 'fx' }, () => ({ nodes: fx, connections: [] }))
    project = editPatchAt(project, { trackId: track.id, graph: 'notes' }, () => notes)
    for (const node of [...sound, ...fx, ...notes.nodes]) {
      const shape = describeNode(node)!
      expect(shape.params.some((spec) => spec.id === 'active'), node.type).toBe(false)
      expect(shape.inputs.some((port) => port.id === 'param:active'), node.type).toBe(false)
    }
    const switched = enumerateControlTargets(project).flatMap((target) => (target.kind === 'graph' && target.paramId === 'active' ? [target.nodeId] : []))
    expect(switched).toEqual(['gain'])
  })
})
