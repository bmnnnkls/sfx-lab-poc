import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../../types'
import { HeldParams } from '../held-params'
import { FOLLOW_MODES, Follower } from './follower'

/** A stretch's first frame is one where `i & STRETCH_MASK` is 0 (`MODULATION_BLOCK`, as this module's own constant for the loop). */
const STRETCH_MASK = MODULATION_BLOCK - 1

const PARAMS: readonly ParamSpec[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FOLLOW_MODES.length - 1, default: 0, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
  { id: 'attack', label: 'Attack', min: 0.1, max: 500, default: 5, unit: 'ms' },
  { id: 'release', label: 'Release', min: 1, max: 5000, default: 120, unit: 'ms' },
]

/**
 * Listens to a sound and outputs how loud it is as a control: wire it to a cutoff for an auto-wah, to a gain for ducking, to an LED.
 *
 * The coefficients are worked out when a time or the rate differs (ADR-0005 rule 3); under a buffer Attack and Release are
 * sampled once per stretch of 16 frames, at its last frame (an `exp` each, at most every 16 frames; I1 took them every
 * frame), and the mode is read per frame.
 */
class EnvelopeFollower implements DspNode {
  /** The mode enters the level directly; Attack and Release make the coefficients and are sampled. */
  private readonly held = new HeldParams(PARAMS, ['mode'])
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
    // `smoothingCoefficient` written out, with its arithmetic: a call that isn't inlined boxes the double it returns (rule 1),
    // and under a buffer this runs once per stretch.
    if (current[1] !== this.seenAttack) {
      this.seenAttack = current[1] as number
      this.attack = 1 - Math.exp(-1 / (Math.max(0.0001, this.seenAttack) * 0.001 * rate))
    }
    if (current[2] !== this.seenRelease) {
      this.seenRelease = current[2] as number
      this.release = 1 - Math.exp(-1 / (Math.max(0.0001, this.seenRelease) * 0.001 * rate))
    }
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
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
    this.derive(sampleRate)
    let attack = this.attack
    let release = this.release
    let rms = Math.round(current[0] as number) === 1
    const sampled = held.sampled !== 0
    const framed = held.framed !== 0
    for (let i = 0; i < frames; i++) {
      if (sampled && (i & STRETCH_MASK) === 0) {
        held.sample(stretchEnd(i, frames))
        this.derive(sampleRate)
        attack = this.attack
        release = this.release
      }
      if (framed) {
        held.frame(i)
        rms = Math.round(current[0] as number) === 1
      }
      out[i] = follower.next(input[i] as number, attack, release, rms)
    }
  }
}

export const followerNode: NodeDefinition = {
  type: 'follower',
  label: 'Envelope follower',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  // One signal in a lifted node, as a v1 `control` port was (`channels: 1`), though the node is mono anyway.
  outputs: [{ id: 'out', label: 'Level', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  channels: 'mono',
  create: () => new EnvelopeFollower(),
}
