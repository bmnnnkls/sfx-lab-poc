import { FRAMES, SETTLE, aliasing, centsBetween, frequencyOf, harmonicLevels, hzOf, levelAt, levelsAtMultiples, noteOf, sawIdeal, squareIdeal, triangleIdeal } from '../harness/quality'
import { A1, A2, B0, B1, B2, DESIGN_CUTOFF, DESIGN_GAIN, DESIGN_MODE, DESIGN_Q, DESIGN_RATE, designBiquadInto } from '../../src/core/dsp/nodes/biquad'
import { secondDifference } from '../../src/core/instrument/use-differential-fixtures'
import { SAMPLE_RATE, cutoffThump, drive } from '../harness/quality-drive'

/*
 * The figures of the nodes before I5, as a function (the oscillator's naive waves are its *Lo-fi* since step 5): the oscillator's aliasing and harmonics, the filter's lines at the block rate and
 * its thump. `before.test.ts` prints them as JSON (`QUALITY_BEFORE=1`), the numbers in
 * docs/measurements/engine-pi-i5/README.md; the node's quality test asserts against them loosely. Rendered through the nodes
 * themselves (`quality-drive.ts`), at 48 kHz.
 */

const LENGTH = SETTLE + FRAMES
const WAVEFORMS = { sine: 0, saw: 1, square: 2, triangle: 3 } as const

/** The naive waves of the oscillator before I5, its *Lo-fi* since step 5 (bit for bit): so `before.test.ts` gives before.json again. */
const rendered = (waveform: keyof typeof WAVEFORMS, hz: number): Float32Array => drive({ type: 'oscillator', frames: LENGTH, params: { waveform: WAVEFORMS[waveform], pitch: noteOf(hz), lofi: 1 } })

const rounded = (value: number, places = 2): number => Math.round(value * 10 ** places) / 10 ** places

export interface WaveFigure {
  readonly wave: string
  readonly hz: number
  readonly inBandDb: number
  readonly inBandHz: number
  readonly wholeBandDb: number
  readonly wholeBandHz: number
  /** The share of the band looked at, and what the grid hides (`Aliasing.hidden`). */
  readonly coverage: number
  /** `null`: nothing of an ideal series hides on the grid. */
  readonly hiddenDb: number | null
}

/** The aliasing figures of one wave of the oscillator at one frequency. */
export const waveFigure = (waveform: keyof typeof WAVEFORMS, hz: number): WaveFigure => {
  const figure = aliasing(rendered(waveform, hz), SAMPLE_RATE, hz)
  return { wave: waveform, hz, inBandDb: rounded(figure.inBand), inBandHz: rounded(figure.inBandHz, 1), wholeBandDb: rounded(figure.wholeBand), wholeBandHz: rounded(figure.wholeBandHz, 1), coverage: rounded(figure.coverage, 3), hiddenDb: Number.isFinite(figure.hidden) ? rounded(figure.hidden) : null }
}

/** C7, the note of the plan's decision 3. */
export const C7 = hzOf(96)

export const oscillatorFigures = () => ({
  // 2000 Hz at 48 kHz is 24 frames a cycle: every fold lands on a harmonic, so the figure reads clean whatever the wave.
  aliasing: [waveFigure('saw', C7), waveFigure('square', 2000), waveFigure('square', 2000.5), waveFigure('square', C7), waveFigure('triangle', C7), waveFigure('triangle', 2000.5)],
  // A 110 Hz saw, square and triangle against their ideal harmonics (2/πk, 4/πk, 8/π²k²), every harmonic up to 16 kHz.
  harmonics: (['saw', 'square', 'triangle'] as const).map((wave) => {
    const ideal = { saw: sawIdeal, square: squareIdeal, triangle: triangleIdeal }[wave]
    const levels = harmonicLevels(rendered(wave, 110), SAMPLE_RATE, 110, ideal, { maxHz: 16000 })
    const known = levels.filter((level) => !Number.isNaN(level.against))
    // The harmonics the ideal wave has none of (a square's or a triangle's even ones), against the fundamental: what `against` cannot say.
    const unwanted = levels.filter((level) => Number.isNaN(level.against))
    const upTo = (hz: number) => known.filter((level) => level.hz <= hz)
    const at = (k: number) => rounded(known.find((level) => level.k === k)?.against ?? NaN)
    return {
      wave,
      hz: 110,
      lastHarmonicHz: levels.at(-1)?.hz,
      againstIdealDb: { k1: at(1), k3: at(3), k5: at(5), k9: at(9), k21: at(21), k51: at(51), k99: at(99), k145: at(145) },
      worstAbsTo10kHz: rounded(Math.max(...upTo(10000).map((level) => Math.abs(level.against)))),
      worstAbsTo16kHz: rounded(Math.max(...known.map((level) => Math.abs(level.against)))),
      lowestTo16kHz: rounded(Math.min(...known.map((level) => level.against))),
      unwantedHarmonics: unwanted.length === 0 ? null : { count: unwanted.length, loudestRelativeDb: rounded(Math.max(...unwanted.map((level) => level.relative))) },
    }
  }),
  // The frequency estimate on the oscillator's sine, C0 to C8: its error in cents.
  sineCents: [12, 36, 60, 84, 96, 108].map((note) => ({ note, hz: rounded(hzOf(note), 3), cents: Number(centsBetween(frequencyOf(rendered('sine', hzOf(note)), SAMPLE_RATE), hzOf(note)).toExponential(2)) })),
})

/**
 * The block rate's multiples (375 Hz) and those of 3000 Hz (the 16-frame stretches the filter took a design at until I5 step 6): the
 * zipper test's cutoff sweep on a 1125 Hz sine (`SWEEP_TONE_HZ`, the third multiple, as `zipper.test.ts` has it), read beside the
 * tone, and the thump. Since step 6 they measure the state-variable filter, whose state at rest is its input, so a constant comes out
 * the same 1 at any cutoff and can hear no zipper (it read −194.6 dB per frame and with the cutoff held per block alike); the tone's
 * sidebands are what a stepped cutoff leaves. Each sweep is rendered three ways: per frame (the node's read, `at375` and `at3000`),
 * held per block (`heldPerBlock`, what the test must hear), and held per 16 frames at each stretch's last frame (`heldPer16`, the
 * cadence before step 6, recorded).
 */
export const SWEEP_TONE_HZ = 1125
export const filterFigures = () => {
  const blocks = 1500
  const frames = blocks * 128
  const position = Math.log(1000 / 20) / Math.log(20000 / 20)
  const tone = Float32Array.from({ length: frames }, (_, n) => Math.sin((2 * Math.PI * SWEEP_TONE_HZ * n) / SAMPLE_RATE))
  /** The loudest beside the tone among the multiples of 375 Hz that are not of 3000 Hz, and among those of 3000 Hz (none is the tone). */
  const read = (out: Float32Array) => {
    const levels = levelsAtMultiples(out, SAMPLE_RATE, 375, 63).map((db, index) => ({ hz: 375 * (index + 1), db }))
    const block = levels.filter(({ hz }) => hz % 3000 !== 0 && hz !== SWEEP_TONE_HZ)
    const stretch = levels.filter(({ hz }) => hz % 3000 === 0)
    const loudest = (list: ReadonlyArray<{ hz: number; db: number }>) => list.reduce((most, level) => (level.db > most.db ? level : most))
    const rounding = ({ hz, db }: { hz: number; db: number }) => ({ db: rounded(db), hz })
    return { at375: rounding(loudest(block)), at3000: rounding(loudest(stretch)), multiplesOf3000: stretch.map(({ db }) => rounded(db)) }
  }
  const sweeps = [0.2, 0.4].map((depth) => {
    const cutoffAt = (n: number) => 20 * 1000 ** Math.min(1, Math.max(0, position + depth * Math.sin((2 * Math.PI * 0.5 * n) / SAMPLE_RATE)))
    const perFrame = read(drive({ type: 'filter', frames, input: tone, params: { cutoff: 1000 }, perFrame: { cutoff: cutoffAt } }))
    const perBlock = read(drive({ type: 'filter', frames, input: tone, params: { cutoff: 1000 }, perBlock: { cutoff: cutoffAt } }))
    const per16 = read(drive({ type: 'filter', frames, input: tone, params: { cutoff: 1000 }, perFrame: { cutoff: (n) => cutoffAt(n - (n % 16) + 15) } }))
    return { octaves: depth * 10, ...perFrame, heldPerBlock: { at375: perBlock.at375, at3000: perBlock.at3000 }, heldPer16: { at375: per16.at375, at3000: per16.at3000 } }
  })
  const thumps = [
    { seed: 1, lowHz: 80, highHz: 12000 },
    { seed: 2, lowHz: 80, highHz: 12000 },
    { seed: 3, lowHz: 80, highHz: 12000 },
    { seed: 1, lowHz: 200, highHz: 5000 },
  ].map((options) => {
    const result = cutoffThump(options)
    return { ...options, steps: result.steps, largestFallOctaves: rounded(result.largestFallOctaves), inputPeak: rounded(result.inputPeak, 3), outputPeak: rounded(result.outputPeak, 3), ratio: rounded(result.ratio, 3) }
  })
  return { sweeps, thumps }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The filter since I5 step 6: what `filter.quality.test.ts` holds, printed by it with QUALITY_FIGURES=1.

export const peakOf = (signal: ArrayLike<number>): number => {
  let most = 0
  for (let i = 0; i < signal.length; i++) {
    const value = signal[i] as number
    if (!Number.isFinite(value)) return Number.POSITIVE_INFINITY
    most = Math.max(most, Math.abs(value))
  }
  return most
}

/** The 31 frequencies the responses are compared at: 20 Hz to 20 kHz, three to the octave. */
export const FREQUENCIES = Array.from({ length: 31 }, (_, i) => 20 * 1000 ** (i / 30))

/** The biquad's level at `hz` for these settings, in dB: `sections` of it in a row (the 24 dB slope is two). */
export const biquadDb = (mode: number, cutoff: number, q: number, gain: number, hz: number, sections: number): number => {
  const args = new Float64Array(5)
  args[DESIGN_CUTOFF] = cutoff
  args[DESIGN_Q] = q
  args[DESIGN_RATE] = SAMPLE_RATE
  args[DESIGN_GAIN] = gain
  args[DESIGN_MODE] = mode
  const c = new Float64Array(5)
  designBiquadInto(c, args)
  const w = (2 * Math.PI * hz) / SAMPLE_RATE
  const re = (b0: number, b1: number, b2: number) => b0 + b1 * Math.cos(w) + b2 * Math.cos(2 * w)
  const im = (b1: number, b2: number) => -(b1 * Math.sin(w) + b2 * Math.sin(2 * w))
  const top = re(c[B0]!, c[B1]!, c[B2]!) ** 2 + im(c[B1]!, c[B2]!) ** 2
  const bottom = re(1, c[A1]!, c[A2]!) ** 2 + im(c[A1]!, c[A2]!) ** 2
  return sections * 10 * Math.log10(top / bottom)
}

/** The level of an impulse response at `hz`, in dB (its transform there, the phase turned by a rotation, no trig per frame). */
export const responseDb = (h: Float32Array, hz: number): number => {
  const w = (2 * Math.PI * hz) / SAMPLE_RATE
  const [c, s] = [Math.cos(w), Math.sin(w)]
  let [cos, sin] = [1, 0]
  let [re, im] = [0, 0]
  for (let n = 0; n < h.length; n++) {
    re += (h[n] as number) * cos
    im -= (h[n] as number) * sin
    ;[cos, sin] = [cos * c - sin * s, sin * c + cos * s]
  }
  return 10 * Math.log10(re * re + im * im)
}


/** The largest difference from the biquad in dB over the 31 frequencies, where the biquad is above −60 dB, for one mode at every setting tried. */
export const responseWorst = (mode: number): { readonly db: number; readonly at: string; readonly belowFloor: number } => {
  const impulse = new Float32Array(SAMPLE_RATE)
  impulse[0] = 1
  let worst = { db: 0, at: '', belowFloor: -Infinity }
  const gains = mode >= 4 && mode <= 6 ? [-12, 12] : [0]
  for (const cutoff of [100, 1000, 10000]) for (const res of [0, 0.3, 0.75, 0.95]) for (const gain of gains) for (const slope of [0, 1]) {
    const h = drive({ type: 'filter', frames: SAMPLE_RATE, input: impulse, params: { mode, cutoff, res, gain, slope } })
    for (const hz of FREQUENCIES) {
      const expected = biquadDb(mode, cutoff, 0.5 / (1 - res), gain, hz, slope + 1)
      const measured = responseDb(h, hz)
      if (expected < -60) {
        worst = { ...worst, belowFloor: Math.max(worst.belowFloor, measured) }
        continue
      }
      const difference = Math.abs(measured - expected)
      if (difference > worst.db) worst = { ...worst, db: difference, at: `${cutoff} Hz, res ${res}, gain ${gain}, slope ${slope}, at ${hz.toFixed(0)} Hz` }
    }
  }
  return worst
}

/** The figures of the filter's check (I5 step 6), as `filter.quality.test.ts` measures them, rounded for the campaign's README. */
export const filterNowFigures = () => {
  const dbfs = (value: number): number => rounded(20 * Math.log10(value))
  const response = Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7].map((mode) => {
    const worst = responseWorst(mode)
    return [mode, { worstDb: Number(worst.db.toExponential(2)), at: worst.at, loudestWhereTheBiquadIsUnder60: rounded(worst.belowFloor) }]
  }))
  const frames = SAMPLE_RATE
  const sine1k = Float32Array.from({ length: frames }, (_, n) => Math.sin((2 * Math.PI * 1000 * n) / SAMPLE_RATE))
  const twoSines = Float32Array.from({ length: frames }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 55 * n) / SAMPLE_RATE) + 0.5 * Math.sin((2 * Math.PI * 220 * n) / SAMPLE_RATE))
  const moved = { cutoff: (n: number) => 1000 * 2 ** (4 * Math.sin((2 * Math.PI * 5000 * n) / SAMPLE_RATE)) }
  let seed = 1
  const noise = Float32Array.from({ length: frames }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
  /** The same filter held still at the worst of 33 cutoffs over the moved range. */
  const still = (input: Float32Array, mode: number, quality: 'normal' | 'high') => {
    let most = 0
    for (let octave = -4; octave <= 4; octave += 0.25) most = Math.max(most, peakOf(drive({ type: 'filter', frames: frames / 2, input, quality, params: { mode, res: 0.9, cutoff: 1000 * 2 ** octave } })))
    return dbfs(most)
  }
  const audioRate = (['normal', 'high'] as const).flatMap((quality) => [0, 1, 2, 3, 4, 5, 6, 7].map((mode) => ({
    quality,
    mode,
    sine1kDbfs: dbfs(peakOf(drive({ type: 'filter', frames, input: sine1k, quality, params: { mode, res: 0.9 }, perFrame: moved }))),
    twoSinesDbfs: dbfs(peakOf(drive({ type: 'filter', frames, input: twoSines, quality, params: { mode, res: 0.9 }, perFrame: moved }))),
    noiseDbfs: dbfs(peakOf(drive({ type: 'filter', frames, input: noise, quality, params: { mode, res: 0.9 }, perFrame: moved }))),
    noiseStillDbfs: still(noise, mode, quality),
  })))
  // The top of `res` (B1): a full-scale 110 Hz saw at a cutoff of 1100 Hz and a −6 dBFS sine at 440 Hz, held at each `res` and routed
  // from 0.95 into 1 over a second, in the three modes that self-oscillate.
  const topFrames = 2 * SAMPLE_RATE
  const saw = Float32Array.from({ length: topFrames }, (_, n) => 2 * ((110 * n) / SAMPLE_RATE - Math.floor((110 * n) / SAMPLE_RATE)) - 1)
  const sine440 = Float32Array.from({ length: topFrames }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 440 * n) / SAMPLE_RATE))
  const steps = [0.9, 0.93, 0.95, 0.951, 0.955, 0.96, 0.97, 0.98, 0.99, 0.995, 0.999, 0.9999, 1]
  const top = [0, 1, 2].flatMap((mode) => [0, 1].flatMap((slope) => ([['saw', saw, 1100], ['sine', sine440, 440]] as const).map(([name, input, cutoff]) => ({
    mode,
    slope,
    input: name,
    peaksDbfs: Object.fromEntries(steps.map((res) => [res, dbfs(peakOf(drive({ type: 'filter', frames: topFrames, input, params: { mode, cutoff, res, slope } })))])),
    routedDbfs: dbfs(peakOf(drive({ type: 'filter', frames: topFrames, input, params: { mode, cutoff, slope }, perFrame: { res: (n) => Math.min(1, 0.95 + (0.05 * n) / SAMPLE_RATE) } }))),
  }))))
  const ring = (mode: number, hz: number, slope: number, quality: 'normal' | 'high') => {
    const input = new Float32Array(3 * SAMPLE_RATE)
    input[0] = 1
    const tone = drive({ type: 'filter', frames: input.length, input, quality, params: { mode, cutoff: hz, res: 1, slope } }).subarray(SAMPLE_RATE)
    return { mode, hz, slope, quality, cents: Number(centsBetween(frequencyOf(tone, SAMPLE_RATE), hz).toExponential(2)), peakDbfs: dbfs(peakOf(tone)) }
  }
  const selfOscillation = [0, 1, 2].flatMap((mode) => (['normal', 'high'] as const).flatMap((quality) => [0, 1].flatMap((slope) => [100, 440, 1000, 4000, 8000].map((hz) => ring(mode, hz, slope, quality)))))
  const length = SETTLE + FRAMES
  const driveFigure = (db: number, quality: 'normal' | 'high') => {
    const input = Float32Array.from({ length }, (_, n) => 10 ** (db / 20) * Math.sin((2 * Math.PI * 5003 * n) / SAMPLE_RATE))
    const figure = aliasing(drive({ type: 'filter', frames: length, input, quality, params: { mode: 4, gain: 0, drive: 1 } }), SAMPLE_RATE, 5003)
    return { inBand: rounded(figure.inBand), inBandHz: rounded(figure.inBandHz, 1), wholeBand: rounded(figure.wholeBand) }
  }
  const drives = [0, -6, -12, -18, -24].map((db) => ({ sineDbfs: db, normal: driveFigure(db, 'normal'), high: driveFigure(db, 'high') }))
  const sine110 = Float32Array.from({ length: frames }, (_, n) => 0.1 * Math.sin((2 * Math.PI * 110 * n) / SAMPLE_RATE))
  const ramp = (n: number) => (n < 12800 ? 0 : n < 13280 ? (0.2 * (n - 12800)) / 480 : n < 25600 ? 0.2 : n < 26080 ? 0.2 * (1 - (n - 25600) / 480) : 0)
  const secondDifferences = (['normal', 'high'] as const).map((quality) => ({
    quality,
    plain: rounded(secondDifference(drive({ type: 'filter', frames, input: sine110, quality }), 4800)),
    set: rounded(secondDifference(drive({ type: 'filter', frames, input: sine110, quality, perBlock: { drive: (start) => (start >= 12800 && start < 25600 ? 0.2 : 0) } }), 4800)),
    ramped: rounded(secondDifference(drive({ type: 'filter', frames, input: sine110, quality, perFrame: { drive: ramp } }), 4800)),
  }))
  const thumps = { slope24: rounded(cutoffThump({ params: { slope: 1 } }).ratio, 3), res075: rounded(cutoffThump({ params: { res: 0.75 } }).ratio, 3) }
  return { response, ...filterFigures(), thumpsMore: thumps, audioRate, top, selfOscillation, drives, secondDifferences, bound: filterTopFigures() }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The top of `res` since I5 step 6's last rework: the bound that only takes back what `res` adds over 0.95, measured as the
// analysis's tests have it (its section 6). Each returns raw figures; `filter.quality.test.ts` holds them, `filterTopFigures` rounds
// them for the README.

const R = SAMPLE_RATE
const sawOf = (hz: number, amp: number, frames: number): Float32Array => Float32Array.from({ length: frames }, (_, n) => amp * (2 * ((hz * n) / R - Math.floor((hz * n) / R)) - 1))
const sineOf = (hz: number, amp: number, frames: number): Float32Array => Float32Array.from({ length: frames }, (_, n) => amp * Math.sin((2 * Math.PI * hz * n) / R))
const noiseOf = (amp: number, frames: number, seed = 5): Float32Array => {
  let state = seed
  return Float32Array.from({ length: frames }, () => amp * (((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1))
}
const decibels = (value: number): number => 20 * Math.log10(value + 1e-30)
const peakFrom = (signal: Float32Array, from = 0, to = signal.length): number => decibels(peakOf(signal.subarray(from, to)))
const rmsFrom = (signal: Float32Array, from = 0, to = signal.length): number => {
  let sum = 0
  for (let i = from; i < to; i++) sum += (signal[i] as number) ** 2
  return decibels(Math.sqrt(sum / (to - from)))
}
/** The level of `hz` over `from` to `to`, Hann-windowed, in dBFS of a sine's amplitude. */
const levelOver = (signal: Float32Array, hz: number, from: number, to: number): number => levelAt(signal.subarray(from, to), R, hz)
/** A signal's frequency over `from` to `to` by its rising zero crossings, interpolated. */
const crossingsHz = (signal: Float32Array, from: number, to: number): number => {
  let first = Number.NaN
  let last = Number.NaN
  let count = 0
  for (let i = from + 1; i < to; i++) {
    const a = signal[i - 1] as number
    const b = signal[i] as number
    if (a < 0 && b >= 0) {
      const at = i - 1 + a / (a - b)
      if (count === 0) first = at
      last = at
      count++
    }
  }
  return count < 2 ? Number.NaN : ((count - 1) * R) / (last - first)
}

/** The settings of `res` the series step through, 0.95 to 1. */
export const TOP_STEPS = [0.95, 0.951, 0.955, 0.96, 0.97, 0.98, 0.99, 0.995, 0.999, 0.9999, 1]

/**
 * "Never quieter" (the owner, 2026-12-06): four held inputs through the lowpass, the highpass and the bandpass at both slopes, held
 * at each step of `res` for 2 s (peak and RMS over the second second), and routed from 0.95 into 1 over 1 s then held (RMS per 100 ms).
 */
export const topSeries = () => {
  const frames = 2 * R
  const inputs = [
    ['a full-scale 110 Hz saw, the cutoff at its 10th harmonic', sawOf(110, 1, frames), 1100],
    ['a −6 dBFS sine at the cutoff, 440 Hz', sineOf(440, 0.5, frames), 440],
    ['a −26 dBFS sine at the cutoff, 440 Hz', sineOf(440, 0.05, frames), 440],
    ['full-scale noise, the cutoff at 1 kHz', noiseOf(1, frames), 1000],
  ] as const
  return [0, 1, 2].flatMap((mode) => [0, 1].flatMap((slope) => inputs.map(([input, signal, cutoff]) => {
    const steps = TOP_STEPS.map((res) => {
      const out = drive({ type: 'filter', frames, input: signal, params: { mode, cutoff, res, slope } })
      return { res, peak: peakFrom(out, R), rms: rmsFrom(out, R) }
    })
    const routed = drive({ type: 'filter', frames, input: signal, params: { mode, cutoff, slope }, perFrame: { res: (n) => Math.min(1, 0.95 + (0.05 * n) / R) } })
    const route = Array.from({ length: 20 }, (_, w) => rmsFrom(routed, (w * R) / 10, ((w + 1) * R) / 10))
    return { mode, slope, input, steps, route, routePeak: peakFrom(routed) }
  })))
}

/** The −12 dBFS 110 Hz saw, the cutoff swept 150 Hz to 4.5 kHz in 4 s, through the lowpass at 24 dB: peak and RMS at each `res`. */
export const topSweep = (slope: number) => {
  const frames = 4 * R
  const saw = sawOf(110, 0.25, frames)
  return [0.95, 0.96, 0.97, 0.98, 0.99, 0.995, 0.999, 1].map((res) => {
    const out = drive({ type: 'filter', frames, input: saw, params: { res, slope }, perFrame: { cutoff: (n) => 150 * 30 ** (n / frames) } })
    return { res, peak: peakFrom(out), rms: rmsFrom(out) }
  })
}

/** Two tones, 440 and 523 Hz at `db` dBFS each, through the lowpass at 470 Hz: the products at 357 and 606 Hz against the louder tone. */
export const topIntermodulation = (db: number, list: readonly number[]) => {
  const frames = 2 * R
  const amp = 10 ** (db / 20)
  const input = Float32Array.from({ length: frames }, (_, n) => amp * Math.sin((2 * Math.PI * 440 * n) / R) + amp * Math.sin((2 * Math.PI * 523 * n) / R))
  return list.map((res) => {
    const out = drive({ type: 'filter', frames, input, params: { cutoff: 470, res } })
    const at = (hz: number) => levelOver(out, hz, R, frames)
    const tone = Math.max(at(440), at(523))
    return { res, tone, product357: at(357) - tone, product606: at(606) - tone, dbc: Math.max(at(357), at(606)) - tone }
  })
}

/** `res` 1 after an impulse of 0.01: the pitch of each 4-cycle window of the first eight against the cutoff, and the cycles to within 1 dB. */
export const topOnset = (hz: number) => {
  const frames = R
  const input = new Float32Array(frames)
  input[0] = 0.01
  const out = drive({ type: 'filter', frames, input, params: { cutoff: hz, res: 1 } })
  const window = Math.round((4 * R) / hz)
  const cents = Array.from({ length: 8 }, (_, w) => centsBetween(crossingsHz(out, w * window, (w + 1) * window), hz))
  const settled = peakOf(out.subarray(R / 2))
  const quarter = Math.round(window / 4)
  let reached = 0
  for (let start = 0; start + quarter < frames; start += quarter) {
    if (peakOf(out.subarray(start, start + quarter)) > settled * 0.891) {
      reached = start
      break
    }
  }
  return { hz, cents, cycles: (reached * hz) / R, settledDbfs: decibels(settled) }
}

/** `res` 1 under a full-scale 110 Hz sine, the cutoff at 1100 Hz, 3 s: the whistle's pitch and level, and the input's third harmonic. */
export const topWhistle = () => {
  const frames = 3 * R
  const out = drive({ type: 'filter', frames, input: sineOf(110, 1, frames), params: { cutoff: 1100, res: 1 } })
  const hz = frequencyOf(out, R, { settle: R, size: FRAMES, hint: 1100 })
  const fundamental = levelOver(out, 110, R, frames)
  return { cents: centsBetween(hz, 1100), levelDbfs: levelOver(out, 1100, R, frames), thirdDbc: levelOver(out, 330, R, frames) - fundamental }
}

/** A full-scale sine at 1 kHz for 100 ms, the cutoff at 1 kHz, `res` 0.99: the ring's peak 30 to 100 ms after it stops. */
export const topRingAfterHit = () => {
  const frames = R
  const input = Float32Array.from({ length: frames }, (_, n) => (n < R / 10 ? Math.sin((2 * Math.PI * 1000 * n) / R) : 0))
  const out = drive({ type: 'filter', frames, input, params: { cutoff: 1000, res: 0.99 } })
  return peakFrom(out, R / 10 + (3 * R) / 100, R / 10 + R / 10)
}

/** The bandpass over the bound: a −60 dBFS sine at the cutoff (1 kHz) and two octaves above, its gain in dB at each `res`. */
export const topBandpass = () => {
  const frames = 2 * R
  const gainOf = (hz: number, res: number) => levelOver(drive({ type: 'filter', frames, input: sineOf(hz, 0.001, frames), params: { mode: 2, cutoff: 1000, res } }), hz, R, frames) + 60
  return [0.95, 0.9501, 0.96, 0.97, 0.98, 0.99, 1].map((res) => ({ res, atCutoff: gainOf(1000, res), twoOctavesAbove: gainOf(4000, res) }))
}

/**
 * A route of `res` 0.9 → 1 → 0.9 (repeating) in 6, 2 and 0.2 s on two sines (110 and 660 Hz at −18 dBFS each, the cutoff at 800 Hz):
 * the largest second difference in a 5 ms window against the larger of its neighbours (a click stands alone).
 */
export const topRoute = () => {
  const routes = [['6 s', 6, 6], ['2 s', 2, 4], ['0.2 s', 0.2, 2]] as const
  return routes.flatMap(([name, seconds, length]) => [0, 1, 2].flatMap((mode) => [0, 1].map((slope) => {
    const frames = length * R
    const period = seconds * R
    const input = Float32Array.from({ length: frames }, (_, n) => 0.125 * Math.sin((2 * Math.PI * 110 * n) / R) + 0.125 * Math.sin((2 * Math.PI * 660 * n) / R))
    const res = (n: number) => {
      const phase = (n % period) / period
      return Math.min(1, phase < 0.5 ? 0.9 + 0.2 * phase : 1.1 - 0.2 * phase)
    }
    const out = drive({ type: 'filter', frames, input, params: { mode, cutoff: 800, slope }, perFrame: { res } })
    const size = 240
    const windows: number[] = []
    for (let start = 2; start + size < frames; start += size) {
      let most = 0
      for (let i = start; i < start + size; i++) most = Math.max(most, Math.abs((out[i] as number) - 2 * (out[i - 1] as number) + (out[i - 2] as number)))
      windows.push(most)
    }
    let worst = 0
    for (let j = 1; j + 1 < windows.length; j++) worst = Math.max(worst, (windows[j] as number) / Math.max(windows[j - 1] as number, windows[j + 1] as number, 1e-9))
    return { route: name, mode, slope, worst, finite: out.every(Number.isFinite) }
  })))
}

/**
 * Stress over the bound: `res` and the cutoff at audio rate, the lowest and highest cutoffs (the knob's 20 kHz; the hold at 0.45 of
 * the rate, 21.6 kHz, reached by key tracking above it, at `normal` and `high`), 44.1 kHz, +60 dBFS and 1e-12.
 */
export const topStress = () => {
  const impulse = (height: number, frames: number) => {
    const x = new Float32Array(frames)
    x[0] = height
    return x
  }
  const at44 = 44100
  const noise44 = noiseOf(1, at44)
  const cases: ReadonlyArray<{ readonly name: string; readonly input: Float32Array; readonly sampleRate?: number; readonly quality?: 'normal' | 'high'; readonly pitch?: number; readonly params: Record<string, number>; readonly perFrame?: Record<string, (n: number) => number> }> = [
    { name: '`res` a 3 kHz sine over 0.9 to 1, full-scale noise, 1 kHz', input: noiseOf(1, R), params: { cutoff: 1000 }, perFrame: { res: (n) => 0.95 + 0.05 * Math.sin((2 * Math.PI * 3000 * n) / R) } },
    { name: '`res` a square 0.5 | 1 at 1 kHz, a full-scale saw, 2 kHz', input: sawOf(110, 1, R), params: { cutoff: 2000 }, perFrame: { res: (n) => (Math.floor(n / 24) % 2 ? 1 : 0.5) } },
    { name: 'the cutoff a 5 kHz sine ±4 octaves around 1 kHz, `res` 1, noise', input: noiseOf(1, R), params: { res: 1 }, perFrame: { cutoff: (n) => 1000 * 2 ** (4 * Math.sin((2 * Math.PI * 5000 * n) / R)) } },
    { name: 'the same, an impulse of 0.01 only', input: impulse(0.01, R), params: { res: 1 }, perFrame: { cutoff: (n) => 1000 * 2 ** (4 * Math.sin((2 * Math.PI * 5000 * n) / R)) } },
    { name: '20 Hz, `res` 1, an impulse of 1, 4 s', input: impulse(1, 4 * R), params: { cutoff: 20, res: 1 } },
    { name: '20 kHz (the knob\'s top), `res` 1, noise', input: noiseOf(1, R), params: { cutoff: 20000, res: 1 } },
    { name: '20 kHz, `res` 1, an impulse of 0.01', input: impulse(0.01, R), params: { cutoff: 20000, res: 1 } },
    { name: '19.8 kHz at 44.1 kHz, `res` 1, noise', input: noise44, sampleRate: at44, params: { cutoff: 19845, res: 1 } },
    { name: 'swept 20 Hz to 20 kHz in 1 s, `res` 1, an impulse of 0.01', input: impulse(0.01, R), params: { res: 1 }, perFrame: { cutoff: (n) => 20 * 1000 ** (n / R) } },
    { name: 'stepped 100 | 8000 Hz every 5 ms, `res` 1, an impulse of 0.01', input: impulse(0.01, R), params: { res: 1 }, perFrame: { cutoff: (n) => (Math.floor(n / 240) % 2 ? 8000 : 100) } },
    { name: '+60 dBFS noise, `res` 1, 1 kHz', input: noiseOf(1000, R), params: { cutoff: 1000, res: 1 } },
    { name: '1e-12 noise, `res` 1, 1 kHz', input: noiseOf(1e-12, R), params: { cutoff: 1000, res: 1 } },
    // The top of the cutoff: 20 kHz tracked up three octaves by the note C7, held at 0.45 of the rate (g = tan(0.45π) ≈ 6.3 at 1×).
    { name: '20 kHz, key tracking 1, the note C7 (held at 21.6 kHz), `res` 1, noise', input: noiseOf(1, R), pitch: 96, params: { cutoff: 20000, keyTrack: 1, res: 1 } },
    { name: 'the same at `high`', input: noiseOf(1, R), quality: 'high', pitch: 96, params: { cutoff: 20000, keyTrack: 1, res: 1 } },
  ]
  return cases.flatMap(({ name, input, sampleRate, quality, pitch, params, perFrame }) => [0, 1, 2].flatMap((mode) => [0, 1].map((slope) => {
    const out = drive({ type: 'filter', frames: input.length, input, sampleRate, quality, pitch, params: { ...params, mode, slope }, perFrame })
    return { name, mode, slope, finite: out.every(Number.isFinite), peak: peakFrom(out) }
  })))
}

/** The top of `res`'s figures, rounded for the README (`QUALITY_FIGURES=1`). */
export const filterTopFigures = () => {
  const r = (value: number, places = 2) => rounded(value, places)
  return {
    series: topSeries().map(({ mode, slope, input, steps, route, routePeak }) => ({ mode, slope, input, peaks: steps.map((s) => r(s.peak, 1)), rms: steps.map((s) => r(s.rms, 1)), route: route.map((v) => r(v, 1)), routePeak: r(routePeak, 1) })),
    sweep12: topSweep(0).map(({ res, peak, rms }) => ({ res, peak: r(peak, 1), rms: r(rms, 1) })),
    sweep24: topSweep(1).map(({ res, peak, rms }) => ({ res, peak: r(peak, 1), rms: r(rms, 1) })),
    intermodulation: topIntermodulation(-18, [0.95, 0.96, 0.97, 0.98, 0.99, 0.995, 0.999, 1]).map((row) => ({ res: row.res, dbc: r(row.dbc, 1), p357: r(row.product357, 1), p606: r(row.product606, 1), tone: r(row.tone, 2) })),
    intermodulationQuiet: topIntermodulation(-30, [0.96, 0.97, 0.98, 0.99, 1]).map((row) => ({ res: row.res, dbc: r(row.dbc, 1) })),
    onset: [110, 440].map((hz) => {
      const o = topOnset(hz)
      return { hz, cents: o.cents.map((c) => Number(c.toExponential(2))), cycles: r(o.cycles, 1), settledDbfs: r(o.settledDbfs) }
    }),
    whistle: (() => {
      const w = topWhistle()
      return { cents: Number(w.cents.toExponential(2)), levelDbfs: r(w.levelDbfs), thirdDbc: r(w.thirdDbc, 1) }
    })(),
    ringAfterHit: r(topRingAfterHit()),
    bandpass: topBandpass().map(({ res, atCutoff, twoOctavesAbove }) => ({ res, atCutoff: r(atCutoff), twoOctavesAbove: r(twoOctavesAbove) })),
    route: topRoute().map(({ route, mode, slope, worst, finite }) => ({ route, mode, slope, worst: r(worst), finite })),
    stress: topStress().map(({ name, mode, slope, finite, peak }) => ({ name, mode, slope, finite, peak: r(peak, 1) })),
  }
}
