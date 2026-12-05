import { describe, expect, it } from 'vitest'
import { EdgeWave, PULSE, SAW, TRIANGLE } from '../../../../tests/harness/kit-edges'
import { FRAMES, SETTLE, aliasing, harmonicLevels, hzOf, sawIdeal } from '../../../../tests/harness/quality'
import { BLEP_STATE_SIZE, EDGE_FIELDS, TOP_BOOST, TOP_TAPS, applyEdges, createBlepState, createEdgeList, edgeResidualsAt, resetBlep } from './blep'

/*
 * The band-limited edges (ADR-0011 rule 1, the plan's decision 4), against an independent reference and by the plan's
 * measures (decision 3, `tests/harness/quality.ts`). The waves are built here from the helper alone (`kit-edges.ts`'s
 * `EdgeWave`), not by the oscillator, which takes the helper in step 5. Each aliasing threshold is 3 dB under what was
 * measured and never under the floor of 50 dB (at 48 kHz; at 44.1 kHz, and for a pulse thinner than 0.2 or wider than 0.8,
 * there is no floor and the figures are recorded and held 3 dB under what they measure, the owner's call of 2026-12-05). The
 * harmonics are held to the floors (±1 dB to 10 kHz, −3 dB at 16 kHz): the measured figures beat the first by 0.84 dB
 * (0.16) and the second by 0.83 dB (−2.17 at 15 950 Hz), under the 3 dB margin the aliasing figures have, so the floors
 * themselves are the thresholds there. The figures are in the comments and in the campaign's README
 * (`docs/measurements/engine-pi-i5/README.md`).
 */

const RATE = 48_000
const C7 = hzOf(96)
const LENGTH = SETTLE + FRAMES

// ---- The reference: the step and the ramp smoothed by the cubic B-spline, written as truncated powers (not the helper's pieces).

const BINOMIAL = [1, -4, 6, -4, 1]
/** The B-spline's running integral at t frames from its centre: 0 before −2, 1 after 2. */
const smoothStep = (t: number): number => BINOMIAL.reduce((sum, weight, i) => sum + (weight * Math.max(t + 2 - i, 0) ** 4) / 24, 0)
/** Its integral, the ramp max(t, 0) smoothed: 0 before −2, t after 2. */
const smoothRamp = (t: number): number => BINOMIAL.reduce((sum, weight, i) => sum + (weight * Math.max(t + 2 - i, 0) ** 5) / 120, 0)

interface Edge {
  /** The first frame on the new side, counted from the signal's start. */
  readonly frame: number
  readonly fraction: number
  readonly step: number
  readonly slope: number
}

/** The naive wave of `edges` alone: each step on its new side, each ramp from its point. */
const naiveOf = (edges: readonly Edge[], length: number): Float32Array =>
  Float32Array.from({ length }, (_, n) => edges.reduce((sum, edge) => sum + (n >= edge.frame ? edge.step : 0) + edge.slope * Math.max(n - (edge.frame - edge.fraction), 0), 0))

/** What the helper should give for `edges`: the smoothed wave, through the top's three symmetric taps, two frames late. */
const expectedOf = (edges: readonly Edge[], length: number): Float64Array => {
  // Before the signal's start too: frame −1 is the one held back, and an edge at frame 1 reaches it.
  const smoothed = (n: number): number => edges.reduce((sum, edge) => sum + edge.step * smoothStep(n - (edge.frame - edge.fraction)) + edge.slope * smoothRamp(n - (edge.frame - edge.fraction)), 0)
  return Float64Array.from({ length }, (_, n) => TOP_TAPS[0] * smoothed(n - 1) + TOP_TAPS[1] * smoothed(n - 2) + TOP_TAPS[2] * smoothed(n - 3))
}

/** The helper over `naive` and `edges`, the signal cut into blocks of the sizes in `blocks` (repeated), each edge in its block's list. */
const throughHelper = (naive: Float32Array, edges: readonly Edge[], blocks: readonly number[], state = createBlepState()): Float32Array => {
  const out = Float32Array.from(naive)
  const list = createEdgeList(edges.length)
  let start = 0
  for (let b = 0; start < out.length; b++) {
    const frames = Math.min(blocks[b % blocks.length] as number, out.length - start)
    // An edge belongs to the block whose frames 1 to `frames` hold its frame.
    const mine = edges.filter((edge) => edge.frame - start >= 1 && edge.frame - start <= frames)
    mine.forEach((edge, i) => list.set([edge.frame - start, edge.fraction, edge.step, edge.slope], i * EDGE_FIELDS))
    applyEdges(out.subarray(start, start + frames), frames, list, mine.length, state)
    start += frames
  }
  return out
}

const largestDifference = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let largest = 0
  for (let n = 0; n < a.length; n++) largest = Math.max(largest, Math.abs((a[n] as number) - (b[n] as number)))
  return largest
}

const FRACTIONS = [0, 1e-12, 0.1, 0.25, 0.5, 0.75, 0.9, 1 - 1e-12, 1]

describe('applyEdges against the smoothed step and corner', () => {
  it('puts a step at any fraction of a frame, rising and falling, anywhere in a block and across a block’s end', () => {
    // Blocks of 16: frame 16 is an edge between a block's last frame and the next block's first; 1 is the first a block takes.
    for (const frame of [1, 2, 8, 15, 16, 17, 31, 32])
      for (const fraction of FRACTIONS)
        for (const step of [-2, 2, 0.37]) {
          const edges = [{ frame, fraction, step, slope: 0 }]
          const found = throughHelper(naiveOf(edges, 48), edges, [16])
          expect(largestDifference(found, expectedOf(edges, 48)), `frame ${frame}, fraction ${fraction}, step ${step}`).toBeLessThan(1e-6)
        }
  })

  it('puts a corner at any fraction, up and down, and a step and a corner together (a sync reset)', () => {
    for (const frame of [1, 7, 16, 17])
      for (const fraction of FRACTIONS)
        for (const [step, slope] of [[0, 0.3], [0, -0.3], [-1.4, 0.05]] as const) {
          // The corner's ramp is turned back 12 frames on, so the wave stays small.
          const edges = [{ frame, fraction, step, slope }, { frame: frame + 12, fraction: 0.5, step: 0, slope: -slope }]
          const found = throughHelper(naiveOf(edges, 48), edges, [16])
          expect(largestDifference(found, expectedOf(edges, 48)), `frame ${frame}, fraction ${fraction}, step ${step}, slope ${slope}`).toBeLessThan(1e-6)
        }
  })

  it('takes two and three edges in one frame, in any order of their fractions', () => {
    const cases: Edge[][] = [
      // A pulse narrower than a frame: up and down between the same two frames.
      [{ frame: 9, fraction: 0.8, step: 2, slope: 0 }, { frame: 9, fraction: 0.15, step: -2, slope: 0 }],
      // A wrap and a pulse's edge, the later one first in the list.
      [{ frame: 16, fraction: 0.1, step: -2, slope: 0 }, { frame: 16, fraction: 0.9, step: 2, slope: 0 }],
      // A triangle's corner and a sync reset's step and corner, and a third edge.
      [{ frame: 5, fraction: 0.3, step: 0, slope: -0.4 }, { frame: 5, fraction: 0.6, step: 1.1, slope: 0.2 }, { frame: 5, fraction: 1, step: -0.5, slope: 0.2 }],
    ]
    for (const edges of cases) {
      const found = throughHelper(naiveOf(edges, 40), edges, [16])
      expect(largestDifference(found, expectedOf(edges, 40)), JSON.stringify(edges)).toBeLessThan(1e-6)
    }
    // Up and down at one point cancel: nothing but the naive wave's own zero.
    const cancel = [{ frame: 6, fraction: 0.4, step: 2, slope: 0 }, { frame: 6, fraction: 0.4, step: -2, slope: 0 }]
    expect(largestDifference(throughHelper(new Float32Array(24), cancel, [16]), new Float32Array(24))).toBeLessThan(1e-15)
  })

  it('is two frames late with the top’s symmetric taps around the frame two back: a still wave comes out two frames later, level', () => {
    const naive = Float32Array.from({ length: 40 }, (_, n) => (n < 20 ? 0.5 : -0.25))
    // No edge noted: the jump at 20 stays naive, so this only shows the delay and the taps' unit gain at 0 Hz.
    const found = throughHelper(naive, [], [16])
    const [side, centre] = TOP_TAPS
    expect(found[0]).toBe(0)
    // Frame 1 is the naive frame −1 (0, at rest), with the side tap already on the naive frame 0.
    expect(found[1]).toBeCloseTo(0.5 * side, 6)
    expect(found[10]).toBeCloseTo(0.5, 6)
    // The jump at naive frame 20 lands between output frames 21 and 22, with the same ringing either side of it.
    expect(found[21]).toBeCloseTo(-0.25 * side + 0.5 * centre + 0.5 * side, 6)
    expect(found[22]).toBeCloseTo(-0.25 * side + -0.25 * centre + 0.5 * side, 6)
    expect((found[21] as number) - 0.5).toBeCloseTo(-((found[22] as number) + 0.25), 6)
    expect(found[39]).toBeCloseTo(-0.25, 6)
  })

  it('gives one edge’s four corrections alone, before the taps (`edgeResidualsAt`, the sine’s resets): the smoothed wave less the naive one', () => {
    const into = new Float64Array(6)
    for (const fraction of FRACTIONS)
      for (const [step, slope] of [[-2, 0], [0.37, 0], [0, 0.3], [-1.4, 0.05]] as const) {
        const edge = { frame: 10, fraction, step, slope }
        const naive = naiveOf([edge], 16)
        const smoothed = (n: number): number => step * smoothStep(n - (10 - fraction)) + slope * smoothRamp(n - (10 - fraction))
        edgeResidualsAt(Float64Array.of(0, 10, fraction, step, slope), 1, into, 2)
        for (let k = 0; k < 4; k++) expect(Math.abs((into[2 + k] as number) - (smoothed(8 + k) - (naive[8 + k] as number))), `fraction ${fraction}, step ${step}, slope ${slope}, frame ${8 + k}`).toBeLessThan(1e-6)
        expect([into[0], into[1]]).toEqual([0, 0])
      }
  })
})

describe('applyEdges, the block and the state', () => {
  it('gives the same output bit for bit at blocks of 128, 100, 7 and 1 frames and mixed', () => {
    // A narrow pulse fast enough for both its edges to fall in one frame now and then, its naive frames and edges noted here
    // by `EdgeWave`'s rule, so every cut of the blocks gets the same input.
    const naive = new Float32Array(1000)
    const edges: Edge[] = []
    let p = 0.4
    for (let n = 0; n < naive.length; n++) {
      naive[n] = p < 0.07 ? 1 : -1
      let q = p + 0.29
      if (p < 0.07 && q >= 0.07) edges.push({ frame: n + 1, fraction: (q - 0.07) / 0.29, step: -2, slope: 0 })
      if (q >= 1) {
        q -= 1
        edges.push({ frame: n + 1, fraction: q / 0.29, step: 2, slope: 0 })
        if (q >= 0.07) edges.push({ frame: n + 1, fraction: (q - 0.07) / 0.29, step: -2, slope: 0 })
      }
      p = q
    }
    expect(edges.some((edge, i) => i > 0 && edges[i - 1]!.frame === edge.frame)).toBe(true)
    const whole = throughHelper(naive, edges, [128])
    for (const blocks of [[100], [7], [1], [3, 128, 1, 50, 7, 2]]) {
      const cut = throughHelper(naive, edges, blocks)
      expect(cut.every((value, n) => Object.is(value, whole[n])), `${blocks}`).toBe(true)
    }
    // `EdgeWave` itself, as a node renders: the same at 128 and at 7.
    const at128 = new EdgeWave(PULSE, 0.29, 0.07, 0.4).renderAll(1000, 128)
    const at7 = new EdgeWave(PULSE, 0.29, 0.07, 0.4).renderAll(1000, 7)
    expect(at128.every((value, n) => Object.is(value, at7[n]))).toBe(true)
  })

  it('is back to new after resetBlep: the same output as a state just made', () => {
    const edges = [{ frame: 5, fraction: 0.3, step: -2, slope: 0.1 }]
    const state = createBlepState()
    throughHelper(Float32Array.from({ length: 30 }, (_, n) => Math.sin(n)), [{ frame: 29, fraction: 0.5, step: 2, slope: 0 }], [16], state)
    expect(state.some((value) => value !== 0)).toBe(true)
    resetBlep(state)
    expect(Array.from(state)).toEqual(new Array(BLEP_STATE_SIZE).fill(0))
    expect(throughHelper(naiveOf(edges, 20), edges, [16], state)).toEqual(throughHelper(naiveOf(edges, 20), edges, [16]))
  })

  it('lets a NaN frame or a NaN edge pass within six frames: nothing feeds back', () => {
    // No step in the naive wave at the edge: what is left after it is the naive 0.5, two frames late.
    const naive = new Float32Array(64).fill(0.5)
    naive[20] = Number.NaN
    const edges = [{ frame: 40, fraction: Number.NaN, step: 2, slope: 0 }]
    const out = throughHelper(naive, edges, [16])
    const bad = Array.from(out.keys()).filter((n) => !Number.isFinite(out[n] as number))
    expect(bad.length).toBeGreaterThan(0)
    expect(bad.every((n) => (n >= 21 && n <= 23) || (n >= 39 && n <= 44)), `${bad}`).toBe(true)
    expect(out[63]).toBeCloseTo(0.5, 6)
  })

  it('has symmetric taps of unit gain at 0 Hz and the gain 1 + 2c(1 − cos ω) at every frequency, with no phase about the centre', () => {
    const [h0, h1, h2] = TOP_TAPS
    expect(h0).toBe(-TOP_BOOST)
    expect(h1).toBe(1 + 2 * TOP_BOOST)
    expect(h2).toBe(h0)
    expect(h0 + h1 + h2).toBeCloseTo(1, 14)
    for (let k = 0; k <= 64; k++) {
      const w = (Math.PI * k) / 64
      // About the centre tap the response is real: h1 + 2·h0·cos ω, the whole of the gain and no phase.
      const response = h1 + 2 * h0 * Math.cos(w)
      expect(response, `ω = ${w}`).toBeCloseTo(1 + 2 * TOP_BOOST * (1 - Math.cos(w)), 12)
      expect(response).toBeGreaterThan(0)
    }
  })
})

/** The saw of a two-point correction (the textbook polyBLEP, no delay), for decision 4's comparison. */
const twoPointSaw = (hz: number, length: number): Float32Array => {
  const inc = hz / RATE
  const out = new Float32Array(length)
  let p = 0.123
  for (let n = 0; n < length; n++) {
    let correction = 0
    if (p < inc) {
      const x = p / inc
      correction = x + x - x * x - 1
    } else if (p > 1 - inc) {
      const x = (p - 1) / inc
      correction = x * x + x + x + 1
    }
    out[n] = 2 * p - 1 - correction
    p += inc
    if (p >= 1) p -= 1
  }
  return out
}

const figureOf = (shape: typeof SAW | typeof PULSE | typeof TRIANGLE, hz: number, width = 0.5, rate = RATE) => {
  const figure = aliasing(new EdgeWave(shape, hz / rate, width, 0.123).renderAll(LENGTH), rate, Math.abs(hz))
  // The notes are off the grid of 48 kHz: no fold hides on a harmonic. At 44.1 kHz the loudest fold of the naive 1/k series
  // within a harmonic's guard is −61.5 dB (a harmonic past 1000), which the correction takes far under what is read.
  if (rate === RATE) expect(figure.hidden).toBe(-Infinity)
  else expect(figure.hidden).toBeLessThan(-61)
  return figure
}

/** The largest magnitude of a wave over the window the figures read. */
const peakOf = (signal: Float32Array): number => {
  let peak = 0
  for (let n = SETTLE; n < LENGTH; n++) peak = Math.max(peak, Math.abs(signal[n] as number))
  return peak
}

describe('waves built from the helper alone, at C7 (decision 3: 50 dB in 20 Hz to 16 kHz)', () => {
  it('a saw, forwards and backwards: −54.6 dB in the band (−33.5 whole), where two points read −41.3', () => {
    for (const hz of [C7, -C7]) {
      const figure = figureOf(SAW, hz)
      expect(figure.inBand, `${hz}`).toBeLessThan(-51.5)
      expect(figure.wholeBand, `${hz}`).toBeLessThan(-30.5)
    }
    const two = aliasing(twoPointSaw(C7, LENGTH), RATE, C7)
    // Decision 4's arithmetic: about 41 dB for two points.
    expect(two.inBand).toBeGreaterThan(-42.25)
    expect(two.inBand).toBeLessThan(-40.25)
    expect(figureOf(SAW, C7).inBand).toBeLessThan(two.inBand - 12)
  })

  it('a pulse at widths 0.5 and 0.3, forwards and backwards: −61.8 and −57.4 dB in the band', () => {
    for (const hz of [C7, -C7]) {
      expect(figureOf(PULSE, hz, 0.5).inBand, `${hz}`).toBeLessThan(-58.8)
      expect(figureOf(PULSE, hz, 0.3).inBand, `${hz}`).toBeLessThan(-54.3)
      expect(figureOf(PULSE, hz, 0.3).wholeBand, `${hz}`).toBeLessThan(-29)
    }
  })

  it('a triangle, forwards and backwards: −86.4 dB in the band (−60.1 whole)', () => {
    for (const hz of [C7, -C7]) {
      expect(figureOf(TRIANGLE, hz).inBand, `${hz}`).toBeLessThan(-83.4)
      expect(figureOf(TRIANGLE, hz).wholeBand, `${hz}`).toBeLessThan(-57)
    }
  })
})

describe('a pulse at 2000.5 Hz at every width (decision 3: 50 dB at widths 0.2 to 0.8; thinner recorded)', () => {
  /*
   * Forwards and backwards alike (measured the same to 0.01 dB). The loudest fold is at 15 992 Hz but at 0.5 (13 992 Hz),
   * 12 Hz from harmonic 8, 16 bins off it at 65536 frames, so the figure reads it whole.
   */
  it('holds 50 dB at widths 0.2, 0.3, 0.5 and 0.8: −50.4, −53.2, −56.7 and −50.4 dB in the band', () => {
    // The floor where 3 dB under the measured figure would be under it; 3 dB under it where that is stricter.
    for (const [width, threshold] of [[0.2, -50], [0.3, -50.19], [0.5, -53.67], [0.8, -50]] as const)
      for (const hz of [2000.5, -2000.5]) expect(figureOf(PULSE, hz, width).inBand, `width ${width}, ${hz}`).toBeLessThan(threshold)
  })

  it('at the thin widths, recorded and held 3 dB under: −40.7 dB at 0.1 and 0.9, −44.0 at 0.15 (no floor; BACKLOG X33)', () => {
    for (const [width, measured] of [[0.1, -40.65], [0.15, -43.99], [0.9, -40.65]] as const)
      for (const hz of [2000.5, -2000.5]) expect(figureOf(PULSE, hz, width).inBand, `width ${width}, ${hz}`).toBeLessThan(measured + 3)
  })
})

describe('waves built from the helper alone at 44.1 kHz (no floor: recorded and held 3 dB under what they measure)', () => {
  it('a saw at C7: −49.0 dB in the band (−32.7 whole), forwards and backwards', () => {
    for (const hz of [C7, -C7]) {
      const figure = figureOf(SAW, hz, 0.5, 44_100)
      expect(figure.inBand, `${hz}`).toBeLessThan(-48.96 + 3)
      expect(figure.wholeBand, `${hz}`).toBeLessThan(-32.68 + 3)
    }
  })

  it('a pulse at widths 0.5 and 0.3 and a triangle at C7: −56.1, −51.7 and −79.6 dB in the band, forwards and backwards', () => {
    for (const hz of [C7, -C7]) {
      expect(figureOf(PULSE, hz, 0.5, 44_100).inBand, `${hz}`).toBeLessThan(-56.1 + 3)
      expect(figureOf(PULSE, hz, 0.3, 44_100).inBand, `${hz}`).toBeLessThan(-51.73 + 3)
      expect(figureOf(TRIANGLE, hz, 0.5, 44_100).inBand, `${hz}`).toBeLessThan(-79.62 + 3)
    }
  })

  it('a 110 Hz saw’s harmonics: within ±1 dB of 1/k to 10 kHz (0.20 measured), −3.10 dB at 15 950 Hz (−3 dB is the 48 kHz floor)', () => {
    const levels = harmonicLevels(new EdgeWave(SAW, 110 / 44_100, 0.5, 0.123).renderAll(LENGTH), 44_100, 110, sawIdeal, { maxHz: 16_000 })
    expect(levels.at(-1)!.hz).toBe(15_950)
    expect(levels.at(-1)!.against).toBeGreaterThan(-3.1 - 3)
    // 3 dB over the 0.196 measured would mean nothing; the 48 kHz floor of 1 dB, which it meets with room, is the bound.
    for (const level of levels.filter((one) => one.hz <= 10_000)) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(1)
  })
})

describe('the harmonics of a 110 Hz saw built from the helper', () => {
  it('are within ±1 dB of 1/k to 10 kHz (0.16 measured) and no more than 3 dB down to 16 kHz (−2.17 at 15 950 Hz)', () => {
    const levels = harmonicLevels(new EdgeWave(SAW, 110 / RATE, 0.5, 0.123).renderAll(LENGTH), RATE, 110, sawIdeal, { maxHz: 16_000 })
    expect(levels.at(-1)!.hz).toBe(15_950)
    for (const level of levels.filter((one) => one.hz <= 10_000)) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(1)
    for (const level of levels) expect(level.against, `k = ${level.k}`).toBeGreaterThan(-3)
    // Where the droop's correction leaves it: within 0.2 dB to 10 kHz, and −2.2 at the top.
    expect(Math.max(...levels.filter((one) => one.hz <= 10_000).map((one) => Math.abs(one.against)))).toBeLessThan(0.2)
    expect(levels.at(-1)!.against).toBeCloseTo(-2.17, 1)
  })
})

describe('the peaks of the waves built from the helper (the symmetric taps keep the ideal band-limited shape)', () => {
  /*
   * Measured at 110 Hz at 48 kHz over the window the figures read, forwards and backwards alike: the saw 1.1085, the pulse
   * 1.1138 at every width (each edge rings alone at 110 Hz). The minimum-phase taps of the same gain, one frame late, peaked at
   * 1.2545 and 1.2605: their ringing all falls after the edge, on top of the overshoot. Held to 0.01 over what was measured.
   */
  it('a saw and a pulse at 110 Hz peak at 1.11, where the one-frame taps peaked at 1.26', () => {
    for (const hz of [110, -110]) {
      expect(peakOf(new EdgeWave(SAW, hz / RATE, 0.5, 0.123).renderAll(LENGTH)), `saw, ${hz}`).toBeLessThan(1.1085 + 0.01)
      for (const width of [0.5, 0.3, 0.1]) expect(peakOf(new EdgeWave(PULSE, hz / RATE, width, 0.123).renderAll(LENGTH)), `pulse ${width}, ${hz}`).toBeLessThan(1.1138 + 0.01)
    }
  })
})
