import type { AudioEvent } from '../session'

/** What a track hands the engine to run at a sample: a start or stop for an audio track (an instrument track's notes are rows of its own list, `TrackRuntime.scheduled`). */
export type ScheduledPayload = AudioEvent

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

/** Records ordinary content never fills in one block: a block's audio events of every track. */
const INITIAL_CAPACITY = 256

/** Above this many records a stretch is sorted by a merge sort instead of an insertion sort (both stable, neither allocating). */
export const INSERTION_SORT_LIMIT = 512

const record = (): ScheduledEvent => ({ beat: Number.NaN, frame: 0, order: 0, target: null, event: null })

/**
 * A block's audio events, in preallocated records reused from one block to the next (ADR-0005: scheduling reuses pooled event records,
 * no closure per event): the audio tracks' starts and stops, which the engine runs as it plans the block. Tracks `add` to it; the
 * engine sets each record's frame and order, and the list is sorted and run. A block with more events than the records doubles them
 * (allocating once), so nothing is dropped; nothing else allocates.
 */
export class ScheduledEvents {
  private records: ScheduledEvent[]
  /** A merge sort's other half, as long as `records`. */
  private merged: ScheduledEvent[]
  /** The records in use, `at(0)` to `at(count - 1)`. */
  count = 0

  /** `capacity` records to start with: a track's own list starts small and grows the first time a block needs more (`grow`). */
  constructor(capacity = INITIAL_CAPACITY) {
    this.records = Array.from({ length: capacity }, record)
    this.merged = this.records.slice()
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
   * short and nearly in order already; past `INSERTION_SORT_LIMIT` (no ordinary block comes near it), a bottom-up merge sort
   * through `merged`, which allocates nothing either.
   */
  sort(byOrder: boolean): void {
    const records = this.records
    if (this.count > INSERTION_SORT_LIMIT) {
      this.mergeSort(byOrder)
      return
    }
    for (let i = 1; i < this.count; i++) {
      const entry = records[i] as ScheduledEvent
      let j = i - 1
      while (j >= 0) {
        const before = records[j] as ScheduledEvent
        // Written out, not `goesAfter`: with the helper called here the probe's session-audio and telemetry scenes read 1.1 and 0.64
        // bytes a block where they read 0 (I4a step 6's rework), through what the engine's block loop compiles around this.
        if (before.frame < entry.frame || (before.frame === entry.frame && (!byOrder || before.order <= entry.order))) break
        records[j + 1] = before
        j--
      }
      records[j + 1] = entry
    }
  }

  /** A stable bottom-up merge sort of the records in use, through `merged` (the two arrays swap places when the passes end in it). */
  private mergeSort(byOrder: boolean): void {
    const count = this.count
    let source = this.records, target = this.merged
    for (let width = 1; width < count; width *= 2) {
      for (let low = 0; low < count; low += 2 * width) {
        const middle = low + width < count ? low + width : count
        const high = low + 2 * width < count ? low + 2 * width : count
        let i = low, j = middle, k = low
        while (i < middle && j < high) {
          if (goesAfter(source[i] as ScheduledEvent, source[j] as ScheduledEvent, byOrder)) target[k++] = source[j++] as ScheduledEvent
          else target[k++] = source[i++] as ScheduledEvent
        }
        while (i < middle) target[k++] = source[i++] as ScheduledEvent
        while (j < high) target[k++] = source[j++] as ScheduledEvent
      }
      const swap = source
      source = target
      target = swap
    }
    if (source !== this.records) {
      // The records past `count` stay in place: the sorted half takes them over from the other.
      for (let i = count; i < source.length; i++) source[i] = this.records[i] as ScheduledEvent
      this.merged = this.records
      this.records = source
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
    this.merged = grown.slice()
  }
}

/** Whether `before` goes after `entry`: a later frame, or (with `byOrder`) the same frame and a higher order (the merge sort's comparison; the insertion sort writes it out). */
const goesAfter = (before: ScheduledEvent, entry: ScheduledEvent, byOrder: boolean): boolean =>
  before.frame > entry.frame || (before.frame === entry.frame && byOrder && before.order > entry.order)
