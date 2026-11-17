import { exp2 } from '../fast-math'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const WAVEFORMS = ['sine', 'saw', 'square', 'triangle'] as const

const PARAMS: readonly ParamSpec[] = [
  { id: 'waveform', label: 'Wave', min: 0, max: WAVEFORMS.length - 1, default: 0, step: 1, options: WAVEFORMS, smoothMs: 0 },
  { id: 'frequency', label: 'Freq', min: 20, max: 4000, default: 220, unit: 'Hz', rate: 'audio' },
  { id: 'detune', label: 'Detune', min: -1200, max: 1200, default: 0, step: 1, unit: 'ct', rate: 'audio' },
  { id: 'pitchAmount', label: 'Pitch CV', min: 0, max: 24, default: 2, step: 0.1, unit: 'st' },
]

const WAVEFORM = 0
const FREQUENCY = 1
const DETUNE = 2
const PITCH_AMOUNT = 3

/** Indices of `WAVEFORMS`; anything else (0) is the sine. */
const SAW = 1
const SQUARE = 2
const TRIANGLE = 3

const waveAt = (shape: number, phase: number): number => {
  if (shape === SAW) return 2 * phase - 1
  if (shape === SQUARE) return phase < 0.5 ? 1 : -1
  if (shape === TRIANGLE) return 1 - 4 * Math.abs(phase - 0.5)
  return Math.sin(2 * Math.PI * phase)
}

/**
 * Naive (non-band-limited) oscillator. The `freq` input overrides the Freq parameter; the `pitch` input bends
 * the pitch by Pitch CV semitones per unit (an LFO here is vibrato). The `fm` input is linear FM: Hz added to the frequency
 * the rest works out, frame by frame (I3b decision 12, the shape I5's oscillator keeps); unwired, the oscillator is as it was.
 * A phase that is not a finite number at a block's end (a NaN frame on `freq`, `pitch` or `fm`) starts the next block at 0.
 *
 * Parameters are held inside their ranges, as v1's storage held them, and a value that is not a finite number keeps the
 * last one (`HeldParams`). The detune ratio is worked out again only when Detune differs from the last value seen
 * (ADR-0005 rule 3): once per block with `2 **` without a buffer, and per frame under one through the shared fast `exp2`
 * (rule 7: within a thousandth of a cent; `2 **` per frame was I1's), back to `2 **` at the first block without one.
 */
class Oscillator implements DspNode {
  /** Every parameter enters the frequency or the wave directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private phase = 0
  private ratio = 1
  private seenDetune = NaN
  /** `ratio` came from `exp2`, under a buffer: the next block without one works it out with `2 **` again. */
  private fastRatio = false

  reset(): void {
    this.held.reset()
    this.phase = 0
    this.seenDetune = NaN
    this.fastRatio = false
  }

  /**
   * The detune as a frequency ratio (`ratio`), worked out when Detune changes: `centsToRatio` written out, with no double
   * passed or returned, since a call V8 doesn't inline boxes them (rule 1; after a reset, as on a stolen voice).
   */
  private derive(): void {
    const detune = this.held.current[DETUNE] as number
    if (detune !== this.seenDetune || this.fastRatio) {
      this.seenDetune = detune
      this.fastRatio = false
      this.ratio = 2 ** (detune / 1200)
    }
  }

  /** `derive` for a frame under a buffer: through `exp2` (rule 7). */
  private deriveFast(): void {
    const detune = this.held.current[DETUNE] as number
    if (detune !== this.seenDetune) {
      this.seenDetune = detune
      this.fastRatio = true
      this.ratio = exp2(detune / 1200)
    }
  }

  /**
   * One branch before the loop (rule 2): without a buffer the loop below runs on values read once, inline in `process`;
   * under one, `processVarying`. With both loops in `process`, V8 compiled the buffered branch into the constant path of
   * every oscillator in the process once any ran under a buffer, and the constant path slowed.
   */
  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const frequencyIn = io.inputs[0]?.[0] ?? null
    const pitchCv = io.inputs[1]?.[0] ?? null
    const fm = io.inputs[2]?.[0] ?? null
    const held = this.held
    if (held.begin(params) !== 0) {
      this.processVarying(frames, sampleRate, frequencyIn, pitchCv, fm, out)
      return
    }
    const current = held.current
    const shape = Math.round(current[WAVEFORM] as number)
    this.derive()
    const ratio = this.ratio
    const baseFrequency = current[FREQUENCY] as number
    const semitones = current[PITCH_AMOUNT] as number
    let phase = this.phase

    for (let i = 0; i < frames; i++) {
      // The `pitch` input keeps v1's arithmetic, so a played oscillator sounds as before; it goes in I3b, for a `pitch` parameter.
      const bend = pitchCv !== null ? 2 ** (((pitchCv[i] as number) * semitones) / 12) : 1
      const converted = (frequencyIn !== null ? (frequencyIn[i] as number) : baseFrequency) * ratio * bend
      const frequency = fm !== null ? converted + (fm[i] as number) : converted
      out[i] = waveAt(shape, phase)
      phase += frequency / sampleRate
      if (phase >= 1) phase -= Math.floor(phase)
    }
    // Rule 4: a phase that isn't finite (a NaN frame on an input) goes back to 0 for the next block; a finite one is kept as it is.
    this.phase = phase - phase === 0 ? phase : 0
  }

  /**
   * A block under a parameter buffer: every parameter taken per frame, the ratio through `deriveFast` (rule 7), the
   * arithmetic `process`'s. `derive` runs first, as it does without a buffer, so a detune that holds the value it had
   * keeps its `2 **` ratio. `frames` and `sampleRate` are whole numbers, so passing them boxes nothing (rule 1).
   */
  private processVarying(frames: number, sampleRate: number, frequencyIn: Float32Array | null, pitchCv: Float32Array | null, fm: Float32Array | null, out: Float32Array): void {
    const held = this.held
    const current = held.current
    this.derive()
    let phase = this.phase
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      const shape = Math.round(current[WAVEFORM] as number)
      this.deriveFast()
      const ratio = this.ratio
      const baseFrequency = current[FREQUENCY] as number
      const semitones = current[PITCH_AMOUNT] as number
      const bend = pitchCv !== null ? 2 ** (((pitchCv[i] as number) * semitones) / 12) : 1
      const converted = (frequencyIn !== null ? (frequencyIn[i] as number) : baseFrequency) * ratio * bend
      const frequency = fm !== null ? converted + (fm[i] as number) : converted
      out[i] = waveAt(shape, phase)
      phase += frequency / sampleRate
      if (phase >= 1) phase -= Math.floor(phase)
    }
    // Rule 4: a phase that isn't finite (a NaN frame on an input) goes back to 0 for the next block; a finite one is kept as it is.
    this.phase = phase - phase === 0 ? phase : 0
  }
}

export const oscillatorNode: NodeDefinition = {
  type: 'oscillator',
  label: 'Oscillator',
  inputs: [
    { id: 'freq', label: 'Freq', kind: 'audio', carries: 'value' },
    { id: 'pitch', label: 'Pitch', kind: 'audio', carries: 'value' },
    { id: 'fm', label: 'FM', kind: 'audio', carries: 'value' },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  // One channel: the engine mixes it into a stereo node as it does any mono source.
  channels: 'mono',
  generator: true,
  create: () => new Oscillator(),
}
