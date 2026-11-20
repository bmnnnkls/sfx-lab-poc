import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ProcessContext } from '../types'
import { AXIS_SIZE, axisParams, axisValue } from './control-value'
import { HeldParams, everyParam } from './held-params'
import { fixedUnits } from './build-units'

const PARAMS = [...axisParams('x', 'X', 0.5), ...axisParams('y', 'Y', 0.5)]

/** Two controls in one: the pad's x and y positions, each with its own range. */
class XYPad implements DspNode {
  /** The values and their ranges are the outputs, directly. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const x = io.outputs[0]?.[0]
    const y = io.outputs[1]?.[0]
    if (!x || !y) return
    const held = this.held
    const current = held.current
    if (held.begin(params) === 0) {
      // Loops, not `fill`: `fill` boxes a double that is not a small integer on every call (ADR-0005 rule 1). The values are
      // rounded to float32 once, as the store would round them every frame.
      const xValue = Math.fround(axisValue(current, 0))
      const yValue = Math.fround(axisValue(current, AXIS_SIZE))
      for (let i = 0; i < frames; i++) {
        x[i] = xValue
        y[i] = yValue
      }
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      x[i] = axisValue(current, 0)
      y[i] = axisValue(current, AXIS_SIZE)
    }
  }
}

export const xyPadNode: NodeDefinition = {
  type: 'xyPad',
  label: 'XY pad',
  inputs: [],
  // `value` whatever the range: the instance's meaning (unipolar for 0..1, bipolar for −1..1; ADR-0003) comes from its stored range (`instanceMeaning`).
  outputs: [
    { id: 'out', label: 'X', kind: 'audio', carries: 'value', channels: 1 },
    { id: 'y', label: 'Y', kind: 'audio', carries: 'value', channels: 1 },
  ],
  params: PARAMS,
  global: true,
  inNotes: true,
  panelKind: 'xy',
  paramSockets: false,
  channels: 'mono',
  blockMode: true,
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  create: () => new XYPad(),
}
