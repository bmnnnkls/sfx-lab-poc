import type { DspNodeV2, NodeDefinitionV2 } from '../types'

/** Marker node: an instrument's audio is the sum of everything wired into its Output nodes, which the engine reads. */
class Output implements DspNodeV2 {
  reset(): void {}
  process(): void {}
}

export const OUTPUT_NODE_TYPE = 'output'

export const outputNode: NodeDefinitionV2 = {
  type: OUTPUT_NODE_TYPE,
  label: 'Output',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [],
  params: [],
  sink: true,
  channels: 'mono',
  // What reaches it is the instrument's sound: never dormant (ADR-0008).
  sideEffects: true,
  create: () => new Output(),
}
