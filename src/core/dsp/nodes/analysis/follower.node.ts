import { SILENT_BLOCK } from '../../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../../types'
import { HeldParams } from '../held-params'
import { FOLLOW_MODES, Follower, smoothingCoefficient } from './follower'

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FOLLOW_MODES.length - 1, default: 0, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
  { id: 'attack', label: 'Attack', min: 0.1, max: 500, default: 5, unit: 'ms' },
  { id: 'release', label: 'Release', min: 1, max: 5000, default: 120, unit: 'ms' },
]

/** Listens to a sound and outputs how loud it is as a control: wire it to a cutoff for an auto-wah, to a gain for ducking, to an LED. */
class EnvelopeFollower implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private readonly follower = new Follower()
  private attack = 0
  private release = 0
  /** What the coefficients were worked out from (ADR-0005 rule 3): worked out again when a time or the rate differs. */
  private seenAttack = NaN
  private seenRelease = NaN
  private seenRate = NaN

  reset(): void {
    this.held.reset()
    this.follower.reset()
    this.seenRate = NaN
  }

  private derive(rate: number): void {
    const current = this.held.current
    if (rate !== this.seenRate) {
      this.seenRate = rate
      this.seenAttack = NaN
      this.seenRelease = NaN
    }
    if (current[1] !== this.seenAttack) {
      this.seenAttack = current[1] as number
      this.attack = smoothingCoefficient(this.seenAttack, rate)
    }
    if (current[2] !== this.seenRelease) {
      this.seenRelease = current[2] as number
      this.release = smoothingCoefficient(this.seenRelease, rate)
    }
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
      const { attack, release } = this
      const rms = Math.round(current[0] as number) === 1
      for (let i = 0; i < frames; i++) out[i] = follower.next(input[i] as number, attack, release, rms)
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      this.derive(sampleRate)
      out[i] = follower.next(input[i] as number, this.attack, this.release, Math.round(current[0] as number) === 1)
    }
  }
}

export const followerNode: NodeDefinitionV2 = {
  type: 'follower',
  label: 'Envelope follower',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  // One signal in a lifted node, as a v1 `control` port was (`channels: 1`), though the node is mono anyway.
  outputs: [{ id: 'out', label: 'Level', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  channels: 'mono',
  create: () => new EnvelopeFollower(),
}
