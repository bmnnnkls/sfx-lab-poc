import { describe, expect, it } from 'vitest'
import { readLegacyChannels } from './legacy-channels'

/* `readLegacyChannels` (I3a step 3): a library catalog's `stereo` nodes read as the channel override, as the sanitizer reads them. */

const node = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'filter', x: 0, y: 0, params: {}, ...extra })
const graph = (...nodes: unknown[]) => ({ nodes, connections: [] })

describe('reading a catalog saved before the channel override', () => {
  it('reads `stereo: true` as `channels: 2` in every graph of a revision, a module’s too, and drops the old key', () => {
    const catalog = {
      version: 2,
      folders: [],
      items: [],
      samples: [{ id: 's', channels: 2 }],
      revisions: [
        { id: 'a', signature: 'x', payload: { kind: 'instrument', patch: graph(node('f', { stereo: true })), noteGraph: graph(), voices: 8, modules: [{ id: 'm', patch: graph(node('g', { stereo: false })) }], sampleIds: [] } },
        { id: 'b', signature: 'y', payload: { kind: 'audio-effect', graph: graph(node('h', { stereo: true, channels: 1 }), node('k')), modules: [], sampleIds: [] } },
      ],
    }
    const read = readLegacyChannels(catalog)
    expect(read.revisions[0]!.payload).toEqual({ ...catalog.revisions[0]!.payload, patch: graph(node('f', { channels: 2 })), modules: [{ id: 'm', patch: graph(node('g')) }] })
    // A count already there wins; a node without `stereo` is the same object.
    expect(read.revisions[1]!.payload.graph).toEqual(graph(node('h', { channels: 1 }), node('k')))
    expect((read.revisions[1]!.payload.graph as ReturnType<typeof graph>).nodes[1]).toBe(catalog.revisions[1]!.payload.graph!.nodes[1])
    expect(read.samples).toBe(catalog.samples) // a sample's `channels` is not a node's
    expect(JSON.stringify(read)).not.toContain('stereo')
  })

  it('gives the same object back when no node holds `stereo`, and leaves what is malformed for the validation', () => {
    const current = { version: 2, folders: [], items: [], samples: [], revisions: [{ id: 'a', signature: 'x', payload: { kind: 'audio-effect', graph: graph(node('f', { channels: 2 })), modules: [], sampleIds: [] } }] }
    expect(readLegacyChannels(current)).toBe(current)
    for (const odd of [null, 5, 'x', { revisions: 'no' }, { revisions: [null, { payload: 3 }] }]) expect(readLegacyChannels(odd)).toBe(odd)
  })
})
