import { ACTIVE_PARAM, ACTIVE_SPEC, MAX_CHANNELS, type ParamSpec, defaultValues, paramPortId } from '../dsp'
import { createId } from '../shared'
import { isDownstream } from './graph'
import { MODULE_NODE_TYPE, type ModuleLibrary } from './module-types'
import { type NodeDomain, describeNode, findModule, kindsConnect } from './node-shape'
import { type ControlDisplay, type Patch, type PatchConnection, type PatchNode, type PortRef, ROUTE_POLARITIES, type RoutePolarity } from './types'

export const MAX_NODE_NAME = 60
export const MAX_UNIT = 16

/** Every parameter's default but `active`, which is never filled (absent is on; ADR-0008 rule 1). */
const defaultParams = (type: string): Record<string, number> => {
  const shape = describeNode({ id: '', type, x: 0, y: 0, params: {} })
  if (!shape) throw new Error(`Unknown node type: ${type}`)
  return defaultValues(shape.params)
}

export const createNode = (type: string, x: number, y: number): PatchNode => ({
  id: createId('node'),
  type,
  x,
  y,
  params: defaultParams(type),
})

export const addNode = (patch: Patch, node: PatchNode): Patch => ({
  ...patch,
  nodes: [...patch.nodes, node],
})

export const removeNode = (patch: Patch, nodeId: string): Patch => ({
  ...patch,
  nodes: patch.nodes.filter((node) => node.id !== nodeId),
  connections: patch.connections.filter(({ from, to }) => from.node !== nodeId && to.node !== nodeId),
})

/** Points a sample-playing node at a library sample (or none). */
export const setNodeSample = (patch: Patch, nodeId: string, sampleId: string | null): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) => {
    if (node.id !== nodeId) return node
    const { sampleId: _previous, ...rest } = node
    return sampleId === null ? rest : { ...rest, sampleId }
  }),
})

/** Clears every node's reference to a sample (when it is removed from the library). */
export const clearSampleReferences = (patch: Patch, sampleId: string): Patch =>
  patch.nodes.some((node) => node.sampleId === sampleId)
    ? {
        ...patch,
        nodes: patch.nodes.map((node) => {
          if (node.sampleId !== sampleId) return node
          const { sampleId: _removed, ...rest } = node
          return rest
        }),
      }
    : patch

/** Points every node that plays sample `from` at sample `to` (when an edit replaces it); no use keeps the same patch. */
export const replaceSampleReferences = (patch: Patch, from: string, to: string): Patch =>
  patch.nodes.some((node) => node.sampleId === from)
    ? { ...patch, nodes: patch.nodes.map((node) => (node.sampleId === from ? { ...node, sampleId: to } : node)) }
    : patch

/** Points a `trackNotes` node at a track (or none). */
export const setNodeTrack = (patch: Patch, nodeId: string, trackId: string | null): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) => {
    if (node.id !== nodeId) return node
    const { trackId: _previous, ...rest } = node
    return trackId === null ? rest : { ...rest, trackId }
  }),
})

/** Points a *Tuning* node at one of the project's tuning files (or none, which is 12-TET). */
export const setNodeTuning = (patch: Patch, nodeId: string, tuningId: string | null): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) => {
    if (node.id !== nodeId) return node
    const { tuningId: _previous, ...rest } = node
    return tuningId === null ? rest : { ...rest, tuningId }
  }),
})

/** Clears every node's reference to a track (when it is removed from the project). */
export const clearTrackReferences = (patch: Patch, trackId: string): Patch =>
  patch.nodes.some((node) => node.trackId === trackId)
    ? {
        ...patch,
        nodes: patch.nodes.map((node) => {
          if (node.trackId !== trackId) return node
          const { trackId: _removed, ...rest } = node
          return rest
        }),
      }
    : patch

/** Names a node; an empty or blank name goes back to the default. The same patch when nothing changes. */
export const setNodeName = (patch: Patch, nodeId: string, name: string): Patch => {
  const wanted = name.trim().slice(0, MAX_NODE_NAME)
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || (node.name ?? '') === wanted) return patch
  const { name: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (wanted === '' ? rest : { ...rest, name: wanted }) : candidate)) }
}

/** Keeps a node's settings out of randomizing (`locked`). The same patch when nothing changes. */
export const setNodeLocked = (patch: Patch, nodeId: string, locked: boolean): Patch => {
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || (node.locked === true) === locked) return patch
  const { locked: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (locked ? { ...rest, locked: true as const } : rest) : candidate)) }
}

/** Sets the unit of a control node's value (`unit`; for an XY pad's y axis `unitY`). Blank removes it; the same patch when nothing changes. */
export const setNodeUnit = (patch: Patch, nodeId: string, field: 'unit' | 'unitY', text: string): Patch => {
  const wanted = text.trim().slice(0, MAX_UNIT)
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || (node[field] ?? '') === wanted) return patch
  const { [field]: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (wanted === '' ? rest : { ...rest, [field]: wanted }) : candidate)) }
}

/** How a *Control* is drawn on the panel; a knob (the default) is stored as nothing. The same patch when nothing changes. */
export const setNodeDisplay = (patch: Patch, nodeId: string, display: ControlDisplay): Patch => {
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || (node.display ?? 'knob') === display) return patch
  const { display: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (display === 'knob' ? rest : { ...rest, display }) : candidate)) }
}

/**
 * What a node or module use does while its switch is off (ADR-0008 rule 2): `bypass`, or `undefined` for off (stored as nothing).
 * The same patch when nothing changes.
 */
export const setNodeWhenInactive = (patch: Patch, nodeId: string, whenInactive: 'bypass' | undefined): Patch => {
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node || node.whenInactive === whenInactive) return patch
  const { whenInactive: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (whenInactive === undefined ? rest : { ...rest, whenInactive }) : candidate)) }
}

/** The three states of a switch as the UI sets them: on, off, or off and bypassed (ADR-0008 rule 2). */
export type NodePower = 'on' | 'off' | 'bypass'

/** A node's or a use's power as the patch stores it: on unless `active` is stored off, then bypassed where `whenInactive` says so. */
export const nodePower = (node: PatchNode): NodePower => ((node.params[ACTIVE_PARAM] ?? ACTIVE_SPEC.default) > 0.5 ? 'on' : node.whenInactive === 'bypass' ? 'bypass' : 'off')

/**
 * Sets a node's or a use's switch as the UI's tri-state does (ADR-0008 rule 2): `active`, and when off the `whenInactive` choice; on
 * leaves `whenInactive` as it is, for a wire that switches the part off. `active` is stored once set (never removed). The same patch
 * when nothing changes.
 */
export const setNodePower = (patch: Patch, nodeId: string, power: NodePower): Patch => {
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  if (!node) return patch
  const active = power === 'on' ? 1 : 0
  const withActive = node.params[ACTIVE_PARAM] === active ? patch : setNodeParam(patch, nodeId, ACTIVE_PARAM, active)
  return power === 'on' ? withActive : setNodeWhenInactive(withActive, nodeId, power === 'bypass' ? 'bypass' : undefined)
}

/**
 * Sets a node's channel override (ADR-0006 rule 6): a whole count from 1 to `MAX_CHANNELS` fixes what it runs at, undefined
 * is auto. Every wire stays, since widths always connect (a wider signal into a narrower input is downmixed). The same patch
 * when nothing changes, on a node the override does not apply to (`hasChannelOverride`), or for a count out of range.
 */
export const setNodeChannels = (patch: Patch, nodeId: string, channels: number | undefined, modules: ModuleLibrary = []): Patch => {
  const node = patch.nodes.find((candidate) => candidate.id === nodeId)
  const valid = channels === undefined || (Number.isInteger(channels) && channels >= 1 && channels <= MAX_CHANNELS)
  if (!node || !valid || node.channels === channels || describeNode(node, modules)?.hasChannelOverride !== true) return patch
  const { channels: _previous, ...rest } = node
  return { ...patch, nodes: patch.nodes.map((candidate) => (candidate === node ? (channels === undefined ? rest : { ...rest, channels }) : candidate)) }
}

export const moveNode = (patch: Patch, nodeId: string, x: number, y: number): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) => (node.id === nodeId ? { ...node, x, y } : node)),
})

export const setNodeParam = (
  patch: Patch,
  nodeId: string,
  paramId: string,
  value: number,
): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) =>
    node.id === nodeId ? { ...node, params: { ...node.params, [paramId]: value } } : node,
  ),
})

const findPort = (patch: Patch, ref: PortRef, direction: 'inputs' | 'outputs', modules: ModuleLibrary) => {
  const node = patch.nodes.find((candidate) => candidate.id === ref.node)
  return node && describeNode(node, modules)?.[direction].find((port) => port.id === ref.port)
}

/** The fields a route adds to a wire. A binding has none. */
export interface RouteFields {
  readonly role?: 'route'
  readonly depth?: number
  readonly polarity?: RoutePolarity
}

/** A route's depth as stored: from -1 to 1, and 0 when it is missing or not a number (and never -0, which a file would read back as 0). */
export const routeDepth = (depth: unknown): number => (typeof depth === 'number' && Number.isFinite(depth) ? Math.min(1, Math.max(-1, depth)) || 0 : 0)

const validPolarity = (polarity: unknown): polarity is RoutePolarity => ROUTE_POLARITIES.includes(polarity as RoutePolarity)

/** The route fields of a wire as they are kept: nothing for a binding, however much it was given. */
const routeFields = (wire: RouteFields): RouteFields =>
  wire.role === 'route' ? { role: 'route', depth: routeDepth(wire.depth), ...(validPolarity(wire.polarity) ? { polarity: wire.polarity } : {}) } : {}

/**
 * The graph without its routes (the same object when it has none). A note graph's parameters are set, not modulated, so what
 * brings wires into one from elsewhere (pasting nodes copied from a graph of sound, unlinking a use of a module of controls and
 * math only, whose routes play where it is used in a sound graph) leaves them behind, rather than carry what the file would drop
 * on its next load; so does a note module, one that holds a note node (`takesRoutesAt`).
 */
export const withoutRoutes = <T extends { readonly connections: readonly PatchConnection[] }>(graph: T): T =>
  graph.connections.some((wire) => wire.role === 'route') ? { ...graph, connections: graph.connections.filter((wire) => wire.role !== 'route') } : graph

/**
 * The wire with other ends (and, when given, another id) and everything else it has: the one way to copy a wire, so a
 * route's fields are never lost by a place that rebuilds wires (paste, library copies, module expansion).
 */
export const rewire = (wire: PatchConnection, ends: { readonly id?: string; readonly from?: PortRef; readonly to?: PortRef }): PatchConnection => ({
  id: ends.id ?? wire.id,
  from: ends.from ?? wire.from,
  to: ends.to ?? wire.to,
  ...routeFields(wire),
})

/** The patch with a route's depth changed, by its wire's id (`track/setRouteDepth`); a binding or an unknown id leaves it as it is. */
export const withRouteDepth = (patch: Patch, wireId: string, depth: number): Patch => ({
  ...patch,
  connections: patch.connections.map((wire) => (wire.id === wireId && wire.role === 'route' ? { ...wire, depth: routeDepth(depth) } : wire)),
})

/**
 * What a wire adds to a signature's tuple of `[from, port, to, port]`: nothing for a binding, so a graph without routes
 * has the signature it always had, and `'route', polarity` (`null` for the source's own) for a route. Depth is a value,
 * not part of what a graph is.
 */
export const routeTail = (wire: RouteFields): readonly [] | readonly ['route', RoutePolarity | null] =>
  wire.role === 'route' ? ['route', validPolarity(wire.polarity) ? wire.polarity : null] : []

/** The parameter a port of the patch is the socket of, looking through a module use's input to the node inside; undefined for any other port. */
export const socketParam = (patch: Patch, ref: PortRef, modules: ModuleLibrary, depth = 0): ParamSpec | undefined => {
  const node = patch.nodes.find((candidate) => candidate.id === ref.node)
  if (!node || depth > 32) return undefined
  if (node.type === MODULE_NODE_TYPE) {
    // A use's own socket: its `active` (ADR-0008 rule 12), which no inner port stands for.
    if (ref.port === paramPortId(ACTIVE_PARAM)) return ACTIVE_SPEC
    const definition = findModule(modules, node.moduleId)
    const inner = definition?.inputs.find((port) => port.id === ref.port)?.inner
    return definition && inner ? socketParam(definition.patch, inner, modules, depth + 1) : undefined
  }
  const shape = describeNode(node, modules)
  const param = shape?.inputs.find((port) => port.id === ref.port)?.param
  return param === undefined ? undefined : shape?.params.find((spec) => spec.id === param)
}

/**
 * A route adds to a parameter's base, so it needs a socket that has one, in a graph of sound: a note graph's parameters are set,
 * not modulated. The graph's domain is the caller's to say (a track's note graph is one by where it is kept, not by its nodes;
 * inside a module definition the patcher asks `wiringDomain`, so a note-domain module's sockets take bindings only).
 */
export const takesRoute = (patch: Patch, to: PortRef, modules: ModuleLibrary, domain: NodeDomain | undefined): boolean => {
  const spec = socketParam(patch, to, modules)
  return domain !== 'notes' && spec !== undefined && spec.bindingsOnly !== true
}

/** What a new wire is: a route has a `role` and goes only into a graph that is not a note graph (`domain: 'notes'` says it is one). */
export interface NewWire {
  readonly role?: 'route'
  readonly domain?: NodeDomain
}

/**
 * An output port may feed any number of inputs; an input sums all of its sources. Two ports have one wire between them
 * whatever its role, and a `route` is only for a parameter socket that takes one.
 */
export const canConnect = (patch: Patch, from: PortRef, to: PortRef, modules: ModuleLibrary = [], wire: NewWire = {}): boolean => {
  if (from.node === to.node) return false
  const source = findPort(patch, from, 'outputs', modules)
  const target = findPort(patch, to, 'inputs', modules)
  if (!source || !target) return false
  if (!kindsConnect(source.kind, target.kind)) return false
  const duplicate = patch.connections.some(
    (c) =>
      c.from.node === from.node &&
      c.from.port === from.port &&
      c.to.node === to.node &&
      c.to.port === to.port,
  )
  return !duplicate && !isDownstream(patch, to.node, from.node) && (wire.role !== 'route' || takesRoute(patch, to, modules, wire.domain))
}

export interface ConnectOptions extends RouteFields {
  /** The kind of graph the patch is, so a route into a note graph is refused. Absent: not a note graph. */
  readonly domain?: NodeDomain
  readonly id?: string
  /** Needed to connect to ports of module uses. */
  readonly modules?: ModuleLibrary
}

/** Adds a connection, or returns the patch unchanged when it is not allowed. `role: 'route'` makes it a route, with the given depth and polarity. */
export const connect = (patch: Patch, from: PortRef, to: PortRef, options: ConnectOptions = {}): Patch =>
  canConnect(patch, from, to, options.modules, options)
    ? { ...patch, connections: [...patch.connections, { id: options.id ?? createId('wire'), from, to, ...routeFields(options) }] }
    : patch

export const disconnect = (patch: Patch, connectionId: string): Patch => ({
  ...patch,
  connections: patch.connections.filter((connection) => connection.id !== connectionId),
})
