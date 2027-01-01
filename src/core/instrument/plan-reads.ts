import { requireNodeDefinition } from '../dsp'
import type { PlanBoundary, PlanNode, PlanStage } from './plan'
import { listensForSilence, readsOf } from './plan-dormancy'
import type { BufferTable } from './pool'

/*
 * Which of a plan's node outputs something reads (`PlanNode.read`, ADR-0005 `NodeIO.read`). An output without a reader needs no frames: a
 * node may skip it, and it shares a scratch buffer with the node's other unread outputs, which nothing reads. Not so for a node that may
 * stop when nothing arrives (`listensForSilence`): the check before it stops reads all its outputs (ADR-0008 rule 8), so each keeps a
 * buffer of its own and the node writes them all. A reader missed here is a wrong sound, so what could read an output counts as a
 * reader, whether or not it does now.
 */

/**
 * Every buffer a plan's `stages` read: a node's inputs, its sums' sources, its tables' bindings and routes, its switch's bindings, the
 * inputs of a use's bypass pairs (`readsOf`), a use's socket wires (heard or not), and every boundary point of a use (a port may expose it
 * unread, and the use's switch fades it in place). `boundaries`: what crosses from the voices into the shared stage, summed or the newest
 * voice's. The graph's mix reads sinks' inputs, which are those nodes' inputs.
 */
const buffersRead = (stages: readonly PlanStage[], boundaries: readonly PlanBoundary[]): ReadonlySet<number> => {
  const read = new Set<number>()
  for (const stage of stages) {
    for (const { buffer } of readsOf(stage)) read.add(buffer)
    for (const scope of stage.scopes ?? []) {
      for (const buffer of scope.bindings) read.add(buffer)
      for (const point of scope.points) read.add(point.buffer)
    }
  }
  for (const { source } of boundaries) if (source >= 0) read.add(source)
  return read
}

/**
 * Marks every node's read outputs (`PlanNode.read`) and lays each node's unread ones over one another (`BufferTable.share`), but for the
 * nodes that may stop when nothing arrives. `all`: the plan's outputs are read from outside it too (a note graph's helpers), so every one counts as read. The nodes are the plan's own, made
 * for it, so they are marked in place. Called once the plan's buffers are all added.
 */
export const markReads = (stages: readonly PlanStage[], boundaries: readonly PlanBoundary[], table: BufferTable, all: boolean): void => {
  const read = buffersRead(stages, boundaries)
  const unread: number[][] = []
  for (const stage of stages) {
    for (const node of stage.nodes as Array<PlanNode & { read: readonly number[] }>) {
      node.read = node.outputs.map((buffer) => (all || read.has(buffer) ? 1 : 0))
      if (listensForSilence(node, requireNodeDefinition(node.type))) continue
      const skipped = node.outputs.filter((_, p) => node.read[p] === 0)
      if (skipped.length > 1) unread.push(skipped)
    }
  }
  table.share(unread)
}

/** Every flag list made so far, by its flags as bits above which a 1 marks its length: few patterns, so every copy and graph shares them. */
const flagsMade = new Map<number, Uint8Array>()
/** The outputs that fit the bits; a node with more gets a list of its own. */
const FLAG_BITS = 30

/** `PlanNode.read` as a node's `NodeIO` holds it: shared between nodes, never written. */
export const readFlags = (read: readonly number[]): Uint8Array => {
  if (read.length > FLAG_BITS) return Uint8Array.from(read)
  let key = 1
  for (let p = 0; p < read.length; p++) key = key * 2 + (read[p] as number)
  let flags = flagsMade.get(key)
  if (flags === undefined) {
    flags = Uint8Array.from(read)
    flagsMade.set(key, flags)
  }
  return flags
}
