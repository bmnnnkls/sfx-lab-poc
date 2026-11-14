import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { FOLLOW_MODES } from './analysis/follower'
import { FLOOR_DB } from './analysis/level.node'
import { HeldParams } from './held-params'

/** A stretch's first frame is one where `i & STRETCH_MASK` is 0 (`MODULATION_BLOCK`, as this module's own constant for the loop). */
const STRETCH_MASK = MODULATION_BLOCK - 1

const PARAMS: readonly ParamSpec[] = [
  { id: 'threshold', label: 'Threshold', min: -60, max: 0, default: -18, unit: 'dB' },
  { id: 'ratio', label: 'Ratio', min: 1, max: 20, default: 4 },
  { id: 'attack', label: 'Attack', min: 0.1, max: 100, default: 10, unit: 'ms' },
  { id: 'release', label: 'Release', min: 5, max: 500, default: 120, unit: 'ms' },
  { id: 'knee', label: 'Knee', min: 0, max: 24, default: 6, unit: 'dB' },
  { id: 'makeup', label: 'Make-up', min: 0, max: 24, default: 0, unit: 'dB' },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 1, step: 0.01 },
  { id: 'detector', label: 'Detector', min: 0, max: FOLLOW_MODES.length - 1, default: 0, step: 1, options: FOLLOW_MODES, smoothMs: 0 },
]

const THRESHOLD = 0
const RATIO = 1
const ATTACK = 2
const RELEASE = 3
const KNEE = 4
const MAKEUP = 5
const MIX = 6
const DETECTOR = 7

/** The follower's state below this is 0: `Follower`'s guard (ADR-0005 rule 4), which reaches no output bit through the decibels. */
const NEGLIGIBLE = 1e-300
/** `toDecibels`'s threshold: a level at or under it reads `FLOOR_DB`. */
const QUIET = 1e-6
/** `FLOOR_DB` as this module's own constant: the loop reading the imported binding boxed a number a frame. */
const FLOOR = FLOOR_DB

/**
 * How many dB to turn down at a level that is `over` dB above the threshold: none below the knee, a hard slope above it,
 * and a smooth curve in between. The curve joins the hard slope with matching value and slope at the knee edge, and (unlike
 * a hard knee) it starts before the threshold, which is why it turns a just-over-threshold sound down a little already.
 */
export const reductionDb = (over: number, slope: number, knee: number): number => {
  if (over <= -knee / 2) return 0
  if (over >= knee / 2) return slope * over
  return (slope * (over + knee / 2) ** 2) / (2 * knee)
}

/**
 * Turns the sound down when it gets loud, and back up when it is quiet again. The detector is whatever is wired into
 * `Sidechain` (another track's sound, to duck under it), or the sound itself when it is unwired; it is averaged to mono,
 * so both channels share one gain and the stereo image never wanders. Runs once on the mix of all voices.
 *
 * Node API v2 (ADR-0005): lifted (one instance per channel, each with its own detector); a linked stereo detector is ADR-0006's `layout`
 * form, for I3a. Handed two channels in one instance (no engine path does that; its unit test does), it compresses both with
 * the gain of their average. The attack and release coefficients are worked out when their time or the rate differs (rule 3);
 * under a parameter buffer Attack and Release are sampled once per stretch of 16 frames, at its last frame (an `exp` each,
 * at most every 16 frames, rule 3; I1 worked them out every frame), and every other setting, which enters the gain
 * directly, is read per frame. Silent input gives silent output, so there is no tail; the gain it holds recovers over the
 * release on its own.
 */
class Compressor implements DspNode {
  /** The settings that enter the gain computation directly; Attack and Release make the coefficients and are sampled. */
  private readonly held = new HeldParams(PARAMS, ['threshold', 'ratio', 'knee', 'makeup', 'mix', 'detector'])
  /** `Follower`'s state: the detector's level (its power, in `rms`), followed with the attack and release. */
  private state = 0
  private attack = 0
  private release = 0
  private seenAttack = Number.NaN
  private seenRelease = Number.NaN
  private seenRate = Number.NaN
  /** The block's rate, for `derive`, which takes no arguments (a double passed to a call that isn't inlined is boxed). */
  private sampleRate = 0

  reset(): void {
    this.held.reset()
    this.state = 0
    this.seenRate = Number.NaN
  }

  private derive(): void {
    const current = this.held.current
    const rate = this.sampleRate
    if (rate !== this.seenRate) {
      this.seenRate = rate
      this.seenAttack = Number.NaN
      this.seenRelease = Number.NaN
    }
    // `smoothingCoefficient` written out, with its arithmetic: a call with doubles that isn't inlined boxes them.
    if (current[ATTACK] !== this.seenAttack) {
      this.seenAttack = current[ATTACK] as number
      this.attack = 1 - Math.exp(-1 / (Math.max(0.0001, this.seenAttack) * 0.001 * rate))
    }
    if (current[RELEASE] !== this.seenRelease) {
      this.seenRelease = current[RELEASE] as number
      this.release = 1 - Math.exp(-1 / (Math.max(0.0001, this.seenRelease) * 0.001 * rate))
    }
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const out = outputs?.[0]
    if (!out) return
    const outRight = outputs?.[1]
    const gr = io.outputs[1]?.[0]
    const inputs = io.inputs[0]
    const dryLeft = inputs?.[0] ?? SILENT_BLOCK
    // A right channel with no right input is silence, as v1 read past the end of a mono buffer.
    const dryRight = inputs?.[1] ?? SILENT_BLOCK
    // The detector as one mono number: both channels averaged, one channel as it is, silence when nothing is wired.
    const detect = io.inputs[1] ?? inputs
    const detectLeft = detect?.[0] ?? SILENT_BLOCK
    const detectRight = detect?.[1]
    this.sampleRate = sampleRate
    const { held } = this
    const current = held.current
    const varying = held.begin(params)
    this.derive()
    let attack = this.attack
    let release = this.release
    let threshold = current[THRESHOLD] as number
    let slope = 1 - 1 / (current[RATIO] as number)
    let knee = current[KNEE] as number
    let makeup = current[MAKEUP] as number
    let mix = current[MIX] as number
    let rms = Math.round(current[DETECTOR] as number) === 1
    let state = this.state
    const sampled = held.sampled !== 0
    const framed = held.framed !== 0

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        if (sampled && (i & STRETCH_MASK) === 0) {
          held.sample(stretchEnd(i, frames))
          this.derive()
          attack = this.attack
          release = this.release
        }
        if (framed) {
          held.frame(i)
          threshold = current[THRESHOLD] as number
          slope = 1 - 1 / (current[RATIO] as number)
          knee = current[KNEE] as number
          makeup = current[MAKEUP] as number
          mix = current[MIX] as number
          rms = Math.round(current[DETECTOR] as number) === 1
        }
      }
      const dry = dryLeft[i] as number
      const detected = detectRight ? ((detectLeft[i] as number) + (detectRight[i] as number)) * 0.5 : (detectLeft[i] as number)
      // `Follower.next`, `toDecibels` and `reductionDb` written out, with their arithmetic: calls with doubles that aren't
      // inlined box them.
      const sample = Number.isFinite(detected) ? (rms ? detected * detected : Math.abs(detected)) : 0
      state += (sample > state ? attack : release) * (sample - state)
      if (!(state < Infinity) || state < NEGLIGIBLE) state = 0
      const followed = rms ? Math.sqrt(state) : state
      const level = followed > QUIET ? Math.max(FLOOR, 20 * Math.log10(followed)) : FLOOR
      const over = level - threshold
      const reduction = over <= -knee / 2 ? 0 : over >= knee / 2 ? slope * over : (slope * (over + knee / 2) ** 2) / (2 * knee)
      const gain = 10 ** ((makeup - reduction) / 20)
      out[i] = (dry * gain) * mix + dry * (1 - mix)
      if (outRight) {
        const right = dryRight[i] as number
        outRight[i] = (right * gain) * mix + right * (1 - mix)
      }
      if (gr) gr[i] = reduction
    }
    this.state = state
  }
}

export const compressorNode: NodeDefinition = {
  type: 'compressor',
  label: 'Compressor',
  inputs: [
    { id: 'in', label: 'In', kind: 'audio', carries: 'audio' },
    { id: 'sidechain', label: 'Sidechain', kind: 'audio', carries: 'audio' },
  ],
  outputs: [
    { id: 'out', label: 'Out', kind: 'audio', carries: 'audio' },
    // One signal in a lifted node (v1's `kind: 'control'`): the registry names it in `controlPorts`.
    { id: 'gr', label: 'GR', kind: 'audio', carries: 'value', channels: 1 },
  ],
  params: PARAMS,
  shared: true,
  channels: 'lift',
  create: () => new Compressor(),
}
