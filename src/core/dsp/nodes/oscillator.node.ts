import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

const WAVEFORMS = ['sine', 'saw', 'square', 'triangle'] as const

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'waveform', label: 'Wave', min: 0, max: WAVEFORMS.length - 1, default: 0, step: 1, options: WAVEFORMS, smoothMs: 0 },
  { id: 'frequency', label: 'Freq', min: 20, max: 4000, default: 220, unit: 'Hz' },
  { id: 'detune', label: 'Detune', min: -1200, max: 1200, default: 0, step: 1, unit: 'ct' },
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
 * the pitch by Pitch CV semitones per unit (an LFO here is vibrato).
 *
 * Parameters are held inside their ranges, as v1's storage held them, and a value that is not a finite number keeps the
 * last one (`HeldParams`). The detune ratio is worked out again only when Detune differs from the last value seen
 * (ADR-0005 rule 3), per frame under a buffer.
 */
class Oscillator implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private phase = 0
  private ratio = 1
  private seenDetune = NaN

  reset(): void {
    this.held.reset()
    this.phase = 0
    this.seenDetune = NaN
  }

  /**
   * The detune as a frequency ratio (`ratio`), worked out when Detune changes: `centsToRatio` written out, with no double
   * passed or returned, since a call V8 doesn't inline boxes them (rule 1; after a reset, as on a stolen voice).
   */
  private derive(): void {
    const detune = this.held.current[DETUNE] as number
    if (detune !== this.seenDetune) {
      this.seenDetune = detune
      this.ratio = 2 ** (detune / 1200)
    }
  }

  process({ frames, sampleRate }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const frequencyIn = io.inputs[0]?.[0] ?? null
    const pitchCv = io.inputs[1]?.[0] ?? null
    const held = this.held
    const current = held.current
    const varying = held.begin(params)
    let shape = Math.round(current[WAVEFORM] as number)
    this.derive()
    let ratio = this.ratio
    let baseFrequency = current[FREQUENCY] as number
    let semitones = current[PITCH_AMOUNT] as number
    let phase = this.phase

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        shape = Math.round(current[WAVEFORM] as number)
        this.derive()
        ratio = this.ratio
        baseFrequency = current[FREQUENCY] as number
        semitones = current[PITCH_AMOUNT] as number
      }
      // ADR-0005 rule 7 (a shared fast exp2) is later work: I1 keeps v1's arithmetic, so the port is bit for bit.
      const bend = pitchCv !== null ? 2 ** (((pitchCv[i] as number) * semitones) / 12) : 1
      const frequency = (frequencyIn !== null ? (frequencyIn[i] as number) : baseFrequency) * ratio * bend
      out[i] = waveAt(shape, phase)
      phase += frequency / sampleRate
      if (phase >= 1) phase -= Math.floor(phase)
    }
    this.phase = phase
  }
}

export const oscillatorNode: NodeDefinitionV2 = {
  type: 'oscillator',
  label: 'Oscillator',
  inputs: [
    { id: 'freq', label: 'Freq', kind: 'audio', carries: 'value' },
    { id: 'pitch', label: 'Pitch', kind: 'audio', carries: 'value' },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  // What the v1 adapter gave it (v1 had no `stereoCapable`), so a compiled plan is unchanged.
  channels: 'mono',
  generator: true,
  create: () => new Oscillator(),
}
