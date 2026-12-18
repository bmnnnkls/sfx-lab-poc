import { type NoteEvents, inScope } from '../session'

/** How many held notes a mono or legato voice remembers; the oldest is dropped when one more arrives. */
export const NOTE_STACK_SIZE = 64

/** Which held note sounds in mono and legato (ADR-0007 rule 1), as `VoiceSettings.priority`'s index. */
export const PRIORITY_LAST = 0
export const PRIORITY_LOW = 1
export const PRIORITY_HIGH = 2

/**
 * The held notes of a mono or legato voice, oldest first: each its key, its velocity, its identity (as numbers, I4a decision 17: 1 in
 * `identified` when it has one) and its number from the note-on counter. Made once, at its full size; pushing, finding and removing move
 * entries in place and allocate nothing (ADR-0007 rule 5).
 */
export class NoteStack {
  readonly keys = new Float64Array(NOTE_STACK_SIZE)
  readonly velocities = new Float64Array(NOTE_STACK_SIZE)
  readonly numbers = new Float64Array(NOTE_STACK_SIZE)
  readonly identified = new Uint8Array(NOTE_STACK_SIZE)
  readonly source = new Int32Array(NOTE_STACK_SIZE)
  readonly channel = new Int32Array(NOTE_STACK_SIZE)
  readonly origin = new Float64Array(NOTE_STACK_SIZE)
  readonly place = new Float64Array(NOTE_STACK_SIZE)
  readonly pathHi = new Int32Array(NOTE_STACK_SIZE)
  readonly pathLo = new Int32Array(NOTE_STACK_SIZE)
  size = 0
  /** The entry the voice plays, -1 for none. */
  sounding = -1

  /** Adds the note of row `row` of `list` (its key, velocity and identity) as the newest, dropping the oldest when the stack is full. */
  push(list: NoteEvents, row: number, number: number): void {
    if (this.size === NOTE_STACK_SIZE) this.remove(0)
    const index = this.size++
    this.keys[index] = list.pitch[row] as number
    this.velocities[index] = list.velocity[row] as number
    this.numbers[index] = number
    this.identified[index] = list.identified[row] as number
    this.source[index] = list.source[row] as number
    this.channel[index] = list.channel[row] as number
    this.origin[index] = list.origin[row] as number
    this.place[index] = list.place[row] as number
    this.pathHi[index] = list.pathHi[row] as number
    this.pathLo[index] = list.pathLo[row] as number
  }

  /** Takes an entry out, the newer ones moving down; the sounding entry follows its note, or is -1 when it was this one. */
  remove(index: number): void {
    const last = this.size - 1
    for (let i = index; i < last; i++) {
      this.keys[i] = this.keys[i + 1] as number
      this.velocities[i] = this.velocities[i + 1] as number
      this.numbers[i] = this.numbers[i + 1] as number
      this.identified[i] = this.identified[i + 1] as number
      this.source[i] = this.source[i + 1] as number
      this.channel[i] = this.channel[i + 1] as number
      this.origin[i] = this.origin[i + 1] as number
      this.place[i] = this.place[i + 1] as number
      this.pathHi[i] = this.pathHi[i + 1] as number
      this.pathLo[i] = this.pathLo[i + 1] as number
    }
    this.size = last
    if (this.sounding === index) this.sounding = -1
    else if (this.sounding > index) this.sounding--
  }

  clear(): void {
    this.size = 0
    this.sounding = -1
  }

  /**
   * The entry `priority` picks, -1 when the stack is empty: the newest (`PRIORITY_LAST`), or the lowest or the highest key, of
   * equal keys the newest.
   */
  pick(priority: number): number {
    const size = this.size
    if (priority !== PRIORITY_LOW && priority !== PRIORITY_HIGH) return size - 1
    const keys = this.keys
    let best = -1
    for (let i = 0; i < size; i++) {
      const key = keys[i] as number
      if (best < 0) best = i
      else if (priority === PRIORITY_LOW ? key <= (keys[best] as number) : key >= (keys[best] as number)) best = i
    }
    return best
  }

  /**
   * The entry the note-off at row `row` of `list` ends: the one of its identity, or for a caller without one the oldest unidentified
   * entry of its key, as the poly pool finds a voice; -1 when none holds it.
   */
  find(list: NoteEvents, row: number): number {
    const identified = list.identified[row] === 1
    for (let i = 0; i < this.size; i++) {
      if (identified) {
        if (
          this.identified[i] === 1 &&
          this.source[i] === list.source[row] &&
          this.channel[i] === list.channel[row] &&
          this.origin[i] === list.origin[row] &&
          this.place[i] === list.place[row] &&
          this.pathHi[i] === list.pathHi[row] &&
          this.pathLo[i] === list.pathLo[row]
        ) return i
      } else if (this.identified[i] === 0 && this.keys[i] === list.pitch[row]) return i
    }
    return -1
  }

  /** Takes out every entry in a scope (`inScope`'s kind, source and channel; all of them in none); returns whether the sounding entry was among them. */
  removeScope(scope: number, source: number, channel: number): boolean {
    let sounding = false
    for (let i = this.size - 1; i >= 0; i--) {
      if (!inScope(this.identified[i] as number, this.source[i] as number, this.channel[i] as number, scope, source, channel)) continue
      if (i === this.sounding) sounding = true
      this.remove(i)
    }
    return sounding
  }
}
