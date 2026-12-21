import { describe, expect, it } from 'vitest'
import { createEmptyProject, defaultVoiceSettings, type InstrumentTrack, type Project, type VoiceSettings } from '../project'
import { assetSignature, captureAsset, recallProjectPreset, saveProjectPreset } from './index'

/* What the voice settings do to the signature and to a recall (decision 11 of the I3b plan). */

const project = createEmptyProject()
const track = project.tracks[0] as InstrumentTrack
const scope = { owner: { kind: 'track' as const, trackId: track.id }, domain: 'patch' as const }
const withVoices = (p: Project, voices: VoiceSettings): Project => ({ ...p, tracks: p.tracks.map((t) => (t.id === track.id ? { ...t, voices } : t)) })
const sign = (voices: VoiceSettings) => assetSignature(captureAsset(withVoices(project, voices), scope))

describe('the voice settings in the signature', () => {
  const one = defaultVoiceSettings(8)

  it('signs the count alone, as the number was, while there is one lane', () => {
    expect(JSON.parse(sign(one))[1][2]).toBe(8)
  })

  it('signs a mode, a glide, a priority, a detune, a spread and a blend as it signed without them', () => {
    const same = sign(one)
    expect(sign({ ...one, mode: 'mono' })).toBe(same)
    expect(sign({ ...one, mode: 'legato', priority: 'high' })).toBe(same)
    expect(sign({ ...one, glide: { mode: 'always', time: 1, unit: 'perOctave' } })).toBe(same)
    expect(sign({ ...one, unison: { ...one.unison, detune: 70, spread: 0, blend: 0.2 } })).toBe(same)
  })

  it('signs another count, or two lanes or more, differently', () => {
    const same = sign(one)
    expect(sign({ ...one, count: 4 })).not.toBe(same)
    const two = sign({ ...one, unison: { ...one.unison, lanes: 2 } })
    expect(two).not.toBe(same)
    expect(JSON.parse(two)[1][2]).toEqual([8, 2])
    expect(sign({ ...one, unison: { ...one.unison, lanes: 3 } })).not.toBe(two)
  })
})

describe('a preset recall across voice settings', () => {
  it('recalls onto a track in mono or with a glide and leaves its voice settings as they are', () => {
    const saved = saveProjectPreset(project, scope, 'Pad')
    const preset = saved.presets![0]!
    const changed = { ...defaultVoiceSettings(8), mode: 'mono' as const, glide: { mode: 'always' as const, time: 0.4, unit: 'seconds' as const } }
    const target = withVoices(saved, changed)
    const result = recallProjectPreset(target, preset)
    expect(result.issues).toEqual([])
    expect((result.project.tracks.find((t) => t.id === track.id) as InstrumentTrack).voices).toBe(changed)
  })

  it('refuses a track with two lanes, as it refuses another count', () => {
    const saved = saveProjectPreset(project, scope, 'Pad')
    const lanes = withVoices(saved, { ...defaultVoiceSettings(8), unison: { ...defaultVoiceSettings().unison, lanes: 2 } })
    expect(() => recallProjectPreset(lanes, saved.presets![0]!)).toThrow()
  })
})
