import { findNoteNode } from '../notefx'
import { ACTIVE_PARAM, ACTIVE_SPEC, paramOfPort } from '../dsp'
import { withoutRoutes } from './edit'
import { flattenScopes } from './flatten'
import type { ModuleLibrary } from './module-types'
import { resolveParams } from './resolve'
import type { Patch, PatchNode } from './types'

/**
 * A note graph as the engine plays it. Control and math nodes may sit in a note graph and drive a note node's parameters
 * through its sockets; the note engine knows nothing of them, so they are worked out here (they are constants, since nothing
 * in a note graph moves) and baked into the note nodes' parameters, and the control nodes and their wires are left out.
 * Modules are expanded first. The wiring the engine sees is then only note wiring, so turning a knob is a parameter
 * change (the running graph keeps its state), not a rewire.
 *
 * A note graph's parameters are set, not modulated (docs/archive/engine-pi/PLAN-engine-pi-i2-modulation.md, Wires): its editor and its
 * file refuse a route, but a module's file may hold one (a module of controls and math only takes routes, which play where it is used in a sound graph, and a note module may keep one from a file), and a use of it in a note graph brings it in. Such a
 * route is read as no wire, here, before anything is worked out: only bindings reach the baked parameters. This restates the
 * rule and changes no result today (`resolveParams` skips routes and the last filter below drops every `param:` wire); it keeps
 * the rule in one visible place for the day the baking changes.
 */
export const engineNoteGraph = (patch: Patch, modules: ModuleLibrary): EngineNoteGraph => {
  // A note module's scope is the note graph's from I4b step 5; until then its uses play as their contents.
  const flat = withoutRoutes(flattenScopes(patch, modules).patch)
  const driven = flat.connections.some((connection) => paramOfPort(connection.to.port) !== undefined)
  const hasHelpers = flat.nodes.some((node) => findNoteNode(node.type) === undefined)
  if (!driven && !hasHelpers) return bridged(flat)
  const kept = flat.nodes.filter((node) => findNoteNode(node.type) !== undefined)
  const ids = new Set(kept.map((node) => node.id))
  return bridged({
    nodes: kept.map((node) => (driven ? { ...node, params: resolveParams(flat, node.id).values } : node)),
    connections: flat.connections.filter(
      (connection) => ids.has(connection.from.node) && ids.has(connection.to.node) && paramOfPort(connection.to.port) === undefined,
    ),
  })
}

/**
 * A note node as the engine's note graph takes it until I4b step 5: with the `bypassed` its spec still reads (`NoteGraphSpec`), worked
 * out from `whenInactive` and the baked `active`.
 */
export type EngineNoteNode = PatchNode & { readonly bypassed?: true }

/** A note graph as the engine plays it (`engineNoteGraph`). */
export interface EngineNoteGraph extends Patch {
  readonly nodes: readonly EngineNoteNode[]
}

/**
 * The bridge from the switch to the note graph's own `bypassed` (I4b plan, "Note effects and note modules"), until step 5 takes
 * both away: a note effect with one notes input and one notes output (the ones the note graph bypasses) whose `whenInactive` is
 * `bypass` and whose `active`, as baked, is off (not above 0.5) is `bypassed`, so it passes its notes on and a toggle restarts the
 * graph as before. Off without bypass does nothing to a note effect yet. The same graph when no node is bypassed.
 */
const bridged = (graph: Patch): EngineNoteGraph => {
  const bypassed = (node: PatchNode): boolean => {
    const definition = node.whenInactive === 'bypass' ? findNoteNode(node.type) : undefined
    return (
      definition !== undefined &&
      definition.role === 'effect' &&
      definition.inputs.length === 1 &&
      definition.outputs.length === 1 &&
      !((node.params[ACTIVE_PARAM] ?? ACTIVE_SPEC.default) > 0.5)
    )
  }
  return graph.nodes.some(bypassed) ? { ...graph, nodes: graph.nodes.map((node) => (bypassed(node) ? { ...node, bypassed: true as const } : node)) } : graph
}
