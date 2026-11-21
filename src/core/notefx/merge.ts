import { ALL_OFF, BY_TIME, NO_SCOPE, NOTE_OFF, NOTE_ON, NoteEvents, NoteTable } from '../session'

/** The merger's numbers per note: how many routes hold it (`COUNT`), and for a note without an identity the beat it started at (`START`). */
const COUNT = 0
const START = 1

/**
 * Joins streams, counting duplicate routes of the same identity. Different identities remain independent even at the same pitch.
 * Unidentified legacy callers retain the original pitch-counting/retrigger behavior. Its notes are in typed tables (`NoteTable`), its
 * output a list it fills again at every call.
 */
export class Merger {
  private readonly identified = new NoteTable(1)
  private readonly sounding = new NoteTable(2)
  private readonly out = new NoteEvents(16)

  /** `events` may be the concatenation of several streams; they are put in time order here, in place. Returns its own list. */
  process(events: NoteEvents): NoteEvents {
    events.sort(BY_TIME)
    const out = this.out
    out.clear()
    const identified = this.identified, sounding = this.sounding
    for (let row = 0; row < events.count; row++) {
      const kind = events.kind[row] as number
      if (kind !== ALL_OFF && events.identified[row] === 1) {
        const current = identified.find(events, row)
        if (kind === NOTE_ON) {
          if (current >= 0) identified.values[current] = (identified.values[current] as number) + 1
          else {
            // The index first: `add` may grow the table, and `identified.values` read before it would be the old array.
            const entry = identified.add(events, row)
            identified.values[entry] = 1
            out.copy(events, row)
          }
        } else if (current >= 0) {
          const count = (identified.values[current] as number) - 1
          identified.values[current] = count
          if (count === 0) {
            identified.remove(current)
            out.copy(events, row)
          }
        }
        continue
      }
      if (kind === NOTE_ON) {
        const current = sounding.find(events, row)
        if (current >= 0 && sounding.values[current * 2 + START] === events.beat[row]) {
          // The same note arriving by two routes at once is one note, not a re-trigger.
          sounding.values[current * 2 + COUNT] = (sounding.values[current * 2 + COUNT] as number) + 1
          continue
        }
        if (current >= 0) {
          const off = out.add(NOTE_OFF)
          out.beat[off] = events.beat[row] as number
          out.pitch[off] = events.pitch[row] as number
        }
        const count = current >= 0 ? (sounding.values[current * 2 + COUNT] as number) + 1 : 1
        const entry = current >= 0 ? current : sounding.add(events, row)
        sounding.values[entry * 2 + COUNT] = count
        sounding.values[entry * 2 + START] = events.beat[row] as number
        out.copy(events, row)
      } else if (kind === NOTE_OFF) {
        const current = sounding.find(events, row)
        if (current < 0 || (sounding.values[current * 2 + COUNT] as number) <= 1) {
          if (current >= 0) sounding.remove(current)
          out.copy(events, row)
        } else sounding.values[current * 2 + COUNT] = (sounding.values[current * 2 + COUNT] as number) - 1
      } else {
        if (events.identified[row] === NO_SCOPE) sounding.clear()
        for (let i = identified.count - 1; i >= 0; i--) if (identified.inScopeOf(i, events, row)) identified.remove(i)
        out.copy(events, row)
      }
    }
    return out
  }

  reset(): void {
    this.identified.clear()
    this.sounding.clear()
  }
}
