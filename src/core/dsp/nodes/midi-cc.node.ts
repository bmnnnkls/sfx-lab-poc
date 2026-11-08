import { clamp } from '../../shared'
import { ConstantBlock } from './fill-block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'

export const MIDI_CC_TYPE = 'midiCC'

const CC: ParamSpecV2 = {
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
class MidiCC implements DspNodeV2 {
  private cc = CC.default
  private readonly block = new ConstantBlock()

  reset(): void {
    this.cc = CC.default
  }

  process({ frames, expression }: ProcessContextV2, io: NodeIO, { values, buffers }: ParamFrame): void {
    const value = values[0] as number
    if (Number.isFinite(value)) this.cc = clamp(value, CC.min, CC.max)
    const out = io.outputs[0]?.[0]
    if (!out) return
    const buffer = buffers[0]
    if (!buffer) {
      this.block.write(out, expression?.cc[Math.round(this.cc)] ?? 0, frames)
      return
    }
    // Under a curve the number may change from frame to frame.
    for (let i = 0; i < frames; i++) {
      const frame = buffer[i] as number
      if (Number.isFinite(frame)) this.cc = clamp(frame, CC.min, CC.max)
      out[i] = expression?.cc[Math.round(this.cc)] ?? 0
    }
  }
}

export const midiCCNode: NodeDefinitionV2 = {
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
