import { type PortMeaning, findNodeDefinition, instanceMeaning, meaningPolarity, paramMeaning } from '../dsp'
import { connect, socketParam, takesRoute } from './edit'
import { MODULE_NODE_TYPE, type ModuleDefinition, type ModuleLibrary } from './module-types'
import { type NodeDomain, describeNode, findModule, moduleDomain } from './node-shape'
import type { Patch, PatchConnection, PortRef, RoutePolarity } from './types'

/** What a route starts at when the patcher draws one (ADR-0004 rule 8): half the parameter's travel. */
export const DRAWN_ROUTE_DEPTH = 0.5

/** How far a module's output is followed inside nested modules; a malformed library cannot loop. */
const MAX_NESTING = 32

/**
 * The node and output port that make a port's signal, looking through the outputs of module uses: a use's output is the
 * inner port it points at. Undefined for a port that does not exist.
 */
const originOf = (patch: Patch, ref: PortRef, modules: ModuleLibrary, nesting = 0): { patch: Patch; ref: PortRef } | undefined => {
  const node = patch.nodes.find((candidate) => candidate.id === ref.node)
  if (!node || nesting > MAX_NESTING) return undefined
  if (node.type !== MODULE_NODE_TYPE) return { patch, ref }
  const definition = findModule(modules, node.moduleId)
  const inner = definition?.outputs.find((port) => port.id === ref.port)?.inner
  return definition && inner ? originOf(definition.patch, inner, modules, nesting + 1) : undefined
}

/**
 * Whether a wire from this output is a control's: the output of a control node (a knob, a slider, a pad, a switch, a
 * selector: the nodes with a `panelKind`), or of a module use whose output is one. Such a wire sets a parameter, as a panel
 * knob always has; any other source modulates it.
 */
export const isControlSource = (patch: Patch, from: PortRef, modules: ModuleLibrary = []): boolean => {
  const origin = originOf(patch, from, modules)
  const node = origin?.patch.nodes.find((candidate) => candidate.id === origin.ref.node)
  return node !== undefined && describeNode(node, modules)?.panelKind !== undefined
}

/** What this output carries (ADR-0003), looking through module uses; undefined for a port that does not exist. */
export const sourceMeaning = (patch: Patch, from: PortRef, modules: ModuleLibrary = []): PortMeaning | undefined => {
  const origin = originOf(patch, from, modules)
  const node = origin?.patch.nodes.find((candidate) => candidate.id === origin.ref.node)
  const definition = node && findNodeDefinition(node.type)
  const port = definition?.outputs.find((candidate) => candidate.id === origin?.ref.port)
  return definition && node && port ? instanceMeaning(definition, port, node.params) : undefined
}

/**
 * The polarity a route from this output takes when it names none (ADR-0004 rule 2, from what the output carries,
 * ADR-0003): `null` for a source read raw (`pitch`, `value`), and for a port that does not exist.
 */
export const sourcePolarity = (patch: Patch, from: PortRef, modules: ModuleLibrary = []): RoutePolarity | null => {
  const meaning = sourceMeaning(patch, from, modules)
  return meaning === undefined ? null : meaningPolarity(meaning)
}

/**
 * The kind of graph a wire is drawn in, as far as routes go (ADR-0004 rule 8): the owner's graph's (`notes` for a track's
 * note graph), or, inside a module definition, `notes` for a note module (one that holds a note node, `moduleDomain`
 * `notes`), which takes no route wherever it is used, and `audio` for any other: a module of sound, and one of controls and
 * math only, whose routes play where it is used in a sound graph (`routesIgnoredInNotes`).
 */
export const wiringDomain = (patch: Patch, modules: ModuleLibrary, owner: NodeDomain | undefined, definition?: ModuleDefinition): NodeDomain | undefined =>
  definition ? (moduleDomain({ ...definition, patch }, modules) === 'notes' ? 'notes' : 'audio') : owner

/**
 * Whether the routes of this patch are read as no wire in some of the places it plays (ADR-0004 rule 8): inside a module of
 * controls and math only (`moduleDomain` undefined), which takes routes like a module of sound, and which a note graph may
 * also use, where `engineNoteGraph` drops them. False outside a module, and in a module of sound or of notes.
 */
export const routesIgnoredInNotes = (patch: Patch, modules: ModuleLibrary, definition?: ModuleDefinition): boolean =>
  definition !== undefined && moduleDomain({ ...definition, patch }, modules) === undefined

/**
 * Whether a port is a parameter's own socket on a node of this patch. A module use's input that leads to a socket inside is
 * not: it is one of the use's ports (ADR-0004 rule 8 speaks of sockets), and the property editor has no row for it.
 */
const ownSocket = (patch: Patch, to: PortRef, modules: ModuleLibrary): boolean => {
  const node = patch.nodes.find((candidate) => candidate.id === to.node)
  return node !== undefined && node.type !== MODULE_NODE_TYPE && socketParam(patch, to, modules) !== undefined
}

/**
 * Whether a wire carries a pitch into a pitch parameter's socket (ADR-0004 rule 8; I3b decision 15): an output that carries
 * `pitch` (the Note node's Pitch, *Hz → MIDI*, through module uses) into a pitch parameter (ADR-0003: one shown as a note). The
 * pitch is the parameter's value there, so the wire sets it: a route would add to the stored pitch instead of setting it.
 */
export const isPitchIntoPitch = (patch: Patch, from: PortRef, to: PortRef, modules: ModuleLibrary = []): boolean => {
  const spec = socketParam(patch, to, modules)
  return spec !== undefined && paramMeaning(spec) === 'pitch' && sourceMeaning(patch, from, modules) === 'pitch'
}

export interface DrawOptions {
  /** Needed for wires to and from module uses. */
  readonly modules?: ModuleLibrary
  /** The kind of graph the patch is (`notes`: no routes). Absent: not a note graph. */
  readonly domain?: NodeDomain
  readonly id?: string
}

/**
 * What a wire drawn between these ports is (ADR-0004 rule 8): a route when it ends at a parameter's socket that takes
 * one and starts anywhere but at a control or, into a pitch parameter, at a pitch (`isPitchIntoPitch`); a binding in every
 * other case. A parameter that takes bindings only (`bindingsOnly`, a math operand), a note graph's, an ordinary input, a
 * module use's input, a wire from a control and a pitch into a pitch are bindings: the drop makes the wire it always made
 * there, and is never refused for it.
 */
export const drawnRole = (patch: Patch, from: PortRef, to: PortRef, options: DrawOptions = {}): 'route' | 'binding' => {
  const modules = options.modules ?? []
  return ownSocket(patch, to, modules) && !isControlSource(patch, from, modules) && !isPitchIntoPitch(patch, from, to, modules) && takesRoute(patch, to, modules, options.domain)
    ? 'route'
    : 'binding'
}

/**
 * The patch with the wire the patcher draws between two ports: `connect` with the role `drawnRole` gives it, and a
 * route at `DRAWN_ROUTE_DEPTH` with the source's own polarity. The same patch when `connect` refuses the wire.
 */
export const drawWire = (patch: Patch, from: PortRef, to: PortRef, options: DrawOptions = {}): Patch =>
  drawnRole(patch, from, to, options) === 'route'
    ? connect(patch, from, to, { ...options, role: 'route', depth: DRAWN_ROUTE_DEPTH })
    : connect(patch, from, to, options)

const withWire = (patch: Patch, wireId: string, change: (wire: PatchConnection) => PatchConnection): Patch => {
  const wire = patch.connections.find((candidate) => candidate.id === wireId)
  if (!wire) return patch
  const changed = change(wire)
  return changed === wire ? patch : { ...patch, connections: patch.connections.map((candidate) => (candidate === wire ? changed : candidate)) }
}

/**
 * Makes a wire into a parameter's socket a route (at `DRAWN_ROUTE_DEPTH`, with the source's own polarity) or a binding
 * (which drops the depth and the polarity). The same patch when it already is one, when the wire is not there, and when
 * a route is asked of a socket that takes none or of a module use's input. A route added next to a binding keeps adding; a binding made from a route
 * sets the base as bindings do, so the parameter's knob stops being its own value.
 */
export const setWireRole = (patch: Patch, wireId: string, role: 'route' | 'binding', options: Pick<DrawOptions, 'modules' | 'domain'> = {}): Patch =>
  withWire(patch, wireId, (wire) => {
    if (role === 'binding') {
      if (wire.role !== 'route') return wire
      const { role: _role, depth: _depth, polarity: _polarity, ...binding } = wire
      return binding
    }
    if (wire.role === 'route' || !ownSocket(patch, wire.to, options.modules ?? []) || !takesRoute(patch, wire.to, options.modules ?? [], options.domain)) return wire
    return { ...wire, role: 'route', depth: DRAWN_ROUTE_DEPTH }
  })

/** A route's polarity, or `undefined` for the source's own. A binding keeps no polarity, so it is left as it is. */
export const setRoutePolarity = (patch: Patch, wireId: string, polarity: RoutePolarity | undefined): Patch =>
  withWire(patch, wireId, (wire) => {
    if (wire.role !== 'route' || wire.polarity === polarity) return wire
    const { polarity: _polarity, ...rest } = wire
    return polarity === undefined ? rest : { ...rest, polarity }
  })
