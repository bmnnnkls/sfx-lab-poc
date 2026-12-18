import { describe, expect, it } from 'vitest'
import { defaultVoiceSettings } from '../project'
import { readLegacyVoices } from './legacy-voices'

/* `readLegacyVoices` (I3b step 1): a library catalog's numeric `voices` read as the settings, as the sanitizer reads them. */

const instrument = (voices: unknown) => ({ kind: 'instrument', patch: { nodes: [], connections: [] }, noteGraph: { nodes: [], connections: [] }, voices, modules: [], sampleIds: [] })
const effect = { kind: 'audio-effect', graph: { nodes: [], connections: [] }, modules: [], sampleIds: [] }

describe('reading a catalog saved before the voice settings', () => {
  it('reads a number as the count with the defaults, and leaves other revisions as they are', () => {
    const catalog = { version: 2, folders: [], items: [], samples: [], revisions: [{ id: 'a', signature: 'x', payload: instrument(3) }, { id: 'b', signature: 'y', payload: effect }, { id: 'c', signature: 'z', payload: instrument(defaultVoiceSettings(5)) }] }
    const read = readLegacyVoices(catalog)
    expect(read.revisions[0]!.payload).toEqual(instrument(defaultVoiceSettings(3)))
    expect(read.revisions[1]).toBe(catalog.revisions[1])
    expect(read.revisions[2]).toBe(catalog.revisions[2])
    expect(read.samples).toBe(catalog.samples)
    expect((catalog.revisions[0]!.payload as { voices: unknown }).voices).toBe(3)
  })

  it('clamps an odd number as the sanitizer does', () => {
    const catalog = { revisions: [{ payload: instrument(500) }, { payload: instrument(0) }] }
    expect(readLegacyVoices(catalog).revisions.map((revision) => revision.payload.voices)).toEqual([defaultVoiceSettings(32), defaultVoiceSettings(1)])
  })

  it('gives the same object back when no revision holds a number, and leaves what is malformed for the validation', () => {
    const current = { version: 2, folders: [], items: [], samples: [], revisions: [{ id: 'a', signature: 'x', payload: instrument(defaultVoiceSettings(8)) }] }
    expect(readLegacyVoices(current)).toBe(current)
    for (const odd of [null, 5, 'x', { revisions: 'no' }, { revisions: [null, { payload: 3 }] }]) expect(readLegacyVoices(odd)).toBe(odd)
  })
})
