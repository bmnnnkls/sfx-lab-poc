import type { NoteTap, TapBoard } from '../notefx'

interface Entry {
  tap: NoteTap
  /** The pass the tap was written in; read only in that pass. */
  pass: number
}

/**
 * The engine's tap board: what each track's note graph produced in the range being scheduled, for the tracks that take
 * notes from it. `clear` starts a new pass rather than emptying a map (a `Map`'s `clear` allocates a new table, and
 * the engine clears the board before every range it schedules, down to every frame): a tap written in an earlier pass
 * reads as absent, as it did after a clear.
 */
export class NoteTaps implements TapBoard {
  private readonly entries = new Map<string, Entry>()
  private pass = 0

  clear(): void {
    this.pass++
  }

  get(trackId: string): NoteTap | undefined {
    const entry = this.entries.get(trackId)
    return entry !== undefined && entry.pass === this.pass ? entry.tap : undefined
  }

  set(trackId: string, tap: NoteTap): void {
    const entry = this.entries.get(trackId)
    if (entry) {
      entry.tap = tap
      entry.pass = this.pass
    } else this.entries.set(trackId, { tap, pass: this.pass })
  }

  /** Forgets a removed track's tap. */
  delete(trackId: string): void {
    this.entries.delete(trackId)
  }
}
