import { clamp } from '../../shared'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'

const MODES = ['toggle', 'momentary', 'trigger'] as const
const TRIGGER = 2

/** Wide bounds: the two values a switch outputs can be anything (a frequency, a gain, a note). */
const BOUND = 100000

const PARAMS: readonly ParamSpec[] = [
  // The state is the panel's to flip, so it has no socket of its own. A pulse is made from each press: every set that
  // takes it from below 0.5 to 0.5 or more, counted by the engine between blocks (the latch, ADR-0005), so a press and
  // its release between two blocks still pulse.
  { id: 'on', label: 'On', min: 0, max: 1, default: 0, step: 1, socket: false, latch: 'rise', smoothMs: 0 },
  // How the panel treats a press: a toggle stays where it is put, a momentary switch is on only while held, a trigger
  // (a push button) is held on the panel like a momentary one but outputs a short pulse, whatever the length of the press.
  { id: 'mode', label: 'Mode', min: 0, max: MODES.length - 1, default: 0, step: 1, options: MODES, smoothMs: 0 },
  { id: 'offValue', label: 'Off value', min: -BOUND, max: BOUND, default: 0, bindingsOnly: true },
  { id: 'onValue', label: 'On value', min: -BOUND, max: BOUND, default: 1, bindingsOnly: true },
  { id: 'pulse', label: 'Pulse', min: 0.001, max: 2, default: 0.05, unit: 's' },
]

const ON = 0
const MODE = 1
const OFF_VALUE = 2
const ON_VALUE = 3
const PULSE = 4

/**
 * A switch as a node: outputs its off value while it is off and its on value while it is on (0 and 1 until set). As a
 * trigger it outputs the on value for `pulse` seconds from each press and the off value otherwise. The pulse starts at
 * the block after the press, whatever the mode then (a press in another mode is remembered until the switch becomes a
 * trigger, as it always was), timed by the pulse the switch held at the end of the block before (the owner's call): the
 * default for a press stored at creation, the last frame of a wired or automated pulse, the value before a pulse set
 * after the press. Only a pulse set before the press, between the same two blocks, times it differently from v1, which
 * read the pulse at the moment of the press. A curve on `on` moves the state frame by frame and presses nothing.
 *
 * Parameters are held inside their ranges, as v1's storage held them, and a value that is not a finite number keeps the
 * last one. In block mode (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames: a pulse runs through all of
 * them, and the rendered frame is on while the pulse covers the last.
 */
class Switch implements DspNode {
  /** The held value of each parameter, by index. */
  private readonly current = Float64Array.from(PARAMS, (spec) => spec.default)
  private pulseLeft = 0

  constructor(private readonly sampleRate: number) {}

  reset(): void {
    for (let p = 0; p < PARAMS.length; p++) this.current[p] = (PARAMS[p] as ParamSpec).default
    this.pulseLeft = 0
  }

  private hold(p: number, value: number): void {
    const spec = PARAMS[p] as ParamSpec
    if (Number.isFinite(value)) this.current[p] = clamp(value, spec.min, spec.max)
  }

  process({ frames, hop }: ProcessContext, io: NodeIO, { values, buffers, latched }: ParamFrame): void {
    const current = this.current
    // A press since the last block: the pulse runs from this block's start, timed by the pulse held until now.
    if ((latched[ON] as number) > 0) this.pulseLeft = Math.max(1, Math.round((current[PULSE] as number) * this.sampleRate))
    for (let p = 0; p < PARAMS.length; p++) this.hold(p, values[p] as number)
    const out = io.outputs[0]?.[0]
    if (!out) return

    if (buffers[ON] || buffers[MODE] || buffers[OFF_VALUE] || buffers[ON_VALUE] || buffers[PULSE]) {
      this.processFrames(out, frames, buffers)
      return
    }
    const off = current[OFF_VALUE] as number
    const on = current[ON_VALUE] as number
    if (Math.round(current[MODE] as number) === TRIGGER) {
      if (hop > 1) {
        // Each rendered frame is the last of its `hop` (the executor hands block mode no buffer, so the mode holds).
        const high = Math.min(frames * hop, this.pulseLeft)
        for (let i = 0; i < frames; i++) out[i] = (i + 1) * hop <= high ? on : off
        this.pulseLeft -= high
        return
      }
      const high = Math.min(frames, this.pulseLeft)
      out.fill(on, 0, high)
      out.fill(off, high, frames)
      this.pulseLeft -= high
    } else {
      out.fill((current[ON] as number) >= 0.5 ? on : off, 0, frames)
    }
  }

  /** Frame by frame while a parameter has a buffer: each frame takes its values, then renders as a block of one would. */
  private processFrames(out: Float32Array, frames: number, buffers: ParamFrame['buffers']): void {
    const current = this.current
    for (let i = 0; i < frames; i++) {
      for (let p = 0; p < PARAMS.length; p++) {
        const buffer = buffers[p]
        if (buffer) this.hold(p, buffer[i] as number)
      }
      if (Math.round(current[MODE] as number) === TRIGGER) {
        const high = this.pulseLeft > 0
        out[i] = high ? (current[ON_VALUE] as number) : (current[OFF_VALUE] as number)
        if (high) this.pulseLeft--
      } else {
        out[i] = (current[ON] as number) >= 0.5 ? (current[ON_VALUE] as number) : (current[OFF_VALUE] as number)
      }
    }
  }
}

export const switchNode: NodeDefinition = {
  type: 'switch',
  label: 'Switch',
  inputs: [],
  // `value` whatever the range: the instance's meaning (unipolar for 0..1, bipolar for −1..1; ADR-0003) comes from its off and on values (`instanceMeaning`).
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  global: true,
  inNotes: true,
  panelKind: 'switch',
  channels: 'mono',
  blockMode: true,
  create: (setup: NodeSetup) => new Switch(setup.sampleRate),
}
