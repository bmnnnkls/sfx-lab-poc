import { describe, expect, it } from 'vitest'
import { renderProject } from '../../src/core'
import { referenceCases } from './cpu-presets'
import {
  BLOCK_FRAMES,
  EXACT_TOLERANCE,
  FINGERPRINT_BANDS,
  FINGERPRINT_CENTRES,
  FINGERPRINT_FLOOR_DB,
  FINGERPRINT_HOP,
  MERGE_BELOW_BINS,
  SETTLED_TOLERANCE_DB,
  STOCHASTIC_TOLERANCE_DB,
  type Fingerprint,
  alignBy,
  bandBins,
  bandName,
  bandRanges,
  comparedBands,
  checkExact,
  checkSettled,
  checkStochastic,
  compareAudio,
  compareFingerprints,
  compareSpectra,
  findLag,
  fingerprint,
  isAudible,
} from './golden'
import { bounceOptions, phraseProjectFor } from './references'

const SAMPLE_RATE = 48000

/** `seconds` of a sine, the same in both channels. */
const sine = (frequency: number, amplitude: number, seconds: number): Float32Array =>
  Float32Array.from({ length: Math.round(seconds * SAMPLE_RATE) }, (_, n) => amplitude * Math.sin((2 * Math.PI * frequency * n) / SAMPLE_RATE))

/** `seconds` of a sine at any sample rate. */
const sineAt = (rate: number, frequency: number, amplitude: number, seconds: number): Float32Array =>
  Float32Array.from({ length: Math.round(seconds * rate) }, (_, n) => amplitude * Math.sin((2 * Math.PI * frequency * n) / rate))

/** A fingerprint of 8 equal columns (one group) with the given levels in tenths of a dB by band, the rest at the floor. */
const column = (levels: Record<number, number>): Fingerprint => {
  const tenths = new Int16Array(8 * FINGERPRINT_BANDS).fill(-1200)
  for (let frame = 0; frame < 8; frame++) for (const [band, level] of Object.entries(levels)) tenths[frame * FINGERPRINT_BANDS + Number(band)] = level
  return { sampleRate: SAMPLE_RATE, frames: 8, channels: [tenths] }
}

/** Seeded uniform noise in [-amplitude, amplitude): the same every run. */
const noise = (seed: number, amplitude: number, length: number): Float32Array => {
  let state = seed >>> 0
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return amplitude * ((state / 0x100000000) * 2 - 1)
  })
}

const scaled = (channels: readonly Float32Array[], gain: number): Float32Array[] => channels.map((channel) => channel.map((value) => value * gain))
const dbGain = (db: number): number => 10 ** (db / 20)
/** Adds seeded broadband noise of the given amplitude to every channel. */
const perturbed = (channels: readonly Float32Array[], amplitude: number): Float32Array[] =>
  channels.map((channel, index) => {
    const extra = noise(7 + index, amplitude, channel.length)
    return channel.map((value, n) => value + (extra[n] as number))
  })
/** The audio `lag` frames later (earlier when negative): the same length, the end cut off or the start silent. */
const delayed = (channels: readonly Float32Array[], lag: number): Float32Array[] => alignBy(channels, -lag)

describe('the bands', () => {
  it('are 28 third-octaves at the standard centres, 40 Hz to 20 kHz', () => {
    expect(FINGERPRINT_BANDS).toBe(28)
    expect(FINGERPRINT_CENTRES.slice(0, 5)).toEqual([40, 50, 63, 80, 100])
    expect(FINGERPRINT_CENTRES.slice(-5)).toEqual([8000, 10000, 12500, 16000, 20000])
    expect(FINGERPRINT_CENTRES[14]).toBe(1000)
    expect(bandName(800)).toBe('800 Hz')
    expect(bandName(1000)).toBe('1 kHz')
    expect(bandName(1250)).toBe('1.25 kHz')
  })

  it('take their edges from the exact centres, 1000 * 10^(k/10), half a step either side, shared with the neighbour', () => {
    const ranges = bandRanges(SAMPLE_RATE)
    expect(ranges[14]?.low).toBeCloseTo(1000 * 10 ** -0.05, 6)
    expect(ranges[14]?.high).toBeCloseTo(1000 * 10 ** 0.05, 6)
    expect(ranges[0]?.low).toBeCloseTo(35.48, 2)
    for (let band = 1; band < FINGERPRINT_BANDS; band++) expect(ranges[band]?.low).toBe(ranges[band - 1]?.high)
    // 20 kHz is band 27: its exact centre is 19953 Hz and its upper edge 22387 Hz, under 24 kHz.
    expect(ranges[27]?.high).toBeCloseTo(22387, 0)
    // Capped at the Nyquist frequency where the edge would pass it.
    expect(bandRanges(44100)[27]?.high).toBe(22050)
    expect(bandRanges(32000)[27]?.high).toBe(16000)
  })

  it.each([48000, 44100])('put every bin from the first band\'s lower edge to the last band\'s upper edge in exactly one band at %i Hz', (rate) => {
    const bins = bandBins(rate)
    const ranges = bandRanges(rate)
    const spacing = rate / 4096
    const owners = new Map<number, number>()
    bins.forEach((own) => own.forEach((bin) => owners.set(bin, (owners.get(bin) ?? 0) + 1)))
    for (let bin = 0; bin <= 2048; bin++) {
      const frequency = bin * spacing
      if (frequency >= (ranges[0] as { low: number }).low && frequency <= (ranges[27] as { high: number }).high) expect(owners.get(bin), `bin ${bin} at ${frequency.toFixed(1)} Hz`).toBe(1)
    }
    for (const own of bins) expect(own.length).toBeGreaterThan(0)
  })

  it('leave no gap a tone can hide in: a -20 dBFS tone at 14.1 kHz added to silence fails settled', () => {
    const silence = fingerprint([new Float32Array(SAMPLE_RATE)], SAMPLE_RATE)
    const tone = fingerprint([sine(14100, 0.1, 1)], SAMPLE_RATE)
    const check = checkSettled('tone', silence, tone)
    expect(check.pass).toBe(false)
    expect(check.value).toBeGreaterThan(40)
    expect(check.message).toContain('band 12.5 kHz')
    // Every frequency from 40 Hz to 20 kHz is heard by some band: sweep a tone over them.
    for (const frequency of [41, 47, 100, 1234, 5000, 14000, 14100, 14200, 17000, 19000, 20000]) {
      expect(checkSettled('t', silence, fingerprint([sine(frequency, 0.1, 0.5)], SAMPLE_RATE)).pass, `${frequency} Hz`).toBe(false)
    }
  })

  it('read a sine on a bin at its own level in its own band, in tenths of a dB', () => {
    const frequency = (85 * SAMPLE_RATE) / 4096 // bin 85, 995.1 Hz
    const print = fingerprint([sine(frequency, 0.5, 1)], SAMPLE_RATE)
    expect(print.frames).toBe(Math.ceil(SAMPLE_RATE / FINGERPRINT_HOP))
    expect(print.channels[0]).toBeInstanceOf(Int16Array)
    const band = FINGERPRINT_CENTRES.indexOf(1000)
    const middle = Math.floor(print.frames / 2) * FINGERPRINT_BANDS
    expect((print.channels[0] as Int16Array)[middle + band]! / 10).toBeCloseTo(20 * Math.log10(0.5), 0)
    // Bands further off hold only the window's leakage, far below.
    expect((print.channels[0] as Int16Array)[middle + band + 4]!).toBeLessThan(-800)
    expect((print.channels[0] as Int16Array)[middle + band - 4]!).toBeLessThan(-800)
  })
})

describe('the low bands', () => {
  it('are summed into one when they hold fewer than three FFT bins, the run from the bottom, computed from the sample rate', () => {
    expect(MERGE_BELOW_BINS).toBe(3)
    // At 48 kHz the bins are 11.7 Hz apart: the 40 Hz band holds none, 50 one, 63 two, 80 one, 100 two, 125 three (the run ends).
    const at48 = comparedBands(48000)
    expect(at48).toHaveLength(FINGERPRINT_BANDS - 4)
    expect(at48[0]).toEqual({ first: 0, last: 4, name: '40\u2013100 Hz' })
    expect(at48[1]).toEqual({ first: 5, last: 5, name: '125 Hz' })
    expect(at48.at(-1)).toEqual({ first: 27, last: 27, name: '20 kHz' })
    // At 44.1 kHz they are 10.8 Hz apart: 40, 50 and 63 hold one each, 80 and 100 two, 125 three.
    expect(comparedBands(44100)[0]).toEqual({ first: 0, last: 4, name: '40\u2013100 Hz' })
    // A lower limit stops sooner and a higher one reaches further up; none merges nothing.
    expect(comparedBands(48000, 2)[0]?.name).toBe('40\u201350 Hz')
    expect(comparedBands(48000, 4)[0]?.name).toBe('40\u2013160 Hz')
    expect(comparedBands(48000, 0)).toHaveLength(FINGERPRINT_BANDS)
  })

  it('leave the bands above them alone when the Nyquist frequency caps the top band, as at 32 kHz', () => {
    const at32 = comparedBands(32000)
    // The top band, capped at 16 kHz, holds a single bin there: it stands alone and the rest are not pulled in.
    expect(at32.length).toBeGreaterThan(FINGERPRINT_BANDS - 6)
    expect(at32.at(-1)).toEqual({ first: 27, last: 27, name: '20 kHz' })
    expect(at32[0]?.last).toBeLessThan(4)
    // A 5 kHz partial 36 dB under a 1 kHz sine is a band of its own, and fails.
    const rate = 32000
    const plain = sineAt(rate, 1000, 0.5, 2)
    const partial = Float32Array.from(plain, (value, n) => value + 0.5 * 10 ** (-36 / 20) * Math.sin((2 * Math.PI * 5000 * n) / rate))
    const check = checkSettled('partial', fingerprint([plain], rate), fingerprint([partial], rate))
    expect(check.pass).toBe(false)
    expect(check.value).toBeGreaterThan(5)
    expect(check.message).toContain('in band 5 kHz')
  })

  it('compare as one band: a change in one low band that the others outweigh does not count, and one that matters does', () => {
    // The 1 kHz band at -10 dB, the 40 Hz band at -40, the 50 Hz band at -60 or -57.
    const a = column({ 14: -100, 0: -400, 1: -600 })
    const b = column({ 14: -100, 0: -400, 1: -570 })
    expect(compareFingerprints(a, b, { minBins: 0 }).maxDb).toBeCloseTo(3, 5)
    expect(compareFingerprints(a, b).maxDb).toBeLessThan(0.1)
    // The merged band is named in the message.
    const check = checkSettled('low', a, column({ 14: -100, 0: -350, 1: -600 }))
    expect(check.pass).toBe(false)
    expect(check.message).toContain('in band 40\u2013100 Hz')
    // The merge does not hide a high band.
    expect(checkSettled('high', a, column({ 14: -100, 0: -400, 1: -600, 20: -400 })).pass).toBe(false)
  })
})

describe('the floor', () => {
  it('clamps both sides: a cell at -70 against one at -120 under a floor of -80 is 10 dB, not 50', () => {
    // The loudest band is -30 dB, so the group's floor is max(-80, -30 - 50) = -80.
    const a = column({ 14: -300, 10: -700 })
    const b = column({ 14: -300, 10: -1200 })
    expect(compareFingerprints(a, b).maxDb).toBeCloseTo(10, 6)
    expect(compareFingerprints(b, a).maxDb).toBeCloseTo(10, 6)
    expect(compareSpectra(a, b).maxDb).toBeCloseTo(10, 6)
    expect(compareFingerprints(a, b).worst).toMatchObject({ name: '400 Hz', aDb: expect.closeTo(-70, 6), bDb: expect.closeTo(-80, 6) })
  })

  it('is 50 dB under the loudest band when that is higher than -80, and the stochastic guard has it too', () => {
    // The loudest band is -10 dB, so the floor is -60: a band at -70 and one at -120 both read -60.
    const a = column({ 14: -100, 10: -700 })
    const b = column({ 14: -100, 10: -1200 })
    expect(compareFingerprints(a, b).maxDb).toBe(0)
    expect(compareSpectra(a, b).maxDb).toBe(0)
    // Without the relative floor the same cells are 10 dB apart.
    expect(compareSpectra(a, b, { rangeDb: 500 }).maxDb).toBeCloseTo(10, 6)
    // And the absolute floor of -80: -85 against -79 is 1 dB, not 6.
    expect(checkStochastic('x', column({ 14: -850 }), column({ 14: -790 })).value).toBeCloseTo(1, 6)
  })
})

describe('exact comparison', () => {
  it('compares samples per channel: the largest difference and where, the level, the residual', () => {
    const a = [sine(440, 0.5, 0.2), sine(660, 0.8, 0.2)]
    const result = compareAudio(a, scaled(a, 2))
    expect(result.lengthsAgree).toBe(true)
    expect(result.worstChannel).toBe(1)
    expect(result.maxAbs).toBeCloseTo(0.8, 6)
    expect(result.channels[0]?.rmsDb).toBeCloseTo(6.02, 2)
    expect(result.channels[0]?.residualDb).toBeCloseTo(20 * Math.log10(0.5 / Math.SQRT2), 1)
    expect(result.channels[1]?.maxAbs).toBeCloseTo(0.8, 6)
    const same = compareAudio(a, a)
    expect(same.maxAbs).toBe(0)
    expect(same.channels[0]?.rmsDb).toBe(0)
    expect(same.channels[0]?.residualDb).toBe(-Infinity)
  })

  it('pads the shorter render with zeros, so the extra frames are compared, and fails when the lengths differ by more than a block', () => {
    const a = [sine(440, 0.5, 0.2)]
    const channel = a[0] as Float32Array
    const nearly = [channel.subarray(0, channel.length - BLOCK_FRAMES)]
    const result = compareAudio(a, nearly)
    expect(result.lengthsAgree).toBe(true)
    expect(result.compared).toBe(channel.length)
    // The frames that one has and the other lacks are compared with silence, so a block of signal shows.
    expect(result.maxAbs).toBeGreaterThan(0.1)
    expect(checkExact('x', a, nearly, SAMPLE_RATE).pass).toBe(false)
    // The same cut where the signal is already silent costs nothing.
    const quiet = [Float32Array.from({ length: 4800 }, (_, n) => (n < 4000 ? 0.5 : 0))]
    expect(checkExact('x', quiet, [quiet[0]!.subarray(0, 4800 - BLOCK_FRAMES)], SAMPLE_RATE).pass).toBe(true)
    const short = [channel.subarray(0, channel.length - BLOCK_FRAMES - 1)]
    const check = checkExact('x', a, short, SAMPLE_RATE)
    expect(check.pass).toBe(false)
    expect(check.message).toContain('lengths differ')
    expect(() => compareAudio(a, [...a, ...a])).toThrow('channels')
  })

  it('fails a render with a non-finite sample, on either side, with a message', () => {
    const good = [sine(440, 0.5, 0.2), sine(440, 0.5, 0.2)]
    for (const bad of [NaN, Infinity, -Infinity]) {
      const broken = good.map((channel) => channel.slice())
      ;(broken[1] as Float32Array)[1234] = bad
      const compared = compareAudio(good, broken)
      expect(compared.nonFiniteB).toEqual({ channel: 1, frame: 1234 })
      expect(compared.nonFiniteA).toBeNull()
      const fresh = checkExact('x', good, broken, SAMPLE_RATE)
      expect(fresh.pass).toBe(false)
      expect(fresh.message).toBe('x: exact: the new render has a non-finite sample, channel 1 at 0.026 s (frame 1234)')
      const reference = checkExact('x', broken, good, SAMPLE_RATE)
      expect(reference.pass).toBe(false)
      expect(reference.message).toContain('the reference has a non-finite sample')
      // The same broken render against itself is no pass either.
      expect(checkExact('x', broken, broken, SAMPLE_RATE).pass).toBe(false)
    }
  })

  it('names the channel and time that moved most', () => {
    const left = sine(1000, 0.5, 1)
    const right = sine(1000, 0.5, 1)
    const burst = right.map((value, n) => (n >= SAMPLE_RATE / 2 ? value * 2 : value))
    const exact = checkExact('scene', [left, right], [left, burst], SAMPLE_RATE)
    expect(exact.pass).toBe(false)
    expect(exact.message).toMatch(/channel 1 moved most, by 5\.\d\de-1 at 0\.5\d\d s/)
  })
})

describe('settled comparison', () => {
  it('names the channel, time and band that moved most, by the band\'s centre, reference to new', () => {
    const left = sine(1000, 0.5, 2)
    const right = sine(1000, 0.5, 2)
    // The right channel 6 dB louder, throughout.
    const check = checkSettled('scene', fingerprint([left, right], SAMPLE_RATE), fingerprint([left, ...scaled([right], 2)], SAMPLE_RATE))
    expect(check.pass).toBe(false)
    expect(check.value).toBeCloseTo(6, 0)
    expect(check.message).toMatch(/^scene: settled: max band difference 6\.\d dB, mean .*; channel 1 moved most, at \d\.\d+ s in band [\d.]+ k?Hz, -[\d.]+ to -[\d.]+ dBFS \(reference to new\)$/)
    const same = checkSettled('scene', fingerprint([left, right], SAMPLE_RATE), fingerprint([left, right], SAMPLE_RATE), 1, 0)
    expect(same.message).toContain('aligned by 0 frames')
  })

  it('averages the band power over 8 columns, so a one-column change is a ninth of its size', () => {
    const base = sine(1000, 0.5, 4)
    // 3 dB louder over a smooth bump the width of two columns, in the middle: its energy is spread over the 8 columns of the group.
    const bump = base.map((value, n) => {
      const at = (n - 2 * SAMPLE_RATE) / (2 * FINGERPRINT_HOP)
      return at > 0 && at < 1 ? value * (1 + 0.41 * Math.sin(Math.PI * at) ** 2) : value
    })
    const result = compareFingerprints(fingerprint([base], SAMPLE_RATE), fingerprint([bump], SAMPLE_RATE))
    expect(result.maxDb).toBeGreaterThan(0.05)
    expect(result.maxDb).toBeLessThan(0.8)
    // The same change on one column and not averaged would be most of 3 dB.
    expect(compareFingerprints(fingerprint([base], SAMPLE_RATE), fingerprint([bump], SAMPLE_RATE), { group: 1 }).maxDb).toBeGreaterThan(1.5)
  })

  it('floors a cell at 80 dB below full scale or 50 dB under its group\'s loudest band, and clamps both sides there', () => {
    const loud = sine(1000, 0.5, 2)
    // -75 dBFS at 5 kHz is 69 dB under the loud tone: under the floor, so adding or removing it changes nothing.
    const withHiss = loud.map((value, n) => value + 0.00018 * Math.sin((2 * Math.PI * 5000 * n) / SAMPLE_RATE))
    expect(checkSettled('x', fingerprint([loud], SAMPLE_RATE), fingerprint([withHiss], SAMPLE_RATE)).value).toBe(0)
    // 30 dB under the loud tone it counts, and its level is the difference.
    const audible = loud.map((value, n) => value + 0.0158 * Math.sin((2 * Math.PI * 5000 * n) / SAMPLE_RATE))
    const check = checkSettled('x', fingerprint([loud], SAMPLE_RATE), fingerprint([audible], SAMPLE_RATE))
    expect(check.pass).toBe(false)
    expect(check.value).toBeGreaterThan(20)
    // Against silence the floor is -80 dBFS: a tone at -85 is not heard, one at -60 is.
    const silence = fingerprint([new Float32Array(SAMPLE_RATE)], SAMPLE_RATE)
    expect(checkSettled('x', silence, fingerprint([sine(1000, 0.00006, 1)], SAMPLE_RATE)).value).toBe(0)
    expect(checkSettled('x', silence, fingerprint([sine(1000, 0.001, 1)], SAMPLE_RATE)).pass).toBe(false)
  })

  it('counts a tail that one render has and the other lacks, and reports the length without failing on it', () => {
    const loud = sine(1000, 0.5, 1)
    const full = fingerprint([loud], SAMPLE_RATE)
    const cut = fingerprint([loud.subarray(0, SAMPLE_RATE / 2)], SAMPLE_RATE)
    const comparison = compareFingerprints(full, cut)
    expect(comparison.framesA).toBeGreaterThan(comparison.framesB)
    expect(comparison.maxDb).toBeGreaterThan(10)
    // A render that has faded out and is then silent for 8 more columns is the same sound, and the length is in the message.
    const faded = loud.map((value, n) => (value * Math.max(0, 40000 - n)) / 40000)
    const longer = fingerprint([Float32Array.from([...faded, ...new Float32Array(8 * FINGERPRINT_HOP)])], SAMPLE_RATE)
    const check = checkSettled('x', fingerprint([faded], SAMPLE_RATE), longer)
    expect(check.pass).toBe(true)
    expect(check.message).toMatch(/\+\d+ columns against the reference/)
    expect(() => compareFingerprints(full, fingerprint([loud, loud], SAMPLE_RATE))).toThrow('channels')
  })

  it('fails a render with a non-finite sample, in the new render and in the reference', () => {
    const good = [sine(1000, 0.5, 1)]
    const broken = [good[0]!.slice()]
    ;(broken[0] as Float32Array)[5000] = NaN
    const print = fingerprint(good, SAMPLE_RATE)
    const bad = fingerprint(broken, SAMPLE_RATE)
    expect(bad.nonFinite).toEqual({ channel: 0, frame: 5000 })
    expect(print.nonFinite).toBeUndefined()
    expect(checkSettled('x', print, bad).message).toBe('x: settled: the new render has a non-finite sample, channel 0 at 0.104 s (frame 5000)')
    expect(checkSettled('x', bad, print).message).toContain('the reference has a non-finite sample')
    expect(checkSettled('x', bad, bad).pass).toBe(false)
    expect(checkStochastic('x', print, bad).pass).toBe(false)
  })
})

describe('stochastic comparison', () => {
  const long = (seed: number, gain = 1) => scaled([noise(seed, 0.1, 6 * SAMPLE_RATE)], gain)

  it('is a coarse guard: the whole render\'s average spectrum within 6 dB, so another seed and a 1.5 dB change pass', () => {
    expect(STOCHASTIC_TOLERANCE_DB).toBe(6)
    const a = fingerprint(long(1), SAMPLE_RATE)
    const b = fingerprint(long(2), SAMPLE_RATE)
    expect(compareSpectra(a, b).maxDb).toBeLessThan(1.5)
    expect(checkStochastic('noise', a, b).pass).toBe(true)
    // Frame by frame, two seeds of the same noise differ, which is why this mode exists.
    expect(compareFingerprints(a, b).maxDb).toBeGreaterThan(0.5)
    expect(checkStochastic('noise', a, fingerprint(long(2, dbGain(1.5)), SAMPLE_RATE)).pass).toBe(true)
  })

  it('fails a level change of 12 dB, silence and a muted band', () => {
    const a = fingerprint(long(1), SAMPLE_RATE)
    const loud = checkStochastic('noise', a, fingerprint(long(2, dbGain(12)), SAMPLE_RATE))
    expect(loud.pass).toBe(false)
    expect(loud.value).toBeGreaterThan(11)
    expect(loud.message).toMatch(/^noise: stochastic: max band difference 1[23]\.\d dB.*\(limit 6 dB\); channel 0 moved most in band [\d.\u2013]+ k?Hz, /)
    const silent = checkStochastic('noise', a, fingerprint([new Float32Array(6 * SAMPLE_RATE)], SAMPLE_RATE))
    expect(silent.pass).toBe(false)
    expect(silent.message).toBe('noise: stochastic: the new render is silent (no band above -80 dBFS on average)')
    expect(isAudible(a)).toBe(true)
    expect(isAudible(fingerprint([sine(1000, 0.00001, 1)], SAMPLE_RATE))).toBe(false)
    // A tone at 1 kHz with its 5 kHz partner removed: the 5 kHz band falls by 30 dB.
    const both = Float32Array.from(sine(1000, 0.3, 4), (v, n) => v + 0.3 * Math.sin((2 * Math.PI * 5000 * n) / SAMPLE_RATE))
    expect(checkStochastic('x', fingerprint([both], SAMPLE_RATE), fingerprint([sine(1000, 0.3, 4)], SAMPLE_RATE)).pass).toBe(false)
  })
})

describe('alignment', () => {
  const audio = [noise(3, 0.3, 20000), noise(4, 0.3, 20000)]

  it('finds the lag within a block and lines the new render up with the reference', () => {
    expect(findLag(audio, audio)).toBe(0)
    for (const lag of [1, 37, 128, -1, -20, -128]) {
      const late = delayed(audio, lag)
      expect(findLag(audio, late), `lag ${lag}`).toBe(lag)
      const aligned = alignBy(late, lag)
      // What is left after the shift is the audio itself, but for the frames the delay pushed off the end.
      const from = Math.max(0, -lag)
      const to = audio[0]!.length - Math.max(0, lag)
      expect(aligned[0]?.subarray(from, to)).toEqual(audio[0]?.subarray(from, to))
    }
    // Further than a block it cannot say.
    expect(Math.abs(findLag(audio, delayed(audio, 300)))).toBeLessThanOrEqual(BLOCK_FRAMES)
  })

  it('breaks a tie towards 0, then the smaller lag, the positive before the negative', () => {
    // A signal that repeats every 8 frames lines up at every multiple of 8: delayed by 4 it is as close at +4 as at -4.
    const pattern = noise(5, 0.3, 8)
    const periodic = [Float32Array.from({ length: 6000 }, (_, n) => pattern[n % 8] as number)]
    expect(findLag(periodic, periodic)).toBe(0)
    expect(findLag(periodic, delayed(periodic, 4))).toBe(4)
    expect(findLag(periodic, delayed(periodic, -4))).toBe(4)
    // Delayed by 3 it is as close at 3 as at -5 and 11: the smallest wins.
    expect(findLag(periodic, delayed(periodic, 3))).toBe(3)
    expect(findLag(periodic, delayed(periodic, -3))).toBe(-3)
  })

  it('has no lag for silence or for a render too short to look at', () => {
    expect(findLag([new Float32Array(5000)], [new Float32Array(5000)])).toBe(0)
    expect(findLag([new Float32Array(100)], [new Float32Array(100)])).toBe(0)
  })
})

describe('the harness checks itself on one short render', () => {
  // The flagship reference voice playing the phrase for a bar (2 s) and half a second of tail.
  const preset = referenceCases().find((candidate) => candidate.id === 'preset/reference/flagship')!
  const project = phraseProjectFor(preset)
  const options = { scene: 0, bars: 1, maxTail: 0.5, sampleRate: 48000, bitDepth: 32, normalize: false } as const
  const rendered = renderProject(project, [], bounceOptions(options))
  const audio = [rendered.left, rendered.right]
  const print = fingerprint(audio, rendered.sampleRate)
  const settled = (changed: readonly Float32Array[], limit?: number) => checkSettled('flagship', print, fingerprint(changed, rendered.sampleRate), limit)
  const exact = (changed: readonly Float32Array[]) => checkExact('flagship', audio, changed, rendered.sampleRate)

  it('renders something to check', () => {
    expect(rendered.left.length).toBeGreaterThanOrEqual(rendered.bodyFrames)
    expect(rendered.left.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0)).toBeGreaterThan(0.01)
    expect(Array.from(rendered.left).every(Number.isFinite)).toBe(true)
  })

  it('a render compared with itself passes both modes', () => {
    const e = exact(audio)
    const s = settled(audio)
    expect(e.pass).toBe(true)
    expect(e.value).toBe(0)
    expect(s.pass).toBe(true)
    expect(s.value).toBe(0)
    expect(compareFingerprints(print, print).meanDb).toBe(0)
    expect(checkStochastic('flagship', print, print).value).toBe(0)
    expect(isAudible(print)).toBe(true)
  })

  it('a 0.5 dB gain change fails exact', () => {
    const half = scaled(audio, dbGain(0.5))
    const e = exact(half)
    expect(e.pass).toBe(false)
    expect(e.value).toBeGreaterThan(EXACT_TOLERANCE)
    expect(e.message).toContain('moved most')
    // Settled has a limit of 1 dB, so 0.5 dB is inside it: every band moves by 0.5 dB, give or take the tenth the fingerprints are
    // rounded to. A limit of 0.4 dB would catch it, which shows the check sees the change.
    const s = settled(half)
    expect(s.value).toBeGreaterThanOrEqual(0.4)
    expect(s.value).toBeLessThanOrEqual(0.6)
    expect(s.pass).toBe(true)
    expect(settled(half, 0.4).pass).toBe(false)
  })

  it('a 1.5 dB gain change fails settled, and says where', () => {
    const more = settled(scaled(audio, dbGain(1.5)))
    expect(more.pass).toBe(false)
    expect(more.value).toBeGreaterThanOrEqual(1.4)
    expect(more.value).toBeLessThanOrEqual(1.6)
    // The band is one of the third-octave bands, or the lowest group the comparison merges (`40–100 Hz`): a gain change moves every band alike, so the first of equals is named.
    expect(more.message).toMatch(/channel \d moved most, at \d\.\d+ s in band [\d.]+(\u2013[\d.]+)? k?Hz/)
  })

  it('a 1e-7 perturbation passes exact and fails nothing else', () => {
    const moved = perturbed(audio, 1e-7)
    expect(moved[0]).not.toEqual(audio[0])
    const e = exact(moved)
    const s = settled(moved)
    expect(e.pass).toBe(true)
    expect(e.value).toBeGreaterThan(0)
    expect(e.value).toBeLessThanOrEqual(EXACT_TOLERANCE)
    expect(s.pass).toBe(true)
    expect(s.value).toBeLessThanOrEqual(SETTLED_TOLERANCE_DB)
    expect(checkStochastic('flagship', print, fingerprint(moved, rendered.sampleRate)).pass).toBe(true)
  })

  it('float noise at -120 dB passes settled, and a perturbation of 1e-5 fails exact', () => {
    expect(settled(perturbed(audio, 1.7e-6)).pass).toBe(true)
    expect(exact(perturbed(audio, 1e-5)).pass).toBe(false)
  })

  it('a shift of one sample passes settled and fails exact; a shift of 128 passes settled once aligned', () => {
    expect(exact(delayed(audio, 1)).pass).toBe(false)
    expect(settled(delayed(audio, 1)).pass).toBe(true)
    for (const lag of [128, 37]) {
      const late = delayed(audio, lag)
      expect(findLag(audio, late)).toBe(lag)
      const check = checkSettled('flagship', print, fingerprint(alignBy(late, lag), rendered.sampleRate), undefined, lag)
      expect(check.pass, check.message).toBe(true)
      expect(check.message).toContain(`aligned by ${lag} frames`)
    }
  })

  it('the floor of the cells holds: gain far under the floor changes nothing', () => {
    expect(FINGERPRINT_FLOOR_DB).toBe(-120)
    const quiet = scaled(audio, 1e-5)
    expect(checkSettled('quiet', fingerprint(quiet, rendered.sampleRate), fingerprint(scaled(quiet, dbGain(6)), rendered.sampleRate)).pass).toBe(true)
  })
})
