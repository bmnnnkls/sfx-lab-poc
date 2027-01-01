import { type DownmixMatrix, type Layout, MAX_CHANNELS, downmixInto, downmixMatrix, layoutOf } from '../layout'
import type { DspNode, NodeDefinition, NodeIO, ParamSpec, ProcessContext } from '../types'
import { fixedUnits } from './build-units'

export const DOWNMIX_TYPE = 'downmix'

const LAYOUT_NAMES = ['mono', 'stereo'] as const

/** The layouts Downmix's output can take in the PI, by the index of its Layout setting (ADR-0006 rule 5: mono and stereo selectable). */
export const DOWNMIX_LAYOUTS: readonly Layout[] = LAYOUT_NAMES

const PARAMS: readonly ParamSpec[] = [
  // Structural (ADR-0005): it sets the output's channels, which the plan works out when the graph is compiled (ADR-0010).
  { id: 'layout', label: 'Layout', min: 0, max: DOWNMIX_LAYOUTS.length - 1, default: 0, step: 1, options: LAYOUT_NAMES, smoothMs: 0, structural: true },
]

const LAYOUT = 0

/** The layout a stored Layout setting chooses: rounded and held to the list, the first (mono) for one that is not a finite number. */
export const downmixLayout = (value: number | undefined): Layout => {
  const index = value !== undefined && Number.isFinite(value) ? Math.min(DOWNMIX_LAYOUTS.length - 1, Math.max(0, Math.round(value))) : 0
  return DOWNMIX_LAYOUTS[index] as Layout
}

/**
 * The explicit way from a wider signal to a narrower one (ADR-0006 rule 3): what reaches it, through the downmix table
 * (`layout.ts`), into the layout its setting chooses. Stereo into mono is `(L + R) · 0.5`, what *Mono sum*, the node it
 * replaced (ADR-0014), gave, bit for bit; a signal of the output's own width passes as it is, and a mono one is heard in
 * every channel.
 *
 * Node API v2 (ADR-0005): a `layout` node whose input takes what reaches it (it takes no channel override) and whose output has the
 * channels of its Layout setting, a structural parameter: the plan reads it (`channelCounts`) and a change rebuilds the
 * graph. A matrix from every count the input can have into the output's layout is made in `create`, so `process` only picks
 * one by the channels it is handed and allocates nothing.
 */
class Downmix implements DspNode {
  /** By the input's channels less one: the table's matrix from `layoutOf` that count into the output's layout. */
  private readonly matrices: readonly DownmixMatrix[]

  constructor(layout: Layout) {
    this.matrices = Array.from({ length: MAX_CHANNELS }, (_, k) => downmixMatrix(layoutOf(k + 1), layout))
  }

  reset(): void {}

  process({ frames }: ProcessContext, io: NodeIO): void {
    const outputs = io.outputs[0]
    if (!outputs) return
    const inputs = io.inputs[0]
    const matrix = inputs ? this.matrices[inputs.length - 1] : undefined
    // Unwired (or wider than any layout): silence.
    if (!inputs || !matrix) {
      for (let o = 0; o < outputs.length; o++) (outputs[o] as Float32Array).fill(0, 0, frames)
      return
    }
    const written = matrix.outChannels < outputs.length ? matrix.outChannels : outputs.length
    if (inputs.length === written && written === matrix.outChannels) {
      // The output's own width: as it is, every bit (a -0 and a NaN too, as `(x + x) · 0.5` kept them for one channel).
      for (let c = 0; c < written; c++) {
        const from = inputs[c] as Float32Array, to = outputs[c] as Float32Array
        for (let i = 0; i < frames; i++) to[i] = from[i] as number
      }
    } else downmixInto(matrix, inputs, outputs, frames)
    // A view past the layout's channels (only a caller handing more than the plan does) is silence.
    for (let o = matrix.outChannels; o < outputs.length; o++) (outputs[o] as Float32Array).fill(0, 0, frames)
  }
}

export const downmixNode: NodeDefinition = {
  type: DOWNMIX_TYPE,
  label: 'Downmix',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  // Its channels are its Layout setting's (`channelCounts` reads it), not what reaches the node.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'layout',
  // Bypassed, its input passes through the downmix table to its output's width (ADR-0008 rule 2, ADR-0006; I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  create: ({ structural }) => new Downmix(downmixLayout(structural[LAYOUT])),
}
