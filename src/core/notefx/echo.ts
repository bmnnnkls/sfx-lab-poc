import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { ALL_OFF, BY_TIME, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, mixEcho } from '../session'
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
    for (let row = 0; row < input.count; row++) {
      out.copy(input, row)
      const kind = input.kind[row] as number
      if (kind === ALL_OFF) {
        pending.takeBefore(input.beat, row, out)
        pending.cancel(input, row)
      } else if (kind === NOTE_ON) {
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
