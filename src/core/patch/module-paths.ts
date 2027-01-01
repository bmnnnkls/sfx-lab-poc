import { PARAM_PORT_PREFIX } from '../dsp'
import { MODULE_NODE_TYPE, type ModuleDefinition, type ModuleLibrary } from './module-types'
import type { PortRef } from './types'

/**
 * The signal paths inside a module, on its flat form (ADR-0008 rule 14): node ids as `flattenPatch` gives them inside a use, without
 * the use's own prefix (a node of a use `u` inside the module is `u/<inner id>`, at any depth). What `bypassPairs` asks of a pair.
 */
export interface ModulePaths {
  /** A port of the module at its inner end, a port of a use inside it resolved to the node inside that use; null where none is. */
  readonly end: (port: string, direction: 'inputs' | 'outputs') => PortRef | null
  /**
   * Whether signal wires (not wires into a parameter socket, not routes) join the input's inner end, a signal input, to the node
   * writing the output, through the uses inside the module; one node that is both counts.
   */
  readonly joins: (input: string, output: string) => boolean
}

const isSocket = (port: string): boolean => port.startsWith(PARAM_PORT_PREFIX)

/**
 * A port `ref` of the module `definition` placed at `prefix`, at its inner end: a node's port as it is, a use's port through the use's
 * definition to the node inside it (as `flatten.ts`'s `innerEnd`). Null for a port a use's definition lacks, a missing module, or a
 * module that contains itself.
 */
const resolve = (prefix: string, definition: ModuleDefinition, ref: PortRef, direction: 'inputs' | 'outputs', modules: ModuleLibrary, stack: ReadonlySet<string>): PortRef | null => {
  const node = definition.patch.nodes.find((candidate) => candidate.id === ref.node)
  if (node === undefined) return null
  if (node.type !== MODULE_NODE_TYPE) return { node: `${prefix}${node.id}`, port: ref.port }
  const inner = modules.find((candidate) => candidate.id === node.moduleId)
  if (inner === undefined || stack.has(inner.id)) return null
  const port = inner[direction].find((candidate) => candidate.id === ref.port)
  return port === undefined ? null : resolve(`${prefix}${node.id}/`, inner, port.inner, direction, modules, new Set([...stack, inner.id]))
}

/** The signal wires of `definition` at `prefix` and of every use inside it, as edges between flat node ids, added to `edges`. */
const collect = (prefix: string, definition: ModuleDefinition, modules: ModuleLibrary, stack: ReadonlySet<string>, edges: Map<string, string[]>): void => {
  for (const node of definition.patch.nodes) {
    if (node.type !== MODULE_NODE_TYPE) continue
    const inner = modules.find((candidate) => candidate.id === node.moduleId)
    if (inner !== undefined && !stack.has(inner.id)) collect(`${prefix}${node.id}/`, inner, modules, new Set([...stack, inner.id]), edges)
  }
  for (const wire of definition.patch.connections) {
    if (wire.role === 'route') continue
    const from = resolve(prefix, definition, wire.from, 'outputs', modules, stack)
    const to = resolve(prefix, definition, wire.to, 'inputs', modules, stack)
    if (from === null || to === null || isSocket(to.port)) continue
    const next = edges.get(from.node)
    if (next === undefined) edges.set(from.node, [to.node])
    else next.push(to.node)
  }
}

/** The signal paths of a module (`ModulePaths`). */
export const modulePaths = (definition: ModuleDefinition, modules: ModuleLibrary): ModulePaths => {
  const root = new Set([definition.id])
  let edges: Map<string, string[]> | undefined
  const end = (port: string, direction: 'inputs' | 'outputs'): PortRef | null => {
    const found = definition[direction].find((candidate) => candidate.id === port)
    return found === undefined ? null : resolve('', definition, found.inner, direction, modules, root)
  }
  const joins = (input: string, output: string): boolean => {
    const from = end(input, 'inputs')
    const to = end(output, 'outputs')
    if (from === null || to === null || isSocket(from.port)) return false
    if (from.node === to.node) return true
    if (edges === undefined) {
      edges = new Map()
      collect('', definition, modules, root, edges)
    }
    const seen = new Set([from.node])
    const queue = [from.node]
    for (let at = 0; at < queue.length; at++) {
      for (const next of edges.get(queue[at]!) ?? []) {
        if (next === to.node) return true
        if (!seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    return false
  }
  return { end, joins }
}
