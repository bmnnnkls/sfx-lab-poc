import type { ControlOwner, ControlTarget } from '../control'
import { type ModuleDefinition, type Patch, rewire } from '../patch'
import type { AssetPayload, SampleTarget } from '../preset'
import { createId } from '../shared'

/** Old node and module ids to new ones. */
export interface AssetIds { readonly nodes: ReadonlyMap<string, string>; readonly modules: ReadonlyMap<string, string> }

/**
 * A copy of `payload` under new node and module ids, onto `owner`: the closure remapped, including derived interface and knob
 * IDs and every reference to those IDs, every wire under a fresh id. The ids come from `given` where it has them (another copy's
 * maps, so two revisions of one graph are copied alike, or a link's maps backward), and are fresh otherwise.
 */
export const copyAsset = (payload: AssetPayload, owner: ControlOwner, given?: AssetIds) => {
  const nodes = new Map<string, string>(given?.nodes ?? []), modules = new Map(given?.modules ?? [])
  for (const m of payload.modules) if (!modules.has(m.id)) modules.set(m.id, createId('module'))
  const graphs = payload.kind === 'instrument' ? [payload.patch, payload.noteGraph] : [payload.graph]
  for (const graph of [...graphs, ...payload.modules.map(m => m.patch)]) for (const node of graph.nodes) if (!nodes.has(node.id)) nodes.set(node.id, createId('node'))
  const nodeId = (id: string) => nodes.get(id) ?? id
  const copies = new Map<string, ModuleDefinition>(), visiting = new Set<string>()
  const parameter = (moduleId: string | undefined, key: string): string => {
    const original = payload.modules.find(m => m.id === moduleId)
    if (!original) return key
    const copied = module(original.id), knobIndex = original.knobs.findIndex(k => k.id === key)
    if (knobIndex >= 0) return copied.knobs[knobIndex]!.id
    const control = original.patch.nodes.find(n => key.startsWith(`${n.id}:`))
    return control ? `${nodeId(control.id)}${key.slice(control.id.length)}` : key
  }
  const port = (moduleId: string | undefined, key: string): string => {
    if (key.startsWith('param:')) return `param:${parameter(moduleId, key.slice(6))}`
    const original = payload.modules.find(m => m.id === moduleId)
    if (!original) return key
    const copied = module(original.id)
    for (const direction of ['inputs', 'outputs'] as const) {
      const index = original[direction].findIndex(p => p.id === key)
      if (index >= 0) return copied[direction][index]!.id
    }
    return key
  }
  const ref = (graph: Patch, r: { node: string; port: string }) => ({ node: nodeId(r.node), port: port(graph.nodes.find(n => n.id === r.node)?.moduleId, r.port) })
  const patch = (graph: Patch): Patch => ({
    nodes: graph.nodes.map(n => ({ ...n, id: nodeId(n.id), ...(n.moduleId && { moduleId: modules.get(n.moduleId) ?? n.moduleId }), params: Object.fromEntries(Object.entries(n.params).map(([key, value]) => [n.type === 'module' ? parameter(n.moduleId, key) : key, value])) })),
    connections: graph.connections.map(c => rewire(c, { id: createId('wire'), from: ref(graph, c.from), to: ref(graph, c.to) })),
  })
  const module = (id: string): ModuleDefinition => {
    const known = copies.get(id)
    if (known) return known
    if (visiting.has(id)) throw new Error('Cyclic module dependency')
    const original = payload.modules.find(m => m.id === id)
    if (!original) throw new Error('Module dependency is missing')
    visiting.add(id)
    const ports = (direction: 'inputs' | 'outputs') => original[direction].map(p => { const inner = ref(original.patch, p.inner); return { ...p, id: `${inner.node}:${inner.port}`, inner } })
    const inputs = ports('inputs'), outputs = ports('outputs')
    // The declared bypass pairs name the module's own ports, so each end goes to the copied port at the same index (not through
    // `port`, which would ask for this module while it is being copied). A pair with an end that is no port of the module holds
    // nothing; it is dropped, and a list left with none goes with it, as the loader treats such a list (`sanitizeModule`). An absent
    // list stays absent (the default pair) and an empty one empty (no pair at all).
    const pairs = original.bypass?.flatMap(pair => {
      const input = original.inputs.findIndex(p => p.id === pair.input), output = original.outputs.findIndex(p => p.id === pair.output)
      return input < 0 || output < 0 ? [] : [{ input: inputs[input]!.id, output: outputs[output]!.id }]
    })
    const { bypass: _declared, ...rest } = original
    const bypass = pairs === undefined || (pairs.length === 0 && original.bypass!.length > 0) ? {} : { bypass: pairs }
    const copied = { ...rest, ...bypass, id: modules.get(id)!, patch: patch(original.patch), inputs, outputs, knobs: original.knobs.map(k => {
      const param = parameter(original.patch.nodes.find(n => n.id === k.node)?.moduleId, k.param), node = nodeId(k.node)
      return { ...k, id: `${node}:${param}`, node, param }
    }) }
    copies.set(id, copied); visiting.delete(id)
    return copied
  }
  const library = payload.modules.map(m => module(m.id))
  const target = <T extends ControlTarget | SampleTarget>(t: T): T => ({ ...t, owner, ...(t.kind === 'graph' && { nodeId: nodeId(t.nodeId), path: t.path.map(s => ({ nodeId: nodeId(s.nodeId), moduleId: modules.get(s.moduleId) ?? s.moduleId })) }) })
  const copied: AssetPayload = payload.kind === 'instrument' ? { ...payload, modules: library, patch: patch(payload.patch), noteGraph: patch(payload.noteGraph) } : { ...payload, modules: library, graph: patch(payload.graph) }
  return { payload: copied, target, nodes, modules }
}
