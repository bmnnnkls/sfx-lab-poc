import { layoutOf } from './layout'
import { nodeDefinitions } from './registry'
import type { NodeDefinition, NodeSetup } from './types'

/*
 * Every node type's `create` run before the first block (I4a step 2, ADR-0010 rule 2). A build in slices places a node type's
 * instances by its `create`, the one part of a slice's work that differs by type: a type no graph of the project used runs it cold,
 * unparsed and uncompiled, in the slice that places its first instance, several times the budget's time. Running each type's `create`
 * once while the host context is suspended (`prepareEngine`) leaves only warm code for the slices. What a slice does around it
 * (`StageBuild.step`, the voices, the automation) is the same for every type, and the project's own builds there warm it.
 */

/** A node's setup as a plan makes one (`compileStage`) for a mono instance at its defaults, outside a voice. */
export const defaultNodeSetup = (definition: NodeDefinition, sampleRate: number): NodeSetup => ({
  sampleRate,
  structural: Float64Array.from(definition.params, (spec) => (spec.structural === true ? spec.default : 0)),
  channels: 1,
  layout: layoutOf(1),
  channel: 0,
  quality: 'normal',
  voiceSalt: 0,
  lane: 0,
})

/**
 * Creates one instance of every type of `definitions` (every registered one by default) at its defaults at `sampleRate`, and keeps
 * none: they are collectible when it returns. A `create` reads no shared state and writes none, so this changes no render. Returns
 * the instances made. The lines of a delay or a ping-pong (8 s at the rate) are allocated here once, and dropped.
 */
export const warmNodeCreates = (sampleRate: number, definitions: readonly NodeDefinition[] = nodeDefinitions): number => {
  let made = 0
  for (const definition of definitions) {
    definition.create(defaultNodeSetup(definition, sampleRate))
    made++
  }
  return made
}
