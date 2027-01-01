import { ALL_OFF, NoteEvents, rowInScope } from '../session'

/** Beat comparisons share automation's tolerance so a rounded block end cannot consume the next sample's event. */
export const NOTE_BEAT_EPSILON = 1e-10

/**
 * Notes scheduled for later (an echo's repeats, an arpeggio step's note-off), released as the clock reaches them: rows of a list
 * (`list`, written in place by the effect that schedules them), kept in the order they were added. A beat to compare with is read from a
 * typed array (`limits[at]`), not passed: a double passed to a call is boxed.
 */
export class PendingNotes {
  readonly list = new NoteEvents(16)

  get size(): number {
    return this.list.count
  }

  /** Whether a note is due before `limits[at]`. */
  hasBefore(limits: Float64Array, at: number): boolean {
    const list = this.list
    const limit = (limits[at] as number) - NOTE_BEAT_EPSILON
    for (let row = 0; row < list.count; row++) if ((list.beat[row] as number) < limit) return true
    return false
  }

  /**
   * Moves the notes due before `limits[at]` to the end of `out`, in the order they were added (the caller sorts `out`; a stable sort of
   * it gives what sorting them first gave), the others staying in order.
   */
  takeBefore(limits: Float64Array, at: number, out: NoteEvents): void {
    const list = this.list
    const limit = (limits[at] as number) - NOTE_BEAT_EPSILON
    let kept = 0
    for (let row = 0; row < list.count; row++) {
      if ((list.beat[row] as number) < limit) out.copy(list, row)
      else {
        if (kept !== row) list.move(kept, row)
        kept++
      }
    }
    list.count = kept
  }

  /** Drops the notes in the scope of the everything-off at row `row` of `scopes` (every one when it has no scope). */
  cancel(scopes: NoteEvents, row: number): void {
    const list = this.list
    let kept = 0
    for (let i = 0; i < list.count; i++) {
      if (list.kind[i] !== ALL_OFF && rowInScope(list, i, scopes, row)) continue
      if (kept !== i) list.move(kept, i)
      kept++
    }
    list.count = kept
  }

  clear(): void {
    this.list.clear()
  }
}
