
/** Indices in `FILTER_MODES`, as the node reads them. */
const HIGHPASS = 1
const BANDPASS = 2
const NOTCH = 3
const PEAK = 4
const LOW_SHELF = 5
const ALL_PASS = 7

/*
 * Copies of the node's constants, not imports: a module constant read across a module boundary can stay a heap number in V8, and the
 * node reads these in its per-frame loop. The test holds each to the node's output.
 */
/** `RES_BOUND` of `filter.node.ts`: over it the loop is bounded and the bandpass's share rises. */
const RES_BOUND = 0.95
/** `K_BOUND` of `filter.node.ts`: the damping at `RES_BOUND`. */
const K_BOUND = 2 * (1 - RES_BOUND)
/** `SHARE_SLOPE` of `filter.node.ts`: the bandpass's share over the bound is `2^(SHARE_SLOPE · k)`. */
const SHARE_SLOPE = Math.log2(K_BOUND) / K_BOUND
/** `RES_TOP` of `filter.node.ts`: the notch, the peak, the all-pass and the shelves read any `res` above it as it. */
const RES_TOP = 0.99

/** The node caps its cutoff here, as a fraction of the rate. */
const HIGHEST = 0.45

/**
 * The filter node's gain in dB at `hz` at rest, for the pictures (a node's preview, the docs): its trapezoidal state-variable
 * filter's transfer function, from the same `g`, damping `k` and mix `m0·input + m1·band + m2·low` per mode as the node's `mixAt`
 * (the bounded loop over `RES_BOUND` only acts on a loud signal, so it is not here). The trapezoidal rule is the bilinear map, so the
 * analog `s` of the structure is `j·tan(π·hz / rate) / g` on the unit circle. `slope` 1 is two sections in a row, twice the dB.
 * Read from the node's own arithmetic, a test holds it to the node's output within 0.1 dB.
 */
export const filterResponseDb = (mode: number, cutoff: number, res: number, gain: number, slope: number, sampleRate: number, hz: number): number => {
  const knob = Math.min(Math.max(res, 0), 1)
  const second = sectionDb(mode, cutoff, knob, gain, sampleRate, hz)
  if (slope < 0.5) return second
  // At 24 dB the first section of the lowpass, the highpass and the bandpass stays at the bound's damping over `RES_BOUND`.
  const first = mode <= BANDPASS && knob > RES_BOUND ? sectionDb(mode, cutoff, RES_BOUND, gain, sampleRate, hz) : second
  return first + second
}

/** One section's gain in dB. */
const sectionDb = (mode: number, cutoff: number, knob: number, gain: number, sampleRate: number, hz: number): number => {
  const damping = mode >= NOTCH && knob > RES_TOP ? RES_TOP : knob
  const k = 2 * (1 - damping)
  let g = Math.tan((Math.PI * Math.min(cutoff, HIGHEST * sampleRate)) / sampleRate)
  let kLoop = k
  let m0 = 0
  let m1 = 0
  let m2 = 0
  if (mode < PEAK) {
    if (mode === HIGHPASS) [m0, m1, m2] = [1, -k, -1]
    else if (mode === BANDPASS) [m0, m1, m2] = [0, damping > RES_BOUND ? 2 ** (SHARE_SLOPE * k) : k, 0]
    else if (mode === NOTCH) [m0, m1, m2] = [1, -k, 0]
    else [m0, m1, m2] = [0, 0, 1]
  } else if (mode === ALL_PASS) {
    [m0, m1, m2] = [1, -2 * k, 0]
  } else {
    const a = 10 ** (gain / 40)
    if (mode === PEAK) {
      kLoop = k / a
      ;[m0, m1, m2] = [1, kLoop * (a * a - 1), 0]
    } else if (mode === LOW_SHELF) {
      g /= Math.sqrt(a)
      ;[m0, m1, m2] = [1, k * (a - 1), a * a - 1]
    } else {
      g *= Math.sqrt(a)
      ;[m0, m1, m2] = [a * a, k * (1 - a) * a, 1 - a * a]
    }
  }
  const w = Math.min(Math.max(hz, 0), 0.4999 * sampleRate)
  const omega = Math.tan((Math.PI * w) / sampleRate) / g
  // D = s² + k·s + 1 at s = jΩ; H = (m0·D + m1·s + m2) / D.
  const denRe = 1 - omega * omega
  const denIm = kLoop * omega
  const numRe = m0 * denRe + m2
  const numIm = m0 * denIm + m1 * omega
  const gainOne = Math.hypot(numRe, numIm) / Math.hypot(denRe, denIm)
  // A ring with no damping (res 1, at the cutoff) is infinite, or 0 over 0: held to a large finite level.
  return 20 * Math.log10(gainOne <= 1e6 ? Math.max(gainOne, 1e-6) : 1e6)
}
