import { TUNING_KEYS } from './table'

/**
 * A tuning as the *Tuning* node reads it, worked out once when a file arrives (`diffProject`, off the audio thread) so the node reads
 * it without allocating or branching on a hole:
 * - `table`: the pitch each key plays, NaN for a key the file leaves out;
 * - `keys`: the same with every hole filled, the pitch a sweep through the keys follows. A key between two mapped keys lies on the
 *   line between their pitches, one below the first or above the last continues a semitone a key;
 * - `steps`: the pitches the table holds, ascending and each once, which *snap* moves a pitch to. Never empty.
 */
export interface TuningData {
  readonly table: Float64Array
  readonly keys: Float64Array
  readonly steps: Float64Array
}

/** A table with its filled keys and its steps. A table with no key mapped is read as each key itself. */
export const tuningDataOf = (table: Float64Array): TuningData => {
  const mapped: number[] = []
  for (let key = 0; key < TUNING_KEYS; key++) if (Number.isFinite(table[key])) mapped.push(key)
  if (mapped.length === 0) return tuningDataOf(Float64Array.from({ length: TUNING_KEYS }, (_, key) => key))
  const keys = new Float64Array(TUNING_KEYS)
  const first = mapped[0] as number
  const last = mapped[mapped.length - 1] as number
  for (let key = 0; key < first; key++) keys[key] = (table[first] as number) - (first - key)
  for (let key = last + 1; key < TUNING_KEYS; key++) keys[key] = (table[last] as number) + (key - last)
  for (let at = 0; at < mapped.length; at++) {
    const from = mapped[at] as number
    keys[from] = table[from] as number
    const to = mapped[at + 1]
    if (to === undefined) break
    for (let key = from + 1; key < to; key++) keys[key] = (table[from] as number) + ((table[to] as number) - (table[from] as number)) * ((key - from) / (to - from))
  }
  const sorted = mapped.map((key) => table[key] as number).sort((a, b) => a - b)
  const steps = sorted.filter((pitch, index) => index === 0 || pitch !== sorted[index - 1])
  return { table: Float64Array.from(table), keys, steps: Float64Array.from(steps) }
}
