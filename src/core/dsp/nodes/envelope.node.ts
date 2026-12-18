import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import { clamp } from '../../shared'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext, VoiceState } from '../types'
import { NO_VOICE, RAMP_FRAMES, VELOCITY, VELOCITY_DONE, VELOCITY_FROM } from '../voice-facts'
import { HeldParams } from './held-params'
import { cappedTail } from './tail'

const SWITCH = ['off', 'on'] as const

/*
 * The parameters, in the order format v16 ships with (I5 decision 18): the four of before I5 keep their ids, ranges and defaults,
 * and every new one is neutral at its default (decision 19), so an envelope saved before sounds as it did.
 */
const PARAMS: readonly ParamSpec[] = [
  { id: 'delay', label: 'Delay', min: 0, max: 4, default: 0, unit: 's' },
  { id: 'attack', label: 'Attack', min: 0.001, max: 4, default: 0.01, unit: 's' },
  { id: 'hold', label: 'Hold', min: 0, max: 4, default: 0, unit: 's' },
  { id: 'decay', label: 'Decay', min: 0.001, max: 4, default: 0.15, unit: 's' },
  { id: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.6 },
  { id: 'release', label: 'Release', min: 0.001, max: 6, default: 0.25, unit: 's' },
  { id: 'attackCurve', label: 'Attack curve', min: -1, max: 1, default: 0 },
  { id: 'decayCurve', label: 'Decay curve', min: -1, max: 1, default: 0 },
  { id: 'releaseCurve', label: 'Release curve', min: -1, max: 1, default: 0 },
  { id: 'loop', label: 'Loop', min: 0, max: SWITCH.length - 1, default: 0, step: 1, options: SWITCH, smoothMs: 0 },
  { id: 'velocity', label: 'Velocity', min: 0, max: 1, default: 0 },
]

const DELAY = 0
const ATTACK = 1
const HOLD = 2
const DECAY = 3
const SUSTAIN = 4
const RELEASE = 5
const ATTACK_CURVE = 6
const DECAY_CURVE = 7
const RELEASE_CURVE = 8
const LOOP = 9
const VELOCITY_AMOUNT = 10

/**
 * Read per frame under a buffer (ADR-0005 rule 3): the times and the sustain enter a straight segment's step, today's arithmetic
 * frame by frame; delay and hold are compared with a frame count; the velocity amount scales the output. The curves (an `expm1`
 * pair each) and the loop switch are sampled once per stretch of `MODULATION_BLOCK` frames.
 */
const PER_FRAME = ['delay', 'attack', 'hold', 'decay', 'sustain', 'release', 'velocity']

/** Scratch for buffered parameters' frames (`HeldParams.lane`), shared by every node of the type: no `process` runs inside another. */
const DELAYS = new Float64Array(MAX_BLOCK_FRAMES)
const ATTACKS = new Float64Array(MAX_BLOCK_FRAMES)
const HOLDS = new Float64Array(MAX_BLOCK_FRAMES)
const DECAYS = new Float64Array(MAX_BLOCK_FRAMES)
const SUSTAINS = new Float64Array(MAX_BLOCK_FRAMES)
const RELEASES = new Float64Array(MAX_BLOCK_FRAMES)
const AMOUNTS = new Float64Array(MAX_BLOCK_FRAMES)
/** The output's scale per frame, `1 − velocity · (1 − v)`, where it moves (a buffered amount, or the velocity fact's ramp). */
const SCALES = new Float64Array(MAX_BLOCK_FRAMES)

/** The stages, as numbers. A delay continues the release it interrupts (at 0 from silence); a hold waits at 1. */
const IDLE = 0
const DELAYING = 1
const ATTACKING = 2
const HOLDING = 3
const DECAYING = 4
const SUSTAINING = 5
const RELEASING = 6

/**
 * The moving segments' constants in `Envelope.segments`, three numbers each at these offsets: the step is `d = d · M + ADD` and the
 * level `ANCHOR + d`. The delay steps with the release's.
 */
const SEG_ATTACK = 0
const SEG_DECAY = 3
const SEG_RELEASE = 6
const M = 0
const ADD = 1
const ANCHOR = 2

/**
 * The curve's reach: at a curve of ±1 a segment moves by `λ = 5 · ln 100` time constants over its time (I5's Design). At +1 it has
 * covered 99% of its way after a fifth of its time; at −1 it mirrors that, 1% of its way after four fifths. A curve `c` moves by `CURVE_SPAN · c · |c|`: the square spreads the shapes that differ to
 * the ear over the knob (at a linear map the curve's upper half would all read as "a step, then a tail").
 */
const CURVE_SPAN = 5 * Math.log(100)
/**
 * Below this many time constants a segment is the straight line (at most `λ / 8 ≈ 1.25e-5` of its span away from it, −98 dB), so the
 * overshot target `1 / expm1(λ)` stays within 1e4 of the span and the factor `1 + expm1(−λ / N)` keeps its precision near 1.
 */
const LAMBDA_MIN = 1e-4

/** `1 / RAMP_FRAMES`, a power of two, so `k · STEP` is `k / RAMP_FRAMES` exactly, as the Note node's velocity output takes it. */
const STEP = 1 / RAMP_FRAMES
const RAMP = RAMP_FRAMES

/** Where each segment's derive reads its inputs in `Envelope.args`: per segment its curve, its time and its target; then the rate. */
const ARG_RATE = 9

/**
 * A segment's constants (`SEG_*` at `at`), from its curve, its time and its target in `args` (`at` to `at + 2`) and the rate
 * (`ARG_RATE`), when any differs from what they were last worked out from (`seen`; ADR-0005 rule 3). The segment runs from its
 * start (0 for the attack, 1 for the decay and the release) to its target over `N = time · rate` frames:
 *
 * * Straight (`|λ|` under `LAMBDA_MIN`): `M` 1, `ANCHOR` 0, `ADD` the span over `N`: `d` is the level and the step today's
 *   `level += 1 / (attack · rate)`, `level −= (1 − sustain) / (decay · rate)`, `level −= 1 / (release · rate)`, bit for bit
 *   (`(s − 1) / x` is `−((1 − s) / x)` exactly, and adding it is subtracting the other).
 * * Above 0 (fast first, a capacitor): the level goes from the start towards a target overshot beyond its own by `span · q`,
 *   `q = 1 / expm1(λ)`, by the factor `e^(−λ / N)` a frame, arriving exactly at `N`. Kept as `d`, its distance from the segment's
 *   target (`ANCHOR`), so the arithmetic near the end is on small numbers: `d' = M · d + ADD`, `M = 1 + h`, `h = expm1(−λ / N)`,
 *   `ADD = −h · span · q`.
 * * Below 0 (slow first): the mirror, growing away from a point behind the start by `span · q`: `d` is the distance from the start
 *   (`ANCHOR`), `M = e^(|λ| / N)`, `ADD = h · span · q`; from the start it grows from 0 with no rounding of the level in the way.
 *
 * A segment moves at its own rate from any level it is entered at (a retrigger's, the loop's sustain), along its own shape, as the
 * straight line does: from the start it takes its whole time. Writes only into the arrays; nothing crosses the call as a double.
 */
const deriveSegment = (segments: Float64Array, seen: Float64Array, args: Float64Array, at: number): void => {
  const curve = args[at] as number
  const time = args[at + 1] as number
  const to = args[at + 2] as number
  const rate = args[ARG_RATE] as number
  if (curve === seen[at] && time === seen[at + 1] && to === seen[at + 2] && rate === seen[ARG_RATE + at / 3]) return
  seen[at] = curve
  seen[at + 1] = time
  seen[at + 2] = to
  seen[ARG_RATE + at / 3] = rate
  const from = at === SEG_ATTACK ? 0 : 1
  const span = to - from
  const lambda = CURVE_SPAN * curve * Math.abs(curve)
  if (lambda < LAMBDA_MIN && lambda > -LAMBDA_MIN) {
    segments[at + M] = 1
    segments[at + ADD] = span / (time * rate)
    segments[at + ANCHOR] = 0
    return
  }
  const h = Math.expm1(-lambda / (time * rate))
  const q = 1 / Math.expm1(lambda > 0 ? lambda : -lambda)
  segments[at + M] = 1 + h
  if (lambda > 0) {
    segments[at + ADD] = -h * span * q
    segments[at + ANCHOR] = to
  } else {
    segments[at + ADD] = h * span * q
    segments[at + ANCHOR] = from
  }
}

/** The state's doubles in `Envelope.state`: the distance `d` the running segment steps, and the anchor it is measured from. */
const DIST = 0
const AT = 1

/**
 * DAHDSR driven by a gate signal, a curve per moving segment, a loop and a velocity amount (I5's Design). Retriggers from the level it
 * finds (no clicks).
 *
 * A rise of the gate starts the delay (which lets the release it interrupts run on, so a retrigger waits where the sound is going,
 * and from silence waits at 0), then the attack from the level found; at 1 the hold, then the decay to the sustain, held while the
 * gate is. With the loop on and the gate held, the end of the decay starts the attack again from the sustain level (the delay left
 * out), so attack, hold and decay cycle; turned on during the sustain, the cycle starts there. A fall of the gate releases from
 * wherever the envelope is. The output is the level times `1 − velocity · (1 − v)`, `v` the voice's velocity fact frame by frame on
 * its ramp (as the Note node's velocity output has it, so a mono retrigger's change of velocity glides instead of stepping), and 1
 * outside a voice.
 *
 * Each segment's constants (`deriveSegment`) are worked out at the block's start from the parameters held, when they changed; under a
 * buffer a straight segment takes today's step frame by frame from the lanes, and a curved one its constants once per stretch of
 * `MODULATION_BLOCK` frames (ADR-0005 rule 3). Parameters are held inside their ranges, and a value that is not a finite number keeps
 * the last one. In block mode (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames and the level takes their steps
 * (`renderHops`). Nothing here feeds back but the level, which moves only towards a target inside 0 to 1 and is never NaN (the
 * parameters are finite, a NaN gate reads as low), so there is nothing to flush (ADR-0005 rule 4).
 */
class Envelope implements DspNode {
  private readonly held = new HeldParams(PARAMS, PER_FRAME)
  /** The moving segments' constants (`SEG_*`, `M`, `ADD`, `ANCHOR`). */
  private readonly segments = new Float64Array(9)
  /** What each segment's constants were worked out from (`deriveSegment`), then the rate per segment; NaN until the first. */
  private readonly seen = new Float64Array(12).fill(Number.NaN)
  /** The derive's inputs, filled by the caller (`fillArgs`, `processVarying`), so no double crosses a call. */
  private readonly args = new Float64Array(ARG_RATE + 1)
  private readonly state = new Float64Array(2)
  private stage = IDLE
  private level = 0
  /** Frames spent in the delay or the hold so far. */
  private elapsed = 0
  private gateWasOn = false

  reset(): void {
    this.held.reset()
    this.state.fill(0)
    this.stage = IDLE
    this.level = 0
    this.elapsed = 0
    this.gateWasOn = false
  }

  /** The three segments' inputs from the held values and the rate, and their constants where they changed. */
  private deriveHeld(context: ProcessContext): void {
    const current = this.held.current
    const args = this.args
    args[SEG_ATTACK] = current[ATTACK_CURVE] as number
    args[SEG_ATTACK + 1] = current[ATTACK] as number
    args[SEG_ATTACK + 2] = 1
    args[SEG_DECAY] = current[DECAY_CURVE] as number
    args[SEG_DECAY + 1] = current[DECAY] as number
    args[SEG_DECAY + 2] = current[SUSTAIN] as number
    args[SEG_RELEASE] = current[RELEASE_CURVE] as number
    args[SEG_RELEASE + 1] = current[RELEASE] as number
    args[SEG_RELEASE + 2] = 0
    args[ARG_RATE] = context.sampleRate
    deriveSegment(this.segments, this.seen, args, SEG_ATTACK)
    deriveSegment(this.segments, this.seen, args, SEG_DECAY)
    deriveSegment(this.segments, this.seen, args, SEG_RELEASE)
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
    // One array either way, so every read has one shape and nothing is boxed; outside a voice the velocity is whole.
    const facts = context.voice !== undefined ? context.voice : NO_VOICE
    const amount = current[VELOCITY_AMOUNT] as number
    const outside = facts === NO_VOICE
    const target = facts[VELOCITY] as number
    const ramping = !outside && (facts[VELOCITY_DONE] as number) < RAMP && (facts[VELOCITY_FROM] as number) !== target
    if (context.hop > 1) {
      this.deriveHeld(context)
      this.renderHops(context, out, gateIn, facts)
      return
    }
    if (varying !== 0 || (ramping && amount > 0)) {
      this.processVarying(context, out, gateIn, facts)
      return
    }
    this.deriveHeld(context)
    const segments = this.segments
    const state = this.state
    const delayFrames = (current[DELAY] as number) * sampleRate
    const holdFrames = (current[HOLD] as number) * sampleRate
    const sustain = current[SUSTAIN] as number
    const loop = (current[LOOP] as number) >= 0.5
    const scale = 1 - amount * (1 - (outside ? 1 : target))
    let { stage, elapsed, gateWasOn } = this
    let level = this.level
    let d = state[DIST] as number
    let p = state[AT] as number
    let m = 1
    let a = 0
    // The running segment's constants, as this block's derive left them; a new anchor measures `d` from it.
    const k = stage === ATTACKING ? SEG_ATTACK : stage === DECAYING ? SEG_DECAY : stage === RELEASING || stage === DELAYING ? SEG_RELEASE : -1
    if (k >= 0) {
      m = segments[k + M] as number
      a = segments[k + ADD] as number
      const anchor = segments[k + ANCHOR] as number
      if (anchor !== p) {
        p = anchor
        d = level - p
      }
    }

    for (let i = 0; i < frames; i++) {
      const gateOn = (gateIn[i] as number) > 0.5
      if (gateOn !== gateWasOn) {
        gateWasOn = gateOn
        if (gateOn && !(delayFrames > 0)) {
          stage = ATTACKING
          m = segments[SEG_ATTACK + M] as number
          a = segments[SEG_ATTACK + ADD] as number
          p = segments[SEG_ATTACK + ANCHOR] as number
        } else {
          // The fall's release, or the delay, which lets the release run on.
          if (gateOn) {
            stage = DELAYING
            elapsed = 0
          } else stage = RELEASING
          m = segments[SEG_RELEASE + M] as number
          a = segments[SEG_RELEASE + ADD] as number
          p = segments[SEG_RELEASE + ANCHOR] as number
        }
        d = level - p
      }

      if (stage === ATTACKING) {
        d = d * m + a
        level = p + d
        if (level >= 1) {
          level = 1
          if (holdFrames > 0) {
            stage = HOLDING
            elapsed = 0
          } else {
            stage = DECAYING
            m = segments[SEG_DECAY + M] as number
            a = segments[SEG_DECAY + ADD] as number
            p = segments[SEG_DECAY + ANCHOR] as number
            d = level - p
          }
        }
      } else if (stage === DECAYING) {
        d = d * m + a
        level = p + d
        if (level <= sustain) {
          level = sustain
          if (loop) {
            stage = ATTACKING
            m = segments[SEG_ATTACK + M] as number
            a = segments[SEG_ATTACK + ADD] as number
            p = segments[SEG_ATTACK + ANCHOR] as number
            d = level - p
          } else stage = SUSTAINING
        }
      } else if (stage === SUSTAINING) {
        level = sustain
        if (loop) {
          stage = ATTACKING
          m = segments[SEG_ATTACK + M] as number
          a = segments[SEG_ATTACK + ADD] as number
          p = segments[SEG_ATTACK + ANCHOR] as number
          d = level - p
        }
      } else if (stage === RELEASING) {
        d = d * m + a
        level = p + d
        if (level <= 0) {
          level = 0
          stage = IDLE
        }
      } else if (stage === HOLDING) {
        elapsed++
        if (elapsed >= holdFrames) {
          stage = DECAYING
          m = segments[SEG_DECAY + M] as number
          a = segments[SEG_DECAY + ADD] as number
          p = segments[SEG_DECAY + ANCHOR] as number
          d = level - p
        }
      } else if (stage === DELAYING) {
        if (level > 0) {
          d = d * m + a
          level = p + d
          if (level <= 0) level = 0
        }
        elapsed++
        if (elapsed >= delayFrames) {
          stage = ATTACKING
          m = segments[SEG_ATTACK + M] as number
          a = segments[SEG_ATTACK + ADD] as number
          p = segments[SEG_ATTACK + ANCHOR] as number
          d = level - p
        }
      }
      out[i] = level * scale
    }
    this.stage = stage
    this.elapsed = elapsed
    this.gateWasOn = gateWasOn
    this.level = level
    state[DIST] = d
    state[AT] = p
  }

  /**
   * The block under a parameter buffer, or with the output's scale moving (the velocity fact's ramp, or a buffered amount): the times
   * and the sustain from lanes frame by frame, delay, hold and the scale too where they move (else held for the block); a straight segment's step from them per frame, today's
   * arithmetic; a curved segment's constants, the curves and the loop switch once per stretch of `MODULATION_BLOCK` frames, from the
   * stretch's last frame (`stretchEnd`). Kept out of `process`, so its loop stays free of a buffered branch (`docs/dev/gotchas.md`).
   */
  private processVarying(context: ProcessContext, out: Float32Array, gateIn: Float32Array, facts: Readonly<VoiceState>): void {
    const { frames, sampleRate } = context
    const held = this.held
    const current = held.current
    // Delay and hold are read at a change of stage, the scale at every frame: each from a lane only when it moves in this block.
    const delayMoves = held.isBuffered(DELAY)
    const holdMoves = held.isBuffered(HOLD)
    const delayHeld = (current[DELAY] as number) * sampleRate
    const holdHeld = (current[HOLD] as number) * sampleRate
    if (delayMoves) held.lane(DELAY, DELAYS, frames)
    if (holdMoves) held.lane(HOLD, HOLDS, frames)
    held.lane(ATTACK, ATTACKS, frames)
    held.lane(DECAY, DECAYS, frames)
    held.lane(SUSTAIN, SUSTAINS, frames)
    held.lane(RELEASE, RELEASES, frames)
    const outside = facts === NO_VOICE
    const target = facts[VELOCITY] as number
    const still = outside || (facts[VELOCITY_DONE] as number) >= RAMP || (facts[VELOCITY_FROM] as number) === target
    const scaleMoves = held.isBuffered(VELOCITY_AMOUNT) || !still
    const scale = 1 - (current[VELOCITY_AMOUNT] as number) * (1 - (outside ? 1 : target))
    if (scaleMoves) {
      held.lane(VELOCITY_AMOUNT, AMOUNTS, frames)
      fillScales(facts, frames, 1)
    }
    const segments = this.segments
    const seen = this.seen
    const args = this.args
    const state = this.state
    args[SEG_ATTACK + 2] = 1
    args[SEG_RELEASE + 2] = 0
    args[ARG_RATE] = sampleRate
    let { stage, elapsed, gateWasOn } = this
    let level = this.level
    let d = state[DIST] as number
    let p = state[AT] as number
    let m = 1
    let a = 0
    /** The segment whose constants `m`, `a` and `p` are (`SEG_*`), −2 for a stage with none, −1 to work them out again. */
    let k = -1
    /** The stage changed since the constants were loaded: `d` is measured from the level again, as `process` does at each entry. */
    let entered = false
    let straight = true
    let loop = false

    for (let i = 0; i < frames; i++) {
      if ((i & (MODULATION_BLOCK - 1)) === 0) {
        // A stretch: the sampled parameters and the segments' inputs at its last frame.
        const end = stretchEnd(i, frames)
        if (held.sampled !== 0) held.sample(end)
        loop = (current[LOOP] as number) >= 0.5
        args[SEG_ATTACK] = current[ATTACK_CURVE] as number
        args[SEG_ATTACK + 1] = ATTACKS[end] as number
        args[SEG_DECAY] = current[DECAY_CURVE] as number
        args[SEG_DECAY + 1] = DECAYS[end] as number
        args[SEG_DECAY + 2] = SUSTAINS[end] as number
        args[SEG_RELEASE] = current[RELEASE_CURVE] as number
        args[SEG_RELEASE + 1] = RELEASES[end] as number
        k = -1
      }
      const sustain = SUSTAINS[i] as number
      const gateOn = (gateIn[i] as number) > 0.5
      if (gateOn !== gateWasOn) {
        gateWasOn = gateOn
        if (gateOn && !((delayMoves ? (DELAYS[i] as number) * sampleRate : delayHeld) > 0)) stage = ATTACKING
        else if (gateOn) {
          stage = DELAYING
          elapsed = 0
        } else stage = RELEASING
        entered = true
      }
      // The running segment's constants, worked out again at a stretch's start or a change of stage (`k` −1); `d` measured again from
      // the level on entering a stage, or from a new anchor (a curve or a sustain that moved). A stage with no segment: `k` −2. A
      // straight segment (`deriveSegment`'s test on the curve) takes `M` 1 and anchor 0 here without a derive: its step comes from
      // the lanes every frame, so what a derive works out would go unused. `segments` and `seen` are left as they are, so they still
      // agree and a block after this one derives from what they say.
      if (k === -1 || entered) {
        const segment = stage === ATTACKING ? SEG_ATTACK : stage === DECAYING ? SEG_DECAY : stage === RELEASING || stage === DELAYING ? SEG_RELEASE : -2
        if (segment >= 0) {
          const curve = args[segment] as number
          const lambda = CURVE_SPAN * curve * Math.abs(curve)
          straight = lambda < LAMBDA_MIN && lambda > -LAMBDA_MIN
          let anchor = 0
          if (straight) m = 1
          else {
            deriveSegment(segments, seen, args, segment)
            m = segments[segment + M] as number
            a = segments[segment + ADD] as number
            anchor = segments[segment + ANCHOR] as number
          }
          if (entered || anchor !== p) {
            p = anchor
            d = level - p
          }
        }
        k = segment
        entered = false
      }

      if (stage === ATTACKING) {
        if (straight) a = 1 / ((ATTACKS[i] as number) * sampleRate)
        d = d * m + a
        level = p + d
        if (level >= 1) {
          level = 1
          if ((holdMoves ? (HOLDS[i] as number) * sampleRate : holdHeld) > 0) {
            stage = HOLDING
            elapsed = 0
          } else stage = DECAYING
          entered = true
        }
      } else if (stage === DECAYING) {
        if (straight) a = (sustain - 1) / ((DECAYS[i] as number) * sampleRate)
        d = d * m + a
        level = p + d
        if (level <= sustain) {
          level = sustain
          stage = loop ? ATTACKING : SUSTAINING
          entered = true
        }
      } else if (stage === SUSTAINING) {
        level = sustain
        if (loop) {
          stage = ATTACKING
          entered = true
        }
      } else if (stage === RELEASING) {
        if (straight) a = -1 / ((RELEASES[i] as number) * sampleRate)
        d = d * m + a
        level = p + d
        if (level <= 0) {
          level = 0
          stage = IDLE
        }
      } else if (stage === HOLDING) {
        elapsed++
        if (elapsed >= (holdMoves ? (HOLDS[i] as number) * sampleRate : holdHeld)) {
          stage = DECAYING
          entered = true
        }
      } else if (stage === DELAYING) {
        if (level > 0) {
          if (straight) a = -1 / ((RELEASES[i] as number) * sampleRate)
          d = d * m + a
          level = p + d
          if (level <= 0) level = 0
        }
        elapsed++
        if (elapsed >= (delayMoves ? (DELAYS[i] as number) * sampleRate : delayHeld)) {
          stage = ATTACKING
          entered = true
        }
      }
      out[i] = level * (scaleMoves ? (SCALES[i] as number) : scale)
    }
    // A stage entered on the block's last frame: `d` from the level, as `process` measures it on entry.
    if (entered) {
      const segment = stage === ATTACKING ? SEG_ATTACK : stage === DECAYING ? SEG_DECAY : -1
      if (segment >= 0) {
        deriveSegment(segments, seen, args, segment)
        p = segments[segment + ANCHOR] as number
        d = level - p
      }
    }
    this.stage = stage
    this.elapsed = elapsed
    this.gateWasOn = gateWasOn
    this.level = level
    state[DIST] = d
    state[AT] = p
  }

  /**
   * Block mode: each rendered frame is the last of the `hop` frames it stands for, bit for bit the full render's: the level takes
   * the steps of every one of them, with the gate the rendered frame reads, then the frame holds it, scaled as the full render scales
   * that frame. The executor hands a node in block mode no buffer and no gate (a wired gate keeps it at full rate, ADR-0005), so the
   * constants hold for the block, and an idle envelope with its gate low stays where it is without walking the frames. Kept out of
   * `process`, whose loop stays as it is; the settings are read here again, not passed in (a double passed to a call is boxed).
   */
  private renderHops(context: ProcessContext, out: Float32Array, gateIn: Float32Array, facts: Readonly<VoiceState>): void {
    const { frames, hop, sampleRate } = context
    const current = this.held.current
    const segments = this.segments
    const state = this.state
    const delayFrames = (current[DELAY] as number) * sampleRate
    const holdFrames = (current[HOLD] as number) * sampleRate
    const sustain = current[SUSTAIN] as number
    const loop = (current[LOOP] as number) >= 0.5
    AMOUNTS[0] = current[VELOCITY_AMOUNT] as number
    let { stage, elapsed, gateWasOn } = this
    let level = this.level
    let d = state[DIST] as number
    let p = state[AT] as number
    let m = 1
    let a = 0
    const k = stage === ATTACKING ? SEG_ATTACK : stage === DECAYING ? SEG_DECAY : stage === RELEASING || stage === DELAYING ? SEG_RELEASE : -1
    if (k >= 0) {
      m = segments[k + M] as number
      a = segments[k + ADD] as number
      const anchor = segments[k + ANCHOR] as number
      if (anchor !== p) {
        p = anchor
        d = level - p
      }
    }
    for (let i = 0; i < frames; i++) {
      const gateOn = (gateIn[i] as number) > 0.5
      for (let s = 0; s < hop; s++) {
        // Idle with the gate low: nothing moves for the rest of the frames.
        if (stage === IDLE && !gateOn && !gateWasOn) break
        if (gateOn !== gateWasOn) {
          gateWasOn = gateOn
          if (gateOn && !(delayFrames > 0)) {
            stage = ATTACKING
            m = segments[SEG_ATTACK + M] as number
            a = segments[SEG_ATTACK + ADD] as number
            p = segments[SEG_ATTACK + ANCHOR] as number
          } else {
            if (gateOn) {
              stage = DELAYING
              elapsed = 0
            } else stage = RELEASING
            m = segments[SEG_RELEASE + M] as number
            a = segments[SEG_RELEASE + ADD] as number
            p = segments[SEG_RELEASE + ANCHOR] as number
          }
          d = level - p
        }
        if (stage === ATTACKING) {
          d = d * m + a
          level = p + d
          if (level >= 1) {
            level = 1
            if (holdFrames > 0) {
              stage = HOLDING
              elapsed = 0
            } else {
              stage = DECAYING
              m = segments[SEG_DECAY + M] as number
              a = segments[SEG_DECAY + ADD] as number
              p = segments[SEG_DECAY + ANCHOR] as number
              d = level - p
            }
          }
        } else if (stage === DECAYING) {
          d = d * m + a
          level = p + d
          if (level <= sustain) {
            level = sustain
            if (loop) {
              stage = ATTACKING
              m = segments[SEG_ATTACK + M] as number
              a = segments[SEG_ATTACK + ADD] as number
              p = segments[SEG_ATTACK + ANCHOR] as number
              d = level - p
            } else stage = SUSTAINING
          }
        } else if (stage === SUSTAINING) {
          level = sustain
          if (loop) {
            stage = ATTACKING
            m = segments[SEG_ATTACK + M] as number
            a = segments[SEG_ATTACK + ADD] as number
            p = segments[SEG_ATTACK + ANCHOR] as number
            d = level - p
          }
        } else if (stage === RELEASING) {
          d = d * m + a
          level = p + d
          if (level <= 0) {
            level = 0
            stage = IDLE
          }
        } else if (stage === HOLDING) {
          elapsed++
          if (elapsed >= holdFrames) {
            stage = DECAYING
            m = segments[SEG_DECAY + M] as number
            a = segments[SEG_DECAY + ADD] as number
            p = segments[SEG_DECAY + ANCHOR] as number
            d = level - p
          }
        } else if (stage === DELAYING) {
          if (level > 0) {
            d = d * m + a
            level = p + d
            if (level <= 0) level = 0
          }
          elapsed++
          if (elapsed >= delayFrames) {
            stage = ATTACKING
            m = segments[SEG_ATTACK + M] as number
            a = segments[SEG_ATTACK + ADD] as number
            p = segments[SEG_ATTACK + ANCHOR] as number
            d = level - p
          }
        }
      }
      // The scale of the full render's frame this one stands for, the last of its `hop`.
      fillScales(facts, 1, (i + 1) * hop)
      out[i] = level * (SCALES[0] as number)
    }
    this.stage = stage
    this.elapsed = elapsed
    this.gateWasOn = gateWasOn
    this.level = level
    state[DIST] = d
    state[AT] = p
  }
}

/**
 * The output's scale `1 − amount · (1 − v)` into `SCALES` for `frames` frames, the amount from `AMOUNTS`, `v` the velocity fact on its
 * ramp (`voice-facts.ts`: frame `k`, counted from 1, is `from + (to − from) · k / RAMP_FRAMES`, the target from `RAMP_FRAMES` on; the
 * Note node's arithmetic), the first frame `first` frames into the render (`hop` apart in block mode, where one frame is filled with
 * the amount at `AMOUNTS[0]`). Outside a voice `v` is 1. Reads and writes only arrays: nothing crosses the call as a double.
 */
const fillScales = (facts: Readonly<VoiceState>, frames: number, first: number): void => {
  if (facts === NO_VOICE) {
    for (let i = 0; i < frames; i++) SCALES[i] = 1 - (AMOUNTS[i] as number) * (1 - 1)
    return
  }
  const done = facts[VELOCITY_DONE] as number
  const from = facts[VELOCITY_FROM] as number
  const to = facts[VELOCITY] as number
  const span = to - from
  const still = done >= RAMP || from === to
  for (let i = 0; i < frames; i++) {
    const k = done + first + i
    const v = still || k >= RAMP ? to : from + span * (k * STEP)
    SCALES[i] = 1 - (AMOUNTS[i] as number) * (1 - v)
  }
}

/**
 * How long the envelope sounds after its gate falls (ADR-0005 `tailSeconds`), at the release it holds: the release runs from the
 * level the envelope had, at most 1 (attack stops there, sustain is at most 1), down to 0 in at most `release` seconds whatever its
 * curve (a segment entered below its start has less of its way to go), so it is under −80 dB by then whatever stage the gate fell
 * in. Nothing else sets that time. The release is held inside its range as the node holds it; a value that is not a finite number
 * is the default.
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
