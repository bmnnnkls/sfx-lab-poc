import { MAX_BLOCK_FRAMES } from '../block'
import { exp2At } from '../fast-math'
import { lanePhase } from '../random'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const WAVEFORMS = ['sine', 'saw', 'square', 'triangle'] as const

/** The range of a pitch parameter (ADR-0003): MIDI note numbers, the sampler's and the comb's too, so a route's depth means the same semitones on each. */
const LOWEST_PITCH = 0
const HIGHEST_PITCH = 135

const PARAMS: readonly ParamSpec[] = [
  { id: 'waveform', label: 'Wave', min: 0, max: WAVEFORMS.length - 1, default: 0, step: 1, options: WAVEFORMS, smoothMs: 0 },
  // 57 is the 220 Hz the Freq parameter it replaces stood at.
  { id: 'pitch', label: 'Pitch', min: LOWEST_PITCH, max: HIGHEST_PITCH, default: 57, format: 'midiNote', rate: 'audio', mainInput: true },
  { id: 'detune', label: 'Detune', min: -1200, max: 1200, default: 0, step: 1, unit: 'ct', rate: 'audio' },
]

const WAVEFORM = 0
const PITCH = 1
const DETUNE = 2

/** Indices of `WAVEFORMS`; anything else (0) is the sine. */
const SAW = 1
const SQUARE = 2
const TRIANGLE = 3

/** `derived`'s fields: the frequency the pitch and the detune make, the pitch and detune it is for, and the exponent `exp2At` converts in place. */
const HZ = 0
const SEEN_PITCH = 1
const SEEN_DETUNE = 2
const EXPONENT = 3

/**
 * A block's values of each parameter under a buffer (`HeldParams.lane`: held inside the range, a frame that is not a finite number
 * keeping the value before), one lane per parameter. Shared by every oscillator: no `process` runs inside another.
 */
const WAVES = new Float64Array(MAX_BLOCK_FRAMES)
const PITCHES = new Float64Array(MAX_BLOCK_FRAMES)
const DETUNES = new Float64Array(MAX_BLOCK_FRAMES)

const waveAt = (shape: number, phase: number): number => {
  if (shape === SAW) return 2 * phase - 1
  if (shape === SQUARE) return phase < 0.5 ? 1 : -1
  if (shape === TRIANGLE) return 1 - 4 * Math.abs(phase - 0.5)
  return Math.sin(2 * Math.PI * phase)
}

/**
 * Naive (non-band-limited) oscillator, pitched by its Pitch, a note number (ADR-0003; `Note.pitch` is its usual binding, and a
 * pitch modulation is a route on it): `f = 440 · 2^((pitch − 69) / 12 + detune / 1200) + fm`. The `fm` input is linear FM, Hz
 * added to that frequency frame by frame (I3b decision 12, the shape I5's oscillator keeps); unwired, nothing is added. The phase
 * wraps into [0, 1) both ways, so a frequency FM takes below 0 (through-zero FM) runs the wave backwards and keeps it within ±1. A
 * phase that is not a finite number at a block's end (a NaN frame on `fm`) starts the next block at 0. It starts, and starts again
 * after `reset()`, at its unison lane's phase (`lanePhase`: 0 for lane 0, a fixed fraction of a cycle for each other lane, the same
 * for every oscillator of the lane, so oscillators at one frequency keep their relation and a stack at other ratios does not; ADR-0007
 * rule 3, I3b decision 13), and runs on across notes.
 *
 * Parameters are held inside their ranges, and a value that is not a finite number keeps the last one (`HeldParams`). The frequency
 * is worked out again only when Pitch or Detune differs from the last value seen (ADR-0005 rule 3), in one conversion of the two
 * together (rule 7): once per block with `2 **` while neither has a buffer, and per frame under one through the shared fast `exp2`
 * (within a thousandth of a cent; `exp2At`, so no double crosses the call), back to `2 **` at the first block without one.
 */
class Oscillator implements DspNode {
  /** Every parameter enters the frequency or the wave directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  /**
   * Initialized here, a number, before the constructor sets the lane's: a field declared without a value starts as `undefined`, and a
   * field that has held something other than a number keeps every double stored in it boxed (ADR-0005 rule 1).
   */
  private phase = 0
  /** The lane's phase, where the oscillator starts and where `reset()` puts it, in an element: a double field read there would box. */
  private readonly start: Float64Array

  constructor(lane: number) {
    this.start = Float64Array.of(lanePhase(lane))
    this.phase = this.start[0] as number
  }
  /** `HZ`, `SEEN_PITCH`, `SEEN_DETUNE` and `EXPONENT`: doubles in elements, never in fields or arguments, which box (rule 1). */
  private readonly derived = Float64Array.of(0, Number.NaN, Number.NaN, 0)
  /** `derived[HZ]` came from `exp2`, under a buffer: the next block without one works it out with `2 **` again. */
  private fast = false

  reset(): void {
    this.held.reset()
    this.phase = this.start[0] as number
    this.derived[SEEN_PITCH] = Number.NaN
    this.derived[SEEN_DETUNE] = Number.NaN
    this.fast = false
  }

  /** The frequency, worked out with `2 **` when Pitch or Detune changed, or when the last one came from `exp2`. */
  private derive(): void {
    const current = this.held.current
    const derived = this.derived
    const pitch = current[PITCH] as number
    const detune = current[DETUNE] as number
    if (pitch !== derived[SEEN_PITCH] || detune !== derived[SEEN_DETUNE] || this.fast) {
      derived[SEEN_PITCH] = pitch
      derived[SEEN_DETUNE] = detune
      this.fast = false
      derived[HZ] = 440 * 2 ** ((pitch - 69) / 12 + detune / 1200)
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
    const fm = io.inputs[0]?.[0] ?? null
    const held = this.held
    if (held.begin(params) !== 0) {
      this.processVarying(frames, sampleRate, fm, out)
      return
    }
    const shape = Math.round(held.current[WAVEFORM] as number)
    this.derive()
    const converted = this.derived[HZ] as number
    let phase = this.phase

    for (let i = 0; i < frames; i++) {
      const frequency = fm !== null ? converted + (fm[i] as number) : converted
      out[i] = waveAt(shape, phase)
      phase += frequency / sampleRate
      // Into [0, 1) both ways (a frequency below 0 is through-zero FM); a phase a hair below 0 comes back as 1 itself, which is 0.
      if (phase >= 1 || phase < 0) {
        phase -= Math.floor(phase)
        if (phase >= 1) phase = 0
      }
    }
    // Rule 4: a phase that isn't finite (a NaN frame on an input) goes back to 0 for the next block; a finite one is kept as it is.
    this.phase = phase - phase === 0 ? phase : 0
  }

  /**
   * A block under a parameter buffer: every parameter taken per frame, the arithmetic `process`'s. The frames of each parameter
   * under a buffer are taken once, into a lane (`HeldParams.lane`, as `frame(i)` would take them one by one), and the loop reads
   * the lanes; a parameter without a buffer is its block's value throughout and fills none. `derive` runs first, as it does without a buffer, so a pitch and a
   * detune that hold the values they had keep their `2 **` frequency; a frame whose pitch or detune differs from the last ones
   * converted converts through `exp2At` (rule 7). `frames` and `sampleRate` are whole numbers, so passing them boxes nothing
   * (rule 1).
   */
  private processVarying(frames: number, sampleRate: number, fm: Float32Array | null, out: Float32Array): void {
    const held = this.held
    const derived = this.derived
    this.derive()
    const waves = held.isBuffered(WAVEFORM) ? WAVES : null
    const pitches = held.isBuffered(PITCH) ? PITCHES : null
    const detunes = held.isBuffered(DETUNE) ? DETUNES : null
    const heldShape = Math.round(held.current[WAVEFORM] as number)
    const heldPitch = held.current[PITCH] as number
    const heldDetune = held.current[DETUNE] as number
    if (waves !== null) held.lane(WAVEFORM, waves, frames)
    if (pitches !== null) held.lane(PITCH, pitches, frames)
    if (detunes !== null) held.lane(DETUNE, detunes, frames)
    let seenPitch = derived[SEEN_PITCH] as number
    let seenDetune = derived[SEEN_DETUNE] as number
    let converted = derived[HZ] as number
    let fast = this.fast
    let phase = this.phase
    for (let i = 0; i < frames; i++) {
      const shape = waves !== null ? Math.round(waves[i] as number) : heldShape
      const pitch = pitches !== null ? (pitches[i] as number) : heldPitch
      const detune = detunes !== null ? (detunes[i] as number) : heldDetune
      if (pitch !== seenPitch || detune !== seenDetune) {
        seenPitch = pitch
        seenDetune = detune
        fast = true
        derived[EXPONENT] = (pitch - 69) / 12 + detune / 1200
        exp2At(derived, EXPONENT)
        converted = 440 * (derived[EXPONENT] as number)
      }
      const frequency = fm !== null ? converted + (fm[i] as number) : converted
      out[i] = waveAt(shape, phase)
      phase += frequency / sampleRate
      // Into [0, 1) both ways (a frequency below 0 is through-zero FM); a phase a hair below 0 comes back as 1 itself, which is 0.
      if (phase >= 1 || phase < 0) {
        phase -= Math.floor(phase)
        if (phase >= 1) phase = 0
      }
    }
    derived[SEEN_PITCH] = seenPitch
    derived[SEEN_DETUNE] = seenDetune
    derived[HZ] = converted
    this.fast = fast
    // Rule 4: a phase that isn't finite (a NaN frame on an input) goes back to 0 for the next block; a finite one is kept as it is.
    this.phase = phase - phase === 0 ? phase : 0
  }
}

export const oscillatorNode: NodeDefinition = {
  type: 'oscillator',
  label: 'Oscillator',
  inputs: [{ id: 'fm', label: 'FM', kind: 'audio', carries: 'value' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  // One channel: the engine mixes it into a stereo node as it does any mono source.
  channels: 'mono',
  generator: true,
  create: (setup) => new Oscillator(setup.lane),
}
