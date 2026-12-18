import { findNodeDefinition } from '../dsp'
import { MODULE_NODE_TYPE, type ModuleBypassPair, type ModuleDefinition, type ModuleLibrary, type Patch, flattenScopes } from '../patch'
import { compileGraphPlan } from './plan'

/*
 * A bypass pair's latency as the module editor shows it (ADR-0008 rules 16 and 20): the frames the compiler delays the pair's bypass path
 * by, worked out by the compiler itself. The module is used once in a graph of its own, the pair's input wired from the graph's entry and
 * its output into the graph's end, and compiled as an insert graph is (`compileGraphPlan`, its stage's use parts by `plan-scopes.ts`):
 * so the inner path, the nested uses, each node's `latencySamples` and the setups it is asked with are the compiler's, not a copy of them.
 */

/** The use's id in the graph it is compiled in, and that graph's two ends (inner ids are `use/…`, so none can meet them). */
const USE = 'use'
const ENTRY = 'entry'
const END = 'end'

/**
 * The samples the compiler would delay `pair` of `definition` by in a graph at `sampleRate` (ADR-0008 rule 16): the longest sum of
 * `latencySamples` along the inner paths from the paired input's inner end to the node writing the output, through the uses inside it.
 * Each node is asked with the setups the compiler makes for it (`NodeSetup`): the rate given, its structural parameters' stored values,
 * and what the graph it is compiled in hands it beyond those: one channel at its input (the compiler's default for a graph's entry; a node's
 * channels, lane and voice salt are a graph's, not the module's), quality `normal`. 0 for a pair the module does not have
 * (`bypassPairs`), one whose input's inner end is not a sound node's (a note module's), and one with no inner path. `modules` is the
 * library the uses inside are found in; `definition` is read as given, edited or not.
 */
export const modulePairLatency = (definition: ModuleDefinition, modules: ModuleLibrary, pair: ModuleBypassPair, sampleRate: number): number => {
  const library: ModuleLibrary = [definition, ...modules.filter((module) => module.id !== definition.id)]
  const graph: Patch = {
    nodes: [
      { id: ENTRY, type: 'trackIn', x: 0, y: 0, params: {} },
      { id: USE, type: MODULE_NODE_TYPE, moduleId: definition.id, x: 0, y: 0, params: {} },
      { id: END, type: 'trackOut', x: 0, y: 0, params: {} },
    ],
    connections: [
      { id: 'pair-in', from: { node: ENTRY, port: 'out' }, to: { node: USE, port: pair.input } },
      { id: 'pair-out', from: { node: USE, port: pair.output }, to: { node: END, port: 'in' } },
    ],
  }
  const { patch, scopes } = flattenScopes(graph, library)
  const use = scopes.find((scope) => scope.id === USE)
  if (use === undefined || !use.bypass.some((each) => each.input === pair.input && each.output === pair.output)) return 0
  // The input's inner end must be a sound node's (a note effect's is not compiled here, and passes no audio).
  const inner = use.inputs.find((input) => input.port === pair.input)?.inner
  const node = inner === undefined ? undefined : patch.nodes.find((candidate) => candidate.id === inner.node)
  if (node === undefined || findNodeDefinition(node.type) === undefined) return 0
  // That pair alone, so the plan's pairs of the use are its parts.
  const only = scopes.map((scope) => (scope === use ? { ...scope, bypass: [pair] } : scope))
  const plan = compileGraphPlan(patch, { sampleRate, scopes: only, blockMode: false, dormancy: 'off' })
  let latency = 0
  for (const part of plan.stage.scopes ?? []) if (part.id === USE) for (const each of part.bypass?.pairs ?? []) latency += each.latency
  return latency
}
