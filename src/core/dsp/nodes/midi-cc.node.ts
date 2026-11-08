import { ConstantBlock } from './fill-block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'

export const MIDI_CC_TYPE = 'midiCC'

const CC: ParamSpec = {
  // CC 0 to 119: 120 to 127 are channel mode messages. 64 (the sustain pedal) is allowed but stays 0, since the pedal is
  // folded into notes.
  id: 'cc',
  label: 'CC',
  min: 0,
  max: 119,
  default: 1,
  step: 1,
  format: 'midiCC',
  socket: false,
  smoothMs: 0,
}

/**
 * The value of one MIDI CC on this instrument track, 0 to 1, constant over the block: the mod wheel, a breath controller,
 * a knob that no mapping takes. 0 outside an instrument's patch, where there is no track expression. The CC number is held
 * inside its range, and a value that is not a finite number keeps the last one.
 */
/** The CCs outside an instrument's patch, where there is no track expression: all 0, as many as `TrackExpression.cc` holds. */
const NO_CCS = new Float32Array(120)
/** The CC number's bounds, module-local (an imported constant or a field read in a ternary with a double is boxed). */
const CC_MIN = 0
const CC_MAX = 119

/** `clamp(value, CC.min, CC.max)` written out for a finite value (a tier that calls `Math.min`/`Math.max` boxes the result). */
const ccNumber = (value: number): number => (value <= CC_MIN ? CC_MIN : value >= CC_MAX ? CC_MAX : value)

class MidiCC implements DspNode {
  private cc = CC.default
  private readonly block = new ConstantBlock()

  reset(): void {
    this.cc = CC.default
  }

  process({ frames, expression }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const value = values[0] as number
    if (Number.isFinite(value)) this.cc = ccNumber(value)
    const out = io.outputs[0]?.[0]
    if (!out) return
    // The number is a whole one from 0 to 119, so the read is always an element (no `?.`/`??`, which would box it).
    const ccs = expression !== undefined ? expression.cc : NO_CCS
    const buffer = buffers[0]
    if (!buffer) {
      this.block.write(out, ccs[Math.round(this.cc)] as number, frames)
      return
    }
    // Under a curve the number may change from frame to frame.
    for (let i = 0; i < frames; i++) {
      const frame = buffer[i] as number
      if (Number.isFinite(frame)) this.cc = ccNumber(frame)
      out[i] = ccs[Math.round(this.cc)] as number
    }
  }
}

export const midiCCNode: NodeDefinition = {
  type: MIDI_CC_TYPE,
  label: 'MIDI CC',
  inputs: [],
  outputs: [{ id: 'value', label: 'Value', kind: 'audio', carries: 'unipolar', channels: 1 }],
  params: [CC],
  global: true,
  paramSockets: false,
  channels: 'mono',
  // One of the six sources (I1 plan, "The port"): it makes its signal from the track's expression, with no input.
  generator: true,
  create: () => new MidiCC(),
}
