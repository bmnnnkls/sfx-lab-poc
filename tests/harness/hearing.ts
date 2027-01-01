import { type WindowKind, createFft, windowOf } from '../../src/core/spectrum'
import { type Channels, alignBy, bandRanges, findLag } from './golden'
import { type Aliasing, aliasing, frequencyOf } from './quality'

/*
 * Measures of what a listener would hear in a render, as a library: loudness, an audibility model for the difference between two
 * renders, a click detector, a description of how two renders differ, and a file's health. Pure functions of `Float32Array`
 * channels and a sample rate, as `quality.ts` is; they allocate freely (test tools, not engine code). They answer a listening
 * check by measurement as far as measurement goes; each section says what it cannot see.
 *
 * Levels. dBFS of an amplitude unless said otherwise: a sine of amplitude 1 is 0 dBFS, and a spectral level of a band is the
 * amplitude of a sine with the band's power (`quality.ts`'s `energyAboveDb` convention). RMS levels are 20·log10(RMS), as
 * `compare-render-sets.ts` prints them (a full-scale sine reads −3.01).
 *
 * **Loudness** is ITU-R BS.1770-4: the K-weighting at the file's rate (the standard's two stages, worked out from their analogue
 * prototypes so they hold at any rate, and equal to the standard's 48 kHz coefficients), the mean square over 400 ms blocks every
 * 100 ms, the absolute gate at −70 LKFS and the relative gate 10 LU under the mean of the blocks the first passes. Every channel
 * weighs 1 (left, right, centre, or a mono file's one channel): a mono file reads 3 dB under the same signal on both sides of a
 * stereo one. The loudest 400 ms window (the momentary loudness, EBU Tech 3341) is read at every frame, not every 100 ms. The true
 * peak is 4× oversampled through a Kaiser-windowed sinc, not the standard's 48-tap filter (its accuracy is the same order: a sine
 * at a quarter of the rate between two samples reads within 0.05 dB).
 *
 * **The audibility model** is the noise-to-mask ratio of the basic model of ITU-R BS.1387 (PEAQ), simplified. For each frame it
 * asks, band by band, whether the difference between a reference and a test is under the masking threshold the reference sets.
 * What it does, step by step:
 *   1. Frames of 2048 frames (42.7 ms at 48 kHz), Hann window, hop 1024, the first centred on frame 0. The test is first lined up
 *      on the reference by cross-correlation within 128 frames (`findLag`), and the shorter padded with silence.
 *   2. Levels in dB SPL by one assumption: a full-scale sine plays at `PLAYBACK_DB_SPL` (100 dB SPL). That is about 8 dB louder than
 *      BS.1387's own 92 dB, and puts −20 dBFS RMS noise near 83 dB SPL, the reference level of a film mixing room: louder than a
 *      listening session usually is, so a quiet difference rises above the threshold of hearing sooner. Only an NMR set by the
 *      threshold in quiet falls with a quieter playback (by as much); where the signal sets the mask, a quieter playback steepens
 *      the upward spread and the NMR rises a little (row 3 of the second listening check: 3.8, 4.4 and 4.3 dB at 100, 90 and 85
 *      dB SPL). So the level is no safe side either way.
 *   3. The outer and middle ear: each bin weighted by BS.1387's W(f).
 *   4. Bands of a quarter of a Bark (Schroeder's scale, z = 7·asinh(f/650), as BS.1387 has it) from 40 Hz to 18 kHz: about 110.
 *      BS.1387 starts at 80 Hz; this starts lower so a kick's body is read, coarsely (at 40 to 80 Hz a band holds one bin).
 *   5. The noise, as BS.1387 reads it: per bin (|R| − |T|)², the difference of the two magnitude spectra, so a change of phase
 *      alone is not a difference. A shift of the test by a fraction of a frame (a sample, two) leaves the magnitudes and reads as
 *      nothing; a shift of whole frames is taken out by step 1. The difference *signal*, R − T, would read a one-sample delay of a
 *      1 kHz tone as noise 17.6 dB under the tone, which a tonal mask calls audible though no one hears it.
 *   6. The mask. Each band of the reference is a masker whose offset depends on how tonal it is: Johnston's (1988) tone masking
 *      noise, 14.5 + z dB, and noise masking noise, 5.5 dB, mixed by a tonality from 0 to 1. The tonality is that of ISO 11172-3's
 *      psychoacoustic model 2: each bin's unpredictability c from the two frames before (the magnitude and phase extrapolated in a
 *      straight line), energy-weighted over the band, t = −0.299 − 0.43·ln c, clamped to [0, 1]. A steady tone is predictable
 *      (t = 1); noise and a note's start are not (t near 0, more masking). The maskers spread across the bands by BS.1387's
 *      spreading function: 27 dB a Bark downwards, 24 + 230/f − 0.2·L dB a Bark upwards (L the masker's level in dB SPL, taken at
 *      100 at most so the slope stays above 4 dB a Bark). The threshold in quiet is added: BS.1387's internal noise, which with W(f)
 *      is its threshold of hearing, less 6 dB because a band is a quarter of a critical band (a noise filling a critical band is at
 *      threshold when its four quarters together are; a tone, all in one band, then reads audible up to 6 dB under its threshold).
 *   7. The noise-to-mask ratio, per band and frame, in dB. Above 0 dB the model calls the difference audible.
 * Which way the NMR errs as a whole: towards "the same" for a level change of a noise-like or short part (|R| − |T| under a
 * noise-like masker's 5.5 dB offset puts the mask within about 2 dB of the signal: hats 3 dB quieter in a pad read −6.8 dB), for a
 * small detune of a steady tone, and for anything between two channels, which it does not read. `alike`, below, adds readings
 * for those; the NMR alone must not be taken for "the same".
 * What is simplified, against BS.1387's basic model, and which way each errs:
 *   * No time spreading: no forward masking (the ear hides a quiet sound for 50 to 200 ms after a loud one ends) and no
 *     backward masking. A click right after a loud sound, or noise just after a tone stops, reads more audible than it is.
 *   * The spread maskers add as powers. BS.1387 adds them with an exponent of 0.4, which gives more masking where several overlap.
 *     Here less: towards "audible".
 *   * No normalisation of the spreading, no level adaptation or modulation patterns, no other model output variable, no neural
 *     network and no ODG: only the noise-to-mask ratio, its worst value, where it is and how long it stays above 0 dB.
 *   * Frames of 42.7 ms: a click is smeared over its frame, and a frame holding a click and the loud note after it masks the click
 *     with the note. A click is the click detector's to find; the model says whether the frame it sits in differs audibly.
 *   * The masker's offset is the masker band's own tonality, as model 2 has it; Johnston's offsets are from listening tests of coding
 *     noise and are good to a few dB, which is why a verdict within 3 dB of 0 is left open by the scripts that use it.
 *   * Magnitude differences under a tone read half the power of an uncorrelated noise there (|R + N| − |R| is N's part in line with
 *     R): noise under a loud tone reads about 3 dB low. Where the reference is silent the noise reads in full.
 *   * Nothing under 40 Hz or over 18 kHz is read.
 *   * The whole-file reading is a magnitude comparison bin by bin: in a mix whose parts start at slightly different times in the
 *     two files, or in random grains that moved, the bins disagree although the mix as a whole may sound the same. It over-reads
 *     there, and a verdict from it on such a render needs the render's nature beside it.
 *   * With white noise as the reference, the mask above 8 kHz is close to the threshold in quiet at 100 dB SPL, and a difference
 *     there reads up to about 4 dB higher than a listener would likely find it (the tests record the case).
 * **One part of a file against the rest** (`partAudibility`, and `offHarmonicAudibility` for what lies off a tone's harmonics)
 * reads a single file: a predicate on the bins splits each frame into the masker (the rest) and the noise (the part), and the
 * same steps 2 to 7 follow. Frames of 4096 frames, a Blackman-Harris window (its sidelobes 92 dB down, so a tone's own skirt does
 * not read as the part) and a hop of half a frame; off a tone's harmonics, four bins either side of each harmonic are the tone's. The part is
 * not subtracted from the masker's own frame: it is a part the file has, judged against what else plays at that moment.
 * `partResidual` resynthesises the part alone by weighted overlap-add, for its loudness.
 *
 * **Clicks.** A click is a burst of high-frequency energy that stands out of what is around it. The detector reads the second
 * difference d2[n] = x[n] − 2x[n−1] + x[n−2] (the page's "corner"; a filter that rises 12 dB an octave, so a smooth signal's own is
 * small and a step's or a corner's is large), its energy in windows of 1 ms every 0.5 ms, and calls a window a click when its
 * energy stands `CLICK_PROMINENCE_DB` over the loudest window of the 20 ms around it (10 ms either side, leaving out the 1 ms next
 * to it). Against the loudest window, not the mean, so a periodic wave's own edges (a saw's, every period) do not stand out. A
 * longer burst (5 or 20 ms, `CLICK_BURST_SECONDS`) is read in windows of its own length against those beyond it on both sides.
 * Silence counts as `CLICK_FLOOR_DBFS`, so a click into silence must reach that floor plus the prominence. The signal is taken as
 * silent before frame 0 and after its end, so a file that starts or stops away from 0 clicks there, as it does when played.
 *
 * **Dropouts** (`dropouts`) are read on a pair: a stretch of 0.5 to 10 ms where one file falls 20 dB or more under the other
 * while the two agree on both sides. A dip both files have (a decay, a tremolo, a gap between notes) is not one; a shallower dip
 * is not read.
 *
 * **Description** of a pair meant to differ: per-file loudness, RMS, peak, third-octave levels (`golden.ts`'s bands), the
 * spectral centroid, the level in a band, and against a known fundamental `quality.ts`'s aliasing figure. **Tracks**: RMS, a band's
 * level and a tone's frequency over time. **File health**: non-finite samples, true peak, DC, clicks anywhere, silence, and for
 * stereo the balance and correlation of the two channels.
 */

const dbPower = (power: number): number => (power > 0 ? 10 * Math.log10(power) : -Infinity)
const dbAmplitude = (amplitude: number): number => (amplitude > 0 ? 20 * Math.log10(amplitude) : -Infinity)
const framesOf = (channels: Channels): number => channels.reduce((most, channel) => Math.max(most, channel.length), 0)
const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

// ---------------------------------------------------------------------------------------------------------------------------------
// Loudness (ITU-R BS.1770-4)

export interface Biquad {
  readonly b0: number
  readonly b1: number
  readonly b2: number
  readonly a1: number
  readonly a2: number
}

/**
 * The K-weighting's two stages at `sampleRate`: a high shelf of about +4 dB above 1.5 kHz (the head), then a high-pass at about 38
 * Hz (the revised low-frequency B curve). Worked out from the analogue prototypes the 48 kHz coefficients of BS.1770-4 come from
 * (the constants are those that reproduce the standard's table), so they hold at any rate.
 */
export const kWeighting = (sampleRate: number): readonly [Biquad, Biquad] => {
  const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate)
  const shelfQ = 0.7071752369554196
  const vh = 10 ** (3.999843853973347 / 20)
  const vb = vh ** 0.4996667741545416
  const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK
  const shelf: Biquad = {
    b0: (vh + (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    b1: (2 * (shelfK * shelfK - vh)) / shelfA0,
    b2: (vh - (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
    a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
  }
  const passK = Math.tan((Math.PI * 38.13547087602444) / sampleRate)
  const passQ = 0.5003270373238773
  const passA0 = 1 + passK / passQ + passK * passK
  const highPass: Biquad = { b0: 1, b1: -2, b2: 1, a1: (2 * (passK * passK - 1)) / passA0, a2: (1 - passK / passQ + passK * passK) / passA0 }
  return [shelf, highPass]
}

const filtered = (signal: ArrayLike<number>, stage: Biquad): Float64Array => {
  const out = new Float64Array(signal.length)
  let x1 = 0
  let x2 = 0
  let y1 = 0
  let y2 = 0
  for (let n = 0; n < signal.length; n++) {
    const x = signal[n] as number
    const y = stage.b0 * x + stage.b1 * x1 + stage.b2 * x2 - stage.a1 * y1 - stage.a2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    out[n] = y
  }
  return out
}

/** The 400 ms block of the gating and of the momentary loudness, and the 100 ms step of the gating blocks (75% overlap). */
export const LOUDNESS_BLOCK_SECONDS = 0.4
export const LOUDNESS_STEP_SECONDS = 0.1
/** BS.1770-4's absolute gate: blocks quieter than this are left out (silence and near-silence). */
export const ABSOLUTE_GATE_LKFS = -70
/** BS.1770-4's relative gate: blocks this far under the mean of those the absolute gate kept are left out too. */
export const RELATIVE_GATE_LU = -10
/** The offset of BS.1770's loudness, which makes a 997 Hz sine read its RMS level (the K-weighting adds about 0.69 dB there). */
const LOUDNESS_OFFSET = -0.691

export interface Loudness {
  /** Integrated loudness, both gates, in LKFS (LUFS); −Infinity when no block passes the absolute gate. */
  readonly integrated: number
  /** The loudest 400 ms window, LKFS, and where it starts in seconds. */
  readonly momentaryMax: number
  readonly momentaryMaxSeconds: number
}

/** Loudness of the channels by BS.1770-4 (see the top of the file); every channel weighs 1 unless `weights` says otherwise. */
export const loudness = (channels: Channels, sampleRate: number, weights: readonly number[] = channels.map(() => 1)): Loudness => {
  const frames = framesOf(channels)
  const [shelf, highPass] = kWeighting(sampleRate)
  // Prefix sums of each channel's K-weighted square, weighted: any window's mean square in O(1).
  const sums = new Float64Array(frames + 1)
  channels.forEach((channel, c) => {
    const weighted = filtered(filtered(channel, shelf), highPass)
    const weight = weights[c] ?? 1
    let total = 0
    for (let n = 0; n < frames; n++) {
      const y = n < weighted.length ? (weighted[n] as number) : 0
      total += y * y
      sums[n + 1] = (sums[n + 1] as number) + weight * total
    }
  })
  const block = Math.round(LOUDNESS_BLOCK_SECONDS * sampleRate)
  const step = Math.round(LOUDNESS_STEP_SECONDS * sampleRate)
  const meanSquare = (start: number): number => ((sums[start + block] as number) - (sums[start] as number)) / block
  const lkfs = (z: number): number => LOUDNESS_OFFSET + dbPower(z)
  if (frames < block) return { integrated: -Infinity, momentaryMax: -Infinity, momentaryMaxSeconds: 0 }
  const blocks: number[] = []
  for (let start = 0; start + block <= frames; start += step) blocks.push(meanSquare(start))
  const absolute = blocks.filter((z) => lkfs(z) > ABSOLUTE_GATE_LKFS)
  let integrated = -Infinity
  if (absolute.length > 0) {
    const relative = lkfs(absolute.reduce((total, z) => total + z, 0) / absolute.length) + RELATIVE_GATE_LU
    const kept = absolute.filter((z) => lkfs(z) > relative)
    if (kept.length > 0) integrated = lkfs(kept.reduce((total, z) => total + z, 0) / kept.length)
  }
  let loudest = 0
  let loudestAt = 0
  for (let start = 0; start + block <= frames; start++) {
    const z = meanSquare(start)
    if (z > loudest) {
      loudest = z
      loudestAt = start
    }
  }
  return { integrated, momentaryMax: lkfs(loudest), momentaryMaxSeconds: loudestAt / sampleRate }
}

/** Oversampling of the true peak, and the taps either side of each interpolated point (32 a phase), and the Kaiser window's β. */
const TRUE_PEAK_FACTOR = 4
const TRUE_PEAK_TAPS = 16
const TRUE_PEAK_BETA = 8

const besselI0 = (x: number): number => {
  let sum = 1
  let term = 1
  for (let k = 1; k < 50; k++) {
    term *= (x / (2 * k)) ** 2
    sum += term
    if (term < sum * 1e-17) break
  }
  return sum
}

/** Per phase 1 to 3, the taps on x[n − TAPS + 1 ... n + TAPS] that give the value at n + phase / 4, each phase summing to 1. */
const truePeakTaps = (): Float64Array[] =>
  Array.from({ length: TRUE_PEAK_FACTOR - 1 }, (_, index) => {
    const offset = (index + 1) / TRUE_PEAK_FACTOR
    const taps = new Float64Array(2 * TRUE_PEAK_TAPS)
    let sum = 0
    for (let m = -TRUE_PEAK_TAPS + 1; m <= TRUE_PEAK_TAPS; m++) {
      const t = m - offset
      const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t)
      const u = t / TRUE_PEAK_TAPS
      const kaiser = Math.abs(u) >= 1 ? 0 : besselI0(TRUE_PEAK_BETA * Math.sqrt(1 - u * u)) / besselI0(TRUE_PEAK_BETA)
      taps[m + TRUE_PEAK_TAPS - 1] = sinc * kaiser
      sum += sinc * kaiser
    }
    for (let i = 0; i < taps.length; i++) taps[i] = (taps[i] as number) / sum
    return taps
  })

/** The true peak of the channels, in dBTP: the largest magnitude of the signal 4× oversampled (silence read beyond its ends). */
export const truePeakDb = (channels: Channels): number => {
  const phases = truePeakTaps()
  let peak = 0
  for (const channel of channels) {
    const n = channel.length
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(channel[i] as number))
    for (let i = -1; i < n; i++) {
      for (const taps of phases) {
        let y = 0
        for (let m = -TRUE_PEAK_TAPS + 1; m <= TRUE_PEAK_TAPS; m++) {
          const at = i + m
          if (at >= 0 && at < n) y += (channel[at] as number) * (taps[m + TRUE_PEAK_TAPS - 1] as number)
        }
        peak = Math.max(peak, Math.abs(y))
      }
    }
  }
  return dbAmplitude(peak)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The audibility model (the simplified noise-to-mask ratio of BS.1387's basic model; see the top of the file)

/** dB SPL of a full-scale sine: the one assumption about the listening (see the top of the file for why so loud). */
export const PLAYBACK_DB_SPL = 100
/** The model's frame at 48 kHz (scaled to the nearest power of two at another rate), and its hop, half a frame. */
const MODEL_FRAME_AT_48K = 2048
/** The band the model reads. */
export const MODEL_LOW_HZ = 40
export const MODEL_HIGH_HZ = 18000
/** The width of a band, in Bark. */
const BAND_BARK = 0.25
/** BS.1387's spreading towards lower bands, dB a Bark. */
const LOWER_SLOPE_DB_PER_BARK = 27
/** The highest masker level the upward slope is worked out at, so it stays above 4 dB a Bark. */
const SLOPE_LEVEL_MAX_DB = 100
/** Johnston's offsets: a noise-like masker masks noise this far under it; a tonal one 14.5 + z dB. */
const NOISE_MASKER_OFFSET_DB = 5.5
const tonalMaskerOffsetDb = (bark: number): number => 14.5 + bark
/** The threshold in quiet's share of a band: a quarter of a critical band. */
const QUIET_SHARE_DB = 10 * Math.log10(BAND_BARK)
/**
 * The reading off the harmonics reads frames twice as long (85 ms at 48 kHz, so a low tone's harmonics are 20 bins apart at 233 Hz)
 * through a Blackman-Harris window, whose sidelobes (under −92 dB) a tone's own leakage cannot pass for noise; a bin within its main
 * lobe (four bins) of a harmonic is the tone's own. Under Hann's −31 to −41 dB sidelobes a tone at 233 Hz read its own skirt below
 * it as audible noise (the lower slope is steep and the bands are narrow there).
 */
const HARMONIC_FRAME_FACTOR = 2
const HARMONIC_GUARD_BINS = 4

export const barkOf = (hz: number): number => 7 * Math.asinh(hz / 650)
export const hzOfBark = (bark: number): number => 650 * Math.sinh(bark / 7)
/** BS.1387's outer and middle ear, dB. */
const earWeightDb = (hz: number): number => {
  const f = hz / 1000
  return -0.6 * 3.64 * f ** -0.8 + 6.5 * Math.exp(-0.6 * (f - 3.3) ** 2) - 1e-3 * f ** 3.6
}
/** BS.1387's internal noise, dB: with `earWeightDb` its threshold of hearing (a tone at threshold, weighted, reads this). */
const internalNoiseDb = (hz: number): number => 0.4 * 3.64 * (hz / 1000) ** -0.8

/** The threshold of hearing of a steady tone at `hz`, dB SPL: BS.1387's, the internal noise less the outer and middle ear (3.4 at 1 kHz). */
export const thresholdInQuietDbSpl = (hz: number): number => internalNoiseDb(hz) - earWeightDb(hz)
/**
 * The lowest threshold of hearing in a band, dB SPL, read every 10 Hz: a level in the band under it at the playback level is not
 * heard whatever its spectrum (all of it as one tone at the band's most sensitive frequency would not be).
 */
export const quietestInBandDbSpl = (lowHz: number, highHz: number): number => {
  let least = Infinity
  for (let hz = Math.max(20, lowHz); hz <= Math.min(20000, highHz); hz += 10) least = Math.min(least, thresholdInQuietDbSpl(hz))
  return least
}

/** The model's frame at a rate: about 42.7 ms, a power of two. */
export const modelFrame = (sampleRate: number): number => 2 ** Math.round(Math.log2((MODEL_FRAME_AT_48K * sampleRate) / 48000))

interface Layout {
  readonly size: number
  readonly hop: number
  readonly window: Float64Array
  readonly bins: number
  /** The band (index on the quarter-Bark grid) of each bin, −1 outside 40 Hz to 18 kHz. */
  readonly bandOfBin: Int32Array
  /** Each bin's |X|² to weighted power in units of 20 µPa squared. */
  readonly binScale: Float64Array
  readonly bands: number
  readonly centreBark: Float64Array
  readonly centreHz: Float64Array
  readonly hasBins: Uint8Array
  /** The threshold in quiet's share of each band, in the same units. */
  readonly quiet: Float64Array
}

const layoutOf = (sampleRate: number, playbackDbSpl: number, size = modelFrame(sampleRate), kind: WindowKind = 'hann'): Layout => {
  const bins = size / 2 + 1
  const window = windowOf(kind, size)
  let squares = 0
  for (let n = 0; n < size; n++) squares += (window[n] as number) ** 2
  // A sine of amplitude A puts A² · size · squares / 4 into its bins: this scale makes the sum A², then the playback level.
  const toPower = (4 / (size * squares)) * 10 ** (playbackDbSpl / 10)
  const low = barkOf(MODEL_LOW_HZ)
  const high = Math.min(MODEL_HIGH_HZ, sampleRate / 2)
  const bands = Math.ceil((barkOf(high) - low) / BAND_BARK)
  const bandOfBin = new Int32Array(bins).fill(-1)
  const binScale = new Float64Array(bins)
  const hasBins = new Uint8Array(bands)
  for (let k = 1; k < bins; k++) {
    const hz = (k * sampleRate) / size
    if (hz < MODEL_LOW_HZ || hz >= high) continue
    const band = Math.min(bands - 1, Math.floor((barkOf(hz) - low) / BAND_BARK))
    bandOfBin[k] = band
    hasBins[band] = 1
    binScale[k] = toPower * 10 ** (earWeightDb(hz) / 10)
  }
  const centreBark = Float64Array.from({ length: bands }, (_, band) => low + (band + 0.5) * BAND_BARK)
  const centreHz = centreBark.map(hzOfBark)
  const quiet = centreHz.map((hz) => 10 ** ((internalNoiseDb(hz) + QUIET_SHARE_DB) / 10))
  return { size, hop: size / 2, window, bins, bandOfBin, binScale, bands, centreBark, centreHz, hasBins, quiet }
}

/**
 * Fills, for one channel and the frame starting at `start` (which may be negative: silence before frame 0), the reference's
 * spectrum (`re`, `im`, the FFT of the windowed frame) and the noise's power per bin (`noise`, in the same |X|² units).
 */
type FrameFill = (channel: number, start: number, re: Float64Array, im: Float64Array, noise: Float64Array) => void

/** One frame of the model: the worst band's NMR (linear), the band, the channel, and the mean NMR over the bands. */
interface ModelFrames {
  readonly worst: Float64Array
  readonly worstBand: Int32Array
  readonly worstChannel: Int32Array
  readonly mean: Float64Array
  /** 1 where the frame held any reference or noise energy in the bands. */
  readonly active: Uint8Array
}

const runModel = (layout: Layout, frames: number, channels: number, fill: FrameFill): ModelFrames => {
  const { size, hop, bins, bandOfBin, binScale, bands, centreBark, centreHz, hasBins, quiet } = layout
  const worst = new Float64Array(frames)
  const worstBand = new Int32Array(frames)
  const worstChannel = new Int32Array(frames)
  const mean = new Float64Array(frames)
  const active = new Uint8Array(frames)
  const re = new Float64Array(bins)
  const im = new Float64Array(bins)
  const noise = new Float64Array(bins)
  const reference = new Float64Array(bands)
  const unpredictable = new Float64Array(bands)
  const noiseBand = new Float64Array(bands)
  const masker = new Float64Array(bands)
  const upward = new Float64Array(bands)
  const mask = new Float64Array(bands)
  const lowerRatio = 10 ** ((-LOWER_SLOPE_DB_PER_BARK * BAND_BARK) / 10)
  const bandCount = hasBins.reduce((total, has) => total + has, 0)
  for (let channel = 0; channel < channels; channel++) {
    // The reference's spectrum one and two frames back, for the unpredictability.
    let back1Re = new Float64Array(bins)
    let back1Im = new Float64Array(bins)
    let back2Re = new Float64Array(bins)
    let back2Im = new Float64Array(bins)
    for (let frame = 0; frame < frames; frame++) {
      fill(channel, frame * hop - size / 2, re, im, noise)
      reference.fill(0)
      unpredictable.fill(0)
      noiseBand.fill(0)
      for (let k = 1; k < bins; k++) {
        const band = bandOfBin[k] as number
        if (band < 0) continue
        const r = re[k] as number
        const i = im[k] as number
        const power = r * r + i * i
        const scale = binScale[k] as number
        noiseBand[band] = (noiseBand[band] as number) + (noise[k] as number) * scale
        if (power === 0) continue
        const a = back1Re[k] as number
        const b = back1Im[k] as number
        const c = back2Re[k] as number
        const d = back2Im[k] as number
        const m1 = Math.hypot(a, b)
        const m2 = Math.hypot(c, d)
        const magnitude = Math.sqrt(power)
        let u = 1
        if (m1 > 0 && m2 > 0) {
          // The magnitude and the phase extrapolated in a straight line from the two frames before.
          const predicted = Math.max(0, 2 * m1 - m2)
          const norm = m1 * m1 * m2
          const ur = ((a * a - b * b) * c + 2 * a * b * d) / norm
          const ui = (2 * a * b * c - (a * a - b * b) * d) / norm
          u = Math.hypot(r - predicted * ur, i - predicted * ui) / (magnitude + predicted)
        }
        reference[band] = (reference[band] as number) + power * scale
        unpredictable[band] = (unpredictable[band] as number) + power * scale * u
      }
      ;[back2Re, back2Im, back1Re, back1Im] = [back1Re, back1Im, back2Re, back2Im]
      back1Re.set(re)
      back1Im.set(im)
      // Each band of the reference as a masker, its offset by its tonality; the upward slope by its level.
      upward.fill(0)
      for (let band = 0; band < bands; band++) {
        const energy = reference[band] as number
        if (energy <= 0) {
          masker[band] = 0
          continue
        }
        const tonality = clamp(-0.299 - 0.43 * Math.log((unpredictable[band] as number) / energy), 0, 1)
        const offset = tonality * tonalMaskerOffsetDb(centreBark[band] as number) + (1 - tonality) * NOISE_MASKER_OFFSET_DB
        const strength = energy * 10 ** (-offset / 10)
        masker[band] = strength
        const level = clamp(dbPower(energy), 0, SLOPE_LEVEL_MAX_DB)
        const ratio = 10 ** ((-(24 + 230 / (centreHz[band] as number) - 0.2 * level) * BAND_BARK) / 10)
        let spread = strength
        for (let above = band + 1; above < bands; above++) {
          spread *= ratio
          if (spread < 1e-30) break
          upward[above] = (upward[above] as number) + spread
        }
      }
      let downward = 0
      for (let band = bands - 1; band >= 0; band--) {
        downward = downward * lowerRatio + (masker[band] as number)
        mask[band] = downward + (upward[band] as number) + (quiet[band] as number)
      }
      let frameWorst = 0
      let frameBand = 0
      let sum = 0
      let any = false
      for (let band = 0; band < bands; band++) {
        if (hasBins[band] !== 1) continue
        const n = noiseBand[band] as number
        if (n > 0 || (reference[band] as number) > 0) any = true
        const ratio = n / (mask[band] as number)
        sum += ratio
        if (ratio > frameWorst) {
          frameWorst = ratio
          frameBand = band
        }
      }
      if (any) active[frame] = 1
      if (frameWorst > (worst[frame] as number)) {
        worst[frame] = frameWorst
        worstBand[frame] = frameBand
        worstChannel[frame] = channel
      }
      mean[frame] = Math.max(mean[frame] as number, sum / bandCount)
    }
  }
  return { worst, worstBand, worstChannel, mean, active }
}

export interface AudibilityOptions {
  /** dB SPL of a full-scale sine. */
  readonly playbackDbSpl?: number
  /** Line the test up on the reference first (`findLag`); default true. */
  readonly align?: boolean
  /** The largest lag tried, in frames. */
  readonly maxLag?: number
}

/** The model's figures over a set of frames. */
export interface NmrSummary {
  /** The worst noise-to-mask ratio of any band and frame, dB; −Infinity when there is no difference at all. */
  readonly worstDb: number
  /** Where: the frame's centre in seconds, the band's centre in Hz, the channel. */
  readonly worstSeconds: number
  readonly worstHz: number
  readonly worstChannel: number
  /** How long some band is above 0 dB: the frames above, times the hop. */
  readonly secondsAbove: number
  /** The longest unbroken run of frames above 0 dB, in seconds. */
  readonly longestAboveSeconds: number
  readonly firstAboveSeconds: number | null
  readonly lastAboveSeconds: number | null
  /** BS.1387's "total NMR": the mean over the frames with sound of the mean over the bands of the NMR, in dB. */
  readonly meanDb: number
}

export interface Audibility extends NmrSummary {
  /** The lag the test was lined up by (test[n + lag] against reference[n]), 0 when not lined up. */
  readonly lag: number
  readonly hopSeconds: number
  /** Per frame (frame i centred at i · hop): the worst NMR (dB) over the bands and channels, and the band's centre in Hz. */
  readonly frameDb: Float64Array
  readonly frameHz: Float64Array
  readonly frameChannel: Int32Array
  readonly frameMean: Float64Array
  readonly frameActive: Uint8Array
}

/** The figures over the frames whose centre time `keep` accepts (all by default). */
export const summarise = (model: Pick<Audibility, 'hopSeconds' | 'frameDb' | 'frameHz' | 'frameChannel' | 'frameMean' | 'frameActive'>, keep: (seconds: number) => boolean = () => true): NmrSummary => {
  let worstDb = -Infinity
  let worstSeconds = 0
  let worstHz = 0
  let worstChannel = 0
  let above = 0
  let run = 0
  let longest = 0
  let first: number | null = null
  let last: number | null = null
  let meanSum = 0
  let meanCount = 0
  for (let frame = 0; frame < model.frameDb.length; frame++) {
    const seconds = frame * model.hopSeconds
    if (!keep(seconds)) {
      run = 0
      continue
    }
    const db = model.frameDb[frame] as number
    if (db > worstDb) {
      worstDb = db
      worstSeconds = seconds
      worstHz = model.frameHz[frame] as number
      worstChannel = model.frameChannel[frame] as number
    }
    if (model.frameActive[frame] === 1) {
      meanSum += model.frameMean[frame] as number
      meanCount++
    }
    if (db > 0) {
      above++
      run++
      longest = Math.max(longest, run)
      if (first === null) first = seconds
      last = seconds
    } else run = 0
  }
  return {
    worstDb,
    worstSeconds,
    worstHz,
    worstChannel,
    secondsAbove: above * model.hopSeconds,
    longestAboveSeconds: longest * model.hopSeconds,
    firstAboveSeconds: first,
    lastAboveSeconds: last,
    meanDb: meanCount === 0 ? -Infinity : dbPower(meanSum / meanCount),
  }
}

const audibilityOf = (layout: Layout, model: ModelFrames, lag: number, sampleRate: number): Audibility => {
  const frameDb = model.worst.map(dbPower)
  const frameHz = Float64Array.from(model.worstBand, (band, frame) => ((model.worst[frame] as number) > 0 ? (layout.centreHz[band] as number) : 0))
  const parts = { hopSeconds: layout.hop / sampleRate, frameDb, frameHz, frameChannel: model.worstChannel, frameMean: model.mean, frameActive: model.active }
  return { lag, ...parts, ...summarise(parts) }
}

/** The windowed frame of `signal` from `start` (silence outside it) into `into`. */
const windowedFrame = (signal: ArrayLike<number>, start: number, window: Float64Array, into: Float64Array): void => {
  for (let n = 0; n < window.length; n++) {
    const at = start + n
    into[n] = at >= 0 && at < signal.length ? (signal[at] as number) * (window[n] as number) : 0
  }
}

/**
 * The audibility of the test's difference from the reference: the simplified noise-to-mask ratio of BS.1387's basic model (see
 * the top of the file), per frame and band, the mask from the reference. The two have the same number of channels; the test is
 * lined up first unless `align` is false.
 */
export const audibility = (reference: Channels, test: Channels, sampleRate: number, options: AudibilityOptions = {}): Audibility => {
  if (reference.length !== test.length) throw new Error(`The reference has ${reference.length} channels and the test ${test.length}`)
  const { playbackDbSpl = PLAYBACK_DB_SPL, align = true, maxLag } = options
  const lag = align ? trustedLag(reference, test, maxLag).used : 0
  const lined = lag === 0 ? test : alignBy(test, lag)
  const layout = layoutOf(sampleRate, playbackDbSpl)
  const frames = Math.ceil(Math.max(framesOf(reference), framesOf(lined)) / layout.hop) + 1
  const fft = createFft(layout.size)
  const window = windowOf('hann', layout.size)
  const frame = new Float64Array(layout.size)
  const testRe = new Float64Array(fft.bins)
  const testIm = new Float64Array(fft.bins)
  const fill: FrameFill = (channel, start, re, im, noise) => {
    windowedFrame(reference[channel] as Float32Array, start, window, frame)
    fft.forward(frame, re, im)
    windowedFrame(lined[channel] as Float32Array, start, window, frame)
    fft.forward(frame, testRe, testIm)
    for (let k = 0; k < fft.bins; k++) noise[k] = (Math.hypot(re[k] as number, im[k] as number) - Math.hypot(testRe[k] as number, testIm[k] as number)) ** 2
  }
  return audibilityOf(layout, runModel(layout, frames, reference.length, fill), lag, sampleRate)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Lining up, trusted or not

/**
 * A lag found by cross-correlation is used only when lining up by it takes away at least this share of the difference's energy
 * (the residual at the lag at most half the residual at 0). A steady tone correlates with itself shifted by any number of periods,
 * so `findLag` on two tones that differ in pitch lands anywhere, often at the end of its search, and lining up by it then cuts the
 * file's ends (a 55 Hz sine 30 cents sharp read 23.5 dB at the edges against 0.1 dB inside). A lag that does not explain the
 * difference is not used, and is reported.
 */
export const LAG_RESIDUAL_SHARE = 0.5
/** The search of `findLag`, frames: golden's (a block). A lag found at the end of it is not trusted. */
export const LAG_SEARCH_FRAMES = 128

export interface LagReading {
  /** What `findLag` found, the lag used (0 when not trusted), and whether it was trusted. */
  readonly found: number
  readonly used: number
  readonly trusted: boolean
}

/** The lag of the test against the reference (test[n + lag] against reference[n]), and whether lining up by it explains the difference. */
export const trustedLag = (reference: Channels, test: Channels, maxLag = LAG_SEARCH_FRAMES): LagReading => {
  const found = findLag(reference, test, maxLag)
  if (found === 0) return { found, used: 0, trusted: true }
  if (Math.abs(found) >= maxLag) return { found, used: 0, trusted: false }
  const lined = alignBy(test, found)
  let at = 0
  let unaligned = 0
  reference.forEach((channel, c) => {
    const plain = test[c] as Float32Array
    const moved = lined[c] as Float32Array
    // The frames both readings have in full: the lag's own ends left out.
    for (let n = maxLag; n < Math.min(channel.length, plain.length) - maxLag; n++) {
      at += ((channel[n] as number) - (moved[n] as number)) ** 2
      unaligned += ((channel[n] as number) - (plain[n] as number)) ** 2
    }
  })
  const trusted = at <= LAG_RESIDUAL_SHARE * unaligned
  return { found, used: trusted ? found : 0, trusted }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Whether two renders are alike: more than the noise-to-mask ratio

/**
 * The noise-to-mask ratio alone says "the same" for real changes: |R| − |T| under a noise-like masker's 5.5 dB offset and the
 * shallow upward spread puts the mask within about 2 dB of the signal, so a level change of a noise-like or short part reads
 * masked (hats 3 dB quieter in a pad read −6.8 dB, a third-octave cut of 6 dB on noise −0.2 dB, broadband noise 3 dB quieter −0.6
 * dB), a small detune of a sine reads masked (110 Hz 30 cents sharp −5.9 dB), and it does not see the relation of two channels at
 * all (a pair swapped and 0.6 ms apart −13.0 dB, one channel inverted −∞). `alike` adds five readings, each with its own threshold
 * below: the level in each band over time, the pitch of the steady partials, the relation of the channels, and clicks and dropouts
 * one file has and the other has not; `sameVerdict` joins them.
 */

/**
 * The smallest change of level heard, dB, of the excitation in a band: about 1 dB. The excitation-pattern account of level
 * discrimination (Zwicker 1956; Florentine and Buus 1981) has a change heard when the excitation in some critical band changes
 * by about 1 dB; the just-noticeable difference of broadband noise is 0.5 to 1 dB (Miller 1947) and of a tone at moderate level
 * about 1 dB (Jesteadt, Wier and Green 1977). For a sound under 200 ms it is larger (2 to 3 dB at 10 ms, Florentine 1986), so
 * 1 dB errs towards "different" for short sounds. A verdict within `LEVEL_MARGIN_DB` of it is left open.
 */
export const LEVEL_JND_DB = 1
export const LEVEL_MARGIN_DB = 0.5
/**
 * The level reading's time: the excitation of three model frames (85 ms at 48 kHz, frames 21 ms apart), so a hi-hat's 50 ms is in
 * every frame it touches and the estimate of a band's power steadies over the few bins a narrow band has.
 */
const LEVEL_FRAMES = 3
/**
 * The level reading's range: a band's change counts while the band is within about this of the loudest moment around it, dB.
 * The level reading has no masking in it beyond the spreading, so it is held to the parts that the rest of the sound around them
 * does not cover; whether a part further down is heard at all is the noise-to-mask ratio's to judge, which models the masking.
 * The two readings divide the work: the NMR still finds a steady part 80 dB under a loud tone if it is audible there.
 *
 * Both files' excitations get a floor `LEVEL_RANGE_DB` under the whole power of the loudest frame of either over the reading's
 * span and `LEVEL_REACH_FRAMES` beyond it on each side, as they get the threshold in quiet. One floor for both, so that it only
 * dilutes a change and never makes one where one file is silent. A band 50 to 80 dB under that then changes its
 * excitation by a small fraction of a dB whatever it does. Such bands are the scrap of an onset caught at a window's edge, or the
 * faint upper partials of a loud low tone. A part within 40 dB of the rest (hats in a pad, a band of a noise) reads its change as
 * before.
 *
 * 40 dB: the dynamic range of the ear's filters. Their roex(p, r) fits (Patterson, Nimmo-Smith, Weber and Milroy 1982) flatten
 * to a floor r of the order of 10⁻⁴, so the filter tuned to a band also passes everything else about 40 dB down. It is the stereo
 * reading's range too. A frame each side (21 ms at 48 kHz): the ear's temporal window, over which backward masking reaches about
 * 20 ms (Moore, Glasberg, Plack and Biswas 1988; forward masking reaches further). The frame whose window catches only an onset's
 * first milliseconds at its edge is judged against the frame that holds the onset.
 */
const LEVEL_RANGE_DB = 40
const LEVEL_REACH_FRAMES = 1
/**
 * The smallest mistuning heard between two steady tones in a row, cents: about 5 in the middle of the range (Zwicker and Fastl's
 * frequency difference limens, about 0.2 to 0.3% above 500 Hz, 1 to 2 Hz below). Read on partials steady for at least
 * `PITCH_HOLD_SECONDS`, the duration above which the limen no longer falls. A verdict within `PITCH_MARGIN_CENTS` is left open.
 */
export const PITCH_JND_CENTS = 5
export const PITCH_MARGIN_CENTS = 2
const PITCH_HOLD_SECONDS = 0.2
/** A partial is steady when its frequency moves under this between two readings 43 ms apart, cents (a vibrato is not steady). */
const PITCH_STEADY_CENTS = 3
/** The partials read: within this of the frame's strongest, dB, and from 30 Hz to 5 kHz (above it pitch is heard less finely). */
const PITCH_RANGE_DB = 30
const PITCH_LOW_HZ = 30
const PITCH_HIGH_HZ = 5000
/**
 * The smallest change of the level difference between two channels heard, dB: 0.5 to 1 dB near the centre (Mills 1960; Yost and
 * Dye 1988). 1 dB, margin 0.5.
 */
export const STEREO_LEVEL_JND_DB = 1
export const STEREO_LEVEL_MARGIN_DB = 0.5
/**
 * The smallest change of the two channels' coherence heard depends on the coherence it starts from: from a coherence of 1 a drop
 * of about 0.04 is heard, from 0 a change of about 0.35 (Pollack and Trittipoe 1959; Gabriel and Colburn 1981). The threshold is
 * the straight line between them, at the higher of the two files' coherences (the stricter): 0.04 + 0.31 · (1 − |γ|). A change is
 * read in these thresholds, so the verdict is against 1, and one within half a threshold of it is left open. Below 1.5 kHz the
 * coherence is read as a complex number, so a change of phase between the channels counts: from a coherence of 1, 0.04 is a
 * change of 0.04 radian, 13 µs at 500 Hz, about the smallest change of interaural time heard there (10 to 20 µs). Above it, where
 * the ear follows only the envelopes, its magnitude.
 */
export const STEREO_COHERENCE_JND_AT_ONE = 0.04
export const STEREO_COHERENCE_JND_AT_ZERO = 0.35
export const STEREO_COHERENCE_MARGIN = 0.5
/** The threshold of a change of coherence from `coherence` (the larger of the two files'). */
export const coherenceThreshold = (coherence: number): number => STEREO_COHERENCE_JND_AT_ONE + (STEREO_COHERENCE_JND_AT_ZERO - STEREO_COHERENCE_JND_AT_ONE) * (1 - clamp(coherence, 0, 1))
const STEREO_PHASE_HIGH_HZ = 1500
/** The stereo reading's time: the sums of five model frames (107 ms at 48 kHz), so a band's coherence is not that of one frame's few bins. */
const STEREO_FRAMES = 5
/** A band counts for the stereo reading when it is this far over its threshold in quiet and within `STEREO_RANGE_DB` of the frame's loudest band. */
const STEREO_ABOVE_QUIET_DB = 10
const STEREO_RANGE_DB = 40
/**
 * A difference the noise-to-mask ratio finds in single frames only, none next to another (frames overlap by half, so anything
 * longer than a hop shows in two), is left open: a one-frame excess is a difference shorter than about 21 ms, or one window's
 * placement, and a short event is the click detector's to judge.
 */
export const NMR_MARGIN_DB = 3
/** Two renders meant to be alike may differ in loudness by this, LU (about the smallest broadband level change heard), margin 0.5. */
export const LOUDNESS_JND_LU = 1
export const LOUDNESS_MARGIN_LU = 0.5
/** A click in one file is the same click as one in the other within this, seconds. */
const CLICK_MATCH_SECONDS = 0.02

/** A reading over frames against a threshold: the worst value, where it is, and how long it stays over the threshold. */
export interface Reading {
  /** The worst value (signed where the reading has a sign), the frame's centre in seconds, the band's centre in Hz, the channel. */
  readonly worst: number
  readonly worstSeconds: number
  readonly worstHz: number
  readonly worstChannel: number
  /** The frames over the threshold times the hop, the longest run of them, seconds. */
  readonly secondsAbove: number
  readonly longestAboveSeconds: number
}

const readingOf = (values: Float64Array, hz: Float64Array, channel: Int32Array, hopSeconds: number, threshold: number): Reading => {
  let worst = 0
  let at = -1
  let above = 0
  let run = 0
  let longest = 0
  for (let frame = 0; frame < values.length; frame++) {
    const value = values[frame] as number
    if (Number.isNaN(value)) {
      run = 0
      continue
    }
    if (Math.abs(value) > Math.abs(worst) || at < 0) {
      worst = value
      at = frame
    }
    if (Math.abs(value) > threshold) {
      above++
      run++
      longest = Math.max(longest, run)
    } else run = 0
  }
  return {
    worst: at < 0 ? 0 : worst,
    worstSeconds: Math.max(0, at) * hopSeconds,
    worstHz: at < 0 ? 0 : (hz[at] as number),
    worstChannel: at < 0 ? 0 : (channel[at] as number),
    secondsAbove: above * hopSeconds,
    longestAboveSeconds: longest * hopSeconds,
  }
}

/** One spectrum per frame and channel of the model's layout: each band's power, in the layout's units, and the bins' complex values. */
interface Spectra {
  readonly frames: number
  /** [channel][frame] → the frame's FFT, real and imaginary. */
  readonly re: Float64Array[][]
  readonly im: Float64Array[][]
}

const spectraOf = (channels: Channels, layout: Layout, frames: number): Spectra => {
  const fft = createFft(layout.size)
  const frame = new Float64Array(layout.size)
  const re: Float64Array[][] = []
  const im: Float64Array[][] = []
  for (const channel of channels) {
    const r: Float64Array[] = []
    const i: Float64Array[] = []
    for (let f = 0; f < frames; f++) {
      windowedFrame(channel, f * layout.hop - layout.size / 2, layout.window, frame)
      const fr = new Float64Array(fft.bins)
      const fi = new Float64Array(fft.bins)
      fft.forward(frame, fr, fi)
      r.push(fr)
      i.push(fi)
    }
    re.push(r)
    im.push(i)
  }
  return { frames, re, im }
}

/** Each band's power of one frame's spectrum, ear-weighted, in the layout's units. */
const bandPowers = (layout: Layout, re: Float64Array, im: Float64Array, into: Float64Array): void => {
  into.fill(0)
  for (let k = 1; k < layout.bins; k++) {
    const band = layout.bandOfBin[k] as number
    if (band < 0) continue
    into[band] = (into[band] as number) + ((re[k] as number) ** 2 + (im[k] as number) ** 2) * (layout.binScale[k] as number)
  }
}

/** The excitation of band powers: each spread by BS.1387's slopes (as the mask is, without the masking offset), itself included. */
const excitationOf = (layout: Layout, power: Float64Array, into: Float64Array): void => {
  const { bands, centreHz } = layout
  const lowerRatio = 10 ** ((-LOWER_SLOPE_DB_PER_BARK * BAND_BARK) / 10)
  into.fill(0)
  for (let band = 0; band < bands; band++) {
    const energy = power[band] as number
    if (energy <= 0) continue
    const level = clamp(dbPower(energy), 0, SLOPE_LEVEL_MAX_DB)
    const ratio = 10 ** ((-(24 + 230 / (centreHz[band] as number) - 0.2 * level) * BAND_BARK) / 10)
    let spread = energy
    for (let above = band + 1; above < bands; above++) {
      spread *= ratio
      if (spread < 1e-30) break
      into[above] = (into[above] as number) + spread
    }
  }
  let downward = 0
  for (let band = bands - 1; band >= 0; band--) {
    downward = downward * lowerRatio + (power[band] as number)
    into[band] = (into[band] as number) + downward
  }
}

export interface LevelReading extends Reading {
  /** How far the reference's excitation is over the threshold in quiet where the change is worst, dB (a level difference is heard less finely near threshold). */
  readonly worstOverQuietDb: number
  /** How far it is under the frame's whole power there, dB (positive: under). */
  readonly worstUnderTotalDb: number
  /** Per frame: the band with the largest change of excitation, its change in dB (test against reference, signed). */
  readonly frameDb: Float64Array
  readonly frameHz: Float64Array
}

/**
 * The change of level, band by band and moment by moment: the excitation (each quarter-Bark band's ear-weighted power spread by
 * the model's slopes) of `LEVEL_FRAMES` model frames, test against reference, with the threshold in quiet added to both so a band
 * under it does not count, and to both the floor of the ear's filters (`LEVEL_RANGE_DB` under the louder file's whole power, F):
 * 10·log10((E_test + Q + F) / (E_reference + Q + F)), dB. The worst band per frame.
 */
const levelReading = (layout: Layout, reference: Spectra, test: Spectra, hopSeconds: number, keep: (seconds: number) => boolean): LevelReading => {
  const { bands, centreHz, quiet } = layout
  const frames = reference.frames
  const frameDb = new Float64Array(frames)
  const frameHz = new Float64Array(frames)
  const frameChannel = new Int32Array(frames)
  const frameOver = new Float64Array(frames)
  const frameUnder = new Float64Array(frames)
  const power = new Float64Array(bands)
  const one = new Float64Array(bands)
  const over = new Float64Array(bands)
  const under = new Float64Array(bands)
  const floorShare = 10 ** (-LEVEL_RANGE_DB / 10)
  // Each frame's excitation, and its whole power (the sum of the bands' powers) in the last slot.
  const excite = (spectra: Spectra, channel: number): Float64Array[] =>
    Array.from({ length: frames }, (_, f) => {
      bandPowers(layout, (spectra.re[channel] as Float64Array[])[f] as Float64Array, (spectra.im[channel] as Float64Array[])[f] as Float64Array, power)
      const e = new Float64Array(bands + 1)
      excitationOf(layout, power, e)
      let total = 0
      for (let band = 0; band < bands; band++) total += power[band] as number
      e[bands] = total
      return e
    })
  for (let channel = 0; channel < reference.re.length; channel++) {
    const r = excite(reference, channel)
    const t = excite(test, channel)
    for (let f = 0; f < frames; f++) {
      const half = (LEVEL_FRAMES - 1) / 2
      // The loudest frame's whole power over the span and a frame beyond it on each side (the ear's temporal window, below).
      let pr = 0
      let pt = 0
      for (let g = Math.max(0, f - half - LEVEL_REACH_FRAMES); g <= Math.min(frames - 1, f + half + LEVEL_REACH_FRAMES); g++) {
        pr = Math.max(pr, (r[g] as Float64Array)[bands] as number)
        pt = Math.max(pt, (t[g] as Float64Array)[bands] as number)
      }
      for (let band = 0; band < bands; band++) {
        let er = 0
        let et = 0
        let count = 0
        for (let g = Math.max(0, f - half); g <= Math.min(frames - 1, f + half); g++) {
          er += ((r[g] as Float64Array)[band] as number)
          et += ((t[g] as Float64Array)[band] as number)
          count++
        }
        // A tone at threshold in its own band excites it by its power: the critical band's threshold, four quarter-bands' share.
        const q = 4 * (quiet[band] as number)
        // One floor for both, from the louder: the floor dilutes a change, it never makes one.
        const floor = floorShare * Math.max(pr, pt)
        one[band] = dbPower((et / count + q + floor) / (er / count + q + floor))
        over[band] = dbPower(er / count / q)
        under[band] = dbPower((pr * count) / er)
      }
      for (let band = 0; band < bands; band++) {
        if (layout.hasBins[band] !== 1) continue
        const change = one[band] as number
        if (Math.abs(change) > Math.abs(frameDb[f] as number)) {
          frameDb[f] = change
          frameHz[f] = centreHz[band] as number
          frameChannel[f] = channel
          frameOver[f] = over[band] as number
          frameUnder[f] = under[band] as number
        }
      }
    }
  }
  for (let f = 0; f < frames; f++) if (!keep(f * hopSeconds)) frameDb[f] = Number.NaN
  const reading = readingOf(frameDb, frameHz, frameChannel, hopSeconds, LEVEL_JND_DB)
  const at = Math.round(reading.worstSeconds / hopSeconds)
  return { ...reading, worstOverQuietDb: frameOver[at] as number, worstUnderTotalDb: frameUnder[at] as number, frameDb, frameHz }
}

export interface StereoReading {
  /** The largest change of the level difference between the channels in a band, dB. */
  readonly level: Reading
  /** The largest change of their coherence, in thresholds (`coherenceThreshold`), and at it the change itself and the coherence it starts from. */
  readonly coherence: Reading
  readonly coherenceChange: number
  readonly coherenceFrom: number
}

/**
 * The relation of two channels, band by band (one Bark each) over `STEREO_FRAMES` model frames: the level difference left against
 * right, and the coherence (the normalised cross-spectrum; complex below `STEREO_PHASE_HIGH_HZ`), test against reference, in the
 * bands of the reference that are heard (`STEREO_ABOVE_QUIET_DB`, `STEREO_RANGE_DB`).
 */
const stereoReading = (layout: Layout, reference: Spectra, test: Spectra, hopSeconds: number, keep: (seconds: number) => boolean): StereoReading => {
  const groups = Math.ceil(layout.bands / 4)
  const frames = reference.frames
  const sums = (spectra: Spectra) => {
    const ll = Array.from({ length: frames }, () => new Float64Array(groups))
    const rr = Array.from({ length: frames }, () => new Float64Array(groups))
    const cr = Array.from({ length: frames }, () => new Float64Array(groups))
    const ci = Array.from({ length: frames }, () => new Float64Array(groups))
    for (let f = 0; f < frames; f++) {
      const lr = (spectra.re[0] as Float64Array[])[f] as Float64Array
      const li = (spectra.im[0] as Float64Array[])[f] as Float64Array
      const rre = (spectra.re[1] as Float64Array[])[f] as Float64Array
      const rim = (spectra.im[1] as Float64Array[])[f] as Float64Array
      for (let k = 1; k < layout.bins; k++) {
        const band = layout.bandOfBin[k] as number
        if (band < 0) continue
        const g = band >> 2
        const scale = layout.binScale[k] as number
        const a = lr[k] as number
        const b = li[k] as number
        const c = rre[k] as number
        const d = rim[k] as number
        ;(ll[f] as Float64Array)[g] = ((ll[f] as Float64Array)[g] as number) + (a * a + b * b) * scale
        ;(rr[f] as Float64Array)[g] = ((rr[f] as Float64Array)[g] as number) + (c * c + d * d) * scale
        // L · conj(R)
        ;(cr[f] as Float64Array)[g] = ((cr[f] as Float64Array)[g] as number) + (a * c + b * d) * scale
        ;(ci[f] as Float64Array)[g] = ((ci[f] as Float64Array)[g] as number) + (b * c - a * d) * scale
      }
    }
    return { ll, rr, cr, ci }
  }
  const r = sums(reference)
  const t = sums(test)
  const groupHz = Float64Array.from({ length: groups }, (_, g) => hzOfBark((layout.centreBark[Math.min(layout.bands - 1, 4 * g)] as number) + 1.5 * BAND_BARK))
  const groupQuiet = Float64Array.from({ length: groups }, (_, g) => {
    let q = 0
    for (let band = 4 * g; band < Math.min(layout.bands, 4 * g + 4); band++) q += layout.quiet[band] as number
    return q
  })
  const levelDb = new Float64Array(frames).fill(Number.NaN)
  const coherence = new Float64Array(frames).fill(Number.NaN)
  const coherenceChange = new Float64Array(frames)
  const coherenceFrom = new Float64Array(frames)
  const levelHz = new Float64Array(frames)
  const coherenceHz = new Float64Array(frames)
  const channel = new Int32Array(frames)
  const half = (STEREO_FRAMES - 1) / 2
  const at = (s: typeof r, f: number, g: number) => {
    let ll = 0
    let rr = 0
    let cr = 0
    let ci = 0
    for (let h = Math.max(0, f - half); h <= Math.min(frames - 1, f + half); h++) {
      ll += (s.ll[h] as Float64Array)[g] as number
      rr += (s.rr[h] as Float64Array)[g] as number
      cr += (s.cr[h] as Float64Array)[g] as number
      ci += (s.ci[h] as Float64Array)[g] as number
    }
    return { ll, rr, cr, ci }
  }
  for (let f = 0; f < frames; f++) {
    if (!keep(f * hopSeconds)) continue
    const ref = Array.from({ length: groups }, (_, g) => at(r, f, g))
    const loudest = Math.max(...ref.map((x) => x.ll + x.rr))
    for (let g = 0; g < groups; g++) {
      const a = ref[g] as { ll: number; rr: number; cr: number; ci: number }
      const q = groupQuiet[g] as number
      const both = a.ll + a.rr
      if (both <= q * 10 ** (STEREO_ABOVE_QUIET_DB / 10) || both < loudest * 10 ** (-STEREO_RANGE_DB / 10)) continue
      const b = at(t, f, g)
      const ild = (x: { ll: number; rr: number }) => clamp(dbPower((x.ll + q) / (x.rr + q)), -30, 30)
      const change = ild(b) - ild(a)
      if (Number.isNaN(levelDb[f] as number) || Math.abs(change) > Math.abs(levelDb[f] as number)) {
        levelDb[f] = change
        levelHz[f] = groupHz[g] as number
      }
      const norm = (x: typeof a) => Math.sqrt((x.ll + q) * (x.rr + q))
      const phased = (groupHz[g] as number) < STEREO_PHASE_HIGH_HZ
      const ar = a.cr / norm(a)
      const ai = a.ci / norm(a)
      const br = b.cr / norm(b)
      const bi = b.ci / norm(b)
      const distance = phased ? Math.hypot(br - ar, bi - ai) : Math.abs(Math.hypot(br, bi) - Math.hypot(ar, ai))
      const from = Math.max(Math.hypot(ar, ai), Math.hypot(br, bi))
      const thresholds = distance / coherenceThreshold(from)
      if (Number.isNaN(coherence[f] as number) || thresholds > (coherence[f] as number)) {
        coherence[f] = thresholds
        coherenceChange[f] = distance
        coherenceFrom[f] = from
        coherenceHz[f] = groupHz[g] as number
      }
    }
  }
  const coherenceReading = readingOf(coherence, coherenceHz, channel, hopSeconds, 1)
  const worstAt = Math.round(coherenceReading.worstSeconds / hopSeconds)
  return { level: readingOf(levelDb, levelHz, channel, hopSeconds, STEREO_LEVEL_JND_DB), coherence: coherenceReading, coherenceChange: coherenceChange[worstAt] as number, coherenceFrom: coherenceFrom[worstAt] as number }
}

export interface PitchReading {
  /** The largest pitch difference of the steady partials held for `PITCH_HOLD_SECONDS`, cents (test against reference, signed), where. */
  readonly heldCents: number
  readonly heldSeconds: number
  readonly heldHz: number
  /** The readings with a steady partial in both, and how far apart they are, seconds. */
  readonly readings: number
  readonly hopSeconds: number
  /** Per reading: the largest difference of the steady partials, cents (NaN where none is steady in both). */
  readonly frameCents: Float64Array
}

/**
 * The pitch of the steady partials, test against reference: frames of 8192 at 48 kHz (Hann) every 2048, each partial's frequency
 * by the phase advance over 256 frames (a phase vocoder, which reads a steady sinusoid's frequency to a small fraction of a bin);
 * the peaks of the reference within `PITCH_RANGE_DB` of the frame's strongest, from 30 Hz to 5 kHz, steady in both files across
 * two readings, each against the test's peak within two bins. Per reading the largest difference; over the file the largest held
 * for `PITCH_HOLD_SECONDS` in a row.
 */
export const pitchReading = (reference: Channels, test: Channels, sampleRate: number, keep: (seconds: number) => boolean = () => true): PitchReading => {
  const size = 2 ** Math.round(Math.log2((8192 * sampleRate) / 48000))
  const advance = size / 32
  const hop = size / 4
  const binHz = sampleRate / size
  const fft = createFft(size)
  const window = windowOf('hann', size)
  const frame = new Float64Array(size)
  const re1 = new Float64Array(fft.bins)
  const im1 = new Float64Array(fft.bins)
  const re2 = new Float64Array(fft.bins)
  const im2 = new Float64Array(fft.bins)
  const length = Math.min(framesOf(reference), framesOf(test))
  const readings = Math.max(0, Math.floor((length - size - advance) / hop) + 1)
  const frameCents = new Float64Array(readings).fill(Number.NaN)
  const frameHz = new Float64Array(readings)
  const spectrumAt = (signal: Float32Array, start: number) => {
    windowedFrame(signal, start, window, frame)
    fft.forward(frame, re1, im1)
    windowedFrame(signal, start + advance, window, frame)
    fft.forward(frame, re2, im2)
    const magnitude = Float64Array.from(re1, (r, k) => Math.hypot(r, im1[k] as number))
    const frequency = (k: number): number => {
      const expected = (2 * Math.PI * k * advance) / size
      let d = Math.atan2(im2[k] as number, re2[k] as number) - Math.atan2(im1[k] as number, re1[k] as number) - expected
      d -= 2 * Math.PI * Math.round(d / (2 * Math.PI))
      return (k + (d * size) / (2 * Math.PI * advance)) * binHz
    }
    return { magnitude, frequency }
  }
  const peakNear = (magnitude: Float64Array, k: number, reach: number): number => {
    let best = -1
    for (let j = Math.max(2, k - reach); j <= Math.min(magnitude.length - 3, k + reach); j++) {
      const m = magnitude[j] as number
      if (m > (magnitude[j - 1] as number) && m >= (magnitude[j + 1] as number) && (best < 0 || m > (magnitude[best] as number))) best = j
    }
    return best
  }
  for (let channel = 0; channel < Math.min(reference.length, test.length); channel++) {
    const r = reference[channel] as Float32Array
    const t = test[channel] as Float32Array
    let before: { ref: Map<number, number>; test: Map<number, number> } = { ref: new Map(), test: new Map() }
    for (let i = 0; i < readings; i++) {
      const start = i * hop
      const a = spectrumAt(r, start)
      const refFrequency = new Map<number, number>()
      const testFrequency = new Map<number, number>()
      const loudest = a.magnitude.reduce((most, m) => Math.max(most, m), 0)
      // A sine of amplitude A peaks at A · Σw / 2: peaks under −100 dBFS are not read.
      let sum = 0
      for (const w of window) sum += w
      const floor = Math.max(loudest * 10 ** (-PITCH_RANGE_DB / 20), (10 ** (-100 / 20) * sum) / 2)
      const peaks: number[] = []
      for (let k = Math.max(2, Math.ceil(PITCH_LOW_HZ / binHz)); k < Math.min(a.magnitude.length - 3, PITCH_HIGH_HZ / binHz); k++) {
        const m = a.magnitude[k] as number
        if (m >= floor && m > (a.magnitude[k - 1] as number) && m >= (a.magnitude[k + 1] as number) && m > (a.magnitude[k - 2] as number) && m >= (a.magnitude[k + 2] as number)) peaks.push(k)
      }
      for (const k of peaks) refFrequency.set(k, a.frequency(k))
      const b = spectrumAt(t, start)
      for (const k of peaks) {
        const j = peakNear(b.magnitude, k, 2)
        if (j >= 0) testFrequency.set(k, b.frequency(j))
      }
      const steady = (now: Map<number, number>, then: Map<number, number>, k: number): boolean => {
        const f = now.get(k)
        if (f === undefined || !(f > 0)) return false
        for (const j of [k, k - 1, k + 1]) {
          const g = then.get(j)
          if (g !== undefined && g > 0 && Math.abs(1200 * Math.log2(f / g)) < PITCH_STEADY_CENTS) return true
        }
        return false
      }
      for (const k of peaks) {
        if (!steady(refFrequency, before.ref, k) || !steady(testFrequency, before.test, k)) continue
        const cents = 1200 * Math.log2((testFrequency.get(k) as number) / (refFrequency.get(k) as number))
        if (Number.isNaN(frameCents[i] as number) || Math.abs(cents) > Math.abs(frameCents[i] as number)) {
          frameCents[i] = cents
          frameHz[i] = refFrequency.get(k) as number
        }
      }
      before = { ref: refFrequency, test: testFrequency }
    }
  }
  for (let i = 0; i < readings; i++) if (!keep((i * hop + size / 2) / sampleRate)) frameCents[i] = Number.NaN
  // The largest difference held: over each run of readings `PITCH_HOLD_SECONDS` long, the smallest; the largest of those.
  const hold = Math.max(1, Math.ceil((PITCH_HOLD_SECONDS * sampleRate) / hop) + 1)
  let heldCents = 0
  let heldAt = 0
  let counted = 0
  for (let i = 0; i < readings; i++) {
    if (!Number.isNaN(frameCents[i] as number)) counted++
    if (i + hold > readings) continue
    let least = Infinity
    let sign = 1
    for (let j = i; j < i + hold; j++) {
      const c = frameCents[j] as number
      if (Number.isNaN(c)) {
        least = Infinity
        break
      }
      if (Math.abs(c) < least) {
        least = Math.abs(c)
        sign = Math.sign(c) || 1
      }
    }
    if (least !== Infinity && least > Math.abs(heldCents)) {
      heldCents = sign * least
      heldAt = i
    }
  }
  return {
    heldCents,
    heldSeconds: (heldAt * hop + size / 2) / sampleRate,
    heldHz: frameHz[heldAt] as number,
    readings: counted,
    hopSeconds: hop / sampleRate,
    frameCents,
  }
}

export interface Alike {
  readonly lag: LagReading
  /** The noise-to-mask ratio (the reference sets the mask), lined up by the trusted lag. */
  readonly nmr: Audibility
  readonly level: LevelReading
  readonly pitch: PitchReading
  /** Two channels only. */
  readonly stereo: StereoReading | null
  /** Integrated loudness, test less reference, LU. */
  readonly loudnessLu: number
  /** Clicks the test has with none in the reference within 20 ms, any channel. */
  readonly freshClicks: readonly Click[]
  /** Short dips one file has and the other has not (`dropouts`), in the frames `keep` accepts. */
  readonly dropouts: readonly Dropout[]
}

export interface AlikeOptions extends Pick<AudibilityOptions, 'playbackDbSpl' | 'align'> {
  /** The frames read, by their centre in seconds (all by default): every reading but the loudness keeps to them. */
  readonly keep?: (seconds: number) => boolean
}

/** Every reading of whether `test` is the same sound as `reference` (see above; the verdict is `sameVerdict`'s). */
export const alike = (reference: Channels, test: Channels, sampleRate: number, options: AlikeOptions = {}): Alike => {
  if (reference.length !== test.length) throw new Error(`The reference has ${reference.length} channels and the test ${test.length}`)
  const { playbackDbSpl = PLAYBACK_DB_SPL, align = true, keep = () => true } = options
  const lag: LagReading = align ? trustedLag(reference, test) : { found: 0, used: 0, trusted: true }
  const lined = lag.used === 0 ? test : alignBy(test, lag.used)
  const whole = audibility(reference, lined, sampleRate, { playbackDbSpl, align: false })
  const nmr: Audibility = { ...whole, ...summarise(whole, keep), lag: lag.used }
  const layout = layoutOf(sampleRate, playbackDbSpl)
  const frames = Math.ceil(Math.max(framesOf(reference), framesOf(lined)) / layout.hop) + 1
  const r = spectraOf(reference, layout, frames)
  const t = spectraOf(lined, layout, frames)
  const hopSeconds = layout.hop / sampleRate
  const level = levelReading(layout, r, t, hopSeconds, keep)
  const stereo = reference.length === 2 ? stereoReading(layout, r, t, hopSeconds, keep) : null
  const pitch = pitchReading(reference, lined, sampleRate, keep)
  const loudnessLu = loudness(lined, sampleRate).integrated - loudness(reference, sampleRate).integrated
  const freshClicks = lined.flatMap((channel, c) => {
    const theirs = scanClicks(reference[c] as Float32Array, sampleRate).clicks()
    return scanClicks(channel, sampleRate)
      .clicks()
      .filter((click) => keep(click.seconds) && theirs.every((other) => Math.abs(other.seconds - click.seconds) > CLICK_MATCH_SECONDS))
  })
  const dips = dropouts(reference, lined, sampleRate).filter((dip) => keep(dip.seconds))
  return { lag, nmr, level, pitch, stereo, loudnessLu, freshClicks, dropouts: dips }
}

export type Sameness = 'same' | 'open' | 'different'

/** Each reading's verdict and the reason, and the verdict of them all: different if any is, open if any is, else the same. */
export interface SameVerdict {
  readonly verdict: Sameness
  readonly readings: readonly { readonly reading: string; readonly verdict: Sameness; readonly figures: string }[]
}

const against = (value: number, limit: number, margin: number): Sameness => (value <= limit - margin ? 'same' : value > limit + margin ? 'different' : 'open')
const f1 = (v: number): string => (Number.isFinite(v) ? v.toFixed(1) : v > 0 ? '+∞' : '−∞')
const hzText = (v: number): string => (v >= 1000 ? `${(v / 1000).toFixed(1)} kHz` : `${v.toFixed(0)} Hz`)

/** Whether two renders are the same sound, by every reading of `alike` (thresholds above). */
export const sameVerdict = (reading: Alike): SameVerdict => {
  const { nmr, level, pitch, stereo, loudnessLu, freshClicks, lag, dropouts: dips } = reading
  const hop = nmr.hopSeconds
  // Over the NMR's threshold in single frames only: open, not different (see above).
  const isolated = nmr.longestAboveSeconds < 2 * hop - 1e-9
  const nmrVerdict = against(nmr.worstDb, 0, NMR_MARGIN_DB)
  const readings: { reading: string; verdict: Sameness; figures: string }[] = [
    {
      reading: 'the noise-to-mask ratio',
      verdict: nmrVerdict === 'different' && isolated ? 'open' : nmrVerdict,
      figures: `worst ${f1(nmr.worstDb)} dB at ${nmr.worstSeconds.toFixed(2)} s, ${hzText(nmr.worstHz)}${nmr.secondsAbove > 0 ? `; above 0 for ${nmr.secondsAbove.toFixed(2)} s, longest ${nmr.longestAboveSeconds.toFixed(2)} s${isolated ? ' (single frames only)' : ''}` : ''}${lag.trusted ? (lag.used === 0 ? '' : `; lined up by ${lag.used} frames`) : `; a lag of ${lag.found} frames found and not trusted, not lined up`}`,
    },
    { reading: 'the level in a band', verdict: against(Math.abs(level.worst), LEVEL_JND_DB, LEVEL_MARGIN_DB), figures: `largest change ${level.worst >= 0 ? '+' : '−'}${Math.abs(level.worst).toFixed(2)} dB at ${level.worstSeconds.toFixed(2)} s, ${hzText(level.worstHz)} (${f1(level.worstOverQuietDb)} dB over the threshold in quiet, ${f1(level.worstUnderTotalDb)} dB under the frame's whole power)${level.secondsAbove > 0 ? `, over ${LEVEL_JND_DB} dB for ${level.secondsAbove.toFixed(2)} s` : ''}` },
    { reading: 'the pitch of the steady partials', verdict: pitch.readings === 0 ? 'same' : against(Math.abs(pitch.heldCents), PITCH_JND_CENTS, PITCH_MARGIN_CENTS), figures: pitch.readings === 0 ? 'no steady partial' : `largest held ${pitch.heldCents >= 0 ? '+' : '−'}${Math.abs(pitch.heldCents).toFixed(1)} cents at ${pitch.heldSeconds.toFixed(2)} s, ${hzText(pitch.heldHz)}` },
    { reading: 'the loudness', verdict: against(Math.abs(loudnessLu), LOUDNESS_JND_LU, LOUDNESS_MARGIN_LU), figures: `${loudnessLu >= 0 ? '+' : '−'}${Math.abs(loudnessLu).toFixed(2)} LU` },
    { reading: 'dropouts one file has', verdict: dips.length === 0 ? 'same' : 'different', figures: dips.length === 0 ? 'none' : dips.slice(0, 4).map((d) => `the ${d.file} at ${d.seconds.toFixed(3)} s (${(d.lengthSeconds * 1000).toFixed(1)} ms, ${f1(d.depthDb)} dB)`).join(', ') + (dips.length > 4 ? ` and ${dips.length - 4} more` : '') },
    { reading: 'clicks only the test has', verdict: freshClicks.length === 0 ? 'same' : 'different', figures: freshClicks.length === 0 ? 'none' : freshClicks.slice(0, 4).map((c) => `${c.seconds.toFixed(3)} s (${c.prominenceDb.toFixed(1)} dB)`).join(', ') + (freshClicks.length > 4 ? ` and ${freshClicks.length - 4} more` : '') },
  ]
  if (stereo) {
    readings.push(
      { reading: 'the level between the channels', verdict: against(Math.abs(stereo.level.worst), STEREO_LEVEL_JND_DB, STEREO_LEVEL_MARGIN_DB), figures: `largest change ${f1(stereo.level.worst)} dB at ${stereo.level.worstSeconds.toFixed(2)} s, ${hzText(stereo.level.worstHz)}` },
      { reading: 'the coherence of the channels', verdict: against(stereo.coherence.worst, 1, STEREO_COHERENCE_MARGIN), figures: `largest change ${stereo.coherenceChange.toFixed(3)} from a coherence of ${stereo.coherenceFrom.toFixed(2)} (${stereo.coherence.worst.toFixed(2)} times its threshold, ${coherenceThreshold(stereo.coherenceFrom).toFixed(3)}) at ${stereo.coherence.worstSeconds.toFixed(2)} s, ${hzText(stereo.coherence.worstHz)}` },
    )
  }
  const verdict: Sameness = readings.some((r) => r.verdict === 'different') ? 'different' : readings.some((r) => r.verdict === 'open') ? 'open' : 'same'
  return { verdict, readings }
}

/** Whether bin frequency `hz` is within the guard of a harmonic of `fundamental` (DC counts as one). */
const onHarmonic = (hz: number, fundamental: number, binHz: number): boolean => Math.abs(hz - Math.round(hz / fundamental) * fundamental) <= HARMONIC_GUARD_BINS * binHz

/** Whether a bin, at `hz` in the frame centred at `seconds`, is the signal's own part (it masks) or the rest (the noise). */
export type OwnPart = (hz: number, seconds: number, binHz: number) => boolean

/**
 * The audibility of one part of a signal under the mask of the rest: in each frame (the reading off the harmonics' frames, below)
 * the bins `isOwn` accepts are the reference, which masks, and the others the noise. For an artefact that lies apart from the sound
 * it rides on: what is off a steady tone's harmonics (`offHarmonicAudibility`), or a crackle above 4 kHz on a tone below it.
 */
export const partAudibility = (channels: Channels, sampleRate: number, isOwn: OwnPart, options: Pick<AudibilityOptions, 'playbackDbSpl'> = {}): Audibility => {
  const layout = layoutOf(sampleRate, options.playbackDbSpl ?? PLAYBACK_DB_SPL, HARMONIC_FRAME_FACTOR * modelFrame(sampleRate), 'blackman-harris')
  const frames = Math.ceil(framesOf(channels) / layout.hop) + 1
  const fft = createFft(layout.size)
  const { window } = layout
  const frame = new Float64Array(layout.size)
  const binHz = sampleRate / layout.size
  const fill: FrameFill = (channel, start, re, im, noise) => {
    windowedFrame(channels[channel] as Float32Array, start, window, frame)
    fft.forward(frame, re, im)
    const centre = (start + layout.size / 2) / sampleRate
    for (let k = 0; k < fft.bins; k++) {
      if (isOwn(k * binHz, centre, binHz)) noise[k] = 0
      else {
        noise[k] = (re[k] as number) ** 2 + (im[k] as number) ** 2
        re[k] = 0
        im[k] = 0
      }
    }
  }
  return audibilityOf(layout, runModel(layout, frames, channels.length, fill), 0, sampleRate)
}

/** A bin within the guard of a harmonic of `fundamentalAt` (at the frame's time) is the tone's own. */
const harmonicPart =
  (fundamentalAt: (seconds: number) => number): OwnPart =>
  (hz, seconds, binHz) =>
    onHarmonic(hz, fundamentalAt(seconds), binHz)

/**
 * The audibility of what a signal holds off the harmonics of a known fundamental, for a sound that should be a steady tone (a tone
 * through a reverb whose delay jumps): the bins within `HARMONIC_GUARD_BINS` of a harmonic are the tone, which masks, the rest the
 * noise. `fundamentalAt` gives the fundamental at a time in seconds, so a file of two tones can be read in one pass.
 */
export const offHarmonicAudibility = (channels: Channels, sampleRate: number, fundamentalAt: (seconds: number) => number, options: Pick<AudibilityOptions, 'playbackDbSpl'> = {}): Audibility =>
  partAudibility(channels, sampleRate, harmonicPart(fundamentalAt), options)

/**
 * One part of a signal (the bins `isOwn` does not accept), as a signal: the frames of `partAudibility` (Blackman-Harris,
 * every quarter frame), the bins near a harmonic set to 0, transformed back, overlapped and added, and divided by the sum of the
 * windows at each frame (so with nothing set to 0 it gives the signal back). For the loudness and the clicks of an artefact on a
 * steady tone, or of a crackle above a tone.
 */
export const partResidual = (channels: Channels, sampleRate: number, isOwn: OwnPart): Float32Array[] => {
  const size = HARMONIC_FRAME_FACTOR * modelFrame(sampleRate)
  const hop = size / 4
  const fft = createFft(size)
  const window = windowOf('blackman-harris', size)
  const frame = new Float64Array(size)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  const back = new Float64Array(size)
  const binHz = sampleRate / size
  return channels.map((channel) => {
    const out = new Float64Array(channel.length)
    const weight = new Float64Array(channel.length)
    for (let start = -size + hop; start < channel.length; start += hop) {
      windowedFrame(channel, start, window, frame)
      fft.forward(frame, re, im)
      const centre = (start + size / 2) / sampleRate
      for (let k = 0; k < fft.bins; k++) {
        if (isOwn(k * binHz, centre, binHz)) {
          re[k] = 0
          im[k] = 0
        }
      }
      fft.inverse(re, im, back)
      for (let n = 0; n < size; n++) {
        const at = start + n
        if (at < 0 || at >= out.length) continue
        out[at] = (out[at] as number) + (back[n] as number)
        weight[at] = (weight[at] as number) + (window[n] as number)
      }
    }
    return Float32Array.from(out, (value, n) => value / Math.max(1e-12, weight[n] as number))
  })
}

/** What a signal holds off the harmonics of `fundamentalAt`, as a signal (`partResidual`): for the loudness and clicks of an artefact on a steady tone. */
export const offHarmonicResidual = (channels: Channels, sampleRate: number, fundamentalAt: (seconds: number) => number): Float32Array[] => partResidual(channels, sampleRate, harmonicPart(fundamentalAt))

// ---------------------------------------------------------------------------------------------------------------------------------
// Clicks

/** The window the click detector reads the corner's energy in, and its hop. */
export const CLICK_WINDOW_SECONDS = 0.001
const CLICK_HOP_SECONDS = 0.0005
/** The span either side of a window it is compared with, and the part next to it left out (the click's own spread). */
export const CLICK_SURROUND_SECONDS = 0.01
const CLICK_GAP_SECONDS = 0.001
/**
 * A window whose corner energy stands this far over the loudest window of the 20 ms around it is a click. 10 dB: ten times the
 * energy of anything near it, which nothing around masks (a sound masks a burst just after it only when the burst is well under
 * it); a 1 kHz sine gated on at its peak stands about 25 dB out and one gated at a zero crossing about 5 dB (`hearing.test.ts`),
 * a 5 ms raised-cosine fade under 1 dB, and a band-limited saw's own edges 0.
 */
export const CLICK_PROMINENCE_DB = 10
/**
 * Silence, as far as the click detector is concerned: the RMS of the corner over a window that counts as nothing. A click into
 * silence must stand 10 dB over it, −70 dBFS RMS over 1 ms (a step of −56 dBFS): at the assumed playback level a 1 ms burst of
 * about 27 dB SPL, near the threshold of hearing of a burst so short (the threshold of a steady sound, near 0 to 5 dB SPL,
 * rises about 10 dB for each tenfold shortening under 200 ms, so about 23 dB at 1 ms).
 */
export const CLICK_FLOOR_DBFS = -80
/** A stretch quieter than this, RMS over 10 ms, is silence (a click's surroundings, file health's gaps): 20 dB SPL at the playback level. */
export const SILENCE_DBFS = -80
/** Events closer than this are one click. */
const CLICK_MERGE_SECONDS = 0.005
/**
 * The lengths of burst the detector reads, seconds. At 1 ms a burst longer than about 2 ms fills the surround it is compared with
 * and stands out of nothing (a 5 ms burst of noise at −40 dBFS read 0 clicks into silence and 0.8 dB over a −50 dBFS pad). At each
 * longer length the window is that long and is compared with the windows of the same length that do not overlap it, a gap of 1 ms
 * on, over the 10 ms beyond, on both sides: so a burst up to that long stands out of what is before and after it, and a sound
 * that starts and goes on does not (what comes after it is as bright). 20 ms is about where a burst stops being a tick and is
 * heard as a short sound with its own colour.
 */
const CLICK_BURST_SECONDS = [0.005, 0.02] as const

/** Where a click sits: in sound, at a start from silence, at a stop into silence, or alone in silence. */
export type ClickKind = 'within' | 'onset' | 'offset' | 'isolated'

export interface ClickReading {
  readonly frame: number
  readonly seconds: number
  /** The largest jump between neighbouring frames near it, and the largest second difference (the corner), dBFS. */
  readonly stepDbfs: number
  readonly cornerDbfs: number
  /** How far its 1 ms of corner energy stands over the loudest 1 ms of the 20 ms around it, dB. */
  readonly prominenceDb: number
  readonly isClick: boolean
}

export interface Click extends ClickReading {
  readonly kind: ClickKind
}

export interface ClickScan {
  /** The reading near `seconds`: the most prominent window whose centre is within `radiusSeconds`, the step and corner within it. */
  at(seconds: number, radiusSeconds?: number): ClickReading
  /** Every click between two times (the whole signal by default), in order. */
  clicks(fromSeconds?: number, toSeconds?: number): Click[]
}

/** The click detector over one channel (see the top of the file). */
export const scanClicks = (signal: ArrayLike<number>, sampleRate: number): ClickScan => {
  const n = signal.length
  const x = (i: number): number => (i >= 0 && i < n ? (signal[i] as number) : 0)
  // The corner (and the step) from frame 0 to two frames past the end, silence around the signal.
  const span = n + 2
  const corner = new Float64Array(span)
  const step = new Float64Array(span)
  for (let i = 0; i < span; i++) {
    corner[i] = Math.abs(x(i) - 2 * x(i - 1) + x(i - 2))
    step[i] = Math.abs(x(i) - x(i - 1))
  }
  const length = Math.max(1, Math.round(CLICK_WINDOW_SECONDS * sampleRate))
  const hop = Math.max(1, Math.round(CLICK_HOP_SECONDS * sampleRate))
  const windows = Math.max(1, Math.ceil(span / hop))
  // The corner's energy from frame 0 up to each frame, so a window of any length is a difference.
  const summed = new Float64Array(span + 1)
  for (let i = 0; i < span; i++) summed[i + 1] = (summed[i] as number) + (corner[i] as number) ** 2
  const energyOf = (from: number, size: number): number => (summed[Math.min(span, Math.max(0, from + size))] as number) - (summed[Math.min(span, Math.max(0, from))] as number)
  const gap = Math.ceil(CLICK_GAP_SECONDS / CLICK_HOP_SECONDS)
  const reach = Math.round(CLICK_SURROUND_SECONDS / CLICK_HOP_SECONDS)
  // Prominence on the grid of 1 ms windows (window w starts at w · hop): at 1 ms against the 20 ms around, leaving out the 1 ms
  // next to it; at each burst length, a window of that length centred where window w is centred, against the windows of that
  // length beyond it on both sides.
  const prominence = new Float64Array(windows)
  // The length of the window that stands out most at each place, frames: a click's extent.
  const extent = new Int32Array(windows).fill(length)
  for (let w = 0; w < windows; w++) {
    const energy = energyOf(w * hop, length)
    let around = length * 10 ** (CLICK_FLOOR_DBFS / 10)
    for (let v = Math.max(0, w - reach); v <= Math.min(windows - 1, w + reach); v++) if (Math.abs(v - w) > gap) around = Math.max(around, energyOf(v * hop, length))
    prominence[w] = dbPower(energy / around)
  }
  for (const burstSeconds of CLICK_BURST_SECONDS) {
    const size = Math.max(length, Math.round(burstSeconds * sampleRate))
    const step = Math.round(size / hop) + gap
    const floor = size * 10 ** (CLICK_FLOOR_DBFS / 10)
    for (let w = 0; w < windows; w++) {
      const start = w * hop + Math.round(length / 2) - Math.round(size / 2)
      const energy = energyOf(start, size)
      if (energy <= 0) continue
      let around = floor
      for (let d = step; d <= step + reach; d++) around = Math.max(around, energyOf(start - d * hop, size), energyOf(start + d * hop, size))
      const standing = dbPower(energy / around)
      if (standing >= CLICK_PROMINENCE_DB && standing > (prominence[w] as number)) extent[w] = size
      prominence[w] = Math.max(prominence[w] as number, standing)
    }
  }
  const centre = (w: number): number => w * hop + length / 2
  const readingAround = (frame: number, radius: number): ClickReading => {
    const low = Math.max(0, frame - radius)
    const high = Math.min(span - 1, frame + radius)
    let best = -Infinity
    for (let w = Math.max(0, Math.floor((low - length / 2) / hop)); w < windows && centre(w) <= high; w++) if (centre(w) >= low) best = Math.max(best, prominence[w] as number)
    let peak = low
    let largestStep = 0
    for (let i = low; i <= high; i++) {
      if ((corner[i] as number) > (corner[peak] as number)) peak = i
      largestStep = Math.max(largestStep, step[i] as number)
    }
    return { frame: peak, seconds: peak / sampleRate, stepDbfs: dbAmplitude(largestStep), cornerDbfs: dbAmplitude(corner[peak] as number), prominenceDb: best, isClick: best >= CLICK_PROMINENCE_DB }
  }
  const silent = (from: number, to: number): boolean => {
    let sum = 0
    for (let i = from; i < to; i++) sum += x(i) ** 2
    return dbPower(sum / Math.max(1, to - from)) < SILENCE_DBFS
  }
  return {
    at: (seconds, radiusSeconds = CLICK_SURROUND_SECONDS) => readingAround(Math.round(seconds * sampleRate), Math.round(radiusSeconds * sampleRate)),
    clicks: (fromSeconds = 0, toSeconds = Infinity) => {
      const found: Click[] = []
      const merge = Math.round(CLICK_MERGE_SECONDS / CLICK_HOP_SECONDS)
      const gapFrames = Math.round(CLICK_GAP_SECONDS * sampleRate)
      const sideFrames = Math.round(CLICK_SURROUND_SECONDS * sampleRate)
      let w = Math.max(0, Math.floor((fromSeconds * sampleRate) / hop))
      const last = Math.min(windows - 1, Math.floor((Math.min(toSeconds, span / sampleRate) * sampleRate) / hop))
      while (w <= last) {
        if ((prominence[w] as number) < CLICK_PROMINENCE_DB) {
          w++
          continue
        }
        let end = w
        for (let v = w + 1; v <= last && v - end <= merge; v++) if ((prominence[v] as number) >= CLICK_PROMINENCE_DB) end = v
        let from = w * hop
        let to = Math.min(span - 1, end * hop + length)
        const reading = readingAround(Math.round((from + to) / 2), Math.ceil((to - from) / 2))
        // The click's extent: each prominent window at the length it stands out at. Silence is read before and after it.
        for (let v = w; v <= end; v++) {
          if ((prominence[v] as number) < CLICK_PROMINENCE_DB) continue
          from = Math.min(from, centre(v) - (extent[v] as number) / 2)
          to = Math.max(to, centre(v) + (extent[v] as number) / 2)
        }
        const quietBefore = silent(Math.round(from) - gapFrames - sideFrames, Math.round(from) - gapFrames)
        const quietAfter = silent(Math.round(to) + gapFrames, Math.round(to) + gapFrames + sideFrames)
        const kind: ClickKind = quietBefore && quietAfter ? 'isolated' : quietBefore ? 'onset' : quietAfter ? 'offset' : 'within'
        found.push({ ...reading, kind })
        w = end + merge + 1
      }
      return found
    },
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Dropouts: a short dip one file of a pair has and the other has not

/**
 * A dropout is a stretch of 0.5 to 10 ms where one file of a lined-up pair falls `DROPOUT_DEPTH_DB` or more under the other while
 * the two agree on both sides of it. It is read against the other file, not against the file's own envelope: a low tone's own
 * waveform dips that far in a millisecond at every zero crossing, and a 1 ms gap in it leaves the analytic envelope nearly whole
 * (the Hilbert transform is not local). So a note's own decay, a tremolo or a gap between two notes, all of which both files have,
 * are not dropouts. Nor is a change that lasts, which does not agree on both sides.
 *
 * 20 dB: within the ear's temporal window of about 8 ms (Moore, Glasberg, Plack and Biswas 1988), a dip that deep is all but a
 * gap. Gaps of 2 to 3 ms are heard in broadband sounds (Plomp 1964), and a hard cut in a tone also splatters into a click. This is a
 * detector of faults, for renders nobody listens to, so the shortest scale (0.5 ms) is under the gaps heard: it errs towards
 * "different". A shallower dip, of 6 to 20 dB for a few milliseconds, is not read (see the top of the file).
 *
 * Agreeing: the difference of the two files over the 10 ms on each side, beyond a 1 ms gap, is `DROPOUT_AGREE_DB` under the
 * signal. 10 dB is a difference of about ±3 dB in level, so two takes of random material, or a lag not lined up, do not agree,
 * and their own dips are not dropouts. The files' own levels in the dip and on its sides must reach `CLICK_FLOOR_DBFS`.
 */
export const DROPOUT_DEPTH_DB = 20
const DROPOUT_AGREE_DB = 10
/** The dip's lengths read. With a 1 ms gap each side, together they cover every dropout from 0.5 to 10 ms. */
const DROPOUT_SCALES_SECONDS = [0.0005, 0.001, 0.002, 0.004, 0.006, 0.008] as const
const DROPOUT_GAP_SECONDS = 0.001
const DROPOUT_SIDE_SECONDS = 0.01
const DROPOUT_HOP_SECONDS = 0.000125

export interface Dropout {
  /** Which file dips: the test (sound the reference has is gone) or the reference (the test fills a dip). */
  readonly file: 'test' | 'reference'
  readonly channel: number
  /** Where the dip window starts, its length, and how far the dipping file is under the other there, dB. */
  readonly seconds: number
  readonly lengthSeconds: number
  readonly depthDb: number
}

/** The dropouts one of two lined-up files has and the other has not (see above), merged within 20 ms, any channel. */
export const dropouts = (reference: Channels, test: Channels, sampleRate: number): Dropout[] => {
  const gap = Math.round(DROPOUT_GAP_SECONDS * sampleRate)
  const side = Math.round(DROPOUT_SIDE_SECONDS * sampleRate)
  const hop = Math.max(1, Math.round(DROPOUT_HOP_SECONDS * sampleRate))
  const floor = 10 ** (CLICK_FLOOR_DBFS / 10)
  const depth = 10 ** (-DROPOUT_DEPTH_DB / 10)
  const agree = 10 ** (-DROPOUT_AGREE_DB / 10)
  const found: Dropout[] = []
  for (let channel = 0; channel < Math.min(reference.length, test.length); channel++) {
    const r = reference[channel] as Float32Array
    const t = test[channel] as Float32Array
    const length = Math.min(r.length, t.length)
    // Prefix sums of each file's energy and of their difference's.
    const sr = new Float64Array(length + 1)
    const st = new Float64Array(length + 1)
    const sd = new Float64Array(length + 1)
    for (let n = 0; n < length; n++) {
      const a = r[n] as number
      const b = t[n] as number
      sr[n + 1] = (sr[n] as number) + a * a
      st[n + 1] = (st[n] as number) + b * b
      sd[n + 1] = (sd[n] as number) + (a - b) * (a - b)
    }
    const mean = (sums: Float64Array, from: number, to: number): number => ((sums[to] as number) - (sums[from] as number)) / (to - from)
    for (const [file, full, dipping] of [
      ['test', sr, st],
      ['reference', st, sr],
    ] as const) {
      const here: Dropout[] = []
      for (const scale of DROPOUT_SCALES_SECONDS) {
        const span = Math.round(scale * sampleRate)
        for (let s = gap + side; s + span + gap + side <= length; s += hop) {
          const whole = mean(full, s, s + span)
          if (whole < floor || mean(dipping, s, s + span) > whole * depth) continue
          const before = mean(full, s - gap - side, s - gap)
          const after = mean(full, s + span + gap, s + span + gap + side)
          if (before < floor || after < floor) continue
          if (mean(sd, s - gap - side, s - gap) > before * agree || mean(sd, s + span + gap, s + span + gap + side) > after * agree) continue
          here.push({ file, channel, seconds: s / sampleRate, lengthSeconds: span / sampleRate, depthDb: dbPower(mean(dipping, s, s + span) / whole) })
        }
      }
      here.sort((a, b) => a.seconds - b.seconds)
      for (const dip of here) {
        const last = found[found.length - 1]
        if (last && last.file === file && last.channel === channel && dip.seconds - last.seconds <= CLICK_MATCH_SECONDS) {
          if (dip.lengthSeconds > last.lengthSeconds) found[found.length - 1] = { ...dip, seconds: last.seconds }
        } else found.push(dip)
      }
    }
  }
  return found.sort((a, b) => a.seconds - b.seconds)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Description of a difference, and tracks over time

/** RMS of the channels between two frames (all of them by default), 20·log10, dBFS. */
export const rmsDb = (channels: Channels, from = 0, to = Infinity): number => {
  let sum = 0
  let count = 0
  for (const channel of channels) {
    const end = Math.min(to, channel.length)
    for (let i = Math.max(0, from); i < end; i++) sum += (channel[i] as number) ** 2
    count += Math.max(0, end - Math.max(0, from))
  }
  return dbPower(count > 0 ? sum / count : 0)
}

/** The largest |sample| of the channels, dBFS. */
export const samplePeakDb = (channels: Channels): number => dbAmplitude(channels.reduce((most, channel) => channel.reduce((m, v) => Math.max(m, Math.abs(v)), most), 0))

/** A long-term spectrum: power per bin averaged over Hann frames and channels, scaled so a sine of amplitude A sums to A² over its lobe. */
export interface Spectrum {
  readonly power: Float64Array
  readonly binHz: number
}

/**
 * The average spectrum of the channels between two frames: Hann frames of `size` every quarter frame, every frame that holds a
 * frame of the span. At a quarter frame the windows' squares add to a constant, so every frame of the span weighs the same. Each
 * frame reads the signal itself, also beyond the span (silence only outside the file), so a span cut from a running sound is not
 * read as if it were cut there: the estimate reaches up to a frame either side of the span, tapered by the window. The frames'
 * power is divided by their windows' squares over the samples inside the file, so a steady sine of amplitude A reads A² over its
 * lobe whatever the span's length, and over a whole file the figure is its mean power.
 */
export const averageSpectrum = (channels: Channels, sampleRate: number, size = 4096, from = 0, to = Infinity): Spectrum => {
  const fft = createFft(size)
  const window = windowOf('hann', size)
  const frame = new Float64Array(size)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  const power = new Float64Array(fft.bins)
  let weight = 0
  for (const channel of channels) {
    const begin = Math.max(0, from)
    const end = Math.min(to, channel.length)
    for (let start = begin - size + size / 4; start < end; start += size / 4) {
      for (let n = 0; n < size; n++) {
        const at = start + n
        const inside = at >= 0 && at < channel.length
        frame[n] = inside ? (channel[at] as number) * (window[n] as number) : 0
        if (inside) weight += (window[n] as number) ** 2
      }
      fft.forward(frame, re, im)
      for (let k = 0; k < fft.bins; k++) power[k] = (power[k] as number) + (re[k] as number) ** 2 + (im[k] as number) ** 2
    }
  }
  // One frame's one-sided |X|² of a sine of amplitude A sums to size · A² · Σw² / 4 over its lobe (Parseval, half the bins).
  const scale = 4 / (size * Math.max(1e-12, weight))
  for (let k = 0; k < fft.bins; k++) power[k] = (power[k] as number) * scale
  return { power, binHz: sampleRate / size }
}

/** The level of the bins from `lowHz` up to (not including) `highHz`, dB of a sine's amplitude (a full-scale sine in the band reads 0). */
export const bandLevelDb = (spectrum: Spectrum, lowHz: number, highHz: number): number => {
  let sum = 0
  for (let k = Math.max(0, Math.ceil(lowHz / spectrum.binHz)); k < spectrum.power.length && k * spectrum.binHz < highHz; k++) sum += spectrum.power[k] as number
  return dbPower(sum)
}

/** The power-weighted mean frequency of the bins between two frequencies, Hz. */
export const spectralCentroidHz = (spectrum: Spectrum, lowHz = 20, highHz = 20000): number => {
  let weighted = 0
  let sum = 0
  for (let k = Math.max(0, Math.ceil(lowHz / spectrum.binHz)); k < spectrum.power.length && k * spectrum.binHz < highHz; k++) {
    weighted += k * spectrum.binHz * (spectrum.power[k] as number)
    sum += spectrum.power[k] as number
  }
  return sum > 0 ? weighted / sum : 0
}

export interface BandLevel {
  /** The nominal centre, Hz (`golden.ts`'s third-octave bands, 40 Hz to 20 kHz). */
  readonly centre: number
  readonly db: number
}

/** The level of each third-octave band of `golden.ts`'s 28. */
export const thirdOctaveLevels = (spectrum: Spectrum, sampleRate: number): BandLevel[] => bandRanges(sampleRate).map((range) => ({ centre: range.centre, db: bandLevelDb(spectrum, range.low, range.high) }))

/** What one file is, for a description: its loudness, levels, centroid and third-octave levels. */
export interface FileDescription {
  readonly loudness: Loudness
  readonly rmsDb: number
  readonly samplePeakDb: number
  readonly centroidHz: number
  readonly thirdOctave: readonly BandLevel[]
  readonly spectrum: Spectrum
}

export const describeFile = (channels: Channels, sampleRate: number): FileDescription => {
  const spectrum = averageSpectrum(channels, sampleRate)
  return {
    loudness: loudness(channels, sampleRate),
    rmsDb: rmsDb(channels),
    samplePeakDb: samplePeakDb(channels),
    centroidHz: spectralCentroidHz(spectrum),
    thirdOctave: thirdOctaveLevels(spectrum, sampleRate),
    spectrum,
  }
}

export interface DifferenceOptions {
  /** A known fundamental, Hz: then `aliasing` reads each file's energy off its harmonics. */
  readonly fundamental?: number
  /** Frames skipped before the aliasing window. */
  readonly settle?: number
}

export interface DifferenceDescription {
  readonly before: FileDescription
  readonly after: FileDescription
  /** After against before, LU and dB. */
  readonly loudnessLu: number
  readonly rmsDb: number
  /** Per third-octave band, after against before (dB). */
  readonly bandsDb: readonly BandLevel[]
  /** `quality.ts`'s aliasing figure of each file's first channel (the window as long as fits, 65536 at most). */
  readonly aliasing?: { readonly before: Aliasing; readonly after: Aliasing }
}

/** The window `aliasing` can read in a signal of `frames` after `settle`: the largest power of two that fits, 65536 at most. */
export const aliasingWindow = (frames: number, settle: number): number => Math.min(65536, 2 ** Math.floor(Math.log2(Math.max(4, frames - settle))))

/** How two renders differ, in figures: for a pair meant to differ (the after brighter, quieter, band-limited). */
export const describeDifference = (before: Channels, after: Channels, sampleRate: number, options: DifferenceOptions = {}): DifferenceDescription => {
  const a = describeFile(before, sampleRate)
  const b = describeFile(after, sampleRate)
  const { fundamental, settle = 0 } = options
  const read = (channels: Channels): Aliasing => {
    const signal = channels[0] as Float32Array
    return aliasing(signal, sampleRate, fundamental as number, { settle, size: aliasingWindow(signal.length, settle) })
  }
  return {
    before: a,
    after: b,
    loudnessLu: b.loudness.integrated - a.loudness.integrated,
    rmsDb: b.rmsDb - a.rmsDb,
    bandsDb: b.thirdOctave.map((band, index) => ({ centre: band.centre, db: band.db - (a.thirdOctave[index] as BandLevel).db })),
    ...(fundamental === undefined ? {} : { aliasing: { before: read(before), after: read(after) } }),
  }
}

export interface Track {
  /** The centre of each window, seconds. */
  readonly seconds: Float64Array
  readonly values: Float64Array
}

/** RMS over windows of `windowSeconds` every `hopSeconds` (the channels together), dBFS. */
export const rmsTrack = (channels: Channels, sampleRate: number, windowSeconds = 0.01, hopSeconds = 0.005): Track => {
  const size = Math.max(1, Math.round(windowSeconds * sampleRate))
  const hop = Math.max(1, Math.round(hopSeconds * sampleRate))
  const frames = framesOf(channels)
  const seconds: number[] = []
  const values: number[] = []
  for (let start = 0; start + size <= frames; start += hop) {
    seconds.push((start + size / 2) / sampleRate)
    values.push(rmsDb(channels, start, start + size))
  }
  return { seconds: Float64Array.from(seconds), values: Float64Array.from(values) }
}

/** The level of a band over time: one Hann frame of `size` every `hop` frames (the channels' power summed), dB of a sine's amplitude as `bandLevelDb`. */
export const bandTrack = (channels: Channels, sampleRate: number, lowHz: number, highHz: number, size = 1024, hop = 256): Track => {
  const frames = framesOf(channels)
  const fft = createFft(size)
  const window = windowOf('hann', size)
  let squares = 0
  for (let n = 0; n < size; n++) squares += (window[n] as number) ** 2
  const frame = new Float64Array(size)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  const binHz = sampleRate / size
  const seconds: number[] = []
  const values: number[] = []
  for (let start = 0; start + size <= frames; start += hop) {
    let sum = 0
    for (const channel of channels) {
      windowedFrame(channel, start, window, frame)
      fft.forward(frame, re, im)
      for (let k = Math.ceil(lowHz / binHz); k < fft.bins && k * binHz < highHz; k++) sum += (re[k] as number) ** 2 + (im[k] as number) ** 2
    }
    seconds.push((start + size / 2) / sampleRate)
    values.push(dbPower((4 * sum) / (size * squares * channels.length)))
  }
  return { seconds: Float64Array.from(seconds), values: Float64Array.from(values) }
}

export interface PitchTrackOptions {
  /** The window, a power of two. */
  readonly size?: number
  readonly hopSeconds?: number
  /** Where to look, Hz (the strongest component otherwise). */
  readonly hint?: number
  readonly fromSeconds?: number
  readonly toSeconds?: number
}

/** The frequency of the tone in windows over time (`quality.ts`'s `frequencyOf`, a fitted sinusoid), Hz; the first channel. */
export const pitchTrack = (channels: Channels, sampleRate: number, options: PitchTrackOptions = {}): Track => {
  const { size = 2048, hopSeconds = 0.02, hint, fromSeconds = 0, toSeconds = Infinity } = options
  const signal = channels[0] as Float32Array
  const hop = Math.max(1, Math.round(hopSeconds * sampleRate))
  const end = Math.min(signal.length, Math.round(toSeconds * sampleRate))
  const seconds: number[] = []
  const values: number[] = []
  for (let start = Math.max(0, Math.round(fromSeconds * sampleRate)); start + size <= end; start += hop) {
    seconds.push((start + size / 2) / sampleRate)
    values.push(frequencyOf(signal, sampleRate, { settle: start, size, ...(hint === undefined ? {} : { hint }) }))
  }
  return { seconds: Float64Array.from(seconds), values: Float64Array.from(values) }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// File health

/** True peak above this would clip a converter or an encoder that reconstructs the wave. */
export const TRUE_PEAK_LIMIT_DBTP = 0
/**
 * A DC offset above this, dBFS, is worth naming: inaudible by itself, but a step of that size when the sound starts or stops in
 * silence, and headroom lost. −60 dBFS: the smallest step the click detector would call a click into silence is −56 dBFS, so an
 * offset under −60 cannot make one.
 */
export const DC_LIMIT_DBFS = -60
/**
 * The offset is read in windows of 100 ms every 50 ms, over the windows with sound (RMS over `SILENCE_DBFS`): the magnitude of
 * their means that nine windows in ten reach (`DC_SHARE`). An offset that stays is in every window; a lopsided hit's mean (a
 * kick's decaying sweep has one) is in the windows the hit covers, and its tail and the time between hits are not. The mean of
 * the whole file read a file of kicks at −49 dBFS whose middle second has no offset at all, and the median of the windows still
 * read the kicks' own tails.
 */
const DC_WINDOW_SECONDS = 0.1
const DC_SHARE = 0.9

/** A channel's lasting offset: the magnitude of the mean nine windows with sound in ten reach (see `DC_WINDOW_SECONDS`), dBFS. */
export const dcOffsetDb = (channel: ArrayLike<number>, sampleRate: number): number => {
  const size = Math.max(1, Math.round(DC_WINDOW_SECONDS * sampleRate))
  const means: number[] = []
  for (let start = 0; start + size <= channel.length; start += Math.max(1, size >> 1)) {
    let sum = 0
    let squares = 0
    for (let i = start; i < start + size; i++) {
      sum += channel[i] as number
      squares += (channel[i] as number) ** 2
    }
    if (dbPower(squares / size) >= SILENCE_DBFS) means.push(sum / size)
  }
  if (means.length === 0) return -Infinity
  const sizes = means.map(Math.abs).sort((x, y) => x - y)
  return dbAmplitude(sizes[Math.floor((1 - DC_SHARE) * (sizes.length - 1))] as number)
}
/**
 * Two channels whose RMS levels differ by more than this, dB, are named. 6 dB moves a centred sound well over halfway towards the
 * louder side (a level difference of about 15 dB between loudspeakers puts it fully at one side): more than a mix's balance drifts
 * by chance.
 */
export const BALANCE_LIMIT_DB = 6
/** The window silence is read in. */
const SILENCE_WINDOW_SECONDS = 0.01

export interface Health {
  readonly channels: number
  readonly seconds: number
  readonly nonFinite: number
  readonly firstNonFinite: { readonly channel: number; readonly frame: number } | null
  readonly samplePeakDb: number
  readonly truePeakDb: number
  /** Each channel's lasting offset (`dcOffsetDb`), dBFS of its magnitude. */
  readonly dcDb: readonly number[]
  /** Nothing in the file passes BS.1770's absolute gate (its loudest 400 ms under −70 LKFS). */
  readonly silent: boolean
  /** Silence (10 ms windows under `SILENCE_DBFS`) at the start, at the end, and the longest stretch between sounds, seconds. */
  readonly leadingSilenceSeconds: number
  readonly trailingSilenceSeconds: number
  readonly longestGapSeconds: number
  /** Every click by the detector, each channel's, in time order. */
  readonly clicks: readonly (Click & { readonly channel: number })[]
  /** Stereo only: left against right RMS, dB, and the correlation of the two over the file. */
  readonly balanceDb?: number
  readonly correlation?: number
  /** What is wrong by the limits above, in words (clicks are listed, not flagged: a drum's attack is one). */
  readonly flags: readonly string[]
}

/** The file's health: whatever its row asks, what a file should not have (see the limits above). */
export const fileHealth = (channels: Channels, sampleRate: number): Health => {
  const frames = framesOf(channels)
  let nonFinite = 0
  let firstNonFinite: Health['firstNonFinite'] = null
  channels.forEach((channel, c) => {
    channel.forEach((value, frame) => {
      if (Number.isFinite(value)) return
      nonFinite++
      if (firstNonFinite === null) firstNonFinite = { channel: c, frame }
    })
  })
  const clean = nonFinite === 0 ? channels : channels.map((channel) => channel.map((value) => (Number.isFinite(value) ? value : 0)))
  const dcDb = clean.map((channel) => dcOffsetDb(channel, sampleRate))
  const window = Math.round(SILENCE_WINDOW_SECONDS * sampleRate)
  const quiet: boolean[] = []
  for (let start = 0; start < frames; start += window) quiet.push(clean.every((channel) => rmsDb([channel], start, Math.min(frames, start + window)) < SILENCE_DBFS))
  const leading = quiet.findIndex((q) => !q)
  const trailing = [...quiet].reverse().findIndex((q) => !q)
  let longestGap = 0
  if (leading >= 0) {
    let run = 0
    for (let i = leading; i < quiet.length - trailing; i++) {
      run = quiet[i] ? run + 1 : 0
      longestGap = Math.max(longestGap, run)
    }
  }
  const all = leading < 0 ? quiet.length : leading
  const clicks = clean.flatMap((channel, c) => scanClicks(channel, sampleRate).clicks().map((click) => ({ ...click, channel: c }))).sort((x, y) => x.frame - y.frame)
  const level = loudness(clean, sampleRate)
  const flags: string[] = []
  const truePeak = truePeakDb(clean)
  if (nonFinite > 0) flags.push(`${nonFinite} non-finite samples`)
  if (truePeak > TRUE_PEAK_LIMIT_DBTP) flags.push(`true peak ${truePeak.toFixed(2)} dBTP, over ${TRUE_PEAK_LIMIT_DBTP}`)
  dcDb.forEach((db, c) => db > DC_LIMIT_DBFS && flags.push(`DC ${db.toFixed(1)} dBFS in channel ${c}`))
  const silent = !(level.momentaryMax > ABSOLUTE_GATE_LKFS)
  if (silent) flags.push('silent')
  const stereo: { balanceDb?: number; correlation?: number } = {}
  if (clean.length === 2) {
    const [left, right] = clean as [Float32Array, Float32Array]
    const balance = rmsDb([left]) - rmsDb([right])
    let lr = 0
    let ll = 0
    let rr = 0
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      lr += (left[i] as number) * (right[i] as number)
      ll += (left[i] as number) ** 2
      rr += (right[i] as number) ** 2
    }
    stereo.balanceDb = balance
    stereo.correlation = ll > 0 && rr > 0 ? lr / Math.sqrt(ll * rr) : 0
    if (Math.abs(balance) > BALANCE_LIMIT_DB) flags.push(`channels ${balance.toFixed(1)} dB apart`)
    if ((rmsDb([left]) < SILENCE_DBFS) !== (rmsDb([right]) < SILENCE_DBFS)) flags.push('one channel silent')
  }
  return {
    channels: channels.length,
    seconds: frames / sampleRate,
    nonFinite,
    firstNonFinite,
    samplePeakDb: samplePeakDb(clean),
    truePeakDb: truePeak,
    dcDb,
    silent,
    leadingSilenceSeconds: (all * window) / sampleRate,
    trailingSilenceSeconds: leading < 0 ? 0 : (trailing * window) / sampleRate,
    longestGapSeconds: (longestGap * window) / sampleRate,
    clicks,
    ...stereo,
    flags,
  }
}
