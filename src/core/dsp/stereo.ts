import type { NodeDefinition } from './types'

/**
 * Whether `PatchNode.stereo` applies to a node: it runs one copy per channel (`lift`), or it is a `layout` node with a port
 * that declares no channels and so follows the setting (`Track in`). Every other node has the channels its ports declare.
 */
export const hasStereoToggle = (definition: Pick<NodeDefinition, 'channels' | 'inputs' | 'outputs'>): boolean =>
  definition.channels === undefined ||
  definition.channels === 'lift' ||
  (definition.channels === 'layout' && [...definition.inputs, ...definition.outputs].some((port) => port.kind === 'audio' && port.channels === undefined))
