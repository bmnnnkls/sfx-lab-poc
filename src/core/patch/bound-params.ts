import { paramOfPort } from '../dsp'
import type { Patch } from './types'

/**
 * The parameters of a node that have a binding: a wire without a `role` into their socket, which sets the parameter's
 * base in place of its stored value. A parameter with only routes is not in it (a route adds to the base), so it keeps
 * its knob, its automation and `setParam`. The one place that says whether a socket is "driven".
 */
export const boundParams = (patch: Patch, nodeId: string): ReadonlySet<string> => {
  const bound = new Set<string>()
  for (const connection of patch.connections) {
    if (connection.to.node !== nodeId || connection.role === 'route') continue
    const param = paramOfPort(connection.to.port)
    if (param !== undefined) bound.add(param)
  }
  return bound
}
