import { findNoteNode } from '../notefx'
import { paramOfPort } from '../dsp'
import { withoutRoutes } from './edit'
import { flattenPatch } from './flatten'
import type { ModuleLibrary } from './module-types'
import { resolveParams } from './resolve'
import type { Patch } from './types'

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
export const engineNoteGraph = (patch: Patch, modules: ModuleLibrary): Patch => {
  const flat = withoutRoutes(flattenPatch(patch, modules))
  const driven = flat.connections.some((connection) => paramOfPort(connection.to.port) !== undefined)
  const hasHelpers = flat.nodes.some((node) => findNoteNode(node.type) === undefined)
  if (!driven && !hasHelpers) return flat
  const kept = flat.nodes.filter((node) => findNoteNode(node.type) !== undefined)
  const ids = new Set(kept.map((node) => node.id))
  return {
    nodes: kept.map((node) => (driven ? { ...node, params: resolveParams(flat, node.id).values } : node)),
    connections: flat.connections.filter(
      (connection) => ids.has(connection.from.node) && ids.has(connection.to.node) && paramOfPort(connection.to.port) === undefined,
    ),
  }
}
