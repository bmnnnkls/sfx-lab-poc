import { type NodeDefinitionV2, nodeDefinitions, portedDefinitions } from '../dsp'
import { adaptV1 } from './v1-adapter'

/*
 * What the plan executor runs for each node type during the engine PI's I1: the type's v2 definition when it has been
 * ported (`portedDefinitions` in `dsp/registry.ts`), else its v1 definition through the adapter. A port takes over by
 * being listed there; nothing in the compiler or the executor changes. Step 9 deletes the adapter and this table.
 */
const byType: ReadonlyMap<string, NodeDefinitionV2> = new Map([
  ...nodeDefinitions.map((definition) => [definition.type, adaptV1(definition)] as const),
  ...portedDefinitions.map((definition) => [definition.type, definition] as const),
])

/** The definition the executor creates nodes of `type` from. Throws for an unknown type, as `requireNodeDefinition` does. */
export const runtimeDefinition = (type: string): NodeDefinitionV2 => {
  const definition = byType.get(type)
  if (!definition) throw new Error(`Unknown node type: ${type}`)
  return definition
}
