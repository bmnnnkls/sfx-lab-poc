import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../../types'
import { HeldParams } from '../held-params'
import { FOLLOW_MODES } from './follower'

/** A stretch's first frame is one where `i & STRETCH_MASK` is 0 (`MODULATION_BLOCK`, as this module's own constant for the loop). */
const STRETCH_MASK = MODULATION_BLOCK - 1

/** The quietest level reported: below this a signal is silence (also the answer for 0, where a logarithm has none). */
export const FLOOR_DB = -120
/** `FLOOR_DB` as a constant of this module alone: the loop reading the exported binding boxed a number a frame. */
const FLOOR = -120

const PARAMS: readonly ParamSpec[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FOLLOW_MODES.length - 1, default: 1, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
  { id: 'time', label: 'Time', min: 1, max: 2000, default: 100, unit: 'ms' },
]

/** `toDecibels`'s threshold: a level at or under it reads `FLOOR_DB`. */
const QUIET = 1e-6

/** 1 is 0 dB. Silence and anything below the floor give the floor. */
export const toDecibels = (level: number): number => (level > QUIET ? Math.max(FLOOR_DB, 20 * Math.log10(level)) : FLOOR_DB)

/** The follower's state below this is 0: `Follower`'s guard (ADR-0005 rule 4), which reaches no output bit through the decibels. */
const NEGLIGIBLE = 1e-300

/**
 * How loud a sound is in decibels (0 dB is full scale), averaged over Time: a level readout to look at, or to wire into a threshold.
 *
 * The coefficient is worked out when Time or the rate differs (ADR-0005 rule 3); under a buffer Time is sampled once per
 * stretch of 16 frames, at its last frame (an `exp`, at most every 16 frames; I1 took it every frame), and the mode is read
 * per frame.
 */
class LevelMeter implements DspNode {
  /** The mode enters the level directly; Time makes the coefficient and is sampled. */
  private readonly held = new HeldParams(PARAMS, ['mode'])
  /** `Follower`'s state: the level (its power, in `rms`), followed with the coefficient. */
  private state = 0
  private coefficient = 0
  /** What the coefficient was worked out from (ADR-0005 rule 3). */
  private seenTime = NaN
  private seenRate = NaN

  reset(): void {
    this.held.reset()
    this.state = 0
    this.seenRate = NaN
  }

  private derive(rate: number): void {
    const time = this.held.current[1] as number
    if (time === this.seenTime && rate === this.seenRate) return
    this.seenTime = time
    this.seenRate = rate
    // `smoothingCoefficient` written out, with its arithmetic: a call that isn't inlined boxes the double it returns (rule 1).
    this.coefficient = 1 - Math.exp(-1 / (Math.max(0.0001, time) * 0.001 * rate))
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    // An unconnected input is silence; read through a block of it, not `input?.[i] ?? 0`, which boxes a double a frame (rule 1).
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const current = held.current
    const varying = held.begin(params)
    this.derive(sampleRate)
    let coefficient = this.coefficient
    let rms = Math.round(current[0] as number) === 1
    let state = this.state
    const sampled = held.sampled !== 0
    const framed = held.framed !== 0
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        if (sampled && (i & STRETCH_MASK) === 0) {
          held.sample(stretchEnd(i, frames))
          this.derive(sampleRate)
          coefficient = this.coefficient
        }
        if (framed) {
          held.frame(i)
          rms = Math.round(current[0] as number) === 1
        }
      }
      // `Follower.next` (attack and release both the coefficient) and `toDecibels` written out, with their arithmetic: calls
      // with doubles that aren't inlined box them (ADR-0005 rule 1).
      const x = input[i] as number
      const sample = Number.isFinite(x) ? (rms ? x * x : Math.abs(x)) : 0
      state += coefficient * (sample - state)
      if (!(state < Infinity) || state < NEGLIGIBLE) state = 0
      const level = rms ? Math.sqrt(state) : state
      out[i] = level > QUIET ? Math.max(FLOOR, 20 * Math.log10(level)) : FLOOR
    }
    this.state = state
  }
}

export const levelNode: NodeDefinition = {
  type: 'level',
  label: 'Level (dB)',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'dB', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  channels: 'mono',
  create: () => new LevelMeter(),
}
