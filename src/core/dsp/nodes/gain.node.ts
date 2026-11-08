import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

const PARAMS: readonly ParamSpecV2[] = [{ id: 'gain', label: 'Gain', min: 0, max: 2, default: 1 }]

/**
 * Multiplies the signal by the Gain parameter and, when connected, the `cv` input.
 *
 * Node API v2 (ADR-0005): Gain is read once per block, or per frame under its buffer; the product keeps v1's order
 * (input × gain × cv), so the output is the same to the bit.
 */
class Gain implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const cv = io.inputs[1]?.[0]
    const { held } = this
    const current = held.current
    if (held.begin(params) === 0) {
      const gain = current[0] as number
      if (cv) for (let i = 0; i < frames; i++) out[i] = (input[i] as number) * gain * (cv[i] as number)
      else for (let i = 0; i < frames; i++) out[i] = (input[i] as number) * gain
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      out[i] = (input[i] as number) * (current[0] as number) * (cv ? (cv[i] as number) : 1)
    }
  }
}

export const gainNode: NodeDefinitionV2 = {
  type: 'gain',
  label: 'Gain',
  inputs: [
    { id: 'in', label: 'In', kind: 'audio', carries: 'audio' },
    { id: 'cv', label: 'CV', kind: 'audio', carries: 'value', channels: 1 },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  create: () => new Gain(),
}
