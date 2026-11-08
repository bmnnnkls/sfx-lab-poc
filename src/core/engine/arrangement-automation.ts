import type { PlaybackLane, TimelineAutomation, TimelineRegionLanes } from '../automation'
import type { BeatSpan } from '../session'
import { controlTargetKey } from '../control'

const EPSILON = 1e-10

/** Where a lane plays at a beat: the lane and the beat to evaluate it at (song beats, or the region's phase). */
export type LaneVisit = (lane: PlaybackLane, beat: number) => void

/**
 * Which lanes play while the arrangement plays, from the position, the way `ArrangementPlayer` answers which regions
 * sound. Per target, at most one source: a timeline lane of its owner while it is enabled and has points, else a lane
 * of the region playing on that track (the newest start under the beat), else none, so the target keeps its base.
 * Nothing here is per sample: the regions under the beat are found once and kept until the beat leaves their span.
 * The engine's calls (`visitLanes`, `visitLanesInRange`) take and hand on beats in records (a double passed to a call that
 * isn't inlined is boxed, and they run every frame), and allocate nothing.
 */
export class ArrangementAutomation {
  private owners: readonly PlaybackLane[] = []
  /** Targets a timeline lane takes; a region's lane on one of them stays silent. */
  private taken = new Set<string>()
  private keys = new Map<PlaybackLane, string>()
  /** Each track's regions with lanes, sorted by start, in the order the tracks first appear. */
  private byTrack: (readonly TimelineRegionLanes[])[] = []
  /** The region playing on each track at the prepared beat (the first `playingCount`), and the span of beats that stays true for. */
  private playing: TimelineRegionLanes[] = []
  private playingCount = 0
  private from = Infinity
  private to = -Infinity
  /** The beats the calls with plain numbers hand on (tests, tools). */
  private readonly beats: BeatSpan = { from: Number.NaN, to: Number.NaN }

  configure(timeline: TimelineAutomation | undefined): void {
    this.owners = timeline?.owners.flatMap((entry) => entry.lanes) ?? []
    this.keys = new Map()
    for (const lane of this.owners) this.keys.set(lane, controlTargetKey(lane.target))
    this.taken = new Set(this.owners.filter(playable).map((lane) => this.keys.get(lane)!))
    const byTrack = new Map<string, TimelineRegionLanes[]>()
    for (const region of timeline?.regions ?? []) {
      for (const lane of region.lanes) this.keys.set(lane, controlTargetKey(lane.target))
      const list = byTrack.get(region.trackId) ?? []
      list.push(region)
      byTrack.set(region.trackId, list)
    }
    // Sorted by start, a stable sort: of two equal starts the later in the list wins, as for audio.
    for (const list of byTrack.values()) list.sort((a, b) => a.start - b.start)
    this.byTrack = [...byTrack.values()]
    this.playing = new Array<TimelineRegionLanes>(this.byTrack.length)
    this.forget()
  }

  get configured(): boolean { return this.owners.length > 0 || this.byTrack.length > 0 }

  /** Whether any lane here addresses a note graph (a structural diagnostic). */
  get noteLanes(): boolean {
    for (const lane of this.keys.keys()) if (playable(lane) && lane.target.kind === 'graph' && lane.target.domain === 'notes') return true
    return false
  }

  /** Forgets the prepared regions (after a seek, the next beat finds them again). */
  forget(): void { this.from = Infinity; this.to = -Infinity }

  /** The key `controlTargetKey` gives a lane's target, computed once. */
  keyOf(lane: PlaybackLane): string { return this.keys.get(lane)! }

  /** Calls `visit` for each lane that plays at `beat`, with the beat to evaluate it at. */
  lanesAt(beat: number, visit: LaneVisit): void {
    const at = new Float64Array(1)
    this.beats.from = beat
    this.visitLanes(this.beats, at, (lane) => visit(lane, at[0]!))
  }

  /**
   * `lanesAt` at `span.from`, for the engine: before each `visit`, the beat to evaluate the lane at is put in `at[0]` (which
   * the visit may then overwrite).
   */
  visitLanes(span: BeatSpan, at: Float64Array, visit: (lane: PlaybackLane) => void): void {
    this.prepare(span)
    const beat = span.from
    const owners = this.owners
    for (let i = 0; i < owners.length; i++) {
      at[0] = beat
      visit(owners[i] as PlaybackLane)
    }
    for (let p = 0; p < this.playingCount; p++) {
      const region = this.playing[p] as TimelineRegionLanes
      const length = region.length
      const local = beat - region.start
      // `Math.max(0, x)` written out (NaN stays NaN, −0 becomes 0): a tier that calls the builtin boxes its result.
      const wrapped = local - Math.floor((local + EPSILON) / length) * length
      const phase = wrapped > 0 ? wrapped : wrapped !== wrapped ? wrapped : 0
      const lanes = region.lanes
      for (let l = 0; l < lanes.length; l++) {
        const lane = lanes[l] as PlaybackLane
        if (this.taken.has(this.keys.get(lane)!)) continue
        at[0] = phase
        visit(lane)
      }
    }
  }

  /**
   * The lanes that play between `from` and `to`, for the caller's constant-range proof, each with the range to check
   * (in the beats it is evaluated at), or `null` when it can't be constant there: its region wraps inside the range,
   * or a region starts or ends inside it, which changes the source on that track.
   */
  lanesIn(from: number, to: number, visit: (lane: PlaybackLane, range: readonly [number, number] | null) => void): void {
    const range: BeatSpan = { from: Number.NaN, to: Number.NaN }
    this.beats.from = from
    this.beats.to = to
    this.visitLanesInRange(this.beats, range, (lane, ranged) => visit(lane, ranged ? [range.from, range.to] : null))
  }

  /** `lanesIn` over `span`, for the engine: `ranged` says whether there is a range to check, written into `range` before the visit. */
  visitLanesInRange(span: BeatSpan, range: BeatSpan, visit: (lane: PlaybackLane, ranged: boolean) => void): void {
    this.prepare(span)
    const from = span.from, to = span.to
    const edge = to > this.to + EPSILON
    const owners = this.owners
    for (let i = 0; i < owners.length; i++) {
      range.from = from
      range.to = to
      visit(owners[i] as PlaybackLane, true)
    }
    for (let p = 0; p < this.playingCount; p++) {
      const region = this.playing[p] as TimelineRegionLanes
      const length = region.length
      const local = from - region.start
      const pass = Math.floor((local + EPSILON) / length)
      const a = local - pass * length, b = to - region.start - pass * length
      const ranged = !(edge || b >= length)
      const lanes = region.lanes
      for (let l = 0; l < lanes.length; l++) {
        const lane = lanes[l] as PlaybackLane
        if (this.taken.has(this.keys.get(lane)!)) continue
        // `Math.max(0, a)` written out, as in `visitLanes`.
        range.from = a > 0 ? a : a !== a ? a : 0
        range.to = b
        visit(lane, ranged)
      }
    }
    if (!edge) return
    const tracks = this.byTrack
    for (let t = 0; t < tracks.length; t++) {
      const list = tracks[t] as readonly TimelineRegionLanes[]
      for (let r = 0; r < list.length; r++) {
        const region = list[r] as TimelineRegionLanes
        if (!(region.end > from && region.start < to) || this.isPlaying(region)) continue
        const lanes = region.lanes
        for (let l = 0; l < lanes.length; l++) {
          range.from = 0
          range.to = 0
          visit(lanes[l] as PlaybackLane, false)
        }
      }
    }
  }

  private isPlaying(region: TimelineRegionLanes): boolean {
    for (let p = 0; p < this.playingCount; p++) if (this.playing[p] === region) return true
    return false
  }

  /** Finds the regions playing at `span.from`, unless the ones found last still are. */
  private prepare(span: BeatSpan): void {
    const beat = span.from
    if (beat >= this.from - EPSILON && beat < this.to - EPSILON) return
    this.playingCount = 0
    // `Math.max` and `Math.min` written out (a tier that calls the builtins boxes their result); the bounds are compared
    // with a margin only, so which of two equal numbers is kept doesn't matter.
    let from = -Infinity, to = Infinity
    const tracks = this.byTrack
    for (let t = 0; t < tracks.length; t++) {
      const list = tracks[t] as readonly TimelineRegionLanes[]
      let current: TimelineRegionLanes | undefined
      for (let r = 0; r < list.length; r++) {
        const region = list[r] as TimelineRegionLanes
        const start = region.start, end = region.end
        if (start <= beat + EPSILON) {
          if (start > from) from = start
          if (end > beat + EPSILON) current = region
          else if (end > from) from = end
        } else if (start < to) to = start
        if (end > beat + EPSILON && end < to) to = end
      }
      if (current) this.playing[this.playingCount++] = current
    }
    this.from = from
    this.to = to
  }
}

const playable = (lane: PlaybackLane) => lane.enabled && lane.points.length > 0
