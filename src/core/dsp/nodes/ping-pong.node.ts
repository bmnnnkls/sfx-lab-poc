import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { timeSyncParam } from './time-sync'
import { DelayTap, MAX_DELAY_SECONDS, delayDivisionParam, delaySecondsInto, delayTailSeconds, longestDelaySeconds } from './delay-timing'
import { scrubNonFinite } from './guard'
import { HeldParams } from './held-params'
import { heldValue } from './tail'

const PARAMS: readonly ParamSpecV2[] = [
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
 * once per block, or per frame under a parameter buffer, as in the mono delay.
 */
class PingPong implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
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

  process(ctx: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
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

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
        delaySamples = (seconds[0] as number) * sampleRate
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
      left[writeIndex] = (dryLeft + dryRight) * 0.5 + echoRight * feedback
      right[writeIndex] = echoLeft * feedback
      writeIndex = (writeIndex + 1) % size

      outLeft[i] = dryLeft * (1 - mix) + echoLeft * mix
      outRight[i] = dryRight * (1 - mix) + echoRight * mix
    }
    this.writeIndex = writeIndex
    // Rule 4: after a frame that wasn't finite, the samples of the lines that aren't finite go back to 0 before they come round.
    if (poison !== poison) {
      scrubNonFinite(left)
      scrubNonFinite(right)
    }
  }
}

export const pingPongNode: NodeDefinitionV2 = {
  type: 'pingPong',
  label: 'Ping-pong delay',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  shared: true,
  insertOnly: true,
  channels: 'layout',
  // Each echo crosses to the other line with the feedback's gain, so a round of the loop is one time at that gain.
  tailSeconds: (_setup: NodeSetup, values: Float64Array) => delayTailSeconds(timeOf(values), heldValue(values, PARAMS, FEEDBACK)),
  gapSeconds: (_setup: NodeSetup, values: Float64Array) => timeOf(values),
  create: ({ sampleRate }) => new PingPong(sampleRate),
}
