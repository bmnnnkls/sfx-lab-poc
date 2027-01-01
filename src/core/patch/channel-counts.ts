import { DOWNMIX_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE, MAX_CHANNELS, type NodeDefinition, type PortSpec, RETURN_IN_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, channelsOf, downmixLayout, hasChannelOverride } from '../dsp'
import { keptChannels } from '../sample'
import { topologicalOrder } from './graph'
import type { Patch, PatchConnection, PatchNode } from './types'

/*
 * How many channels every wire of a graph carries (ADR-0006 rules 1, 2 and 6), worked out once from the sources forward: the
 * one place the plan (`instrument/plan.ts`) and the patcher read a port's width from. A source makes what its definition says
 * (1 for the mono sources; the sampler, its sample's played count, `playedChannels`); a `lift` node makes the widest of what
 * reaches the audio inputs that follow it; a `mono` node makes 1; a `layout` node makes what it declares, its undeclared ports
 * following its input, and *Downmix*'s output the layout its setting chooses; a node's channel override fixes what a `lift`
 * node runs at and what a `layout` node's undeclared ports carry. An input that hears several sources hears the widest. N is
 * capped at `MAX_CHANNELS`.
 */

/**
 * A node's channel override (ADR-0006 rule 6, `PatchNode.channels`): the count the user fixed, or undefined for auto (what
 * reaches it). The one place the engine and the patcher read the field. It is held to a whole count from 1 to `MAX_CHANNELS`
 * (one that is not a finite number is auto), so no buffer is ever asked for 0 channels or more than the cap, whatever a graph
 * built in code holds; the sanitizer keeps only such counts in a file.
 */
export const channelOverride = (node: Pick<PatchNode, 'channels'>): number | undefined => {
  const fixed = node.channels
  return fixed !== undefined && Number.isFinite(fixed) ? Math.min(MAX_CHANNELS, Math.max(1, Math.round(fixed))) : undefined
}

/** The nodes that start a graph at its owner's board slot: their count is what the owner hands them, two when it hands none. */
const GRAPH_STARTS: ReadonlySet<string> = new Set([RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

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
 * What is fixed from outside a graph (ADR-0006 rules 4 and 5): the channels its owner hands it, and the layout its end has.
 */
export interface ChannelEnds {
  /**
   * The channels the graph's owner hands its *Track in* (the track's sound: an instrument's output, an audio track's clips), or
   * its *Return in*, *Group in* or *Master in* (its board slot, at its layout); undefined for a graph that is handed none: one
   * channel at a *Track in*, two at the others.
   */
  readonly input?: number
  /** The width of the graph's *Track out*, the owner's layout; undefined is two (a stereo owner). */
  readonly output?: number
  /**
   * The fewest channels a wire brings, whatever its source makes, by the wire (0 or 1: what the source makes): an instrument's voice
   * outputs into its shared stage while its unison spreads its lanes, two (ADR-0007 rule 3). Undefined: what every source makes.
   */
  readonly least?: (connection: PatchConnection) => number
}

const NO_ENDS: ChannelEnds = {}

/**
 * The project's samples as the plan reads them (ADR-0006, the sampler): `SampleInfo` by id, of which only the imported file's
 * channel count counts. `PlanSettings.samples` carries it to the compilers.
 */
export type SampleChannels = ReadonlyMap<string, { readonly channels: number }>

const NO_SAMPLES: SampleChannels = new Map()

/**
 * The channels the engine plays of a node's sample: the channels the sample keeps (`keptChannels`: two for a stereo file, one
 * for any other, a file of more than two kept as their average), and one for a node without a sample or with one the project
 * doesn't list.
 */
export const playedChannels = (sampleId: string | undefined, samples: SampleChannels = NO_SAMPLES): number => {
  const listed = sampleId === undefined ? undefined : samples.get(sampleId)
  return listed === undefined ? 1 : keptChannels(listed.channels)
}

/** A port that carries what the node runs at: an audio port that declares no count. A `notes` port is one channel. */
export const followsChannels = (port: PortSpec): boolean => port.kind === 'audio' && port.channels === undefined

/** A port's channels on a node that runs at `channels`. */
const portChannels = (port: PortSpec, channels: number): number => (port.kind === 'notes' ? 1 : (port.channels ?? channels))

/**
 * Every node's channels, by node id. `definitions` finds a node type's definition (a node of an unknown type is left out);
 * `ends` says what reaches the graph from outside; `samples` is the project's samples, for what a sampler plays. In a cyclic
 * patch a source not yet worked out counts as one channel.
 */
export const channelCounts = (
  patch: Patch,
  definitions: (type: string) => NodeDefinition | undefined,
  ends: ChannelEnds = NO_ENDS,
  samples: SampleChannels = NO_SAMPLES,
): ReadonlyMap<string, NodeChannels> => {
  const counts = new Map<string, NodeChannels>()
  const nodesById = new Map(patch.nodes.map((node) => [node.id, node]))
  const order = topologicalOrder(patch) ?? patch.nodes.map((node) => node.id)
  const into = new Map<string, PatchConnection[]>()
  for (const connection of patch.connections) into.set(connection.to.node, [...(into.get(connection.to.node) ?? []), connection])

  /** The channels a wire brings: its source port's, or `ends.least` of it when that is more; 1 for a source not (yet) worked out. */
  const least = ends.least
  const delivered = (connection: PatchConnection): number => {
    const source = nodesById.get(connection.from.node)
    const definition = source && definitions(source.type)
    const at = definition ? definition.outputs.findIndex((port) => port.id === connection.from.port) : -1
    const made = counts.get(connection.from.node)?.outputs[at] ?? 1
    return least === undefined ? made : Math.min(MAX_CHANNELS, Math.max(made, least(connection)))
  }
  /** What reaches a *Track in* from the graph's owner: a whole count from 1 to `MAX_CHANNELS`, one when it is not a finite number. */
  const given = ends.input
  const handed = given !== undefined && Number.isFinite(given) ? Math.min(MAX_CHANNELS, Math.max(1, Math.round(given))) : undefined
  /** The width of a *Track out*, a whole count from 1 to `MAX_CHANNELS`; two when it is not given or is not a finite number. */
  const end = ends.output !== undefined && Number.isFinite(ends.output) ? Math.min(MAX_CHANNELS, Math.max(1, Math.round(ends.output))) : 2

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
      const wired = definition.inputs.filter(followsChannels).reduce((widest, port) => Math.max(widest, reaching(port)), 1)
      // A *Track in* (and a *Return in*, *Group in*, *Master in*) has no input port: what reaches it is what the graph's owner hands
      // it. A *Track out* has the owner's layout, whatever reaches it. A node that plays a sample makes the sample's played count.
      const heard =
        node.type === TRACK_IN_TYPE
          ? Math.max(wired, handed ?? 1)
          : GRAPH_STARTS.has(node.type)
            ? handed ?? 2
            : node.type === TRACK_OUT_TYPE
              ? end
              : definition.usesSample === true
                ? Math.max(wired, playedChannels(node.sampleId, samples))
                : wired
      // An override counts only on a node it applies to (`hasChannelOverride`), as the patcher's shape reads it.
      channels = (hasChannelOverride(definition) ? channelOverride(node) : undefined) ?? Math.min(MAX_CHANNELS, heard)
    }
    // *Downmix*'s output has its Layout setting's channels, whatever reaches it.
    const made = node.type === DOWNMIX_TYPE ? channelsOf(downmixLayout(node.params.layout)) : channels
    counts.set(id, {
      channels,
      inputs: definition.inputs.map((port) => portChannels(port, channels)),
      outputs: definition.outputs.map((port) => portChannels(port, made)),
    })
  }
  return counts
}
