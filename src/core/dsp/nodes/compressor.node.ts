import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { FOLLOW_MODES } from './analysis/follower'
import { FLOOR_DB } from './analysis/level.node'
import { HeldParams } from './held-params'
import { fixedUnits } from './build-units'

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
/**
 * The follower's state at or under this is let go of (`atRest`): `QUIET` squared, so a level at `QUIET` in either detector (a power in
 * `rms`), which reads the floor, as no state at all does, and stays under it if the detector changes. Lower than where the last setting
 * stops turning down (−72 dB), since the state also moves the first frames of the attack of the next sound: what is left here moves its
 * reduction by under 5e-6 dB (a hard knee at −60 dB, `rms`).
 */
const LET_GO = QUIET * QUIET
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
 * `Sidechain` (another track's sound, to duck under it), or the sound itself when it is unwired. It is linked: one detector
 * hears every channel at once, and the same gain goes to every channel, so the stereo image never wanders. Runs once on the
 * mix of all voices.
 *
 * Node API v2 (ADR-0005): a `layout` node (ADR-0006 rule 2 names a compressor with a linked detector) whose `in`, `sidechain`
 * and `out` take what reaches it, and whose `gr` is one channel. The detector's one number per frame is the largest magnitude
 * across the channels of `in` (or of `sidechain` when wired; decision 8 of the I3a plan), a channel that is not a finite
 * number counting as silence, which then goes through the peak or RMS follower: one channel gives what the node gave before
 * it was linked, bit for bit, and anti-phase or hard-panned sound is read at its full level (an average of the channels
 * would cancel the one and read the other 6 dB low). A block goes through in three passes: the detector's magnitudes, the
 * follower and the gain per frame, then the gain on every channel. The attack and release coefficients are worked out when
 * their time or the rate differs (rule 3); under a parameter buffer Attack and Release are sampled once per stretch of 16
 * frames, at its last frame (an `exp` each, at most every 16 frames, rule 3; I1 worked them out every frame), and every other
 * setting, which enters the gain directly, is read per frame. Silent input gives silent output, so there is no tail; the
 * gain it holds recovers over the release on its own, so it runs on in silence until it has let go (`atRest`).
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
  /** Per frame of a block: the detector's largest magnitude across its channels, then the gain and the mix every channel takes. */
  private readonly peaks = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly gains = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly mixes = new Float64Array(MAX_BLOCK_FRAMES)

  reset(): void {
    this.held.reset()
    this.state = 0
    this.seenRate = Number.NaN
  }

  atRest(): boolean {
    return this.state <= LET_GO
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
    if (!outputs || outputs.length === 0) return
    const gr = io.outputs[1]?.[0]
    const inputs = io.inputs[0]
    const { peaks, gains, mixes } = this
    // The detector: the sidechain when wired, else the input, else silence. Its magnitude per frame is the largest of its
    // channels', a channel's frame that is not a finite number counting as 0 (the follower's guard, as before it was linked).
    const detect = io.inputs[1] ?? inputs
    if (detect && detect.length > 0) {
      const first = detect[0] as Float32Array
      for (let i = 0; i < frames; i++) {
        const magnitude = Math.abs(first[i] as number)
        peaks[i] = magnitude < Infinity ? magnitude : 0
      }
      for (let c = 1; c < detect.length; c++) {
        const channel = detect[c] as Float32Array
        for (let i = 0; i < frames; i++) {
          const magnitude = Math.abs(channel[i] as number)
          if (magnitude > (peaks[i] as number) && magnitude < Infinity) peaks[i] = magnitude
        }
      }
    } else peaks.fill(0, 0, frames)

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
      const peak = peaks[i] as number
      // `Follower.next`, `toDecibels` and `reductionDb` written out, with their arithmetic: calls with doubles that aren't
      // inlined box them.
      const sample = rms ? peak * peak : peak
      state += (sample > state ? attack : release) * (sample - state)
      if (!(state < Infinity) || state < NEGLIGIBLE) state = 0
      const followed = rms ? Math.sqrt(state) : state
      const level = followed > QUIET ? Math.max(FLOOR, 20 * Math.log10(followed)) : FLOOR
      const over = level - threshold
      const reduction = over <= -knee / 2 ? 0 : over >= knee / 2 ? slope * over : (slope * (over + knee / 2) ** 2) / (2 * knee)
      gains[i] = 10 ** ((makeup - reduction) / 20)
      mixes[i] = mix
      if (gr) gr[i] = reduction
    }
    this.state = state

    // The same gain on every channel; a channel the input doesn't have hears its first (a mono input heard in every channel), and
    // an unwired input is silence.
    for (let c = 0; c < outputs.length; c++) {
      const out = outputs[c] as Float32Array
      const dry = inputs ? ((inputs[c] ?? inputs[0]) as Float32Array) : SILENT_BLOCK
      for (let i = 0; i < frames; i++) {
        const x = dry[i] as number
        const m = mixes[i] as number
        out[i] = (x * (gains[i] as number)) * m + x * (1 - m)
      }
    }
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
    // One signal however many channels the sound has (v1's `kind: 'control'`): the registry names it in `controlPorts`.
    { id: 'gr', label: 'GR', kind: 'audio', carries: 'value', channels: 1 },
  ],
  params: PARAMS,
  shared: true,
  channels: 'layout',
  // Its main path passes while it is bypassed; the sidechain and `gr` are not paired (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  create: () => new Compressor(),
}
