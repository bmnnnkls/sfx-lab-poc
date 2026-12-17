import { SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { timeSyncParam } from './time-sync'
import { DelayTap, MAX_DELAY_SECONDS, delayDivisionParam, delaySecondsInto, delayTailSeconds, longestDelaySeconds } from './delay-timing'
import { flushTiny, scrubNonFinite } from './guard'
import { HeldParams, everyParam } from './held-params'
import { heldValue } from './tail'
import { unitsAtRate } from './build-units'

/** `MAX_DELAY_SECONDS` as this module's own constant, for the loop that reads it (an imported one is a load each time). */
const LONGEST = MAX_DELAY_SECONDS
/** Rule 4: a block that wrote a value under this into a line has the values it wrote under it set to 0 (`flushTiny`). */
const TINY = 1e-20

const PARAMS: readonly ParamSpec[] = [
  // In seconds, or in beats when Sync is `beat`; so no fixed unit is shown.
  { id: 'time', label: 'Time', min: 0.001, max: 2, default: 0.3 },
  { id: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.5 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.35 },
  { ...timeSyncParam, smoothMs: 0 },
  { ...delayDivisionParam, smoothMs: 0 },
]

const TIME = 0
const FEEDBACK = 1
const MIX = 2
const SYNC = 3
const DIVISION = 4

/** The longest the settings in `values` make it wait for an echo (a synced time at the slowest tempo): its gap, and a round of its tail. */
const timeOf = (values: Float64Array): number =>
  longestDelaySeconds(heldValue(values, PARAMS, TIME), heldValue(values, PARAMS, SYNC), heldValue(values, PARAMS, DIVISION))

/**
 * A delay whose echoes bounce between the channels: the input enters the left line, each line feeds the other, so a
 * single sound comes back left, right, left, right. The dry signal keeps its own channels.
 *
 * Node API v2 (ADR-0005): a `layout` node with two fixed channels in and out (the temporary form of v1's stereo ports until
 * I3a); the two lines are as long as the longest time (`MAX_DELAY_SECONDS`), allocated in `create`; the time is worked out
 * once per block, or per frame under a buffer on it, with Feedback and Mix read per frame, as in the mono delay. Its loop is the
 * two lines (no filter in it): rule 4's flush is the mono delay's, what a block wrote under 1e-20 set to 0 at its end when it wrote
 * such a value; after a frame that is not finite, the lines' samples that are not finite go back to 0.
 */
class PingPong implements DspNode {
  /** Every setting enters the loop or the read heads directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly left: Float32Array
  private readonly right: Float32Array
  private writeIndex = 0
  private readonly tap: DelayTap
  /** Where `delaySecondsInto` writes the time (a typed array: no double is boxed on the way back). */
  private readonly seconds = new Float64Array(1)

  constructor(sampleRate: number) {
    this.tap = new DelayTap(sampleRate)
    const length = Math.ceil(MAX_DELAY_SECONDS * sampleRate) + 2
    this.left = new Float32Array(length)
    this.right = new Float32Array(length)
  }

  reset(): void {
    this.held.reset()
    this.left.fill(0)
    this.right.fill(0)
    this.writeIndex = 0
    this.tap.reset()
  }

  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const { frames, sampleRate } = ctx
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const inputs = io.inputs[0]
    const inLeft = inputs?.[0] ?? SILENT_BLOCK
    const inRight = inputs?.[1] ?? inLeft
    const { held, left, right, tap } = this
    const current = held.current
    const size = left.length
    const varying = held.begin(params)
    const seconds = this.seconds
    delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
    let delaySamples = (seconds[0] as number) * sampleRate
    let feedback = current[FEEDBACK] as number
    let mix = current[MIX] as number
    let writeIndex = this.writeIndex
    /** NaN once an input frame or a sample read back was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0
    /** The smallest magnitude this block wrote into either line, for rule 4's flush (NaN after a frame that was not finite). */
    let smallest = 1
    // Under a buffer on the time: worked out per frame, the unsynced case written out with `delaySecondsInto`'s arithmetic
    // (the call per frame cost more than the rest of the frame's work); unbuffered, the time stays the block's.
    const timeMoves = varying !== 0 && (held.isBuffered(TIME) || held.isBuffered(SYNC) || held.isBuffered(DIVISION))

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        if (timeMoves) {
          if (Math.round(current[SYNC] as number) !== 1) delaySamples = Math.min(LONGEST, Math.min(2, Math.max(0.001, current[TIME] as number))) * sampleRate
          else {
            delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
            delaySamples = (seconds[0] as number) * sampleRate
          }
        }
        feedback = current[FEEDBACK] as number
        mix = current[MIX] as number
      }

      tap.prepare(delaySamples)
      const echoLeft = tap.read(left, writeIndex)
      const echoRight = tap.read(right, writeIndex)
      tap.advance()

      const dryLeft = inLeft[i] as number
      const dryRight = inRight[i] as number
      poison += dryLeft * 0 + dryRight * 0 + echoLeft * 0 + echoRight * 0
      const intoLeft = (dryLeft + dryRight) * 0.5 + echoRight * feedback
      const intoRight = echoLeft * feedback
      left[writeIndex] = intoLeft
      right[writeIndex] = intoRight
      smallest = Math.min(smallest, Math.abs(intoLeft), Math.abs(intoRight))
      writeIndex = (writeIndex + 1) % size

      outLeft[i] = dryLeft * (1 - mix) + echoLeft * mix
      outRight[i] = dryRight * (1 - mix) + echoRight * mix
    }
    // Rule 4: what this block wrote under 1e-20 to 0, when it wrote such a value; after a frame that wasn't finite, the samples of
    // the lines that aren't finite go back to 0 before they come round. In a block with a frame that wasn't finite `smallest` is
    // NaN and the flush is skipped (the scrub runs; a tiny value written earlier in that block is caught when the feedback writes
    // it again). An exact 0 written opens the gate too (0 < 1e-20): the pass then runs over the block and changes nothing.
    if (smallest < TINY) {
      flushTiny(left, this.writeIndex, frames)
      flushTiny(right, this.writeIndex, frames)
    }
    this.writeIndex = writeIndex
    if (poison !== poison) {
      scrubNonFinite(left)
      scrubNonFinite(right)
    }
  }
}

export const pingPongNode: NodeDefinition = {
  type: 'pingPong',
  label: 'Ping-pong delay',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  shared: true,
  channels: 'layout',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // Each echo crosses to the other line with the feedback's gain, so a round of the loop is one time at that gain.
  tailSeconds: (_setup: NodeSetup, values: Float64Array) => delayTailSeconds(timeOf(values), heldValue(values, PARAMS, FEEDBACK)),
  gapSeconds: (_setup: NodeSetup, values: Float64Array) => timeOf(values),
  // Its two lines hold `MAX_DELAY_SECONDS` each: twelve to eighteen light nodes' work to make at 48 kHz (the build harness).
  buildUnits: unitsAtRate(18),
  create: ({ sampleRate }) => new PingPong(sampleRate),
}
