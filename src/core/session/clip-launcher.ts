import type { Clip } from '../project'
import { DEFAULT_BEATS_PER_BAR } from '../shared'
import { LaunchQueue } from './launch-queue'
import { ALL_OFF, NOTE_OFF, NOTE_ON, NoteEvents, BY_TIME, SOURCE_SCOPE } from './note-events'
import { ROOT_PATH_HI, ROOT_PATH_LO } from './note-path'
import { type BeatSpan, BeatSpanRecord, type LauncherStatus, type NoteEvent } from './types'

/** Imported constants copied here: one read in a loop is boxed where V8 doesn't fold it. */
const ROOT_HI = ROOT_PATH_HI
const ROOT_LO = ROOT_PATH_LO

/**
 * A note's `place` in its identity (I4a decision 17) is its loop pass times this, plus its number: the numbers stay below it (they are
 * taken modulo it), and a pass below 2²⁹ keeps the sum exact.
 */
export const PASS_SPAN = 2 ** 24

/**
 * A clip's notes as the scan reads them, in typed arrays: reading a number from note objects of several shapes can box it (an
 * allocation per read), and the scan reads every note every block. Made when the clip is launched or set (command time), with each
 * note's number; with it, the notes of the clip that are held now, each as it was when it started.
 */
interface NoteTimes {
  readonly clip: Clip
  /** Whether the note starts inside the clip (a note at or past its end never plays). */
  readonly inside: Uint8Array
  readonly starts: Float64Array
  /** Where the note ends in a pass: its end, cut at the clip's. */
  readonly ends: Float64Array
  readonly pitches: Float64Array
  readonly velocities: Float64Array
  /** Each note's number, given to its id the first time the launcher is handed it, so an edit keeps it (`ClipLauncher.numberOf`). */
  readonly numbers: Float64Array
  /** 1 while the note sounds; the other columns say how it started: its pitch and start then, the pass's beat, its identity's numbers. */
  readonly held: Uint8Array
  readonly heldPitch: Float64Array
  readonly heldStart: Float64Array
  readonly heldBase: Float64Array
  readonly heldOrigin: Float64Array
  readonly heldPlace: Float64Array
  /** The order the held notes started in (a `Map`'s entries' order), for the releases an edit makes. */
  readonly heldOrder: Float64Array
}

/**
 * Plays one clip at a time on a single track, Ableton-style: launching queues the
 * clip, which takes over at the next quantize boundary and then loops.
 */
export class ClipLauncher {
  private readonly queue: LaunchQueue<Clip>
  /** Each clip's times, made when it is launched or set (`timesOf`). */
  private readonly timesByClip = new WeakMap<Clip, NoteTimes>()
  /** Each note id's number (I4a decision 17: numbered when it is set, at command time). */
  private readonly noteNumbers = new Map<string, number>()
  private nextNumber = 0
  /** The launch playing: its serial, counted at every launch that takes over, the `origin` of its notes' identities. */
  private serial = 0
  /** Counts held notes as they start (`NoteTimes.heldOrder`). */
  private heldCount = 0
  /** Note-offs to play at the start of the next range (their notes were edited away mid-sound), at beat 0 until then: made at the first (command time). */
  private pendingReleases: NoteEvents | null = null
  /** The events of the latest `collect`, reused by the next. */
  private readonly out = new NoteEvents(16)
  /** End of the last range handed out: the current play position. */
  private cursorBeat = 0
  /** `collectEvents`'s range, and the stretch `clipEvents` scans: kept here rather than passed (see `BeatSpan`). */
  private readonly span: BeatSpan = new BeatSpanRecord()
  private scanFrom = Number.NaN
  private scanTo = Number.NaN
  /** The playing clip's times, looked up again only when another clip object plays (a `WeakMap.get` every range otherwise). */
  private times: NoteTimes | null = null

  /** `source`: the number of the notes' source (I4a decision 17); without one the notes carry no identity (tests). */
  constructor(quantizeBeats = DEFAULT_BEATS_PER_BAR, private readonly source?: number) {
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
    this.timesOf(clip)
    this.queue.launch(clip)
  }

  /** Queues a stop at the next boundary. */
  stop(): void {
    this.queue.stop()
  }

  /** Drops all state immediately (transport stopped). */
  reset(): void {
    this.clearHeld()
    this.queue.reset()
    this.pendingReleases?.clear()
  }

  /**
   * Swaps in edited clip data while playing/queued, or stops if the clip is gone. Notes that are
   * sounding right now but were deleted, moved, re-pitched or cut short by the edit are released,
   * so editing a running clip never leaves a note stuck on.
   */
  syncClips(clips: readonly (Clip | null)[]): void {
    for (const clip of clips) if (clip) this.timesOf(clip)
    const before = this.playback?.clip
    this.queue.sync(clips)
    this.releaseStaleNotes(before)
  }

  status(): LauncherStatus {
    return this.queue.status()
  }

  /** Events in [from, to) as objects, for tests and tools (`collect` is the engine's). */
  collectEvents(from: number, to: number): NoteEvent[] {
    this.span.from = from
    this.span.to = to
    return this.collect(this.span).toArray()
  }

  /**
   * Events in the half-open beat range [from, to), sorted by time, in a list reused by the next call. Ranges must be contiguous across
   * calls so every event is emitted exactly once. Allocates nothing once the list has grown to the most a range has held.
   */
  collect(span: BeatSpan): NoteEvents {
    const from = span.from, to = span.to
    const events = this.out
    events.clear()
    const releases = this.pendingReleases
    if (releases !== null && releases.count) {
      for (let i = 0; i < releases.count; i++) {
        // The index first: `copy` may grow the list, and `events.beat` read before it would be the old array.
        const copied = events.copy(releases, i)
        events.beat[copied] = from
      }
      releases.clear()
    }
    // The scan starts at `from`, or at a boundary inside the range; kept in the field, not a local that is either a number
    // or the boundary (one or the other would be boxed every call).
    this.scanFrom = from

    // Nothing queued, no boundary: the call (and its boxed arguments) is skipped.
    const boundary = this.queue.queued ? this.queue.pendingBoundary(from - 1e-10, to - 1e-10) : null
    if (boundary !== null) {
      this.scanTo = boundary
      this.clipEvents(events)
      const row = events.add(ALL_OFF)
      events.beat[row] = boundary
      if (this.source !== undefined) {
        events.identified[row] = SOURCE_SCOPE
        events.source[row] = this.source
      }
      this.clearHeld()
      const launching = this.queue.queued?.clip ?? null
      this.queue.commit(boundary)
      if (launching !== null) this.serial++
      this.scanFrom = boundary
    }

    this.scanTo = to
    this.clipEvents(events)
    this.cursorBeat = to
    events.sort(BY_TIME)
    return events
  }

  /** The times of `clip` (made the first time it is asked for, its notes numbered then). */
  private timesOf(clip: Clip): NoteTimes {
    let times = this.timesByClip.get(clip)
    if (times) return times
    const length = clip.lengthBeats
    const notes = clip.notes
    const count = notes.length
    times = {
      clip,
      inside: new Uint8Array(count),
      starts: new Float64Array(count),
      ends: new Float64Array(count),
      pitches: new Float64Array(count),
      velocities: new Float64Array(count),
      numbers: new Float64Array(count),
      held: new Uint8Array(count),
      heldPitch: new Float64Array(count),
      heldStart: new Float64Array(count),
      heldBase: new Float64Array(count),
      heldOrigin: new Float64Array(count),
      heldPlace: new Float64Array(count),
      heldOrder: new Float64Array(count),
    }
    for (let i = 0; i < count; i++) {
      const note = notes[i]!
      times.inside[i] = note.start >= length ? 0 : 1
      times.starts[i] = note.start
      times.ends[i] = Math.min(note.start + note.duration, length)
      times.pitches[i] = note.pitch
      times.velocities[i] = note.velocity
      times.numbers[i] = this.numberOf(note.id)
    }
    this.timesByClip.set(clip, times)
    return times
  }

  private numberOf(noteId: string): number {
    let number = this.noteNumbers.get(noteId)
    if (number === undefined) {
      number = this.nextNumber++ % PASS_SPAN
      this.noteNumbers.set(noteId, number)
    }
    return number
  }

  /** Forgets the held notes (a boundary's everything-off or a stop released them). */
  private clearHeld(): void {
    const clip = this.playback?.clip
    const times = clip ? this.timesByClip.get(clip) : undefined
    if (times) times.held.fill(0)
  }

  /**
   * After an edit (command time): the held notes of the clip that played (`before`), in the order they started, each kept, at its
   * place in the clip that plays now, when its note is still there as it started and has not ended, or released at the next range.
   */
  private releaseStaleNotes(before: Clip | undefined): void {
    const old = before ? this.timesByClip.get(before) : undefined
    if (!old) return
    const clip = this.playback?.clip
    const now = clip ? this.timesOf(clip) : undefined
    const held: number[] = []
    for (let i = 0; i < old.held.length; i++) if (old.held[i] === 1) held.push(i)
    held.sort((a, b) => (old.heldOrder[a] as number) - (old.heldOrder[b] as number))
    old.held.fill(0)
    for (const i of held) {
      const id = old.clip.notes[i]!.id
      const index = clip ? clip.notes.findIndex((candidate) => candidate.id === id) : -1
      const note = index >= 0 ? clip!.notes[index] : undefined
      const stillValid =
        clip !== undefined &&
        note !== undefined &&
        note.pitch === old.heldPitch[i] &&
        note.start === old.heldStart[i] &&
        (old.heldBase[i] as number) + Math.min(note.start + note.duration, clip.lengthBeats) >= this.cursorBeat
      if (stillValid && now) {
        now.held[index] = 1
        now.heldPitch[index] = old.heldPitch[i] as number
        now.heldStart[index] = old.heldStart[i] as number
        now.heldBase[index] = old.heldBase[i] as number
        now.heldOrigin[index] = old.heldOrigin[i] as number
        now.heldPlace[index] = old.heldPlace[i] as number
        now.heldOrder[index] = old.heldOrder[i] as number
        continue
      }
      const releases = (this.pendingReleases ??= new NoteEvents(4))
      const row = releases.add(NOTE_OFF)
      releases.pitch[row] = old.heldPitch[i] as number
      this.identify(releases, row, old.heldOrigin, old.heldPlace, i)
    }
  }

  /** Row `row` of `list` takes the identity of note `i` (`origins[i]`, `places[i]`) of this launcher's source, if it has one. */
  private identify(list: NoteEvents, row: number, origins: Float64Array, places: Float64Array, i: number): void {
    if (this.source === undefined) return
    list.identified[row] = 1
    list.source[row] = this.source
    list.channel[row] = 0
    list.origin[row] = origins[i] as number
    list.place[row] = places[i] as number
    list.pathHi[row] = ROOT_PATH_HI
    list.pathLo[row] = ROOT_PATH_LO
  }

  /** Adds the clip's events in [`scanFrom`, `scanTo`) to `events`. */
  private clipEvents(events: NoteEvents): void {
    const from = this.scanFrom, to = this.scanTo
    const playback = this.playback
    if (!playback || to <= from) return
    const clip = playback.clip
    const startBeat = playback.startBeat
    const length = clip.lengthBeats
    const localFrom = from - startBeat
    const localTo = to - startBeat
    let times = this.times
    if (times === null || times.clip !== clip) {
      times = this.timesOf(clip)
      this.times = times
    }
    const { inside, starts: noteStarts, ends: noteEnds, numbers, held } = times
    const identified = this.source !== undefined
    const source = this.source ?? 0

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
        if (!starts && !ends) continue
        // The identity's numbers written here, not handed to a helper: a place past a small integer's range would be boxed.
        const place = loop * PASS_SPAN + (numbers[i] as number)
        if (starts) {
          const row = events.add(NOTE_ON)
          events.beat[row] = startBeat + on
          events.pitch[row] = times.pitches[i] as number
          events.velocity[row] = times.velocities[i] as number
          if (identified) {
            events.identified[row] = 1
            events.source[row] = source
            events.origin[row] = this.serial
            events.place[row] = place
            events.pathHi[row] = ROOT_HI
            events.pathLo[row] = ROOT_LO
          }
          if (held[i] === 0) times.heldOrder[i] = this.heldCount++
          held[i] = 1
          times.heldPitch[i] = times.pitches[i] as number
          times.heldStart[i] = noteStarts[i] as number
          times.heldBase[i] = startBeat + loopStart
          times.heldOrigin[i] = this.serial
          times.heldPlace[i] = place
        }
        if (ends) {
          const row = events.add(NOTE_OFF)
          events.beat[row] = startBeat + off
          events.pitch[row] = times.pitches[i] as number
          if (identified) {
            events.identified[row] = 1
            events.source[row] = source
            events.origin[row] = this.serial
            events.place[row] = place
            events.pathHi[row] = ROOT_HI
            events.pathLo[row] = ROOT_LO
          }
          held[i] = 0
        }
      }
    }
  }
}
