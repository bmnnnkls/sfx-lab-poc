import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { noteKey, inNoteScope, childIdentity, type NoteIdentity, type NoteEvent } from '../session'
import { EventQueue, NOTE_BEAT_EPSILON, compareEvents } from './events'
import { type GraphSpan, NOTE_IN, NOTE_OUT, type NoteNodeDefinition, type NoteProcessor } from './types'

/** No events. Shared, so nothing may add to it. */
const NO_EVENTS: NoteEvent[] = []

const RATES = ['1/4', '1/8', '1/16', '1/32'] as const
/** Step length in beats for each rate. */
const RATE_BEATS = [1, 0.5, 0.25, 0.125]
const PATTERNS = ['up', 'down', 'up-down', 'as played', 'random'] as const

const PARAMS: readonly ParamSpec[] = [
  { id: 'rate', label: 'Rate', min: 0, max: RATES.length - 1, default: 1, step: 1, options: RATES },
  { id: 'pattern', label: 'Pattern', min: 0, max: PATTERNS.length - 1, default: 0, step: 1, options: PATTERNS },
  { id: 'octaves', label: 'Octaves', min: 1, max: 4, default: 1, step: 1 },
  { id: 'gate', label: 'Gate', min: 0.1, max: 1, default: 0.6, step: 0.01 },
]

interface HeldNote {
  readonly identity?: NoteIdentity
  readonly pitch: number
  readonly velocity: number
}

/** Where each parameter's value is in `ParamStore.values`. */
const RATE = PARAMS.findIndex((param) => param.id === 'rate')
const PATTERN = PARAMS.findIndex((param) => param.id === 'pattern')
const OCTAVES = PARAMS.findIndex((param) => param.id === 'octaves')
const GATE = PARAMS.findIndex((param) => param.id === 'gate')

/** Tiny seeded generator so the "random" pattern is reproducible. */
const nextRandom = (state: number): number => (Math.imul(state, 1664525) + 1013904223) >>> 0

/** The order in which a set of held notes is stepped through. */
export const arpSequence = (held: readonly HeldNote[], pattern: string, octaves: number): HeldNote[] => {
  const ordered = pattern === 'as played' ? [...held] : [...held].sort((a, b) => a.pitch - b.pitch)
  const spread: HeldNote[] = []
  for (let octave = 0; octave < octaves; octave++) {
    for (const note of ordered) {
      if (note.pitch + octave * 12 <= 127) spread.push({ ...note, pitch: note.pitch + octave * 12 })
    }
  }
  if (pattern === 'down') return spread.reverse()
  if (pattern === 'up-down' && spread.length > 2) return spread.concat(spread.slice(1, -1).reverse())
  return spread
}

/**
 * Replaces held notes by a stream of single notes on a fixed grid: each grid step plays the next note of the
 * held chord. The grid is anchored to the transport's beats, so it is in time with everything else. A new
 * chord starts from the beginning of the pattern. Notes of the arpeggio last Gate × one step.
 */
class Arpeggiator implements NoteProcessor {
  private readonly params = new ParamStore(PARAMS)
  private held: HeldNote[] = []
  private pending = new EventQueue()
  private stepIndex = 0
  /** The next grid point, when there is one (`hasNextStep`); a field that held a number or null would box every store. */
  private hasNextStep = false
  private nextStep = 0
  /** `process`'s range, for `processIn`. */
  private readonly span: GraphSpan = { from: Number.NaN, to: Number.NaN, origin: 0 }
  private seed = 0x2545f491

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  process(input: readonly NoteEvent[], from: number, to: number, beatOrigin = 0): NoteEvent[] {
    const span = this.span
    span.from = from
    span.to = to
    span.origin = beatOrigin
    return this.processIn(input, span)
  }

  processIn(input: readonly NoteEvent[], span: GraphSpan): NoteEvent[] {
    const from = span.from, to = span.to, beatOrigin = span.origin
    // Read from the values themselves: this runs every range, and `get` returns a double, boxed where it isn't inlined.
    const values = this.params.values
    const step = RATE_BEATS[Math.round(values[RATE]!)] ?? 0.5
    const pattern = PATTERNS[Math.round(values[PATTERN]!)] ?? 'up'
    const octaves = Math.round(values[OCTAVES]!)
    const gate = values[GATE]!

    // The grid point at or after `from` (after a pause or a rate change the old one may be stale).
    let stepBeat = this.nextStep
    if (!this.hasNextStep || stepBeat < from - 1e-9 || Math.abs((stepBeat - beatOrigin) / step - Math.round((stepBeat - beatOrigin) / step)) > 1e-9) {
      stepBeat = beatOrigin + Math.ceil((from - beatOrigin) / step - 1e-9) * step
    }
    // Nothing comes in, nothing is due, and no step falls in the range or nothing is held (a step then plays nothing): the
    // steps in the range pass, and there is no list to make.
    if (input.length === 0 && (this.held.length === 0 || stepBeat >= to - NOTE_BEAT_EPSILON) && !(this.pending.size > 0 && this.pending.hasBefore(to))) {
      while (stepBeat < to - NOTE_BEAT_EPSILON) stepBeat += step
      this.nextStep = stepBeat
      this.hasNextStep = true
      return NO_EVENTS
    }

    const out: NoteEvent[] = []
    let index = 0
    while (true) {
      const inputBeat = input[index]?.beat ?? Infinity
      if (inputBeat >= to - NOTE_BEAT_EPSILON && stepBeat >= to - NOTE_BEAT_EPSILON) break

      // Input at or before a step is handled first, so a chord that starts on a step is heard on that step.
      if (inputBeat <= stepBeat) {
        const event = input[index++] as NoteEvent
        this.handle(event, out)
      } else {
        // `fire` plays nothing with nothing held; skipping the call skips its boxed arguments.
        if (this.held.length > 0) this.fire(stepBeat, step, gate, pattern, octaves, out)
        stepBeat += step
      }
    }
    this.nextStep = stepBeat
    this.hasNextStep = true

    out.push(...this.pending.takeBefore(to))
    return out.sort(compareEvents)
  }

  private handle(event: NoteEvent, out: NoteEvent[]): void {
    if (event.kind === 'noteOn') {
      if (this.held.length === 0) this.stepIndex = 0
      this.held = [...this.held.filter((note) => noteKey(note) !== noteKey(event)), { pitch: event.pitch, velocity: event.velocity, ...(event.identity ? { identity: event.identity } : {}) }]
    } else if (event.kind === 'noteOff') {
      this.held = this.held.filter((note) => noteKey(note) !== noteKey(event))
    } else {
      // Everything off: silence the notes of the arpeggio too, right now.
      this.held = this.held.filter((note) => !inNoteScope(note.identity, event.scope))
      out.push(...this.pending.takeBefore(event.beat))
      this.pending.cancel(event.scope)
      out.push(event)
    }
  }

  private fire(beat: number, step: number, gate: number, pattern: string, octaves: number, out: NoteEvent[]): void {
    if (this.held.length === 0) return
    const sequence = arpSequence(this.held, pattern, octaves)
    if (sequence.length === 0) return
    let position = this.stepIndex
    if (pattern === 'random') {
      this.seed = nextRandom(this.seed)
      position = this.seed % sequence.length
    }
    const note = sequence[position % sequence.length] as HeldNote
    this.stepIndex++
    out.push({ ...childIdentity(note.identity, `arp:${beat}`), beat, kind: 'noteOn', pitch: note.pitch, velocity: note.velocity })
    this.pending.add({ ...childIdentity(note.identity, `arp:${beat}`), beat: beat + step * gate, kind: 'noteOff', pitch: note.pitch })
  }

  reset(): void {
    this.held = []
    this.pending = new EventQueue()
    this.stepIndex = 0
    this.hasNextStep = false
  }
}

export const arpeggiatorEffect: NoteNodeDefinition = {
  type: 'arpeggiator',
  label: 'Arpeggiator',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: NOTE_OUT,
  params: PARAMS,
  create: () => new Arpeggiator(),
}
