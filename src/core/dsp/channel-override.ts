import { DOWNMIX_TYPE } from './nodes/downmix.node'
import { PAN_TYPE } from './nodes/pan.node'
import { GROUP_IN_TYPE, MASTER_IN_TYPE, RETURN_IN_TYPE } from './nodes/return-in.node'
import type { NodeDefinition } from './types'

const GRAPH_STARTS: ReadonlySet<string> = new Set([RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

/**
 * Whether `PatchNode.channels` applies to a node (ADR-0006 rule 6): it runs one copy per channel (`lift`), or it is a `layout`
 * node with an audio port that declares no channels and so follows the override (`Track in`). A `mono` node, and a `layout`
 * node that declares every port, have the channels their definition fixes: the sanitizer drops an override there and the
 * patcher offers none. Nor does a sink: an instrument's *Output* takes what reaches it (ADR-0006 rule 4), and a graph's end
 * has the width its layout gives it. Nor does *Downmix*: its input takes what reaches it and its output has its Layout
 * setting's channels, so a count of its own would say nothing about either. Nor does *Pan*, the other converter: it places a mono
 * input and balances a stereo one, and a 2 on a mono input would balance where it places (the owner's call, I3a step 7). Nor do *Return in*, *Group in* and *Master in*:
 * they hand the graph what its owner's board slot holds, at the owner's layout.
 */
export const hasChannelOverride = (definition: Pick<NodeDefinition, 'type' | 'channels' | 'inputs' | 'outputs' | 'sink'>): boolean =>
  definition.sink !== true &&
  definition.type !== DOWNMIX_TYPE &&
  definition.type !== PAN_TYPE &&
  !GRAPH_STARTS.has(definition.type) &&
  (definition.channels === undefined ||
    definition.channels === 'lift' ||
    (definition.channels === 'layout' && [...definition.inputs, ...definition.outputs].some((port) => port.kind === 'audio' && port.channels === undefined)))
