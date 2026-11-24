import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { ALL_OFF, BY_TIME, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, NoteTable, mixEcho, sameRow } from '../session'
import { PendingNotes } from './events'
import { SpanProcessor } from './span-processor'
import { type GraphSpan, NOTE_IN, NOTE_OUT, type NoteNodeDefinition } from './types'

const TIMES = ['1/16', '1/8', 'dotted 1/8', '1/4', '1/2'] as const
const TIME_BEATS = [0.25, 0.5, 0.75, 1, 2]

const PARAMS: readonly ParamSpec[] = [
  { id: 'time', label: 'Time', min: 0, max: TIMES.length - 1, default: 1, step: 1, options: TIMES },
  { id: 'repeats', label: 'Repeats', min: 1, max: 8, default: 3, step: 1 },
  { id: 'decay', label: 'Decay', min: 0, max: 1, default: 0.6, step: 0.01 },
]

/** Where each parameter's value is in `ParamStore.values`. */
const TIME = PARAMS.findIndex((param) => param.id === 'time')
const REPEATS = PARAMS.findIndex((param) => param.id === 'repeats')
const DECAY = PARAMS.findIndex((param) => param.id === 'decay')

/** The range's end, where `numbers` keeps it for the pending notes (a double passed to a call is boxed). */
const RANGE_END = 0

/**
 * Each note is followed by quieter repeats of itself, in time with the grid. The original passes through. The repeats wait in a pending
 * list, each with the note's identity and its repeat and beat mixed into its path.
 */
class Echo extends SpanProcessor {
  private readonly params = new ParamStore(PARAMS)
  private readonly pending = new PendingNotes()
  /** The originals it passed on and that have not ended, for `release`. */
  private readonly sounding = new NoteTable(0)
  private readonly out = new NoteEvents(16)
  private readonly numbers = new Float64Array(1)

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  processIn(input: NoteEvents, span: GraphSpan): NoteEvents {
    this.numbers[RANGE_END] = span.to
    // Read from the values themselves, as the arpeggiator does.
    const values = this.params.values
    const time = TIME_BEATS[Math.round(values[TIME]!)] ?? 0.5
    const repeats = Math.round(values[REPEATS]!)
    const decay = values[DECAY]!
    const pending = this.pending
    // Nothing comes in and nothing is due: no list to fill.
    if (input.count === 0 && !(pending.size > 0 && pending.hasBefore(this.numbers, RANGE_END))) return NO_NOTES

    const out = this.out
    out.clear()
    const later = pending.list
    const sounding = this.sounding
    for (let row = 0; row < input.count; row++) {
      const kind = input.kind[row] as number
      if (kind === NOTE_OFF) {
        // The original ends: one it passed on, or one without an identity (as it always did); an identified note it does not know (a key
        // held across a switch, which it released then) is dropped, so its note-off is never sent twice.
        const found = sounding.find(input, row)
        if (found >= 0) sounding.remove(found)
        else if (input.identified[row] === 1) continue
      }
      out.copy(input, row)
      if (kind === ALL_OFF) {
        for (let i = sounding.count - 1; i >= 0; i--) if (sounding.inScopeOf(i, input, row)) sounding.remove(i)
        pending.takeBefore(input.beat, row, out)
        pending.cancel(input, row)
      } else if (kind === NOTE_ON) {
        sounding.set(input, row)
        const beat = input.beat[row] as number
        const identified = input.identified[row] === 1
        let velocity = input.velocity[row] as number
        for (let repeat = 1; repeat <= repeats; repeat++) {
          velocity *= decay
          if (velocity < 0.02) break
          const start = beat + repeat * time
          const on = later.add(NOTE_ON)
          later.beat[on] = start
          later.pitch[on] = input.pitch[row] as number
          later.velocity[on] = velocity
          if (identified) {
            later.copyIdentity(on, input, row)
            mixEcho(later, on, repeat, input.beat, row)
          }
          const off = later.add(NOTE_OFF)
          later.beat[off] = start + time * 0.5
          later.pitch[off] = input.pitch[row] as number
          if (identified) {
            later.copyIdentity(off, input, row)
            mixEcho(later, off, repeat, input.beat, row)
          }
        }
      }
    }
    pending.takeBefore(this.numbers, RANGE_END, out)
    out.sort(BY_TIME)
    return out
  }

  reset(): void {
    this.pending.clear()
    this.sounding.clear()
  }

  /**
   * A note-off at the span's start for every original it passed on that has not ended, and for every repeat that has started and not
   * ended; the repeats still to start dropped (`NoteProcessor.release`). A repeat's note-on and note-off wait together until its note-on is
   * due, so of the note-offs waiting for one note (one identity, or one pitch without) as many as there are note-ons waiting belong to
   * repeats not yet started, and the others to repeats that sound: the count of note-offs it ends is right. With an identity a note is one
   * repeat, so its note-off is ended exactly when its note-on has gone out. Without one, the rows it ends are not those of the repeats that
   * sound: it passes over the first ones in the list (as many as there are waiting note-ons) and ends the rest, while a started repeat's
   * note-off is the earliest row. That is harmless: each row it ends is written at the span's start, and a note-off without an identity ends
   * a voice of its pitch whichever row it came from, so the same voices end.
   */
  release(into: readonly NoteEvents[], span: GraphSpan): void {
    const out = into[0] as NoteEvents
    const from = span.from
    const sounding = this.sounding
    for (let i = 0; i < sounding.count; i++) {
      const row = out.add(NOTE_OFF)
      out.beat[row] = from
      out.pitch[row] = sounding.pitch[i] as number
      sounding.identityInto(i, out, row)
    }
    sounding.clear()
    const later = this.pending.list
    for (let row = 0; row < later.count; row++) {
      if (later.kind[row] !== NOTE_OFF) continue
      let waiting = 0
      let before = 0
      for (let other = 0; other < later.count; other++) {
        if (other === row || !sameRow(later, other, later, row)) continue
        if (later.kind[other] === NOTE_ON) waiting++
        else if (later.kind[other] === NOTE_OFF && other < row) before++
      }
      if (before < waiting) continue
      const copied = out.copy(later, row)
      out.beat[copied] = from
    }
    this.pending.clear()
  }
}

export const echoEffect: NoteNodeDefinition = {
  type: 'echo',
  label: 'Echo',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: PARAMS,
  create: () => new Echo(),
}
