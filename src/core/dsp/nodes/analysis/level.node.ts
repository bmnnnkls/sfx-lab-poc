import { SILENT_BLOCK } from '../../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../../types'
import { HeldParams } from '../held-params'
import { FOLLOW_MODES, smoothingCoefficient } from './follower'

/** The quietest level reported: below this a signal is silence (also the answer for 0, where a logarithm has none). */
export const FLOOR_DB = -120
/** `FLOOR_DB` as a constant of this module alone: the loop reading the exported binding boxed a number a frame. */
const FLOOR = -120

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FOLLOW_MODES.length - 1, default: 1, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
  { id: 'time', label: 'Time', min: 1, max: 2000, default: 100, unit: 'ms' },
]

/** `toDecibels`'s threshold: a level at or under it reads `FLOOR_DB`. */
const QUIET = 1e-6

/** 1 is 0 dB. Silence and anything below the floor give the floor. */
export const toDecibels = (level: number): number => (level > QUIET ? Math.max(FLOOR_DB, 20 * Math.log10(level)) : FLOOR_DB)

/** The follower's state below this is 0: `Follower`'s guard (ADR-0005 rule 4), which reaches no output bit through the decibels. */
const NEGLIGIBLE = 1e-300

/** How loud a sound is in decibels (0 dB is full scale), averaged over Time: a level readout to look at, or to wire into a threshold. */
class LevelMeter implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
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
    this.coefficient = smoothingCoefficient(time, rate)
  }

  process({ frames, sampleRate }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    // An unconnected input is silence; read through a block of it, not `input?.[i] ?? 0`, which boxes a double a frame (rule 1).
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const current = held.current
    const varying = held.begin(params) !== 0
    this.derive(sampleRate)
    let coefficient = this.coefficient
    let rms = Math.round(current[0] as number) === 1
    let state = this.state
    for (let i = 0; i < frames; i++) {
      if (varying) {
        held.frame(i)
        this.derive(sampleRate)
        coefficient = this.coefficient
        rms = Math.round(current[0] as number) === 1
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

export const levelNode: NodeDefinitionV2 = {
  type: 'level',
  label: 'Level (dB)',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'dB', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  channels: 'mono',
  create: () => new LevelMeter(),
}
