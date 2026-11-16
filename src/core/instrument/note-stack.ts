import { inNoteScope, sameNote, type NoteIdentity, type NoteScope } from '../session'

/** How many held notes a mono or legato voice remembers; the oldest is dropped when one more arrives. */
export const NOTE_STACK_SIZE = 64

/** Which held note sounds in mono and legato (ADR-0007 rule 1), as `VoiceSettings.priority`'s index. */
export const PRIORITY_LAST = 0
export const PRIORITY_LOW = 1
export const PRIORITY_HIGH = 2

/**
 * The held notes of a mono or legato voice, oldest first: each its key, its velocity, its identity and its number from the
 * note-on counter. Made once, at its full size; pushing, finding and removing move entries in place and allocate nothing
 * (ADR-0007 rule 5).
 */
export class NoteStack {
  readonly keys = new Float64Array(NOTE_STACK_SIZE)
  readonly velocities = new Float64Array(NOTE_STACK_SIZE)
  readonly numbers = new Float64Array(NOTE_STACK_SIZE)
  private readonly identities: (NoteIdentity | undefined)[] = Array.from({ length: NOTE_STACK_SIZE }, () => undefined)
  size = 0
  /** The entry the voice plays, -1 for none. */
  sounding = -1

  identity(index: number): NoteIdentity | undefined {
    return this.identities[index]
  }

  /** Adds a held note as the newest, dropping the oldest when the stack is full. */
  push(key: number, velocity: number, identity: NoteIdentity | undefined, number: number): void {
    if (this.size === NOTE_STACK_SIZE) this.remove(0)
    const index = this.size++
    this.keys[index] = key
    this.velocities[index] = velocity
    this.numbers[index] = number
    this.identities[index] = identity
  }

  /** Takes an entry out, the newer ones moving down; the sounding entry follows its note, or is -1 when it was this one. */
  remove(index: number): void {
    const last = this.size - 1
    for (let i = index; i < last; i++) {
      this.keys[i] = this.keys[i + 1] as number
      this.velocities[i] = this.velocities[i + 1] as number
      this.numbers[i] = this.numbers[i + 1] as number
      this.identities[i] = this.identities[i + 1]
    }
    this.identities[last] = undefined
    this.size = last
    if (this.sounding === index) this.sounding = -1
    else if (this.sounding > index) this.sounding--
  }

  clear(): void {
    for (let i = 0; i < this.size; i++) this.identities[i] = undefined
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
   * The entry a note-off ends: the one of its identity, or for a caller without one the oldest unidentified entry of its key,
   * as the poly pool finds a voice; -1 when none holds it.
   */
  find(key: number, identity?: NoteIdentity): number {
    for (let i = 0; i < this.size; i++) {
      const held = this.identities[i]
      if (identity ? held !== undefined && sameNote(held, identity) : held === undefined && this.keys[i] === key) return i
    }
    return -1
  }

  /** Takes out every entry in `scope` (all of them without one); returns whether the sounding entry was among them. */
  removeScope(scope?: NoteScope): boolean {
    let sounding = false
    for (let i = this.size - 1; i >= 0; i--) {
      if (!inNoteScope(this.identities[i], scope)) continue
      if (i === this.sounding) sounding = true
      this.remove(i)
    }
    return sounding
  }
}
