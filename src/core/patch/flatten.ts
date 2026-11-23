import { ACTIVE_PARAM, ACTIVE_SPEC, paramPortId } from '../dsp'
import { createId } from '../shared'
import { MODULE_NODE_TYPE, type ModuleBypassPair, type ModuleDefinition, type ModuleLibrary } from './module-types'
import { controlParamKey, moduleControls } from './module-controls'
import { rewire } from './edit'
import { bypassPairs, describeNode, findModule } from './node-shape'
import type { Patch, PatchConnection, PatchNode, PortRef } from './types'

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

/**
 * `flattenPatch`, handing each use to `visit` as it is expanded: with its flat id and the values its outer uses' knobs gave it, and the
 * patch as flattened so far (the use still in it, with the wires into it).
 */
const expandUses = (patch: Patch, modules: ModuleLibrary, visit?: (use: PatchNode, flat: Patch) => void): Patch => {
  if (!patch.nodes.some((node) => node.type === MODULE_NODE_TYPE)) return patch

  let flat: Patch = { nodes: patch.nodes, connections: patch.connections }
  for (let expansions = 0; expansions < MAX_EXPANSIONS; expansions++) {
    const use = flat.nodes.find((node) => node.type === MODULE_NODE_TYPE)
    if (!use) return flat
    visit?.(use, flat)
    flat = expandModuleUse(flat, use.id, modules, (innerId) => `${use.id}/${innerId}`)
  }
  // Only reachable with a module that contains itself: drop what is left rather than loop.
  return {
    nodes: flat.nodes.filter((node) => node.type !== MODULE_NODE_TYPE),
    connections: flat.connections.filter((c) => !isModuleNode(flat, c.from.node) && !isModuleNode(flat, c.to.node)),
  }
}

/**
 * A module use as the engine plays it (ADR-0008 rules 12 to 18, I4b decision 4): a scope beside the flat patch, which keeps no use.
 * Its members are the flat nodes whose id starts with its own and a `/`, at any depth. Ports are given by their inner ends in the flat
 * patch (a port of a use inside it resolved to the node inside that use).
 */
export interface UseScope {
  /** Its flat id (`outer/use`), the prefix of its members' ids. */
  readonly id: string
  readonly moduleId: string
  /** Its `active` value: its own stored value, or an outer knob's that exposes it; 1 (on) where none is stored. */
  readonly active: number
  readonly whenInactive?: 'bypass'
  /** The wires into its `param:active` socket (bindings only), their sources as in the flat patch; `to` is the use's socket. */
  readonly sockets: readonly PatchConnection[]
  /** Each input port, its inner end, and the outer sources wired to it (in the flat patch, from outside the use). */
  readonly inputs: ReadonlyArray<{ readonly port: string; readonly inner: PortRef; readonly sources: readonly PortRef[] }>
  /** Each output port and its inner end: the inner node's output that the use's readers outside read. */
  readonly outputs: ReadonlyArray<{ readonly port: string; readonly inner: PortRef }>
  /** Its bypass pairs (the definition's, or the default pair: `bypassPairs`), by port id. */
  readonly bypass: readonly ModuleBypassPair[]
}

/** A patch flattened (`flattenPatch`, the same object) and the scopes of its uses, outermost first (`UseScope`). */
export interface ScopedPatch {
  readonly patch: Patch
  readonly scopes: readonly UseScope[]
}

/** A port of the use `id` of `definition` as the flat patch has it: its inner end, through every use inside it. */
const innerEnd = (id: string, definition: ModuleDefinition, port: string, direction: 'inputs' | 'outputs', modules: ModuleLibrary, depth = 0): PortRef | null => {
  const found = definition[direction].find((candidate) => candidate.id === port)
  if (!found || depth > MAX_EXPANSIONS) return null
  const node = definition.patch.nodes.find((candidate) => candidate.id === found.inner.node)
  const flatId = `${id}/${found.inner.node}`
  if (node?.type !== MODULE_NODE_TYPE) return { node: flatId, port: found.inner.port }
  const inner = findModule(modules, node.moduleId)
  return inner ? innerEnd(flatId, inner, found.inner.port, direction, modules, depth + 1) : null
}

/** A wire's source as the flat patch will have it: a use's output resolved to the node inside it. */
const flatSource = (flat: Patch, from: PortRef, modules: ModuleLibrary): PortRef | null => {
  const node = flat.nodes.find((candidate) => candidate.id === from.node)
  if (node?.type !== MODULE_NODE_TYPE) return from
  const definition = findModule(modules, node.moduleId)
  return definition ? innerEnd(node.id, definition, from.port, 'outputs', modules) : null
}

/**
 * Each flat graph made from a graph with uses to hold a value no use can (`markFlattened`), the graph it came from, and the `active` values
 * set on its uses since (by flat id).
 */
const flattenedFrom = new WeakMap<Patch, { readonly from: Patch; readonly actives: ReadonlyMap<string, number> }>()
const NO_ACTIVES: ReadonlyMap<string, number> = new Map()

/**
 * `flat` is `from` flattened (`flattenPatch`) and then edited by value only (a control value written into an inner node: `effective.ts`),
 * or such a graph edited again: `flattenScopes` takes its uses' scopes from the graph it came from, with the `active` values `actives` sets
 * (a control value on a use inside another, which no node of the flat graph holds). Changes nothing of either.
 */
export const markFlattened = (flat: Patch, from: Patch, actives: ReadonlyMap<string, number> = NO_ACTIVES): void => {
  if (flat === from) return
  const before = flattenedFrom.get(from)
  const merged = before === undefined ? actives : actives.size === 0 ? before.actives : new Map([...before.actives, ...actives])
  flattenedFrom.set(flat, { from: before?.from ?? from, actives: merged })
}

/**
 * The flat patch (`flattenPatch`, unchanged) and, beside it, each use as a scope (`UseScope`, I4b decision 4): what the plan compiles a
 * use's switch, its boundary points and its bypass pairs from. A wire into a use's `param:active`, which the flat patch drops (the
 * definition lists no such port), is kept here as the scope's socket wire.
 */
export const flattenScopes = (patch: Patch, modules: ModuleLibrary): ScopedPatch => {
  // A graph flattened to take a control value (`markFlattened`) has its scopes in the graph it came from (the flat ids are the same), with
  // the uses' `active` values set on it.
  const origin = flattenedFrom.get(patch)
  if (origin !== undefined) {
    const scopes = flattenScopes(origin.from, modules).scopes
    return { patch, scopes: origin.actives.size === 0 ? scopes : scopes.map((scope) => (origin.actives.has(scope.id) ? { ...scope, active: origin.actives.get(scope.id) as number } : scope)) }
  }
  const found: Array<{ use: PatchNode; definition: ModuleDefinition; sockets: PatchConnection[] }> = []
  const activePort = paramPortId(ACTIVE_PARAM)
  const flat = expandUses(patch, modules, (use, current) => {
    const definition = findModule(modules, use.moduleId)
    if (!definition) return
    const sockets: PatchConnection[] = []
    for (const connection of current.connections) {
      if (connection.to.node !== use.id || connection.to.port !== activePort || connection.role === 'route') continue
      const from = flatSource(current, connection.from, modules)
      if (from) sockets.push({ ...connection, from })
    }
    found.push({ use, definition, sockets })
  })
  if (found.length === 0) return { patch: flat, scopes: [] }
  const ids = new Set(flat.nodes.map((node) => node.id))
  const scopes = found.map(({ use, definition, sockets }): UseScope => {
    const inside = (node: string): boolean => node.startsWith(`${use.id}/`)
    const inputs = definition.inputs.flatMap((port) => {
      const inner = innerEnd(use.id, definition, port.id, 'inputs', modules)
      if (!inner || !ids.has(inner.node)) return []
      const sources = flat.connections.filter((c) => c.to.node === inner.node && c.to.port === inner.port && !inside(c.from.node)).map((c) => c.from)
      return [{ port: port.id, inner, sources }]
    })
    const outputs = definition.outputs.flatMap((port) => {
      const inner = innerEnd(use.id, definition, port.id, 'outputs', modules)
      return inner && ids.has(inner.node) ? [{ port: port.id, inner }] : []
    })
    return {
      id: use.id,
      moduleId: definition.id,
      active: use.params[ACTIVE_PARAM] ?? ACTIVE_SPEC.default,
      ...(use.whenInactive === 'bypass' ? { whenInactive: 'bypass' as const } : {}),
      sockets: sockets.filter((wire) => ids.has(wire.from.node)),
      inputs,
      outputs,
      bypass: bypassPairs(definition, modules),
    }
  })
  return { patch: flat, scopes }
}

/**
 * The `active` value of every module use of the patch, at any depth, by its flat id (`outer/use`) as `flattenPatch` gives inner ids:
 * the use's own stored value, or an outer knob's that exposes it, and 1 (on) where none is stored (`UseScope.active`).
 */
export const useSwitches = (patch: Patch, modules: ModuleLibrary): ReadonlyMap<string, number> => switchesOf(flattenScopes(patch, modules).scopes)

/** `useSwitches` of scopes already found. */
export const switchesOf = (scopes: readonly UseScope[]): ReadonlyMap<string, number> => new Map(scopes.map((scope) => [scope.id, scope.active]))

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
