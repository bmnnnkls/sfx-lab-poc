import { describe, expect, it } from 'vitest'
import { EdgeWave, PULSE } from './kit-edges'
import { FRAMES, SETTLE, aliasing, aliasingUnderSweep, centsBetween, frequencyOf, harmonicLevels, hzOf, levelAt, levelsAtMultiples, noteOf, sawIdeal, squareIdeal } from './quality'
import { cutoffThump, drive } from './quality-drive'

/*
 * The quality measures against signals whose spectrum is known: a sine, a naive saw (computed here, its folded components at
 * the places and levels the folding gives), and a saw built from its harmonics below the Nyquist frequency (no aliasing at all).
 * The measures agree with them to 0.5 dB and 0.1 cent (step 1 of I5's plan); the frequency estimate does far better.
 */

const RATE = 48000
const LENGTH = SETTLE + FRAMES
/** The figure of a signal with nothing off the grid: the Blackman-Harris window's own sidelobes at the guard's edge, about −91 dB. */
const FLOOR = 88

/** A naive saw of peak 1, the oscillator's wave: 2·phase − 1. */
const naiveSaw = (hz: number, length = LENGTH): Float32Array => Float32Array.from({ length }, (_, n) => 2 * (((hz * n) / RATE) % 1) - 1)

/** A saw of its harmonics below the Nyquist frequency, 2/(πk) each: nothing to fold. */
const additiveSaw = (hz: number, length = LENGTH): Float32Array => {
  const out = new Float64Array(length)
  for (let k = 1; k * hz < RATE / 2; k++) for (let n = 0; n < length; n++) out[n] = (out[n] as number) - sawIdeal(k) * Math.sin((2 * Math.PI * k * hz * n) / RATE)
  return Float32Array.from(out)
}

const sine = (hz: number, amplitude = 1, length = LENGTH): Float32Array => Float32Array.from({ length }, (_, n) => amplitude * Math.sin((2 * Math.PI * hz * n) / RATE + 0.3))

const db = (ratio: number): number => 20 * Math.log10(ratio)

/**
 * What folding gives a naive saw, worked out from its Fourier series without the FFT: harmonic k has amplitude 2/(πk), and
 * above the Nyquist frequency it lands at |k·f − round(k·f / rate)·rate|. The strongest image off the grid in a band, against the fundamental (1/k).
 */
const foldedFigure = (hz: number, lowHz: number, highHz: number): { level: number; at: number } => {
  let best = { level: -Infinity, at: 0 }
  const guard = 6 * (RATE / FRAMES)
  for (let k = 1; k < 3000; k++) {
    const f = k * hz
    if (f <= RATE / 2) continue
    const at = Math.abs(f - Math.round(f / RATE) * RATE)
    const harmonic = Math.round(at / hz)
    if (at < lowHz || at > highHz || Math.abs(at - harmonic * hz) < guard) continue
    if (db(1 / k) > best.level) best = { level: db(1 / k), at }
  }
  return best
}

describe('the level at a frequency', () => {
  it('reads a sine’s amplitude in dBFS, windowed or not, and a line the sine does not have far below it', () => {
    const tone = sine(3000, 0.25, 48000)
    expect(levelAt(tone, RATE, 3000)).toBeCloseTo(db(0.25), 1)
    expect(levelAt(tone, RATE, 3100)).toBeLessThan(-90)
    const lines = levelsAtMultiples(tone, RATE, 3000, 8)
    expect(lines[0]).toBeCloseTo(db(0.25), 1)
    expect(Math.max(...lines.slice(1))).toBeLessThan(-90)
  })
})

describe('a pure sine', () => {
  it('has no component off the grid and no harmonics: the figures are the window’s floor', () => {
    const tone = sine(2093.0045, 0.5)
    const figure = aliasing(tone, RATE, 2093.0045)
    expect(figure.inBand).toBeLessThan(-FLOOR)
    expect(figure.wholeBand).toBeLessThan(-FLOOR)
    const levels = harmonicLevels(tone, RATE, 2093.0045, () => 1)
    expect(levels[0]?.dbfs).toBeCloseTo(db(0.5), 2)
    expect(Math.max(...levels.slice(1).map((level) => level.dbfs))).toBeLessThan(-110)
  })

  it('reads its level the same wherever it sits between two bins', () => {
    for (const hz of [1000, 1000.2, 1000.36, 1000.5]) expect(harmonicLevels(sine(hz), RATE, hz, () => 1)[0]?.dbfs).toBeCloseTo(0, 2)
  })

  it('reads an alias it is given at its place and level', () => {
    const tone = Float32Array.from(sine(1000, 1)).map((value, n) => value + 0.001 * Math.sin((2 * Math.PI * 7777.7 * n) / RATE))
    const figure = aliasing(tone, RATE, 1000)
    expect(figure.inBand).toBeCloseTo(-60, 1)
    expect(Math.abs(figure.inBandHz - 7777.7)).toBeLessThan(2)
  })
})

describe('the frequency of a tone', () => {
  it('is within 0.001 cent on a clean sine from C0 to C8', () => {
    for (let note = 12; note <= 108; note += 4.7) {
      const hz = hzOf(note)
      expect(Math.abs(centsBetween(frequencyOf(sine(hz), RATE), hz)), `${hz} Hz`).toBeLessThan(0.001)
    }
  }, 60_000)

  it('is within 0.1 cent on the fundamental of a saw, naive or built of its harmonics, and given a hint', () => {
    for (const hz of [110, 440.7, 2093.0045]) {
      expect(Math.abs(centsBetween(frequencyOf(additiveSaw(hz), RATE), hz)), `additive ${hz}`).toBeLessThan(0.1)
      expect(Math.abs(centsBetween(frequencyOf(naiveSaw(hz), RATE, { hint: hz }), hz)), `naive ${hz}`).toBeLessThan(0.1)
    }
  })

  it('sees what a node renders: the oscillator at note 69 + 12·log2(f/440)', () => {
    const rendered = drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 0, pitch: noteOf(333.3) } })
    expect(Math.abs(centsBetween(frequencyOf(rendered, RATE), 333.3))).toBeLessThan(0.01)
  })
})

describe('a naive saw', () => {
  it('has its folded components at the places and levels the folding gives, within 0.5 dB', () => {
    for (const hz of [2093.0045, 1318.51, 987.77]) {
      const figure = aliasing(naiveSaw(hz), RATE, hz)
      const inBand = foldedFigure(hz, 20, 16000)
      const whole = foldedFigure(hz, 0, RATE / 2)
      expect(figure.inBand, `${hz} Hz in band`).toBeCloseTo(inBand.level, 0)
      expect(Math.abs(figure.inBand - inBand.level)).toBeLessThan(0.5)
      expect(Math.abs(figure.inBandHz - inBand.at)).toBeLessThan(3)
      expect(Math.abs(figure.wholeBand - whole.level), `${hz} Hz whole band`).toBeLessThan(0.5)
      expect(Math.abs(figure.wholeBandHz - whole.at)).toBeLessThan(3)
    }
  })

  it('has the harmonics of 1/k, within 0.5 dB, where the fold does not land on them', () => {
    const levels = harmonicLevels(naiveSaw(110), RATE, 110, sawIdeal, { maxHz: 10000 })
    expect(levels.length).toBeGreaterThan(80)
    for (const level of levels) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(0.5)
  })

  it('at C7 is hundreds of times more aliased than the saw of its harmonics', () => {
    expect(aliasing(naiveSaw(2093.0045), RATE, 2093.0045).inBand).toBeGreaterThan(-35)
    expect(aliasing(additiveSaw(2093.0045), RATE, 2093.0045).inBand).toBeLessThan(-FLOOR)
  })
})

describe('a saw of its harmonics', () => {
  it('has nothing off the grid, and every harmonic within 0.5 dB of 2/(πk) to 16 kHz', () => {
    const saw = additiveSaw(110)
    const figure = aliasing(saw, RATE, 110)
    expect(figure.inBand).toBeLessThan(-FLOOR)
    expect(figure.wholeBand).toBeLessThan(-FLOOR)
    const levels = harmonicLevels(saw, RATE, 110, sawIdeal, { maxHz: 16000 })
    expect(levels.at(-1)!.hz).toBeGreaterThan(15800)
    for (const level of levels) expect(Math.abs(level.against), `k = ${level.k}`).toBeLessThan(0.5)
  })
})

/** A naive pulse of peak 1 at `hz` whose width is `widthAt(frame)`: +1 while the phase is under the width. */
const naivePulse = (hz: number, widthAt: (frame: number) => number, length: number): Float32Array => Float32Array.from({ length }, (_, n) => (((hz * n) / RATE) % 1 < widthAt(n) ? 1 : -1))

describe('the worst window of a signal whose fundamental holds still', () => {
  it('reads an alias switched on in the middle third, in that window and not in the windows outside it', () => {
    const frames = 6 * 16384
    const signal = Float32Array.from(additiveSaw(2000.5, frames), (value, n) => (n >= frames / 3 && n < (2 * frames) / 3 ? value + (2 / Math.PI) * 0.001 * Math.sin((2 * Math.PI * 12040 * n) / RATE) : value))
    // Windows of 16384, so the middle third holds a whole one and the outer thirds do too.
    const result = aliasingUnderSweep(signal, RATE, 2000.5, { size: 16384 })
    expect(Math.abs(result.worstInBand - -60)).toBeLessThan(1)
    expect(result.worstFrame).toBeGreaterThanOrEqual(frames / 3 - 16384)
    expect(result.worstFrame).toBeLessThanOrEqual((2 * frames) / 3)
    const outside = result.windows.filter((window) => window.frame + 16384 <= frames / 3 || window.frame >= (2 * frames) / 3)
    expect(outside.length).toBeGreaterThan(1)
    for (const window of outside) expect(window.inBand).toBeLessThan(-FLOOR)
  })

  it('reads a width sweep of a naive pulse at a fixed fundamental as a naive pulse reads, worst window in the band of the static figure', () => {
    const frames = 4 * 65536
    const pulse = naivePulse(2000.5, (frame) => 0.1 + (0.8 * frame) / frames, frames)
    const swept = aliasingUnderSweep(pulse, RATE, 2000.5)
    const fixed = aliasing(naivePulse(2000.5, () => 0.5, LENGTH), RATE, 2000.5)
    expect(swept.worstCoverage).toBeGreaterThan(0.9)
    expect(Math.abs(swept.worstInBand - fixed.inBand)).toBeLessThan(6)
    expect(swept.worstInBand).toBe(Math.max(...swept.windows.map((window) => window.inBand)))
  })

  it('reads a static corrected pulse at width 0.1 as `aliasing` does, within 0.5 dB, and a short window says what it hides', () => {
    // A pulse built from the kit's edges, the width held: every window is the same wave, so the worst window is the static figure.
    const pulse = new EdgeWave(PULSE, 2000.5 / RATE, 0.1, 0.123).renderAll(SETTLE + 2 * FRAMES)
    const fixed = aliasing(pulse, RATE, 2000.5)
    const swept = aliasingUnderSweep(pulse, RATE, 2000.5, { from: SETTLE })
    expect(swept.windows).toHaveLength(3)
    expect(Math.abs(swept.worstInBand - fixed.inBand)).toBeLessThan(0.5)
    expect(fixed.hidden).toBe(-Infinity)
    expect(swept.worstHidden).toBe(-Infinity)
    // At 16384 frames the fold at 15 992 Hz is inside the guard of the 8th harmonic: the figure reads optimistic, and `hidden` says so.
    const short = aliasingUnderSweep(pulse, RATE, 2000.5, { from: SETTLE, size: 16384 })
    expect(short.worstHidden).toBeGreaterThan(-Infinity)
    expect(short.windows.every((window) => window.hidden === short.worstHidden)).toBe(true)
    expect(short.worstInBand).toBeLessThan(fixed.inBand - 5)
  })
})

describe('what the aliasing figure cannot see', () => {
  it('reads a naive saw at exactly 2000 Hz as clean, and `hidden` says it cannot tell: the folds of an ideal series are on the grid', () => {
    for (const hz of [2000, 1500]) {
      const figure = aliasing(naiveSaw(hz), RATE, hz)
      expect(figure.hidden, `${hz} Hz`).toBeGreaterThan(-32)
      expect(figure.hidden, `${hz} Hz`).toBeLessThan(-20)
    }
    expect(aliasing(naiveSaw(2000), RATE, 2000).hidden).toBeCloseTo(-22.28, 1)
    expect(aliasing(naiveSaw(2000), RATE, 2000).inBand).toBeLessThan(-FLOOR)
  })

  it('has nothing hidden at 2000.5 Hz and C7, where the folds are off the grid', () => {
    for (const hz of [2000.5, 2093.0045]) {
      const figure = aliasing(naiveSaw(hz), RATE, hz)
      expect(figure.hidden, `${hz} Hz`).toBe(-Infinity)
    }
  })

  it('reads an alias 7 bins off a harmonic as it is, where 3 bins off it reads far under', () => {
    const bin = RATE / FRAMES
    const at = (bins: number): number => {
      const tone = Float32Array.from(sine(1000.3, 1)).map((value, n) => value + 0.001 * Math.sin((2 * Math.PI * (5 * 1000.3 + bins * bin) * n) / RATE))
      return aliasing(tone, RATE, 1000.3).inBand
    }
    expect(Math.abs(at(7) - -60)).toBeLessThan(1)
    expect(at(3)).toBeLessThan(-70)
  })
})

describe('the harmonics of a pulse and a sine', () => {
  it('refuses to fit a fundamental under 8 bins of the window, naming the window it needs', () => {
    const tone = sine(16.35, 1, 8192)
    expect(() => harmonicLevels(tone, RATE, 16.35, () => 1, { settle: 0, size: 4096 })).toThrow(/at least 32768 frames/)
    expect(harmonicLevels(tone, RATE, 16.35, () => 1, { settle: 0, size: 4096, removeFundamental: false })[0]).toBeDefined()
  })

  it('shows the even harmonics of a pulse of width 0.45 against the fundamental, where the square’s ideal has none', () => {
    const pulse = naivePulse(1000.3, () => 0.45, LENGTH)
    const levels = harmonicLevels(pulse, RATE, 1000.3, squareIdeal)
    const second = levels[1]!
    expect(Number.isNaN(second.against)).toBe(true)
    expect(second.dbfs).toBeCloseTo(db((4 / (2 * Math.PI)) * Math.sin(0.9 * Math.PI)), 0)
    expect(second.dbfs).toBeGreaterThan(-15)
    expect(second.dbfs).toBeLessThan(-13)
    expect(second.relative).toBeCloseTo(second.dbfs - levels[0]!.dbfs, 6)
  })

  it('reads a harmonic injected 125 dB under full scale, within 1 dB, from C0 to C8', () => {
    for (const note of [12, 24, 36, 48, 60, 84, 108]) {
      const hz = hzOf(note)
      const tone = Float32Array.from({ length: LENGTH }, (_, n) => 0.9 * Math.sin((2 * Math.PI * hz * n) / RATE + 0.3) + 10 ** (-125 / 20) * Math.sin((2 * Math.PI * 3 * hz * n) / RATE + 1))
      const levels = harmonicLevels(tone, RATE, hz, () => 1)
      expect(Math.abs(levels[2]!.dbfs - -125), `note ${note}`).toBeLessThan(1)
    }
  })

  it('reads a pure float32 sine’s harmonics under −150 dBFS from C0 to C8 (step 5 asks for −120)', () => {
    for (const note of [12, 24, 36, 60, 108]) {
      const hz = hzOf(note)
      const tone = Float32Array.from({ length: LENGTH }, (_, n) => Math.sin((2 * Math.PI * hz * n) / RATE))
      const level = Math.max(...harmonicLevels(tone, RATE, hz, () => 1).slice(1).map((harmonic) => harmonic.dbfs))
      expect(level, `note ${note}`).toBeLessThan(-150)
    }
  })
})

describe('the node driver and the thump probe', () => {
  it('renders the oscillator’s naive saw (*Lo-fi* since I5 step 5, a structural parameter the driver passes to `create`) as the saw computed here, to a thousandth', () => {
    const hz = hzOf(96)
    const rendered = drive({ type: 'oscillator', frames: LENGTH, params: { waveform: 1, pitch: 96, lofi: 1 } })
    const own = naiveSaw(hz)
    let worst = 0
    for (let n = 0; n < 4096; n++) worst = Math.max(worst, Math.abs((rendered[n] as number) - (own[n] as number)))
    expect(worst).toBeLessThan(1e-3)
  })

  it('is repeatable, moves the cutoff at block starts, and reads the filter’s peak against its input’s', () => {
    const a = cutoffThump({ seconds: 2 })
    expect(cutoffThump({ seconds: 2 })).toEqual(a)
    expect(cutoffThump({ seconds: 2, seed: 2 })).not.toEqual(a)
    expect(a.steps).toBeGreaterThan(20)
    expect(a.largestFallOctaves).toBeGreaterThan(3)
    expect(a.inputPeak).toBeGreaterThan(0.9)
    expect(Number.isFinite(a.ratio)).toBe(true)
  })
})
