import { ConstantBlock } from './fill-block'
import type { DspNode, NodeDefinition, NodeIO, ProcessContext, VoiceState } from '../types'
import {
  AGE,
  BEND,
  BEND_DONE,
  BEND_FROM,
  FREQUENCY,
  GATE,
  GLIDED,
  LANE,
  NOTE,
  NO_VOICE,
  OFFSET,
  OFFSET_DONE,
  OFFSET_FROM,
  PITCH,
  PITCH_DONE,
  PITCH_FROM,
  PRESSURE,
  PRESSURE_DONE,
  PRESSURE_FROM,
  RAMP_FRAMES,
  RANDOM,
  SLIDE,
  SLIDE_DONE,
  SLIDE_FROM,
  TRIGGER,
  VELOCITY,
  VELOCITY_DONE,
  VELOCITY_FROM,
} from '../voice-facts'

/** The outputs, by their place in the definition (ADR-0003: the pitch first, then the key and the other facts, the frequency last). */
const OUT_PITCH = 0
const OUT_NOTE = 1
const OUT_GATE = 2
const OUT_VELOCITY = 3
const OUT_PRESSURE = 4
const OUT_BEND = 5
const OUT_SLIDE = 6
const OUT_RANDOM = 7
const OUT_LANE = 8
const OUT_AGE = 9
const OUT_FREQUENCY = 10

/** The constant blocks, one per output that is a constant in a voice (the gate is filled with 0 or 1, the age written per frame). */
const BLOCK_PITCH = 0
const BLOCK_NOTE = 1
const BLOCK_VELOCITY = 2
const BLOCK_PRESSURE = 3
const BLOCK_BEND = 4
const BLOCK_SLIDE = 5
const BLOCK_RANDOM = 6
const BLOCK_LANE = 7
const BLOCK_FREQUENCY = 8
const BLOCKS = 9

/** `1 / RAMP_FRAMES`, a power of two, so `k · STEP` is `k / RAMP_FRAMES` exactly; a module local (an imported constant read in a loop boxes). */
const STEP = 1 / RAMP_FRAMES
const RAMP = RAMP_FRAMES

/**
 * One ramping fact (`voice-facts.ts`): a constant where its ramp is done (written through its `ConstantBlock`), else the frames of its
 * ramp from where it started to its target over `RAMP_FRAMES` frames, carried on from the frames played before this render (`done`),
 * the arrival frame the target itself and every frame after it too (decision 14 of I3b's plan; ADR-0004 "Rates and smoothing" rule 5:
 * an audio-rate parameter reads its source per frame, so a constant per render would step it at each edge). The indices and the array
 * are passed, not the values: a double passed to a call left out of line is boxed (ADR-0005 rule 1).
 */
const writeFact = (out: Float32Array, facts: Readonly<VoiceState>, target: number, start: number, played: number, frames: number, block: ConstantBlock): void => {
  const done = facts[played] as number
  const from = facts[start] as number
  const to = facts[target] as number
  if (done >= RAMP || from === to) {
    block.writeAt(out, facts, target, frames)
    return
  }
  const left = RAMP - done
  const ramped = frames < left ? frames : left
  const span = to - from
  for (let i = 0; i < ramped; i++) out[i] = from + span * ((done + i + 1) * STEP)
  if (ramped === left) out[ramped - 1] = to
  for (let i = ramped; i < frames; i++) out[i] = to
}

/**
 * The sounding pitch (`voice-facts.ts`): the glided key's ramp (`GLIDED`, the glide's line while it moves; I4a decision 15) plus the
 * offset's (`OFFSET`: the bend times the wheel's range plus the lane's detune, over `RAMP_FRAMES`), each frame. Both still: the target
 * (`PITCH`), as a constant. An offset at rest at 0: the glided key's ramp alone, which is the pitch's then. Values are read from the
 * array, never passed: a double passed to a call left out of line is boxed (ADR-0005 rule 1).
 */
const writePitch = (out: Float32Array, facts: Readonly<VoiceState>, frames: number, block: ConstantBlock): void => {
  const keyDone = facts[PITCH_DONE] as number
  const keyFrom = facts[PITCH_FROM] as number
  const keyTo = facts[GLIDED] as number
  const offsetDone = facts[OFFSET_DONE] as number
  const offsetFrom = facts[OFFSET_FROM] as number
  const offsetTo = facts[OFFSET] as number
  const keyStill = keyDone >= RAMP || keyFrom === keyTo
  const offsetStill = offsetDone >= RAMP || offsetFrom === offsetTo
  if (keyStill && offsetStill) {
    block.writeAt(out, facts, PITCH, frames)
    return
  }
  if (offsetStill && offsetTo === 0) {
    writeFact(out, facts, GLIDED, PITCH_FROM, PITCH_DONE, frames, block)
    return
  }
  const keySpan = keyTo - keyFrom
  const offsetSpan = offsetTo - offsetFrom
  for (let i = 0; i < frames; i++) {
    const k = keyDone + i + 1
    const key = keyStill || k >= RAMP ? keyTo : keyFrom + keySpan * (k * STEP)
    const o = offsetDone + i + 1
    const offset = offsetStill || o >= RAMP ? offsetTo : offsetFrom + offsetSpan * (o * STEP)
    out[i] = key + offset
  }
}

/** An output's one channel (the node is `mono`). */
const outputOf = (outputs: NodeIO['outputs'], port: number): Float32Array => (outputs[port] as readonly Float32Array[])[0] as Float32Array

/**
 * The voice's facts as signals (ADR-0007 rule 6): its pitch and key, its gate, velocity, the track's pressure, wheel and CC 74
 * (`slide`), the note's random value, the unison lane, its age and its frequency. Outside a voice every fact is 0.
 */
class NoteSource implements DspNode {
  /** The trigger count the gate last saw: a new one dips the gate for a frame. In an element: a field would box it. */
  private readonly seen = new Float64Array(1)
  /** One per output that is a constant in a voice (`BLOCK_PITCH` and the rest): `writeFact` and `ConstantBlock.writeAt` write through them. */
  private readonly blocks = Array.from({ length: BLOCKS }, () => new ConstantBlock())

  reset(): void {
    this.seen[0] = 0
  }

  process(context: ProcessContext, io: NodeIO): void {
    const frames = context.frames
    const voice = context.voice
    // One array either way, so every read below has one shape and nothing is boxed.
    const facts = voice !== undefined ? voice : NO_VOICE
    const { outputs, read } = io
    const blocks = this.blocks

    // Only what something reads (`NodeIO.read`): the voices' usual patch reads two or three of the eleven.
    if (read[OUT_PITCH] === 1) writePitch(outputOf(outputs, OUT_PITCH), facts, frames, blocks[BLOCK_PITCH] as ConstantBlock)
    if (read[OUT_NOTE] === 1) (blocks[BLOCK_NOTE] as ConstantBlock).writeAt(outputOf(outputs, OUT_NOTE), facts, NOTE, frames)
    if (read[OUT_VELOCITY] === 1) writeFact(outputOf(outputs, OUT_VELOCITY), facts, VELOCITY, VELOCITY_FROM, VELOCITY_DONE, frames, blocks[BLOCK_VELOCITY] as ConstantBlock)
    if (read[OUT_PRESSURE] === 1) writeFact(outputOf(outputs, OUT_PRESSURE), facts, PRESSURE, PRESSURE_FROM, PRESSURE_DONE, frames, blocks[BLOCK_PRESSURE] as ConstantBlock)
    if (read[OUT_BEND] === 1) writeFact(outputOf(outputs, OUT_BEND), facts, BEND, BEND_FROM, BEND_DONE, frames, blocks[BLOCK_BEND] as ConstantBlock)
    if (read[OUT_SLIDE] === 1) writeFact(outputOf(outputs, OUT_SLIDE), facts, SLIDE, SLIDE_FROM, SLIDE_DONE, frames, blocks[BLOCK_SLIDE] as ConstantBlock)
    if (read[OUT_RANDOM] === 1) (blocks[BLOCK_RANDOM] as ConstantBlock).writeAt(outputOf(outputs, OUT_RANDOM), facts, RANDOM, frames)
    if (read[OUT_LANE] === 1) (blocks[BLOCK_LANE] as ConstantBlock).writeAt(outputOf(outputs, OUT_LANE), facts, LANE, frames)
    if (read[OUT_AGE] === 1) {
      const age = outputOf(outputs, OUT_AGE)
      // Seconds since the note started, frame by frame from the render's first; outside a voice, 0 (a small integer, which `fill`
      // does not box).
      if (facts === NO_VOICE) age.fill(0, 0, frames)
      else {
        const first = facts[AGE] as number
        const step = 1 / context.sampleRate
        for (let i = 0; i < frames; i++) age[i] = first + step * i
      }
    }
    if (read[OUT_FREQUENCY] === 1) (blocks[BLOCK_FREQUENCY] as ConstantBlock).writeAt(outputOf(outputs, OUT_FREQUENCY), facts, FREQUENCY, frames)

    const seen = this.seen
    const trigger = facts[TRIGGER] as number
    if (read[OUT_GATE] === 1) {
      const gate = outputOf(outputs, OUT_GATE)
      const gateOn = (facts[GATE] as number) > 0
      // 0 or 1: small integers, which `fill` does not box.
      gate.fill(gateOn ? 1 : 0, 0, frames)
      // A note that steals a voice whose gate is still high would otherwise look like a continuation.
      // Dipping the gate for one sample gives envelopes and samplers the rising edge they trigger on.
      if (gateOn && trigger !== seen[0]) gate[0] = 0
    }
    // Seen whether the gate is read or not: a gate that gains a reader in an install dips only for a trigger that comes after it.
    seen[0] = trigger
  }
}

export const noteNode: NodeDefinition = {
  type: 'note',
  label: 'Note',
  inputs: [],
  outputs: [
    // Saved files address the outputs by id, so their order is free: the pitch first (ADR-0003), `frequency` last, for math.
    { id: 'pitch', label: 'Pitch', kind: 'audio', carries: 'pitch' },
    { id: 'note', label: 'Note', kind: 'audio', carries: 'pitch' },
    { id: 'gate', label: 'Gate', kind: 'audio', carries: 'gate' },
    { id: 'velocity', label: 'Vel', kind: 'audio', carries: 'unipolar' },
    { id: 'pressure', label: 'Press', kind: 'audio', carries: 'unipolar' },
    { id: 'bend', label: 'Bend', kind: 'audio', carries: 'bipolar' },
    { id: 'slide', label: 'Slide', kind: 'audio', carries: 'unipolar' },
    { id: 'random', label: 'Rand', kind: 'audio', carries: 'unipolar' },
    { id: 'lane', label: 'Lane', kind: 'audio', carries: 'bipolar' },
    { id: 'age', label: 'Age', kind: 'audio', carries: 'value' },
    { id: 'frequency', label: 'Freq', kind: 'audio', carries: 'value' },
  ],
  params: [],
  channels: 'mono',
  // One of the six sources (I1 plan, "The port"): it makes its signals from the voice, with no input.
  generator: true,
  create: () => new NoteSource(),
}
