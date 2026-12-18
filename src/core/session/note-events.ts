import { ROOT_PATH_HI, ROOT_PATH_LO } from './note-path'
import type { NoteEvent, NoteIdentity } from './types'

/** A row's kind, in `NoteEvents.kind`; the numbers are the order of three events at one beat (everything off, then note-offs, then note-ons). */
export const ALL_OFF = 0
export const NOTE_OFF = 1
export const NOTE_ON = 2

/** An everything-off row's scope, in `NoteEvents.identified`: none (everything), a source, or a source and a channel. */
export const NO_SCOPE = 0
export const SOURCE_SCOPE = 1
export const CHANNEL_SCOPE = 2

/** The orders `NoteEvents.sort` puts the rows in, each stable: by beat then kind (the notes' time order), by frame, or by beat alone. */
export const BY_TIME = 0
export const BY_FRAME = 1
export const BY_BEAT = 2

/** Below this many rows a sort is an insertion sort over the rows' order; at or above it, a merge sort (both stable, neither allocating). */
const INSERTION_LIMIT = 32

const KINDS = ['allOff', 'noteOff', 'noteOn'] as const

/**
 * A list of note events, a row per event in columns of typed arrays (I4a decision 16; ADR-0005 "Engine side": note scheduling reuses
 * rows of lists), owned by what fills it (a clip launcher, the arrangement, the live notes, a note effect's output, a track's schedule)
 * and filled again every range from `clear`. A row's columns:
 *
 * * `beat`, `frame` (the block's frame, set by the engine for a track's schedule), `kind` (`NOTE_ON`, `NOTE_OFF`, `ALL_OFF`);
 * * `pitch` (a whole number: the sanitizer rounds a clip's, a key's is checked, and every note effect moves it by whole semitones; a
 *   small integer, so a pitch handed to a call is never boxed) and `velocity` (0 for a note-off; both 0 for an everything-off);
 * * `identified`: for a note, 1 when it carries an identity, 0 for a caller without one (the tests' and tools' legacy notes); for an
 *   everything-off, its scope (`NO_SCOPE`, `SOURCE_SCOPE`, `CHANNEL_SCOPE`), whose source and channel are in the identity's columns;
 * * the identity (I4a decision 17; `NoteIdentity`): `source`, `channel`, `origin` and `place` (where the note comes from, two exact
 *   numbers), `pathHi` and `pathLo` (the 64-bit path a note effect mixes its children's tokens into, `note-path.ts`).
 *
 * A list grows by doubling when a range needs more rows than it has, outside the steady state; nothing else allocates: rows are
 * written in place (`add`, `copy`), and `sort` permutes them through one set of scratch columns all the lists share (the audio thread
 * sorts one list at a time), which grows the first time a list longer than any sorted before is out of order. A double passed to a
 * call V8 doesn't inline is boxed, so values go into the columns where they are worked out, never through a parameter.
 * `toArray()` gives the rows as `NoteEvent` objects, for the tests, the tools and `heardNotes`.
 */
export class NoteEvents {
  /** The rows in use, 0 to `count − 1`. */
  count = 0
  beat: Float64Array
  frame: Int32Array
  kind: Uint8Array
  pitch: Int32Array
  velocity: Float64Array
  identified: Uint8Array
  source: Int32Array
  channel: Int32Array
  origin: Float64Array
  place: Float64Array
  pathHi: Int32Array
  pathLo: Int32Array

  constructor(capacity = 16) {
    const size = Math.max(1, capacity)
    const columns = makeColumns(size)
    this.beat = columns.beat
    this.frame = columns.frame
    this.kind = columns.kind
    this.pitch = columns.pitch
    this.velocity = columns.velocity
    this.identified = columns.identified
    this.source = columns.source
    this.channel = columns.channel
    this.origin = columns.origin
    this.place = columns.place
    this.pathHi = columns.pathHi
    this.pathLo = columns.pathLo
  }

  /** The rows a list holds before it grows. */
  get capacity(): number {
    return this.beat.length
  }

  clear(): void {
    this.count = 0
  }

  /**
   * A new row of `kind` at the end, its index returned: beat, pitch and velocity 0, frame 0, no identity (and an everything-off with no
   * scope). The caller writes its values into the columns.
   */
  add(kind: number): number {
    if (this.count === this.beat.length) this.grow()
    const row = this.count++
    this.beat[row] = 0
    this.frame[row] = 0
    this.kind[row] = kind
    this.pitch[row] = 0
    this.velocity[row] = 0
    this.identified[row] = 0
    this.source[row] = 0
    this.channel[row] = 0
    this.origin[row] = 0
    this.place[row] = 0
    this.pathHi[row] = 0
    this.pathLo[row] = 0
    return row
  }

  /** A copy of row `row` of `from` at the end, its index returned. */
  copy(from: NoteEvents, row: number): number {
    if (this.count === this.beat.length) this.grow()
    const to = this.count++
    this.beat[to] = from.beat[row] as number
    this.frame[to] = from.frame[row] as number
    this.kind[to] = from.kind[row] as number
    this.pitch[to] = from.pitch[row] as number
    this.velocity[to] = from.velocity[row] as number
    this.identified[to] = from.identified[row] as number
    this.source[to] = from.source[row] as number
    this.channel[to] = from.channel[row] as number
    this.origin[to] = from.origin[row] as number
    this.place[to] = from.place[row] as number
    this.pathHi[to] = from.pathHi[row] as number
    this.pathLo[to] = from.pathLo[row] as number
    return to
  }

  /** Row `from` copied over row `to` of this list (a compaction moves rows down). */
  move(to: number, from: number): void {
    this.beat[to] = this.beat[from] as number
    this.frame[to] = this.frame[from] as number
    this.kind[to] = this.kind[from] as number
    this.pitch[to] = this.pitch[from] as number
    this.velocity[to] = this.velocity[from] as number
    this.identified[to] = this.identified[from] as number
    this.source[to] = this.source[from] as number
    this.channel[to] = this.channel[from] as number
    this.origin[to] = this.origin[from] as number
    this.place[to] = this.place[from] as number
    this.pathHi[to] = this.pathHi[from] as number
    this.pathLo[to] = this.pathLo[from] as number
  }

  /** Every row of `from` after the rows here. */
  append(from: NoteEvents): void {
    for (let row = 0; row < from.count; row++) this.copy(from, row)
  }

  /** Row `row`'s identity (or scope) and its flag from row `fromRow` of `from`; the path as it is there. */
  copyIdentity(row: number, from: NoteEvents, fromRow: number): void {
    this.identified[row] = from.identified[fromRow] as number
    this.source[row] = from.source[fromRow] as number
    this.channel[row] = from.channel[fromRow] as number
    this.origin[row] = from.origin[fromRow] as number
    this.place[row] = from.place[fromRow] as number
    this.pathHi[row] = from.pathHi[fromRow] as number
    this.pathLo[row] = from.pathLo[fromRow] as number
  }

  /**
   * Puts the rows in `by`'s order (`BY_TIME`, `BY_FRAME`, `BY_BEAT`), keeping the order they were added in among equals: what a stable
   * `Array.prototype.sort` with the comparison gives (`a.beat − b.beat || kind`, `a.frame − b.frame`, `a.beat − b.beat`), without a copy.
   * Rows already in order are left as they are, after one pass.
   */
  sort(by: number): void {
    const count = this.count
    if (count < 2) return
    let ordered = true
    for (let i = 1; i < count && ordered; i++) if (this.after(i - 1, i, by)) ordered = false
    if (ordered) return
    sortScratch(count)
    const order = SCRATCH.order
    for (let i = 0; i < count; i++) order[i] = i
    if (count < INSERTION_LIMIT) {
      for (let i = 1; i < count; i++) {
        const entry = order[i] as number
        let j = i - 1
        while (j >= 0 && this.after(order[j] as number, entry, by)) {
          order[j + 1] = order[j] as number
          j--
        }
        order[j + 1] = entry
      }
    } else this.mergeSort(count, by)
    this.permute(count)
  }

  /** Whether row `a` goes after row `b` in `by`'s order (strictly: equal rows keep their places). */
  private after(a: number, b: number, by: number): boolean {
    if (by === BY_FRAME) return (this.frame[a] as number) > (this.frame[b] as number)
    const left = this.beat[a] as number, right = this.beat[b] as number
    // `a.beat − b.beat || …`, as the comparisons read: of two infinite beats of one sign the difference is NaN, and the kind decides.
    const difference = left - right
    if (difference > 0) return true
    if (difference < 0 || by === BY_BEAT) return false
    return (this.kind[a] as number) > (this.kind[b] as number)
  }

  /** A bottom-up merge sort of the scratch order's first `count` entries (stable), through its other half. */
  private mergeSort(count: number, by: number): void {
    let source = SCRATCH.order, target = SCRATCH.merged
    for (let width = 1; width < count; width *= 2) {
      for (let low = 0; low < count; low += 2 * width) {
        const middle = low + width < count ? low + width : count
        const high = low + 2 * width < count ? low + 2 * width : count
        let i = low, j = middle, k = low
        while (i < middle && j < high) {
          if (this.after(source[i] as number, source[j] as number, by)) target[k++] = source[j++] as number
          else target[k++] = source[i++] as number
        }
        while (i < middle) target[k++] = source[i++] as number
        while (j < high) target[k++] = source[j++] as number
      }
      const swap = source
      source = target
      target = swap
    }
    if (source !== SCRATCH.order) {
      SCRATCH.merged = SCRATCH.order
      SCRATCH.order = source
    }
  }

  /** The rows in the scratch order: written into the scratch columns, then back into the list's. */
  private permute(count: number): void {
    const to = SCRATCH.columns, order = SCRATCH.order
    for (let i = 0; i < count; i++) {
      const row = order[i] as number
      to.beat[i] = this.beat[row] as number
      to.frame[i] = this.frame[row] as number
      to.kind[i] = this.kind[row] as number
      to.pitch[i] = this.pitch[row] as number
      to.velocity[i] = this.velocity[row] as number
      to.identified[i] = this.identified[row] as number
      to.source[i] = this.source[row] as number
      to.channel[i] = this.channel[row] as number
      to.origin[i] = this.origin[row] as number
      to.place[i] = this.place[row] as number
      to.pathHi[i] = this.pathHi[row] as number
      to.pathLo[i] = this.pathLo[row] as number
    }
    for (let i = 0; i < count; i++) {
      this.beat[i] = to.beat[i] as number
      this.frame[i] = to.frame[i] as number
      this.kind[i] = to.kind[i] as number
      this.pitch[i] = to.pitch[i] as number
      this.velocity[i] = to.velocity[i] as number
      this.identified[i] = to.identified[i] as number
      this.source[i] = to.source[i] as number
      this.channel[i] = to.channel[i] as number
      this.origin[i] = to.origin[i] as number
      this.place[i] = to.place[i] as number
      this.pathHi[i] = to.pathHi[i] as number
      this.pathLo[i] = to.pathLo[i] as number
    }
  }

  private use(columns: Columns): void {
    this.beat = columns.beat
    this.frame = columns.frame
    this.kind = columns.kind
    this.pitch = columns.pitch
    this.velocity = columns.velocity
    this.identified = columns.identified
    this.source = columns.source
    this.channel = columns.channel
    this.origin = columns.origin
    this.place = columns.place
    this.pathHi = columns.pathHi
    this.pathLo = columns.pathLo
  }

  /** Twice the rows, the ones in use kept: a range that needs more than the list has, outside the steady state. */
  private grow(): void {
    const size = this.beat.length * 2
    const grown = makeColumns(size)
    const count = this.count
    grown.beat.set(this.beat.subarray(0, count))
    grown.frame.set(this.frame.subarray(0, count))
    grown.kind.set(this.kind.subarray(0, count))
    grown.pitch.set(this.pitch.subarray(0, count))
    grown.velocity.set(this.velocity.subarray(0, count))
    grown.identified.set(this.identified.subarray(0, count))
    grown.source.set(this.source.subarray(0, count))
    grown.channel.set(this.channel.subarray(0, count))
    grown.origin.set(this.origin.subarray(0, count))
    grown.place.set(this.place.subarray(0, count))
    grown.pathHi.set(this.pathHi.subarray(0, count))
    grown.pathLo.set(this.pathLo.subarray(0, count))
    this.use(grown)
  }

  /** Row `row` as a `NoteEvent` (for tests and tools; allocates). */
  eventAt(row: number): NoteEvent {
    const beat = this.beat[row] as number
    const kind = KINDS[this.kind[row] as number] ?? 'allOff'
    if (kind === 'allOff') {
      const scope = this.identified[row] as number
      if (scope === NO_SCOPE) return { beat, kind }
      return { beat, kind, scope: scope === CHANNEL_SCOPE ? { source: this.source[row] as number, channel: this.channel[row] as number } : { source: this.source[row] as number } }
    }
    const pitch = this.pitch[row] as number
    const identity = this.identified[row] === 1 ? { identity: this.identityAt(row) } : {}
    return kind === 'noteOn' ? { beat, kind, pitch, velocity: this.velocity[row] as number, ...identity } : { beat, kind, pitch, ...identity }
  }

  /** Row `row`'s identity as a `NoteIdentity` (for tests and tools; allocates). */
  identityAt(row: number): NoteIdentity {
    return {
      source: this.source[row] as number,
      channel: this.channel[row] as number,
      origin: this.origin[row] as number,
      place: this.place[row] as number,
      pathHi: this.pathHi[row] as number,
      pathLo: this.pathLo[row] as number,
    }
  }

  /** The rows as `NoteEvent` objects, in order (for tests, tools and `heardNotes`; allocates). */
  toArray(): NoteEvent[] {
    const events: NoteEvent[] = []
    for (let row = 0; row < this.count; row++) events.push(this.eventAt(row))
    return events
  }

  /**
   * A row for `event` at the end, its index returned (for tests and tools). A pitch that is not a whole number is refused: the column holds
   * whole numbers, and every source of the engine's notes gives one (`wholePitch`).
   */
  push(event: NoteEvent): number {
    if (event.kind !== 'allOff') wholePitch(event.pitch)
    const kind = event.kind === 'noteOn' ? NOTE_ON : event.kind === 'noteOff' ? NOTE_OFF : ALL_OFF
    const row = this.add(kind)
    this.beat[row] = event.beat
    if (event.kind === 'allOff') {
      if (event.scope) {
        this.identified[row] = event.scope.channel === undefined ? SOURCE_SCOPE : CHANNEL_SCOPE
        this.source[row] = event.scope.source
        this.channel[row] = event.scope.channel ?? 0
      }
      return row
    }
    this.pitch[row] = event.pitch
    if (event.kind === 'noteOn') this.velocity[row] = event.velocity
    if (event.identity) writeIdentity(this, row, event.identity)
    return row
  }

  /** A list holding `events`, in their order (for tests and tools). */
  static from(events: readonly NoteEvent[]): NoteEvents {
    const list = new NoteEvents(Math.max(1, events.length))
    for (const event of events) list.push(event)
    return list
  }
}

/**
 * Refuses a pitch that is not a whole number, where a note enters a list as a value (`NoteEvents.push`, the pool's `noteOn` and
 * `noteOff`): the pitch column is whole numbers (the sanitizer rounds a clip's, a key's is checked, the note effects move it by whole
 * semitones), and a fraction stored there would be cut off without a word.
 */
export const wholePitch = (pitch: number): void => {
  if (!Number.isInteger(pitch)) throw new RangeError(`A note's pitch is a whole number (${pitch})`)
}

/** Writes `identity` into row `row` of `list`, flagged as identified (for tests, tools and commands). */
export const writeIdentity = (list: NoteEvents, row: number, identity: NoteIdentity): void => {
  list.identified[row] = 1
  list.source[row] = identity.source
  list.channel[row] = identity.channel
  list.origin[row] = identity.origin
  list.place[row] = identity.place
  list.pathHi[row] = identity.pathHi ?? ROOT_PATH_HI
  list.pathLo[row] = identity.pathLo ?? ROOT_PATH_LO
}

interface Columns {
  beat: Float64Array
  frame: Int32Array
  kind: Uint8Array
  pitch: Int32Array
  velocity: Float64Array
  identified: Uint8Array
  source: Int32Array
  channel: Int32Array
  origin: Float64Array
  place: Float64Array
  pathHi: Int32Array
  pathLo: Int32Array
}

const makeColumns = (size: number): Columns => ({
  beat: new Float64Array(size),
  frame: new Int32Array(size),
  kind: new Uint8Array(size),
  pitch: new Int32Array(size),
  velocity: new Float64Array(size),
  identified: new Uint8Array(size),
  source: new Int32Array(size),
  channel: new Int32Array(size),
  origin: new Float64Array(size),
  place: new Float64Array(size),
  pathHi: new Int32Array(size),
  pathLo: new Int32Array(size),
})

/** What every list's `sort` works in: an order of rows, a merge sort's other half, and columns to permute the rows through. */
const SCRATCH = { order: new Int32Array(32), merged: new Int32Array(32), columns: makeColumns(32) }

/** The scratch made long enough for `count` rows: doubled past the longest list sorted so far, outside the steady state. */
const sortScratch = (count: number): void => {
  if (SCRATCH.order.length >= count) return
  let size = SCRATCH.order.length
  while (size < count) size *= 2
  SCRATCH.order = new Int32Array(size)
  SCRATCH.merged = new Int32Array(size)
  SCRATCH.columns = makeColumns(size)
}

/** No events: shared, so nothing may add to it (a list returned for a range with nothing in it). */
export const NO_NOTES = new NoteEvents(1)
