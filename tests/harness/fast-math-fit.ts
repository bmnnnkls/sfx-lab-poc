/*
 * The fits behind `sinTurn` and `tanPi` in `src/core/dsp/fast-math.ts`: a Remez exchange for the minimax fit of a weighted
 * error, W(x)·(F(x) − Σ cᵢ·φᵢ(x)) on [a, b], over a grid. Pure arithmetic: `scripts/engine-harness/fit-fast-math.ts` prints the
 * constants, and `fast-math.test.ts` checks that the module's constants are what this gives, bit for bit.
 *
 * How the two fits run, which the constants depend on:
 *
 * * **The sine** is fitted in u = z²: sin(2πz) = z·s(z²), so s(u) fits sin(2π√u)/√u, weighted by √u (= z) to make the error
 *   the sine's absolute error. Fitted in z with the odd powers instead, the first reference holds z = 0, where every basis
 *   function and the sine are 0, the levelled error is forced to 0 and the exchange stops at an interpolant (1.23e-8, what
 *   I5 step 2 first shipped); in u the interval starts just above 0 (`SINE_FROM`), where the weight is not 0, and the exchange
 *   reaches the minimax fit, 3.34e-9. It runs ten steps: by then the levelled error and the largest error agree to five digits,
 *   and further steps only walk the reference by a grid point at a time, moving the last bits of the coefficients. The grid must
 *   be this fine: at 100 000 points the first step's error shows one extremum too few near 0 and the exchange stops there.
 * * **The tan** runs the full exchange, which settles within a few steps into a cycle of three references a grid point apart
 *   (their levelled errors differ by 3e-18); the constants are the 100th step's. The cycle is found and the 100th step solved
 *   from it directly, the same arithmetic as running all hundred, in a tenth of the time.
 *
 * The arithmetic is written as the first run's script wrote it (the basis summed by `reduce`, the error read on every grid
 * point, the same elimination), since a change of rounding can move an extremum by a grid point and the constants with it.
 * Each fit's steps are found or solved from the cycle the same way.
 */

/** One fit: what is fitted, how it is weighted, the basis, the interval, the steps and the grid. */
export interface RemezSpec {
  /** The function fitted. */
  readonly target: (x: number) => number
  /** The weight of the error: 1 for an absolute error, 1 / F for a relative one. */
  readonly weight: (x: number) => number
  readonly basis: readonly ((x: number) => number)[]
  readonly from: number
  readonly to: number
  /** The exchange's steps at most. */
  readonly steps: number
  /** The grid's intervals: the error is read at `grid + 1` points. */
  readonly grid: number
}

export interface RemezFit {
  /** The coefficients of the basis, in its order. */
  readonly coefficients: readonly number[]
  /** The levelled error of the last step's solve. */
  readonly levelled: number
  /** The largest weighted error on the grid. */
  readonly worst: number
  /** The steps solved. */
  readonly solved: number
}

/** Gaussian elimination with partial pivoting, on a copy. */
const solve = (matrix: readonly (readonly number[])[], values: readonly number[]): number[] => {
  const n = values.length
  const rows = matrix.map((row, i) => [...row, values[i] as number])
  for (let i = 0; i < n; i++) {
    let pivot = i
    for (let j = i + 1; j < n; j++) if (Math.abs((rows[j] as number[])[i] as number) > Math.abs((rows[pivot] as number[])[i] as number)) pivot = j
    const swap = rows[i] as number[]
    rows[i] = rows[pivot] as number[]
    rows[pivot] = swap
    const top = rows[i] as number[]
    for (let j = i + 1; j < n; j++) {
      const row = rows[j] as number[]
      const factor = (row[i] as number) / (top[i] as number)
      for (let k = i; k <= n; k++) row[k] = (row[k] as number) - factor * (top[k] as number)
    }
  }
  const x = new Array<number>(n).fill(0)
  for (let i = n - 1; i >= 0; i--) {
    const row = rows[i] as number[]
    let sum = row[n] as number
    for (let k = i + 1; k < n; k++) sum -= (row[k] as number) * (x[k] as number)
    x[i] = sum / (row[i] as number)
  }
  return x
}

/** The minimax fit of `spec` by the exchange (see the file's comment for how the two fits run). */
export const remez = (spec: RemezSpec): RemezFit => {
  const { target, weight, basis, from: a, to: b, steps, grid } = spec
  const n = basis.length
  const xs = Array.from({ length: grid + 1 }, (_, i) => a + ((b - a) * i) / grid)
  const solveAt = (reference: readonly number[]): { c: number[]; levelled: number } => {
    const matrix = reference.map((x, j) => [...basis.map((phi) => phi(x)), (j % 2 ? -1 : 1) / weight(x)])
    const solution = solve(matrix, reference.map(target))
    return { c: solution.slice(0, n), levelled: solution[n] as number }
  }
  const errorOf = (c: readonly number[]) => (x: number): number => weight(x) * (target(x) - basis.reduce((sum, phi, i) => sum + (c[i] as number) * phi(x), 0))

  // The references so far, as grid indices once the first step has moved them onto the grid (the first is off it).
  const seen: number[][] = []
  let reference = Array.from({ length: n + 1 }, (_, j) => (a + b) / 2 - ((b - a) / 2) * Math.cos((Math.PI * j) / n))
  let { c, levelled } = solveAt(reference)
  let solved = 1
  for (let step = 0; step < steps; step++) {
    if (step > 0) {
      ;({ c, levelled } = solveAt(reference))
      solved++
    }
    const error = errorOf(c)
    const errors = xs.map(error)
    // The grid's local extrema of |error|, then runs of one sign merged to their largest, then trimmed to n + 1 from the smaller end.
    const extrema: number[] = []
    for (let i = 0; i <= grid; i++) {
      const left = i === 0 ? -Infinity : Math.abs(errors[i - 1] as number)
      const right = i === grid ? -Infinity : Math.abs(errors[i + 1] as number)
      if (Math.abs(errors[i] as number) >= left && Math.abs(errors[i] as number) >= right) extrema.push(i)
    }
    const merged: number[] = []
    for (const i of extrema) {
      const last = merged.at(-1)
      if (last !== undefined && Math.sign(errors[last] as number) === Math.sign(errors[i] as number)) {
        if (Math.abs(errors[i] as number) > Math.abs(errors[last] as number)) merged[merged.length - 1] = i
      } else merged.push(i)
    }
    while (merged.length > n + 1) {
      if (Math.abs(errors[merged[0] as number] as number) < Math.abs(errors[merged.at(-1) as number] as number)) merged.shift()
      else merged.pop()
    }
    // Too few alternations for a new reference: the exchange ends with this step's solve.
    if (merged.length < n + 1) break
    // A reference seen before: the exchange cycles from there, and the step it would end on is solved from the cycle directly.
    const again = seen.findIndex((one) => one.every((index, j) => index === merged[j]))
    if (again >= 0) {
      const period = seen.length - again
      // `seen[k]` is the reference of step k + 1; the last step, `steps − 1`, uses the cycle's member at its place.
      const last = seen[again + ((steps - 1 - (again + 1)) % period)] as number[]
      ;({ c, levelled } = solveAt(last.map((index) => xs[index] as number)))
      solved++
      break
    }
    seen.push(merged)
    reference = merged.map((i) => xs[i] as number)
  }
  const error = errorOf(c)
  let worst = 0
  for (const x of xs) worst = Math.max(worst, Math.abs(error(x)))
  return { coefficients: c, levelled, worst, solved }
}

/** The powers 1, u, …, u⁴: the basis of both fits, in u = z² for the sine and u = x² for the tan. */
const POWERS = [0, 1, 2, 3, 4].map((power) => (u: number): number => u ** power)

/** sin(2π√u)/√u, what s(u) fits (2π at 0, its limit). */
const sineFactor = (u: number): number => (u === 0 ? 2 * Math.PI : Math.sin(2 * Math.PI * Math.sqrt(u)) / Math.sqrt(u))

/** Where the sine's interval starts: above 0, where the weight √u would make the first reference's row infinite. */
export const SINE_FROM = 1e-12

/** s(u) on (0, 1/16], u = z², weighted by √u: sin(2πz) by z·s(z²) on [0, ¼] to the minimax absolute error, `sinTurn`'s S1 to S9. */
export const SINE_FIT: RemezSpec = { target: sineFactor, weight: (u) => Math.sqrt(u), basis: POWERS, from: SINE_FROM, to: 1 / 16, steps: 10, grid: 400_000 }

/** tan(πx)·(¼ − x²)/x as t(u), u = x² on [0, ¼]: what `tanPi`'s polynomial fits. */
const tanFactor = (u: number): number => {
  if (u === 0) return Math.PI / 4
  if (u >= 0.25) return 2 / Math.PI
  const x = Math.sqrt(u)
  return (Math.tan(Math.PI * x) * (0.25 - u)) / x
}

/** t(u) on [0, ¼], the relative error: `tanPi`'s T0 to T4. */
export const TAN_FIT: RemezSpec = { target: tanFactor, weight: (u) => 1 / tanFactor(u), basis: POWERS, from: 0, to: 0.25, steps: 100, grid: 400_000 }
