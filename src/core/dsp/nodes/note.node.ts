import { ConstantBlock } from './fill-block'
import type { DspNode, NodeDefinition, NodeIO, ProcessContext, VoiceState } from '../types'

/** What a Note node outside a voice reads (an insert graph, a shared stage): silent and ungated. */
const NO_VOICE: Readonly<VoiceState> = { frequency: 0, velocity: 0, gate: false, trigger: 0, pressure: 0, bend: 0 }

/** Exposes the voice's current note as frequency / gate / velocity signals, and the track's pressure and wheel. */
class NoteSource implements DspNode {
  private lastTrigger = 0
  /** The frequency, velocity, pressure and bend outputs' constant blocks. */
  private readonly blocks = [new ConstantBlock(), new ConstantBlock(), new ConstantBlock(), new ConstantBlock()] as const
  /** The voice's frequency, velocity, pressure and bend, handed to the blocks in place (`ConstantBlock.writeAt`). */
  private readonly values = new Float64Array(4)

  reset(): void {
    this.lastTrigger = 0
  }

  process({ frames, voice = NO_VOICE }: ProcessContext, io: NodeIO): void {
    const outputs = io.outputs
    const gate = outputs[1]?.[0]
    const frequency = outputs[0]?.[0]
    const velocity = outputs[2]?.[0]
    const pressure = outputs[3]?.[0]
    const bend = outputs[4]?.[0]
    const blocks = this.blocks
    const values = this.values
    // Outside a voice, the zeros of `NO_VOICE` written as such; any other voice state (a test's, a tool's) is read field by field.
    if (voice === NO_VOICE) values.fill(0)
    else {
      values[0] = voice.frequency
      values[1] = voice.velocity
      // Each in a branch of its own, not `??`: a number that is either a field or 0 is boxed.
      const voicePressure = voice.pressure
      if (voicePressure !== undefined) values[2] = voicePressure
      else values[2] = 0
      const voiceBend = voice.bend
      if (voiceBend !== undefined) values[3] = voiceBend
      else values[3] = 0
    }
    if (frequency) blocks[0].writeAt(frequency, values, 0, frames)
    // 0 or 1: small integers, which `fill` does not box.
    gate?.fill(voice.gate ? 1 : 0, 0, frames)
    if (velocity) blocks[1].writeAt(velocity, values, 1, frames)
    if (pressure) blocks[2].writeAt(pressure, values, 2, frames)
    if (bend) blocks[3].writeAt(bend, values, 3, frames)

    // A note that steals a voice whose gate is still high would otherwise look like a continuation.
    // Dipping the gate for one sample gives envelopes and samplers the rising edge they trigger on.
    if (gate && voice.gate && voice.trigger !== this.lastTrigger) gate[0] = 0
    this.lastTrigger = voice.trigger
  }
}

export const noteNode: NodeDefinition = {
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
