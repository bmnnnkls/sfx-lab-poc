import { inScope } from './note-identity'
import type { NoteEvents } from './note-events'

/**
 * Notes kept by identity in typed columns (I4a: the note effects' sounding and pending notes, the merger's, the arpeggiator's held
 * chord, the clip launcher's and the keyboard's held notes), each with `width` numbers of its own in `values` (`values[index × width +
 * k]`). A note is found by its identity, or, with none (a legacy caller's), by its pitch. Rows stay in the order they were added, as a
 * `Map`'s entries do: `set` of a note already there keeps its place, and `remove` closes the gap. Grows by doubling outside the steady
 * state; nothing else allocates.
 */
export class NoteTable {
  count = 0
  identified: Uint8Array
  source: Int32Array
  channel: Int32Array
  origin: Float64Array
  place: Float64Array
  pathHi: Int32Array
  pathLo: Int32Array
  pitch: Int32Array
  values: Float64Array

  constructor(readonly width = 0, capacity = 8) {
    const size = Math.max(1, capacity)
    this.identified = new Uint8Array(size)
    this.source = new Int32Array(size)
    this.channel = new Int32Array(size)
    this.origin = new Float64Array(size)
    this.place = new Float64Array(size)
    this.pathHi = new Int32Array(size)
    this.pathLo = new Int32Array(size)
    this.pitch = new Int32Array(size)
    this.values = new Float64Array(size * Math.max(1, width))
  }

  /** The index of the note row `row` of `list` is (its identity, or its pitch when it has none), −1 when it is not here. */
  find(list: NoteEvents, row: number): number {
    const identified = list.identified[row] as number
    for (let i = 0; i < this.count; i++) {
      if (this.identified[i] !== identified) continue
      if (identified === 0) {
        if (this.pitch[i] === list.pitch[row]) return i
        continue
      }
      if (
        this.source[i] === list.source[row] &&
        this.channel[i] === list.channel[row] &&
        this.origin[i] === list.origin[row] &&
        this.place[i] === list.place[row] &&
        this.pathHi[i] === list.pathHi[row] &&
        this.pathLo[i] === list.pathLo[row]
      ) return i
    }
    return -1
  }

  /** The note of row `row` of `list` at the end, its numbers 0; its index returned. */
  add(list: NoteEvents, row: number): number {
    if (this.count === this.identified.length) this.grow()
    const i = this.count++
    this.identified[i] = list.identified[row] as number
    this.source[i] = list.source[row] as number
    this.channel[i] = list.channel[row] as number
    this.origin[i] = list.origin[row] as number
    this.place[i] = list.place[row] as number
    this.pathHi[i] = list.pathHi[row] as number
    this.pathLo[i] = list.pathLo[row] as number
    this.pitch[i] = list.pitch[row] as number
    const width = this.width
    for (let k = 0; k < width; k++) this.values[i * width + k] = 0
    return i
  }

  /** The note of row `row` of `list`: where it is, or added at the end (`Map.set`'s place). */
  set(list: NoteEvents, row: number): number {
    const found = this.find(list, row)
    return found >= 0 ? found : this.add(list, row)
  }

  /** Takes note `index` out, the later ones moving down. */
  remove(index: number): void {
    const last = this.count - 1
    const width = this.width
    for (let i = index; i < last; i++) {
      this.identified[i] = this.identified[i + 1] as number
      this.source[i] = this.source[i + 1] as number
      this.channel[i] = this.channel[i + 1] as number
      this.origin[i] = this.origin[i + 1] as number
      this.place[i] = this.place[i + 1] as number
      this.pathHi[i] = this.pathHi[i + 1] as number
      this.pathLo[i] = this.pathLo[i + 1] as number
      this.pitch[i] = this.pitch[i + 1] as number
      for (let k = 0; k < width; k++) this.values[i * width + k] = this.values[(i + 1) * width + k] as number
    }
    this.count = last
  }

  clear(): void {
    this.count = 0
  }

  /** Whether note `index` is in the scope of the everything-off at row `row` of `list` (every note is in no scope; only an identified one in a source's). */
  inScopeOf(index: number, list: NoteEvents, row: number): boolean {
    return inScope(this.identified[index] as number, this.source[index] as number, this.channel[index] as number, list.identified[row] as number, list.source[row] as number, list.channel[row] as number)
  }

  /** Row `row` of `list` takes note `index`'s identity (and its flag); its pitch is left as it is. */
  identityInto(index: number, list: NoteEvents, row: number): void {
    list.identified[row] = this.identified[index] as number
    list.source[row] = this.source[index] as number
    list.channel[row] = this.channel[index] as number
    list.origin[row] = this.origin[index] as number
    list.place[row] = this.place[index] as number
    list.pathHi[row] = this.pathHi[index] as number
    list.pathLo[row] = this.pathLo[index] as number
  }

  private grow(): void {
    const size = this.identified.length * 2
    const identified = new Uint8Array(size), source = new Int32Array(size), channel = new Int32Array(size)
    const origin = new Float64Array(size), place = new Float64Array(size), pathHi = new Int32Array(size), pathLo = new Int32Array(size)
    const pitch = new Int32Array(size), values = new Float64Array(size * Math.max(1, this.width))
    identified.set(this.identified)
    source.set(this.source)
    channel.set(this.channel)
    origin.set(this.origin)
    place.set(this.place)
    pathHi.set(this.pathHi)
    pathLo.set(this.pathLo)
    pitch.set(this.pitch)
    values.set(this.values)
    this.identified = identified
    this.source = source
    this.channel = channel
    this.origin = origin
    this.place = place
    this.pathHi = pathHi
    this.pathLo = pathLo
    this.pitch = pitch
    this.values = values
  }
}
