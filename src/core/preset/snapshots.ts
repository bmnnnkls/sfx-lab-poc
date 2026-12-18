import { controlGraph, controlOwnerId, controlTargetKey, controlToNormalized, controlFromNormalized, editControlBase, enumerateControlTargets, resolveControlTarget, type ControlTarget, type ControlValue } from '../control'
import { ACTIVE_PARAM, ACTIVE_SPEC } from '../dsp'
import { flattenPatch } from '../patch'
import type { Project } from '../project'
import { createId } from '../shared'
import type { Snapshot, SnapshotScope, RecallIssue } from './types'
export const inSnapshotScope = (target: Pick<ControlTarget, 'kind' | 'owner'> & { readonly domain?: string }, scope: SnapshotScope): boolean =>
  target.owner.kind === scope.owner.kind && controlOwnerId(target.owner) === controlOwnerId(scope.owner) && (scope.domain === 'track' || (target.kind === 'graph' && target.domain === scope.domain))
export const isSnapshotControl = (project: Project, target: ControlTarget): boolean => {
  // Pitch bend, pressure and CC have no saved value to capture or recall.
  if (target.kind === 'expression') return false
  const resolved = resolveControlTarget(project, target)
  // A structural parameter is no lane or mapping target, but it is a setting a snapshot holds (a recall rebuilds the graph).
  if (resolved.status !== 'available' || (!resolved.automatable && resolved.spec.structural !== true)) return false
  if (target.kind !== 'graph' || target.nodeType !== 'switch') return true
  const graph = controlGraph(project, target.owner, target.domain)
  const node = graph && flattenPatch(graph, project.modules).nodes.find(n => n.id === [...target.path.map(s => s.nodeId), target.nodeId].join('/'))
  return (node?.params.mode ?? 0) === 0
}
/** Capture authored bases, including instance values; Read/override traffic is transient. */
export const captureSnapshot = (project: Project, scope: SnapshotScope, name: string, id = createId('snapshot')): Snapshot => ({
  id, name: name.trim().slice(0, 80) || 'Snapshot', scope,
  values: enumerateControlTargets(project).filter(t => inSnapshotScope(t, scope) && isSnapshotControl(project, t)).map(target => {
    const resolved = resolveControlTarget(project, target)
    return { target, value: resolved.status === 'available' ? resolved.baseValue : 0 }
  }),
})
export const recallSnapshot = (project: Project, snapshot: Snapshot) => {
  let next = project
  const applied: ControlValue[] = [], issues: RecallIssue[] = []
  for (const entry of snapshot.values) {
    const result = resolveControlTarget(project, entry.target)
    if (result.status !== 'available') { issues.push({ target: entry.target, ...result }); continue }
    if (!inSnapshotScope(entry.target, snapshot.scope) || !isSnapshotControl(project, entry.target)) { issues.push({ target: entry.target, status: 'incompatible', reason: result.reason ?? 'Outside scope or no longer a performance control' }); continue }
    const edited = editControlBase(next, entry.target, entry.value)
    if (edited.status === 'applied') { next = edited.project; applied.push(entry) }
    else issues.push({ target: entry.target, status: edited.status, reason: edited.reason })
  }
  return { project: next, applied, issues }
}
export const putSnapshot = (project: Project, snapshot: Snapshot): Project => {
  if (snapshot.values.length > 4096 || (!project.snapshots?.some(s => s.id === snapshot.id) && (project.snapshots?.length ?? 0) >= 128)) throw new Error('Snapshot limit reached (128 snapshots / 4096 controls)')
  return { ...project, snapshots: [...(project.snapshots ?? []).filter(s => s.id !== snapshot.id), snapshot] }
}
export const deleteSnapshot = (project: Project, id: string): Project => ({ ...project, snapshots: (project.snapshots ?? []).filter(s => s.id !== id) })
export const duplicateSnapshot = (project: Project, snapshot: Snapshot): Project => putSnapshot(project, { ...snapshot, id: createId('snapshot'), name: `${snapshot.name} copy`.slice(0, 80) })
/** A switch's entry (ADR-0008 rule 1), which a snapshot taken before switches existed lacks. */
const isSwitchEntry = (entry: ControlValue): boolean => entry.target.kind === 'graph' && entry.target.paramId === ACTIVE_PARAM

/**
 * The snapshot `amount` of the way from `a` to `b`, over the same scope and targets. A switch's entry missing on one side is read as
 * on (absent is on, ADR-0008 rule 1), so a snapshot from before the switches morphs with one from after; the morph then holds an
 * entry for every switch either has, `a`'s first.
 */
export const morphSnapshots = (project: Project, a: Snapshot, b: Snapshot, amount: number): Snapshot => {
  const t = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0))
  const left = new Map(a.values.map(e => [controlTargetKey(e.target), e]))
  const right = new Map(b.values.map(e => [controlTargetKey(e.target), e]))
  const only = (from: Snapshot, other: ReadonlyMap<string, ControlValue>) => from.values.filter(e => !other.has(controlTargetKey(e.target)))
  const onlyLeft = only(a, right), onlyRight = only(b, left)
  if (JSON.stringify(a.scope) !== JSON.stringify(b.scope) || ![...onlyLeft, ...onlyRight].every(isSwitchEntry)) throw new Error('Morph requires snapshots with identical scopes and targets')
  const on = (entry: ControlValue): ControlValue => ({ target: entry.target, value: ACTIVE_SPEC.default })
  return { ...a, values: [...a.values, ...onlyRight.map(on)].map(entry => {
    const end = right.get(controlTargetKey(entry.target)) ?? on(entry), start = left.has(controlTargetKey(entry.target)) ? entry : on(entry)
    const resolved = resolveControlTarget(project, entry.target)
    if (resolved.status !== 'available' || !isSnapshotControl(project, entry.target)) throw new Error('Morph target is unavailable')
    return { target: entry.target, value: resolved.interpolation === 'hold' ? (t < 0.5 ? start.value : end.value)
      : controlFromNormalized(resolved.spec, controlToNormalized(resolved.spec, start.value) * (1 - t) + controlToNormalized(resolved.spec, end.value) * t) }
  }) }
}
