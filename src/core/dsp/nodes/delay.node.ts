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
  { id: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.4 },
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
 * Feedback delay line with linear-interpolated reads and a dry/wet mix.
 *
 * Node API v2 (ADR-0005): the line is as long as the longest time (`MAX_DELAY_SECONDS`, fixed, so there is no structural
 * parameter), allocated in `create`; the time is worked out once per block from the settings and the tempo, or per frame
 * under a parameter buffer, and the two read heads crossfade to a new time as before (`DelayTap`).
 */
class Delay implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private readonly line: Float32Array
  private writeIndex = 0
  private readonly tap: DelayTap
  /** Where `delaySecondsInto` writes the time (a typed array: no double is boxed on the way back). */
  private readonly seconds = new Float64Array(1)

  constructor(sampleRate: number) {
    this.tap = new DelayTap(sampleRate)
    this.line = new Float32Array(Math.ceil(MAX_DELAY_SECONDS * sampleRate) + 2)
  }

  reset(): void {
    this.held.reset()
    this.line.fill(0)
    this.writeIndex = 0
    this.tap.reset()
  }

  process(ctx: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const { frames, sampleRate } = ctx
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const { held, line, tap } = this
    const current = held.current
    const size = line.length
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
      const delayed = tap.read(line, writeIndex)
      tap.advance()

      const x = input[i] as number
      poison += x * 0 + delayed * 0
      line[writeIndex] = x + delayed * feedback
      writeIndex = (writeIndex + 1) % size
      out[i] = x * (1 - mix) + delayed * mix
    }
    this.writeIndex = writeIndex
    // Rule 4: after a frame that wasn't finite, the samples of the line that aren't finite go back to 0 before they come round.
    if (poison !== poison) scrubNonFinite(line)
  }
}

export const delayNode: NodeDefinitionV2 = {
  type: 'delay',
  label: 'Delay',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  shared: true,
  channels: 'lift',
  tailSeconds: (_setup: NodeSetup, values: Float64Array) => delayTailSeconds(timeOf(values), heldValue(values, PARAMS, FEEDBACK)),
  gapSeconds: (_setup: NodeSetup, values: Float64Array) => timeOf(values),
  create: ({ sampleRate }) => new Delay(sampleRate),
}
