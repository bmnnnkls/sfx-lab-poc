import { describe, expect, it } from 'vitest'
import { tanPi } from '../../src/core/dsp/fast-math'
import { FILTER_MODES } from '../../src/core/dsp/nodes/biquad'
import { secondDifference } from '../../src/core/instrument/use-differential-fixtures'
import { FRAMES, SETTLE, aliasing, centsBetween, frequencyOf } from '../harness/quality'
import { SAMPLE_RATE, cutoffThump, drive } from '../harness/quality-drive'
import { FREQUENCIES, biquadDb, filterFigures, filterNowFigures, peakOf, responseDb, topBandpass, topIntermodulation, topOnset, topRingAfterHit, topRoute, topSeries, topStress, topSweep, topWhistle } from './figures'

/*
 * The filter's quality test (ADR-0005 rule 6, ADR-0011 rule 4), I5 step 6: Simper's trapezoidal state-variable filter against the
 * step's check. Its response at rest is the cookbook biquad's (`designBiquadInto`) at the same cutoff, Q (`0.5 / (1 − res)`) and gain;
 * a cutoff that moves leaves no line at the block rate or at the 16-frame stretch's 3000 Hz, and does not thump; it stays finite and
 * bounded under an audio-rate cutoff; at `res` 1 the lowpass, the highpass and the bandpass ring in tune at a bounded level, the top
 * of `res` over 0.95 is bounded without ever taking the filter back past 0.95 (never quieter), and the other five modes stop at Q 50;
 * the drive's aliasing is written down at `normal`
 * and is better at `high`; the drive joins and leaves without a click and at 0 is not there. Every figure is deterministic (no timing,
 * no randomness but seeded) and is in docs/measurements/engine-pi-i5/README.md (step 6), with the command that prints it. A figure the
 * check "writes down" is held 3 dB under what it measured (decision 3's ratchet).
 */

const RATE = SAMPLE_RATE
const dbfs = (value: number): number => 20 * Math.log10(value)

describe('the filter at rest is the biquad’s response (decision 13)', () => {
  const impulse = new Float32Array(RATE)
  impulse[0] = 1
  /** The largest difference from the biquad in dB over the 31 frequencies, for one mode, at every cutoff, `res`, gain and slope tried. */
  const worstOf = (mode: number): { readonly db: number; readonly at: string } => {
    let worst = { db: 0, at: '' }
    const gains = mode >= 4 && mode <= 6 ? [-12, 12] : [0]
    for (const cutoff of [100, 1000, 10000]) for (const res of [0, 0.3, 0.75, 0.95]) for (const gain of gains) for (const slope of [0, 1]) {
      const h = drive({ type: 'filter', frames: RATE, input: impulse, params: { mode, cutoff, res, gain, slope } })
      for (const hz of FREQUENCIES) {
        const expected = biquadDb(mode, cutoff, 0.5 / (1 - res), gain, hz, slope + 1)
        const measured = responseDb(h, hz)
        // Where the biquad is under −60 dB (a notch's bottom, a pass filter's far stopband) the node is there too; above, the difference.
        if (expected < -60) {
          expect(measured, `${FILTER_MODES[mode]} at ${hz.toFixed(0)} Hz`).toBeLessThan(-55)
          continue
        }
        const difference = Math.abs(measured - expected)
        if (difference > worst.db) worst = { db: difference, at: `${cutoff} Hz, res ${res}, gain ${gain}, slope ${slope}, at ${hz.toFixed(0)} Hz` }
      }
    }
    return worst
  }

  // Measured (the largest over 3 cutoffs × 4 `res` × the gains × 2 slopes × 31 frequencies): 0.0003 dB (lowpass), 0.0006 (highpass),
  // 0.0001 (bandpass), 0.0002 (notch), 6e-6 (peak), 0.0013 (low shelf), 0.0005 (high shelf), 4e-7 (all-pass).
  it.each([0, 1, 2, 3, 4, 7])('%i: within 0.1 dB at 31 frequencies', (mode) => {
    const { db, at } = worstOf(mode)
    expect(db, `${FILTER_MODES[mode]}: ${at}`).toBeLessThan(0.1)
  }, 60_000)

  it.each([5, 6])('%i (a shelf): within 0.5 dB at 31 frequencies, and within 0.1 as measured', (mode) => {
    const { db, at } = worstOf(mode)
    expect(db, `${FILTER_MODES[mode]}: ${at}`).toBeLessThan(0.5)
    expect(db, `${FILTER_MODES[mode]}: ${at}`).toBeLessThan(0.1)
  }, 60_000)
})

describe('a moving cutoff (BACKLOG X8, X20)', () => {
  const { sweeps, thumps } = filterFigures()

  // On a 1125 Hz sine (`SWEEP_TONE_HZ`): a constant comes out of this structure the same 1 at any cutoff, so it cannot hear a zipper.
  // Measured per frame: under −174.2 dBFS at the multiples of 375 Hz beside the tone, under −193.9 at those of 3000 Hz. The cutoff
  // held per block reads −64.3 and −64.5 (the test hears it); held per 16 frames, the cadence before step 6, −89.1 and −85.5 beside
  // the tone (its sidebands land on the multiples of 375 Hz, not of 3000): on this structure that cadence would pass −80 too, so the
  // per-frame figures are also held 3 dB under what they measure (decision 3's ratchet).
  it('a cutoff swept ±2 and ±4 octaves at 0.5 Hz, on a 1125 Hz sine: every multiple of 375 Hz and of 3000 Hz beside the tone under −80 dBFS; held per block, far above', () => {
    for (const sweep of sweeps) {
      expect(sweep.at375.db, `±${sweep.octaves} octaves, 375 Hz lines`).toBeLessThan(-80)
      expect(sweep.at3000.db, `±${sweep.octaves} octaves, 3000 Hz lines`).toBeLessThan(-80)
      expect(sweep.multiplesOf3000).toHaveLength(7)
      expect(sweep.at375.db, `±${sweep.octaves} octaves, 375 Hz lines, as measured`).toBeLessThan(-174.2 + 3)
      expect(sweep.at3000.db, `±${sweep.octaves} octaves, 3000 Hz lines, as measured`).toBeLessThan(-193.9 + 3)
      // The same sweep with the cutoff held for each block: the test hears the zipper.
      expect(sweep.heldPerBlock.at375.db, `±${sweep.octaves} octaves, held per block`).toBeGreaterThan(-70)
    }
  }, 120_000)

  it('the random-notes probe: the output’s peak at most 1.1 times the input’s (1.026 to 1.039 measured; 8 to 27 before)', () => {
    for (const thump of thumps) {
      expect(thump.steps).toBeGreaterThan(100)
      expect(thump.largestFallOctaves).toBeGreaterThan(3)
      expect(thump.ratio, `seed ${thump.seed}, ${thump.lowHz} to ${thump.highHz} Hz`).toBeLessThanOrEqual(1.1)
    }
    // At 24 dB too; and at `res` 0.75 (Q 2) never past the lowpass's own peak gain held still, 2 / √(1 − 1/16) = 2.07 (1.61 measured).
    expect(cutoffThump({ params: { slope: 1 } }).ratio).toBeLessThanOrEqual(1.1)
    expect(cutoffThump({ params: { res: 0.75 } }).ratio).toBeLessThanOrEqual(2 / Math.sqrt(1 - 1 / 16))
  })

  describe('an audio-rate cutoff: a 5 kHz sine moves it ±4 octaves around 1 kHz at `res` 0.9', () => {
    const frames = RATE
    let seed = 1
    const inputs = {
      'a 1 kHz sine at 0 dBFS': Float32Array.from({ length: frames }, (_, n) => Math.sin((2 * Math.PI * 1000 * n) / RATE)),
      'the thump’s two sines': Float32Array.from({ length: frames }, (_, n) => 0.5 * Math.sin((2 * Math.PI * 55 * n) / RATE) + 0.5 * Math.sin((2 * Math.PI * 220 * n) / RATE)),
      'full-scale noise': Float32Array.from({ length: frames }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1),
    }
    const moved = { cutoff: (n: number) => 1000 * 2 ** (4 * Math.sin((2 * Math.PI * 5000 * n) / RATE)) }
    const peakMoved = (input: Float32Array, params: Record<string, number>, quality: 'normal' | 'high' = 'normal') => peakOf(drive({ type: 'filter', frames, input, quality, params: { res: 0.9, ...params }, perFrame: moved }))
    /** The same filter held still at the worst of 33 cutoffs over the same range. */
    const peakStill = (input: Float32Array, params: Record<string, number>, quality: 'normal' | 'high' = 'normal') => {
      let most = 0
      for (let octave = -4; octave <= 4; octave += 0.25) most = Math.max(most, peakOf(drive({ type: 'filter', frames: frames / 2, input, quality, params: { res: 0.9, cutoff: 1000 * 2 ** octave, ...params } })))
      return most
    }

    it('stays finite, and at its defaults (12 dB, a gain of 0) under +12 dBFS in every mode on the sines (the worst +5.3 dBFS), at `normal` and `high`', () => {
      for (const quality of ['normal', 'high'] as const) for (const mode of [0, 1, 2, 3, 4, 5, 6, 7]) {
        for (const [name, input] of Object.entries(inputs)) {
          const peak = peakMoved(input, { mode }, quality)
          expect(Number.isFinite(peak), `${quality}, mode ${mode}, ${name}`).toBe(true)
          if (name !== 'full-scale noise') expect(dbfs(peak), `${quality}, mode ${mode}, ${name}`).toBeLessThan(12)
        }
      }
    }, 120_000)

    // Full-scale noise has peaks of its own a still filter at Q 5 rings up to +11.3 (lowpass) and +11.6 dBFS (highpass): +12 dBFS is
    // no bound for it. Measured, moved against still at the same quality: lowpass +12.07 / +11.31 (`normal`), +12.95 / +12.77 (`high`);
    // highpass +13.85 / +11.60, +14.53 / +12.31 (the most, 2.25 dB); notch +4.46 / +3.06; all-pass +7.67 / +5.90; the rest under.
    it('on full-scale noise, in every mode at `normal` and `high`, within 3 dB of the same filter held still at the worst of its cutoffs', () => {
      const noise = inputs['full-scale noise']
      for (const quality of ['normal', 'high'] as const) for (const mode of [0, 1, 2, 3, 4, 5, 6, 7]) {
        const moved = dbfs(peakMoved(noise, { mode }, quality))
        const still = dbfs(peakStill(noise, { mode }, quality))
        expect(moved - still, `${quality}, mode ${mode}: ${moved.toFixed(2)} against ${still.toFixed(2)} dBFS`).toBeLessThan(3)
      }
    }, 120_000)

    it('at 24 dB, and a peak or a shelf at +12 dB, it never passes what the same filter held still reaches on the same sines (a 1 kHz sine at the peak of Q 5 twice is +28 dBFS)', () => {
      const settings: ReadonlyArray<Record<string, number>> = [{ mode: 0, slope: 1 }, { mode: 1, slope: 1 }, { mode: 4, gain: 12 }, { mode: 5, gain: 12 }, { mode: 6, gain: 12 }, { mode: 4, gain: 12, slope: 1 }]
      for (const params of settings) for (const name of ['a 1 kHz sine at 0 dBFS', 'the thump’s two sines'] as const) {
        const input = inputs[name]
        expect(peakMoved(input, params), `${JSON.stringify(params)}, ${name}`).toBeLessThanOrEqual(peakStill(input, params))
      }
    }, 120_000)
  })
})

describe('self-oscillation at `res` 1 (decision 15)', () => {
  /** One impulse of `height`, then 3 s; the tone from 1 s on. */
  const ring = (hz: number, height = 1, params: Record<string, number> = {}, quality: 'normal' | 'high' = 'normal') => {
    const input = new Float32Array(3 * RATE)
    input[0] = height
    return drive({ type: 'filter', frames: input.length, input, quality, params: { cutoff: hz, res: 1, ...params } })
  }

  // Measured: within 0.0001 cent everywhere. The three peak at −6.02 dBFS (100 Hz) to −6.4 (4 kHz) at both slopes, and at 8 kHz
  // −7.27 to −8.51 (`high`: −6.36 to −7.53); at 24 dB only the second section rings (the figures: docs/measurements/engine-pi-i5/
  // README.md, step 6). Held at the analysis's −10 to −5 dBFS, tighter than 3 dB around what was measured (−11.5 to −3.0).
  it.each([100, 440, 1000, 4000, 8000])('after one impulse, the lowpass, the highpass and the bandpass ring within ±5 cents of the cutoff at %i Hz, between −12 and 0 dBFS', (hz) => {
    for (const mode of [0, 1, 2]) for (const quality of ['normal', 'high'] as const) for (const slope of [0, 1]) {
      const tone = ring(hz, 1, { mode, slope }, quality).subarray(RATE)
      const cents = centsBetween(frequencyOf(tone, RATE), hz)
      const level = dbfs(peakOf(tone))
      const at = `${FILTER_MODES[mode]}, ${quality}, slope ${slope}`
      expect(Math.abs(cents), at).toBeLessThan(5)
      // Held tighter than the check, as measured.
      expect(Math.abs(cents), at).toBeLessThan(0.01)
      expect(level, at).toBeGreaterThan(-12)
      expect(level, at).toBeLessThan(0)
      expect(level, `${at}, as measured`).toBeGreaterThan(-10)
      expect(level, `${at}, as measured`).toBeLessThan(-5)
    }
  }, 120_000)

  it('the notch, the peak, the all-pass and the shelves stop at Q 50 (the owner, 2026-12-05): at `res` 1 they render what `res` 0.99 does, bit for bit, the biquad’s response at Q 50, and their ring ends', () => {
    // 4 s: at Q 50 the slowest ring (a low shelf at 100 Hz, +12 dB, 24 dB) still holds 0.14 dB of its response after 2.
    const impulse = new Float32Array(4 * RATE)
    impulse[0] = 1
    for (const mode of [3, 4, 5, 6, 7]) for (const slope of [0, 1]) for (const cutoff of [100, 1000, 10000]) {
      const gain = mode >= 4 && mode <= 6 ? 12 : 0
      const at = `${FILTER_MODES[mode]}, ${cutoff} Hz, slope ${slope}`
      const h = drive({ type: 'filter', frames: impulse.length, input: impulse, params: { mode, cutoff, res: 1, gain, slope } })
      expect(Array.from(h), at).toEqual(Array.from(drive({ type: 'filter', frames: impulse.length, input: impulse, params: { mode, cutoff, res: 0.99, gain, slope } })))
      for (const hz of FREQUENCIES) {
        const expected = biquadDb(mode, cutoff, 50, gain, hz, slope + 1)
        if (expected < -60) continue
        expect(Math.abs(responseDb(h, hz) - expected), `${at}, at ${hz.toFixed(0)} Hz`).toBeLessThan(0.1)
      }
      // Its ring falls away: the last 100 ms more than 80 dB under the impulse.
      expect(dbfs(peakOf(h.subarray(impulse.length - RATE / 10))), at).toBeLessThan(-80)
    }
    // Under a buffer that moves past 0.99, the same as one held at 0.99.
    const noise = Float32Array.from({ length: RATE / 4 }, (_, n) => Math.sin(n * 0.37) * Math.cos(n * 0.011))
    for (const mode of [3, 4, 7]) {
      const moved = drive({ type: 'filter', frames: noise.length, input: noise, params: { mode, cutoff: 700, gain: 6 }, perFrame: { res: (n) => 0.99 + 0.01 * ((n % 300) / 300) } })
      expect(Array.from(moved), FILTER_MODES[mode]).toEqual(Array.from(drive({ type: 'filter', frames: noise.length, input: noise, params: { mode, cutoff: 700, gain: 6 }, perFrame: { res: () => 0.99 } })))
    }
  }, 120_000)

  it('is finite for an input of +24 dBFS, and rings level with it before it falls back', () => {
    for (const slope of [0, 1]) {
      const out = ring(440, 10 ** (24 / 20), { slope })
      expect(out.every(Number.isFinite), `slope ${slope}`).toBe(true)
      expect(dbfs(peakOf(out)), `slope ${slope}`).toBeLessThan(30)
    }
    // A sustained full-scale saw at the cutoff's harmonic (the 10th): bounded near what 0.95 gives it, where `res` 0.999 (Q 500)
    // linear would be far louder. Measured +12.78 dBFS against +8.58 at 0.95 (+4.2 dB); held at 6 dB over 0.95, the analysis's,
    // tighter than 3 dB over what was measured. (Before the owner's call of 2026-12-06, "never quieter than at 0.95", this read
    // +4.5 and was held under +6 dBFS: the ring pulled down to the input's level.)
    const saw = Float32Array.from({ length: 2 * RATE }, (_, n) => 2 * ((110 * n) / RATE - Math.floor((110 * n) / RATE)) - 1)
    const sustained = (res: number) => dbfs(peakOf(drive({ type: 'filter', frames: saw.length, input: saw, params: { cutoff: 1100, res } }).subarray(RATE)))
    expect(sustained(1) - sustained(0.95)).toBeLessThanOrEqual(6)
  })

  // Measured, from 0.5 s after the stop, every 0.5 s: −5.40 then −6.02 dBFS at 24 dB, −5.96 then −6.02 at 12 dB, in all three modes
  // (the bandpass at 24 dB as at 12); 1 s after a −1 dBFS note, −6.02 at both. Before the target followed the node's input (it
  // followed the first section's output, up to +20 dB over it), 24 dB read +9.8, +5.4, +1.0, −3.3 dBFS, and +11.8 after the note.
  // Held 3 dB from what was measured (decision 3's ratchet): under −2.4 and −3.0 dBFS, over −9.
  it('the ring left after a −6 dBFS sine at the cutoff stops (440 Hz, 0.5 s): level with the input or about −6 dBFS (decision 15), at 12 and 24 dB, from 0.5 s after it on', () => {
    const frames = 5 * RATE
    const noteOf = (amp: number) => Float32Array.from({ length: frames }, (_, n) => (n < RATE / 2 ? amp * Math.sin((2 * Math.PI * 440 * n) / RATE) : 0))
    const sine = noteOf(0.5)
    const note = noteOf(10 ** (-1 / 20))
    for (const mode of [0, 1, 2]) for (const slope of [0, 1]) {
      const at = `${FILTER_MODES[mode]}, slope ${slope}`
      const out = drive({ type: 'filter', frames, input: sine, params: { cutoff: 440, res: 1, mode, slope } })
      for (let start = RATE; start < frames; start += RATE / 2) {
        const level = dbfs(peakOf(out.subarray(start, start + RATE / 2)))
        expect(level, `${at}, from ${start / RATE} s`).toBeLessThan(start === RATE ? -5.4 + 3 : -6.02 + 3)
        expect(level, `${at}, from ${start / RATE} s`).toBeGreaterThan(-6.02 - 3)
      }
      const after = dbfs(peakOf(drive({ type: 'filter', frames, input: note, params: { cutoff: 440, res: 1, mode, slope } }).subarray(1.5 * RATE, 1.6 * RATE)))
      expect(after, `${at}, 1 s after a −1 dBFS note`).toBeLessThan(-6.02 + 3)
      expect(after, `${at}, 1 s after a −1 dBFS note`).toBeGreaterThan(-6.02 - 3)
    }
  }, 60_000)

  it('is silent from silence, at 12 and 24 dB, at `normal` and `high`, with the drive in or out', () => {
    for (const quality of ['normal', 'high'] as const) for (const slope of [0, 1]) for (const driven of [0, 1]) {
      const out = drive({ type: 'filter', frames: RATE, input: new Float32Array(RATE), quality, params: { cutoff: 1000, res: 1, slope, drive: driven } })
      expect(out.every((value) => value === 0), `${quality}, slope ${slope}, drive ${driven}`).toBe(true)
    }
  })
})

describe('the top of `res`: over 0.95 the lowpass, the highpass and the bandpass take back only what `res` adds (the owner, 2026-12-06)', () => {
  /*
   * The bound of the analysis's recommendation (its variant N3): over a ceiling of the input's level (or −6 dBFS) plus its level now,
   * the loop's damping slides back towards Q 10 and never past it; at `res` 1 a ring under its target grows by a gain on the state.
   * Its figures come from a float64 model; each was retaken here on the node and is held by decision 3's ratchet, 3 dB from what was
   * measured, or by the analysis's own hold where that is the stricter (each says which). Every figure: the README, step 6.
   */
  const series = topSeries()

  // Measured: no RMS falls from one step to the next (the most −0.00 dB) and none along the route; the most any step of the lowpass
  // or the highpass peaks over 0.95 is +5.5 dB (the highpass's saw), and the −26 dBFS sine stays under 0 dBFS (−0.9). Held: falls of
  // at most 0.3 dB, the analysis's; the peak under the louder of 0.95's + 8 dB and 0 dBFS, the analysis's (3 dB over the measured +5.5
  // would be 8.5). The bandpass's share of the band rises 20 dB from 0.95 to 1, 4 dB per 0.01 (`SHARE_SLOPE`): its peak passes 0.95's
  // by that rise and at most 6.75 dB more (the 24 dB saw at 1; the −6 dBFS sine by the rise alone, −6.0 → +14.0 dBFS; the 12 dB saw
  // −14.4 → +11.4). Held 3 dB over that (decision 3's ratchet): the louder of 0.95's + the rise + 9.75 dB and 0 dBFS.
  it('never quieter (replaces round 1’s "no `res` over 0.95 far louder"): held at each step from 0.95 to 1 and routed from 0.95 into 1, four inputs, the lowpass, the highpass and the bandpass at 12 and 24 dB, no RMS falls by more than 0.3 dB, and no peak passes 0.95’s by more than 8 dB (the bandpass: its share’s rise and 9.75 dB)', () => {
    for (const { mode, slope, input, steps, route } of series) {
      const at = `${FILTER_MODES[mode]}, slope ${slope}, ${input}`
      const first = steps[0]!
      expect(first.res).toBe(0.95)
      for (let i = 1; i < steps.length; i++) {
        const step = steps[i]!
        expect(Number.isFinite(step.peak), `${at}, res ${step.res}`).toBe(true)
        expect(step.rms - steps[i - 1]!.rms, `${at}, res ${step.res}: RMS ${step.rms.toFixed(2)} after ${steps[i - 1]!.rms.toFixed(2)} dBFS`).toBeGreaterThanOrEqual(-0.3)
        const room = mode === 2 ? 400 * (step.res - 0.95) + 6.75 + 3 : 8
        expect(step.peak, `${at}, res ${step.res}: peak ${step.peak.toFixed(2)} against ${first.peak.toFixed(2)} at 0.95`).toBeLessThanOrEqual(Math.max(first.peak + room, 0))
      }
      // Along the route, per 100 ms: a periodic input never falls from one window to the next; noise, whose RMS over 100 ms moves by
      // itself, never under the same window held at 0.95.
      if (!input.includes('noise')) {
        for (let w = 1; w < route.length; w++) expect(route[w]! - route[w - 1]!, `${at}, routed, window ${w}`).toBeGreaterThanOrEqual(-0.3)
      }
    }
    // Noise along the route against the same noise held at 0.95, window by window.
    const frames = 2 * RATE
    let seed = 5
    const noise = Float32Array.from({ length: frames }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
    const windowRms = (out: Float32Array, w: number) => {
      let sum = 0
      for (let i = (w * RATE) / 10; i < ((w + 1) * RATE) / 10; i++) sum += (out[i] as number) ** 2
      return 10 * Math.log10(sum / (RATE / 10))
    }
    for (const mode of [0, 1, 2]) for (const slope of [0, 1]) {
      const held = drive({ type: 'filter', frames, input: noise, params: { mode, cutoff: 1000, res: 0.95, slope } })
      const routed = drive({ type: 'filter', frames, input: noise, params: { mode, cutoff: 1000, slope }, perFrame: { res: (n) => Math.min(1, 0.95 + (0.05 * n) / RATE) } })
      for (let w = 0; w < 20; w++) expect(windowRms(routed, w) - windowRms(held, w), `${FILTER_MODES[mode]}, slope ${slope}, noise routed, window ${w}`).toBeGreaterThanOrEqual(-0.3)
    }
  }, 120_000)

  // Measured, the −12 dBFS saw swept 150 Hz to 4.5 kHz: at 24 dB RMS +2.9 at 0.96 and +3.4 dBFS at 0.99 (+0.5 dB; +3.7 before the
  // target followed the node's input; round 1 read 8.4 dB quieter), the peak +18.0 at 0.97 as at 0.95 (0.0 dB); at 12 dB the peak +0.3 → +3.4 dBFS from 0.95 to 1 (round 1 fell to −3.0).
  it('the saw swept through the 24 dB lowpass: no quieter at 0.99 than at 0.96, and its peak at 0.97 within 0.5 dB of the linear filter’s at 0.95; at 12 dB its peak never falls as `res` rises', () => {
    const at24 = new Map(topSweep(1).map((row) => [row.res, row]))
    expect(at24.get(0.99)!.rms - at24.get(0.96)!.rms).toBeGreaterThanOrEqual(0)
    expect(Math.abs(at24.get(0.97)!.peak - at24.get(0.95)!.peak)).toBeLessThan(0.5)
    const at12 = topSweep(0)
    for (let i = 1; i < at12.length; i++) expect(at12[i]!.peak - at12[i - 1]!.peak, `12 dB, res ${at12[i]!.res}`).toBeGreaterThanOrEqual(-0.3)
  }, 60_000)

  // Measured (the louder product against the louder tone): −40.6, −34.1, −30.3, −27.6, −26.5, −25.7, −25.6 dBc at 0.96 to 1 (round 1:
  // −18.0 at 0.98, −14.7 at 0.99, −12.5 at 1); at −30 dBFS each −171 to −173 dBc to 0.99 (the linear filter: the ring stays under
  // its ceiling). Held 3 dB over what was measured (−31.1 / −27.3 / −24.6 / −22.6), 0.1 dB stricter than the analysis's −31 / −27 /
  // −24.5 / −22.5; the quiet pair under −100, the analysis's (the owner's call: about −30 dBc on a loud chord kept as character).
  it('intermodulation: 440 + 523 Hz at −18 dBFS each through the lowpass at 470 Hz, the products at 357 and 606 Hz, about −30 dBc at 0.98; at −30 dBFS each, none (under −100 dBc) to 0.99', () => {
    const held = new Map([[0.97, -34.1], [0.98, -30.3], [0.99, -27.6], [1, -25.6]])
    for (const row of topIntermodulation(-18, [...held.keys()])) expect(row.dbc, `res ${row.res}`).toBeLessThan(held.get(row.res)! + 3)
    for (const row of topIntermodulation(-30, [0.96, 0.97, 0.98, 0.99])) expect(row.dbc, `−30 dBFS each, res ${row.res}`).toBeLessThan(-100)
  }, 60_000)

  // Measured: within 0.013 cent in every window from the first (round 1: −56 cents in the first four cycles at 110 Hz, −19 in the next);
  // within 1 dB of its level after 5 cycles at both. Held at the analysis's ±1 cent and 8 cycles.
  it.each([110, 440])('the ring starts in tune at %i Hz: `res` 1 after an impulse of 0.01, each of the first six 4-cycle windows within ±1 cent of the cutoff, within 1 dB of its level in at most 8 cycles', (hz) => {
    const { cents, cycles } = topOnset(hz)
    for (let w = 0; w < 6; w++) expect(Math.abs(cents[w]!), `window ${w}: ${cents[w]} cents`).toBeLessThan(1)
    expect(cycles).toBeLessThanOrEqual(8)
  })

  // Measured: +0.0023 cent, +0.39 dBFS, the third harmonic −98.7 dBc (round 1: 13.6 cents sharp, −5.4 dBFS, −30.1 dBc). Held: the
  // pitch at the analysis's ±2 cents; the level 3 dB either side of what was measured (−2.6 to +3.4) and under the analysis's +3, the
  // stricter of each; the third harmonic 3 dB over what was measured (the analysis's −70 is looser).
  it('the whistle under an input: `res` 1 with a full-scale 110 Hz sine passing, the cutoff at 1100 Hz: the whistle in tune, at its level, and the input kept clean', () => {
    const { cents, levelDbfs, thirdDbc } = topWhistle()
    expect(Math.abs(cents)).toBeLessThan(2)
    expect(levelDbfs).toBeGreaterThan(0.39 - 3)
    expect(levelDbfs).toBeLessThan(3)
    expect(thirdDbc).toBeLessThan(-98.7 + 3)
  })

  // Measured −6.09 dBFS (the linear filter at 0.99 +17.6, at 0.95 −83; round 1 −15.3). Held 3 dB under it, the analysis's −10 looser.
  it('the ring after a loud hit: a full-scale 1 kHz sine for 100 ms, the cutoff at 1 kHz, `res` 0.99, rings on 30 to 100 ms after it', () => {
    expect(topRingAfterHit()).toBeGreaterThan(-6.09 - 3)
  })

  // Measured, at the cutoff: +0.06 dB at 0.9501, +5.94 at 0.96, then +6.50, +7.52, +10.02 per 0.01 to 0.99 (round 1: +10.4 in the
  // first 0.01); two octaves above, +4.00 dB per 0.01 throughout. Held at the analysis's bounds.
  it('the bandpass rises smoothly into its self-oscillation (the owner, 2026-12-06): no step at 0.95, about 4 dB per 0.01 of `res` on its skirt', () => {
    const rows = new Map(topBandpass().map((row) => [row.res, row]))
    const rise = (from: number, to: number, field: 'atCutoff' | 'twoOctavesAbove') => rows.get(to)![field] - rows.get(from)![field]
    expect(Math.abs(rows.get(0.95)!.atCutoff)).toBeLessThan(0.1)
    expect(rise(0.95, 0.9501, 'atCutoff')).toBeLessThan(0.3)
    expect(rise(0.95, 0.96, 'atCutoff')).toBeGreaterThan(4)
    expect(rise(0.95, 0.96, 'atCutoff')).toBeLessThan(7)
    for (const [from, to] of [[0.96, 0.97], [0.97, 0.98], [0.98, 0.99]] as const) {
      expect(rise(from, to, 'atCutoff'), `${from} to ${to}`).toBeGreaterThan(5)
      expect(rise(from, to, 'atCutoff'), `${from} to ${to}`).toBeLessThan(11)
    }
    for (const [from, to] of [[0.95, 0.96], [0.96, 0.97], [0.97, 0.98], [0.98, 0.99]] as const) expect(Math.abs(rise(from, to, 'twoOctavesAbove') - 4), `two octaves above, ${from} to ${to}`).toBeLessThan(0.2)
  }, 60_000)

  // Measured: the lowpass and the highpass 1.00 to 1.01, the bandpass 2.94 to 2.97 at 12 dB (the corner of the route at 1, where its
  // share turns) and 1.05 to 1.07 at 24 dB. Held at the analysis's bounds.
  it('a route of `res` 0.9 → 1 → 0.9 in 6, 2 and 0.2 s on two sines: no click (the largest second difference in 5 ms against its neighbours under 1.5, the bandpass under 4)', () => {
    for (const { route, mode, slope, worst, finite } of topRoute()) {
      const at = `${route}, ${FILTER_MODES[mode]}, slope ${slope}`
      expect(finite, at).toBe(true)
      expect(worst, at).toBeLessThan(mode === 2 ? 4 : 1.5)
    }
  }, 120_000)

  it('stays finite under stress: `res` and the cutoff at audio rate, 20 Hz, 20 kHz, 20 kHz key-tracked to the hold at 0.45 of the rate (`normal` and `high`), 44.1 kHz, +60 dBFS and 1e-12, every mode that self-oscillates at both slopes', () => {
    const rows = topStress()
    expect(rows).toHaveLength(84)
    for (const { name, mode, slope, finite } of rows) expect(finite, `${name}, ${FILTER_MODES[mode]}, slope ${slope}`).toBe(true)
  }, 120_000)

  it('is the linear filter bit for bit on every frame at or under 0.95, inside the bounded loop: a block whose last frame crosses 0.95 renders its frames before the crossing as `res` there renders them, at `normal` and `high`', () => {
    let seed = 11
    const frames = 8 * 128
    const input = Float32Array.from({ length: frames }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
    const bits = (values: Float32Array) => Array.from(new Uint32Array(Float32Array.from(values).buffer))
    for (const quality of ['normal', 'high'] as const) for (const mode of [0, 1, 2]) for (const slope of [0, 1]) for (const block of [0, 3, 7]) {
      const crossing = block * 128 + 127
      // `res` moving within 0.5 to 0.95, the cutoff too; the crossing frame over the bound in one render, at 0.95 in the other.
      const moving = (n: number) => 0.5 + 0.45 * Math.abs(Math.sin(n / 37))
      const over = drive({ type: 'filter', frames: crossing + 1, input, quality, params: { mode, slope }, perFrame: { res: (n) => (n === crossing ? 0.97 : moving(n)), cutoff: (n) => 400 * 2 ** Math.sin(n / 90) } })
      const under = drive({ type: 'filter', frames: crossing + 1, input, quality, params: { mode, slope }, perFrame: { res: (n) => (n === crossing ? 0.95 : moving(n)), cutoff: (n) => 400 * 2 ** Math.sin(n / 90) } })
      const at = `${quality}, ${FILTER_MODES[mode]}, slope ${slope}, crossing at ${crossing}`
      expect(bits(over.subarray(0, crossing)), at).toEqual(bits(under.subarray(0, crossing)))
      // The crossing frame itself runs over the bound: it differs.
      expect(over[crossing], at).not.toBe(under[crossing])
    }
  }, 60_000)

  // At 12 dB the section is the linear filter's under its ceiling, the biquad at Q; at 24 dB the first section is at Q 10 over the
  // bound (the owner, 2026-12-06), so the response is the biquad at Q 10 times the biquad at Q. Measured within 0.1 dB as before.
  it('a small signal keeps the linear response over the bound: an impulse of 0.01 at `res` 0.97 and 0.99, within 0.1 dB of the biquad at 31 frequencies (at 24 dB the first section at Q 10; the bandpass by its share of the band, `m1 / k`)', () => {
    const impulse = new Float32Array(2 * RATE)
    impulse[0] = 0.01
    for (const mode of [0, 1, 2]) for (const res of [0.97, 0.99]) for (const cutoff of [100, 1000, 10000]) for (const slope of [0, 1]) {
      const h = drive({ type: 'filter', frames: impulse.length, input: impulse, params: { mode, cutoff, res, slope } }).map((value) => value * 100)
      const k = 2 * (1 - res)
      // The bandpass's share of the band over the bound (`mixAt`): 0.1 · 10^u, u = (res − 0.95) / 0.05, from k at 0.95 to 1 at `res` 1;
      // at 24 dB the second section's only (the first is the biquad at Q 10, its share k there).
      const share = mode === 2 ? (0.1 * 10 ** ((res - 0.95) / 0.05)) / k : 1
      const at = `${FILTER_MODES[mode]}, res ${res}, ${cutoff} Hz, slope ${slope}`
      const expectedAt = (hz: number) => biquadDb(mode, cutoff, 0.5 / (1 - res), 0, hz, 1) + (slope === 1 ? biquadDb(mode, cutoff, 10, 0, hz, 1) : 0) + 20 * Math.log10(share)
      // Read within 60 dB of the response's peak (+68 dB at Q 50 twice): further down, the float32 output's rounding of the ring
      // sets the reading (0.3 dB at 502 Hz, 123 dB under the peak), not the filter.
      const top = Math.max(...FREQUENCIES.map(expectedAt), expectedAt(cutoff))
      for (const hz of FREQUENCIES) {
        const expected = expectedAt(hz)
        if (expected < -60 || expected < top - 60) continue
        expect(Math.abs(responseDb(h, hz) - expected), `${at}, at ${hz.toFixed(0)} Hz`).toBeLessThan(0.1)
      }
    }
  }, 120_000)

  it('the level follower starts afresh on entering the bound: +12 dBFS at `res` 1 for 0.5 s, `res` 0.9 for 3.5 s, then `res` 1 and an impulse of 0.01 ring as a filter made now does (S1)', () => {
    const length = 6 * RATE
    const input = Float32Array.from({ length }, (_, n) => (n < RATE / 2 ? 4 * Math.sin((2 * Math.PI * 440 * n) / RATE) : n === 4 * RATE ? 0.01 : 0))
    const res = (start: number) => (start < RATE / 2 || start >= 4 * RATE ? 1 : 0.9)
    const later = dbfs(peakOf(drive({ type: 'filter', frames: length, input, params: { cutoff: 440 }, perBlock: { res } }).subarray(5 * RATE)))
    const fresh = new Float32Array(2 * RATE)
    fresh[0] = 0.01
    const made = dbfs(peakOf(drive({ type: 'filter', frames: fresh.length, input: fresh, params: { cutoff: 440, res: 1 } }).subarray(RATE)))
    // Measured −6.02 against −6.02; +3.33 dBFS with the follower kept from before (the fix taken out).
    expect(Math.abs(later - made), `${later.toFixed(2)} against ${made.toFixed(2)} dBFS`).toBeLessThan(0.5)
  })
})

describe('the drive (decision 16)', () => {
  const LENGTH = SETTLE + FRAMES
  const sineAt = (hz: number, level: number, frames = LENGTH) => Float32Array.from({ length: frames }, (_, n) => level * Math.sin((2 * Math.PI * hz * n) / RATE))
  /** A 5003 Hz sine at `db` dBFS through drive 1 (+36 dB into the curve), the filter a peak at 0 dB (its input exactly), in band. */
  const figure = (db: number, quality: 'normal' | 'high') => aliasing(drive({ type: 'filter', frames: LENGTH, input: sineAt(5003, 10 ** (db / 20)), quality, params: { mode: 4, gain: 0, drive: 1 } }), RATE, 5003).inBand

  it('a 5003 Hz sine at drive 1: the aliasing figure written down at `normal`, and at least 20 dB better at `high` at −18 dBFS (+18 dB into the curve, step 3’s tone)', () => {
    const [normal, high] = [figure(-18, 'normal'), figure(-18, 'high')]
    // Measured −29.83 and −56.14 dB: 26.3 dB better (step 3's ADAA through the kit's oversampler read −29.8 and −56.1 at +18 dB).
    expect(normal).toBeLessThan(-29.83 + 3)
    expect(high).toBeLessThan(-56.14 + 3)
    expect(normal - high).toBeGreaterThanOrEqual(20)
  })

  it('louder sines, recorded: at 0 dBFS −26.95 at `normal` and −43.20 at `high` (16.3 dB better), at −12 dBFS −27.67 and −46.92 (19.3)', () => {
    // The fold of the 17th harmonic at 2× (85 051 Hz to 10 949 Hz), which first-order ADAA's box at 96 kHz barely lowers, sets `high`
    // on a near-square. The owner's call (2026-12-05): the 20 dB holds at step 3's level, these are written down and ratcheted.
    expect(figure(0, 'normal')).toBeLessThan(-26.95 + 3)
    expect(figure(0, 'high')).toBeLessThan(-43.2 + 3)
    expect(figure(-12, 'normal')).toBeLessThan(-27.67 + 3)
    expect(figure(-12, 'high')).toBeLessThan(-46.92 + 3)
  })

  it('moved from 0 to 0.2 and back on a 110 Hz sine at −20 dBFS: the largest second difference under −60 dBFS, set at a block’s start or ramped over 10 ms', () => {
    const frames = RATE
    const input = sineAt(110, 0.1, frames)
    const set = { drive: (start: number) => (start >= 12800 && start < 25600 ? 0.2 : 0) }
    const ramp = (n: number) => (n < 12800 ? 0 : n < 13280 ? (0.2 * (n - 12800)) / 480 : n < 25600 ? 0.2 : n < 26080 ? 0.2 * (1 - (n - 25600) / 480) : 0)
    // Measured: −91.93 (set) and −93.20 (ramped) at `normal`, −92.41 and −93.46 at `high`; the sine alone −93.66.
    for (const quality of ['normal', 'high'] as const) {
      expect(secondDifference(drive({ type: 'filter', frames, input, quality, perBlock: set }), 4800), `${quality}, set`).toBeLessThan(-60)
      expect(secondDifference(drive({ type: 'filter', frames, input, quality, perFrame: { drive: ramp } }), 4800), `${quality}, ramped`).toBeLessThan(-60)
    }
  })

  it('at 0 the output is the filter’s alone, bit for bit: a trapezoidal state-variable lowpass written out here, with no buffer and under buffers', () => {
    const frames = 4 * 128
    let seed = 3
    const input = Float32Array.from({ length: frames }, () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * 2 - 1)
    const cutoffAt = (n: number) => 300 * 20 ** (0.5 + 0.5 * Math.sin(n / 40))
    /** Simper's lowpass, one section or two, g = tanPi(cutoff / rate), k = 2·(1 − res), in the node's order of operations. */
    const reference = (cutoff: (n: number) => number, res: number, twice: boolean): Float32Array => {
      const out = new Float32Array(frames)
      let [s1, s2, t1, t2] = [0, 0, 0, 0]
      for (let n = 0; n < frames; n++) {
        const g = tanPi(Math.fround(cutoff(n)) / RATE)
        const k = 2 * (1 - res)
        const a1 = 1 / (1 + g * (g + k))
        const a2 = g * a1
        const a3 = g * (g * a1)
        const x = input[n] as number
        const v3 = x - s2
        const v1 = a1 * s1 + a2 * v3
        const v2 = s2 + a2 * s1 + a3 * v3
        s1 = 2 * v1 - s1
        s2 = 2 * v2 - s2
        let y = 0 * x + 0 * v1 + 1 * v2
        if (twice) {
          const w3 = y - t2
          const w1 = a1 * t1 + a2 * w3
          const w2 = t2 + a2 * t1 + a3 * w3
          t1 = 2 * w1 - t1
          t2 = 2 * w2 - t2
          y = 0 * y + 0 * w1 + 1 * w2
        }
        out[n] = y
      }
      return out
    }
    const bits = (values: Float32Array) => Array.from(new Uint32Array(Float32Array.from(values).buffer))
    for (const slope of [0, 1]) {
      const still = drive({ type: 'filter', frames, input, params: { cutoff: 700, res: 0.6, slope } })
      expect(bits(still), `slope ${slope}`).toEqual(bits(reference(() => 700, 0.6, slope === 1)))
      const moving = drive({ type: 'filter', frames, input, params: { res: 0.6, slope }, perFrame: { cutoff: cutoffAt } })
      expect(bits(moving), `slope ${slope}, moving`).toEqual(bits(reference(cutoffAt, 0.6, slope === 1)))
      // The drive under a buffer that holds 0 is no drive.
      const zeros = drive({ type: 'filter', frames, input, params: { res: 0.6, slope }, perFrame: { cutoff: cutoffAt, drive: () => 0 } })
      expect(bits(zeros), `slope ${slope}, drive buffered at 0`).toEqual(bits(reference(cutoffAt, 0.6, slope === 1)))
    }
  })

  it('small signals keep their level: a 110 Hz sine at −60 dBFS (−24 dB into the curve) through drive 1 within 0.1 dB of the undriven filter', () => {
    const input = sineAt(110, 0.001, RATE)
    const plain = peakOf(drive({ type: 'filter', frames: RATE, input, params: {} }).subarray(RATE / 2))
    const driven = peakOf(drive({ type: 'filter', frames: RATE, input, params: { drive: 1 } }).subarray(RATE / 2))
    expect(Math.abs(dbfs(driven) - dbfs(plain))).toBeLessThan(0.1)
    expect(driven).not.toBe(plain)
  })
})

describe.runIf(process.env.QUALITY_FIGURES)('the figures', () => {
  // Run: QUALITY_FIGURES=1 npx vitest run tests/quality/filter.quality.test.ts -t 'the figures'
  it('prints the filter’s figures as JSON (docs/measurements/engine-pi-i5/README.md, step 6)', () => {
    process.stdout.write(`${JSON.stringify(filterNowFigures(), null, 1)}\n`)
  }, 300_000)
})
