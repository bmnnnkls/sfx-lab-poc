import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import { clamp } from '../../shared'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'
import { cappedTail } from './tail'

const PARAMS: readonly ParamSpec[] = [
  { id: 'attack', label: 'Attack', min: 0.001, max: 4, default: 0.01, unit: 's' },
  { id: 'decay', label: 'Decay', min: 0.001, max: 4, default: 0.15, unit: 's' },
  { id: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.6 },
  { id: 'release', label: 'Release', min: 0.001, max: 6, default: 0.25, unit: 's' },
]

const ATTACK = 0
const DECAY = 1
const SUSTAIN = 2
const RELEASE = 3

/** Scratch for buffered parameters' frames (`HeldParams.lane`), shared by every node of the type: no `process` runs inside another. */
const ATTACKS = new Float64Array(MAX_BLOCK_FRAMES)
const DECAYS = new Float64Array(MAX_BLOCK_FRAMES)
const SUSTAINS = new Float64Array(MAX_BLOCK_FRAMES)
const RELEASES = new Float64Array(MAX_BLOCK_FRAMES)

/** The stages, as numbers. */
const IDLE = 0
const ATTACKING = 1
const DECAYING = 2
const SUSTAINING = 3
const RELEASING = 4

/**
 * Linear ADSR driven by a gate signal. Retriggers from the current level (no clicks).
 *
 * The steps per sample are worked out at the block's start from the parameters held, and per frame under a buffer, from
 * lanes taken in one loop each (`HeldParams.lane`).
 * Parameters are held inside their ranges, and a value that is not a finite number keeps the last one. In block mode
 * (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames and the level takes their steps (`renderHops`).
 */
class Envelope implements DspNode {
  /** Every setting enters a step or the level directly, through a division: nothing costs enough to sample (ADR-0005 rule 3). */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private stage = IDLE
  private level = 0
  private gateWasOn = false

  reset(): void {
    this.held.reset()
    this.stage = IDLE
    this.level = 0
    this.gateWasOn = false
  }

  process(context: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const { frames, sampleRate } = context
    const out = io.outputs[0]?.[0]
    if (!out) return
    // An unconnected gate is silence, read through a block of it (a value past its end compares as 0 does).
    const gateIn = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const current = held.current
    const varying = held.begin(params)
    if (context.hop > 1) {
      this.renderHops(context, out, gateIn)
      return
    }
    let attackStep = 1 / ((current[ATTACK] as number) * sampleRate)
    let decayStep = (1 - (current[SUSTAIN] as number)) / ((current[DECAY] as number) * sampleRate)
    let releaseStep = 1 / ((current[RELEASE] as number) * sampleRate)
    let sustain = current[SUSTAIN] as number
    let { stage, level, gateWasOn } = this
    if (varying !== 0) {
      held.lane(ATTACK, ATTACKS, frames)
      held.lane(DECAY, DECAYS, frames)
      held.lane(SUSTAIN, SUSTAINS, frames)
      held.lane(RELEASE, RELEASES, frames)
    }

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        attackStep = 1 / ((ATTACKS[i] as number) * sampleRate)
        decayStep = (1 - (SUSTAINS[i] as number)) / ((DECAYS[i] as number) * sampleRate)
        releaseStep = 1 / ((RELEASES[i] as number) * sampleRate)
        sustain = SUSTAINS[i] as number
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

  /**
   * Block mode: each rendered frame is the last of the `hop` frames it stands for, bit for bit the full render's: the level takes
   * the steps of every one of them, with the gate the rendered frame reads, then the frame holds it. The executor hands a node in
   * block mode no buffer and no gate (a wired gate keeps it at full rate, ADR-0005), so the steps hold for the block, and an idle
   * envelope with its gate low stays where it is without walking the frames. Kept out of `process`, whose loop stays as it is;
   * the settings are read here again, not passed in (a double passed to a call is boxed).
   */
  private renderHops(context: ProcessContext, out: Float32Array, gateIn: Float32Array): void {
    const { frames, hop, sampleRate } = context
    const current = this.held.current
    const attackStep = 1 / ((current[ATTACK] as number) * sampleRate)
    const decayStep = (1 - (current[SUSTAIN] as number)) / ((current[DECAY] as number) * sampleRate)
    const releaseStep = 1 / ((current[RELEASE] as number) * sampleRate)
    const sustain = current[SUSTAIN] as number
    let { stage, level, gateWasOn } = this
    for (let i = 0; i < frames; i++) {
      const gateOn = (gateIn[i] as number) > 0.5
      for (let k = 0; k < hop; k++) {
        // Idle with the gate low: nothing moves for the rest of the frames.
        if (stage === IDLE && !gateOn && !gateWasOn) break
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
  const spec = PARAMS[RELEASE] as ParamSpec
  const release = values[RELEASE] as number
  return cappedTail(Number.isFinite(release) ? clamp(release, spec.min, spec.max) : spec.default)
}

export const envelopeNode: NodeDefinition = {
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
