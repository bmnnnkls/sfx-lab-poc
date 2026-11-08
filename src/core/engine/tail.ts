import { type NodeDefinitionV2, type NodeSetup, portedDefinitions } from '../dsp'
import type { Patch, PatchNode } from '../patch'

/*
 * What the bounce reads of the nodes' declarations (ADR-0005 `gapSeconds` and `tailSeconds`), in one place. The native
 * (Node API v2) definitions declare them at a node's parameter values; a type that declares none has none: one still behind
 * the v1 adapter, a node that only passes its input on, a module use (whose inner nodes are in the project's module patches).
 *
 * The bounce only asks whether any node declares a gap: gaps add up through nodes in series (two delays of 2 s echo at
 * 4 s), so a project with one renders its whole tail budget, as before (`hasDelay`). A gap is a delay's or a ping-pong's time,
 * never 0 at any value, so the stored values decide it as well as any other would: no lane or wire can turn one on or off.
 */

const byType: ReadonlyMap<string, NodeDefinitionV2> = new Map(portedDefinitions.map((definition) => [definition.type, definition]))

type Declared = (setup: NodeSetup, values: Float64Array) => number

/**
 * A declaration of `node`'s type (`tailSeconds` or `gapSeconds`) at the node's setup (the sample rate, its structural
 * parameters; channels and layout as for a mono node, which none depends on yet) and its stored values (by the definition's
 * parameter order, the default where it stores none). 0 for a type without the declaration or unknown to the registry, and for
 * a declaration that is not a positive number.
 */
const declared = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number, pick: (definition: NodeDefinitionV2) => Declared | undefined): number => {
  const definition = byType.get(node.type)
  const declaration = definition && pick(definition)
  if (!definition || !declaration) return 0
  const values = Float64Array.from(definition.params, (spec) => node.params[spec.id] ?? spec.default)
  const setup: NodeSetup = {
    sampleRate,
    structural: Float64Array.from(definition.params, (spec, index) => (spec.structural === true ? (values[index] as number) : 0)),
    channels: 1,
    layout: 'mono',
    quality: 'normal',
    voiceSalt: 0,
  }
  const seconds = declaration(setup, values)
  return seconds > 0 ? seconds : 0
}

/** How long a node keeps sounding after its input stops, in seconds, at its stored values (see `declared`). */
export const nodeTailSeconds = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number): number => declared(node, sampleRate, (definition) => definition.tailSeconds)

/** The longest silence a node can leave after its input stops before it sounds again, in seconds, at its stored values. */
export const nodeGapSeconds = (node: Pick<PatchNode, 'type' | 'params'>, sampleRate: number): number => declared(node, sampleRate, (definition) => definition.gapSeconds)

/** Whether any node of the graphs declares a gap: then no quiet stretch proves a bounce's tail is over. */
export const declaresGap = (graphs: ReadonlyArray<Pick<Patch, 'nodes'>>, sampleRate: number): boolean =>
  graphs.some((graph) => graph.nodes.some((node) => nodeGapSeconds(node, sampleRate) > 0))
