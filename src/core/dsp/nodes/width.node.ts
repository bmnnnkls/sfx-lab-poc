import { SILENT_BLOCK } from '../block'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

const PARAMS: readonly ParamSpecV2[] = [{ id: 'width', label: 'Width', min: 0, max: 2, default: 1, step: 0.01 }]

/**
 * Mid/side width: 0 is mono, 1 leaves the signal as it is, 2 doubles what is different between the channels.
 *
 * Node API v2 (ADR-0005): a `layout` node with two fixed channels in and out (ADR-0006 names Width), reading Width once per
 * block, or per frame under its buffer.
 */
class Width implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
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
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        width = current[0] as number
      }
      const left = inLeft[i] as number
      const right = inRight[i] as number
      const mid = (left + right) * 0.5
      const side = (left - right) * 0.5 * width
      outLeft[i] = mid + side
      outRight[i] = mid - side
    }
  }
}

export const widthNode: NodeDefinitionV2 = {
  type: 'width',
  label: 'Width',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: PARAMS,
  insertOnly: true,
  channels: 'layout',
  create: () => new Width(),
}
