import { describe, expect, it } from 'vitest'
import { createFactoryCatalog } from '../../src/core/examples/factory'
import { createStarters } from '../../src/core/examples/factory/starters'
import {
  AUDIBLE_PEAK,
  MEASURED_BEATS,
  MEASURED_SECONDS,
  type PresetCase,
  WINDOW_SECONDS,
  measuredNotes,
  measurePart,
  perVoiceRow,
  presetCases,
  projectFor,
  silentCases,
  skippedCases,
} from './cpu-presets'
import { CHORD_VOICES } from './phrase'

describe('preset cpu harness', () => {
  const cases = presetCases()
  const byId = (id: string): PresetCase => cases.find((preset) => preset.id === id) as PresetCase
  const phraseTrack = (preset: PresetCase) => preset.project.tracks.find((track) => track.id === preset.trackId)
  const sineTrack = createStarters().tracks.find((track) => track.id === 'sine-sub')
  const sine = JSON.stringify(sineTrack?.kind === 'instrument' ? sineTrack.patch : null)

  it('has unique ids from every source, and a track that plays the phrase in each', () => {
    expect(new Set(cases.map((preset) => preset.id)).size).toBe(cases.length)
    expect(new Set(cases.map((preset) => preset.source))).toEqual(new Set(['factory', 'low-light', 'glass-rain', 'starters', 'reference']))
    for (const preset of cases) expect(phraseTrack(preset)?.kind, preset.id).toBe('instrument')
    expect(cases.filter((preset) => preset.source === 'reference').map((preset) => preset.id)).toEqual(['preset/reference/flagship', 'preset/reference/unison-7'])
  })

  it('plays one instrument track of an example or of the Starters, with no other track, no return and no send', () => {
    for (const preset of cases.filter((candidate) => ['low-light', 'glass-rain', 'starters'].includes(candidate.source))) {
      expect(preset.project.tracks.map((track) => track.id), preset.id).toEqual([preset.trackId])
      expect(preset.project.tracks.every((track) => track.kind === 'instrument' && Object.keys(track.sends).length === 0), preset.id).toBe(true)
      expect(preset.project.tempo).toBe(120)
    }
  })

  it('leaves out the example track that feeds on another track, and says why', () => {
    expect(cases.map((preset) => preset.id)).not.toContain('preset/glass-rain/arp')
    expect(skippedCases()).toEqual([
      { id: 'preset/glass-rain/arp', source: 'glass-rain', name: 'Arp', reason: 'its notes come from another track; measured in the scene rows' },
    ])
  })

  it("covers the Factory's instruments and audio effects, and leaves note effects and clips out on purpose", () => {
    const catalog = createFactoryCatalog()
    const payloads = catalog.items.map((item) => ('revisionId' in item.content ? catalog.revisions.find((revision) => revision.id === (item.content as { revisionId: string }).revisionId)?.payload.kind : item.content.kind))
    const count = (kind: string) => payloads.filter((candidate) => candidate === kind).length
    expect([count('instrument'), count('audio-effect'), count('note-effect'), count('midi-clip')]).toEqual([26, 10, 2, 12])
    const factory = cases.filter((preset) => preset.source === 'factory')
    expect(factory.filter((preset) => preset.kind === 'instrument')).toHaveLength(26)
    expect(factory.filter((preset) => preset.kind === 'effect')).toHaveLength(10)
  })

  it('plays an effect over the Starters sine: the phrase track holds the sine-sub patch', () => {
    const effects = cases.filter((preset) => preset.kind === 'effect')
    expect(effects).toHaveLength(13)
    expect(effects.map((preset) => preset.id)).toEqual(expect.arrayContaining(['preset/starters/widener', 'preset/factory/effects/returns/echo', 'preset/factory/effects/master/dj-filter']))
    for (const preset of effects) {
      const track = phraseTrack(preset)
      expect(track?.kind === 'instrument' && JSON.stringify(track.patch), preset.id).toBe(sine)
    }
    // The Starters' own sine is an instrument case, not an effect.
    expect(byId('preset/starters/sine-sub').kind).toBe('instrument')
  })

  it('measures a clip of 4 bars that the whole window ends inside, with nothing retriggered', () => {
    expect(MEASURED_BEATS).toBe(16)
    expect(MEASURED_SECONDS).toBe(8)
    expect(WINDOW_SECONDS).toBeLessThan(MEASURED_SECONDS)
    expect(measuredNotes('held').map((n) => [n.pitch, n.start, n.duration])).toEqual([[48, 0, 16]])
    expect(measuredNotes('chord').map((n) => [n.pitch, n.start, n.duration])).toEqual([48, 55, 60, 64].map((pitch) => [pitch, 0, 16]))
    const pattern = measuredNotes('pattern')
    expect(pattern).toHaveLength(64)
    expect(new Set(pattern.map((n) => n.id)).size).toBe(64)
    expect(pattern.slice(32).map((n) => [n.pitch, n.start - 8])).toEqual(pattern.slice(0, 32).map((n) => [n.pitch, n.start]))
    expect(Math.max(...pattern.map((n) => n.start + n.duration))).toBeLessThanOrEqual(MEASURED_BEATS)
  })

  it('puts the measured clip in the first scene of the phrase track and nowhere else', () => {
    const preset = byId('preset/reference/flagship')
    const track = projectFor(preset, 'chord').tracks.find((candidate) => candidate.id === preset.trackId)
    expect(track?.kind === 'instrument' && track.clips.map((clip) => clip?.notes.length ?? 0)).toEqual([4])
    expect(track?.kind === 'instrument' && track.clips[0]?.lengthBeats).toBe(MEASURED_BEATS)
  })

  it('finds the cases that sound nothing in any part (the measure file asserts there are none)', () => {
    const row = { part: 'chord', finite: true, voicesSeen: 4, peak: 0.2, peakWarmUp: 0.2 }
    const rows = [
      { ...row, id: 'preset/a/chord' },
      { ...row, id: 'preset/a/held', voicesSeen: 0, peak: 0, peakWarmUp: 0 },
      { ...row, id: 'preset/b/chord', voicesSeen: 0, peak: 0, peakWarmUp: 0 },
      { ...row, id: 'preset/b/per-voice', part: 'per-voice' },
      { ...row, id: 'preset/c/held', peak: 0 },
      { ...row, id: 'preset/d/held', finite: false },
      { ...row, id: 'preset/e/held', peak: 1e-30, peakWarmUp: 1e-30 },
      { ...row, id: 'preset/f/held', voicesSeen: 0 },
      { ...row, id: 'preset/f/chord', voicesSeen: 0, peak: 0.2 },
      { ...row, id: 'preset/f/pattern', peak: 0, peakWarmUp: 0 },
    ] as unknown as Parameters<typeof silentCases>[0]
    // e: a voice with a peak of 1e-30; f: a voice in one row and a peak in another, never both in the same row.
    expect(silentCases(rows)).toEqual(['preset/b', 'preset/d', 'preset/e', 'preset/f'])
  })

  it('measures a part: rows with the case, voices seen and a finite, audible peak, and a per-voice row of the chord', () => {
    const subset = [byId('preset/reference/flagship'), byId('preset/starters/widener')]
    const rows = measurePart(subset, 'chord')
    expect(rows.map((row) => row.id)).toEqual(['preset/reference/flagship/chord', 'preset/starters/widener/chord'])
    const flagship = rows[0] as NonNullable<(typeof rows)[0]>
    expect(flagship.unit).toBe('us/block')
    expect(flagship.trials).toHaveLength(5)
    expect(flagship.voicesSeen).toBe(CHORD_VOICES)
    expect(flagship.finite).toBe(true)
    expect(flagship.peak).toBeGreaterThan(0.01)
    expect(flagship.peakWarmUp).toBeGreaterThan(0.01)
    expect(flagship.audibleInTrials).toBe(true)
    const perVoice = perVoiceRow(flagship)
    expect(perVoice.id).toBe('preset/reference/flagship/per-voice')
    expect(perVoice.unit).toBe('us/voice/block')
    expect(perVoice.median).toBeCloseTo(flagship.median / 4, 12)
    expect(perVoice.trials.every((trial, i) => Math.abs(trial * 4 - (flagship.trials[i] as number)) < 1e-9)).toBe(true)
    expect([perVoice.chordVoices, perVoice.perVoiceExact, perVoice.divisor]).toEqual([4, true, 4])
    expect(perVoiceRow({ ...flagship, voicesSeen: 2 }).perVoiceExact).toBe(false)
    expect(AUDIBLE_PEAK).toBe(0.001)
  }, 30_000)
})
