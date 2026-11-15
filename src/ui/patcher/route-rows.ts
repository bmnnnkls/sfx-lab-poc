import {
  type ModuleLibrary,
  type NodeDomain,
  type NodeShape,
  type ParamSpec,
  type Patch,
  type RoutePolarity,
  isControlSource,
  routeDepth,
  sourceMeaning,
  sourcePolarity,
  takesRoute,
  describeNode,
} from '@core'
import { isLogarithmic } from '../shared/param-scale'

/** One wire into a parameter's socket as the property editor lists it. */
export interface WireRow {
  readonly id: string
  /** Where it comes from: the source's title, and its output's label when the node has more than one. */
  readonly source: string
  /** A route adds to the parameter's value; a binding replaces it. */
  readonly route: boolean
  /** In units of the parameter's travel, from -1 to 1 (a binding has none). */
  readonly depth: number
  /** What the route names, or `undefined` for its source's own. */
  readonly polarity?: RoutePolarity
  /** What the source's own comes to: `null` when the source is read raw. */
  readonly autoPolarity: RoutePolarity | null
  /** The source carries a pitch (a note number), which a route adds raw: the row warns, since key tracking is a parameter (ADR-0004 rule 2). */
  readonly pitchSource: boolean
  /** The socket takes a route here. A route listed where it does not (a note graph's or a note module's, from a file or from a note node added since) has no effect, and can be made a binding or removed. */
  readonly routable: boolean
  /** A route inside a module of controls and math only: it plays where the module is used in a sound graph, and a note graph that uses the module reads it as no wire. */
  readonly ignoredInNotes: boolean
}

/** A route's depth as a person reads it on this parameter: `shown = depth × scale`, with the unit written after it. */
export interface DepthUnit {
  readonly kind: 'unit' | 'octaves' | 'percent'
  readonly label: string
  readonly scale: number
}

/**
 * The depth is stored in units of the parameter's travel (ADR-0004 rule 2) and shown in the parameter's own: its unit across a
 * linear range ("ct" on a detune), octaves across a logarithmic one (a cutoff, a frequency), and percent of the travel on
 * anything else (a parameter without a unit, or on a curve that is neither).
 */
export const depthUnit = (spec: ParamSpec): DepthUnit => {
  if (isLogarithmic(spec)) return { kind: 'octaves', label: 'oct', scale: Math.log2(spec.max / spec.min) }
  const span = spec.max - spec.min
  if (spec.unit && spec.curve !== 'exp' && spec.format === undefined && Number.isFinite(span) && span > 0) return { kind: 'unit', label: spec.unit, scale: span }
  return { kind: 'percent', label: '%', scale: 100 }
}

/** The number the depth field shows. */
export const shownDepth = (spec: ParamSpec, depth: number): number => depth * depthUnit(spec).scale

/** The depth a typed number in the field comes to, held to -1..1 as the file holds it. */
export const depthFromShown = (spec: ParamSpec, shown: number): number => routeDepth(shown / depthUnit(spec).scale)

/** The small tag drawn at a route's socket: its depth as a signed percent of the travel, whatever the parameter's unit is. */
export const depthTag = (depth: number | undefined): string => {
  const percent = Math.round(routeDepth(depth) * 100)
  return `${percent < 0 ? '−' : '+'}${Math.abs(percent)}%`
}

/**
 * The wires the property editor lists under a node's parameters, by parameter: every wire into the socket of a parameter that
 * takes routes and has at least one route, or a binding from something that is not a control (a signal replacing the value,
 * which is the rest of the story of a route that was switched to a binding). A parameter bound only by controls, as a panel's,
 * is not listed: its row is the one it always was. A socket that takes no route (bindings only, a note graph's, a note module's)
 * has no list, except for a route that is there anyway (from a file, or in a module that a note node has since made a note
 * module): the engine drops it, and the list is where it can be made a binding or removed. `routesIgnoredInNotes` says the patch
 * is the inside of a module of controls and math only, whose routes are marked `ignoredInNotes`.
 */
export const wireRowsOf = (
  nodeId: string,
  shape: NodeShape,
  patch: Patch,
  modules: ModuleLibrary,
  domain: NodeDomain | undefined,
  titleOf: (id: string) => string,
  routesIgnoredInNotes = false,
): ReadonlyMap<string, readonly WireRow[]> => {
  const byParam = new Map<string, WireRow[]>()
  const worthListing = new Set<string>()
  for (const wire of patch.connections) {
    if (wire.to.node !== nodeId) continue
    const param = shape.inputs.find((port) => port.id === wire.to.port)?.param
    const routable = takesRoute(patch, wire.to, modules, domain)
    if (param === undefined || (!routable && wire.role !== 'route')) continue
    if (wire.role === 'route' || !isControlSource(patch, wire.from, modules)) worthListing.add(param)
    const source = patch.nodes.find((node) => node.id === wire.from.node)
    const outputs = (source && describeNode(source, modules)?.outputs) ?? []
    const output = outputs.find((port) => port.id === wire.from.port)
    byParam.set(param, [
      ...(byParam.get(param) ?? []),
      {
        id: wire.id,
        source: outputs.length > 1 && output ? `${titleOf(wire.from.node)} ${output.label}` : titleOf(wire.from.node),
        route: wire.role === 'route',
        depth: routeDepth(wire.depth),
        ...(wire.polarity === undefined ? {} : { polarity: wire.polarity }),
        autoPolarity: sourcePolarity(patch, wire.from, modules),
        pitchSource: sourceMeaning(patch, wire.from, modules) === 'pitch',
        routable,
        ignoredInNotes: routesIgnoredInNotes && routable && wire.role === 'route',
      },
    ])
  }
  return new Map([...byParam].filter(([param]) => worthListing.has(param)))
}
