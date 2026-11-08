import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { scrubNonFinite } from './guard'
import { HeldParams } from './held-params'
import { feedbackTailSeconds, heldValue } from './tail'

/** The lowest pitch the comb can ring at; its delay line is made for this. */
const MIN_FREQUENCY = 20
const MAX_FREQUENCY = 8000
const FOLLOWS = ['note', 'fixed'] as const

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'follow', label: 'Tune to', min: 0, max: FOLLOWS.length - 1, default: 0, step: 1, options: FOLLOWS, smoothMs: 0 },
  { id: 'pitch', label: 'Pitch', min: -36, max: 36, default: 0, step: 0.01, unit: 'st' },
  { id: 'frequency', label: 'Freq', min: MIN_FREQUENCY, max: MAX_FREQUENCY, default: 220, unit: 'Hz' },
  { id: 'feedback', label: 'Feedback', min: -0.995, max: 0.995, default: 0.9, step: 0.001 },
  { id: 'damping', label: 'Damp', min: 0, max: 0.99, default: 0.2, step: 0.01 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
]

const FOLLOW = 0
const PITCH = 1
const FREQUENCY = 2
const FEEDBACK = 3
const DAMPING = 4
const MIX = 5

/**
 * A feedback comb tuned to a pitch: the sound comes back after one period of the note, again and again, so it rings at the
 * note and its harmonics (a short noise burst through it is a plucked string, a drum through it a metallic resonance). Its
 * delay is 1 / frequency, the note's pitch shifted by Pitch semitones (Tune to `note`, in a voice), or Freq (`fixed`, or where
 * there is no note: a shared or insert stage). Negative feedback rings an octave lower with only the odd harmonics, hollow
 * like a clarinet. Damp darkens each round trip, so the highs die first, like a real string.
 *
 * Node API v2 (ADR-0005): the period is worked out once per block from the settings and the note, or per frame under a
 * parameter buffer, as the frame-at-a-time re-run did (the pitch is converted with v1's arithmetic, rule 7 is left for a
 * later step). No denormal flush and no NaN guard on the loop: either could change output bits against I0.
 */
class Comb implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private readonly line: Float32Array
  private writeIndex = 0
  /** The one-pole lowpass inside the loop. */
  private low = 0
  /** Set by `derive` for the frames that follow it. */
  private period = 0

  constructor(sampleRate: number) {
    this.line = new Float32Array(Math.ceil(sampleRate / MIN_FREQUENCY) + 2)
  }

  reset(): void {
    this.held.reset()
    this.line.fill(0)
    this.writeIndex = 0
    this.low = 0
  }

  /** The period in samples for the settings and the note, as v1 worked it out at the start of each call. */
  private derive(noteFrequency: number, sampleRate: number): void {
    const current = this.held.current
    const followsNote = Math.round(current[FOLLOW] as number) === 0 && noteFrequency > 0
    const base = followsNote ? noteFrequency * 2 ** ((current[PITCH] as number) / 12) : (current[FREQUENCY] as number)
    const frequency = Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, base))
    this.period = Math.min(this.line.length - 2, sampleRate / frequency)
  }

  process({ frames, sampleRate, voice }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    // Not `voice?.frequency ?? 0`: in the engine that read boxed the frequency every block (rule 1). `frequency` is always a number.
    const noteFrequency = voice !== undefined ? voice.frequency : 0
    const { held, line } = this
    const current = held.current
    const size = line.length
    const varying = held.begin(params)
    if (varying === 0) this.derive(noteFrequency, sampleRate)
    let period = this.period
    let feedback = current[FEEDBACK] as number
    let damping = current[DAMPING] as number
    let mix = current[MIX] as number
    let writeIndex = this.writeIndex
    let low = this.low
    /** NaN once an input frame was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        this.derive(noteFrequency, sampleRate)
        period = this.period
        feedback = current[FEEDBACK] as number
        damping = current[DAMPING] as number
        mix = current[MIX] as number
      }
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
 * How often the comb's loop comes round at the settings in `values`: one period of Freq when it is `fixed`; when it follows
 * the note (which the declaration can't know), the longest period it can ring at, 1 / 20 Hz.
 */
const combPeriod = (values: Float64Array): number =>
  Math.round(heldValue(values, PARAMS, FOLLOW)) === 0 ? 1 / MIN_FREQUENCY : 1 / heldValue(values, PARAMS, FREQUENCY)

/**
 * How long the comb rings after its input stops (ADR-0005 `tailSeconds`): its loop at its feedback (the lowpass inside
 * passes the lows at full gain, so the feedback bounds a round's gain), until it is 80 dB down, capped.
 */
const combTailSeconds = (_setup: NodeSetup, values: Float64Array): number => feedbackTailSeconds(combPeriod(values), heldValue(values, PARAMS, FEEDBACK))

export const combNode: NodeDefinitionV2 = {
  type: 'comb',
  label: 'Comb',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // A resonator: the plan counts it with the sources, which never sleep (ADR-0008).
  generator: true,
  tailSeconds: combTailSeconds,
  // No gap: a resonator rings without leaving silence (its loop is 1 / 20 Hz at most).
  create: ({ sampleRate }) => new Comb(sampleRate),
}
