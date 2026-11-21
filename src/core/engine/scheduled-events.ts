import type { AudioEvent, NoteEvent } from '../session'

/** What a track hands the engine to run at a sample: a note for an instrument track, a start or stop for an audio track. */
export type ScheduledPayload = NoteEvent | AudioEvent

/** The track that runs an event at its sample: `frame`, the block's frame it runs at. */
export interface ScheduledTarget {
  runEvent(event: ScheduledPayload, frame: number): void
}

/** One event the engine runs at a sample: what a track scheduled, and where the engine placed it. A record is reused. */
export interface ScheduledEvent {
  /** The transport beat the track scheduled it at. */
  beat: number
  /** The frame of the block it runs at, set by the engine from `beat`. */
  frame: number
  /** The track's schedule rank: of two events on one frame, the lower rank runs first. */
  order: number
  target: ScheduledTarget | null
  event: ScheduledPayload | null
}

/**
 * Records ordinary content never fills in one block: a block's audio events of every track, or one instrument track's notes (a dense
 * arpeggio schedules a few; note-graph automation collects a block's 128 frames into one list).
 */
const INITIAL_CAPACITY = 256

/** Above this many records a stretch is sorted by `Array.prototype.sort` instead of an insertion sort. */
export const INSERTION_SORT_LIMIT = 512

const byFrame = (a: ScheduledEvent, b: ScheduledEvent): number => a.frame - b.frame
const byFrameThenOrder = (a: ScheduledEvent, b: ScheduledEvent): number => a.frame - b.frame || a.order - b.order

const record = (): ScheduledEvent => ({ beat: Number.NaN, frame: 0, order: 0, target: null, event: null })

/**
 * A block's events, in preallocated records reused from one block to the next (ADR-0005: note scheduling reuses pooled event records,
 * no closure per event): the audio tracks' starts and stops, which the engine runs as it plans the block, or one instrument track's
 * notes, which the track runs as it renders (I4a decision 13). Tracks `add` to it; the engine sets each record's frame (and, for the
 * audio events, its order), and the list is sorted and run. A block with more events than the records doubles them (allocating once),
 * so nothing is dropped.
 */
export class ScheduledEvents {
  private records: ScheduledEvent[]
  /** The records in use, `at(0)` to `at(count - 1)`. */
  count = 0

  /** `capacity` records to start with: a track's own list starts small and grows the first time a block needs more (`grow`). */
  constructor(capacity = INITIAL_CAPACITY) {
    this.records = Array.from({ length: capacity }, record)
  }

  /** Adds `event`, at its beat, to be run on `target`. */
  add(target: ScheduledTarget, event: ScheduledPayload): void {
    if (this.count === this.records.length) this.grow()
    const entry = this.records[this.count++] as ScheduledEvent
    entry.beat = event.beat
    entry.frame = 0
    entry.order = 0
    entry.target = target
    entry.event = event
  }

  at(index: number): ScheduledEvent {
    return this.records[index] as ScheduledEvent
  }

  /** Empties the list, letting go of the events it held. */
  clear(): void {
    const records = this.records
    for (let i = 0; i < this.count; i++) {
      const entry = records[i] as ScheduledEvent
      entry.target = null
      entry.event = null
    }
    this.count = 0
  }

  /**
   * Sorts the records by frame, then (with `byOrder`) by order, keeping the order they were added in among equals: what a
   * stable `Array.prototype.sort` with the same comparison gives, without its copy. An insertion sort: the lists are
   * short and nearly in order already.
   */
  sort(byOrder: boolean): void {
    const records = this.records
    if (this.count > INSERTION_SORT_LIMIT) {
      // Insertion sort is quadratic: past the limit (no ordinary block comes near it), a stable `Array.prototype.sort` with
      // the same comparison. It allocates (the copy of the records in use, and the sort's own), on this path only.
      const used = records.slice(0, this.count).sort(byOrder ? byFrameThenOrder : byFrame)
      for (let i = 0; i < used.length; i++) records[i] = used[i] as ScheduledEvent
      return
    }
    for (let i = 1; i < this.count; i++) {
      const entry = records[i] as ScheduledEvent
      let j = i - 1
      while (j >= 0) {
        const before = records[j] as ScheduledEvent
        if (before.frame < entry.frame || (before.frame === entry.frame && (!byOrder || before.order <= entry.order))) break
        records[j + 1] = before
        j--
      }
      records[j + 1] = entry
    }
  }

  /** Runs the record's event on its track, at its frame. */
  static run(entry: ScheduledEvent): void {
    ;(entry.target as ScheduledTarget).runEvent(entry.event as ScheduledPayload, entry.frame)
  }

  private grow(): void {
    const records = this.records
    const grown = Array.from({ length: records.length * 2 }, record)
    for (let i = 0; i < records.length; i++) grown[i] = records[i] as ScheduledEvent
    this.records = grown
  }
}
