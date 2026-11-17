import { type NodeShape, type PortMeaning, type WireKind, type ShapePort, kindsConnect, paramMeaning } from '@core'

/**
 * Where a wire dropped on empty canvas goes into a node it makes: the first input that accepts what the wire carries,
 * preferring the node's own inputs to parameter sockets (a signal into a Filter lands on `In`, not on one of its settings).
 * A wire that carries a pitch (`meaning`, what its output carries) lands on the node's first pitch parameter instead, when it
 * has one: the Note's Pitch on a Sampler's `param:pitch`, bound (ADR-0004 rule 8). Undefined when the node has nothing that
 * fits, so it is not offered.
 */
export const targetInput = (shape: NodeShape, source: WireKind | undefined, meaning?: PortMeaning): ShapePort | undefined => {
  const fits = shape.inputs.filter((port) => kindsConnect(source, port.kind))
  const pitched = meaning === 'pitch' ? fits.find((port) => port.param !== undefined && shape.params.some((spec) => spec.id === port.param && paramMeaning(spec) === 'pitch')) : undefined
  return pitched ?? fits.find((port) => port.param === undefined) ?? fits[0]
}
