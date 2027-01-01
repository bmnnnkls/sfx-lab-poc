import { type LaneTable, automationOwnerKey, laneTable, tablePositionAt, tableValueAt, type AutomationClip, type AutomationTrack, type PlaybackLane, type TimelineAutomation } from '../automation'
import { controlTargetKey, type ControlOwner, type ControlTarget, type ControlValue } from '../control'
import type { ScaleValue } from '../dsp'
import { type BeatSpan, BeatSpanRecord, LaunchQueue, type LauncherStatus } from '../session'
import { ArrangementAutomation } from './arrangement-automation'

/** A lane's value as the latest tick evaluated it, in `value[0]` (an element is never boxed). Each lane owns its entry. */
interface LaneEntry {
  readonly lane: PlaybackLane
  readonly value: Float64Array
}

/**
 * A target the lanes write (one per `controlTargetKey`): the entry that played it at the last tick, and the one the tick
 * being worked out plays it with. Lists of these replace two maps swapped every tick (a `Map`'s `clear` allocates).
 */
interface TargetSlot {
  readonly key: string
  active: LaneEntry | null
  /** Set only during a tick, for the slots in its list. */
  next: LaneEntry | null
}

/**
 * What a lane writes: the value (`[0]`), the base a curve starts from (`[1]`), and 1 in `[2]` when a lane that stopped hands its
 * value back (a ramp, ADR-0004 "Rates and smoothing" rule 4), 0 otherwise. Handed to the engine in one array the
 * automation reuses, since a double passed to a call that isn't inlined is boxed (see `ScaleValue`).
 */
export type AutomationWrite = Float64Array

type AutomationOwner = { clips: AutomationTrack['clips']; slots: boolean; queue: LaunchQueue<AutomationClip> }

/** Runtime ownership only. The same clock/queue and evaluator are used in the worklet and offline engine. */
export class EngineAutomation {
  private tracks = new Map<string, AutomationOwner>()
  /** `tracks` with their keys, in the map's order, walked by every tick without an iterator. */
  private trackList: { readonly key: string; readonly track: AutomationOwner }[] = []
  /** The targets playing since the last tick, in the order that tick wrote them (the first `activeCount`). */
  private active: TargetSlot[] = []
  private activeCount = 0
  /** The tick being worked out's targets, in the order it first reached them; the list is swapped with `active` after it. */
  private next: TargetSlot[] = []
  private nextCount = 0
  private readonly metadata = new Map<PlaybackLane, { key: string; entry: LaneEntry; uniform: boolean; slot: TargetSlot; table: LaneTable }>()
  /** A track's owner key (`automationOwnerKey`), made once per id. */
  private readonly trackKeys = new Map<string, string>()
  overrideRevision = 0
  private overrides = new Map<string, ControlValue>()
  /** Counts the changes to `overrides`, so `copyOverrides` copies only after one. */
  private overridesVersion = 0
  private copied: { into: Map<string, number>; version: number } | null = null
  /** Where `noteOwners` adds in the arrangement, for `visitNoteLane`. */
  private ownersInto: NoteOwners | null = null
  /** The beat a lane is evaluated at, and its value, handed to the evaluator in place (see `ScaleValue`). */
  private readonly sample: ScaleValue = new Float64Array(1)
  /** The range `constantPosition` checks. */
  private readonly range: BeatSpan = new BeatSpanRecord()
  /** The record every write goes out in. */
  private readonly out: AutomationWrite = new Float64Array(3)
  /** While the arrangement plays, its lanes play instead of the launch queues'. */
  private readonly timeline = new ArrangementAutomation()
  private arrangement = false
  constructor(private readonly write: (target: ControlTarget, write: AutomationWrite) => void) {}
  /**
   * Follows the engine's playback mode. Switching restores what the other source was writing; into the arrangement,
   * the session's queues stop, as its launchers do.
   */
  setArrangement(on: boolean): void {
    if (on === this.arrangement) return
    this.restore()
    if (on) for (const track of this.tracks.values()) track.queue.reset()
    this.arrangement = on
    this.timeline.forget()
  }
  configure(tracks: readonly AutomationTrack[], statuses: ReadonlyMap<string, LauncherStatus>, timeline?: TimelineAutomation): void {
    // Deleting a playing dedicated slot releases its manual/MIDI ownership as well.
    for (const [key, previous] of this.tracks) {
      if (!previous.slots || !previous.queue.playback) continue
      const next = tracks.find((track) => track.slotOwner && automationOwnerKey(track.slotOwner) === key)
      if (!next?.clips.some((clip) => clip?.id === previous.queue.playback!.clip.id)) {
        for (const [targetKey, entry] of this.overrides) if (automationOwnerKey(entry.target.owner) === key) { this.overrides.delete(targetKey); this.overridesVersion++ }
      }
    }
    // Restore old targets first, including removed/replaced/wired references.
    this.restore()
    const next = new Map<string, { clips: AutomationTrack['clips']; slots: boolean; queue: LaunchQueue<AutomationClip> }>()
    for (const track of tracks) {
      const owner = track.slotOwner ?? { kind: 'track' as const, trackId: track.trackId }
      const key = automationOwnerKey(owner)
      const queue = this.tracks.get(key)?.queue ?? new LaunchQueue<AutomationClip>()
      const status = track.slotOwner ? undefined : statuses.get(track.trackId)
      if (!this.tracks.has(key) && status?.playingClipId && status.startBeat !== null) {
        const clip = track.clips.find((clip) => clip?.id === status.playingClipId)
        if (clip) queue.playback = { clip, startBeat: status.startBeat }
      }
      if (!this.tracks.has(key) && status?.queued) {
        const queued = track.clips.find((clip) => clip?.id === status.queued)
        if (queued) queue.launch(queued)
        else if (status.queued === 'stop') queue.stop()
      }
      queue.sync(track.clips)
      next.set(key, { clips: track.clips, queue, slots: !!track.slotOwner })
    }
    this.tracks = next
    this.trackList = [...next].map(([key, track]) => ({ key, track }))
    this.timeline.configure(timeline)
    this.metadata.clear()
    const lanes = [
      ...tracks.flatMap((track) => track.clips.flatMap((clip) => clip?.lanes ?? [])),
      ...(timeline?.owners.flatMap((entry) => entry.lanes) ?? []),
      ...(timeline?.regions.flatMap((region) => region.lanes) ?? []),
    ]
    // `restore` above emptied the active list, so the slots can be made again.
    const slots = new Map<string, TargetSlot>()
    for (const lane of lanes) {
      const key = controlTargetKey(lane.target)
      let slot = slots.get(key)
      if (!slot) slots.set(key, (slot = { key, active: null, next: null }))
      this.metadata.set(lane, { key, entry: { lane, value: Float64Array.of(lane.baseValue) }, uniform: lane.points.every(point => point.value === lane.points[0]?.value), slot, table: laneTable(lane) })
    }
    // Room for every target in both lists, so a tick never grows them.
    this.active = new Array<TargetSlot>(slots.size)
    this.next = new Array<TargetSlot>(slots.size)
    this.activeCount = 0
    this.nextCount = 0
  }
  setOverrides(values: readonly ControlValue[], revision = 0): void {
    this.overrideRevision = revision
    this.overrides = new Map(values.map((entry) => [controlTargetKey(entry.target), entry]))
    this.overridesVersion++
    for (const entry of values) this.send(entry.target, entry.value, entry.value)
  }
  launch(trackId: string, clipId: string): void {
    const track = this.tracks.get(automationOwnerKey({ kind: 'track', trackId })), clip = track?.clips.find((clip) => clip?.id === clipId)
    if (clip) track!.queue.launch(clip)
  }
  launchSlot(owner: ControlOwner, slotId: string | null): void {
    const track = this.tracks.get(automationOwnerKey(owner))
    if (!track?.slots) return
    const clip = track.clips.find((clip) => clip?.id === slotId)
    if (clip) track.queue.launch(clip)
    else { track.queue.queued = { clip: null } }
  }
  slotStatus(owner: ControlOwner): LauncherStatus | undefined { const track = this.tracks.get(automationOwnerKey(owner)); return track?.slots ? track.queue.status() : undefined }
  /** Launches each owner's lanes in that scene; with `trackIds`, only those tracks' (not the returns' or the master's slots). */
  scene(scene: number, trackIds?: readonly string[]): void {
    const keys = trackIds && new Set(trackIds.map((trackId) => automationOwnerKey({ kind: 'track', trackId })))
    for (const [key, track] of this.tracks) {
      if (keys && !keys.has(key)) continue
      const clip = track.clips[scene]; if (clip) track.queue.launch(clip); else if (track.slots) track.queue.queued = { clip: null }; else track.queue.stop()
    }
  }
  finish(trackId: string): void { const queue = this.tracks.get(this.trackKey(trackId))?.queue; if (queue) queue.playback = null }
  private trackKey(trackId: string): string {
    let key = this.trackKeys.get(trackId)
    if (key === undefined) this.trackKeys.set(trackId, (key = automationOwnerKey({ kind: 'track', trackId })))
    return key
  }
  stopTrack(trackId: string): void { const track = this.tracks.get(automationOwnerKey({ kind: 'track', trackId })); if (track?.slots) track.queue.queued = { clip: null }; else track?.queue.stop() }
  reset(): void { this.overrides.clear(); this.overridesVersion++; this.restore(); for (const track of this.tracks.values()) track.queue.reset(); this.timeline.forget() }
  private restore(): void {
    const active = this.active
    for (let i = 0; i < this.activeCount; i++) {
      const slot = active[i] as TargetSlot
      const entry = slot.active as LaneEntry
      const value = this.overrides.get(slot.key)?.value ?? entry.lane.baseValue
      const out = this.out
      out[0] = value
      out[1] = value
      out[2] = 0
      this.write(entry.lane.target, out)
    }
    for (let i = 0; i < this.activeCount; i++) (active[i] as TargetSlot).active = null
    this.activeCount = 0
  }
  /** One write, outside the tick (an override, a restore). */
  private send(target: ControlTarget, value: number, baseValue: number): void {
    const out = this.out
    out[0] = value
    out[1] = baseValue
    out[2] = 0
    this.write(target, out)
  }
  /** Queues commit before scheduling notes, so note-graph parameters see the new lane at launch. Allocates nothing. */
  tick(span: BeatSpan): void {
    const from = span.from, to = span.to
    this.nextCount = 0
    if (this.arrangement) this.timeline.visitLanes(span, this.sample, this.visit)
    else {
      const tracks = this.trackList
      for (let t = 0; t < tracks.length; t++) {
        const { key: trackId, track } = tracks[t]!
        // Nothing queued, no boundary: the call (and its boxed arguments) is skipped.
        const boundary = track.queue.queued ? track.queue.pendingBoundary(from - 1e-10, to - 1e-10) : null
        if (boundary !== null) {
          track.queue.commit(boundary)
          for (const [key, entry] of this.overrides) if (automationOwnerKey(entry.target.owner) === trackId) { this.overrides.delete(key); this.overridesVersion++ }
        }
        const playback = track.queue.playback
        if (!playback) continue
        const { clip, startBeat } = playback
        // `Math.max(0, x)` written out (NaN stays NaN, −0 becomes 0): a tier that calls the builtin boxes its result.
        const since = from - startBeat
        const local = since > 0 ? since : since !== since ? since : 0
        const wrapped = local - Math.floor((local + 1e-10) / clip.lengthBeats) * clip.lengthBeats
        const phase = wrapped > 0 ? wrapped : wrapped !== wrapped ? wrapped : 0
        const lanes = clip.lanes
        for (let l = 0; l < lanes.length; l++) {
          const lane = lanes[l]!
          const meta = this.metadata.get(lane)!
          const sample = this.sample
          sample[0] = phase
          if (!tableValueAt(meta.table, sample)) continue
          // The lane plays the value: its entry takes it, and its target joins the tick's list where it was first reached
          // (a later lane on the same target replaces the entry there). Written out here and in `visit`, since a double
          // passed to a call is boxed.
          meta.entry.value[0] = sample[0]!
          const slot = meta.slot
          if (slot.next === null) this.next[this.nextCount++] = slot
          slot.next = meta.entry
        }
      }
    }
    const active = this.active, next = this.next
    for (let i = 0; i < this.activeCount; i++) {
      const slot = active[i] as TargetSlot
      if (slot.next !== null) continue
      const previous = slot.active as LaneEntry
      const value = this.overrides.get(slot.key)?.value ?? previous.lane.baseValue
      const out = this.out
      // The lane stopped: it hands its value back, a ramp from where it left it (the curve's frames, `Engine.fillCurveTo`).
      out[0] = value
      out[1] = value
      out[2] = 1
      this.write(previous.lane.target, out)
    }
    for (let i = 0; i < this.nextCount; i++) {
      const slot = next[i] as TargetSlot
      const entry = slot.next as LaneEntry
      const out = this.out
      // Stored apart in each branch: one value from either would be boxed.
      const override = this.overrides.get(slot.key)
      if (override) out[0] = override.value
      else out[0] = entry.value[0]!
      out[1] = entry.lane.baseValue
      out[2] = 0
      this.write(entry.lane.target, out)
    }
    for (let i = 0; i < this.activeCount; i++) (active[i] as TargetSlot).active = null
    for (let i = 0; i < this.nextCount; i++) {
      const slot = next[i] as TargetSlot
      slot.active = slot.next
      slot.next = null
    }
    this.active = next
    this.activeCount = this.nextCount
    this.next = active
    this.nextCount = 0
  }
  /** A lane playing on the timeline, evaluated at the beat in `sample[0]` (`ArrangementAutomation.visitLanes`); bound once, so a tick allocates nothing. */
  private readonly visit = (lane: PlaybackLane): void => {
    const sample = this.sample
    const meta = this.metadata.get(lane)!
    if (!tableValueAt(meta.table, sample)) return
    // The lane plays the value, as in `tick`.
    meta.entry.value[0] = sample[0]!
    const slot = meta.slot
    if (slot.next === null) this.next[this.nextCount++] = slot
    slot.next = meta.entry
  }
  /** Only provably constant note controls may use interval processors. Helpers are handled by the caller.
   * Called after the first sample tick: ownership/restoration at the horizon start has already committed.
   * A queued transition inside the horizon conservatively retains sample cadence on both sides.
   */
  noteOwners(into: NoteOwners, span: BeatSpan): void {
    const from = span.from, to = span.to
    if (this.arrangement) {
      this.ownersInto = into
      this.timeline.visitLanesInRange(span, this.range, this.visitNoteLane)
      this.ownersInto = null
      return
    }
    const tracks = this.trackList
    for (let t = 0; t < tracks.length; t++) {
      const { queue } = tracks[t]!.track
      const boundary = queue.queued ? queue.pendingBoundary(from - 1e-10, to - 1e-10) : null
      if (boundary !== null) {
        for (const clip of [queue.playback?.clip, queue.queued?.clip]) for (const lane of clip?.lanes ?? []) this.addNoteOwner(into, lane)
        continue
      }
      const playback = queue.playback
      if (!playback) continue
      const { clip, startBeat } = playback
      const local = Math.max(0, from - startBeat), end = Math.max(0, to - startBeat)
      const loop = Math.floor((local + 1e-10) / clip.lengthBeats)
      const phase = Math.max(0, local - loop * clip.lengthBeats)
      const endPhase = Math.max(0, end - loop * clip.lengthBeats)
      const lanes = clip.lanes
      for (let l = 0; l < lanes.length; l++) {
        const lane = lanes[l]!
        const meta = this.metadata.get(lane)!
        if (this.overrides.has(meta.key) || meta.uniform) continue
        if (endPhase >= clip.lengthBeats) { this.addNoteOwner(into, lane); continue }
        const range = this.range
        range.from = phase
        range.to = endPhase
        if (!constantPosition(meta.table, range, this.sample)) this.addNoteOwner(into, lane)
      }
    }
  }
  /**
   * A timeline lane playing in the range `noteOwners` checks, with the range it is evaluated over in `range` when it has one
   * (`ArrangementAutomation.visitLanesInRange`); bound once.
   */
  private readonly visitNoteLane = (lane: PlaybackLane, ranged: boolean): void => {
    const meta = this.metadata.get(lane)!
    if (ranged && (this.overrides.has(meta.key) || meta.uniform)) return
    if (!ranged) { this.addNoteOwner(this.ownersInto!, lane); return }
    if (!constantPosition(meta.table, this.range, this.sample)) this.addNoteOwner(this.ownersInto!, lane)
  }
  private addNoteOwner(into: NoteOwners, lane: PlaybackLane): void {
    if (lane.enabled && lane.points.length && lane.target.kind === 'graph' && lane.target.domain === 'notes' && lane.target.owner.kind === 'track') into.add(lane.target.owner.trackId)
  }
  /** Kept for the structural diagnostic; render planning uses reusable owner/component sets. */
  get noteLanes(): boolean {
    if (this.arrangement) return this.timeline.noteLanes
    for (const { queue } of this.tracks.values()) for (const clip of [queue.playback?.clip, queue.queued?.clip]) {
      if (clip?.lanes.some(lane => lane.enabled && lane.points.length && lane.target.kind === 'graph' && lane.target.domain === 'notes')) return true
    }
    return false
  }
  /** Whether anything can play in the current mode; with nothing, a block needs no planning horizon. */
  get configured(): boolean { return this.arrangement ? this.timeline.configured : this.tracks.size > 0 }
  overrideValues(): readonly ControlValue[] { return [...this.overrides.values()] }
  /**
   * Copy ownership that must survive planning a later queued transition in this horizon. `into` keeps the copy: it is
   * made again only after the overrides changed (or into another map), so a horizon allocates nothing.
   */
  copyOverrides(into: Map<string, number>): void {
    if (this.copied?.into === into && this.copied.version === this.overridesVersion) return
    into.clear()
    for (const [key, entry] of this.overrides) into.set(key, entry.value)
    this.copied = { into, version: this.overridesVersion }
  }
  readouts(): readonly ControlValue[] {
    const values: ControlValue[] = []
    for (let i = 0; i < this.activeCount; i++) {
      const { lane, value } = (this.active[i] as TargetSlot).active as LaneEntry
      values.push({ target: lane.target, value: value[0]! })
    }
    return values
  }
}

/** Where `noteOwners` adds the tracks whose note lanes can't be proved constant (the engine's reusable set). */
export interface NoteOwners {
  add(trackId: string): void
}

/** Equal endpoints alone are insufficient: a hold or ramp can leave and return within the range.
 * Compare normalized positions conservatively (even where rounding would produce the same scalar).
 */
const constantPosition = (table: LaneTable, range: BeatSpan, sample: ScaleValue): boolean => {
  const from = range.from, to = range.to
  // The positions at both ends (`automationPosition`, in place): undefined is `defined` false.
  sample[0] = from
  const defined = tablePositionAt(table, sample, table.discrete)
  const value = sample[0]!
  sample[0] = to
  if (tablePositionAt(table, sample, table.discrete) !== defined || (defined && sample[0]! !== value)) return false
  const beats = table.beats, values = table.values
  let lo = 0, hi = beats.length
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (beats[mid]! < from - 1e-10) lo = mid + 1; else hi = mid }
  // A point in the range breaks an undefined position, as `!== undefined` did.
  for (let i = lo; i < beats.length && beats[i]! <= to + 1e-10; i++) if (!defined || values[i]! !== value) return false
  return true
}
