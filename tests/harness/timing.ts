/*
 * Timing helpers for the engine harness: trials, medians, and the 10% comparison of two runs.
 * Pure and dependency-free, so `scripts/engine-harness/compare-runs.ts` can import it through the plain-Node loader.
 */

/** A row any section of a harness JSON holds: a stable id, what the number means, the median and the trials behind it. */
export interface MeasuredRow {
  readonly id: string
  readonly unit: string
  readonly median: number
  readonly trials: readonly number[]
}

/** The most two medians may differ by before a comparison flags the row. */
export const DIFFERENCE_LIMIT = 0.1

/** The median; the mean of the two middle values when there is an even number of them. */
export const median = (values: readonly number[]): number => {
  if (values.length === 0) throw new Error('median of no values')
  const sorted = [...values].sort((a, b) => a - b)
  const middle = sorted.length >> 1
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

/** How far the trials of one measurement scatter: the range as a fraction of the median (0 for a median of 0). */
export const spread = (values: readonly number[]): number => {
  const m = median(values)
  return m === 0 ? 0 : (Math.max(...values) - Math.min(...values)) / m
}

/**
 * The difference between two medians as a fraction of the smaller: |a − b| / min(a, b).
 * Symmetric, so comparing run A with run B flags the same rows as B with A, and "differs by more than 10%" means one
 * median is more than 10% above the other. 0 when both are 0; Infinity when only one is.
 */
export const relativeDifference = (a: number, b: number): number => {
  const smaller = Math.min(a, b)
  return smaller === 0 ? (a === b ? 0 : Infinity) : Math.abs(a - b) / smaller
}

/** True when two medians differ by more than `limit` (default 10%). */
export const differsBy = (a: number, b: number, limit = DIFFERENCE_LIMIT): boolean => relativeDifference(a, b) > limit

export interface TrialOptions {
  /** Runs once, untimed, before the first trial: JIT, caches, a voice pool that has settled. */
  readonly warmUp?: () => void
  readonly trials: number
}

/** Runs `work` once per trial and returns the wall time of each, in milliseconds. */
export const timeTrials = (work: () => void, options: TrialOptions): number[] => {
  options.warmUp?.()
  const times: number[] = []
  for (let i = 0; i < options.trials; i++) {
    const start = performance.now()
    work()
    times.push(performance.now() - start)
  }
  return times
}

/** A measured row from trial times, each divided by `perTrial` (the blocks, frames or calls one trial did). */
export const measuredRow = (id: string, unit: string, times: readonly number[], perTrial: number): MeasuredRow => {
  const trials = times.map((time) => time / perTrial)
  return { id, unit, median: median(trials), trials }
}
