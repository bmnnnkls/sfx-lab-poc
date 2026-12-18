import { findNodeDefinition, requireNodeDefinition } from '../../dsp'
import type { Patch } from '../../patch'

/*
 * A test fixture (I4b step 6): a node no sink reads does not run (ADR-0008 rule 7, static dormancy), so a test that watches a node with
 * nothing after it (its values, its buffers, its output) gives it a reader. `heardPatch` adds one sink and wires into it every output of
 * the patch that no wire reads: the nodes the test watches are heard, and nothing that was read before is read otherwise (a node read by
 * a block-rate table only stays in block mode).
 */

/** The sink's id. */
export const HEARD_SINK = 'heard'

/** `patch` with a sink (`type`, a *Track out* by default) reading every output no wire reads; the patch itself when every output is read. */
export const heardPatch = (patch: Patch, type = 'trackOut'): Patch => {
  const read = new Set(patch.connections.map((wire) => `${wire.from.node}\u0000${wire.from.port}`))
  const unread: Array<{ readonly node: string; readonly port: string }> = []
  for (const node of patch.nodes) {
    const definition = findNodeDefinition(node.type) ?? requireNodeDefinition(node.type)
    for (const port of definition.outputs) if (!read.has(`${node.id}\u0000${port.id}`)) unread.push({ node: node.id, port: port.id })
  }
  if (unread.length === 0) return patch
  return {
    nodes: [...patch.nodes, { id: HEARD_SINK, type, x: 0, y: 0, params: {} }],
    connections: [...patch.connections, ...unread.map(({ node, port }, k) => ({ id: `${HEARD_SINK}-${k}`, from: { node, port }, to: { node: HEARD_SINK, port: 'in' } }))],
  }
}
