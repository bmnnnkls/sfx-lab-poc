import { SILENT_BLOCK } from '../block'
import { type DspNode, LIVE_INPUTS, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type ProcessContext } from '../types'
import { AUDIO_SWITCH_TYPE, Choice, GAIN_STEPS, MAX_ROUTING_FADE_MS, RAISED_COSINE, ROUTING_FADE_MS } from './routing'

const PARAMS: readonly ParamSpec[] = [
  // A boolean: read at the block's end, never ramped (`routing.ts`); a wire at 0.5 or above is on.
  { id: 'on', label: 'On', min: 0, max: 1, default: 1, step: 1, smoothMs: 0 },
  { id: 'fade', label: 'Fade', min: 0, max: MAX_ROUTING_FADE_MS, default: ROUTING_FADE_MS, unit: 'ms', smoothMs: 0 },
]

const ON = 0
const FADE = 1

/** Its input and its output, read and written while it is on (or the 50 ms rule holds them). */
const BOTH = 1 | (1 << LIVE_INPUTS)
/** The choices, a bit each: off (0), on (1). */
const OFF_BIT = 1
const ON_BIT = 2

/**
 * One input, one output, on or off with a fade (ADR-0008 rule 11, I4b decision 10: it switches a wire's path, beside `active`). Off, it
 * reads nothing and writes nothing (`live` 0): what feeds only it goes dormant, and its output is silent, a part that does not run for
 * its readers (ADR-0008 rule 8). Switched on, it reports both from that block and fades in from the next, so what feeds it runs from the
 * fade's first frame (`routing.ts`). Its output is cleared once when it goes off.
 */
class AudioSwitch implements DspNode {
  live = BOTH
  private readonly choice: Choice
  /** Its output holds what it wrote since it was last cleared. */
  private dirty = true

  constructor(sampleRate: number) {
    this.choice = new Choice(sampleRate, 2)
  }

  reset(): void {
    this.choice.reset()
    this.live = BOTH
    this.dirty = true
  }

  process({ frames, midBlock }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const choice = this.choice
    choice.begin(values, ON, FADE)
    const out = io.outputs[0]?.[0]
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const target = choice.target
    if (target < 0) {
      if (choice.current === 1) {
        if (out !== undefined) for (let i = 0; i < frames; i++) out[i] = input[i] as number
        this.dirty = true
      } else if (this.dirty) {
        if (out !== undefined) out.fill(0)
        this.dirty = false
      }
    } else {
      // Up to on (`target` 1), or down to off.
      const up = target === 1
      const total = choice.total
      const scale = GAIN_STEPS / total
      let level = choice.level
      if (out !== undefined) {
        for (let i = 0; i < frames; i++) {
          let gain = 1
          if (level < total) {
            level++
            const u = level * scale
            const j = u | 0
            const at = RAISED_COSINE[j] as number
            gain = at + ((RAISED_COSINE[j + 1] as number) - at) * (u - j)
          }
          out[i] = (input[i] as number) * (up ? gain : 1 - gain)
        }
      } else level = level + frames < total ? level + frames : total
      choice.level = level
      this.dirty = true
    }
    choice.end(values, buffers, ON, frames, midBlock === true)
    this.live = (choice.bits(OFF_BIT | ON_BIT) & ON_BIT) !== 0 ? BOTH : 0
  }
}

export const audioSwitchNode: NodeDefinition = {
  type: AUDIO_SWITCH_TYPE,
  label: 'Audio switch',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  routing: true,
  create: (setup: NodeSetup) => new AudioSwitch(setup.sampleRate),
}
