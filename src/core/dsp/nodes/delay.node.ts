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
/** Rule 4: a block that wrote a value under this into the line has the values it wrote under it set to 0 (`flushTiny`). */
const TINY = 1e-20

const PARAMS: readonly ParamSpec[] = [
  // In seconds, or in beats when Sync is `beat`; so no fixed unit is shown.
  { id: 'time', label: 'Time', min: 0.001, max: 2, default: 0.3 },
  { id: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.4 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.35 },
  { ...timeSyncParam, smoothMs: 0 },
  { ...delayDivisionParam, smoothMs: 0 },
  // How far each channel's time is from the one before it, a tenth of the time at 1 (ADR-0006 rule 2; decision 2 of the I3a plan).
  { id: 'spread', label: 'Spread', min: 0, max: 1, default: 0, step: 0.01 },
]

const TIME = 0
const FEEDBACK = 1
const MIX = 2
const SYNC = 3
const DIVISION = 4
const SPREAD = 5

/** How much later each channel's echo is than the channel's before it at Spread 1, as a fraction of the time (`time · (1 + k · spread · 0.1)`). */
const SPREAD_STEP = 0.1

/**
 * The longest the settings in `values` make channel `channel` wait for an echo (a synced time at the slowest tempo): its gap,
 * and a round of its tail. Each instance declares its own channel's, so a lifted node's longest is its widest channel's.
 */
const timeOf = (values: Float64Array, channel: number): number =>
  Math.min(
    LONGEST,
    longestDelaySeconds(heldValue(values, PARAMS, TIME), heldValue(values, PARAMS, SYNC), heldValue(values, PARAMS, DIVISION)) *
      (1 + channel * heldValue(values, PARAMS, SPREAD) * SPREAD_STEP),
  )

/**
 * Feedback delay line with linear-interpolated reads and a dry/wet mix.
 *
 * Node API v2 (ADR-0005): the line is as long as the longest time (`MAX_DELAY_SECONDS`, fixed, so there is no structural
 * parameter), allocated in `create`; the time is worked out once per block from the settings and the tempo, or per frame
 * under a buffer on Time, Sync, Division or Spread (a clamp, and a table lookup when synced: nothing costly), with Feedback and
 * Mix read per frame; the two read heads crossfade to a new time as before (`DelayTap`), taking one only when their 20 ms fade
 * is done, so a time that keeps moving keeps them fading (two reads a frame instead of one). Lifted (ADR-0006 rule 2): one
 * instance per channel, and channel k's time is `time · (1 + k · spread · 0.1)` (`NodeSetup.channel`), capped at the line's
 * length; channel 0 keeps the time, and at Spread 0 every channel does, bit for bit as before Spread existed. The loop is
 * the line itself (no filter in it), so rule 4's flush is on what is written into it: a block that wrote a value under 1e-20 has
 * every such value it wrote set to 0 at its end (`flushTiny`), so a fading echo ends in 0, not in a float's smallest values (where a
 * feedback of 0.95 would hold it for good). A time under a block reads such a value once before the flush, less than 1e-20 of
 * difference. After a frame that is not finite, the line's samples that are not finite go back to 0 (`scrubNonFinite`).
 */
class Delay implements DspNode {
  /** Every setting enters the loop or the read heads directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly line: Float32Array
  private writeIndex = 0
  private readonly tap: DelayTap
  /** Where `delaySecondsInto` writes the time (a typed array: no double is boxed on the way back). */
  private readonly seconds = new Float64Array(1)
  /** This instance's channel in a lifted node (`NodeSetup.channel`): its time is `time · (1 + channel · spread · 0.1)`. */
  private readonly channel: number

  constructor(sampleRate: number, channel: number) {
    this.channel = channel
    this.tap = new DelayTap(sampleRate)
    this.line = new Float32Array(Math.ceil(MAX_DELAY_SECONDS * sampleRate) + 2)
  }

  reset(): void {
    this.held.reset()
    this.line.fill(0)
    this.writeIndex = 0
    this.tap.reset()
  }

  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const { frames, sampleRate } = ctx
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held, line, tap } = this
    const current = held.current
    const size = line.length
    if (held.begin(params) !== 0) {
      this.processFrames(ctx, input, out)
      return
    }
    const seconds = this.seconds
    delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
    const spread = 1 + this.channel * (current[SPREAD] as number) * SPREAD_STEP
    const delaySamples = Math.min(LONGEST, (seconds[0] as number) * spread) * sampleRate
    const feedback = current[FEEDBACK] as number
    const mix = current[MIX] as number
    let writeIndex = this.writeIndex
    /** NaN once an input frame or a sample read back was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0
    /** The smallest magnitude this block wrote into the line, for rule 4's flush (NaN after a frame that was not finite). */
    let smallest = 1
    for (let i = 0; i < frames; i++) {
      tap.prepare(delaySamples)
      const delayed = tap.read(line, writeIndex)
      tap.advance()

      const x = input[i] as number
      poison += x * 0 + delayed * 0
      const y = x + delayed * feedback
      line[writeIndex] = y
      smallest = Math.min(smallest, Math.abs(y))
      writeIndex = (writeIndex + 1) % size
      out[i] = x * (1 - mix) + delayed * mix
    }
    // Rule 4: what this block wrote under 1e-20 to 0, when it wrote such a value; after a frame that wasn't finite, the samples of
    // the line that aren't finite go back to 0 before they come round. In a block with a frame that wasn't finite `smallest` is NaN
    // and the flush is skipped (the scrub runs; a tiny value written earlier in that block is caught when the feedback writes it
    // again). An exact 0 written opens the gate too (0 < 1e-20): the pass then runs over the block and changes nothing.
    if (smallest < TINY) flushTiny(line, this.writeIndex, frames)
    this.writeIndex = writeIndex
    if (poison !== poison) scrubNonFinite(line)
  }

  /**
   * A block under a parameter buffer, in a method of its own so that each of the two loops has a function to itself (the
   * read heads' code is inlined into both). Every setting per frame; the time only when Time, Sync or Division is under a
   * buffer, the unsynced case written out with `delaySecondsInto`'s arithmetic (the call per frame cost more than the rest of
   * the frame's work).
   */
  private processFrames(ctx: ProcessContext, input: Float32Array, out: Float32Array): void {
    const { frames, sampleRate } = ctx
    const { held, line, tap } = this
    const current = held.current
    const size = line.length
    const seconds = this.seconds
    const channel = this.channel
    delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
    let delaySamples = Math.min(LONGEST, (seconds[0] as number) * (1 + channel * (current[SPREAD] as number) * SPREAD_STEP)) * sampleRate
    let feedback = current[FEEDBACK] as number
    let mix = current[MIX] as number
    let writeIndex = this.writeIndex
    let poison = 0
    /** The smallest magnitude this block wrote into the line, for rule 4's flush (NaN after a frame that was not finite). */
    let smallest = 1
    const timeMoves = held.isBuffered(TIME) || held.isBuffered(SYNC) || held.isBuffered(DIVISION) || held.isBuffered(SPREAD)
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      if (timeMoves) {
        const spread = 1 + channel * (current[SPREAD] as number) * SPREAD_STEP
        if (Math.round(current[SYNC] as number) !== 1) delaySamples = Math.min(LONGEST, Math.min(2, Math.max(0.001, current[TIME] as number)) * spread) * sampleRate
        else {
          delaySecondsInto(seconds, 0, current, TIME, SYNC, DIVISION, ctx)
          delaySamples = Math.min(LONGEST, (seconds[0] as number) * spread) * sampleRate
        }
      }
      feedback = current[FEEDBACK] as number
      mix = current[MIX] as number

      tap.prepare(delaySamples)
      const delayed = tap.read(line, writeIndex)
      tap.advance()

      const x = input[i] as number
      poison += x * 0 + delayed * 0
      const y = x + delayed * feedback
      line[writeIndex] = y
      smallest = Math.min(smallest, Math.abs(y))
      writeIndex = (writeIndex + 1) % size
      out[i] = x * (1 - mix) + delayed * mix
    }
    if (smallest < TINY) flushTiny(line, this.writeIndex, frames)
    this.writeIndex = writeIndex
    if (poison !== poison) scrubNonFinite(line)
  }
}

export const delayNode: NodeDefinition = {
  type: 'delay',
  label: 'Delay',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  shared: true,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  tailSeconds: ({ channel }: NodeSetup, values: Float64Array) => delayTailSeconds(timeOf(values, channel), heldValue(values, PARAMS, FEEDBACK)),
  gapSeconds: ({ channel }: NodeSetup, values: Float64Array) => timeOf(values, channel),
  // Its line holds `MAX_DELAY_SECONDS`: six to nine light nodes' work to make at 48 kHz (the build harness).
  buildUnits: unitsAtRate(9),
  create: ({ sampleRate, channel }) => new Delay(sampleRate, channel),
}
