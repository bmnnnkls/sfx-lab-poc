import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { BY_TIME, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, NoteTable, mixArp, type NoteIdentity } from '../session'
import { NOTE_BEAT_EPSILON, PendingNotes } from './events'
import { SpanProcessor } from './span-processor'
import { type GraphSpan, NOTE_IN, NOTE_OUT, type NoteNodeDefinition } from './types'

/** A module copy of the shared tolerance: an imported constant read in a loop is boxed where V8 doesn't fold it. */
const EPSILON = NOTE_BEAT_EPSILON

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

/** The patterns, by their index in `PATTERNS`. */
const UP = 0
const DOWN = 1
const UP_DOWN = 2
const AS_PLAYED = 3
const RANDOM = 4

/** The doubles the arpeggiator keeps and hands its steps (`numbers`): a double in a field, or passed to a call, is boxed. */
const NEXT_STEP = 0
const STEP_BEAT = 1
const STEP_LENGTH = 2
const STEP_GATE = 3
const RANGE_END = 4

/** The order in which a set of held notes is stepped through (for tools; the arpeggiator works it out in place, `Arpeggiator.fire`). */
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
 *
 * The held chord is a typed table (in the order played), the notes still to end a pending list, and each step works its note out of the
 * held chord in scratch arrays, as `arpSequence` orders them: nothing allocates in a range. A step's note takes its held note's identity
 * with the step's beat mixed into its path.
 */
class Arpeggiator extends SpanProcessor {
  private readonly params = new ParamStore(PARAMS)
  /** The held notes, oldest first, each with its velocity. */
  private readonly held = new NoteTable(1)
  private readonly pending = new PendingNotes()
  private readonly out = new NoteEvents(16)
  private stepIndex = 0
  /** Whether `numbers[NEXT_STEP]` holds the next grid point. */
  private hasNextStep = false
  private readonly numbers = new Float64Array(5)
  /** The "random" pattern's generator, seeded so it is reproducible. */
  private readonly seed = Uint32Array.of(0x2545f491)
  /** A step's sequence: the held notes in order (`order`), then each entry's held note and octave (`spreadNote`, `spreadOctave`). */
  private order = new Int32Array(8)
  private spreadNote = new Int32Array(32)
  private spreadOctave = new Int32Array(32)

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  processIn(input: NoteEvents, span: GraphSpan): NoteEvents {
    const from = span.from, to = span.to, beatOrigin = span.origin
    // Read from the values themselves: this runs every range, and `get` returns a double, boxed where it isn't inlined.
    const values = this.params.values
    const step = RATE_BEATS[Math.round(values[RATE]!)] ?? 0.5
    const patternIndex = Math.round(values[PATTERN]!)
    const pattern = PATTERNS[patternIndex] === undefined ? UP : patternIndex
    const octaves = Math.round(values[OCTAVES]!)
    const numbers = this.numbers
    numbers[STEP_LENGTH] = step
    numbers[STEP_GATE] = values[GATE]!
    numbers[RANGE_END] = to

    // The grid point at or after `from` (after a pause or a rate change the old one may be stale).
    let stepBeat = numbers[NEXT_STEP] as number
    const grid = (stepBeat - beatOrigin) / step
    const off = grid - Math.round(grid)
    if (!this.hasNextStep || stepBeat < from - 1e-9 || off > 1e-9 || off < -1e-9) {
      stepBeat = beatOrigin + Math.ceil((from - beatOrigin) / step - 1e-9) * step
    }
    const held = this.held
    // Nothing comes in, nothing is due, and no step falls in the range or nothing is held (a step then plays nothing): the
    // steps in the range pass, and there is no list to fill.
    if (input.count === 0 && (held.count === 0 || stepBeat >= to - EPSILON) && !(this.pending.size > 0 && this.pending.hasBefore(numbers, RANGE_END))) {
      while (stepBeat < to - EPSILON) stepBeat += step
      numbers[NEXT_STEP] = stepBeat
      this.hasNextStep = true
      return NO_NOTES
    }

    const out = this.out
    out.clear()
    let index = 0
    while (true) {
      const inputBeat = index < input.count ? (input.beat[index] as number) : Infinity
      if (inputBeat >= to - EPSILON && stepBeat >= to - EPSILON) break

      // Input at or before a step is handled first, so a chord that starts on a step is heard on that step.
      if (inputBeat <= stepBeat) this.handle(input, index++, out)
      else {
        // `fire` plays nothing with nothing held.
        if (held.count > 0) {
          numbers[STEP_BEAT] = stepBeat
          this.fire(pattern, octaves, out)
        }
        stepBeat += step
      }
    }
    numbers[NEXT_STEP] = stepBeat
    this.hasNextStep = true

    this.pending.takeBefore(numbers, RANGE_END, out)
    out.sort(BY_TIME)
    return out
  }

  private handle(input: NoteEvents, row: number, out: NoteEvents): void {
    const held = this.held
    const kind = input.kind[row] as number
    if (kind === NOTE_ON) {
      if (held.count === 0) this.stepIndex = 0
      const found = held.find(input, row)
      if (found >= 0) held.remove(found)
      // The index first: `add` may grow the table, and `held.values` read before it would be the old array.
      const entry = held.add(input, row)
      held.values[entry] = input.velocity[row] as number
    } else if (kind === NOTE_OFF) {
      const found = held.find(input, row)
      if (found >= 0) held.remove(found)
    } else {
      // Everything off: silence the notes of the arpeggio too, right now.
      for (let i = held.count - 1; i >= 0; i--) if (held.inScopeOf(i, input, row)) held.remove(i)
      this.pending.takeBefore(input.beat, row, out)
      this.pending.cancel(input, row)
      out.copy(input, row)
    }
  }

  /**
   * The step at `numbers[STEP_BEAT]`: the next note of the held chord in `pattern`'s order over `octaves` (as `arpSequence` gives it),
   * on now and off after the gate, both with the held note's identity and the step's beat mixed into its path.
   */
  private fire(pattern: number, octaves: number, out: NoteEvents): void {
    const held = this.held
    const count = held.count
    if (count === 0) return
    if (this.order.length < count) this.growScratch(count, octaves)
    if (this.spreadNote.length < count * octaves) this.growScratch(count, octaves)
    const order = this.order
    for (let i = 0; i < count; i++) order[i] = i
    if (pattern !== AS_PLAYED) {
      // A stable sort by pitch, as `Array.prototype.sort` sorts.
      for (let i = 1; i < count; i++) {
        const entry = order[i] as number
        let j = i - 1
        while (j >= 0 && (held.pitch[order[j] as number] as number) - (held.pitch[entry] as number) > 0) {
          order[j + 1] = order[j] as number
          j--
        }
        order[j + 1] = entry
      }
    }
    let spread = 0
    for (let octave = 0; octave < octaves; octave++) {
      for (let i = 0; i < count; i++) {
        const note = order[i] as number
        if ((held.pitch[note] as number) + octave * 12 <= 127) {
          this.spreadNote[spread] = note
          this.spreadOctave[spread] = octave
          spread++
        }
      }
    }
    if (spread === 0) return
    const length = pattern === UP_DOWN && spread > 2 ? 2 * spread - 2 : spread
    let position = this.stepIndex
    if (pattern === RANDOM) {
      const next = (Math.imul(this.seed[0] as number, 1664525) + 1013904223) >>> 0
      this.seed[0] = next
      position = next % length
    }
    const at = position % length
    const entry = pattern === DOWN ? spread - 1 - at : at < spread ? at : spread - 2 - (at - spread)
    const note = this.spreadNote[entry] as number
    const pitch = (held.pitch[note] as number) + (this.spreadOctave[entry] as number) * 12
    this.stepIndex++
    const numbers = this.numbers
    const on = out.add(NOTE_ON)
    out.beat[on] = numbers[STEP_BEAT] as number
    out.pitch[on] = pitch
    out.velocity[on] = held.values[note] as number
    if (held.identified[note] === 1) {
      held.identityInto(note, out, on)
      mixArp(out, on, numbers, STEP_BEAT)
    }
    const pending = this.pending.list
    const offRow = pending.add(NOTE_OFF)
    pending.beat[offRow] = (numbers[STEP_BEAT] as number) + (numbers[STEP_LENGTH] as number) * (numbers[STEP_GATE] as number)
    pending.pitch[offRow] = pitch
    if (held.identified[note] === 1) {
      held.identityInto(note, pending, offRow)
      mixArp(pending, offRow, numbers, STEP_BEAT)
    }
  }

  /** Scratch for a held chord of `count` notes over `octaves`: when the chord grows past what a step has held, outside the steady state. */
  private growScratch(count: number, octaves: number): void {
    const size = Math.max(this.order.length, count) * 2
    this.order = new Int32Array(size)
    this.spreadNote = new Int32Array(size * Math.max(4, octaves))
    this.spreadOctave = new Int32Array(size * Math.max(4, octaves))
  }

  reset(): void {
    this.held.clear()
    this.pending.clear()
    this.stepIndex = 0
    this.hasNextStep = false
  }

  /**
   * Its steps' notes still sounding end at the span's start (every pending row is a step's note-off, its note-on already handed on), and
   * the held chord is forgotten, so nothing is struck again until a key is pressed (`NoteProcessor.release`). The grid stays.
   */
  release(into: readonly NoteEvents[], span: GraphSpan): void {
    const out = into[0] as NoteEvents
    const from = span.from
    const pending = this.pending.list
    for (let row = 0; row < pending.count; row++) {
      const copied = out.copy(pending, row)
      out.beat[copied] = from
    }
    this.pending.clear()
    this.held.clear()
    this.stepIndex = 0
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
