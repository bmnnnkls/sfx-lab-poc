import type { SampleTarget } from '../preset'
import type { ControlTarget, InstanceStep } from '../control'
import type { PatchTarget } from './module-edit'
import type { AutomationSlot, Project, Track } from './types'

/**
 * Rewrite only the addressed graph scope, including every use when editing a shared definition. `rewrite` returns the new route,
 * `undefined` for a target it leaves alone, or `null` for one the transformation takes away with its node (a module use's own switch
 * when the use is unlinked): a snapshot drops that value, since it has nothing left to apply it to and a morph needs every target;
 * every other list keeps the entry, unavailable, as it keeps one whose node was deleted.
 */
export const mapControlRoutesAt = (project: Project, scope: PatchTarget, rewrite: (route: readonly string[]) => readonly string[] | null | undefined, inserted?: InstanceStep): Project => {
  const removed = <T extends { readonly target: ControlTarget | SampleTarget }>(entry: T): boolean => mapEntry(entry) === null
  const mapEntry = <T extends { readonly target: ControlTarget | SampleTarget }>(entry: T): T | null => {
    const target = entry.target
    if (target.kind !== 'graph') return entry
    let offset = 0
    if ('moduleId' in scope) {
      const index = target.path.findIndex((step) => step.moduleId === scope.moduleId)
      if (index < 0) return entry
      offset = index + 1
    } else if ('master' in scope) {
      if (target.owner.kind !== 'master' || target.domain !== 'fx') return entry
    } else if ('groupId' in scope) {
      if (target.owner.kind !== 'group' || target.owner.groupId !== scope.groupId || target.domain !== 'fx') return entry
    } else if (target.owner.kind !== 'track' || target.owner.trackId !== scope.trackId || target.domain !== (scope.graph ?? 'patch')) return entry
    const tail = [...target.path.slice(offset).map((step) => step.nodeId), target.nodeId]
    const route = rewrite(tail)
    if (route === null) return null
    if (!route) return entry // Unaffected or unavailable; never guess by name/type/position.
    let path: readonly InstanceStep[]
    if (inserted) path = [...target.path.slice(0, offset), inserted, ...target.path.slice(offset)]
    else path = [...target.path.slice(0, offset), ...target.path.slice(offset + 1).map((step, index) => ({ ...step, nodeId: route[index] as string }))]
    const mapped: ControlTarget | SampleTarget = { ...target, path, nodeId: route.at(-1) as string }
    return { ...entry, target: mapped }
  }
  // Everywhere but a snapshot, a target taken away stays as it was.
  const keep = <T extends { readonly target: ControlTarget | SampleTarget }>(entry: T): T => mapEntry(entry) ?? entry
  const mapSlots = (slots: readonly (AutomationSlot | null)[] | undefined) => slots?.map((slot) => !slot?.automation ? slot : { ...slot, automation: slot.automation.map(keep) })
  return { ...project, ...(project.snapshots && { snapshots: project.snapshots.map(snapshot => ({ ...snapshot, values: snapshot.values.filter((entry) => !removed(entry)).map(keep) })) }), ...(project.sampleBindings && { sampleBindings: project.sampleBindings.map(keep) }), master: { ...project.master, ...(project.master.automationSlots && { automationSlots: mapSlots(project.master.automationSlots) }) }, tracks: project.tracks.map((track) => track.kind === 'return' ? { ...track, ...(track.automationSlots && { automationSlots: mapSlots(track.automationSlots) }) } : { ...track, clips: track.clips.map((clip) => !clip?.automation ? clip : { ...clip, automation: clip.automation.map(keep) }) } as Track), ...(project.controlValues && { controlValues: project.controlValues.map(keep) }), ...(project.midiMappings && { midiMappings: project.midiMappings.map(keep) }) }
}
