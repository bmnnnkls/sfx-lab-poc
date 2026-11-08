import { arrangementLoopEnd, isAudioContent } from '../project'
import type { ArrangementClip, AudioClip, Clip } from '../project'
import type { AudioEvent, BeatSpan, NoteEvent, NoteIdentity } from '../session'
import { clipSettings } from './audio-clip-playback'

const KIND_PRIORITY: Record<NoteEvent['kind'], number> = { allOff: 0, noteOff: 1, noteOn: 2 }

const byTime = (a: NoteEvent, b: NoteEvent): number =>
  a.beat - b.beat || (KIND_PRIORITY[a.kind] ?? 0) - (KIND_PRIORITY[b.kind] ?? 0)

/** No events. Shared, so nothing may add to them: a list is made only when there is an event to put in it. */
const NO_NOTES: NoteEvent[] = []

/**
 * Plays the arrangement timeline of one track: which regions sound is *derived from the transport
 * position* rather than queued, so seeking the transport mid-song plays what is under the playhead.
 * A region's timeline start is its loop origin; audio stays phase-locked exactly like session clips.
 * A looping region repeats its clip until the next region on the track (`arrangementLoopEnd`).
 * Regions are set whole (`setRegions`); playing notes are not tracked for release on edits — the
 * prototype limitation that replaces the session launchers' stale-note release.
 */
export class ArrangementPlayer {
  protected regions: readonly ArrangementClip[] = []
  /**
   * Each region's start and where its loop ends (`arrangementLoopEnd`, which walks every region), in `regions`' order: worked
   * out once per `setRegions`, since the players ask every block, and a double read from region objects of several shapes,
   * or returned from a call that isn't inlined, is boxed.
   */
  protected starts = new Float64Array(0)
  protected loopEnds = new Float64Array(0)

  setRegions(regions: readonly ArrangementClip[]): void {
    this.regions = regions
    this.starts = Float64Array.from(regions, (region) => region.startBeat)
    this.loopEnds = Float64Array.from(regions, (region) => arrangementLoopEnd(region, regions))
  }

  /** Stateless apart from the region list: a stopped transport simply plays nothing. */
  reset(): void {}

  /**
   * Whether region `index` of this track sounds anywhere in the half-open beat range [from, to) (the boundary included, so
   * notes release there): a looping region spans from its start to the next region on the track, not to its own end.
   */
  protected soundsIn(index: number, from: number, to: number): boolean {
    return (this.starts[index] as number) < to && (this.loopEnds[index] as number) >= from
  }
}

/**
 * A MIDI clip's note times as the scan reads them, in typed arrays: reading a number from note objects of several shapes can
 * box it, and the scan reads every note of every sounding region every block. Made once per clip object played.
 */
interface RegionNotes {
  /** The clip's length, `[0]`. */
  readonly length: Float64Array
  readonly starts: Float64Array
  /** Where each note ends, `start + duration`. */
  readonly ends: Float64Array
}

const notesByClip = new WeakMap<Clip, RegionNotes>()

const regionNotes = (clip: Clip): RegionNotes => {
  let notes = notesByClip.get(clip)
  if (!notes) {
    notes = {
      length: Float64Array.of(clip.lengthBeats),
      starts: Float64Array.from(clip.notes, (note) => note.start),
      ends: Float64Array.from(clip.notes, (note) => note.start + note.duration),
    }
    notesByClip.set(clip, notes)
  }
  return notes
}

/** Note events of a track's arrangement, derived from the transport range. */
export class ArrangementNotes extends ArrangementPlayer {
  /** `collectEvents`'s range, kept here rather than passed (see `BeatSpan`). */
  private readonly span: BeatSpan = { from: Number.NaN, to: Number.NaN }

  constructor(private readonly source: string) {
    super()
  }

  setRegions(regions: readonly ArrangementClip[]): void {
    super.setRegions(regions)
    // Each clip's note times made now, not when the song first reaches it.
    for (const region of regions) if (!isAudioContent(region.content)) regionNotes(region.content)
  }

  /**
   * Events in [from, to), sorted by time. Ranges must be contiguous so every event is emitted once.
   * A region is followed one boundary past its end, so a note that runs to the end is released there.
   * A range without events returns a shared empty list (nothing may add to it), so it allocates nothing.
   */
  collectEvents(from: number, to: number): NoteEvent[] {
    this.span.from = from
    this.span.to = to
    return this.collect(this.span)
  }

  /** `collectEvents` over `span`'s range. */
  collect(span: BeatSpan): NoteEvent[] {
    const from = span.from, to = span.to
    let events = NO_NOTES
    const regions = this.regions
    for (let r = 0; r < regions.length; r++) {
      if (!this.soundsIn(r, from, to)) continue
      const region = regions[r] as ArrangementClip
      const clip: Clip | AudioClip = region.content
      if (isAudioContent(clip)) continue
      events = this.regionNoteEvents(clip, region, r, span, events)
    }
    return events.length > 1 ? events.sort(byTime) : events
  }

  /**
   * The note events of MIDI region `index` in `span`, added to `events` (or to a new list when `events` is the shared empty
   * one; the list is returned). A non-looping region plays *once*, spanning its own length; notes are cut at its end. A
   * looping region repeats its clip, each pass cut at the pass end (a note runs at most to the end of the clip), until the
   * loop end — which may fall mid-pass and cut that pass short. A method, and its numbers read from typed arrays and the
   * span, so nothing is boxed in the scan (every block); only an event made allocates.
   */
  private regionNoteEvents(clip: Clip, region: ArrangementClip, index: number, span: BeatSpan, events: NoteEvent[]): NoteEvent[] {
    const notes = regionNotes(clip)
    const length = notes.length[0] as number
    const noteStarts = notes.starts, noteEnds = notes.ends
    const startBeat = this.starts[index] as number
    const localFrom = span.from - startBeat
    const localTo = span.to - startBeat
    // The loop spans [start, loopEnd); passes are whole clips, the last one cut at the loop end.
    const loopSpan = (this.loopEnds[index] as number) - startBeat

    // Start one pass early: a note that ends exactly on a pass boundary belongs to the previous pass. `Math.max` and
    // `Math.min` written out below (a tier that calls the builtins boxes their result).
    const early = Math.floor(localFrom / length) - 1
    const firstPass = early > 0 ? early : early !== early ? early : 0
    for (let pass = firstPass; pass * length < loopSpan; pass++) {
      const passStart = pass * length
      const full = passStart + length
      const passEnd = loopSpan < full ? loopSpan : loopSpan !== loopSpan ? loopSpan : full
      const passLength = passEnd - passStart
      for (let i = 0; i < noteStarts.length; i++) {
        const start = noteStarts[i] as number
        if (start >= passLength) continue
        const end = noteEnds[i] as number
        const on = passStart + start
        const off = passStart + (passLength < end ? passLength : passLength !== passLength ? passLength : end)
        const starts = on >= localFrom && on < localTo
        const ends = off >= localFrom && off < localTo
        // Identity belongs to an emitted event, not every idle scan of every stored note.
        if (!starts && !ends) continue
        const note = clip.notes[i]!
        if (events === NO_NOTES) events = []
        const identity: NoteIdentity = {
          source: this.source,
          channel: 0,
          id: JSON.stringify(region.loop ? ['arr', region.id, pass, note.id] : ['arr', region.id, note.id]),
        }
        if (starts) {
          events.push({ beat: startBeat + on, kind: 'noteOn', pitch: note.pitch, velocity: note.velocity, identity })
        }
        if (ends) {
          events.push({ beat: startBeat + off, kind: 'noteOff', pitch: note.pitch, identity })
        }
      }
    }
    return events
  }
}

/** A start or a stop of the arrangement's audio, in a record the player reuses; read as an `AudioEvent` (a stop's `clip` and `origin` are stale). */
interface AudioEventRecord {
  beat: number
  kind: 'start' | 'stop'
  clip: AudioClip
  origin: number
}

const audioEventRecord = (): AudioEventRecord => ({ beat: Number.NaN, kind: 'stop', clip: null as unknown as AudioClip, origin: Number.NaN })

/**
 * Start/stop events of a track's arrangement: a region starts when the transport reaches it — or, when
 * playback begins (or seeks) inside it, joins immediately in phase — and stops at its loop end (its own
 * end, or the next region on the track when it loops). A looping region keeps its clip looping for the
 * whole span: the start event enables the clip's own loop so the read position wraps each pass.
 */
export class ArrangementAudio extends ArrangementPlayer {
  /**
   * The ids of the regions playing, in the order they started (the first `playingCount`), so a seek into a region starts it
   * at the seek position. A list rather than a `Set`, walked without an iterator and emptied without a new table.
   */
  private playing: string[] = []
  private playingCount = 0
  /** Each looping audio region's clip with its loop on, made once per `setRegions` (undefined for the others). */
  private looped: (AudioClip | undefined)[] = []
  /** The events of the latest `collect`: the first `count`, in records reused by the next call. */
  private records: AudioEventRecord[] = []
  private count = 0
  private readonly span: BeatSpan = { from: Number.NaN, to: Number.NaN }

  setRegions(regions: readonly ArrangementClip[]): void {
    super.setRegions(regions)
    this.looped = regions.map((region) => (region.loop && isAudioContent(region.content) ? { ...region.content, loop: true } : undefined))
    // Each clip's numbers made now, not when the song first reaches it.
    for (let r = 0; r < regions.length; r++) {
      const content = (regions[r] as ArrangementClip).content
      if (isAudioContent(content)) clipSettings(this.looped[r] ?? content)
    }
  }

  reset(): void {
    this.playingCount = 0
  }

  /**
   * Events in [from, to), sorted by beat. Ranges must be contiguous. `origin` is the loop base the player derives its phase
   * from. A new list of new events, for tests and tools; the engine reads `collect`.
   */
  collectEvents(from: number, to: number): AudioEvent[] {
    this.span.from = from
    this.span.to = to
    const count = this.collect(this.span)
    const events: AudioEvent[] = []
    for (let i = 0; i < count; i++) {
      const event = this.records[i] as AudioEventRecord
      events.push(event.kind === 'start' ? { beat: event.beat, kind: 'start', clip: event.clip, origin: event.origin } : { beat: event.beat, kind: 'stop' })
    }
    return events
  }

  /**
   * The events in [span.from, span.to), sorted by beat (stable, as `Array.prototype.sort`): returns how many, read with
   * `eventAt` until the next call, which reuses the records. Ranges must be contiguous. Allocates nothing once the records
   * have grown to the most events one range has had.
   */
  collect(span: BeatSpan): number {
    const from = span.from, to = span.to
    this.count = 0
    const regions = this.regions
    // The regions that sound in [from, to), in order.
    if (to > from) for (let r = 0; r < regions.length; r++) {
      if (!this.soundsIn(r, from, to)) continue
      const region = regions[r] as ArrangementClip
      const clip = region.content
      if (!isAudioContent(clip)) continue
      const start = this.starts[r] as number
      const end = this.loopEnds[r] as number
      if (!this.isPlaying(region.id)) {
        const event = this.add('start')
        // Each in its own branch: one number from either would be boxed.
        if (start >= from && start < to) event.beat = start
        else event.beat = from
        event.clip = this.looped[r] ?? clip
        event.origin = start
        this.playing[this.playingCount++] = region.id
      }
      if (end >= from && end < to && this.isPlaying(region.id)) {
        this.add('stop').beat = end
        this.stopPlaying(region.id)
      }
    }
    // Regions that were playing and are no longer active (moved away, deleted) stop now, in the order they started.
    for (let i = 0; i < this.playingCount;) {
      const index = regionIndexById(regions, this.playing[i] as string)
      if (index < 0 || !this.soundsIn(index, from, to)) {
        this.add('stop').beat = from
        this.removePlaying(i)
      } else i++
    }
    this.sortRecords()
    return this.count
  }

  /** Event `index` of the latest `collect`, valid until the next. */
  eventAt(index: number): AudioEvent {
    return this.records[index] as AudioEventRecord as AudioEvent
  }

  private add(kind: 'start' | 'stop'): AudioEventRecord {
    if (this.count === this.records.length) this.records.push(audioEventRecord())
    const event = this.records[this.count++] as AudioEventRecord
    event.kind = kind
    return event
  }

  /** A stable insertion sort of the records by beat: the order `Array.prototype.sort` gives, without its copy. */
  private sortRecords(): void {
    const records = this.records
    for (let i = 1; i < this.count; i++) {
      const entry = records[i] as AudioEventRecord
      let j = i - 1
      while (j >= 0 && (records[j] as AudioEventRecord).beat - entry.beat > 0) {
        records[j + 1] = records[j] as AudioEventRecord
        j--
      }
      records[j + 1] = entry
    }
  }

  private isPlaying(id: string): boolean {
    for (let i = 0; i < this.playingCount; i++) if (this.playing[i] === id) return true
    return false
  }

  private stopPlaying(id: string): void {
    for (let i = 0; i < this.playingCount; i++) {
      if (this.playing[i] !== id) continue
      this.removePlaying(i)
      return
    }
  }

  /** Takes id `index` out of the playing list, keeping the others in order. */
  private removePlaying(index: number): void {
    for (let i = index + 1; i < this.playingCount; i++) this.playing[i - 1] = this.playing[i] as string
    this.playingCount--
  }
}

/** The index of the first region with this id, as `findIndex` would give it. */
const regionIndexById = (regions: readonly ArrangementClip[], id: string): number => {
  for (let i = 0; i < regions.length; i++) if ((regions[i] as ArrangementClip).id === id) return i
  return -1
}
