import { DOWNMIX_TYPE } from './nodes/downmix.node'
import type { NodeDefinition } from './types'

/**
 * Whether `PatchNode.channels` applies to a node (ADR-0006 rule 6): it runs one copy per channel (`lift`), or it is a `layout`
 * node with an audio port that declares no channels and so follows the override (`Track in`). A `mono` node, and a `layout`
 * node that declares every port, have the channels their definition fixes: the sanitizer drops an override there and the
 * patcher offers none. Nor does a sink: an instrument's *Output* takes what reaches it (ADR-0006 rule 4), and a graph's end
 * has the width its layout gives it. Nor does *Downmix*: its input takes what reaches it and its output has its Layout
 * setting's channels, so a count of its own would say nothing about either.
 */
export const hasChannelOverride = (definition: Pick<NodeDefinition, 'type' | 'channels' | 'inputs' | 'outputs' | 'sink'>): boolean =>
  definition.sink !== true &&
  definition.type !== DOWNMIX_TYPE &&
  (definition.channels === undefined ||
    definition.channels === 'lift' ||
    (definition.channels === 'layout' && [...definition.inputs, ...definition.outputs].some((port) => port.kind === 'audio' && port.channels === undefined)))
