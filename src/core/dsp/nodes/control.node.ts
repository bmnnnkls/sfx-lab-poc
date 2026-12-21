import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ProcessContext } from '../types'
import { axisParams, axisValue } from './control-value'
import { HeldParams, everyParam } from './held-params'

const PARAMS = axisParams('', '', 0.5)

/**
 * A knob or slider as a node: it outputs its value, constant over the block. The value is real (in its own range). Under a
 * buffer on the value or on its range or step it follows frame by frame.
 */
class Control implements DspNode {
  /** The value and its range are the output, directly. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const held = this.held
    if (held.begin(params) === 0) {
      // A loop, not `fill`: `fill` boxes a double that is not a small integer on every call (ADR-0005 rule 1). The value is
      // rounded to float32 once, as the store would round it every frame.
      const value = Math.fround(axisValue(held.current, 0))
      for (let i = 0; i < frames; i++) out[i] = value
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      out[i] = axisValue(held.current, 0)
    }
  }
}

export const controlNode: NodeDefinition = {
  type: 'control',
  label: 'Control',
  inputs: [],
  // `value` whatever the range: the instance's meaning (unipolar for 0..1, bipolar for −1..1; ADR-0003) comes from its stored range (`instanceMeaning`).
  // One signal in a lifted node, as a v1 `control` port was (`channels: 1`), though the node is mono anyway.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  global: true,
  inNotes: true,
  panelKind: 'value',
  paramSockets: false,
  channels: 'mono',
  blockMode: true,
  create: () => new Control(),
}
