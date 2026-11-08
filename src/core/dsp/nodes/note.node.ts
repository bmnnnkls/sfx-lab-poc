import { ConstantBlock } from './fill-block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ProcessContextV2, VoiceState } from '../types'

/** What a Note node outside a voice reads (an insert graph, a shared stage): silent and ungated. */
const NO_VOICE: Readonly<VoiceState> = { frequency: 0, velocity: 0, gate: false, trigger: 0 }

/** Exposes the voice's current note as frequency / gate / velocity signals, and the track's pressure and wheel. */
class NoteSource implements DspNodeV2 {
  private lastTrigger = 0
  /** The frequency, velocity, pressure and bend outputs' constant blocks. */
  private readonly blocks = [new ConstantBlock(), new ConstantBlock(), new ConstantBlock(), new ConstantBlock()] as const

  reset(): void {
    this.lastTrigger = 0
  }

  process({ frames, voice = NO_VOICE }: ProcessContextV2, io: NodeIO): void {
    const outputs = io.outputs
    const gate = outputs[1]?.[0]
    const frequency = outputs[0]?.[0]
    const velocity = outputs[2]?.[0]
    const pressure = outputs[3]?.[0]
    const bend = outputs[4]?.[0]
    const blocks = this.blocks
    if (frequency) blocks[0].write(frequency, voice.frequency, frames)
    // 0 or 1: small integers, which `fill` does not box.
    gate?.fill(voice.gate ? 1 : 0, 0, frames)
    if (velocity) blocks[1].write(velocity, voice.velocity, frames)
    if (pressure) blocks[2].write(pressure, voice.pressure ?? 0, frames)
    if (bend) blocks[3].write(bend, voice.bend ?? 0, frames)

    // A note that steals a voice whose gate is still high would otherwise look like a continuation.
    // Dipping the gate for one sample gives envelopes and samplers the rising edge they trigger on.
    if (gate && voice.gate && voice.trigger !== this.lastTrigger) gate[0] = 0
    this.lastTrigger = voice.trigger
  }
}

export const noteNode: NodeDefinitionV2 = {
  type: 'note',
  label: 'Note',
  inputs: [],
  outputs: [
    { id: 'frequency', label: 'Freq', kind: 'audio', carries: 'value' },
    { id: 'gate', label: 'Gate', kind: 'audio', carries: 'gate' },
    { id: 'velocity', label: 'Vel', kind: 'audio', carries: 'unipolar' },
    // After the first three, so the outputs' order (which the node reads by index) stays the same for those.
    { id: 'pressure', label: 'Press', kind: 'audio', carries: 'unipolar' },
    { id: 'bend', label: 'Bend', kind: 'audio', carries: 'bipolar' },
  ],
  params: [],
  channels: 'mono',
  // One of the six sources (I1 plan, "The port"): it makes its signals from the voice, with no input.
  generator: true,
  create: () => new NoteSource(),
}
