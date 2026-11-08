import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { childIdentity, type NoteEvent } from '../session'
import { EventQueue, compareEvents } from './events'
import { type GraphSpan, NOTE_IN, NOTE_OUT, type NoteNodeDefinition, type NoteProcessor } from './types'

/** No events. Shared, so nothing may add to it. */
const NO_EVENTS: NoteEvent[] = []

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

/** Each note is followed by quieter repeats of itself, in time with the grid. The original passes through. */
class Echo implements NoteProcessor {
  private readonly params = new ParamStore(PARAMS)
  private pending = new EventQueue()
  /** `process`'s range, for `processIn`. */
  private readonly span: GraphSpan = { from: Number.NaN, to: Number.NaN, origin: 0 }

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  process(input: readonly NoteEvent[], from: number, to: number): NoteEvent[] {
    const span = this.span
    span.from = from
    span.to = to
    return this.processIn(input, span)
  }

  processIn(input: readonly NoteEvent[], span: GraphSpan): NoteEvent[] {
    const to = span.to
    // Read from the values themselves, as the arpeggiator does.
    const values = this.params.values
    const time = TIME_BEATS[Math.round(values[TIME]!)] ?? 0.5
    const repeats = Math.round(values[REPEATS]!)
    const decay = values[DECAY]!
    // Nothing comes in and nothing is due: no list to make.
    if (input.length === 0 && !(this.pending.size > 0 && this.pending.hasBefore(to))) return NO_EVENTS

    const out: NoteEvent[] = []
    for (const event of input) {
      out.push(event)
      if (event.kind === 'allOff') {
        out.push(...this.pending.takeBefore(event.beat))
        this.pending.cancel(event.scope)
      } else if (event.kind === 'noteOn') {
        let velocity = event.velocity
        for (let repeat = 1; repeat <= repeats; repeat++) {
          velocity *= decay
          if (velocity < 0.02) break
          const start = event.beat + repeat * time
          this.pending.add({ ...childIdentity(event.identity, `echo:${repeat}:${event.beat}`), beat: start, kind: 'noteOn', pitch: event.pitch, velocity })
          this.pending.add({ ...childIdentity(event.identity, `echo:${repeat}:${event.beat}`), beat: start + time * 0.5, kind: 'noteOff', pitch: event.pitch })
        }
      }
    }
    out.push(...this.pending.takeBefore(to))
    return out.sort(compareEvents)
  }

  reset(): void {
    this.pending = new EventQueue()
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
