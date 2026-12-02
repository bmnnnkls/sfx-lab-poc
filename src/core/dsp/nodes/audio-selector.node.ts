import { SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, PortSpec, ProcessContext } from '../types'
import { AUDIO_SELECTOR_TYPE, Choice, GAIN_STEPS, MAX_ROUTING_FADE_MS, OUTPUT_BIT, RAISED_COSINE, ROUTING_FADE_MS, ROUTING_PORTS, portId } from './routing'

const PARAMS: readonly ParamSpec[] = [
  // A stepped count: a set jumps, a ramp snaps each frame, a route rounds (ADR-0004 rule 6). Read at the block's end (`routing.ts`).
  { id: 'index', label: 'Input', min: 0, max: ROUTING_PORTS - 1, default: 0, step: 1, smoothMs: 0 },
  { id: 'fade', label: 'Fade', min: 0, max: MAX_ROUTING_FADE_MS, default: ROUTING_FADE_MS, unit: 'ms', smoothMs: 0 },
]

const INDEX = 0
const FADE = 1

const INPUTS: readonly PortSpec[] = Array.from({ length: ROUTING_PORTS }, (_, k) => ({ id: portId('in', k), label: `In ${k}`, kind: 'audio', carries: 'audio' }))

/** Its output's bit: always written. */
const OUT = OUTPUT_BIT(0)
/** Every input and the output: what it reports while its choice has not held (the 50 ms rule). */
const ALL = ((1 << ROUTING_PORTS) - 1) | OUT

/**
 * Eight inputs, one output: the input its index chooses, and a crossfade from one to the next when the index moves (ADR-0008 rule 11).
 * It reads only the inputs its choice needs (`live`): the branches that feed only the others go dormant. A move is taken one block late,
 * so the input it goes to has been woken and runs from the fade's first frame (`routing.ts`).
 */
class AudioSelector implements DspNode {
  live = ALL
  private readonly choice: Choice

  constructor(sampleRate: number) {
    this.choice = new Choice(sampleRate, ROUTING_PORTS)
  }

  reset(): void {
    this.choice.reset()
    this.live = ALL
  }

  process({ frames, midBlock }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const choice = this.choice
    choice.begin(values, INDEX, FADE)
    const out = io.outputs[0]?.[0]
    if (out !== undefined) {
      const from = io.inputs[choice.current]?.[0] ?? SILENT_BLOCK
      if (choice.target < 0) {
        for (let i = 0; i < frames; i++) out[i] = from[i] as number
      } else {
        const to = io.inputs[choice.target]?.[0] ?? SILENT_BLOCK
        const total = choice.total
        const scale = GAIN_STEPS / total
        let level = choice.level
        for (let i = 0; i < frames; i++) {
          let gain = 1
          if (level < total) {
            level++
            const u = level * scale
            const j = u | 0
            const at = RAISED_COSINE[j] as number
            gain = at + ((RAISED_COSINE[j + 1] as number) - at) * (u - j)
          }
          out[i] = (from[i] as number) * (1 - gain) + (to[i] as number) * gain
        }
        choice.level = level
      }
    } else if (choice.target >= 0) choice.level = choice.level + frames < choice.total ? choice.level + frames : choice.total
    choice.end(values, buffers, INDEX, frames, midBlock === true)
    this.live = choice.bits(ALL) | OUT
  }
}

export const audioSelectorNode: NodeDefinition = {
  type: AUDIO_SELECTOR_TYPE,
  label: 'Audio selector',
  inputs: INPUTS,
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  routing: true,
  create: (setup: NodeSetup) => new AudioSelector(setup.sampleRate),
}
