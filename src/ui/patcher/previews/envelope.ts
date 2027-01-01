import { type Point, type Preview, type Values, MARGIN, PREVIEW_HEIGHT, PREVIEW_WIDTH, clamp, round } from './types'

/** How long the sustain is drawn, in the same square-root units as the times (a key held for a while). */
const SUSTAIN_STRETCH = 0.5

/** The curve's reach at ±1: 5·ln 100 time constants over a segment's time, as the node has it (`CURVE_SPAN` of the envelope node). */
const CURVE_SPAN = 5 * Math.log(100)
/** Below this many time constants a segment is the straight line, as in the node. */
const LAMBDA_MIN = 1e-4
/** Points a curved segment is drawn with. */
const CURVE_STEPS = 12

/**
 * How much of a segment's way is covered at the fraction `x` of its time, for a curve `curve` (-1 to 1): the node's shape. Above 0 a
 * capacitor, fast first and then slow (99% of the way after a fifth of the time at 1); below 0 its mirror; 0 the straight line.
 */
export const curveFraction = (curve: number, x: number): number => {
  const lambda = CURVE_SPAN * curve * Math.abs(curve)
  if (Math.abs(lambda) < LAMBDA_MIN) return x
  if (lambda > 0) return (1 - Math.exp(-lambda * x)) / (1 - Math.exp(-lambda))
  return (Math.exp(-lambda * x) - 1) / (Math.exp(-lambda) - 1)
}

/** The fraction of its time a segment takes to cover `reach` (0 to 1) of its way: the inverse of `curveFraction`. */
const curveTime = (curve: number, reach: number): number => {
  const lambda = CURVE_SPAN * curve * Math.abs(curve)
  if (Math.abs(lambda) < LAMBDA_MIN) return clamp(reach, 0, 1)
  // Held to 0..1: at a reach of 1 the logarithm can land a rounding error over it.
  if (lambda > 0) return clamp(-Math.log(1 - reach * (1 - Math.exp(-lambda))) / lambda, 0, 1)
  return clamp(Math.log(1 + reach * (Math.exp(-lambda) - 1)) / -lambda, 0, 1)
}

/**
 * How long a release lasts from the sustain level, in seconds. The node's release is its 1-to-0 segment entered where the level is:
 * from a sustain under 1 it runs the rest of the curve, the part from `1 - sustain` of the way on (0.6 of the time at a straight
 * curve and a sustain of 0.6, nearly all of it at +1, a few percent of it at -1).
 */
export const releaseSeconds = (release: number, sustain: number, curve: number): number =>
  release * (1 - curveTime(clamp(curve, -1, 1), 1 - clamp(sustain, 0, 1)))

/**
 * The DAHDSR shape. Times are drawn on a square-root scale so a 10 ms attack and a 2 s release can both be seen; the sustain is a
 * short flat stretch, and the dim line is full level. The delay waits at 0 and the hold at 1; each segment follows its curve. Loop and
 * velocity are not drawn.
 */
export const envelopePreview = (values: Values): Preview => {
  const delay = Math.sqrt(clamp(values.delay ?? 0, 0, 4))
  const attack = Math.sqrt(clamp(values.attack ?? 0.01, 0.001, 4))
  const hold = Math.sqrt(clamp(values.hold ?? 0, 0, 4))
  const decay = Math.sqrt(clamp(values.decay ?? 0.15, 0.001, 4))
  const sustain = clamp(values.sustain ?? 0.6, 0, 1)
  const releaseCurve = clamp(values.releaseCurve ?? 0, -1, 1)
  const releaseTime = clamp(values.release ?? 0.25, 0.001, 6)
  // Entered from the sustain, the release runs only the rest of its curve (`releaseSeconds`).
  const start = curveTime(releaseCurve, 1 - sustain)
  const release = Math.sqrt(releaseTime * (1 - start))
  const total = delay + attack + hold + decay + SUSTAIN_STRETCH + release
  const left = 2
  const scale = (PREVIEW_WIDTH - 2 * left) / total
  const top = MARGIN
  const bottom = PREVIEW_HEIGHT - MARGIN
  const y = (level: number) => round(bottom - level * (bottom - top))
  const points: Point[] = [[left, y(0)]]
  let at = 0
  const flat = (time: number, level: number) => {
    if (time <= 0) return
    at += time
    points.push([round(left + at * scale), y(level)])
  }
  const segment = (time: number, from: number, to: number, curve: number) => {
    const bend = clamp(curve, -1, 1)
    if (Math.abs(CURVE_SPAN * bend * bend) >= LAMBDA_MIN) {
      for (let i = 1; i < CURVE_STEPS; i++) points.push([round(left + (at + (time * i) / CURVE_STEPS) * scale), y(from + (to - from) * curveFraction(bend, i / CURVE_STEPS))])
    }
    at += time
    points.push([round(left + at * scale), y(to)])
  }
  flat(delay, 0)
  segment(attack, 0, 1, values.attackCurve ?? 0)
  flat(hold, 1)
  segment(decay, 1, sustain, values.decayCurve ?? 0)
  flat(SUSTAIN_STRETCH, sustain)
  if (Math.abs(CURVE_SPAN * releaseCurve * releaseCurve) >= LAMBDA_MIN) {
    for (let i = 1; i < CURVE_STEPS; i++) points.push([round(left + (at + (release * i) / CURVE_STEPS) * scale), y(1 - curveFraction(releaseCurve, start + ((1 - start) * i) / CURVE_STEPS))])
  }
  at += release
  points.push([round(left + at * scale), y(0)])
  return {
    shapes: [
      { kind: 'line', points: [[0, y(1)], [PREVIEW_WIDTH, y(1)]], tone: 'dim' },
      { kind: 'area', points, baseline: y(0), tone: 'main' },
    ],
  }
}
