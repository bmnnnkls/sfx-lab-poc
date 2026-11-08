import { SILENT_BLOCK } from '../block'
import { clamp } from '../../shared'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'
import { cappedTail } from './tail'

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'attack', label: 'Attack', min: 0.001, max: 4, default: 0.01, unit: 's' },
  { id: 'decay', label: 'Decay', min: 0.001, max: 4, default: 0.15, unit: 's' },
  { id: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.6 },
  { id: 'release', label: 'Release', min: 0.001, max: 6, default: 0.25, unit: 's' },
]

const ATTACK = 0
const DECAY = 1
const SUSTAIN = 2
const RELEASE = 3

/** The stages, as numbers. */
const IDLE = 0
const ATTACKING = 1
const DECAYING = 2
const SUSTAINING = 3
const RELEASING = 4

/**
 * Linear ADSR driven by a gate signal. Retriggers from the current level (no clicks).
 *
 * The steps per sample are worked out at the block's start from the parameters held, and per frame under a buffer.
 * Parameters are held inside their ranges, and a value that is not a finite number keeps the last one. Block mode
 * (`blockMode`, used from I2) would advance the level by `ctx.hop` steps per rendered frame; I1 ignores `hop`.
 */
class Envelope implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private stage = IDLE
  private level = 0
  private gateWasOn = false

  reset(): void {
    this.held.reset()
    this.stage = IDLE
    this.level = 0
    this.gateWasOn = false
  }

  process({ frames, sampleRate }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    // An unconnected gate is silence, read through a block of it (a value past its end compares as 0 does).
    const gateIn = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const current = held.current
    const varying = held.begin(params)
    let attackStep = 1 / ((current[ATTACK] as number) * sampleRate)
    let decayStep = (1 - (current[SUSTAIN] as number)) / ((current[DECAY] as number) * sampleRate)
    let releaseStep = 1 / ((current[RELEASE] as number) * sampleRate)
    let sustain = current[SUSTAIN] as number
    let { stage, level, gateWasOn } = this

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        attackStep = 1 / ((current[ATTACK] as number) * sampleRate)
        decayStep = (1 - (current[SUSTAIN] as number)) / ((current[DECAY] as number) * sampleRate)
        releaseStep = 1 / ((current[RELEASE] as number) * sampleRate)
        sustain = current[SUSTAIN] as number
      }
      const gateOn = (gateIn[i] as number) > 0.5
      if (gateOn && !gateWasOn) stage = ATTACKING
      if (!gateOn && gateWasOn) stage = RELEASING
      gateWasOn = gateOn

      if (stage === ATTACKING) {
        level += attackStep
        if (level >= 1) {
          level = 1
          stage = DECAYING
        }
      } else if (stage === DECAYING) {
        level -= decayStep
        if (level <= sustain) {
          level = sustain
          stage = SUSTAINING
        }
      } else if (stage === SUSTAINING) {
        level = sustain
      } else if (stage === RELEASING) {
        level -= releaseStep
        if (level <= 0) {
          level = 0
          stage = IDLE
        }
      }
      out[i] = level
    }
    this.stage = stage
    this.level = level
    this.gateWasOn = gateWasOn
  }
}

/**
 * How long the envelope sounds after its gate falls (ADR-0005 `tailSeconds`), at the release it holds: the release runs
 * linearly from the level the envelope had, at most 1 (attack stops there, sustain is at most 1), down to 0 in `release`
 * seconds, so it is under −80 dB by then whatever stage the gate fell in. Nothing else sets that time. The release is held
 * inside its range as the node holds it; a value that is not a finite number is the default.
 */
export const envelopeTailSeconds = (_setup: NodeSetup, values: Float64Array): number => {
  const spec = PARAMS[RELEASE] as ParamSpecV2
  const release = values[RELEASE] as number
  return cappedTail(Number.isFinite(release) ? clamp(release, spec.min, spec.max) : spec.default)
}

export const envelopeNode: NodeDefinitionV2 = {
  type: 'envelope',
  label: 'Envelope',
  inputs: [{ id: 'gate', label: 'Gate', kind: 'audio', carries: 'gate' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'unipolar' }],
  params: PARAMS,
  channels: 'mono',
  blockMode: true,
  tailSeconds: envelopeTailSeconds,
  create: () => new Envelope(),
}
