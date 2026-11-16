import { MAX_CHANNELS, type NodeDefinition, type PortSpec } from '../dsp'
import { topologicalOrder } from './graph'
import type { Patch, PatchConnection, PatchNode } from './types'

/*
 * How many channels every wire of a graph carries (ADR-0006 rules 1, 2 and 6), worked out once from the sources forward: the
 * one place the plan (`instrument/plan.ts`) and the patcher read a port's width from. A source makes what its definition says
 * (1 for the mono sources); a `lift` node makes the widest of what reaches the audio inputs that follow it; a `mono` node
 * makes 1; a `layout` node makes what it declares, its undeclared ports following its input; a node's channel override fixes
 * what a `lift` node runs at and what a `layout` node's undeclared ports carry. An input that hears several sources hears the
 * widest. N is capped at `MAX_CHANNELS`.
 */

/**
 * A node's channel override (ADR-0006 rule 6, `PatchNode.channels` in the ADR): the count the user fixed, or undefined for
 * auto (what reaches it). Until I3a step 3 renames the field, `PatchNode.stereo` stands for an override of 2; this is the one
 * place the engine reads it.
 */
export const channelOverride = (node: Pick<PatchNode, 'stereo'>): number | undefined => (node.stereo === true ? 2 : undefined)

/** A node's channels: its own count and each port's, the ports in its definition's order. */
export interface NodeChannels {
  /**
   * What the node runs at: the instances of a `lift` node (one per channel, one when it is 1), the width of a `layout` node's
   * undeclared ports, 1 for a `mono` node.
   */
  readonly channels: number
  /** Per input port, the channels the node reads there: what reaches it is summed, widened or downmixed to this. */
  readonly inputs: readonly number[]
  readonly outputs: readonly number[]
}

/**
 * What a graph's ends or boundaries fix about the wires that cross them. For now that is an instrument's voice→shared boundary,
 * held at one channel until I3a step 4 lets it carry what reaches it.
 */
export interface ChannelEnds {
  /** The channels a wire delivers where an end or a boundary between its two nodes fixes them; undefined where it carries its source's. */
  readonly wire?: (connection: PatchConnection) => number | undefined
}

const NO_ENDS: ChannelEnds = {}

/** A port that carries what the node runs at: an audio port that declares no count. A `notes` port is one channel. */
export const followsChannels = (port: PortSpec): boolean => port.kind === 'audio' && port.channels === undefined

/** A port's channels on a node that runs at `channels`. */
const portChannels = (port: PortSpec, channels: number): number => (port.kind === 'notes' ? 1 : (port.channels ?? channels))

/**
 * Every node's channels, by node id. `definitions` finds a node type's definition (a node of an unknown type is left out);
 * `ends` fixes what an end between two nodes delivers. In a cyclic patch a source not yet worked out counts as one channel.
 */
export const channelCounts = (
  patch: Patch,
  definitions: (type: string) => NodeDefinition | undefined,
  ends: ChannelEnds = NO_ENDS,
): ReadonlyMap<string, NodeChannels> => {
  const counts = new Map<string, NodeChannels>()
  const nodesById = new Map(patch.nodes.map((node) => [node.id, node]))
  const order = topologicalOrder(patch) ?? patch.nodes.map((node) => node.id)
  const into = new Map<string, PatchConnection[]>()
  for (const connection of patch.connections) into.set(connection.to.node, [...(into.get(connection.to.node) ?? []), connection])

  /** The channels a wire brings: what an end fixes, else its source port's. 1 for a source not (yet) worked out. */
  const delivered = (connection: PatchConnection): number => {
    const fixed = ends.wire?.(connection)
    if (fixed !== undefined) return fixed
    const source = nodesById.get(connection.from.node)
    const definition = source && definitions(source.type)
    const at = definition ? definition.outputs.findIndex((port) => port.id === connection.from.port) : -1
    return counts.get(connection.from.node)?.outputs[at] ?? 1
  }

  for (const id of order) {
    const node = nodesById.get(id)
    const definition = node && definitions(node.type)
    if (!node || !definition) continue
    const wires = into.get(id) ?? []
    /** The widest of what reaches an input port; 0 when nothing does. */
    const reaching = (port: PortSpec): number => wires.reduce((widest, wire) => (wire.to.port === port.id ? Math.max(widest, delivered(wire)) : widest), 0)
    const policy = definition.channels ?? 'lift'
    let channels = 1
    if (policy !== 'mono') {
      const heard = definition.inputs.filter(followsChannels).reduce((widest, port) => Math.max(widest, reaching(port)), 1)
      // An override is held to a whole count from 1 to `MAX_CHANNELS` (one that is not a number is auto), so no buffer is ever
      // asked for 0 channels or more than the cap.
      const fixed = channelOverride(node)
      const wanted = fixed !== undefined && Number.isFinite(fixed) ? Math.round(fixed) : heard
      channels = Math.min(MAX_CHANNELS, Math.max(1, wanted))
    }
    counts.set(id, {
      channels,
      inputs: definition.inputs.map((port) => portChannels(port, channels)),
      outputs: definition.outputs.map((port) => portChannels(port, channels)),
    })
  }
  return counts
}
