import { findNodeDefinition, paramOfPort } from '../dsp'
import { type Patch, topologicalOrder } from '../patch'

/** The key of a node's output port: `node:port`. */
export const bufferKey = (nodeId: string, portId: string): string => `${nodeId}:${portId}`

/**
 * `voice` nodes run once per sounding note; `shared` nodes run once on the sum of all voices; `global` nodes run once
 * per block for the whole instrument and are read by both (a knob's value is the same for every voice).
 */
export type Stage = 'voice' | 'shared' | 'global'

export interface StagePlan {
  readonly stages: ReadonlyMap<string, Stage>
  readonly globalOrder: readonly string[]
  readonly voiceOrder: readonly string[]
  readonly sharedOrder: readonly string[]
  /** Voice outputs wired to an input of a shared node (`bufferKey`s): summed across the sounding voices at the boundary (`sum`). */
  readonly boundaries: readonly string[]
  /**
   * Voice outputs wired to a parameter socket of a shared node, as a binding or a route (`bufferKey`s): the shared node reads the
   * newest sounding voice's buffer, not the sum (`newest`; ADR-0004 "Voices and visibility"). An output wired to both an input and
   * a socket is in both lists.
   */
  readonly newest: readonly string[]
}

/**
 * A node is shared when its definition says so or anything upstream of it is shared.
 * That makes the split a clean cut: signals only ever flow from voices into the shared
 * stage, never back.
 *
 * Otherwise a node that may be global (a control, a math node) is global when everything wired into it is global too,
 * and a voice node when not. Global buffers are read-only seeds for the other two stages, not summed: a voice -> shared
 * boundary into an input adds the voices up, so a control read across it would arrive as N times its value.
 */
export const planStages = (patch: Patch): StagePlan => {
  const order = topologicalOrder(patch)
  if (!order) throw new Error('Patch contains a cycle')

  const typeOf = new Map(patch.nodes.map((node) => [node.id, node.type]))
  const stages = new Map<string, Stage>()
  for (const id of order) {
    const definition = findNodeDefinition(typeOf.get(id) ?? '')
    const incoming = patch.connections.filter((connection) => connection.to.node === id)
    const inherited = incoming.some((connection) => stages.get(connection.from.node) === 'shared')
    if (definition?.shared === true || inherited) stages.set(id, 'shared')
    else if (definition?.global === true && incoming.every((connection) => stages.get(connection.from.node) === 'global')) {
      stages.set(id, 'global')
    } else stages.set(id, 'voice')
  }

  const boundaries = new Set<string>()
  const newest = new Set<string>()
  for (const { from, to } of patch.connections) {
    if (stages.get(from.node) === 'voice' && stages.get(to.node) === 'shared') {
      ;(paramOfPort(to.port) === undefined ? boundaries : newest).add(bufferKey(from.node, from.port))
    }
  }

  return {
    stages,
    globalOrder: order.filter((id) => stages.get(id) === 'global'),
    voiceOrder: order.filter((id) => stages.get(id) === 'voice'),
    sharedOrder: order.filter((id) => stages.get(id) === 'shared'),
    boundaries: [...boundaries],
    newest: [...newest],
  }
}

/** For display: which stage each node belongs to. Empty for an (invalid) cyclic patch. */
export const classifyStages = (patch: Patch): ReadonlyMap<string, Stage> => {
  try {
    return planStages(patch).stages
  } catch {
    return new Map()
  }
}
