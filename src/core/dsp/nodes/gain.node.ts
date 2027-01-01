import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const PARAMS: readonly ParamSpec[] = [{ id: 'gain', label: 'Gain', min: 0, max: 2, default: 1, rate: 'audio' }]

/** Scratch for a buffered parameter's frames (`HeldParams.lane`), shared by every node of the type: no `process` runs inside another. */
const GAINS = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * Multiplies the signal by the Gain parameter and, when connected, the `cv` input.
 *
 * Node API v2 (ADR-0005): Gain is read once per block, or per frame under its buffer, taken into a lane in one loop
 * (`HeldParams.lane`) so the frame loop only multiplies; the product keeps v1's order (input × gain × cv), so the output is
 * the same to the bit.
 */
class Gain implements DspNode {
  /** Gain enters the signal directly. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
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
    held.lane(0, GAINS, frames)
    // Times 1 without a `cv` is exact, so the plain product is the same number.
    if (cv) for (let i = 0; i < frames; i++) out[i] = (input[i] as number) * (GAINS[i] as number) * (cv[i] as number)
    else for (let i = 0; i < frames; i++) out[i] = (input[i] as number) * (GAINS[i] as number)
  }
}

export const gainNode: NodeDefinition = {
  type: 'gain',
  label: 'Gain',
  inputs: [
    { id: 'in', label: 'In', kind: 'audio', carries: 'audio' },
    { id: 'cv', label: 'CV', kind: 'audio', carries: 'value', channels: 1 },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  create: () => new Gain(),
}
