import { SILENT_BLOCK } from '../block'
import { type DspNode, LIVE_INPUTS, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type PortSpec, type ProcessContext } from '../types'
import { AUDIO_ROUTER_TYPE, Choice, GAIN_STEPS, MAX_ROUTING_FADE_MS, RAISED_COSINE, ROUTING_FADE_MS, ROUTING_PORTS, portId } from './routing'

const PARAMS: readonly ParamSpec[] = [
  // A stepped count: a set jumps, a ramp snaps each frame, a route rounds (ADR-0004 rule 6). Read at the block's end (`routing.ts`).
  { id: 'index', label: 'Output', min: 0, max: ROUTING_PORTS - 1, default: 0, step: 1, smoothMs: 0 },
  { id: 'fade', label: 'Fade', min: 0, max: MAX_ROUTING_FADE_MS, default: ROUTING_FADE_MS, unit: 'ms', smoothMs: 0 },
]

const INDEX = 0
const FADE = 1

const OUTPUTS: readonly PortSpec[] = Array.from({ length: ROUTING_PORTS }, (_, k) => ({ id: portId('out', k), label: `Out ${k}`, kind: 'audio', carries: 'audio' }))

/** Its input's bit: read while an output is written, which is always. */
const IN = 1
/** Every output and the input: what it reports while its choice has not held (the 50 ms rule). */
const ALL = IN | (((1 << ROUTING_PORTS) - 1) << LIVE_INPUTS)

/**
 * One input, eight outputs: the input on the output its index chooses, silence on the others, and a crossfade from one output to the next
 * when the index moves (ADR-0008 rule 11). It writes only the outputs its choice needs (`live`): the others are silent, a part that does
 * not run for their readers (ADR-0008 rule 8), which stop when their tail has passed. A move is taken one block late, so what the output
 * it goes to feeds has woken (reset where it keeps its input) and hears the fade from its first frame (`routing.ts`). An output it no
 * longer writes is cleared once.
 */
class AudioRouter implements DspNode {
  live = ALL
  private readonly choice: Choice
  /** A bit per output that holds what it wrote since it was last cleared. */
  private dirty = (1 << ROUTING_PORTS) - 1

  constructor(sampleRate: number) {
    this.choice = new Choice(sampleRate, ROUTING_PORTS)
  }

  reset(): void {
    this.choice.reset()
    this.live = ALL
    this.dirty = (1 << ROUTING_PORTS) - 1
  }

  process({ frames, midBlock }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const choice = this.choice
    choice.begin(values, INDEX, FADE)
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const outputs = io.outputs
    const current = choice.current
    const target = choice.target
    const from = outputs[current]?.[0]
    if (target < 0) {
      if (from !== undefined) for (let i = 0; i < frames; i++) from[i] = input[i] as number
    } else {
      const to = outputs[target]?.[0]
      const total = choice.total
      const scale = GAIN_STEPS / total
      let level = choice.level
      if (from !== undefined && to !== undefined) {
        for (let i = 0; i < frames; i++) {
          let gain = 1
          if (level < total) {
            level++
            const u = level * scale
            const j = u | 0
            const at = RAISED_COSINE[j] as number
            gain = at + ((RAISED_COSINE[j + 1] as number) - at) * (u - j)
          }
          const x = input[i] as number
          from[i] = x * (1 - gain)
          to[i] = x * gain
        }
      } else level = level + frames < total ? level + frames : total
      choice.level = level
    }
    // The outputs it does not write in this block: silence, cleared once.
    const written = target < 0 ? 1 << current : (1 << current) | (1 << target)
    const stale = this.dirty & ~written
    if (stale !== 0) {
      for (let o = 0; o < outputs.length && o < ROUTING_PORTS; o++) {
        if ((stale & (1 << o)) === 0) continue
        const views = outputs[o] as readonly Float32Array[]
        for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
      }
    }
    this.dirty = written
    choice.end(values, buffers, INDEX, frames, midBlock === true)
    this.live = IN | (choice.bits(ALL >> LIVE_INPUTS) << LIVE_INPUTS)
  }
}

export const audioRouterNode: NodeDefinition = {
  type: AUDIO_ROUTER_TYPE,
  label: 'Audio router',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: OUTPUTS,
  params: PARAMS,
  channels: 'lift',
  routing: true,
  create: (setup: NodeSetup) => new AudioRouter(setup.sampleRate),
}
