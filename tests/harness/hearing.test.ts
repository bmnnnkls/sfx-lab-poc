import { describe, expect, it } from 'vitest'
import {
  CLICK_PROMINENCE_DB,
  LAG_SEARCH_FRAMES,
  PLAYBACK_DB_SPL,
  alike,
  audibility,
  averageSpectrum,
  bandLevelDb,
  coherenceThreshold,
  describeDifference,
  dropouts,
  fileHealth,
  kWeighting,
  loudness,
  offHarmonicAudibility,
  offHarmonicResidual,
  pitchTrack,
  quietestInBandDbSpl,
  rmsDb,
  sameVerdict,
  scanClicks,
  spectralCentroidHz,
  summarise,
  thirdOctaveLevels,
  thresholdInQuietDbSpl,
  truePeakDb,
  trustedLag,
} from './hearing'
import { createFft } from '../../src/core/spectrum'
import { sawIdeal } from './quality'

/*
 * The hearing measures against signals whose answer is known: BS.1770-4's own figures and two cases worked out from its gates, the
 * audibility model's behaviour on the cases of masking it must get right (and the one-sample shift it must not call audible), the
 * click detector on a knocked-out sample, a gate at a peak and at a zero crossing, a fade and a band-limited saw, and the
 * description and health on signals built here.
 */

const RATE = 48000
const seconds = (s: number): number => Math.round(s * RATE)
const sine = (hz: number, amplitude: number, frames: number, phase = 0): Float32Array => Float32Array.from({ length: frames }, (_, n) => amplitude * Math.sin((2 * Math.PI * hz * n) / RATE + phase))
const silence = (frames: number): Float32Array => new Float32Array(frames)
const join = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}
/** White noise of RMS `rms`, from a fixed linear congruential sequence. */
const noise = (frames: number, rms: number, seed = 7): Float32Array => {
  let state = seed
  const out = new Float32Array(frames)
  const scale = rms * Math.sqrt(3)
  for (let n = 0; n < frames; n++) {
    state = (state * 1664525 + 1013904223) >>> 0
    out[n] = scale * ((2 * state) / 2 ** 32 - 1)
  }
  return out
}
/** A saw of its harmonics below the Nyquist frequency at peak `amplitude`: no aliasing, an edge every period. */
const additiveSaw = (frames: number, hz: number, amplitude: number): Float32Array => {
  const out = new Float64Array(frames)
  for (let k = 1; k * hz < RATE / 2; k++) for (let n = 0; n < frames; n++) out[n] = (out[n] as number) + amplitude * sawIdeal(k) * Math.sin((2 * Math.PI * k * hz * n) / RATE)
  return Float32Array.from(out)
}
/** Noise in the octave from 707 Hz to 1414 Hz at RMS `rms`: the white noise filtered in the frequency domain, one long FFT. */
const octaveNoise = (frames: number, rms: number): Float32Array => {
  const size = 2 ** Math.ceil(Math.log2(frames))
  const fft = createFft(size)
  const white = new Float64Array(size)
  white.set(noise(frames, 1))
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  fft.forward(white, re, im)
  for (let k = 0; k < fft.bins; k++) {
    const hz = (k * RATE) / size
    if (hz < 707 || hz > 1414) re[k] = im[k] = 0
  }
  const out = new Float64Array(size)
  fft.inverse(re, im, out)
  const band = Float32Array.from(out.subarray(0, frames))
  const now = Math.sqrt(band.reduce((total, v) => total + v * v, 0) / frames)
  return band.map((v) => (v * rms) / now)
}
const plus = (a: Float32Array, b: Float32Array): Float32Array => a.map((v, n) => v + ((b[n] as number | undefined) ?? 0))
/** `signal` with the band from `low` to `high` Hz changed by `gainDb`: one long FFT, a brick wall. */
const shaped = (signal: Float32Array, low: number, high: number, gainDb: number): Float32Array => {
  const size = 2 ** Math.ceil(Math.log2(signal.length))
  const fft = createFft(size)
  const padded = new Float64Array(size)
  padded.set(signal)
  const re = new Float64Array(fft.bins)
  const im = new Float64Array(fft.bins)
  fft.forward(padded, re, im)
  const gain = 10 ** (gainDb / 20)
  for (let k = 0; k < fft.bins; k++) {
    const hz = (k * RATE) / size
    if (hz >= low && hz < high) {
      re[k] = (re[k] as number) * gain
      im[k] = (im[k] as number) * gain
    }
  }
  const out = new Float64Array(size)
  fft.inverse(re, im, out)
  return Float32Array.from(out.subarray(0, signal.length))
}
/** A raised-cosine fade over `frames` at each end. */
const faded = (signal: Float32Array, frames: number): Float32Array =>
  signal.map((v, n) => {
    const edge = Math.min(n, signal.length - 1 - n)
    return edge >= frames ? v : v * 0.5 * (1 - Math.cos((Math.PI * edge) / frames))
  })

describe('loudness (BS.1770-4)', () => {
  it('has the standard’s K-weighting coefficients at 48 kHz', () => {
    const [shelf, highPass] = kWeighting(48000)
    // BS.1770-4, Annex 1, tables 1 and 2.
    expect(shelf.b0).toBeCloseTo(1.53512485958697, 9)
    expect(shelf.b1).toBeCloseTo(-2.69169618940638, 9)
    expect(shelf.b2).toBeCloseTo(1.19839281085285, 9)
    expect(shelf.a1).toBeCloseTo(-1.69065929318241, 9)
    expect(shelf.a2).toBeCloseTo(0.73248077421585, 9)
    expect([highPass.b0, highPass.b1, highPass.b2]).toEqual([1, -2, 1])
    expect(highPass.a1).toBeCloseTo(-1.99004745483398, 9)
    expect(highPass.a2).toBeCloseTo(0.99007225036621, 9)
  })

  it('reads a 997 Hz sine at 0 dBFS in one channel as −3.01 LKFS (the standard’s own figure)', () => {
    const tone = sine(997, 1, seconds(10))
    const stereo = loudness([tone, silence(tone.length)], RATE)
    expect(stereo.integrated).toBeCloseTo(-3.01, 2)
    expect(stereo.momentaryMax).toBeCloseTo(-3.01, 1)
    expect(loudness([tone], RATE).integrated).toBeCloseTo(-3.01, 2)
    // The same sine in both channels is twice the power.
    expect(loudness([tone, tone], RATE).integrated).toBeCloseTo(0.0, 1)
  })

  it('gates: 10 s at −20 dBFS then 10 s of silence, or then 10 s at −40 dBFS, both read the loud half (worked out from the blocks)', () => {
    // 197 blocks of 400 ms every 100 ms. 97 are wholly loud (z₁), three straddle the change (¾, ½ and ¼ loud), 97 are the second
    // half's. Silence fails the absolute gate. −40 dBFS (−43 LKFS) passes it, but the relative gate sits 10 LU under the mean of
    // all blocks (about 0.505 z₁, so the gate is at 0.0505 z₁) and drops the quiet blocks (0.01 z₁). Either way the kept blocks
    // are the 97 loud ones and the three straddling ones: their mean is (97 + 1.5 + a hair of the quiet part) / 100 of z₁.
    const loud = sine(997, 0.1, seconds(10))
    const thenSilence = loudness([join(loud, silence(seconds(10)))], RATE)
    expect(thenSilence.integrated).toBeCloseTo(-23.01 + 10 * Math.log10(98.5 / 100), 2)
    const thenQuiet = loudness([join(loud, sine(997, 0.01, seconds(10)))], RATE)
    expect(thenQuiet.integrated).toBeCloseTo(-23.01 + 10 * Math.log10((98.5 + 0.015) / 100), 2)
    // Without the relative gate it would be the mean of all 197 blocks, about −25.98.
    expect(thenQuiet.integrated).toBeGreaterThan(-23.2)
    expect(thenQuiet.momentaryMax).toBeCloseTo(-23.01, 1)
  })

  it('reads the true peak between samples: a sine at a quarter of the rate, 45° off its samples, is 3 dB over its sample peak', () => {
    // Faded in and out: a file that starts at 0.71 overshoots its true peak at the start, as a played file does.
    const quarter = faded(sine(12000, 1, seconds(0.1), Math.PI / 4), seconds(0.01))
    expect(Math.max(...quarter.map(Math.abs))).toBeCloseTo(Math.SQRT1_2, 5)
    expect(Math.abs(truePeakDb([quarter]))).toBeLessThan(0.05)
    expect(truePeakDb([sine(997, 0.5, seconds(0.1))])).toBeCloseTo(-6.02, 2)
  })
})

describe('the audibility model', () => {
  const tone = (frames: number, hz = 1000, amplitude = 1): Float32Array => faded(sine(hz, amplitude, frames), seconds(0.01))

  it('finds no difference between identical signals', () => {
    const signal = plus(tone(seconds(1)), noise(seconds(1), 0.05))
    const result = audibility([signal], [signal], RATE)
    expect(result.worstDb).toBe(-Infinity)
    expect(result.secondsAbove).toBe(0)
  })

  it('masks noise 80 dB under a full-scale 1 kHz tone, and not the same noise in the silence after the tone ends', () => {
    // 1 s of the tone, then 1 s of silence; the test adds noise in the tone's octave (707 Hz to 1.41 kHz, the classic masking case)
    // 80 dB under the tone's power over the whole 2 s: at the assumed 100 dB SPL, 20 dB SPL of noise. The model has no forward
    // masking, so the frames just after the tone are left out of both readings.
    const reference = join(tone(seconds(1)), silence(seconds(1)))
    const octave = octaveNoise(reference.length, 10 ** (-80 / 20) * Math.SQRT1_2)
    const result = audibility([reference], [plus(reference, octave)], RATE, { align: false })
    const under = summarise(result, (t) => t > 0.1 && t < 0.9)
    const after = summarise(result, (t) => t > 1.1 && t < 1.9)
    expect(under.worstDb).toBeLessThan(-10)
    expect(after.worstDb).toBeGreaterThan(3)
    expect(after.secondsAbove).toBeGreaterThan(0.7)
  })

  it('reads white noise 80 dB under the tone as masked near it, and near its threshold in quiet far above it', () => {
    // A property of the model, recorded: the tone's mask falls by 5.2 dB a Bark upwards from its 72 dB SPL (98 dB less the
    // tonal offset of 23 dB), and near 10 kHz meets the threshold in quiet; 20 dB SPL of white noise has about −3 dB SPL in a
    // quarter-Bark band there, so it reads within a few dB of 0. Hearing masks more there (the upward spread of a 100 dB tone is
    // wider than Johnston's offset lets it be): the model errs towards "audible" far above a loud tone.
    const reference = join(tone(seconds(1)), silence(seconds(1)))
    const result = audibility([reference], [plus(reference, noise(reference.length, 10 ** (-80 / 20) * Math.SQRT1_2))], RATE, { align: false })
    const under = summarise(result, (t) => t > 0.1 && t < 0.9)
    expect(under.worstHz).toBeGreaterThan(7000)
    expect(Math.abs(under.worstDb)).toBeLessThan(6)
    expect(summarise(result, (t) => t > 1.1 && t < 1.9).worstDb).toBeGreaterThan(under.worstDb + 3)
  })

  it('masks a tone 40 dB under a 1 kHz tone at 1.1 kHz, and not at 6 kHz', () => {
    const frames = seconds(1)
    const reference = tone(frames)
    const near = audibility([reference], [plus(reference, tone(frames, 1100, 0.01))], RATE, { align: false })
    const far = audibility([reference], [plus(reference, tone(frames, 6000, 0.01))], RATE, { align: false })
    expect(near.worstDb).toBeLessThan(-3)
    expect(far.worstDb).toBeGreaterThan(20)
    expect(far.worstHz).toBeGreaterThan(5000)
    expect(far.worstHz).toBeLessThan(7000)
  })

  it('reads a one-sample shift of a tone as no difference: the magnitudes are the same, and lining up finds the lag', () => {
    // The difference signal of a 1 kHz tone and itself a sample later is the tone 17.6 dB down, which a tonal mask would call
    // audible; the model compares magnitude spectra, as BS.1387 does, so a shift well inside a frame changes nothing it reads.
    const long = tone(seconds(1) + 1)
    const reference = long.subarray(1)
    const later = long.subarray(0, reference.length)
    const unaligned = audibility([reference], [later], RATE, { align: false })
    expect(unaligned.worstDb).toBeLessThan(-20)
    const aligned = audibility([reference], [later], RATE)
    expect(aligned.lag).toBe(1)
    expect(aligned.worstDb).toBeLessThan(-20)
  })

  it('puts 0 dBFS at the playback level: a lone 1 kHz tone is audible above its threshold, less 6 dB, and not under', () => {
    // BS.1387's threshold at 1 kHz is 3.4 dB SPL; the model's floor for a quarter-Bark band is 6 dB under it.
    const at = (dbSpl: number) => audibility([silence(seconds(0.5))], [tone(seconds(0.5), 1000, 10 ** ((dbSpl - PLAYBACK_DB_SPL) / 20))], RATE, { align: false }).worstDb
    expect(at(-8)).toBeLessThan(-3)
    expect(at(3.4)).toBeGreaterThan(3)
    expect(at(23.4) - at(3.4)).toBeCloseTo(20, 1)
  })

  it('reads a steady tone as clean off its harmonics, and a burst of noise on it as audible there', () => {
    const steady = additiveSaw(seconds(1), 233.08, 0.3)
    const inside = (t: number): boolean => t > 0.15 && t < 0.85
    expect(summarise(offHarmonicAudibility([steady], RATE, () => 233.08), inside).worstDb).toBeLessThan(-10)
    const burst = steady.slice()
    burst.set(plus(burst.subarray(seconds(0.5), seconds(0.52)), noise(seconds(0.02), 0.01)), seconds(0.5))
    const result = summarise(offHarmonicAudibility([burst], RATE, () => 233.08), inside)
    expect(result.worstDb).toBeGreaterThan(3)
    expect(result.worstSeconds).toBeCloseTo(0.51, 1)
    // The residual is the burst less its bins within the guard of a harmonic: 9 bins of every 19.9 (233.08 Hz in bins of 11.7 Hz),
    // so −40 dBFS of noise reads 2.6 dB under it.
    const residual = offHarmonicResidual([burst], RATE, () => 233.08)[0] as Float32Array
    expect(Math.abs(rmsDb([residual], seconds(0.502), seconds(0.518)) - (-40 + 10 * Math.log10(1 - 9 / (233.08 / (RATE / 4096)))))).toBeLessThan(0.5)
    expect(rmsDb([residual], seconds(0.2), seconds(0.4))).toBeLessThan(-80)
  })
})

describe('whether two renders are alike', () => {
  const frames = seconds(3)
  const pad = faded(plus(plus(additiveSaw(frames, 110, 0.1), additiveSaw(frames, 138.6, 0.08)), additiveSaw(frames, 164.8, 0.08)), seconds(0.01))
  /** Twelve hats, 50 ms bursts of noise decaying over 6 ms, every 0.25 s, at `gain`. */
  const hats = (gain: number): Float32Array => {
    const out = new Float32Array(frames)
    for (let k = 0; k < 12; k++) {
      const burst = noise(2400, 0.05 * gain, 11 + k)
      for (let n = 0; n < 2400; n++) out[seconds(k * 0.25) + n] = (burst[n] as number) * Math.exp(-n / 300)
    }
    return out
  }
  const detuned = (hz: number, cents: number): Float32Array => faded(sine(hz * 2 ** (cents / 1200), 0.25, frames), seconds(0.01))

  it('calls identical renders and noise masked under a tone the same', () => {
    expect(sameVerdict(alike([pad], [pad], RATE)).verdict).toBe('same')
    const tone = faded(sine(1000, 1, seconds(2)), seconds(0.01))
    // Noise in the tone's octave 80 dB under it, inside the tone (fading in and out over 50 ms within it).
    const under = faded(octaveNoise(seconds(1.8), 10 ** (-80 / 20) * Math.SQRT1_2), seconds(0.05))
    const masked = join(silence(seconds(0.1)), under, silence(seconds(0.1)))
    const result = alike([tone], [plus(tone, masked)], RATE)
    expect(sameVerdict(result).verdict).toBe('same')
  })

  it('does not call hats 3 dB quieter in a pad the same, which the noise-to-mask ratio alone does', () => {
    const result = alike([plus(pad, hats(1))], [plus(pad, hats(10 ** (-3 / 20)))], RATE)
    expect(result.nmr.worstDb).toBeLessThan(-3)
    expect(Math.abs(result.loudnessLu)).toBeLessThan(0.1)
    // Under −3 dB by the floor of the ear's filters (`LEVEL_RANGE_DB`): the hats' loudest band is 25 to 30 dB under the pad's
    // whole power, and reads −2.2 dB; still past the 1 dB and its margin.
    expect(result.level.worst).toBeLessThan(-1.5)
    expect(result.level.worst).toBeGreaterThan(-3.1)
    expect(sameVerdict(result).verdict).toBe('different')
  })

  it('does not call noise with a third-octave band 6 dB down the same', () => {
    const reference = faded(noise(frames, 0.1), seconds(0.01))
    const result = alike([reference], [shaped(reference, 1782, 2245, -6)], RATE)
    expect(result.nmr.worstDb).toBeLessThan(3)
    expect(result.level.worst).toBeLessThan(-3)
    expect(sameVerdict(result).verdict).toBe('different')
  })

  it('reads the pitch of a steady tone: a sine at 110 Hz 30 cents or 10 cents sharp is not the same, the same sine is', () => {
    const reference = detuned(110, 0)
    const sharp = alike([reference], [detuned(110, 30)], RATE)
    expect(sharp.pitch.heldCents).toBeCloseTo(30, 0)
    expect(sameVerdict(sharp).verdict).toBe('different')
    expect(alike([reference], [detuned(110, 10)], RATE).pitch.heldCents).toBeCloseTo(10, 0)
    expect(alike([reference], [reference], RATE).pitch.heldCents).toBe(0)
  })

  it('does not line up a tone by a lag at the end of the search, which would cut its ends', () => {
    const reference = detuned(55, 0)
    const test = detuned(55, 30)
    const lag = trustedLag([reference], [test])
    expect(Math.abs(lag.found)).toBe(LAG_SEARCH_FRAMES)
    expect(lag.trusted).toBe(false)
    expect(audibility([reference], [test], RATE).worstDb).toBe(audibility([reference], [test], RATE, { align: false }).worstDb)
    // A render two frames late is still lined up.
    const late = join(silence(2), reference.subarray(0, reference.length - 2))
    expect(trustedLag([reference], [late])).toEqual({ found: 2, used: 2, trusted: true })
  })

  it('reads the relation of two channels: swapped and 0.6 ms apart, or one inverted, is not the same', () => {
    const left = faded(noise(frames, 0.1, 5), seconds(0.01))
    const right = join(silence(29), left.subarray(0, left.length - 29))
    const swapped = alike([left, right], [right, left], RATE)
    expect(swapped.nmr.worstDb).toBeLessThan(0)
    expect((swapped.stereo as { coherenceChange: number }).coherenceChange).toBeGreaterThan(1)
    expect(sameVerdict(swapped).verdict).toBe('different')
    const inverted = alike([left, left], [left, left.map((v) => -v)], RATE)
    expect(inverted.nmr.worstDb).toBe(-Infinity)
    expect((inverted.stereo as { coherenceChange: number }).coherenceChange).toBeCloseTo(2, 1)
    expect(sameVerdict(inverted).verdict).toBe('different')
    expect(sameVerdict(alike([left, right], [left, right], RATE)).verdict).toBe('same')
  })

  it('holds the threshold of a change of coherence to the coherence it starts from: 0.1 is heard from 1, not from 0', () => {
    expect(coherenceThreshold(1)).toBeCloseTo(0.04, 6)
    expect(coherenceThreshold(0)).toBeCloseTo(0.35, 6)
    // Two noises above 6 kHz, where a band of one Bark is wide enough (1 kHz and more) to read a coherence by over 107 ms: in
    // narrower bands two independent noises read a coherence of 0.3 or more. The right channel is a mix of them.
    const above = (seed: number) => faded(shaped(noise(frames, 0.1, seed), 0, 6000, -Infinity), seconds(0.01))
    const a = above(21)
    const b = above(22)
    const mix = (rho: number) => a.map((v, n) => rho * v + Math.sqrt(1 - rho * rho) * (b[n] as number))
    const inside = { keep: (t: number) => t > 0.2 && t < 2.8 }
    const coherence = (from: number, to: number) => {
      const reading = sameVerdict(alike([a, mix(from)], [a, mix(to)], RATE, inside)).readings.find((r) => r.reading === 'the coherence of the channels')
      return reading?.verdict
    }
    expect(coherence(1, 0.9)).toBe('different')
    // From 0 the same change is under its threshold. Two independent noises read a coherence of about 0.3 in their worst band
    // and frame (a band of one Bark over 107 ms holds few independent bins), so the threshold read from is lower than 0.35 and
    // the reading errs towards "different"; still not different.
    expect(coherence(0, 0.1)).not.toBe('different')
    const low = alike([a, mix(0)], [a, mix(0.1)], RATE, inside).stereo
    expect(low?.coherence.worst).toBeLessThan(1)
  })

  it('does not count a band 80 dB under a loud tone, where the level reading has no masking to judge it by', () => {
    const tone = faded(sine(258, 10 ** (-8 / 20), frames), seconds(0.01))
    const scrap = (db: number) => faded(sine(3400, 10 ** ((-8 - 80 + db) / 20), frames), seconds(0.01))
    const result = alike([plus(tone, scrap(0))], [plus(tone, scrap(4))], RATE)
    expect(Math.abs(result.level.worst)).toBeLessThan(0.1)
    expect(result.level.worstUnderTotalDb).toBeGreaterThan(60)
    // The noise-to-mask ratio, which models the masking, still hears a steady part there: 3.4 kHz at about 12 dB SPL is not
    // masked by a 258 Hz tone 80 dB over it by BS.1387's spreading.
    expect(result.nmr.worstDb).toBeGreaterThan(3)
  })

  it('calls an onset from silence one sample later, the oscillator the same, the same sound', () => {
    const note = (late: number): Float32Array => {
      const out = new Float32Array(frames)
      const at = seconds(1) + late
      for (let n = at; n < frames; n++) {
        let v = 0
        for (let k = 1; k <= 12; k++) v += Math.sin((2 * Math.PI * 164 * k * n) / RATE) / k
        out[n] = 0.3 * v * Math.min(1, (n - at) / seconds(0.002)) * Math.exp(-(n - at) / seconds(0.3))
      }
      return out
    }
    const result = alike([note(0)], [note(1)], RATE)
    expect(Math.abs(result.level.worst)).toBeLessThan(0.5)
    expect(sameVerdict(result).verdict).toBe('same')
  })

  it('finds a dropout of 1 or 3 ms in a pad, which the other readings can leave open, and calls the pair different', () => {
    const dropped = (ms: number): Float32Array => {
      const out = pad.slice()
      out.fill(0, seconds(1.5), seconds(1.5) + seconds(ms / 1000))
      return out
    }
    for (const ms of [1, 3]) {
      const result = alike([pad], [dropped(ms)], RATE)
      expect(result.dropouts).toHaveLength(1)
      expect(result.dropouts[0]?.file).toBe('test')
      expect(result.dropouts[0]?.seconds).toBeCloseTo(1.5, 2)
      expect(sameVerdict(result).verdict).toBe('different')
    }
    // Without it the 3 ms one is only open: the noise-to-mask ratio over 0 in a single frame, the level under 1 dB, no click.
    const three = alike([pad], [dropped(3)], RATE)
    expect(sameVerdict({ ...three, dropouts: [] }).verdict).toBe('open')
    // One the reference has and the test has not (a dropout fixed) counts too.
    expect(dropouts([dropped(3)], [pad], RATE).map((dip) => dip.file)).toEqual(['reference'])
  })

  it('finds no dropout in a note’s decay, a tremolo at 8 Hz or a gap between two notes', () => {
    const tremolo = pad.map((v, n) => (v * (1 + Math.cos((2 * Math.PI * 8 * n) / RATE))) / 2)
    const decaying = pad.map((v, n) => v * Math.exp(-n / seconds(0.3)))
    const twoNotes = pad.map((v, n) => (n >= seconds(1.5) && n < seconds(1.55) ? 0 : v))
    for (const other of [tremolo, decaying, twoNotes]) {
      expect(dropouts([pad], [other], RATE)).toEqual([])
      expect(dropouts([other], [other], RATE)).toEqual([])
    }
    expect(dropouts([pad], [pad], RATE)).toEqual([])
  })

  it('leaves a noise-to-mask excess in single frames open, and calls one over two frames in a row different', () => {
    const same = alike([pad], [pad], RATE)
    const hop = same.nmr.hopSeconds
    const nmr = (frames: number) => ({ ...same, nmr: { ...same.nmr, worstDb: 10, secondsAbove: frames * hop, longestAboveSeconds: frames * hop } })
    expect(sameVerdict(nmr(1)).verdict).toBe('open')
    expect(sameVerdict(nmr(2)).verdict).toBe('different')
  })

  it('names a click only the test has', () => {
    const clicked = pad.slice()
    // A saw's own edges are bright: a step of 0.5 stands out of them (0.2 reads 8 dB, under the 10 of a click).
    clicked[seconds(1.5)] = (clicked[seconds(1.5)] as number) + 0.5
    const result = alike([pad], [clicked], RATE)
    expect(result.freshClicks.map((click) => Math.round(click.seconds * 100) / 100)).toEqual([1.5])
    expect(sameVerdict(result).verdict).toBe('different')
  })
})

describe('the click detector', () => {
  it('finds a sine with one sample knocked out, with its step and corner', () => {
    const signal = sine(1000, 0.5, seconds(0.5))
    const at = seconds(0.25) + 12 // a peak: 12 frames is a quarter of the period
    signal[at] = 0
    const clicks = scanClicks(signal, RATE).clicks()
    expect(clicks).toHaveLength(1)
    const [click] = clicks as [ReturnType<ReturnType<typeof scanClicks>['clicks']>[number]]
    expect(Math.abs(click.frame - at)).toBeLessThanOrEqual(1)
    expect(click.kind).toBe('within')
    // The step from the sample before (0.5 · cos(2π/48)) to 0, and the corner around 0 (twice the sine's level).
    expect(click.stepDbfs).toBeCloseTo(20 * Math.log10(0.5 * Math.cos((2 * Math.PI) / 48)), 2)
    expect(click.cornerDbfs).toBeCloseTo(0, 0)
    expect(click.prominenceDb).toBeGreaterThan(20)
  })

  it('calls a sine gated on at its peak a click, and gated on at a zero crossing not', () => {
    const atPeak = join(silence(seconds(0.1)), sine(1000, 0.5, seconds(0.2), Math.PI / 2))
    const atZero = join(silence(seconds(0.1)), sine(1000, 0.5, seconds(0.2)))
    const peak = scanClicks(atPeak, RATE).at(0.1)
    const zero = scanClicks(atZero, RATE).at(0.1)
    expect(peak.isClick).toBe(true)
    expect(peak.stepDbfs).toBeCloseTo(-6.02, 1)
    expect(peak.prominenceDb).toBeGreaterThan(20)
    expect(zero.isClick).toBe(false)
    expect(zero.prominenceDb).toBeLessThan(CLICK_PROMINENCE_DB - 3)
    expect(peak.prominenceDb - zero.prominenceDb).toBeGreaterThan(15)
    expect(scanClicks(atPeak, RATE).clicks().map((click) => click.kind)).toEqual(['onset', 'offset'])
  })

  it('does not call a 5 ms raised-cosine fade a click, nor a band-limited saw’s edges', () => {
    const fade = join(silence(seconds(0.1)), faded(sine(1000, 0.5, seconds(0.3), Math.PI / 2), seconds(0.005)), silence(seconds(0.1)))
    const scan = scanClicks(fade, RATE)
    expect(scan.clicks()).toEqual([])
    expect(scan.at(0.1).prominenceDb).toBeLessThan(1)
    expect(scanClicks(faded(additiveSaw(seconds(0.5), 233.08, 0.3), seconds(0.005)), RATE).clicks()).toEqual([])
  })

  it('finds bursts of noise 5 and 20 ms long, into silence and over a quiet pad', () => {
    for (const length of [0.005, 0.02]) {
      const burst = noise(seconds(length), 1, 3)
      const peak = burst.reduce((most, v) => Math.max(most, Math.abs(v)), 0)
      const alone = join(silence(seconds(1)), burst.map((v) => (v / peak) * 0.01), silence(seconds(1)))
      const found = scanClicks(alone, RATE).clicks()
      expect(found.map((click) => click.kind)).toEqual(['isolated'])
      expect(Math.abs((found[0] as { seconds: number }).seconds - (1 + length / 2))).toBeLessThan(length / 2 + 0.001)
    }
    // Over a pad at −50 dBFS RMS, its top rolled off (a sine at 300 Hz and its octave).
    const quiet = plus(sine(300, 0.0035, seconds(2)), sine(600, 0.0018, seconds(2)))
    const burst = noise(seconds(0.005), 1, 3)
    const peak = burst.reduce((most, v) => Math.max(most, Math.abs(v)), 0)
    const over = plus(quiet, join(silence(seconds(1)), burst.map((v) => (v / peak) * 0.01)))
    expect(scanClicks(over, RATE).at(1.0025, 0.005).isClick).toBe(true)
    expect(scanClicks(quiet, RATE).clicks(0.1, 1.9)).toEqual([])
  })

  it('finds a small click in noise that stands out of it, and none in the noise alone', () => {
    const plain = noise(seconds(0.5), 0.001)
    expect(scanClicks(plain, RATE).clicks()).toEqual([])
    const clicked = plain.slice()
    clicked[seconds(0.3)] = (clicked[seconds(0.3)] as number) + 0.05
    const clicks = scanClicks(clicked, RATE).clicks()
    expect(clicks).toHaveLength(1)
    expect((clicks[0] as { seconds: number }).seconds).toBeCloseTo(0.3, 3)
  })
})

describe('the description of a difference', () => {
  it('reads a sine’s level in its third-octave band, its centroid, and a band’s level', () => {
    const spectrum = averageSpectrum([faded(sine(1000, 0.5, seconds(1)), seconds(0.01))], RATE)
    const bands = thirdOctaveLevels(spectrum, RATE)
    // The two 10 ms raised-cosine fades take 5/8 of their 20 ms: 1.25% of the energy.
    expect((bands.find((band) => band.centre === 1000) as { db: number }).db).toBeCloseTo(-6.02 + 10 * Math.log10(1 - 0.0125), 2)
    expect(spectralCentroidHz(spectrum)).toBeCloseTo(1000, -1)
    expect(bandLevelDb(spectrum, 8000, 24000)).toBeLessThan(-100)
  })

  it('reads a span of a running sine as the sine, not as a sine cut at the span’s edges', () => {
    const running = sine(1000, 0.5, seconds(1))
    const spectrum = averageSpectrum([running], RATE, 1024, seconds(0.3), seconds(0.6))
    expect(bandLevelDb(spectrum, 700, 1400)).toBeCloseTo(-6.02, 2)
    // Cut at its edges, the span would splatter over the whole band: the reading this guards against.
    expect(bandLevelDb(spectrum, 4000, 24000)).toBeLessThan(-100)
  })

  it('says how a pair differs: a level change in figures, and the energy off the harmonics through `aliasing`', () => {
    const frames = seconds(2)
    const clean = new Float64Array(frames)
    for (let k = 1; k * 440 < RATE / 2; k++) for (let n = 0; n < frames; n++) clean[n] = (clean[n] as number) + 0.25 * sawIdeal(k) * Math.sin((2 * Math.PI * k * 440 * n) / RATE)
    const before = Float32Array.from(clean)
    const after = plus(before.map((v) => v * 0.5), sine(3001.3, 0.001, frames))
    const result = describeDifference([before], [after], RATE, { fundamental: 440, settle: 4096 })
    expect(result.rmsDb).toBeCloseTo(-6.02, 1)
    expect(result.loudnessLu).toBeCloseTo(-6.02, 1)
    expect((result.bandsDb.find((band) => band.centre === 440 || band.centre === 400) as { db: number }).db).toBeCloseTo(-6.02, 1)
    expect(result.aliasing?.before.inBand).toBeLessThan(-80)
    // The added tone is 0.001 against a fundamental of 0.5 · 0.25 · 2/π: −38.0 dB.
    expect(result.aliasing?.after.inBand).toBeCloseTo(20 * Math.log10(0.001 / (0.125 * sawIdeal(1))), 0)
  })

  it('tracks a tone’s frequency', () => {
    const track = pitchTrack([join(sine(440, 0.5, seconds(0.5)), sine(660, 0.5, seconds(0.5)))], RATE, { hopSeconds: 0.1 })
    expect(track.values[0]).toBeCloseTo(440, 1)
    expect(track.values[track.values.length - 1]).toBeCloseTo(660, 1)
  })
})

describe('file health', () => {
  it('names non-finite samples, a DC offset, an off-balance pair, a silent file, and finds a click anywhere', () => {
    const tone = sine(440, 0.5, seconds(1))
    const broken = tone.slice()
    broken[100] = Number.NaN
    expect(fileHealth([broken], RATE).flags).toContain('1 non-finite samples')
    expect(fileHealth([tone.map((v) => v + 0.01)], RATE).flags.some((flag) => flag.startsWith('DC'))).toBe(true)
    expect(fileHealth([tone, tone.map((v) => v * 0.25)], RATE).flags.some((flag) => flag.includes('dB apart'))).toBe(true)
    expect(fileHealth([silence(seconds(1))], RATE).silent).toBe(true)
    const healthy = fileHealth([faded(tone, seconds(0.01)), faded(tone, seconds(0.01))], RATE)
    expect(healthy.flags).toEqual([])
    expect(healthy.clicks).toEqual([])
    expect(healthy.correlation).toBeCloseTo(1, 6)
    const clicked = faded(tone, seconds(0.01))
    clicked[seconds(0.5)] = 0.9
    expect(fileHealth([clicked], RATE).clicks.map((click) => click.kind)).toEqual(['within'])
  })

  it('reads a lasting DC offset, and not a file of kicks whose mean is lopsided', () => {
    // Four kicks, each a sweep from 150 Hz down to 50 Hz decaying over 80 ms, starting on a positive half-cycle, 0.5 s apart.
    const kick = Float32Array.from({ length: seconds(0.4) }, (_, n) => {
      const t = n / RATE
      return 0.8 * Math.exp(-t / 0.08) * Math.sin(2 * Math.PI * (50 * t + 100 * 0.02 * (1 - Math.exp(-t / 0.02))))
    })
    const kicks = join(kick, silence(seconds(0.1)), kick, silence(seconds(0.1)), kick, silence(seconds(0.1)), kick, silence(seconds(0.1)))
    const mean = kicks.reduce((total, v) => total + v, 0) / kicks.length
    expect(20 * Math.log10(Math.abs(mean))).toBeGreaterThan(-60)
    expect((fileHealth([kicks], RATE).dcDb[0] as number) < -60).toBe(true)
    const offset = faded(sine(440, 0.5, seconds(1)), seconds(0.01)).map((v) => v + 0.003)
    expect(fileHealth([offset], RATE).dcDb[0]).toBeCloseTo(20 * Math.log10(0.003), 1)
  })

  it('knows the threshold of hearing: 3.4 dB SPL at 1 kHz, and a band’s level under it is not heard', () => {
    expect(thresholdInQuietDbSpl(1000)).toBeCloseTo(3.4, 1)
    expect(-120.8 + PLAYBACK_DB_SPL).toBeLessThan(quietestInBandDbSpl(8000, 24000))
    expect(-60 + PLAYBACK_DB_SPL).toBeGreaterThan(quietestInBandDbSpl(8000, 24000))
  })

  it('reads silence at the ends and gaps between sounds, and the true peak over the limit', () => {
    const tone = faded(sine(440, 0.5, seconds(0.5)), seconds(0.01))
    const health = fileHealth([join(silence(seconds(0.3)), tone, silence(seconds(0.4)), tone, silence(seconds(0.2)))], RATE)
    expect(health.leadingSilenceSeconds).toBeCloseTo(0.3, 1)
    expect(health.longestGapSeconds).toBeCloseTo(0.4, 1)
    expect(health.trailingSilenceSeconds).toBeCloseTo(0.2, 1)
    expect(fileHealth([sine(12000, 0.9, seconds(0.5), Math.PI / 4).map((v) => v * 1.2)], RATE).flags.some((flag) => flag.startsWith('true peak'))).toBe(true)
  })
})
