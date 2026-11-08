import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'
import { HeldParams } from './held-params'

/** The most positions a selector can have: more than this is a number, not a choice. */
export const MAX_POSITIONS = 16

const PARAMS: readonly ParamSpecV2[] = [
  { id: 'index', label: 'Position', min: 0, max: MAX_POSITIONS - 1, default: 0, step: 1 },
  { id: 'count', label: 'Positions', min: 2, max: MAX_POSITIONS, default: 4, step: 1 },
]

/** Which of its positions is chosen, as an index from 0, kept inside the positions it has. */
export const selectedIndex = (index: number, count: number): number => {
  const last = Math.max(1, Math.round(count)) - 1
  const chosen = Math.round(index)
  return Number.isFinite(chosen) ? Math.min(last, Math.max(0, chosen)) : 0
}

/** A row of buttons as a node: it outputs the number of the chosen one (0 for the first), constant over the block. */
class Selector implements DspNodeV2 {
  private readonly held = new HeldParams(PARAMS)

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContextV2, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const held = this.held
    const current = held.current
    if (held.begin(params) === 0) {
      out.fill(selectedIndex(current[0] as number, current[1] as number), 0, frames)
      return
    }
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      out[i] = selectedIndex(current[0] as number, current[1] as number)
    }
  }
}

export const selectorNode: NodeDefinitionV2 = {
  type: 'selector',
  label: 'Selector',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value', channels: 1 }],
  params: PARAMS,
  global: true,
  inNotes: true,
  panelKind: 'selector',
  paramSockets: false,
  channels: 'mono',
  blockMode: true,
  create: () => new Selector(),
}
