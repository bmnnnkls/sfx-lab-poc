import type { DspNode, NodeDefinition } from '../types'

/**
 * Marker node: an instrument's audio is the sum of everything wired into its Output nodes, which the engine reads. It takes
 * what reaches it (ADR-0006 rule 4): a mono patch's Output is one channel, a voice with a *Pan* inside reaches it in two.
 */
class Output implements DspNode {
  reset(): void {}
  process(): void {}
}

export const OUTPUT_NODE_TYPE = 'output'

export const outputNode: NodeDefinition = {
  type: OUTPUT_NODE_TYPE,
  label: 'Output',
  // No channel count of its own: what reaches it (a `layout` node whose input is undeclared).
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [],
  params: [],
  sink: true,
  channels: 'layout',
  // What reaches it is the instrument's sound: never dormant (ADR-0008).
  sideEffects: true,
  create: () => new Output(),
}
