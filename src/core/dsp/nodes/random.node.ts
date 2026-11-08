import { SILENT_BLOCK } from '../block'
import { SeededRng, voiceSeed, voicesDiffer, voicesParam } from '../random'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

const BOUND = 100000

const PARAMS: readonly ParamSpecV2[] = [
  // Wide bounds, no real knob range: bindings only (ADR-0004), as the Switch's off and on values.
  { id: 'min', label: 'Min', min: -BOUND, max: BOUND, default: 0, bindingsOnly: true },
  { id: 'max', label: 'Max', min: -BOUND, max: BOUND, default: 1, bindingsOnly: true },
  // Snap the roll to multiples of this (0: any value), counted from the lowest end.
  { id: 'step', label: 'Step', min: 0, max: BOUND, default: 0, bindingsOnly: true },
  // Every set starts the sequence again, the same seed included (the latch, ADR-0005), as v1's `setParam` did.
  { id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, step: 1, socket: false, latch: 'set', smoothMs: 0 },
  // Only means something where the node runs once per voice (a Roll wired from a note); a global Random is one copy.
  { ...voicesParam(0), latch: 'set', smoothMs: 0 },
]

const MIN = 0
const MAX = 1
const STEP = 2
const SEED = 3
const VOICES = 4

/** A random value between `min` and `max` (either way round), on the step when there is one. Never NaN. */
export const rollBetween = (unit: number, min: number, max: number, step: number): number => {
  const a = Number.isFinite(min) ? min : 0
  const b = Number.isFinite(max) ? max : 0
  const low = Math.min(a, b)
  const high = Math.max(a, b)
  const raw = low + (Number.isFinite(unit) ? unit : 0) * (high - low)
  const snapped = step > 0 ? low + Math.round((raw - low) / step) * step : raw
  const result = Math.min(high, snapped)
  return Number.isFinite(result) ? result : low
}

/**
 * A random value that stays until it is asked for another: each rise of `Roll` through 0.5 draws a new one between Min and
 * Max. Wire a push button (a Switch in trigger mode), a clock, a note's gate or an LFO into `Roll`. It starts with a value
 * already drawn, from its seed, so the same seed gives the same first value and the same sequence of rolls.
 *
 * The first value is drawn at the first block after the node is made or reset, from the seed and voices it then holds,
 * and again at the start of every block that follows a set of either (`ParamFrame.latched`), as v1 drew it at the call
 * after each `setParam`. A curve on either draws nothing (ADR-0005). Parameters are held inside their ranges, and a value
 * that is not a finite number keeps the last one.
 */
class RandomValue implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)
  private readonly rng = new SeededRng(1)
  /**
   * The roll as a position between Min and Max (0 to 1), so turning Min, Max or Step moves the value without a new roll. In
   * a typed array, drawn into with `SeededRng.nextInto`: a roll comes now and then, and a draw returned from a call V8
   * leaves un-inlined boxes, and makes the loop carry the position boxed (rule 1).
   */
  private readonly unit = new Float64Array(1)
  private started = false
  private high = false

  constructor(private readonly salt: number) {}

  reset(): void {
    this.held.reset()
    this.started = false
    this.high = false
  }

  process({ frames }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const { held, rng } = this
    const current = held.current
    const varying = held.begin(params)
    const { latched } = params
    if ((latched[SEED] as number) > 0 || (latched[VOICES] as number) > 0) this.started = false
    const out = io.outputs[0]?.[0]
    if (!out) return
    if (!this.started) {
      rng.reseed(voiceSeed(current[SEED] as number, this.salt, voicesDiffer(current[VOICES] as number)))
      rng.nextInto(this.unit, 0)
      this.started = true
    }
    // An unconnected Roll is silence, read through a block of it (a value past its end compares as 0 does).
    const roll = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const unitState = this.unit
    let unit = unitState[0] as number
    let high = this.high
    // Worked out again only on a roll or under a buffer: one call site, so the call is inlined and its double never boxed.
    let value = 0
    let stale = true
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        stale = true
      }
      const now = (roll[i] as number) > 0.5
      if (now && !high) {
        rng.nextInto(unitState, 0)
        unit = unitState[0] as number
        stale = true
      }
      high = now
      if (stale) {
        value = rollBetween(unit, current[MIN] as number, current[MAX] as number, current[STEP] as number)
        stale = false
      }
      out[i] = value
    }
    this.high = high
  }
}

export const randomNode: NodeDefinitionV2 = {
  type: 'random',
  label: 'Random',
  inputs: [{ id: 'roll', label: 'Roll', kind: 'audio', carries: 'trigger' }],
  // A v1 `kind: 'control'` port: one signal in a lifted node (the registry names it in the shim's `controlPorts`).
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  global: true,
  channels: 'mono',
  blockMode: true,
  // Makes its signal with nothing wired in (ADR-0005: it free-runs, or holds its value): it never sleeps (ADR-0008).
  generator: true,
  create: (setup: NodeSetup) => new RandomValue(setup.voiceSalt),
}
