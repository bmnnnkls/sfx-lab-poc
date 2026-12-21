import { createFft, windowOf } from '../../src/core/spectrum'

/*
 * The measures of the sound's quality, the plan's decision 3 and ADR-0011 rule 4, as a library: what a node's output is
 * made of, read off a rendered signal. Pure functions of a `Float32Array` (or `Float64Array`) and a sample rate; no
 * engine in here, so a test can measure a signal it built itself as easily as one a node rendered (`quality-drive.ts`
 * renders a node).
 *
 * Levels are in dB. A level "against the fundamental" is the component's amplitude over the fundamental's, so 0 dB is as
 * loud as the fundamental and −50 dB is a component a three-hundredth of its amplitude.
 *
 * Every spectral figure reads one window of `FRAMES` (65536) after `settle` frames, through a Blackman-Harris window (its
 * sidelobes are under −92 dB, so a strong harmonic's skirt does not read as an alias). A component's amplitude is the
 * energy of its main lobe (the bins within `LOBE` of its peak), not the height of its peak bin, so a tone between two
 * bins reads the same as one on a bin: a sine of amplitude A reads A to within a few thousandths of a dB at any frequency.
 */

/** The frames a spectral figure reads. */
export const FRAMES = 65536
/** The frames skipped before the window by default: a filter's or an envelope's start-up, and a phase that has not settled. */
export const SETTLE = 8192
/** The bins either side of a peak that make up its main lobe (the Blackman-Harris window's first null is four bins out). */
const LOBE = 4
/** The bins either side of a harmonic that the aliasing figure does not read: its lobe, and a bin of its skirt. */
const GUARD = LOBE + 1

/** The band the aliasing figure's headline reads: what is heard (decision 3). */
export const BAND_LOW_HZ = 20
export const BAND_HIGH_HZ = 16000

const dbOf = (amplitude: number): number => 20 * Math.log10(amplitude + 1e-30)

/** The ratio of two frequencies in cents: positive when `hz` is above `reference`. */
export const centsBetween = (hz: number, reference: number): number => 1200 * Math.log2(hz / reference)

/** The note number (MIDI, fractional) of `hz`: the oscillator's `pitch`. */
export const noteOf = (hz: number): number => 69 + 12 * Math.log2(hz / 440)

/** The frequency of the note number `note`. */
export const hzOf = (note: number): number => 440 * 2 ** ((note - 69) / 12)

// ---------------------------------------------------------------------------------------------------------------------------------
// The spectrum

interface Spectrum {
  /** |X|² of each bin, 0 Hz to the Nyquist frequency. */
  readonly power: Float64Array
  readonly binHz: number
  readonly size: number
  /** A sine of amplitude A has a main lobe of energy `A² · lobeScale / 4`: the amplitude is `2 · sqrt(energy / lobeScale)`. */
  readonly lobeScale: number
}

const spectrumOf = (signal: ArrayLike<number>, sampleRate: number, from: number, size: number): Spectrum => {
  if (from < 0 || from + size > signal.length) throw new Error(`a window of ${size} frames from ${from} does not fit a signal of ${signal.length}`)
  const window = windowOf('blackman-harris', size)
  const windowed = new Float64Array(size)
  let squares = 0
  for (let n = 0; n < size; n++) {
    windowed[n] = (signal[from + n] as number) * (window[n] as number)
    squares += (window[n] as number) ** 2
  }
  const fft = createFft(size)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  fft.forward(windowed, re, im)
  const power = new Float64Array(fft.bins)
  for (let k = 0; k < fft.bins; k++) power[k] = (re[k] as number) ** 2 + (im[k] as number) ** 2
  return { power, binHz: sampleRate / size, size, lobeScale: size * squares }
}

/** The amplitude whose main lobe has `energy`. */
const amplitudeOf = (spectrum: Spectrum, energy: number): number => 2 * Math.sqrt(energy / spectrum.lobeScale)

/** The energy of the bins `centre ± LOBE`, those `counted` (when given) only. */
const lobeEnergy = (spectrum: Spectrum, centre: number, counted?: Uint8Array): number => {
  let energy = 0
  for (let k = Math.max(0, centre - LOBE); k <= Math.min(spectrum.power.length - 1, centre + LOBE); k++) if (counted === undefined || counted[k] === 1) energy += spectrum.power[k] as number
  return energy
}

/** The amplitude of the component nearest `hz`: the lobe of the bin within two of it that holds the most. */
const componentAt = (spectrum: Spectrum, hz: number): number => {
  const bin = Math.round(hz / spectrum.binHz)
  let best = 0
  for (let k = Math.max(0, bin - 2); k <= Math.min(spectrum.power.length - 1, bin + 2); k++) best = Math.max(best, lobeEnergy(spectrum, k))
  return amplitudeOf(spectrum, best)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Aliasing

export interface AliasingOptions {
  /** Frames to skip before the window. */
  readonly settle?: number
  /** The window's size in frames, a power of two. */
  readonly size?: number
}

export interface Aliasing {
  /** The strongest component off the harmonic grid between 20 Hz and 16 kHz, against the fundamental, in dB. */
  readonly inBand: number
  /** Where it is, in Hz. */
  readonly inBandHz: number
  /** The strongest component off the grid over the whole band, to the Nyquist frequency, in dB: written down, not held to a floor. */
  readonly wholeBand: number
  readonly wholeBandHz: number
  /**
   * The share of the 20 Hz–16 kHz band the figure looked at, 0 to 1: the rest lies within the guard of a harmonic and was not read. A figure over a low fundamental reads a fraction of the band, and a clean figure then means little.
   */
  readonly coverage: number
  /**
   * What the figure cannot see: the level, against the fundamental, of the loudest fold of an ideal 1/k series (a naive saw's
   * harmonics, k from 2 to 2000, folded into 0 to the Nyquist frequency through every reflection) that lands within the guard of a
   * harmonic of the fundamental, where it hides under the wave's own. −Infinity when no fold does. A pulse at 2000 Hz at 48 kHz
   * (24 frames a cycle) has every fold on the grid: this reads −22.3 dB there (harmonic 13 folding onto harmonic 11) while `inBand` reads the floor.
   */
  readonly hidden: number
}

/**
 * The aliasing figure: a window of 65536 frames after the settle, the strongest component that is not within a lobe and a
 * bin of a harmonic of `fundamental` (nor within a lobe of 0 Hz), against the fundamental. An energy at a harmonic is the
 * wave's own; one anywhere else is a fold, a click or noise.
 *
 * **What it does not see.** (1) What lands on the grid: a pulse at 2000 Hz at 48 kHz folds onto the harmonics exactly and reads
 * clean here; `hidden` says how loud the ideal series' hidden folds would be. (2) What lies within five bins of a harmonic (3.7 Hz
 * at 65536 frames, more at a shorter window): an alias 3 bins off a harmonic at −60 dB reads about −82, 5 bins off −62.1, 6 bins −60.2,
 * and from 7 bins it reads right (−60.0). (3) A low fundamental: the guard covers a larger share of the band (`coverage`).
 */
export const aliasing = (signal: ArrayLike<number>, sampleRate: number, fundamental: number, options: AliasingOptions = {}): Aliasing => {
  const { settle = SETTLE, size = FRAMES } = options
  return aliasingOf(spectrumOf(signal, sampleRate, settle, size), fundamental, sampleRate)
}

/** Whether `hz` is within the guard of a harmonic of `fundamental`. */
const onGrid = (hz: number, fundamental: number, binHz: number): boolean => {
  const harmonic = Math.round(hz / fundamental)
  return Math.abs(hz - harmonic * fundamental) <= GUARD * binHz
}

const aliasingOf = (spectrum: Spectrum, fundamental: number, sampleRate: number): Aliasing => {
  const { power, binHz } = spectrum
  const reference = componentAt(spectrum, fundamental)
  // The bins that count: those off the grid by more than a guard.
  const counted = new Uint8Array(power.length)
  let bandBins = 0
  let bandCounted = 0
  for (let k = 0; k < power.length; k++) {
    const hz = k * binHz
    counted[k] = onGrid(hz, fundamental, binHz) ? 0 : 1
    if (hz >= BAND_LOW_HZ && hz <= BAND_HIGH_HZ) {
      bandBins++
      bandCounted += counted[k] as number
    }
  }
  let inBand = 0
  let inBandBin = 0
  let whole = 0
  let wholeBin = 0
  for (let k = 0; k < power.length; k++) {
    if (counted[k] !== 1) continue
    const energy = lobeEnergy(spectrum, k, counted)
    if (energy > whole) {
      whole = energy
      wholeBin = k
    }
    const hz = k * binHz
    if (hz >= BAND_LOW_HZ && hz <= BAND_HIGH_HZ && energy > inBand) {
      inBand = energy
      inBandBin = k
    }
  }
  // The loudest fold of an ideal 1/k series that the grid hides.
  let hidden = -Infinity
  for (let k = 2; k <= 2000; k++) {
    const frequency = k * fundamental
    if (frequency <= sampleRate / 2) continue
    const wrapped = frequency % sampleRate
    const folded = wrapped > sampleRate / 2 ? sampleRate - wrapped : wrapped
    if (onGrid(folded, fundamental, binHz)) hidden = Math.max(hidden, -20 * Math.log10(k))
  }
  return {
    inBand: dbOf(amplitudeOf(spectrum, inBand) / reference),
    inBandHz: inBandBin * binHz,
    wholeBand: dbOf(amplitudeOf(spectrum, whole) / reference),
    wholeBandHz: wholeBin * binHz,
    coverage: bandBins === 0 ? 0 : bandCounted / bandBins,
    hidden,
  }
}

export interface SweepAliasing {
  /** The worst (highest) in-band figure of any window, in dB against the fundamental. */
  readonly worstInBand: number
  /** The first frame of the window it came from, and the share of the band that window looked at. */
  readonly worstFrame: number
  readonly worstCoverage: number
  readonly worstWholeBand: number
  /**
   * The loudest `hidden` of any window, in dB against the fundamental (−Infinity when no window hides a fold): what the figure
   * cannot see because a fold of the 1/k series lands within the guard of a harmonic. It depends on the window's size (the
   * guard is five bins), so a shorter window can hide a fold the default one reads; each window's own is in `windows`.
   */
  readonly worstHidden: number
  /** Every window's figures, in order, each with its own `hidden`. */
  readonly windows: readonly (Aliasing & { readonly frame: number })[]
}

export interface SweepOptions {
  /**
   * The window, a power of two. Default 65536, the size `aliasing` reads: at 16384 the guard is 14.6 Hz wide, and a pulse at
   * 2000.5 Hz folds to 15 992 Hz, 12 Hz from its 8th harmonic, where a shorter window does not read it (about 10 dB optimistic
   * under a width sweep).
   */
  readonly size?: number
  /** Frames from one window's start to the next's. Default half the window. */
  readonly hop?: number
  /** The first window's start. */
  readonly from?: number
  /** Where the last window ends at the latest. Default the signal's length. */
  readonly to?: number
}

/**
 * The worst window of a signal whose fundamental holds still while something else moves (a pulse's width, a sync ratio's resets):
 * the signal cut into windows, each read as `aliasing` reads one, against `fundamental` (Hz), and the worst of them taken. A pitch
 * sweep is not measured by it: a moving fundamental smears each alias of order k over k times what it moves in a window, past
 * the lobe the figure reads, and the figure reads low. Look at `worstHidden` beside the figure: a fold within a harmonic's guard is
 * not in it.
 */
export const aliasingUnderSweep = (signal: ArrayLike<number>, sampleRate: number, fundamental: number, options: SweepOptions = {}): SweepAliasing => {
  const { size = FRAMES, hop = size / 2, from = 0, to = signal.length } = options
  const windows: (Aliasing & { readonly frame: number })[] = []
  for (let frame = from; frame + size <= to; frame += hop) windows.push({ ...aliasingOf(spectrumOf(signal, sampleRate, frame, size), fundamental, sampleRate), frame })
  if (windows.length === 0) throw new Error('no window fits the signal')
  const worst = windows.reduce((most, window) => (window.inBand > most.inBand ? window : most))
  return {
    worstInBand: worst.inBand,
    worstFrame: worst.frame,
    worstCoverage: worst.coverage,
    worstWholeBand: Math.max(...windows.map((window) => window.wholeBand)),
    worstHidden: Math.max(...windows.map((window) => window.hidden)),
    windows,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Harmonics

/** The harmonics of a saw of peak 1 (`2φ − 1`, or its mirror): 2/(πk). */
export const sawIdeal = (k: number): number => 2 / (Math.PI * k)
/** The harmonics of a square of peak 1: 4/(πk) for odd k, none for even. */
export const squareIdeal = (k: number): number => (k % 2 === 1 ? 4 / (Math.PI * k) : 0)
/** The harmonics of a triangle of peak 1: 8/(π²k²) for odd k, none for even. */
export const triangleIdeal = (k: number): number => (k % 2 === 1 ? 8 / (Math.PI * Math.PI * k * k) : 0)

export interface Harmonic {
  readonly k: number
  readonly hz: number
  /** The harmonic's amplitude, in dBFS (a sine of amplitude 1 is 0). */
  readonly dbfs: number
  /** Against the ideal wave's amplitude for this k, in dB; `NaN` where the ideal has none (a square's even harmonics). */
  readonly against: number
  /** Against the fundamental's amplitude, in dB: what an even harmonic of a square is, where `against` has no ideal to read it by. */
  readonly relative: number
}

export interface HarmonicOptions {
  readonly settle?: number
  readonly size?: number
  readonly maxHz?: number
  /**
   * Fit the fundamental and take it from the signal before the harmonics are read (the default). Without it, a harmonic 20 to 40
   * bins from a loud fundamental sits on the Blackman-Harris window's far sidelobes, about −110 dB, and a quiet harmonic under
   * that reads as the sidelobe. The fundamental's own level is read before it is taken away.
   */
  readonly removeFundamental?: boolean
}

/**
 * The level of each harmonic of `fundamental` below `maxHz` (default the Nyquist frequency) against the ideal wave's: `ideal(k)`
 * is the amplitude it should have (`sawIdeal`, `squareIdeal`, `triangleIdeal`, or 1/k for a shape only).
 */
export const harmonicLevels = (signal: ArrayLike<number>, sampleRate: number, fundamental: number, ideal: (k: number) => number, options: HarmonicOptions = {}): Harmonic[] => {
  const { settle = SETTLE, size = FRAMES, maxHz = sampleRate / 2, removeFundamental = true } = options
  const spectrum = spectrumOf(signal, sampleRate, settle, size)
  const own = componentAt(spectrum, fundamental)
  let residual = spectrum
  if (removeFundamental) {
    if (fundamental < (8 * sampleRate) / size) throw new Error(`a fundamental of ${fundamental} Hz is under 8 bins of a window of ${size} frames: use a window of at least ${2 ** Math.ceil(Math.log2((8 * sampleRate) / fundamental))} frames, or removeFundamental: false`)
    const fit = fitTone(signal, sampleRate, settle, size, fundamental)
    const rest = new Float64Array(size)
    for (let n = 0; n < size; n++) {
      const t = n - (size - 1) / 2
      rest[n] = (signal[settle + n] as number) - fit.cos * Math.cos(fit.w * t) - fit.sin * Math.sin(fit.w * t) - fit.constant
    }
    residual = spectrumOf(rest, sampleRate, 0, size)
  }
  const levels: Harmonic[] = []
  for (let k = 1; k * fundamental < Math.min(maxHz, sampleRate / 2 - 5 * spectrum.binHz); k++) {
    const amplitude = k === 1 ? own : componentAt(residual, k * fundamental)
    const wanted = ideal(k)
    levels.push({ k, hz: k * fundamental, dbfs: dbOf(amplitude), against: wanted === 0 ? NaN : dbOf(amplitude / wanted), relative: dbOf(amplitude / own) })
  }
  return levels
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Frequency

interface Tone {
  /** Radians a frame. */
  readonly w: number
  /** The fit `cos · cos(w t) + sin · sin(w t) + constant`, with t = n − (size − 1) / 2 for frame n of the window. */
  readonly cos: number
  readonly sin: number
  readonly constant: number
}

/**
 * The tone nearest `hint` (default the strongest component): the Blackman-Harris spectrum's peak bin finds it, then a least-squares
 * fit of a sinusoid and a constant, weighted by the same window, is searched for the frequency that explains the most of the
 * signal (a golden-section search over three bins).
 */
const fitTone = (signal: ArrayLike<number>, sampleRate: number, settle: number, size: number, hint?: number): Tone => {
  const spectrum = spectrumOf(signal, sampleRate, settle, size)
  let peak = 1
  if (hint === undefined) {
    for (let k = 2; k < spectrum.power.length - 1; k++) if ((spectrum.power[k] as number) > (spectrum.power[peak] as number)) peak = k
  } else {
    peak = Math.round(hint / spectrum.binHz)
    for (let k = Math.max(1, peak - 2); k <= Math.min(spectrum.power.length - 2, peak + 2); k++) if ((spectrum.power[k] as number) > (spectrum.power[peak] as number)) peak = k
  }
  const window = windowOf('blackman-harris', size)
  const weighted = new Float64Array(size)
  for (let n = 0; n < size; n++) weighted[n] = (signal[settle + n] as number) * (window[n] as number)
  const centre = (size - 1) / 2

  // The fit at angular frequency `w` (radians a frame): the basis cos, sin, 1, weighted by `window`; its coefficients and the
  // energy it explains, bᵀ M⁻¹ b.
  const fitAt = (w: number): { explained: number; z: number[] } => {
    let cc = 0
    let ss = 0
    let cs = 0
    let c1 = 0
    let s1 = 0
    let w1 = 0
    let xc = 0
    let xs = 0
    let x1 = 0
    for (let n = 0; n < size; n++) {
      const t = n - centre
      const c = Math.cos(w * t)
      const s = Math.sin(w * t)
      const weight = window[n] as number
      const x = weighted[n] as number
      cc += weight * c * c
      ss += weight * s * s
      cs += weight * c * s
      c1 += weight * c
      s1 += weight * s
      w1 += weight
      xc += x * c
      xs += x * s
      x1 += x
    }
    // Solve M y = b by Gaussian elimination (3×3, symmetric positive definite).
    const a = [
      [cc, cs, c1, xc],
      [cs, ss, s1, xs],
      [c1, s1, w1, x1],
    ]
    for (let i = 0; i < 3; i++) {
      const pivot = (a[i] as number[])[i] as number
      for (let j = i + 1; j < 3; j++) {
        const f = ((a[j] as number[])[i] as number) / pivot
        for (let l = i; l < 4; l++) (a[j] as number[])[l] = ((a[j] as number[])[l] as number) - f * ((a[i] as number[])[l] as number)
      }
    }
    const z = [0, 0, 0]
    for (let i = 2; i >= 0; i--) {
      let sum = (a[i] as number[])[3] as number
      for (let j = i + 1; j < 3; j++) sum -= ((a[i] as number[])[j] as number) * (z[j] as number)
      z[i] = sum / ((a[i] as number[])[i] as number)
    }
    return { explained: xc * (z[0] as number) + xs * (z[1] as number) + x1 * (z[2] as number), z }
  }

  // Golden-section search for the frequency of most explained energy, within a bin and a half of the peak bin.
  const perBin = (2 * Math.PI) / size
  let low = (peak - 1.5) * perBin
  let high = (peak + 1.5) * perBin
  const phi = (Math.sqrt(5) - 1) / 2
  let x1 = high - phi * (high - low)
  let x2 = low + phi * (high - low)
  let f1 = fitAt(x1).explained
  let f2 = fitAt(x2).explained
  for (let i = 0; i < 60; i++) {
    if (f1 < f2) {
      low = x1
      x1 = x2
      f1 = f2
      x2 = low + phi * (high - low)
      f2 = fitAt(x2).explained
    } else {
      high = x2
      x2 = x1
      f2 = f1
      x1 = high - phi * (high - low)
      f1 = fitAt(x1).explained
    }
  }
  const w = (low + high) / 2
  const { z } = fitAt(w)
  return { w, cos: z[0] as number, sin: z[1] as number, constant: z[2] as number }
}

/**
 * The frequency of the tone in the signal, in Hz: `fitTone`'s. The fit has no leakage from the tone's own negative frequency,
 * which a peak read off the spectrum has and which moves a low tone by cents; on a clean tone it lands within a thousandth of a
 * cent (measured, `quality.test.ts`). `hint` (Hz) says where to look; the strongest component is taken without it.
 */
export const frequencyOf = (signal: ArrayLike<number>, sampleRate: number, options: { readonly settle?: number; readonly size?: number; readonly hint?: number } = {}): number => {
  const { settle = SETTLE, size = FRAMES, hint } = options
  return (fitTone(signal, sampleRate, settle, size, hint).w / (2 * Math.PI)) * sampleRate
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Level at a frequency (the zipper test's Goertzel)

/** The level of `frequency` in the signal, in dBFS of a sine's amplitude: a Hann-windowed Goertzel over the whole signal. */
export const levelAt = (signal: ArrayLike<number>, sampleRate: number, frequency: number): number => {
  const w = (2 * Math.PI * frequency) / sampleRate
  let re = 0
  let im = 0
  let sum = 0
  for (let n = 0; n < signal.length; n++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (signal.length - 1))
    re += (signal[n] as number) * window * Math.cos(w * n)
    im -= (signal[n] as number) * window * Math.sin(w * n)
    sum += window
  }
  return 20 * Math.log10((2 * Math.hypot(re, im)) / sum + 1e-30)
}

/**
 * Levels at every multiple of `spacing` Hz up to the Nyquist frequency (k = 1 to `count`), each the loudest within 1 Hz of it
 * in steps of 0.125 Hz: Goertzel's recurrence over the Hann-windowed signal, worked out once. The lines a block rate leaves
 * (the zipper test: spacing 375 Hz, 63 multiples).
 */
export const levelsAtMultiples = (signal: ArrayLike<number>, sampleRate: number, spacing: number, count: number): number[] => {
  const windowed = new Float64Array(signal.length)
  let sum = 0
  for (let n = 0; n < signal.length; n++) {
    const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / (signal.length - 1))
    windowed[n] = (signal[n] as number) * window
    sum += window
  }
  const at = (frequency: number): number => {
    const w = (2 * Math.PI * frequency) / sampleRate
    const c = 2 * Math.cos(w)
    let s1 = 0
    let s2 = 0
    for (let n = 0; n < windowed.length; n++) {
      const s0 = (windowed[n] as number) + c * s1 - s2
      s2 = s1
      s1 = s0
    }
    return 20 * Math.log10((2 * Math.hypot(s1 - s2 * Math.cos(w), s2 * Math.sin(w))) / sum + 1e-30)
  }
  return Array.from({ length: count }, (_, index) => {
    let loudest = -Infinity
    for (let d = -1; d <= 1; d += 0.125) loudest = Math.max(loudest, at(spacing * (index + 1) + d))
    return loudest
  })
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Energy in a band over a span (a moving delay's crackle)

/**
 * The energy of the signal above `fromHz` over the frames `[from, to)`, in dBFS of a sine's power (a full-scale sine wholly in the
 * band reads 0 dB, one at half the amplitude −6): the mean of Blackman-Harris windows of `size` frames every half window, each the
 * sum of its bins from `fromHz` to the Nyquist frequency. What a delay read at whole frames while its length moves adds to a low
 * tone (each jump of a frame a click, the clicks at the rate the length moves by a frame), against the same render held still.
 */
export const energyAboveDb = (signal: ArrayLike<number>, sampleRate: number, fromHz: number, from: number, to: number, size = 1024): number => {
  const window = windowOf('blackman-harris', size)
  let squares = 0
  for (let n = 0; n < size; n++) squares += (window[n] as number) ** 2
  const fft = createFft(size)
  const windowed = new Float64Array(size)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  const first = Math.ceil((fromHz * size) / sampleRate)
  let total = 0
  let windows = 0
  for (let at = from; at + size <= to; at += size / 2) {
    for (let n = 0; n < size; n++) windowed[n] = (signal[at + n] as number) * (window[n] as number)
    fft.forward(windowed, re, im)
    for (let k = first; k < fft.bins; k++) total += (re[k] as number) ** 2 + (im[k] as number) ** 2
    windows++
  }
  if (windows === 0) throw new Error(`no window of ${size} frames fits [${from}, ${to})`)
  // A sine of amplitude A puts A² · size · squares / 4 into its lobe (`lobeScale`): a window's sum times 4 / (size · squares) is A².
  return 10 * Math.log10((4 * total) / (windows * size * squares) + 1e-30)
}
