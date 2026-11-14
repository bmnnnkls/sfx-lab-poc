import type { Clip } from '../project'
import { DEFAULT_BEATS_PER_BAR } from '../shared'
import { LaunchQueue } from './launch-queue'
import { type BeatSpan, BeatSpanRecord, type LauncherStatus, type NoteEvent, type NoteIdentity } from './types'

/** A note that has started sounding and not yet ended, as it was when it started. */
interface HeldNote {
  readonly pitch: number
  readonly start: number
  /** Absolute beat at which the loop pass that triggered it began. */
  readonly loopBase: number
  readonly identity?: NoteIdentity
}

const KIND_PRIORITY: Record<NoteEvent['kind'], number> = { allOff: 0, noteOff: 1, noteOn: 2 }

const byTime = (a: NoteEvent, b: NoteEvent): number =>
  a.beat - b.beat || KIND_PRIORITY[a.kind] - KIND_PRIORITY[b.kind]

/** No events. Shared, so nothing may add to it: a list is made only when there is an event to put in it. */
const NO_EVENTS: NoteEvent[] = []

/**
 * A clip's note times as the scan reads them, in typed arrays: reading a number from note objects of several shapes can
 * box it (an allocation per read), and the scan reads every note every block. Made once per clip object played.
 */
interface NoteTimes {
  readonly clip: Clip
  /** Whether the note starts inside the clip (a note at or past its end never plays). */
  readonly inside: Uint8Array
  readonly starts: Float64Array
  /** Where the note ends in a pass: its end, cut at the clip's. */
  readonly ends: Float64Array
}

const noteTimes = (clip: Clip): NoteTimes => {
  const length = clip.lengthBeats
  const notes = clip.notes
  const times = { clip, inside: new Uint8Array(notes.length), starts: new Float64Array(notes.length), ends: new Float64Array(notes.length) }
  notes.forEach((note, i) => {
    times.inside[i] = note.start >= length ? 0 : 1
    times.starts[i] = note.start
    times.ends[i] = Math.min(note.start + note.duration, length)
  })
  return times
}

/**
 * Plays one clip at a time on a single track, Ableton-style: launching queues the
 * clip, which takes over at the next quantize boundary and then loops.
 */
export class ClipLauncher {
  private readonly queue: LaunchQueue<Clip>
  private readonly held = new Map<string, HeldNote>()
  /** Notes to release at the start of the next range (their notes were edited away mid-sound). */
  private pendingReleases: HeldNote[] = []
  /** End of the last range handed out: the current play position. */
  private cursorBeat = 0
  /** `collectEvents`'s range, and the stretch `clipEvents` scans: kept here rather than passed (see `BeatSpan`). */
  private readonly span: BeatSpan = new BeatSpanRecord()
  private scanFrom = Number.NaN
  private scanTo = Number.NaN
  /** The playing clip's note times, made again when another clip object plays. */
  private times: NoteTimes | null = null

  constructor(quantizeBeats = DEFAULT_BEATS_PER_BAR, private readonly source?: string) {
    this.queue = new LaunchQueue<Clip>(quantizeBeats)
  }

  /** The beats between the boundaries a launch or a stop waits for: a bar. */
  setQuantize(beats: number): void {
    this.queue.setQuantize(beats)
  }

  private get playback() {
    return this.queue.playback
  }

  launch(clip: Clip): void {
    this.queue.launch(clip)
  }

  /** Queues a stop at the next boundary. */
  stop(): void {
    this.queue.stop()
  }

  /** Drops all state immediately (transport stopped). */
  reset(): void {
    this.queue.reset()
    this.held.clear()
    this.pendingReleases = []
  }

  /**
   * Swaps in edited clip data while playing/queued, or stops if the clip is gone. Notes that are
   * sounding right now but were deleted, moved, re-pitched or cut short by the edit are released,
   * so editing a running clip never leaves a note stuck on.
   */
  syncClips(clips: readonly (Clip | null)[]): void {
    this.queue.sync(clips)
    this.releaseStaleNotes()
  }

  status(): LauncherStatus {
    return this.queue.status()
  }

  /**
   * Events in the half-open beat range [from, to), sorted by time. Ranges must be
   * contiguous across calls so every event is emitted exactly once. A range without events
   * returns a shared empty list (nothing may add to it), so it allocates nothing.
   */
  collectEvents(from: number, to: number): NoteEvent[] {
    this.span.from = from
    this.span.to = to
    return this.collect(this.span)
  }

  /** `collectEvents` over `span`'s range. */
  collect(span: BeatSpan): NoteEvent[] {
    const from = span.from, to = span.to
    let events = NO_EVENTS
    if (this.pendingReleases.length) {
      events = releases(this.pendingReleases, from)
      this.pendingReleases = []
    }
    // The scan starts at `from`, or at a boundary inside the range; kept in the field, not a local that is either a number
    // or the boundary (one or the other would be boxed every call).
    this.scanFrom = from

    // Nothing queued, no boundary: the call (and its boxed arguments) is skipped.
    const boundary = this.queue.queued ? this.queue.pendingBoundary(from - 1e-10, to - 1e-10) : null
    if (boundary !== null) {
      this.scanTo = boundary
      events = this.clipEvents(events === NO_EVENTS ? [] : events)
      events.push({ beat: boundary, kind: 'allOff', ...(this.source ? { scope: { source: this.source } } : {}) })
      this.held.clear()
      this.queue.commit(boundary)
      this.scanFrom = boundary
    }

    this.scanTo = to
    events = this.clipEvents(events)
    this.cursorBeat = to
    return events.length > 1 ? events.sort(byTime) : events
  }

  private releaseStaleNotes(): void {
    const clip = this.playback?.clip
    for (const [id, held] of this.held) {
      const note = clip?.notes.find((candidate) => candidate.id === id)
      const stillValid =
        clip !== undefined &&
        note !== undefined &&
        note.pitch === held.pitch &&
        note.start === held.start &&
        held.loopBase + Math.min(note.start + note.duration, clip.lengthBeats) >= this.cursorBeat
      if (!stillValid) {
        this.pendingReleases.push(held)
        this.held.delete(id)
      }
    }
  }

  /**
   * Adds the clip's events in [`scanFrom`, `scanTo`) to `events`, or to a new list when `events` is the shared empty one;
   * returns the list.
   */
  private clipEvents(events: NoteEvent[]): NoteEvent[] {
    const from = this.scanFrom, to = this.scanTo
    if (!this.playback || to <= from) return events
    const { clip, startBeat } = this.playback
    const length = clip.lengthBeats
    const localFrom = from - startBeat
    const localTo = to - startBeat
    if (this.times?.clip !== clip) this.times = noteTimes(clip)
    const { inside, starts: noteStarts, ends: noteEnds } = this.times

    // Start one loop early: a note that ends exactly on a loop boundary belongs to the previous pass.
    const firstLoop = Math.max(0, Math.floor(localFrom / length) - 1)
    const lastLoop = Math.floor(localTo / length)
    for (let loop = firstLoop; loop <= lastLoop; loop++) {
      const loopStart = loop * length
      for (let i = 0; i < inside.length; i++) {
        if (inside[i] === 0) continue
        const on = loopStart + (noteStarts[i] as number)
        const off = loopStart + (noteEnds[i] as number)
        const starts = on >= localFrom - 1e-10 && on < localTo - 1e-10
        const ends = off >= localFrom - 1e-10 && off < localTo - 1e-10
        // Identity belongs to an emitted event, not every idle scan of every stored note.
        if (!starts && !ends) continue
        const note = clip.notes[i]!
        if (events === NO_EVENTS) events = []
        const identity = this.source ? { source: this.source, channel: 0, id: JSON.stringify([clip.id, startBeat, loop, note.id]) } : undefined
        const owner = identity ? { identity } : {}
        if (starts) {
          events.push({ beat: startBeat + on, kind: 'noteOn', pitch: note.pitch, velocity: note.velocity, ...owner })
          this.held.set(note.id, { pitch: note.pitch, start: note.start, loopBase: startBeat + loopStart, ...owner })
        }
        if (ends) {
          events.push({ beat: startBeat + off, kind: 'noteOff', pitch: note.pitch, ...owner })
          this.held.delete(note.id)
        }
      }
    }
    return events
  }
}

/** A note-off at `beat` for each note. Out of `collect`, where a closure reading its locals would allocate a context per call. */
const releases = (notes: readonly HeldNote[], beat: number): NoteEvent[] => {
  const events: NoteEvent[] = []
  for (const note of notes) events.push({ beat, kind: 'noteOff', pitch: note.pitch, ...(note.identity ? { identity: note.identity } : {}) })
  return events
}
