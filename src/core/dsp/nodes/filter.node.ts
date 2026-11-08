import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { A1, A2, B0, B1, B2, DESIGN_CUTOFF, DESIGN_GAIN, DESIGN_MODE, DESIGN_Q, DESIGN_RATE, FILTER_MODES, designBiquad, designBiquadInto, ringSeconds } from './biquad'
import { HeldParams } from './held-params'
import { midiToFrequency } from '../../shared'
import { cappedTail, heldValue } from './tail'

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FILTER_MODES.length - 1, default: 0, step: 1, options: FILTER_MODES, smoothMs: 0 },
  { id: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 2000, unit: 'Hz' },
  { id: 'resonance', label: 'Res', min: 0.1, max: 20, default: 0.707 },
  { id: 'cvAmount', label: 'CV amt', min: 0, max: 6, default: 2, step: 0.01, unit: 'oct' },
  { id: 'keyTrack', label: 'Key track', min: 0, max: 1, default: 0, step: 0.01 },
  { id: 'gain', label: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' },
  { id: 'slope', label: 'Slope', min: 0, max: 1, default: 0, step: 1, options: ['12 dB', '24 dB'], smoothMs: 0 },
]

const MODE = 0
const CUTOFF = 1
const RESONANCE = 2
const CV_AMOUNT = 3
const KEY_TRACK = 4
const GAIN = 5
const SLOPE = 6

/** The note at which key tracking leaves the cutoff where the knob says: middle C. */
const KEY_TRACK_CENTRE = 261.6256

/*
 * How much the voice's note moves the cutoff (Key track): 0 not at all, 1 by the same ratio as the note (an octave up, an
 * octave brighter), in between partway. Outside a voice (a shared or insert stage) there is no note, so nothing moves.
 */

/** How many samples share one set of coefficients while the cutoff is being modulated. */
const MODULATION_BLOCK = 16

/**
 * The `cutoff` input moves the cutoff exponentially: a CV of +1 raises it by CV amount octaves, −1 lowers it
 * by the same. Coefficients are redesigned every few samples, which is smooth enough to sound continuous.
 * At 24 dB two identical biquads run in a row, with their own state, on the same coefficients.
 *
 * Node API v2 (ADR-0005): the coefficients are redesigned when a setting, the key-tracking ratio or the slope differs from
 * what they were made for (rule 3), into a typed array of the node (rule 1), and every 16 frames from the block's start while the
 * `cutoff` input modulates them, as before. Under a parameter buffer every frame takes its own values and, with the input
 * modulating, its own coefficients, as the frame-at-a-time re-run of an automated node did; the filter's state lives in
 * locals inside the loop. No denormal flush and no NaN guard on the state: either could change output bits against I0.
 */
class Filter implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  /** The settings the coefficients were last checked against: a difference makes them stale (v1 dropped them on `setParam`). */
  private readonly seen = new Float64Array(PARAMS.length)
  /** The design's settings and the coefficients (`biquad.ts`'s indices): typed arrays, so nothing is boxed in the loop. */
  private readonly args = new Float64Array(5)
  private readonly coefficients = new Float64Array(5)
  /** Whether `coefficients` hold a design for the current settings (or for the input's last modulation of them). */
  private valid = false
  private z1 = 0
  private z2 = 0
  private z3 = 0
  private z4 = 0
  /** The key-tracking ratio the coefficients were designed for. */
  private tracked = 1
  private slope24 = false
  /** The block's note and rate, for `prepare`, which takes no arguments (a double passed to a call that isn't inlined is boxed). */
  private noteFrequency = 0
  private sampleRate = 0
  private modulatable = false
  /** Set by `prepare` for the frames that follow it. */
  private modulated = false
  private octaves = 0
  private cutoff = 0

  constructor() {
    this.seen.fill(Number.NaN)
  }

  reset(): void {
    this.held.reset()
    for (let p = 0; p < this.seen.length; p++) this.seen[p] = Number.NaN
    this.valid = false
    this.z1 = this.z2 = this.z3 = this.z4 = 0
    this.tracked = 1
    this.slope24 = false
  }

  /** What v1 worked out at the start of each call: what the settings, the note and the wiring say, and a design if stale. */
  private prepare(): void {
    const current = this.held.current
    const seen = this.seen
    for (let p = 0; p < seen.length; p++) {
      if (current[p] !== seen[p]) {
        seen[p] = current[p] as number
        this.valid = false
      }
    }
    this.octaves = current[CV_AMOUNT] as number
    this.modulated = this.modulatable && this.octaves > 0
    // `keyTrackRatio`, written out: a call with doubles that isn't inlined boxes them.
    const amount = current[KEY_TRACK] as number
    const frequency = this.noteFrequency
    const tracked = amount > 0 && frequency > 0 ? (frequency / KEY_TRACK_CENTRE) ** amount : 1
    if (tracked !== this.tracked) {
      this.tracked = tracked
      this.valid = false
    }
    this.cutoff = (current[CUTOFF] as number) * tracked
    const slope24 = Math.round(current[SLOPE] as number) === 1
    if (slope24 !== this.slope24) {
      this.slope24 = slope24
      this.valid = false
    }
    const args = this.args
    args[DESIGN_MODE] = Math.round(current[MODE] as number)
    args[DESIGN_Q] = current[RESONANCE] as number
    args[DESIGN_GAIN] = current[GAIN] as number
    args[DESIGN_RATE] = this.sampleRate
    if (!this.valid) {
      args[DESIGN_CUTOFF] = this.cutoff
      designBiquadInto(this.coefficients, args)
      this.valid = true
    }
  }

  process({ frames, sampleRate, voice }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const cv = io.inputs[1]?.[0] ?? SILENT_BLOCK
    this.modulatable = io.inputs[1]?.[0] !== undefined
    // Not `voice?.frequency ?? 0`: in the engine that read boxed the frequency every block (rule 1). `frequency` is always a number.
    this.noteFrequency = voice !== undefined ? voice.frequency : 0
    this.sampleRate = sampleRate
    const { held, coefficients: c, args } = this
    const varying = held.begin(params)
    if (varying === 0) this.prepare()
    // A frame at a time under a buffer, each frame's coefficients redesigned with the input's value (cadence 1), as v1's re-run did.
    const cadence = varying === 0 ? MODULATION_BLOCK : 1
    let b0 = c[B0] as number
    let b1 = c[B1] as number
    let b2 = c[B2] as number
    let a1 = c[A1] as number
    let a2 = c[A2] as number
    let { z1, z2, z3, z4 } = this
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        this.prepare()
        b0 = c[B0] as number
        b1 = c[B1] as number
        b2 = c[B2] as number
        a1 = c[A1] as number
        a2 = c[A2] as number
      }
      if (this.modulated && i % cadence === 0) {
        args[DESIGN_CUTOFF] = this.cutoff * 2 ** ((cv[i] as number) * this.octaves)
        designBiquadInto(c, args)
        b0 = c[B0] as number
        b1 = c[B1] as number
        b2 = c[B2] as number
        a1 = c[A1] as number
        a2 = c[A2] as number
      }
      const x = input[i] as number
      let y = b0 * x + z1
      z1 = b1 * x - a1 * y + z2
      z2 = b2 * x - a2 * y
      if (this.slope24) {
        const w = b0 * y + z3
        z3 = b1 * y - a1 * w + z4
        z4 = b2 * y - a2 * w
        y = w
      }
      out[i] = y
    }
    // Rule 4: a state or a design that is not finite (a NaN in, an unstable modulation overflowing) goes back to 0 or is
    // designed again; finite ones are untouched (x − x is 0 only for a finite x).
    this.z1 = z1 - z1 === 0 ? z1 : 0
    this.z2 = z2 - z2 === 0 ? z2 : 0
    this.z3 = z3 - z3 === 0 ? z3 : 0
    this.z4 = z4 - z4 === 0 ? z4 : 0
    if ((c[B0] as number) - (c[B0] as number) !== 0 || (c[B1] as number) - (c[B1] as number) !== 0 || (c[B2] as number) - (c[B2] as number) !== 0 || (c[A1] as number) - (c[A1] as number) !== 0 || (c[A2] as number) - (c[A2] as number) !== 0) this.valid = false
  }
}

/** How far down key tracking can move the cutoff, per unit of Key track: from middle C to the lowest note (MIDI 0, 8.2 Hz), 5 octaves. */
const KEY_TRACK_OCTAVES_DOWN = Math.log2(KEY_TRACK_CENTRE / midiToFrequency(0))

/**
 * How long the filter rings after its input stops (ADR-0005 `tailSeconds`), at the settings in `values`: its slowest pole
 * at the lowest cutoff those settings reach, until 80 dB down (two poles in a row at 24 dB ring longer than one). The
 * `cutoff` input lowers the cutoff by up to CV amount octaves at −1, the range a modulation input is drawn for (a signal
 * past ±1 reaches further, unbounded); key tracking by up to 5 octaves times Key track, for the lowest note. The declaration
 * can't see the wiring or the note, so it takes both at their lowest.
 */
const filterTailSeconds = ({ sampleRate }: NodeSetup, values: Float64Array): number => {
  const octavesDown = heldValue(values, PARAMS, CV_AMOUNT) + KEY_TRACK_OCTAVES_DOWN * heldValue(values, PARAMS, KEY_TRACK)
  const lowest = heldValue(values, PARAMS, CUTOFF) * 2 ** -octavesDown
  const design = designBiquad(Math.round(heldValue(values, PARAMS, MODE)), lowest, heldValue(values, PARAMS, RESONANCE), sampleRate, heldValue(values, PARAMS, GAIN))
  return cappedTail(ringSeconds(design, sampleRate, Math.round(heldValue(values, PARAMS, SLOPE)) === 1 ? 2 : 1))
}

export const filterNode: NodeDefinitionV2 = {
  type: 'filter',
  label: 'Filter',
  inputs: [
    { id: 'in', label: 'In', kind: 'audio', carries: 'audio' },
    { id: 'cutoff', label: 'Cutoff', kind: 'audio', carries: 'value', channels: 1 },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  tailSeconds: filterTailSeconds,
  create: () => new Filter(),
}
