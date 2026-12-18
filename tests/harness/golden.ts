import { createStft } from '../../src/core'

/*
 * The golden-render comparison of ADR-0012 rules 6-8: pure functions over audio, no files (references.ts does those).
 * In every check the first render is the reference and the second the new one.
 *
 * Three modes.
 *   **Exact** compares samples: the largest absolute difference of any frame, at most 1e-6 (the shorter render padded with zeros,
 *   so a missing tail counts), for a port that must change nothing (I1) and for the harness's own check against the fresh
 *   references. The lengths must agree within one block, and no sample may be non-finite.
 *   **Settled** compares fingerprints, a spectral summary of the sound: per channel, a 4096-frame Hann STFT with a 2048 hop, and in
 *   each column the energy of 28 third-octave bands in dB. A comparison averages the band *power* over groups of 8 columns
 *   (0.34 s), floors every cell at max(-80 dBFS, the loudest band of that group - 50 dB) and clamps both sides there, so a band
 *   that is only noise on both sides cannot fail it and a band that is inaudible on one side only is judged against the floor,
 *   then takes the largest and the mean difference; the largest may be 1 dB. The averaging is what lets a change too small to hear
 *   (1e-4 cent of pitch, float noise) pass: it moves energy between two neighbouring columns, not out of the group.
 *   **Stochastic** is for a render whose patches hold seeded random sources. A reseed changes the slow random modulation, and with it
 *   the whole render's average spectrum, by several dB without being a fault, and I3b retakes such goldens after listening (rule 8).
 *   So this mode is a coarse guard: the whole render's average power per band, under the same floor rule, within 6 dB, the render
 *   finite and audible (the length rule is the content test's). It still catches silence, a muted track, or a level change of 12 dB.
 *   Settled and stochastic both sum the low bands that hold fewer than three FFT bins into one band before they compare (`comparedBands`):
 *   with so few bins a band is a bin or two of window leakage, which moves by 1-2 dB for a change nobody can hear. The
 *   fingerprint keeps all 28 bands.
 *
 * The bands. 28 true third-octave bands, 40 Hz to 20 kHz. Their centres are the exact base-10 ones, 1000 * 10^(k/10) for k = -14
 * ... 13, and neighbouring bands share their edge (10^(1/20) from the centre), so the bands tile the spectrum from 35.5 Hz to
 * 22.4 kHz with no gap. The standard centres (`FINGERPRINT_CENTRES`: 40, 50, 63 ... 16k, 20k Hz) are the labels. The top edge is
 * capped at the Nyquist frequency. At 48 kHz the bins are 11.7 Hz apart, so the lowest bands hold one bin or none: a band with none
 * takes the bin nearest its centre (the 40 Hz band reads bin 3, 35 Hz), which is coarse but repeatable.
 */

export const FINGERPRINT_SIZE = 4096
export const FINGERPRINT_HOP = 2048
/** The nominal third-octave centres, in Hz, from 40 Hz to 20 kHz: the names of the bands. */
export const FINGERPRINT_CENTRES: readonly number[] = [
  40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000, 1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000, 20000,
]
export const FINGERPRINT_BANDS = FINGERPRINT_CENTRES.length
/** 1000 * 10^(k/10) for k = -14 gives the 40 Hz band's centre: 1000 Hz is band 14. */
const BAND_OF_1K = 14
/** A band quieter than this reads as this. */
export const FINGERPRINT_FLOOR_DB = -120
/** Exact mode: the largest absolute difference of any frame. */
export const EXACT_TOLERANCE = 1e-6
/** Settled mode: the largest band difference. */
export const SETTLED_TOLERANCE_DB = 1
/** Stochastic mode, a coarse guard: the largest band difference of the whole-render average spectrum. */
export const STOCHASTIC_TOLERANCE_DB = 6
/** A band that holds fewer FFT bins than this is summed into the low band before settled and stochastic compare. */
export const MERGE_BELOW_BINS = 3
/** The engine's block: two renders of the same length differ by no more than this many frames. */
export const BLOCK_FRAMES = 128
/** Settled mode averages this many columns (0.34 s at 48 kHz) before it compares. */
export const SETTLED_GROUP = 8
/** A cell is floored at this ... */
export const SETTLED_FLOOR_DB = -80
/** ... or this far under the loudest band of its group, whichever is higher. */
export const SETTLED_RANGE_DB = 50
/** A Hann window's equivalent noise bandwidth in bins: the summed power of a sine's main lobe is this times its own power. */
const HANN_NOISE_BANDWIDTH = 1.5

/** The audio of a render: one array per channel, all the same length. */
export type Channels = readonly Float32Array[]

/** The first sample that is NaN or infinite. */
export interface NonFinite {
  readonly channel: number
  readonly frame: number
}

const firstNonFinite = (audio: Channels): NonFinite | null => {
  for (let channel = 0; channel < audio.length; channel++) {
    const samples = audio[channel] as Float32Array
    for (let frame = 0; frame < samples.length; frame++) if (!Number.isFinite(samples[frame])) return { channel, frame }
  }
  return null
}

const seconds = (frame: number, sampleRate: number): string => `${(frame / sampleRate).toFixed(3)} s`
const level = (value: number): string => (Number.isFinite(value) ? `${value.toFixed(2)} dB` : `${value}`)
const db = (ratio: number): number => (ratio > 0 ? 20 * Math.log10(ratio) : -Infinity)

// ---- Exact

export interface ChannelDifference {
  /** The largest absolute difference over the compared frames. */
  readonly maxAbs: number
  /** The first frame where it is reached. */
  readonly atFrame: number
  /** The level of the new render against the reference, 20 log10 (rms new / rms reference): 0 when both are silent, infinite when only one is. */
  readonly rmsDb: number
  /** The level of the difference itself, 20 log10 of its rms, in dBFS: -Infinity when there is none. */
  readonly residualDb: number
}

export interface AudioComparison {
  readonly framesA: number
  readonly framesB: number
  /** The frames compared: the longer length, the shorter render padded with zeros. */
  readonly compared: number
  /** The lengths differ by no more than `blockFrames`. */
  readonly lengthsAgree: boolean
  readonly channels: readonly ChannelDifference[]
  readonly maxAbs: number
  /** The channel and frame of `maxAbs`. */
  readonly worstChannel: number
  readonly worstFrame: number
  /** The first non-finite sample of the reference, and of the new render. A difference involving one is NaN, so it is reported apart. */
  readonly nonFiniteA: NonFinite | null
  readonly nonFiniteB: NonFinite | null
}

/**
 * The difference of the reference `a` and the new render `b`, per channel, over the longer length: the shorter one is padded with
 * zeros, so a tail that one has and the other lacks is compared too. `lengthsAgree` says whether the lengths are within one block.
 */
export const compareAudio = (a: Channels, b: Channels, blockFrames = BLOCK_FRAMES): AudioComparison => {
  if (a.length !== b.length) throw new Error(`The renders have ${a.length} and ${b.length} channels`)
  const framesA = a[0]?.length ?? 0
  const framesB = b[0]?.length ?? 0
  const compared = Math.max(framesA, framesB)
  const channels = a.map((left, channel): ChannelDifference => {
    const right = b[channel] as Float32Array
    let maxAbs = 0
    let atFrame = 0
    let sumA = 0
    let sumB = 0
    let sumDiff = 0
    for (let i = 0; i < compared; i++) {
      const x = i < framesA ? (left[i] as number) : 0
      const y = i < framesB ? (right[i] as number) : 0
      const diff = Math.abs(x - y)
      if (diff > maxAbs) {
        maxAbs = diff
        atFrame = i
      }
      sumA += x * x
      sumB += y * y
      sumDiff += diff * diff
    }
    const rmsA = Math.sqrt(sumA / Math.max(1, compared))
    const rmsB = Math.sqrt(sumB / Math.max(1, compared))
    const rmsDb = rmsA === 0 && rmsB === 0 ? 0 : rmsA === 0 ? Infinity : db(rmsB / rmsA)
    return { maxAbs, atFrame, rmsDb, residualDb: db(Math.sqrt(sumDiff / Math.max(1, compared))) }
  })
  let worstChannel = 0
  channels.forEach((channel, index) => {
    if (channel.maxAbs > (channels[worstChannel] as ChannelDifference).maxAbs) worstChannel = index
  })
  const worst = channels[worstChannel]
  return {
    framesA,
    framesB,
    compared,
    lengthsAgree: Math.abs(framesA - framesB) <= blockFrames,
    channels,
    maxAbs: worst?.maxAbs ?? 0,
    worstChannel,
    worstFrame: worst?.atFrame ?? 0,
    nonFiniteA: firstNonFinite(a),
    nonFiniteB: firstNonFinite(b),
  }
}

// ---- Bands and fingerprints

export interface BandRange {
  /** The nominal centre, in Hz: what the band is called. */
  readonly centre: number
  readonly low: number
  readonly high: number
}

/** The 29 edges of the 28 bands: the exact centre of band k is 1000 * 10^((k - 14) / 10) and its edges are half a step either side. */
const bandEdges = (sampleRate: number): number[] =>
  Array.from({ length: FINGERPRINT_BANDS + 1 }, (_, index) => Math.min(1000 * 10 ** ((index - BAND_OF_1K - 0.5) / 10), sampleRate / 2))

/** Each band's edges at a sample rate; band k's upper edge is band k + 1's lower edge, and the top one is capped at the Nyquist frequency. */
export const bandRanges = (sampleRate: number): BandRange[] => {
  const edges = bandEdges(sampleRate)
  return FINGERPRINT_CENTRES.map((centre, band) => ({ centre, low: edges[band] as number, high: edges[band + 1] as number }))
}

/** A centre as a name: `800 Hz`, `1 kHz`, `1.25 kHz`. */
export const bandName = (centre: number): string => (centre < 1000 ? `${centre} Hz` : `${centre / 1000} kHz`)

/** For each band, the bins of the STFT (of `FINGERPRINT_SIZE`) whose frequency falls in it, with none taken for a band that holds none. */
const ownBins = (sampleRate: number): number[][] => {
  const ranges = bandRanges(sampleRate)
  const bins = FINGERPRINT_SIZE / 2 + 1
  const spacing = sampleRate / FINGERPRINT_SIZE
  const found: number[][] = ranges.map(() => [])
  for (let bin = 0; bin < bins; bin++) {
    const frequency = bin * spacing
    const band = ranges.findIndex((range, index) => frequency >= range.low && (frequency < range.high || (index === FINGERPRINT_BANDS - 1 && frequency <= range.high)))
    if (band >= 0) (found[band] as number[]).push(bin)
  }
  return found
}

/** For each band, the bins of the STFT (of `FINGERPRINT_SIZE`) whose frequency falls in it; a band without one takes the bin nearest its centre. */
export const bandBins = (sampleRate: number): number[][] => {
  const ranges = bandRanges(sampleRate)
  const bins = FINGERPRINT_SIZE / 2 + 1
  const spacing = sampleRate / FINGERPRINT_SIZE
  return ownBins(sampleRate).map((own, band) => (own.length > 0 ? own : [Math.min(bins - 1, Math.round((ranges[band] as BandRange).centre / spacing))]))
}

/** A band as settled and stochastic mode compare it: one third-octave band, or the low bands summed. */
export interface ComparedBand {
  /** The first and last band (index) it holds. */
  readonly first: number
  readonly last: number
  /** `1 kHz`, or `40-125 Hz` for several. */
  readonly name: string
}

/**
 * The bands as compared at a sample rate: the run of bands from the bottom that each hold fewer than `minBins` FFT bins (their
 * own, not the nearest one a band without any borrows) is summed into one low band, and every other band stands alone, a thin top
 * band that the Nyquist frequency caps included. At 48 kHz and the default three bins that is 40 to 100 Hz (the 40 Hz band
 * holds none, 50 one, 63 two, 80 one, 100 two, 125 three); at 44.1 kHz it is the same.
 */
export const comparedBands = (sampleRate: number, minBins = MERGE_BELOW_BINS): ComparedBand[] => {
  const counts = ownBins(sampleRate).map((own) => own.length)
  let top = -1
  while (top + 1 < counts.length && (counts[top + 1] as number) < minBins) top++
  const names = FINGERPRINT_CENTRES.map(bandName)
  const single = (band: number): ComparedBand => ({ first: band, last: band, name: names[band] as string })
  if (top < 1) return FINGERPRINT_CENTRES.map((_, band) => single(band))
  const low: ComparedBand = { first: 0, last: top, name: `${FINGERPRINT_CENTRES[0]}\u2013${bandName(FINGERPRINT_CENTRES[top] as number)}` }
  return [low, ...FINGERPRINT_CENTRES.slice(top + 1).map((_, offset) => single(top + 1 + offset))]
}

/**
 * A render's spectral summary. `channels[c]` holds `frames` columns of 28 bands, column after column, as integers in tenths of
 * a dB (an `Int16Array` reads -1200 to 0 and beyond); column `k` is centred on frame `k * FINGERPRINT_HOP`. A band's level is
 * the power of the bins whose frequency falls in it, in dB against a full-scale sine (a sine of amplitude 1 reads 0 dB in the
 * band that holds it, as long as the band is wide enough for the window's main lobe, which the lowest ones are not).
 */
export interface Fingerprint {
  readonly sampleRate: number
  readonly frames: number
  readonly channels: readonly Int16Array[]
  /** Set by `fingerprint` when the audio had a non-finite sample (which was read as 0); never stored in a file. */
  readonly nonFinite?: NonFinite
}

export const fingerprint = (audio: Channels, sampleRate: number): Fingerprint => {
  const bad = firstNonFinite(audio)
  const length = audio[0]?.length ?? 0
  const frames = Math.ceil(length / FINGERPRINT_HOP)
  const stft = createStft({ size: FINGERPRINT_SIZE, hop: FINGERPRINT_HOP, window: 'hann' })
  const bands = bandBins(sampleRate)
  const magnitudes = new Float64Array(stft.bins)
  const channels = audio.map((source) => {
    // A non-finite sample would spread over the whole column; it is read as silence and reported apart.
    const channel = bad ? source.map((value) => (Number.isFinite(value) ? value : 0)) : source
    const tenths = new Int16Array(frames * FINGERPRINT_BANDS)
    for (let frame = 0; frame < frames; frame++) {
      stft.magnitudes(channel, frame * FINGERPRINT_HOP, magnitudes)
      for (let band = 0; band < FINGERPRINT_BANDS; band++) {
        let power = 0
        for (const bin of bands[band] as number[]) power += 10 ** ((magnitudes[bin] as number) / 10)
        const level = power > 0 ? 10 * Math.log10(power / HANN_NOISE_BANDWIDTH) : -Infinity
        tenths[frame * FINGERPRINT_BANDS + band] = Math.round(Math.max(FINGERPRINT_FLOOR_DB, level) * 10)
      }
    }
    return tenths
  })
  return bad ? { sampleRate, frames, channels, nonFinite: bad } : { sampleRate, frames, channels }
}

/** Where two fingerprints differ most. */
export interface BandDifference {
  readonly channel: number
  /** The first column of the group (settled), or 0 (stochastic, which has no time). */
  readonly frame: number
  readonly timeSeconds: number
  /** The first third-octave band it holds (index into `FINGERPRINT_CENTRES`). */
  readonly band: number
  /** What the band is called: `1 kHz`, or `40-125 Hz` for the low bands summed. */
  readonly name: string
  /** The two levels in dB, as compared: averaged, and clamped at the floor. */
  readonly aDb: number
  readonly bDb: number
}

export interface FingerprintComparison {
  readonly framesA: number
  readonly framesB: number
  /** The cells (channel, group, band) that counted: above the floor on at least one side. */
  readonly compared: number
  readonly maxDb: number
  readonly meanDb: number
  /** Null when nothing counted. */
  readonly worst: BandDifference | null
}

const powerDb = (power: number): number => (power > 0 ? 10 * Math.log10(power) : -Infinity)

/**
 * The power of `group` columns from `first` of one channel of a fingerprint, averaged over `group` (a column past the end is
 * silent), per compared band: the bands of `bands` summed where one holds several.
 */
const meanPower = (print: Fingerprint, channel: number, first: number, group: number, bands: readonly ComparedBand[], out: Float64Array): void => {
  const data = print.channels[channel] as Int16Array
  out.fill(0)
  for (let frame = first; frame < Math.min(print.frames, first + group); frame++) {
    bands.forEach((compared, index) => {
      for (let band = compared.first; band <= compared.last; band++) out[index] = (out[index] as number) + 10 ** ((data[frame * FINGERPRINT_BANDS + band] as number) / 100)
    })
  }
  for (let index = 0; index < bands.length; index++) out[index] = (out[index] as number) / group
}

const sameKind = (a: Fingerprint, b: Fingerprint): void => {
  if (a.sampleRate !== b.sampleRate) throw new Error(`The fingerprints are at ${a.sampleRate} and ${b.sampleRate} Hz`)
  if (a.channels.length !== b.channels.length) throw new Error(`The fingerprints have ${a.channels.length} and ${b.channels.length} channels`)
}

/** Accumulates the cells of a comparison: levels `x` and `y` in dB, each cell floored at max(floor, the loudest of both - range) and clamped there. */
class Cells {
  constructor(
    private readonly bands: readonly ComparedBand[],
    private readonly floorDb: number,
    private readonly rangeDb: number,
  ) {}

  compared = 0
  sum = 0
  max = 0
  worst: BandDifference | null = null

  /** One group's bands (powers of the reference and the new render): floors them against the group's loudest band, and counts each cell. */
  add(a: Float64Array, b: Float64Array, where: (band: ComparedBand, x: number, y: number) => BandDifference): void {
    let top = -Infinity
    for (let index = 0; index < this.bands.length; index++) top = Math.max(top, powerDb(a[index] as number), powerDb(b[index] as number))
    const floor = Math.max(this.floorDb, top - this.rangeDb)
    for (let index = 0; index < this.bands.length; index++) {
      const x = Math.max(powerDb(a[index] as number), floor)
      const y = Math.max(powerDb(b[index] as number), floor)
      if (x <= floor && y <= floor) continue
      const diff = Math.abs(x - y)
      this.compared++
      this.sum += diff
      if (this.worst === null || diff > this.max) {
        this.max = diff
        this.worst = where(this.bands[index] as ComparedBand, x, y)
      }
    }
  }
}

/** How a comparison floors and merges; the defaults are the modes' own. */
export interface CompareOptions {
  /** Settled only: the columns averaged. */
  readonly group?: number
  readonly floorDb?: number
  readonly rangeDb?: number
  /** Bands holding fewer FFT bins than this are summed into the low band. */
  readonly minBins?: number
}

/**
 * Settled mode's difference between the reference `a` and the new fingerprint `b`: the band power averaged over groups of
 * `SETTLED_GROUP` columns, the low bands summed (`comparedBands`), each cell floored and clamped (see the top of this file), then the
 * largest and the mean difference over the cells that count. When one render is shorter, its missing columns are silent, so a tail
 * that only one has is a difference. Throws when the fingerprints are not of the same kind (sample rate, channel count): that is
 * a mistake, not a moved sound.
 */
export const compareFingerprints = (a: Fingerprint, b: Fingerprint, options: CompareOptions = {}): FingerprintComparison => {
  sameKind(a, b)
  const group = options.group ?? SETTLED_GROUP
  const bands = comparedBands(a.sampleRate, options.minBins)
  const groups = Math.ceil(Math.max(a.frames, b.frames) / group)
  const powerA = new Float64Array(bands.length)
  const powerB = new Float64Array(bands.length)
  const cells = new Cells(bands, options.floorDb ?? SETTLED_FLOOR_DB, options.rangeDb ?? SETTLED_RANGE_DB)
  for (let channel = 0; channel < a.channels.length; channel++) {
    for (let index = 0; index < groups; index++) {
      const first = index * group
      meanPower(a, channel, first, group, bands, powerA)
      meanPower(b, channel, first, group, bands, powerB)
      cells.add(powerA, powerB, (band, x, y) => ({ channel, frame: first, timeSeconds: (first * FINGERPRINT_HOP) / a.sampleRate, band: band.first, name: band.name, aDb: x, bDb: y }))
    }
  }
  return { framesA: a.frames, framesB: b.frames, compared: cells.compared, maxDb: cells.max, meanDb: cells.compared > 0 ? cells.sum / cells.compared : 0, worst: cells.worst }
}

/**
 * Stochastic mode's difference: the average power of each band over the whole render (each render over its own length), per channel,
 * the low bands summed, floored and clamped as in `compareFingerprints`.
 */
export const compareSpectra = (a: Fingerprint, b: Fingerprint, options: CompareOptions = {}): FingerprintComparison => {
  sameKind(a, b)
  const bands = comparedBands(a.sampleRate, options.minBins)
  const powerA = new Float64Array(bands.length)
  const powerB = new Float64Array(bands.length)
  const cells = new Cells(bands, options.floorDb ?? SETTLED_FLOOR_DB, options.rangeDb ?? SETTLED_RANGE_DB)
  for (let channel = 0; channel < a.channels.length; channel++) {
    meanPower(a, channel, 0, Math.max(1, a.frames), bands, powerA)
    meanPower(b, channel, 0, Math.max(1, b.frames), bands, powerB)
    cells.add(powerA, powerB, (band, x, y) => ({ channel, frame: 0, timeSeconds: 0, band: band.first, name: band.name, aDb: x, bDb: y }))
  }
  return { framesA: a.frames, framesB: b.frames, compared: cells.compared, maxDb: cells.max, meanDb: cells.compared > 0 ? cells.sum / cells.compared : 0, worst: cells.worst }
}

/** Whether the render sounds: some band's average power over the whole render is above the floor of -80 dBFS. */
export const isAudible = (print: Fingerprint): boolean => {
  const bands = comparedBands(print.sampleRate)
  const power = new Float64Array(bands.length)
  for (let channel = 0; channel < print.channels.length; channel++) {
    meanPower(print, channel, 0, Math.max(1, print.frames), bands, power)
    if (power.some((value) => powerDb(value) > SETTLED_FLOOR_DB)) return true
  }
  return false
}

// ---- Alignment

/**
 * The lag, in frames within `maxLag`, at which the new render best lines up with the reference: the `lag` for which new[n + lag] is
 * most like reference[n], by cross-correlation of the channels' sum. A tie goes to 0, then to the smaller lag, the positive one
 * before the negative (0, 1, -1, 2, -2 ...), as with a periodic signal; silence has lag 0.
 */
export const findLag = (reference: Channels, fresh: Channels, maxLag = BLOCK_FRAMES): number => {
  const length = Math.min(reference[0]?.length ?? 0, fresh[0]?.length ?? 0)
  if (length <= 2 * maxLag) return 0
  const sum = (audio: Channels): Float32Array => Float32Array.from({ length }, (_, n) => audio.reduce((total, channel) => total + (channel[n] as number), 0))
  const a = sum(reference)
  const b = sum(fresh)
  let best = 0
  let bestScore = -Infinity
  const order = [0]
  for (let lag = 1; lag <= maxLag; lag++) order.push(lag, -lag)
  for (const lag of order) {
    let score = 0
    for (let n = maxLag; n < length - maxLag; n++) score += (a[n] as number) * (b[n + lag] as number)
    if (score > bestScore) {
      bestScore = score
      best = lag
    }
  }
  return best
}

/** The new render moved earlier by `lag` frames (later when negative), the same length, the ends filled with silence: new[n + lag] becomes [n]. */
export const alignBy = (fresh: Channels, lag: number): Float32Array[] =>
  fresh.map((channel) => {
    const out = new Float32Array(channel.length)
    if (lag >= 0) out.set(channel.subarray(Math.min(lag, channel.length)))
    else out.set(channel.subarray(0, Math.max(0, channel.length + lag)), -lag)
    return out
  })

// ---- The checks

export type GoldenMode = 'exact' | 'settled' | 'stochastic'

/** The outcome of one check: `value` is the largest absolute difference (exact) or band difference in dB (settled, stochastic), against `limit`. */
export interface GoldenCheck {
  readonly mode: GoldenMode
  readonly id: string
  readonly pass: boolean
  readonly value: number
  readonly limit: number
  /** One line: the numbers when it passes, and when it fails which channel, time and band moved most. */
  readonly message: string
}

const nonFiniteMessage = (id: string, mode: GoldenMode, sampleRate: number, reference: NonFinite | null | undefined, fresh: NonFinite | null | undefined): string | null => {
  const found = reference ? { which: 'reference', ...reference } : fresh ? { which: 'new render', ...fresh } : null
  return found ? `${id}: ${mode}: the ${found.which} has a non-finite sample, channel ${found.channel} at ${seconds(found.frame, sampleRate)} (frame ${found.frame})` : null
}

/**
 * Exact mode: the reference `a` and the new render `b` have the lengths within a block, only finite samples, and no frame differs by
 * more than `tolerance` (the shorter padded with zeros). `sampleRate` only words the time in the message.
 */
export const checkExact = (id: string, a: Channels, b: Channels, sampleRate: number, tolerance = EXACT_TOLERANCE): GoldenCheck => {
  const result = compareAudio(a, b)
  const base = { mode: 'exact' as const, id, value: result.maxAbs, limit: tolerance }
  const bad = nonFiniteMessage(id, 'exact', sampleRate, result.nonFiniteA, result.nonFiniteB)
  if (bad) return { ...base, value: Infinity, pass: false, message: bad }
  if (!result.lengthsAgree) {
    return { ...base, pass: false, message: `${id}: exact: the lengths differ, ${result.framesA} against ${result.framesB} frames (more than the ${BLOCK_FRAMES} of a block)` }
  }
  const worst = result.channels[result.worstChannel] as ChannelDifference | undefined
  const rms = `rms ${level(worst?.rmsDb ?? 0)}, residual ${level(worst?.residualDb ?? -Infinity)}`
  if (result.maxAbs > tolerance) {
    const where = `channel ${result.worstChannel} moved most, by ${result.maxAbs.toExponential(2)} at ${seconds(result.worstFrame, sampleRate)} (frame ${result.worstFrame})`
    return { ...base, pass: false, message: `${id}: exact: ${where}; limit ${tolerance.toExponential(0)}; ${rms}` }
  }
  return { ...base, pass: true, message: `${id}: exact: max abs ${result.maxAbs.toExponential(2)} within ${tolerance.toExponential(0)}; ${rms}` }
}

const verdict = (id: string, mode: 'settled' | 'stochastic', result: FingerprintComparison, limitDb: number, note: string): GoldenCheck => {
  const base = { mode, id, value: result.maxDb, limit: limitDb }
  const lengths = result.framesA === result.framesB ? '' : `; ${result.framesB - result.framesA > 0 ? '+' : ''}${result.framesB - result.framesA} columns against the reference`
  const summary = `max band difference ${result.maxDb.toFixed(1)} dB, mean ${result.meanDb.toFixed(2)} dB over ${result.compared} bands${note}${lengths}`
  if (result.maxDb > limitDb && result.worst) {
    const { worst } = result
    const at = mode === 'settled' ? `, at ${worst.timeSeconds.toFixed(3)} s` : ''
    const where = `channel ${worst.channel} moved most${at} in band ${worst.name}, ${worst.aDb.toFixed(1)} to ${worst.bDb.toFixed(1)} dBFS (reference to new)`
    return { ...base, pass: false, message: `${id}: ${mode}: ${summary} (limit ${limitDb} dB); ${where}` }
  }
  return { ...base, pass: true, message: `${id}: ${mode}: ${summary} (limit ${limitDb} dB)` }
}

/**
 * Settled mode: no band of the group-averaged, floored fingerprints differs by more than `limitDb`. `a` is the reference and `b` the
 * new one. `lag` is the alignment that was applied to the new render first (see `findLag`), only reported. Lengths are reported, not failed on.
 */
export const checkSettled = (id: string, a: Fingerprint, b: Fingerprint, limitDb = SETTLED_TOLERANCE_DB, lag?: number): GoldenCheck => {
  const bad = nonFiniteMessage(id, 'settled', a.sampleRate, a.nonFinite, b.nonFinite)
  if (bad) return { mode: 'settled', id, pass: false, value: Infinity, limit: limitDb, message: bad }
  return verdict(id, 'settled', compareFingerprints(a, b), limitDb, lag === undefined ? '' : `, aligned by ${lag} frames`)
}

/**
 * Stochastic mode, a coarse guard: the new render is finite and audible, and no band of the whole-render average spectrum differs
 * from the reference by more than `limitDb` (`STOCHASTIC_TOLERANCE_DB`). `a` is the reference and `b` the new one. The length rule
 * is the caller's (it has the sample counts).
 */
export const checkStochastic = (id: string, a: Fingerprint, b: Fingerprint, limitDb = STOCHASTIC_TOLERANCE_DB): GoldenCheck => {
  const bad = nonFiniteMessage(id, 'stochastic', a.sampleRate, a.nonFinite, b.nonFinite)
  if (bad) return { mode: 'stochastic', id, pass: false, value: Infinity, limit: limitDb, message: bad }
  if (!isAudible(b)) return { mode: 'stochastic', id, pass: false, value: Infinity, limit: limitDb, message: `${id}: stochastic: the new render is silent (no band above ${SETTLED_FLOOR_DB} dBFS on average)` }
  return verdict(id, 'stochastic', compareSpectra(a, b), limitDb, '')
}
