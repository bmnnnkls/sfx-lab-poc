import { type NoteUseSpec, findNoteNode } from '../notefx'
import { ACTIVE_PARAM, paramOfPort } from '../dsp'
import { withoutRoutes } from './edit'
import { type UseScope, flattenScopes } from './flatten'
import { MODULE_NODE_TYPE, type ModuleLibrary } from './module-types'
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
  const scoped = flattenScopes(patch, modules)
  const flat = withoutRoutes(scoped.patch)
  const graph = baked(flat)
  const uses = noteUses(flat, graph, scoped.scopes)
  return uses.length === 0 ? graph : { ...graph, uses }
}

/** The flat graph's note nodes with the helpers' values baked into them, and its note wires; the same graph when it has no helper. */
const baked = (flat: Patch): Patch => {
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

/** A note graph as the engine plays it (`engineNoteGraph`): its note nodes and wires, and its module uses as scopes (`NoteUseSpec`). */
export interface EngineNoteGraph extends Patch {
  readonly uses?: readonly NoteUseSpec[]
}

/**
 * The module uses of a note graph as the note graph plays them (ADR-0008 rules 12 to 19, I4b "Note effects and note modules"): each use
 * with a note node inside it, its `active` (a socket's binding baked in as a node's is), its `whenInactive`, and each output whose inner end
 * is a note node with the inner ends of the inputs paired with it (`bypassPairs`, through `flattenScopes`). Outermost first.
 */
const noteUses = (flat: Patch, graph: Patch, scopes: readonly UseScope[]): NoteUseSpec[] => {
  if (scopes.length === 0) return []
  const ids = new Set(graph.nodes.map((node) => node.id))
  return scopes.flatMap((scope): NoteUseSpec[] => {
    const prefix = `${scope.id}/`
    if (!graph.nodes.some((node) => node.id.startsWith(prefix))) return []
    const outputs = scope.outputs.flatMap((output) =>
      ids.has(output.inner.node)
        ? [
            {
              inner: output.inner,
              paired: scope.bypass.flatMap((pair) =>
                pair.output === output.port ? scope.inputs.filter((input) => input.port === pair.input && ids.has(input.inner.node)).map((input) => input.inner) : [],
              ),
            },
          ]
        : [],
    )
    return [{ id: scope.id, active: bakedActive(flat, scope), ...(scope.whenInactive === 'bypass' ? { whenInactive: 'bypass' as const } : {}), outputs }]
  })
}

/**
 * A use's `active` as the note graph plays it: its stored value (or an outer knob's), or what the bindings into its socket give, worked out
 * as a note node's bound parameter is (`resolveParams`, on the use's flat id with its socket's wires; something that moves keeps the stored
 * value).
 */
const bakedActive = (flat: Patch, scope: UseScope): number => {
  if (scope.sockets.length === 0) return scope.active
  const use: PatchNode = { id: scope.id, type: MODULE_NODE_TYPE, x: 0, y: 0, params: { [ACTIVE_PARAM]: scope.active } }
  return resolveParams({ nodes: [...flat.nodes, use], connections: [...flat.connections, ...scope.sockets] }, scope.id).values[ACTIVE_PARAM] ?? scope.active
}

/**
 * A note graph flattened for its note controls (`NoteControlGraph`, the helpers that drive note parameters live): the flat graph
 * (`flattenPatch`), with each module use's socket wires (`UseScope.sockets`, which the flat graph drops) into its flat id, so a use's
 * `active` bound to a helper is set live as a note node's bound parameter is (ADR-0008 rule 19). The flat graph itself without a use.
 * Its routes are left out, as `engineNoteGraph` leaves them out (ADR-0004 rule 8: a note graph reads a route as no wire): the helpers'
 * live values must be the ones baked, or a lane on any note parameter, which makes the track run these helpers, would move a bound
 * parameter by what a route inside a module of controls and math adds.
 */
export const noteControlGraph = (patch: Patch, modules: ModuleLibrary): Patch => {
  const { patch: flat, scopes } = flattenScopes(patch, modules)
  const sockets = scopes.flatMap((scope) => scope.sockets)
  return withoutRoutes(sockets.length === 0 ? flat : { ...flat, connections: [...flat.connections, ...sockets] })
}
