import { describe, expect, it } from 'vitest'
import { type ModuleDefinition, type ModuleLibrary, type Patch, createDefaultFxGraph, createDefaultNoteGraph, createDefaultPatch, createSamplerPatch, describeNode, exampleModules } from '../patch'
import { createDemoProject } from './demo-project'
import { exampleProjects, loadFactoryModule } from '.'

/*
 * No shipped wire into or out of a port its node does not have (I3b step 5 took the oscillator's `freq` and `pitch` inputs and the
 * filter's `cutoff` input out, and the content was rewired in the examples' DSL, which refuses such a wire as it builds): every graph
 * of the examples, the demo project, the Starters, the Factory catalog, the example modules and the default graphs, and every module
 * the content holds, each wire's ends looked up in the shape the patcher draws (`describeNode`).
 */

/** Every wire of `patch` whose source or target port its node lacks, as `node.port>node.port`. */
const deadWires = (patch: Patch, modules: ModuleLibrary): string[] => {
  const nodes = new Map(patch.nodes.map((node) => [node.id, node]))
  return patch.connections.flatMap((wire) => {
    const from = nodes.get(wire.from.node)
    const to = nodes.get(wire.to.node)
    const out = from && describeNode(from, modules)?.outputs.some((port) => port.id === wire.from.port)
    const into = to && describeNode(to, modules)?.inputs.some((port) => port.id === wire.to.port)
    return out && into ? [] : [`${from?.type ?? '?'}:${wire.from.node}.${wire.from.port}>${to?.type ?? '?'}:${wire.to.node}.${wire.to.port}`]
  })
}

/** Every graph (`nodes` and `connections`) anywhere inside `value`, by its path, and every module definition, by id. */
const graphsIn = (value: unknown, path: string, graphs: Array<[string, Patch]>, modules: Map<string, ModuleDefinition>): void => {
  if (Array.isArray(value)) value.forEach((entry, at) => graphsIn(entry, `${path}/${at}`, graphs, modules))
  else if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (Array.isArray(record.nodes) && Array.isArray(record.connections)) graphs.push([path, record as unknown as Patch])
    if (typeof record.id === 'string' && typeof record.name === 'string' && record.patch !== undefined && Array.isArray(record.inputs) && Array.isArray(record.knobs)) {
      modules.set(record.id, record as unknown as ModuleDefinition)
    }
    for (const [key, entry] of Object.entries(record)) graphsIn(entry, `${path}/${key}`, graphs, modules)
  }
}

describe('the shipped graphs', () => {
  it('wire only ports their nodes have: no wire to a deleted port anywhere', async () => {
    const factory = await loadFactoryModule()
    const graphs: Array<[string, Patch]> = []
    const modules = new Map<string, ModuleDefinition>()
    for (const example of exampleProjects) graphsIn(example.create(), example.id, graphs, modules)
    graphsIn(createDemoProject(), 'demo', graphs, modules)
    graphsIn(factory.createStarters(), 'starters', graphs, modules)
    graphsIn(factory.createFactoryCatalog(), 'factory', graphs, modules)
    graphsIn(exampleModules.map((example) => example.definition), 'example-modules', graphs, modules)
    graphsIn([createDefaultPatch(), createDefaultFxGraph(), createDefaultNoteGraph(), createSamplerPatch('sample')], 'defaults', graphs, modules)
    const library = [...modules.values()]
    const dead = graphs.flatMap(([path, patch]) => deadWires(patch, library).map((wire) => `${path}: ${wire}`))
    expect(graphs.length).toBeGreaterThan(150)
    expect(library.length).toBeGreaterThan(5)
    expect(dead).toEqual([])
  })

  it('finds a dead wire when there is one (the sweep is not empty by construction)', () => {
    const patch = createDefaultPatch()
    const osc = patch.nodes.find((node) => node.type === 'oscillator')!
    const note = patch.nodes.find((node) => node.type === 'note')!
    const old: Patch = { ...patch, connections: [...patch.connections, { id: 'old', from: { node: note.id, port: 'frequency' }, to: { node: osc.id, port: 'freq' } }] }
    expect(deadWires(old, [])).toEqual([`note:${note.id}.frequency>oscillator:${osc.id}.freq`])
  })
})
