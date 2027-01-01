import { glideStep } from './glide'

/** `VoiceRun.last`'s fourth field: 1 once a note has started in the run, so the next one may glide from it. */
export const RUN_HAS_LAST = 3

/**
 * What a track's run keeps for its notes (ADR-0012 rule 1, ADR-0007 rule 2): the note-on counter, whose value at a note-on is
 * the note's number (its per-note randomness, never the slot), and where the last started note's pitch is now, its glide
 * included, which the next note glides from. The track's runtime owns one and hands it to every instrument it builds, as it
 * does the expression, so both outlive a rebuild; the transport's `newRun()` and a new engine put them back, so a live run and a
 * bounce start alike. The pool's own clock (`startedAt`) is not this counter and never restarts.
 */
export class VoiceRun {
  /** Note-ons since the run started: the next note's number. */
  notes = 0
  /** The last started note's glide (`glide.ts`: now, target, rate), and `RUN_HAS_LAST`. */
  readonly last = new Float64Array(4)

  /** A new run: the counter at 0, and no last note, so the run's first note does not glide. */
  restart(): void {
    this.notes = 0
    this.last.fill(0)
  }

  /** The last note's glide moves on with the render, as its voice's does, so a note started later glides from where it is. */
  advance(frames: number): void {
    if (this.last[RUN_HAS_LAST] === 1) glideStep(this.last, frames)
  }
}
