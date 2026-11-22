import { ACTIVE_PARAM, ACTIVE_SPEC, paramPortId } from '../dsp'
import { createId } from '../shared'
import { MODULE_NODE_TYPE, type ModuleDefinition, type ModuleLibrary } from './module-types'
import { controlParamKey, moduleControls } from './module-controls'
import { rewire } from './edit'
import { describeNode, findModule } from './node-shape'
import type { Patch, PatchConnection, PatchNode } from './types'

/** Safety valve: a malformed library (a module containing itself) must not expand forever. */
const MAX_EXPANSIONS = 1000

/** The inner nodes' parameters with this use's knob settings applied. */
const withKnobs = (use: PatchNode, definition: ModuleDefinition, modules: ModuleLibrary): PatchNode[] => {
  const controls = moduleControls(definition)
  return   definition.patch.nodes.map((node) => {
    const knobs = definition.knobs.filter((knob) => knob.node === node.id)
    const control = controls.find((candidate) => candidate.node.id === node.id)
    if (knobs.length === 0 && !control) return node
    const specs = new Map((describeNode(node, modules)?.params ?? []).map((spec) => [spec.id, spec]))
    const params = { ...node.params }
    for (const knob of knobs) {
      const value = use.params[knob.id]
      if (value !== undefined && specs.has(knob.param)) params[knob.param] = value
    }
    // An inner control's value is the use's own too, when this use has turned it.
    for (const param of control?.params ?? []) {
      const value = use.params[controlParamKey(node.id, param)]
      if (value !== undefined && specs.has(param)) params[param] = value
    }
    return { ...node, params }
  })
}

/**
 * An inner node that has a switch, as an unlinked use hands it its own (`expandModuleUse`'s `keepSwitch`): the use's `bypass`
 * where the node offers it, and the use's stored off where the node's switch is `free` (no binding of its own, which would win).
 */
const withUseSwitch = (node: PatchNode, use: PatchNode, modules: ModuleLibrary, free: boolean): PatchNode => {
  const stored = use.params[ACTIVE_PARAM]
  const off = free && stored !== undefined && !(stored > 0.5) && !((node.params[ACTIVE_PARAM] ?? ACTIVE_SPEC.default) <= 0.5)
  const bypass = use.whenInactive === 'bypass' && describeNode(node, modules)?.bypassable === true
  return off || bypass ? { ...node, ...(off ? { params: { ...node.params, [ACTIVE_PARAM]: 0 } } : {}), ...(bypass ? { whenInactive: 'bypass' as const } : {}) } : node
}

/**
 * Replaces one use of a module by a copy of its contents: nodes get ids from `newId`, wires into and out of
 * the use are re-pointed at the inner ports, and the knob settings of the use are baked in. Wires to ports
 * the module does not have are dropped. Returns the patch unchanged when the use is not in it.
 *
 * With `keepSwitch` (an unlink, which hands the contents over for good), what the user chose for the use's switch (ADR-0008 rule 2)
 * goes to the inner nodes that have one: a `whenInactive` of `bypass` goes to those that offer bypass (the others are off when
 * switched off); a stored `active` that is off turns off, and a wire into the use's `param:active` is drawn again into, each inner
 * switch that no wire binds after the unlink (one stored off stays off). An inner switch already bound, inside the module or through
 * a module input that exposes it, keeps its own binding: a second one would add to it (ADR-0004), and a stored value under a binding
 * does nothing; the use's control over it is lost. So no re-pointed wire repeats one already there. The flattening the engine plays
 * keeps none of this: the use is a scope there (I4b step 4).
 */
export const expandModuleUse = (
  patch: Patch,
  useId: string,
  modules: ModuleLibrary,
  newId: (innerId: string, kind: 'node' | 'wire') => string,
  keepSwitch = false,
): Patch => {
  const use = patch.nodes.find((node) => node.id === useId)
  if (!use || use.type !== MODULE_NODE_TYPE) return patch
  const definition = findModule(modules, use.moduleId)

  const others = patch.nodes.filter((node) => node !== use)
  if (!definition) {
    return { ...patch, nodes: others, connections: patch.connections.filter((c) => c.from.node !== useId && c.to.node !== useId) }
  }

  const idOf = new Map(definition.patch.nodes.map((node) => [node.id, newId(node.id, 'node')]))
  const inner = (id: string): string => idOf.get(id) ?? id
  const placed = withKnobs(use, definition, modules).map((node) => ({
    ...node,
    id: inner(node.id),
    x: use.x + node.x,
    y: use.y + node.y,
  }))
  const switched = keepSwitch ? placed.filter((node) => describeNode(node, modules)?.params.some((spec) => spec.id === ACTIVE_PARAM) === true) : []
  const activePort = paramPortId(ACTIVE_PARAM)
  const intoSwitch = (connection: PatchConnection): boolean => keepSwitch && connection.to.node === useId && connection.to.port === activePort

  // Every wire but the use's own switch's, moved to the inner ports (null for one into or out of a port the module lacks).
  const moved = patch.connections.map((connection): PatchConnection | null => {
    if (intoSwitch(connection)) return null
    if (connection.to.node === useId) {
      const port = definition.inputs.find((candidate) => candidate.id === connection.to.port)
      return port ? rewire(connection, { to: { node: inner(port.inner.node), port: port.inner.port } }) : null
    }
    if (connection.from.node === useId) {
      const port = definition.outputs.find((candidate) => candidate.id === connection.from.port)
      return port ? rewire(connection, { from: { node: inner(port.inner.node), port: port.inner.port } }) : null
    }
    return connection
  })
  const insides = definition.patch.connections.map((connection) =>
    rewire(connection, {
      id: newId(connection.id, 'wire'),
      from: { node: inner(connection.from.node), port: connection.from.port },
      to: { node: inner(connection.to.node), port: connection.to.port },
    }),
  )
  // The inner switches no wire binds once the use is gone: only those take the use's off and its wire.
  const bound = new Set([...moved, ...insides].flatMap((connection) => (connection && connection.to.port === activePort && connection.role !== 'route' ? [connection.to.node] : [])))
  const free = switched.filter((node) => !bound.has(node.id))
  const copies = keepSwitch ? placed.map((node) => (switched.includes(node) ? withUseSwitch(node, use, modules, !bound.has(node.id)) : node)) : placed

  const connections: PatchConnection[] = []
  patch.connections.forEach((connection, index) => {
    if (intoSwitch(connection)) {
      for (const node of free) connections.push(rewire(connection, { id: newId(`${connection.id}/${node.id}`, 'wire'), to: { node: node.id, port: activePort } }))
    } else {
      const wire = moved[index]
      if (wire) connections.push(wire)
    }
  })
  connections.push(...insides)
  return { ...patch, nodes: [...others, ...copies], connections }
}

/**
 * The patch with every module use replaced by its contents (recursively), which is what the engine plays.
 * Inner node ids are `<use id>/<inner id>`, so the same knob keeps the same id from edit to edit and a
 * parameter change reaches the engine as a plain parameter change.
 */
export const flattenPatch = (patch: Patch, modules: ModuleLibrary): Patch => expandUses(patch, modules)

/** `flattenPatch`, handing each use to `visit` as it is expanded: with its flat id and the values its outer uses' knobs gave it. */
const expandUses = (patch: Patch, modules: ModuleLibrary, visit?: (use: PatchNode) => void): Patch => {
  if (!patch.nodes.some((node) => node.type === MODULE_NODE_TYPE)) return patch

  let flat: Patch = { nodes: patch.nodes, connections: patch.connections }
  for (let expansions = 0; expansions < MAX_EXPANSIONS; expansions++) {
    const use = flat.nodes.find((node) => node.type === MODULE_NODE_TYPE)
    if (!use) return flat
    visit?.(use)
    flat = expandModuleUse(flat, use.id, modules, (innerId) => `${use.id}/${innerId}`)
  }
  // Only reachable with a module that contains itself: drop what is left rather than loop.
  return {
    nodes: flat.nodes.filter((node) => node.type !== MODULE_NODE_TYPE),
    connections: flat.connections.filter((c) => !isModuleNode(flat, c.from.node) && !isModuleNode(flat, c.to.node)),
  }
}

/**
 * The `active` value of every module use of the patch, at any depth, by its flat id (`outer/use`) as `flattenPatch` gives inner ids:
 * the use's own stored value, or an outer knob's that exposes it, and 1 (on) where none is stored. The flat patch has no use, so this
 * is what the diff sends a use's switch from (`track/setParam` on its flat id), until I4b step 4's scopes carry it.
 */
export const useSwitches = (patch: Patch, modules: ModuleLibrary): ReadonlyMap<string, number> => {
  const found = new Map<string, number>()
  expandUses(patch, modules, (use) => found.set(use.id, use.params[ACTIVE_PARAM] ?? ACTIVE_SPEC.default))
  return found
}

const isModuleNode = (patch: Patch, id: string): boolean =>
  patch.nodes.find((node) => node.id === id)?.type === MODULE_NODE_TYPE

/** Replaces a use by an independent copy of its contents with fresh ids: the "make this one mine" operation. */
export const unlinkModuleUse = (patch: Patch, useId: string, modules: ModuleLibrary): Patch =>
  expandModuleUse(patch, useId, modules, (_innerId, kind) => createId(kind === 'wire' ? 'wire' : 'node'), true)

/** Module ids a definition uses directly. */
export const modulesUsedBy = (definition: ModuleDefinition): string[] => [
  ...new Set(definition.patch.nodes.flatMap((node) => (node.moduleId ? [node.moduleId] : []))),
]

/** True when `candidate` is `host` or contains it, at any depth: placing it inside `host` would loop. */
export const containsModule = (modules: ModuleLibrary, candidate: string, host: string, seen = new Set<string>()): boolean => {
  if (candidate === host) return true
  if (seen.has(candidate)) return false
  seen.add(candidate)
  const definition = findModule(modules, candidate)
  return definition ? modulesUsedBy(definition).some((child) => containsModule(modules, child, host, seen)) : false
}
