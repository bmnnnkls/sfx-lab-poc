import { controlFromNormalized, controlFromNormalizedAt, projectWithControlValues, resolveControlTarget } from '../control'
import type { ParamSpec, ScaleValue } from '../dsp'
import { noteControlGraph } from '../patch'
import { arrangementLoopEnd, type Project } from '../project'
import { automationOwnerKey } from './edit'
import type { AutomationLane, AutomationTrack, PlaybackLane, TimelineAutomation } from './types'

/** Pure musical-time evaluator: hold outside points, with no implicit interpolation across wrap. */
export const automationPosition = (lane: AutomationLane, beat: number, discrete = false): number | undefined => {
  if (!lane.enabled || !lane.points.length || !Number.isFinite(beat)) return undefined
  const points = lane.points
  let lo = 0, hi = points.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (points[mid]!.beat <= beat + 1e-10) lo = mid + 1; else hi = mid }
  const a = points[Math.max(0, lo - 1)]!, b = points[lo]
  if (!b || beat <= a.beat || discrete || a.interpolation === 'hold') return a.value
  return a.value + (b.value - a.value) * Math.max(0, Math.min(1, (beat - a.beat) / (b.beat - a.beat)))
}
export const automationValue = (lane: Parameters<typeof automationPosition>[0] & { spec: Parameters<typeof controlFromNormalized>[0]; discrete: boolean }, beat: number): number | undefined => {
  const position = automationPosition(lane, beat, lane.discrete)
  return position === undefined ? undefined : controlFromNormalized(lane.spec, position)
}
/**
 * A lane as the evaluation that runs per frame reads it: its points in typed arrays and its spec's numbers in one object
 * of one shape, made once (`laneTable`). Reading a number from points or specs of many shapes can box it, an allocation
 * per read; so can a double passed to or returned from a call (see `ScaleValue`).
 */
export interface LaneTable {
  readonly enabled: boolean
  readonly discrete: boolean
  readonly beats: Float64Array
  readonly values: Float64Array
  /** 1 where the point holds until the next (`interpolation: 'hold'`). */
  readonly holds: Uint8Array
  /** The fields of the lane's spec that `controlFromNormalized` reads, every one present. */
  readonly spec: ParamSpec
}

export const laneTable = (lane: AutomationLane & { readonly spec: ParamSpec; readonly discrete: boolean }): LaneTable => {
  const { spec, points } = lane
  return {
    enabled: lane.enabled,
    discrete: lane.discrete,
    beats: Float64Array.from(points, (point) => point.beat),
    values: Float64Array.from(points, (point) => point.value),
    holds: Uint8Array.from(points, (point) => (point.interpolation === 'hold' ? 1 : 0)),
    spec: { id: spec.id, label: spec.label, min: spec.min, max: spec.max, default: spec.default, step: spec.step, options: spec.options, curve: spec.curve },
  }
}

/**
 * `automationPosition` over a table, in place: `io[0]` is the beat, and becomes the position; returns false (`io`
 * untouched) where `automationPosition` gives undefined. The same arithmetic.
 */
export const tablePositionAt = (table: LaneTable, io: ScaleValue, discrete: boolean): boolean => {
  const beat = io[0]!
  const beats = table.beats, values = table.values
  if (!table.enabled || !beats.length || !Number.isFinite(beat)) return false
  let lo = 0, hi = beats.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (beats[mid]! <= beat + 1e-10) lo = mid + 1; else hi = mid }
  const a = Math.max(0, lo - 1)
  if (lo >= beats.length || beat <= beats[a]! || discrete || table.holds[a] === 1) io[0] = values[a]!
  else io[0] = values[a]! + (values[lo]! - values[a]!) * Math.max(0, Math.min(1, (beat - beats[a]!) / (beats[lo]! - beats[a]!)))
  return true
}

/** `automationValue` over a table, in place (see `tablePositionAt`): `io[0]` is the beat, and becomes the value. */
export const tableValueAt = (table: LaneTable, io: ScaleValue): boolean => {
  if (!tablePositionAt(table, io, table.discrete)) return false
  controlFromNormalizedAt(table.spec, io)
  return true
}
const compileLanes = (project: Project, lanes: readonly AutomationLane[], owner: import('../control').ControlOwner) => lanes.flatMap((lane) => {
  const resolved = resolveControlTarget(project, lane.target)
  return automationOwnerKey(lane.target.owner) === automationOwnerKey(owner) && resolved.status === 'available' && resolved.automatable
    ? [{ ...lane, spec: resolved.spec, baseValue: resolved.baseValue, discrete: resolved.interpolation === 'hold' }] : []
})
export const compileAutomation = (project: Project): AutomationTrack[] => [
  ...project.tracks.map((track): AutomationTrack => {
    const slots = track.kind === 'return' ? track.automationSlots ?? [] : track.clips
    const owner = { kind: 'track' as const, trackId: track.id }
    return { trackId: track.id, ...(track.kind === 'return' && { slotOwner: owner }),
      ...(track.kind === 'instrument' && track.clips.some((clip) => clip?.automation?.some((lane) => lane.target.kind === 'graph' && lane.target.domain === 'notes')) && { noteGraph: noteControlGraph((projectWithControlValues(project).tracks.find((t) => t.id === track.id) as typeof track).noteGraph, project.modules) }),
      clips: slots.map((clip) => !clip ? null : { id: clip.id, lengthBeats: clip.lengthBeats, lanes: compileLanes(project, clip.automation ?? [], owner) }),
    }
  }),
  { trackId: '', slotOwner: { kind: 'master' as const }, clips: (project.master.automationSlots ?? []).map((slot) => !slot ? null : { id: slot.id, lengthBeats: slot.lengthBeats, lanes: compileLanes(project, slot.automation ?? [], { kind: 'master' }) }) },
].filter((track) => track.slotOwner ? track.clips.some(Boolean) : track.clips.some((clip) => clip?.lanes.length))

const notesLane = (lane: PlaybackLane) => lane.target.kind === 'graph' && lane.target.domain === 'notes'

/**
 * The timeline's automation, compiled against the current specs as `compileAutomation` compiles clips: each owner's
 * timeline lanes, and every region's own lanes with where it plays. Only owners and regions with lanes that resolve are
 * listed, so a project without any compiles to empty lists.
 */
export const compileTimelineAutomation = (project: Project): TimelineAutomation => {
  const owners = (project.arrangementAutomation ?? []).flatMap((entry) => {
    const lanes = compileLanes(project, entry.lanes, entry.owner)
    return lanes.length ? [{ owner: entry.owner, lanes }] : []
  })
  const regions = (project.arrangement ?? []).flatMap((region) => {
    const lanes = compileLanes(project, region.content.automation ?? [], { kind: 'track', trackId: region.trackId })
    if (!lanes.length) return []
    const end = region.loop ? arrangementLoopEnd(region, project.arrangement!) : region.startBeat + region.content.lengthBeats
    return [{ trackId: region.trackId, start: region.startBeat, end, length: region.content.lengthBeats, lanes }]
  })
  const noteTracks = new Set([
    ...owners.flatMap(({ owner, lanes }) => (owner.kind === 'track' && lanes.some(notesLane) ? [owner.trackId] : [])),
    ...regions.flatMap((region) => (region.lanes.some(notesLane) ? [region.trackId] : [])),
  ])
  if (!noteTracks.size) return { owners, regions }
  const effective = projectWithControlValues(project)
  const noteGraphs: Record<string, import('../patch').Patch> = {}
  for (const id of noteTracks) {
    const track = effective.tracks.find((candidate) => candidate.id === id)
    if (track?.kind === 'instrument') noteGraphs[id] = noteControlGraph(track.noteGraph, project.modules)
  }
  return { owners, regions, noteGraphs }
}
