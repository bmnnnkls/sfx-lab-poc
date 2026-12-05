import { FRAMES, SETTLE, aliasing, centsBetween, frequencyOf, harmonicLevels, hzOf, levelsAtMultiples, noteOf, sawIdeal, squareIdeal, triangleIdeal } from '../harness/quality'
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

/** The block rate's multiples (375 Hz) and the filter's own design rate's (3000 Hz): the zipper test's cutoff sweep, per frame. */
export const filterFigures = () => {
  const blocks = 1500
  const frames = blocks * 128
  const position = Math.log(1000 / 20) / Math.log(20000 / 20)
  const sweeps = [0.2, 0.4].map((depth) => {
    const cutoffAt = (n: number) => 20 * 1000 ** Math.min(1, Math.max(0, position + depth * Math.sin((2 * Math.PI * 0.5 * n) / SAMPLE_RATE)))
    const out = drive({ type: 'filter', frames, input: new Float32Array(frames).fill(1), params: { cutoff: 1000 }, perFrame: { cutoff: cutoffAt } })
    const levels = levelsAtMultiples(out, SAMPLE_RATE, 375, 63)
    const block = levels.filter((_, index) => (index + 1) % 8 !== 0)
    const stretch = levels.filter((_, index) => (index + 1) % 8 === 0)
    const loudest = (list: number[], from: number) => {
      const i = list.indexOf(Math.max(...list))
      return { db: rounded(list[i] as number), hz: from === 375 ? 375 * (i + 1 + Math.floor(i / 7)) : 3000 * (i + 1) }
    }
    return { octaves: depth * 10, at375: loudest(block, 375), at3000: loudest(stretch, 3000), multiplesOf3000: stretch.map((level) => rounded(level)) }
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
