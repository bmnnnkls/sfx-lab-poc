import { MAX_CHANNELS, type NodeDefinition, type NodeSetup, findNodeDefinition } from '../dsp'
import type { Patch, PatchNode } from '../patch'

/*
 * What the bounce reads of the nodes' declarations (ADR-0005 `gapSeconds` and `tailSeconds`), in one place. The
 * definitions declare them at a node's parameter values; a type that declares none has none: a node that only passes its input on, a module use (whose inner nodes are in the project's module patches).
 * The values are the stored ones, as a bounce knows them; a caller that has a running node's values (every parameter by index, a bound
 * or a routed one where its table left it) passes those (`held`), as the engine's switch does for its own count and wake (ADR-0005
 * `tailSeconds`: the held ones at runtime, BACKLOG X20's first half), so a comb bound to the note playing C1 declares the tail of C1.
 *
 * The bounce only asks whether any node declares a gap: gaps add up through nodes in series (two delays of 2 s echo at
 * 4 s), so a project with one renders its whole tail budget, as before (`hasDelay`). A gap is a delay's or a ping-pong's time,
 * never 0 at any value, so the stored values decide it as well as any other would: no lane or wire can turn one on or off.
 */

type Declared = (setup: NodeSetup, values: Float64Array) => number

/**
 * The channels a node's declaration is read over when the caller doesn't know them: two, the widest the PI's layouts give a
 * graph's ends. A `lift` node runs one instance per channel and each declares its own (a *Reverb*'s or a *Delay*'s Spread
 * lengthens its later channels), so the node's is the longest of them.
 */
export const DECLARED_CHANNELS = 2

/**
 * A declaration of `node`'s type (`tailSeconds` or `gapSeconds`) at the node's setup (the sample rate, its structural
 * parameters; one channel and `mono`, as a lifted instance sees) and its stored values (by the definition's parameter order,
 * the default where it stores none): for a `lift` node the longest over the instances of `channels` channels, each set up with
 * its `channel`. 0 for a type without the declaration or unknown to the registry, and for a declaration that is not a
 * positive number. With `held` (the values a running node of the type holds, every parameter by index), at those in place of the
 * stored ones; the setup's structural parameters stay the stored.
 */
const declared = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number, pick: (definition: NodeDefinition) => Declared | undefined, channels: number, held?: Float64Array): number => {
  const definition = findNodeDefinition(node.type)
  const declaration = definition && pick(definition)
  if (!definition || !declaration) return 0
  const stored = Float64Array.from(definition.params, (spec) => node.params[spec.id] ?? spec.default)
  const values = held === undefined ? stored : Float64Array.from(definition.params, (_, index) => held[index] ?? (stored[index] as number))
  const structural = Float64Array.from(definition.params, (spec, index) => (spec.structural === true ? (stored[index] as number) : 0))
  // A count that is not a finite number is the default; one past the cap is the cap.
  const count = Number.isFinite(channels) ? Math.min(MAX_CHANNELS, Math.max(1, Math.floor(channels))) : DECLARED_CHANNELS
  const instances = (definition.channels ?? 'lift') === 'lift' ? count : 1
  let longest = 0
  for (let channel = 0; channel < instances; channel++) {
    const seconds = declaration({ sampleRate, structural, channels: 1, layout: 'mono', channel, quality: 'normal', voiceSalt: 0, lane: 0 }, values)
    if (seconds > longest) longest = seconds
  }
  return longest
}

/**
 * How long a node keeps sounding after its input stops, in seconds, at its stored values (see `declared`), over `channels`
 * channels (`DECLARED_CHANNELS` when the caller doesn't know them); with `held`, at the values a running node of it holds.
 */
export const nodeTailSeconds = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number, channels = DECLARED_CHANNELS, held?: Float64Array): number =>
  declared(node, sampleRate, (definition) => definition.tailSeconds, channels, held)

/** The longest silence a node can leave after its input stops before it sounds again, in seconds, at its stored values, over `channels` channels. */
export const nodeGapSeconds = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number, channels = DECLARED_CHANNELS): number =>
  declared(node, sampleRate, (definition) => definition.gapSeconds, channels)

/** Whether any node of the graphs declares a gap: then no quiet stretch proves a bounce's tail is over. */
export const declaresGap = (graphs: ReadonlyArray<Pick<Patch, 'nodes'>>, sampleRate: number): boolean =>
  graphs.some((graph) => graph.nodes.some((node) => nodeGapSeconds(node, sampleRate) > 0))
