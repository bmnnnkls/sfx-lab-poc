import { SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { exp2 } from '../fast-math'
import { scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { feedbackTailSeconds, heldValue } from './tail'

/** The lowest frequency the comb can ring at; its delay line is made for this. */
const MIN_FREQUENCY = 20
const MAX_FREQUENCY = 8000

const PARAMS: readonly ParamSpec[] = [
  // A note number (ADR-0003), over the oscillator's and the sampler's range, so a route's depth means the same semitones on each.
  { id: 'pitch', label: 'Pitch', min: 0, max: 135, default: 57, format: 'midiNote', rate: 'audio', mainInput: true },
  { id: 'transpose', label: 'Transpose', min: -36, max: 36, default: 0, step: 0.01, unit: 'st' },
  { id: 'feedback', label: 'Feedback', min: -0.995, max: 0.995, default: 0.9, step: 0.001 },
  { id: 'damping', label: 'Damp', min: 0, max: 0.99, default: 0.2, step: 0.01 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
]

const PITCH = 0
const TRANSPOSE = 1
const FEEDBACK = 2
const DAMPING = 3
const MIX = 4

/**
 * A feedback comb tuned to a pitch: the sound comes back after one period of the note, again and again, so it rings at the
 * note and its harmonics (a short noise burst through it is a plucked string, a drum through it a metallic resonance). Its
 * delay is 1 / frequency, the frequency of Pitch (a note number, ADR-0003; `Note.pitch` is its usual binding, and unwired it
 * rings at the stored pitch) shifted by Transpose semitones, held between 20 Hz and 8 kHz. It reads no voice. Negative
 * feedback rings an octave lower with only the odd harmonics, hollow like a clarinet. Damp darkens each round trip, so the
 * highs die first, like a real string.
 *
 * Node API v2 (ADR-0005): the period is worked out once per block from the settings with `2 **`, or per frame under a
 * parameter buffer, every setting entering the period or the loop directly; the frequency then only when Pitch or Transpose
 * differs from the last value seen (rule 3), through the shared fast `exp2` (rule 7).
 * No denormal flush and no NaN guard on the loop: either could change output bits against I0.
 */
class Comb implements DspNode {
  /** Every setting enters the period or the loop directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly line: Float32Array
  private writeIndex = 0
  /** The one-pole lowpass inside the loop. */
  private low = 0
  /** Set by `derive` for the frames that follow it. */
  private period = 0
  /** The Pitch and Transpose the period is for, under a buffer (`deriveFrame`). */
  private seenPitch = Number.NaN
  private seenTranspose = Number.NaN
  /** The block's rate, for `derive` and `deriveFrame`, which take no arguments (a double passed to a call that isn't inlined is boxed, rule 1). */
  private sampleRate = 0

  constructor(sampleRate: number) {
    this.line = new Float32Array(Math.ceil(sampleRate / MIN_FREQUENCY) + 2)
  }

  reset(): void {
    this.held.reset()
    this.line.fill(0)
    this.writeIndex = 0
    this.low = 0
    this.seenPitch = Number.NaN
    this.seenTranspose = Number.NaN
  }

  /**
   * The period in samples for the settings, once per block: the frequency of Pitch plus Transpose with `2 **`, `midiToFrequency`
   * written out (a call that isn't inlined boxes the double it returns). It also leaves the Pitch and Transpose it is for, so a
   * block under a buffer converts nothing while they hold still.
   */
  private derive(): void {
    const current = this.held.current
    const pitch = current[PITCH] as number
    const transpose = current[TRANSPOSE] as number
    this.seenPitch = pitch
    this.seenTranspose = transpose
    const frequency = Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, 440 * 2 ** ((pitch + transpose - 69) / 12)))
    this.period = Math.min(this.line.length - 2, this.sampleRate / frequency)
  }

  /** `derive` for a frame under a buffer: the frequency through `exp2` (rule 7), and only when Pitch or Transpose moved. */
  private deriveFrame(): void {
    const current = this.held.current
    const pitch = current[PITCH] as number
    const transpose = current[TRANSPOSE] as number
    if (pitch !== this.seenPitch || transpose !== this.seenTranspose) {
      this.seenPitch = pitch
      this.seenTranspose = transpose
      const frequency = Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, 440 * exp2((pitch + transpose - 69) / 12)))
      this.period = Math.min(this.line.length - 2, this.sampleRate / frequency)
    }
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held, line } = this
    const current = held.current
    const size = line.length
    const varying = held.begin(params)
    this.sampleRate = sampleRate
    this.derive()
    let period = this.period
    let feedback = current[FEEDBACK] as number
    let damping = current[DAMPING] as number
    let mix = current[MIX] as number
    let writeIndex = this.writeIndex
    let low = this.low
    /** NaN once an input frame was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0

    if (varying === 0) {
      // Without a buffer: the frame's work alone, no branch for the parameters.
      for (let i = 0; i < frames; i++) {
        const readPosition = (writeIndex - period + size) % size
        const index = Math.floor(readPosition)
        const fraction = readPosition - index
        const delayed = (line[index] as number) * (1 - fraction) + (line[(index + 1) % size] as number) * fraction
        low = delayed * (1 - damping) + low * damping
        const x = input[i] as number
        poison += x * 0
        const y = x + low * feedback
        line[writeIndex] = y
        writeIndex = (writeIndex + 1) % size
        out[i] = x * (1 - mix) + y * mix
      }
    } else {
      // The period only when what makes it is under a buffer (Feedback, Damp or Mix alone leave it the block's).
      const periodMoves = held.isBuffered(PITCH) || held.isBuffered(TRANSPOSE)
      for (let i = 0; i < frames; i++) {
        held.frame(i)
        if (periodMoves) {
          this.deriveFrame()
          period = this.period
        }
        feedback = current[FEEDBACK] as number
        damping = current[DAMPING] as number
        mix = current[MIX] as number
        const readPosition = (writeIndex - period + size) % size
        const index = Math.floor(readPosition)
        const fraction = readPosition - index
        const delayed = (line[index] as number) * (1 - fraction) + (line[(index + 1) % size] as number) * fraction
        low = delayed * (1 - damping) + low * damping
        const x = input[i] as number
        poison += x * 0
        const y = x + low * feedback
        line[writeIndex] = y
        writeIndex = (writeIndex + 1) % size
        out[i] = x * (1 - mix) + y * mix
      }
    }
    this.writeIndex = writeIndex
    // Rule 4: after an input frame or a state that isn't finite, what of the loop isn't finite goes back to 0.
    if (poison !== poison || low - low !== 0) {
      low = low - low === 0 ? low : 0
      scrubNonFinite(line)
    }
    this.low = low
  }
}

/**
 * How often the comb's loop comes round at the settings in `values`: one period of Pitch plus Transpose, held as the node holds
 * it. Its only caller, `nodeTailSeconds`, passes the stored values, so a comb bound to the note declares the stored pitch's tail
 * until a runtime caller passes the values it holds (ADR-0005 `tailSeconds`; I4).
 */
const combPeriod = (values: Float64Array): number =>
  1 / Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, 440 * 2 ** ((heldValue(values, PARAMS, PITCH) + heldValue(values, PARAMS, TRANSPOSE) - 69) / 12)))

/**
 * How long the comb rings after its input stops (ADR-0005 `tailSeconds`): its loop at its feedback (the lowpass inside
 * passes the lows at full gain, so the feedback bounds a round's gain), until it is 80 dB down, capped.
 */
const combTailSeconds = (_setup: NodeSetup, values: Float64Array): number => feedbackTailSeconds(combPeriod(values), heldValue(values, PARAMS, FEEDBACK))

export const combNode: NodeDefinition = {
  type: 'comb',
  label: 'Comb',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // A resonator: the plan counts it with the sources, which never sleep (ADR-0008).
  generator: true,
  tailSeconds: combTailSeconds,
  // No gap: a resonator rings without leaving silence (its loop is 1 / 20 Hz at most).
  create: ({ sampleRate }) => new Comb(sampleRate),
}
