import { SILENT_BLOCK } from '../../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../../types'
import { HeldParams } from '../held-params'
import { FOLLOW_MODES, Follower, smoothingCoefficient } from './follower'

/** The quietest level reported: below this a signal is silence (also the answer for 0, where a logarithm has none). */
export const FLOOR_DB = -120

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FOLLOW_MODES.length - 1, default: 1, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
  { id: 'time', label: 'Time', min: 1, max: 2000, default: 100, unit: 'ms' },
]

/** 1 is 0 dB. Silence and anything below the floor give the floor. */
export const toDecibels = (level: number): number => (level > 1e-6 ? Math.max(FLOOR_DB, 20 * Math.log10(level)) : FLOOR_DB)

/** How loud a sound is in decibels (0 dB is full scale), averaged over Time: a level readout to look at, or to wire into a threshold. */
class LevelMeter implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private readonly follower = new Follower()
  private coefficient = 0
  /** What the coefficient was worked out from (ADR-0005 rule 3). */
  private seenTime = NaN
  private seenRate = NaN

  reset(): void {
    this.held.reset()
    this.follower.reset()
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
    const { held, follower } = this
    const current = held.current
    if (held.begin(params) === 0) {
      this.derive(sampleRate)
      const coefficient = this.coefficient
      const rms = Math.round(current[0] as number) === 1
      for (let i = 0; i < frames; i++) out[i] = toDecibels(follower.next(input[i] as number, coefficient, coefficient, rms))
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      this.derive(sampleRate)
      const coefficient = this.coefficient
      out[i] = toDecibels(follower.next(input[i] as number, coefficient, coefficient, Math.round(current[0] as number) === 1))
    }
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
