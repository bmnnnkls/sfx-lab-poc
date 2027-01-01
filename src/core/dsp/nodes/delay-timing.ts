import type { ParamSpec } from '../types'
import { DEFAULT_TEMPO, tempoOf } from '../types'
import { feedbackTailSeconds } from './tail'

/** Fixed capacity per channel, independent of BPM. 1,536,008 bytes/channel at 48 kHz. */
export const MAX_DELAY_SECONDS = 8
export const DELAY_CROSSFADE_SECONDS = 0.02

/** Persisted enum indices: append only, never reorder. A quarter note is one beat.
 * Dotted multiplies by 3/2; triplet by 2/3. A division is a note value, whatever the project's time signature: 1/1 is four
 * beats, 2/1 eight and 4/1 sixteen (I5 decision 22; they read `1 bar`, `2 bars` and `4 bars` before, at the same indices). */
export const DELAY_DIVISIONS = [
  { label: 'Time in beats', beats: 0 },
  ...[1 / 8, 1 / 4, 1 / 2, 1, 2, 4, 8, 16].flatMap((beats, index) => {
    const label = ['1/32', '1/16', '1/8', '1/4', '1/2', '1/1', '2/1', '4/1'][index]!
    return [{ label, beats }, { label: `${label} dotted`, beats: beats * 1.5 }, { label: `${label} triplet`, beats: beats * 2 / 3 }]
  }),
] as const
export const delayDivisionParam: ParamSpec = { id: 'division', label: 'Beat division', min: 0, max: DELAY_DIVISIONS.length - 1, default: 0, step: 1, options: DELAY_DIVISIONS.map(d => d.label) }

const divisionOf = (values: Readonly<Record<string, number>>) => DELAY_DIVISIONS[Math.round(values.division ?? 0)] ?? DELAY_DIVISIONS[0]
const timeOf = (values: Readonly<Record<string, number>>) => Number.isFinite(values.time) ? Math.min(2, Math.max(0.001, values.time!)) : 0.3
const synced = (values: Readonly<Record<string, number>>) => Math.round(values.sync ?? 0) === 1
const requestedSeconds = (values: Readonly<Record<string, number>>, context: { readonly tempo?: number }) => synced(values) ? (divisionOf(values).beats || timeOf(values)) * 60 / tempoOf(context) : timeOf(values)

/** Allocation-free render path; line capacity is shared with the UI resolver below. */
export const delaySeconds = (values: Readonly<Record<string, number>>, context: { readonly tempo?: number }): number => Math.min(MAX_DELAY_SECONDS, requestedSeconds(values, context))

/**
 * `delaySeconds` with the same arithmetic, for a node that holds its parameters by index (Node API v2): the time, sync and
 * division read from `values` at the given indices, the tempo from `context`, the seconds written to `out[at]`. No record,
 * and no double crosses the call (V8 boxes one passed to or returned from a call it doesn't inline).
 */
export const delaySecondsInto = (out: Float64Array, at: number, values: Float64Array, time: number, sync: number, division: number, context: { readonly tempo: number }): void => {
  const value = values[time] as number
  const seconds = Number.isFinite(value) ? Math.min(2, Math.max(0.001, value)) : 0.3
  if (Math.round(values[sync] as number) !== 1) {
    out[at] = Math.min(MAX_DELAY_SECONDS, seconds)
    return
  }
  const beats = (DELAY_DIVISIONS[Math.round(values[division] as number)] ?? DELAY_DIVISIONS[0]).beats
  const tempo = context.tempo
  const bpm = Number.isFinite(tempo) && tempo > 0 ? tempo : DEFAULT_TEMPO
  out[at] = Math.min(MAX_DELAY_SECONDS, ((beats || seconds) * 60) / bpm)
}

/**
 * The slowest tempo a project plays at (`MIN_TEMPO` in `project/edit.ts`, which this layer doesn't import; a test checks they
 * agree). A synced delay's tail and gap are declared without the tempo (`tailSeconds(setup, values)`), so at this one: the
 * longest its settings can wait.
 */
export const SLOWEST_TEMPO = 40

/**
 * The longest a delay with these settings waits between an input and its echo, in seconds: Time in seconds, or, synced, the
 * beats at `SLOWEST_TEMPO`, never past the line (`MAX_DELAY_SECONDS`). The settings as `delaySeconds` reads them.
 */
export const longestDelaySeconds = (time: number, sync: number, division: number): number => {
  const seconds = Number.isFinite(time) ? Math.min(2, Math.max(0.001, time)) : 0.3
  if (Math.round(sync) !== 1) return Math.min(MAX_DELAY_SECONDS, seconds)
  const beats = (DELAY_DIVISIONS[Math.round(division)] ?? DELAY_DIVISIONS[0]).beats
  return Math.min(MAX_DELAY_SECONDS, ((beats || seconds) * 60) / SLOWEST_TEMPO)
}

/**
 * The tail of a delay (ADR-0005 `tailSeconds`): echoes every `seconds`, each `feedback` times the one before, until they are
 * 80 dB below the input, capped.
 */
export const delayTailSeconds = (seconds: number, feedback: number): number => feedbackTailSeconds(seconds, feedback)

/** Missing division preserves the original numeric-beat mode and every seconds value. */
export const delayTiming = (values: Readonly<Record<string, number>>, context: { readonly tempo?: number }) => {
  const requested = requestedSeconds(values, context)
  return {
    seconds: Math.min(MAX_DELAY_SECONDS, requested), requested, capped: requested > MAX_DELAY_SECONDS,
    label: synced(values) ? (divisionOf(values).beats ? divisionOf(values).label : `${timeOf(values)} beats`) : `${timeOf(values)} s`,
  }
}

/** Two stationary read heads: no tape pitch glide, no buffer reset or render-time allocation.
 * Changes arriving during a fade coalesce to the newest target after that fade finishes. */
export class DelayTap {
  private current = 0
  private next = 0
  private position = 0
  private readonly length: number
  constructor(sampleRate: number) { this.length = Math.max(1, Math.round(sampleRate * DELAY_CROSSFADE_SECONDS)) }
  prepare(samples: number): void {
    if (this.current === 0) this.current = this.next = samples
    if (this.position === 0 && samples !== this.current) { this.next = samples; this.position = 1 }
  }
  read(line: Float32Array, write: number): number {
    const old = this.at(line, write, this.current)
    if (!this.position) return old
    const weight = (this.position - 1) / this.length
    return old * (1 - weight) + this.at(line, write, this.next) * weight
  }
  private at(line: Float32Array, write: number, delay: number): number {
    const position = (write - delay + line.length) % line.length
    const index = Math.floor(position), fraction = position - index
    return line[index]! * (1 - fraction) + line[(index + 1) % line.length]! * fraction
  }
  advance(): void {
    if (this.position && ++this.position > this.length) { this.current = this.next; this.position = 0 }
  }
  /** As made: no time yet, no fade. */
  reset(): void { this.current = this.next = this.position = 0 }
}
