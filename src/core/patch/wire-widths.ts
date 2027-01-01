import { findNodeDefinition } from '../dsp'
import { type ChannelEnds, type SampleChannels, channelCounts } from './channel-counts'
import { flattenPatch } from './flatten'
import { findModule } from './node-shape'
import { MODULE_NODE_TYPE, type ModuleLibrary } from './module-types'
import type { Patch, PortRef } from './types'

/**
 * What the patcher shows of a wire (ADR-0006 rule 3): how many channels it carries and whether the input it reaches is narrower,
 * so that the table's downmix applies there (`PlanSum.downmix`: into a `mono` node, a node fixed at 1, a parameter socket, a
 * mono *Track out*, any input of fewer channels). A narrower signal into a wider input is not marked: mono is heard in every
 * channel, anything else follows the table without losing any.
 */
export interface WireWidth {
  /** The channels the wire's source port carries. */
  readonly channels: number
  /** The channels the input it reaches reads. */
  readonly into: number
  /** The source is wider than the input and the table downmixes it. */
  readonly downmix: boolean
}

const PARAM_PORT = 'param:'

/**
 * The port a wire of this patch ends at once the modules are flattened (`flattenPatch`): a module use's port is its inner
 * node's, found through the definition, at any depth, under the same `<use id>/<inner id>` ids the flattening gives. Undefined for
 * a module that is not in the library or a port it does not have.
 */
const flatEnd = (patch: Patch, modules: ModuleLibrary, ref: PortRef, direction: 'inputs' | 'outputs'): PortRef | undefined => {
  let current = patch
  let at = ref
  let prefix = ''
  for (let depth = 0; depth < 64; depth++) {
    const node = current.nodes.find((candidate) => candidate.id === at.node)
    if (!node) return undefined
    if (node.type !== MODULE_NODE_TYPE) return { node: `${prefix}${at.node}`, port: at.port }
    const definition = findModule(modules, node.moduleId)
    const port = definition?.[direction].find((candidate) => candidate.id === at.port)
    if (!definition || !port) return undefined
    prefix += `${node.id}/`
    current = definition.patch
    at = port.inner
  }
  return undefined
}

/**
 * The width of every wire of a graph by its id, worked out from the same counts the engine compiles (`channelCounts` over the
 * flattened patch, with the owner's `ends` and the project's `samples`), so a wire is drawn as wide as the plan makes it. Computed
 * when the patch changes, not per frame. A wire whose ends the registry doesn't know is left out.
 */
export const wireWidths = (patch: Patch, modules: ModuleLibrary, ends?: ChannelEnds, samples?: SampleChannels): ReadonlyMap<string, WireWidth> => {
  const flat = flattenPatch(patch, modules)
  const counts = channelCounts(flat, findNodeDefinition, ends, samples)
  const typeOf = new Map(flat.nodes.map((node) => [node.id, node.type]))
  const widths = new Map<string, WireWidth>()
  for (const connection of patch.connections) {
    const from = flatEnd(patch, modules, connection.from, 'outputs')
    const to = flatEnd(patch, modules, connection.to, 'inputs')
    const source = from && findNodeDefinition(typeOf.get(from.node) ?? '')
    const target = to && findNodeDefinition(typeOf.get(to.node) ?? '')
    if (!from || !to || !source || !target) continue
    const sourceAt = source.outputs.findIndex((port) => port.id === from.port)
    const channels = counts.get(from.node)?.outputs[sourceAt] ?? 1
    // A parameter socket reads one channel.
    const targetAt = target.inputs.findIndex((port) => port.id === to.port)
    const into = to.port.startsWith(PARAM_PORT) ? 1 : (counts.get(to.node)?.inputs[targetAt] ?? 1)
    widths.set(connection.id, { channels, into, downmix: channels > into })
  }
  return widths
}

/**
 * The channels an instrument's patch hands its track: the widest *Output* input, one for a patch whose sounds are all mono (what
 * the instrument's `output` has when the engine builds it). The channels the track's insert graph is handed at its *Track in*.
 */
export const patchOutputChannels = (patch: Patch, modules: ModuleLibrary, samples?: SampleChannels): number => {
  const flat = flattenPatch(patch, modules)
  const counts = channelCounts(flat, findNodeDefinition, undefined, samples)
  return flat.nodes.reduce((widest, node) => (findNodeDefinition(node.type)?.sink === true ? Math.max(widest, counts.get(node.id)?.inputs[0] ?? 1) : widest), 1)
}
