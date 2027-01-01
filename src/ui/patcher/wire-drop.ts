import { ACTIVE_PARAM, type NodeShape, type PortMeaning, type WireKind, type ShapePort, kindsConnect, paramMeaning, paramPortId } from '@core'

/** A switch's socket: a node's own (`param` names it) or a module input that exposes an inner one (its id ends in the inner port's, `exposedPortId`). */
const ACTIVE_SOCKET = paramPortId(ACTIVE_PARAM)
const isSwitchSocket = (port: ShapePort): boolean => port.param === ACTIVE_PARAM || port.id === ACTIVE_SOCKET || port.id.endsWith(`:${ACTIVE_SOCKET}`)

/**
 * Where a wire dropped on empty canvas goes into a node it makes: the first input that accepts what the wire carries,
 * preferring the node's own inputs to parameter sockets (a signal into a Filter lands on `In`, not on one of its settings).
 * A wire that carries a pitch (`meaning`, what its output carries) lands on the node's first pitch parameter instead, when it
 * has one: the Note's Pitch on a Sampler's `param:pitch`, bound (ADR-0004 rule 8). Never the node's `active` socket. Undefined when
 * the node has nothing that fits, so it is not offered.
 */
export const targetInput = (shape: NodeShape, source: WireKind | undefined, meaning?: PortMeaning): ShapePort | undefined => {
  // Never the `active` socket: a wire that lands there unasked could switch the part off (ADR-0008 rule 1).
  const fits = shape.inputs.filter((port) => kindsConnect(source, port.kind) && !isSwitchSocket(port))
  const pitched = meaning === 'pitch' ? fits.find((port) => port.param !== undefined && shape.params.some((spec) => spec.id === port.param && paramMeaning(spec) === 'pitch')) : undefined
  return pitched ?? fits.find((port) => port.param === undefined) ?? fits[0]
}
