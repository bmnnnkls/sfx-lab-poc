import type { DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

/** The most positions a selector can have: more than this is a number, not a choice. */
export const MAX_POSITIONS = 16

// Stepped counts: a set from outside jumps (ADR-0004 "Rates and smoothing" rule 4).
const PARAMS: readonly ParamSpec[] = [
  { id: 'index', label: 'Position', min: 0, max: MAX_POSITIONS - 1, default: 0, step: 1, smoothMs: 0 },
  { id: 'count', label: 'Positions', min: 2, max: MAX_POSITIONS, default: 4, step: 1, smoothMs: 0 },
]

/** Which of its positions is chosen, as an index from 0, kept inside the positions it has. */
export const selectedIndex = (index: number, count: number): number => {
  const last = Math.max(1, Math.round(count)) - 1
  const chosen = Math.round(index)
  return Number.isFinite(chosen) ? Math.min(last, Math.max(0, chosen)) : 0
}

/** A row of buttons as a node: it outputs the number of the chosen one (0 for the first), constant over the block. */
class Selector implements DspNode {
  /** The position and the count are the output, directly. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))

  reset(): void {
    this.held.reset()
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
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

export const selectorNode: NodeDefinition = {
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
