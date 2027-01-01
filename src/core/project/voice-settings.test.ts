import { describe, expect, it } from 'vitest'
import { createEmptyProject, setTrackVoices } from './edit'
import type { InstrumentTrack } from './types'
import { MAX_VOICE_COPIES, MAX_VOICES, defaultVoiceSettings, sameVoiceSettings, sanitizeVoiceSettings } from './voice-settings'

/* The voice settings of ADR-0007 rule 1 (I3b step 1): their defaults, ranges and cap. */

describe('sanitizing voice settings', () => {
  it('reads anything that is not an object, a number among them, as the defaults: eight voices', () => {
    expect(sanitizeVoiceSettings(3)).toEqual(defaultVoiceSettings(8))
    expect(sanitizeVoiceSettings(undefined)).toEqual(defaultVoiceSettings(8))
    expect(sanitizeVoiceSettings('five')).toEqual(defaultVoiceSettings(8))
    expect(sanitizeVoiceSettings(Number.NaN)).toEqual(defaultVoiceSettings(8))
    expect(defaultVoiceSettings()).toEqual({ count: 8, mode: 'poly', priority: 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds' }, unison: { lanes: 1, detune: 20, spread: 0.5, blend: 1 } })
  })

  it('keeps settings in range as they are and returns a fresh whole object', () => {
    const settings = { count: 12, mode: 'legato', priority: 'high', glide: { mode: 'legato', time: 2.5, unit: 'perOctave' }, unison: { lanes: 4, detune: 35, spread: 0.25, blend: 0.5 } } as const
    expect(sanitizeVoiceSettings(settings)).toEqual(settings)
  })

  it('clamps each field out of range, rounding the count and the lanes', () => {
    const base = defaultVoiceSettings()
    expect(sanitizeVoiceSettings({ ...base, count: 0 }).count).toBe(1)
    expect(sanitizeVoiceSettings({ ...base, count: 500 }).count).toBe(MAX_VOICES)
    expect(sanitizeVoiceSettings({ ...base, count: 4.6 }).count).toBe(5)
    expect(sanitizeVoiceSettings({ ...base, glide: { ...base.glide, time: -1 } }).glide.time).toBe(0)
    expect(sanitizeVoiceSettings({ ...base, glide: { ...base.glide, time: 99 } }).glide.time).toBe(10)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, lanes: 0 } }).unison.lanes).toBe(1)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, lanes: 99 } }).unison.lanes).toBe(8)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, lanes: 2.4 } }).unison.lanes).toBe(2)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, detune: -5 } }).unison.detune).toBe(0)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, detune: 400 } }).unison.detune).toBe(100)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, spread: 3 } }).unison.spread).toBe(1)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, spread: -3 } }).unison.spread).toBe(0)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, blend: 2 } }).unison.blend).toBe(1)
    expect(sanitizeVoiceSettings({ ...base, unison: { ...base.unison, blend: -2 } }).unison.blend).toBe(0)
  })

  it('falls back to the default for an unknown mode, priority, glide mode or unit and for a non-finite number', () => {
    const odd = { count: 4, mode: 'chord', priority: 'middle', glide: { mode: 'sometimes', time: Number.NaN, unit: 'beats' }, unison: { lanes: Number.POSITIVE_INFINITY, detune: 'x', spread: null, blend: undefined } }
    expect(sanitizeVoiceSettings(odd)).toEqual(defaultVoiceSettings(4))
    expect(sanitizeVoiceSettings({ count: 4, glide: 'long', unison: 7 })).toEqual(defaultVoiceSettings(4))
  })

  it('lowers the count so that count times lanes stays within the cap', () => {
    const settings = (count: number, lanes: number) => sanitizeVoiceSettings({ ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings().unison, lanes } })
    expect(MAX_VOICE_COPIES).toBe(128)
    expect(settings(32, 4)).toMatchObject({ count: 32, unison: { lanes: 4 } })
    expect(settings(32, 5).count).toBe(25)
    expect(settings(32, 8).count).toBe(16)
    expect(settings(10, 8).count).toBe(10)
    expect(settings(32, 1).count).toBe(32)
  })

  it('compares settings field by field', () => {
    const a = defaultVoiceSettings(4)
    expect(sameVoiceSettings(a, defaultVoiceSettings(4))).toBe(true)
    expect(sameVoiceSettings(a, { ...a, mode: 'mono' })).toBe(false)
    expect(sameVoiceSettings(a, { ...a, glide: { ...a.glide, time: 0.2 } })).toBe(false)
    expect(sameVoiceSettings(a, { ...a, unison: { ...a.unison, blend: 0.9 } })).toBe(false)
  })
})

describe('setting a track’s voices', () => {
  it('stores the settings sanitized, the count lowered to the cap', () => {
    const project = createEmptyProject()
    const id = project.tracks[0]!.id
    const next = setTrackVoices(project, id, { ...defaultVoiceSettings(32), mode: 'mono', unison: { lanes: 8, detune: 30, spread: 1, blend: 1 } })
    expect((next.tracks[0] as InstrumentTrack).voices).toMatchObject({ count: 16, mode: 'mono', unison: { lanes: 8, detune: 30 } })
  })
})
