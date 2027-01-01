import { type LinkedOrigin, type Project, type Snapshot, type ProjectPreset, presetFromLibrary, recallLinkedPreset, type SnapshotScope, type ControlValue, commit, controlTargetKey, controlToNormalized, resolveControlTarget, recallSnapshot, recallProjectPreset, stepRecallLane, automationSlotsOf, setAutomationSlot, setClipAutomation, setTimelineLanes, timelineLanesOf, timelineLanesOpen, type ControlOwner, MAX_AUTOMATION_LANES, MAX_TIMELINE_BEATS } from '@core'
import { useProjectStore } from './project-store'
import { useTouchStore, touchBeatNow, touchDestination, finishTouches } from './touch-store'
import { useStatusStore } from './status-store'
import { useControlStore } from './control-store'
export const editPresetProject = (edit: (project: Project) => Project) => {
  const store = useProjectStore.getState(), project = edit(store.project)
  if (project !== store.project) useProjectStore.setState({ project, history: commit(store.history, project, { now: Date.now() }) })
}
/** Records the recalled values as steps where the transport is: in each owner's playing clip or slot, or on its timeline lanes while the arrangement plays. */
const recordRecall = (project: Project, changes: readonly ControlValue[], opened: ControlOwner[]): Project => {
  if (!useTouchStore.getState().armed) return project
  const status = useStatusStore.getState().status, beat = touchBeatNow()
  if (!status?.playing || beat === undefined) throw new Error('Armed recall requires playback and an active clip, slot or the arrangement for every affected owner')
  let next = project
  for (const entry of changes) {
    const dest = touchDestination(next, entry.target, status), resolved = resolveControlTarget(project, entry.target)
    // A structural parameter (Reverb's Spread) is no lane target: the recall applies it as a base value and records nothing for it.
    if (resolved.status === 'available' && resolved.spec.structural === true) continue
    if (!dest || (dest.kind === 'clip' && (beat < dest.start || dest.playing.queued))) throw new Error('Armed recall needs an acknowledged active destination for every affected owner')
    if (resolved.status !== 'available' || !resolved.automatable) throw new Error('Recall control cannot be recorded')
    const key = controlTargetKey(entry.target), lanes = dest.kind === 'clip' ? dest.clip.automation ?? [] : timelineLanesOf(next, dest.owner)
    const lane = lanes.find(l => controlTargetKey(l.target) === key) ?? { id: crypto.randomUUID(), target: entry.target, enabled: true, points: [] }
    // A recall is an instant: on the timeline it steps at the song beat, with no passes.
    const updated = stepRecallLane(lane, dest.kind === 'clip' ? beat - dest.start : beat, controlToNormalized(resolved.spec, entry.value), dest.kind === 'clip' ? dest.clip.lengthBeats : MAX_TIMELINE_BEATS, controlToNormalized(resolved.spec, resolved.baseValue))
    const automation = lanes.some(l => l.id === lane.id) ? lanes.map(l => l.id === lane.id ? updated : l) : [...lanes, updated]
    if (automation.length > MAX_AUTOMATION_LANES) throw new Error('Recall exceeds 64 lanes; no changes recorded')
    if (dest.kind === 'timeline') {
      if (!lanes.some(l => l.id === lane.id) && !timelineLanesOpen(next, dest.owner)) opened.push(dest.owner)
      next = setTimelineLanes(next, dest.owner, automation)
      continue
    }
    const slots = automationSlotsOf(next, entry.target.owner)
    next = slots ? setAutomationSlot(next, entry.target.owner, slots.findIndex(c => c?.id === dest.clip.id), { ...dest.clip, automation }) : entry.target.owner.kind === 'track' ? setClipAutomation(next, entry.target.owner.trackId, dest.clip.id, automation) : next
  }
  return next
}
/** Bases, discrete sample state and all recorded steps enter one history transaction. Read stays authoritative. */
export const recallSavedSound = (sound: Snapshot | ProjectPreset, scope?: SnapshotScope): string =>
  recallWith((project) => ('revisionId' in sound ? recallProjectPreset(project, sound, scope) : recallSnapshot(project, sound)))

/**
 * Recalls a library sound's state (its own, or a preset's) onto the owner a link names, as an ordinary recall: one undo
 * step, Touch and Read as for any recall. The graph isn't replaced, so its automation and mappings stay.
 */
export const recallLinkedSound = (origin: LinkedOrigin, state: ProjectPreset): string =>
  recallWith((project) => recallLinkedPreset(project, origin, presetFromLibrary(origin, state)))

const recallWith = (recall: (project: Project) => ReturnType<typeof recallSnapshot>): string => {
  finishTouches()
  const store = useProjectStore.getState()
  const result = recall(store.project)
  // Record against the old bases, before recall changes them.
  const opened: ControlOwner[] = []
  const recorded = recordRecall(store.project, result.applied, opened)
  const project = recorded === store.project ? result.project : { ...result.project, tracks: result.project.tracks.map(t => {
    const rec = recorded.tracks.find(r => r.id === t.id)!
    return t.kind === 'return' && rec.kind === 'return' ? { ...t, automationSlots: rec.automationSlots } : t.kind !== 'return' && rec.kind !== 'return' ? { ...t, clips: rec.clips } as typeof t : t
  }), master: { ...result.project.master, automationSlots: recorded.master.automationSlots }, ...(recorded.arrangementAutomation && { arrangementAutomation: recorded.arrangementAutomation }) }
  if (project !== store.project) useProjectStore.setState({ project, history: commit(store.history, project, { now: Date.now() }) })
  for (const owner of opened) useProjectStore.getState().setTimelineLanesOpen(owner, true)
  for (const entry of result.applied) useControlStore.getState().release(entry.target)
  const controlled = result.applied.filter(e => useControlStore.getState().playback.some(p => controlTargetKey(p.target) === controlTargetKey(e.target))).length
  return `${result.applied.length} controls recalled${controlled ? ` · ${controlled} controlled by Read` : ''}${result.issues.length ? ` · ${result.issues.length} unavailable: ${result.issues.map(i => `${i.target.kind === 'graph' ? i.target.nodeId : i.target.control}: ${i.reason}`).join('; ')}` : ''}`
}
