import { SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { exp2 } from '../fast-math'
import { scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { feedbackTailSeconds, heldValue } from './tail'
import { FREQUENCY as VOICE_FREQUENCY, NO_VOICE } from '../voice-facts'

/** The lowest pitch the comb can ring at; its delay line is made for this. */
const MIN_FREQUENCY = 20
const MAX_FREQUENCY = 8000
const FOLLOWS = ['note', 'fixed'] as const

const PARAMS: readonly ParamSpec[] = [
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
 * Node API v2 (ADR-0005): the period is worked out once per block from the settings and the note, with v1's arithmetic,
 * or per frame under a parameter buffer, every setting entering the period or the loop directly; Pitch's ratio then only
 * when Pitch differs from the last value seen (rule 3), through the shared fast `exp2` (rule 7; `2 **` per frame was I1's).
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
  /** Pitch as a frequency ratio and the Pitch it is for, under a buffer (`deriveFrame`). */
  private pitchRatio = 1
  private seenPitch = Number.NaN
  /** The block's note and rate, for `derive` and `deriveFrame`, which take no arguments (a double passed to a call that isn't inlined is boxed, rule 1). */
  private noteFrequency = 0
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
  }

  /**
   * The period in samples for the settings and the note, as v1 worked it out at the start of each call. It also leaves
   * the Pitch's ratio for `deriveFrame`, `2 **` as v1's, so a block under a buffer converts nothing while Pitch holds still.
   */
  private derive(): void {
    const { noteFrequency, sampleRate } = this
    const current = this.held.current
    const pitch = current[PITCH] as number
    const ratio = 2 ** (pitch / 12)
    this.seenPitch = pitch
    this.pitchRatio = ratio
    const followsNote = Math.round(current[FOLLOW] as number) === 0 && noteFrequency > 0
    const base = followsNote ? noteFrequency * ratio : (current[FREQUENCY] as number)
    const frequency = Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, base))
    this.period = Math.min(this.line.length - 2, sampleRate / frequency)
  }

  /** `derive` for a frame under a buffer: Pitch's ratio through `exp2` (rule 7), and only when Pitch moved. */
  private deriveFrame(): void {
    const { noteFrequency, sampleRate } = this
    const current = this.held.current
    const pitch = current[PITCH] as number
    if (pitch !== this.seenPitch) {
      this.seenPitch = pitch
      this.pitchRatio = exp2(pitch / 12)
    }
    const followsNote = Math.round(current[FOLLOW] as number) === 0 && noteFrequency > 0
    const base = followsNote ? noteFrequency * this.pitchRatio : (current[FREQUENCY] as number)
    const frequency = Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, base))
    this.period = Math.min(this.line.length - 2, sampleRate / frequency)
  }

  process({ frames, sampleRate, voice }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    // The voice's frequency fact (`voice-facts.ts`'s `FREQUENCY`), from one array either way (`NO_VOICE` outside a voice: 0, the
    // fixed frequency), so the read has one shape and nothing is boxed (rule 1).
    const noteFrequency = (voice !== undefined ? voice : NO_VOICE)[VOICE_FREQUENCY] as number
    const { held, line } = this
    const current = held.current
    const size = line.length
    const varying = held.begin(params)
    this.noteFrequency = noteFrequency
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
      const periodMoves = held.isBuffered(PITCH) || held.isBuffered(FREQUENCY) || held.isBuffered(FOLLOW)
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

export const combNode: NodeDefinition = {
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
