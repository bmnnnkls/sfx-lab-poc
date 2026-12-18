import { expect, it } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, createDefaultPatch, noteGraphFrom } from '../patch'
import { defaultVoiceSettings } from '../project'
import { Engine } from './engine'

/*
 * Presses are numbered for the whole engine, as their source is (I4a decision 17, step 6's review): a keyboard layered on two tracks
 * sends a press to each, and a track that hears the other through *Track notes* plays both presses, not one.
 */

for (const tap of [0, 1]) it(`two tracks pressed by one keyboard, one hearing the other (tap ${tap}), sound every press`, () => {
  const engine = new Engine(48000)
  const add = (trackId: string, noteGraph: ReturnType<typeof createDefaultNoteGraph>) =>
    engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch: createDefaultPatch(), noteGraph, voices: defaultVoiceSettings(8), fx: createDefaultFxGraph(), clips: [], volume: 0.5 })
  add('a', createDefaultNoteGraph())
  add('b', noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'trackNotes', trackId: 'a', params: { tap } }, { id: 'o', type: 'noteOut' }], ['c.out>o.in', 't.out>o.in']))
  const press = (trackId: string, noteId: string, pitch: number) => engine.apply({ type: 'track/noteOn', trackId, note: { sourceId: 'midi:k', channel: 0, noteId }, pitch, velocity: 0.8 })
  // One key layered on a and b (a note id per track), then a key only b takes and one only a takes.
  press('a', 'press:1', 60)
  press('b', 'press:1:1', 60)
  engine.render(new Float32Array(128), new Float32Array(128))
  press('b', 'press:2', 64)
  press('a', 'press:3', 67)
  engine.render(new Float32Array(128), new Float32Array(128))
  const pitches = (trackId: string) => (engine as unknown as { tracks: Map<string, { effectivePatch(): { voiceNotes(): { pitch: number }[] } }> }).tracks.get(trackId)!.effectivePatch().voiceNotes().map((voice) => voice.pitch).sort((x, y) => x - y)
  expect(pitches('a')).toEqual([60, 67])
  expect(pitches('b')).toEqual([60, 60, 64, 67])
})
