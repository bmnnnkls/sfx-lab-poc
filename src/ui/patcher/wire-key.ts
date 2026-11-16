import type { Patch } from '@core'

/**
 * What the wire widths of a graph depend on (`wireWidths`): its nodes' types, overrides, samples, module uses with their settings and
 * *Downmix*'s Layout, and its wires' ends. Not positions, names, route depths or the other parameters of a plain node, so a drag or a knob turn on one gives the
 * same key and the widths are not worked out again. A module use's whole `params` is in it (its knobs reach the nodes inside), so
 * turning one of those does change the key. A string, so equal structures compare equal whatever object they came in.
 */
export const wireKey = (patch: Patch): string =>
  JSON.stringify([
    patch.nodes.map((node) => [node.id, node.type, node.channels, node.sampleId, node.moduleId, node.type === 'module' || node.type === 'downmix' ? node.params : undefined]),
    patch.connections.map((wire) => [wire.id, wire.from.node, wire.from.port, wire.to.node, wire.to.port]),
  ])
