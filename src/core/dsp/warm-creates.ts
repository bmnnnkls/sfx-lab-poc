import { layoutOf } from './layout'
import { nodeDefinitions } from './registry'
import type { NodeDefinition, NodeSetup } from './types'

/*
 * Every node type's `create` run before the first block (I4a step 2, ADR-0010 rule 2). A build in slices places a node type's
 * instances by its `create`, the one part of a slice's work that differs by type: a type no graph of the project used runs it cold,
 * unparsed and uncompiled, in the slice that places its first instance, several times the budget's time. Running each type's `create`
 * once while the host context is suspended (`prepareEngine`) leaves only warm code for the slices. What a slice does around it
 * (`StageBuild.step`, the voices, the automation) is the same for every type, and the project's own builds there warm it.
 *
 * Each type's tail declaration (`NodeDefinition.tailSeconds`) is run there too, until V8 has compiled it. A switch calls it on the audio
 * thread each time it counts silence (ADR-0008 rule 8), which is so rare in a graph that V8 may never compile it, and
 * uncompiled it makes a small object of every number.
 */

/** How often each tail declaration is run: enough for V8 to compile it (about 4 ms more at startup for all types). */
export const TAIL_WARM_CALLS = 500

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

/** Runs a type's tail declaration `TAIL_WARM_CALLS` times on `setup` at the type's default values; nothing without one. */
const warmTail = (definition: NodeDefinition, setup: NodeSetup): void => {
  const declare = definition.tailSeconds
  if (declare === undefined) return
  const values = Float64Array.from(definition.params, (spec) => spec.default)
  for (let call = 0; call < TAIL_WARM_CALLS; call++) declare(setup, values)
}

/**
 * Creates one instance of every type of `definitions` (every registered one by default) at its defaults at `sampleRate`, and keeps
 * none: they are collectible when it returns. Runs each type's tail declaration at those defaults too (`warmTail`). A `create` and a
 * tail declaration read no shared state, and leave nothing that a later call reads, so this changes no render. Returns
 * the instances made. The lines of a delay or a ping-pong (8 s at the rate) are allocated here once, and dropped.
 */
export const warmNodeCreates = (sampleRate: number, definitions: readonly NodeDefinition[] = nodeDefinitions): number => {
  let made = 0
  for (const definition of definitions) {
    const setup = defaultNodeSetup(definition, sampleRate)
    definition.create(setup)
    warmTail(definition, setup)
    made++
  }
  return made
}
