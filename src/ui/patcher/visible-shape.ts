import type { NodeShape, Patch } from '@core'

/**
 * What a card draws: the node's own ports, the socket of a parameter that is its main input (`ParamSpec.mainInput`: a pitched
 * node's `pitch`, drawn in that input's place), plus the parameter sockets that are wired (a wire needs somewhere to end) or all
 * of them while the **Sockets** toggle is on. Ports keep their order, so `portPosition` indexes this shape and not the full one.
 * The same object when nothing is hidden.
 */
export const visibleShape = (shape: NodeShape, nodeId: string, patch: Patch, showSockets: boolean): NodeShape => {
  if (showSockets || !shape.inputs.some((port) => port.param !== undefined)) return shape
  const main = new Set(shape.params.filter((spec) => spec.mainInput === true).map((spec) => spec.id))
  const inputs = shape.inputs.filter(
    (port) =>
      port.param === undefined || main.has(port.param) || patch.connections.some((c) => c.to.node === nodeId && c.to.port === port.id),
  )
  return inputs.length === shape.inputs.length ? shape : { ...shape, inputs }
}

/**
 * The parameters of a node that a binding is driving, each with what drives it ("Control", "Control 2, Add"): their stored
 * value is ignored while the wire is there. A route adds to the stored value, so a parameter with only routes is not in it. `titleOf` names a node.
 */
export const drivenParams = (nodeId: string, shape: NodeShape, patch: Patch, titleOf: (id: string) => string): ReadonlyMap<string, string> => {
  const sources = new Map<string, string[]>()
  for (const c of patch.connections) {
    const param = c.to.node === nodeId && c.role !== 'route' ? shape.inputs.find((port) => port.id === c.to.port)?.param : undefined
    if (param !== undefined) sources.set(param, [...(sources.get(param) ?? []), titleOf(c.from.node)])
  }
  return new Map([...sources].map(([param, titles]) => [param, [...new Set(titles)].join(', ')]))
}
