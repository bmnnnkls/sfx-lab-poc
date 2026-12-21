import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const PARAMS: readonly ParamSpec[] = [{ id: 'width', label: 'Width', min: 0, max: 2, default: 1, step: 0.01 }]

/** Scratch for a buffered parameter's frames (`HeldParams.lane`), shared by every node of the type: no `process` runs inside another. */
const WIDTHS = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * Mid/side width: 0 is mono, 1 leaves the signal as it is, 2 doubles what is different between the channels.
 *
 * Node API v2 (ADR-0005): a `layout` node with two fixed channels in and out (ADR-0006 names Width), reading Width once per
 * block, or per frame under its buffer, taken into a lane in one loop (`HeldParams.lane`).
 */
class Width implements DspNode {
  /** Width enters the signal directly. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const outputs = io.outputs[0]
    const outLeft = outputs?.[0]
    const outRight = outputs?.[1]
    if (!outLeft || !outRight) return
    const inputs = io.inputs[0]
    const inLeft = inputs?.[0] ?? SILENT_BLOCK
    const inRight = inputs?.[1] ?? inLeft
    const { held } = this
    const current = held.current
    const varying = held.begin(params)
    let width = current[0] as number
    if (varying !== 0) held.lane(0, WIDTHS, frames)
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) width = WIDTHS[i] as number
      const left = inLeft[i] as number
      const right = inRight[i] as number
      const mid = (left + right) * 0.5
      const side = (left - right) * 0.5 * width
      outLeft[i] = mid + side
      outRight[i] = mid - side
    }
  }
}

export const widthNode: NodeDefinition = {
  type: 'width',
  label: 'Width',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  channels: 'layout',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  create: () => new Width(),
}
