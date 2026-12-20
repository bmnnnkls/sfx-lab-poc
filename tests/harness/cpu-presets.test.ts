import { describe, expect, it } from 'vitest'
import type { InstrumentTrack } from '../../src/core'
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
  missingPerVoice,
  overBudget,
  type PresetRow,
  type SkippedCase,
  assemblyProblems,
  perVoiceRow,
  presetCases,
  projectFor,
  silentCases,
  skippedCases,
  soundingIdle,
} from './cpu-presets'
import { CHORD_VOICES } from './phrase'
import { median } from './timing'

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
    expect(cases.filter((preset) => preset.source === 'reference').map((preset) => preset.id)).toEqual([
      'preset/reference/flagship',
      'preset/reference/unison-7',
      'preset/reference/flagship-4-lanes',
      'preset/reference/flagship-8-lanes',
    ])
    // The flagship at its lanes: the same patch, the default unison but the lane count (I3b step 6).
    for (const lanes of [4, 8]) {
      const preset = cases.find((candidate) => candidate.id === `preset/reference/flagship-${lanes}-lanes`)!
      const track = preset.project.tracks.find((candidate) => candidate.id === preset.trackId) as InstrumentTrack
      expect(track.voices).toMatchObject({ count: 8, unison: { lanes, detune: 20, spread: 0.5, blend: 1 } })
    }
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

  it('has an idle part: the same track and clip length with no notes', () => {
    expect(measuredNotes('idle')).toEqual([])
    const preset = byId('preset/reference/flagship')
    const idle = projectFor(preset, 'idle').tracks.find((candidate) => candidate.id === preset.trackId)
    expect(idle?.kind === 'instrument' && idle.clips.map((clip) => clip?.notes.length ?? -1)).toEqual([0])
    expect(idle?.kind === 'instrument' && idle.clips[0]?.lengthBeats).toBe(MEASURED_BEATS)
    expect(JSON.stringify({ ...idle, clips: [] })).toBe(JSON.stringify({ ...projectFor(preset, 'chord').tracks.find((candidate) => candidate.id === preset.trackId), clips: [] }))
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
      { ...row, id: 'preset/g/idle', part: 'idle' },
      { ...row, id: 'preset/g/held', voicesSeen: 0, peak: 0, peakWarmUp: 0 },
    ] as unknown as Parameters<typeof silentCases>[0]
    // e: a voice with a peak of 1e-30; f: a voice in one row and a peak in another, never both in the same row;
    // g: only its idle row sounds, which does not count.
    expect(silentCases(rows)).toEqual(['preset/b', 'preset/d', 'preset/e', 'preset/f', 'preset/g'])
  })

  it("holds the Factory's per-voice rows to ADR-0015 rule 6's 40 µs, and no other row", () => {
    const row = { source: 'factory', part: 'per-voice', median: 12 }
    const rows = [
      { ...row, id: 'preset/factory/a/per-voice' },
      { ...row, id: 'preset/factory/b/per-voice', median: 40 },
      { ...row, id: 'preset/factory/c/per-voice', median: 40.01 },
      { ...row, id: 'preset/factory/d/per-voice', median: Number.NaN },
      { ...row, id: 'preset/factory/e/chord', part: 'chord', median: 300 },
      { ...row, id: 'preset/reference/flagship-4-lanes/per-voice', source: 'reference', median: 63 },
    ] as unknown as Parameters<typeof overBudget>[0]
    expect(overBudget(rows)).toEqual(['preset/factory/c/per-voice 40.01 µs', 'preset/factory/d/per-voice NaN µs'])
  })

  it('names the Factory instruments without a per-voice row, and no other case', () => {
    const cases = [
      { id: 'preset/factory/a', source: 'factory', kind: 'instrument' },
      { id: 'preset/factory/b', source: 'factory', kind: 'instrument' },
      { id: 'preset/factory/fx', source: 'factory', kind: 'effect' },
      { id: 'preset/low-light/c', source: 'low-light', kind: 'instrument' },
    ] as unknown as Parameters<typeof missingPerVoice>[0]
    const rows = [
      { id: 'preset/factory/a/per-voice', part: 'per-voice' },
      { id: 'preset/factory/b/chord', part: 'chord' },
    ] as unknown as Parameters<typeof missingPerVoice>[1]
    expect(missingPerVoice(cases, rows)).toEqual(['preset/factory/b'])
  })

  it('measures a part: rows with the case, voices seen and a finite, audible peak', () => {
    const subset = [byId('preset/reference/flagship'), byId('preset/starters/widener')]
    const rows = measurePart(subset, 'chord')
    expect(rows.map((row) => row.id)).toEqual(['preset/reference/flagship/chord', 'preset/starters/widener/chord'])
    const flagship = rows[0] as NonNullable<(typeof rows)[0]>
    expect(flagship.unit).toBe('us/block')
    expect(flagship.trials).toHaveLength(5)
    expect(flagship.voicesSeen).toBe(CHORD_VOICES)
    expect(flagship.voicesAtTrialEnds).toEqual([4, 4, 4, 4, 4])
    expect(flagship.finite).toBe(true)
    expect(flagship.peak).toBeGreaterThan(0.01)
    expect(flagship.peakWarmUp).toBeGreaterThan(0.01)
    expect(flagship.audibleInTrials).toBe(true)
    expect(AUDIBLE_PEAK).toBe(0.001)
  }, 30_000)

  describe('µs per voice', () => {
    const chord = { id: 'preset/x/chord', part: 'chord', unit: 'us/block', median: 50, trials: [48, 49, 50, 52, 56], spread: 0.16, voicesSeen: 3, voicesAtTrialEnds: [2, 3, 2, 2, 3], finite: true, peak: 0.2, peakWarmUp: 0.2 }
    const idle = { ...chord, id: 'preset/x/idle', part: 'idle', median: 10, trials: [10, 10, 10, 10, 10], voicesSeen: 0, voicesAtTrialEnds: [0, 0, 0, 0, 0], peak: 0, peakWarmUp: 0 }
    const perVoice = (c: Partial<typeof chord> = {}, i: Partial<typeof idle> = {}) => perVoiceRow({ ...chord, ...c } as unknown as PresetRow, { ...idle, ...i } as unknown as PresetRow)

    it('is the chord less the idle track, divided by the voices sounding at the trials, with chord / 4 beside it', () => {
      const result = perVoice()
      if (!('row' in result)) throw new Error(result.reason)
      const row = result.row
      expect(row.id).toBe('preset/x/per-voice')
      expect(row.unit).toBe('us/voice/block')
      expect(row.part).toBe('per-voice')
      expect(row.median).toBeCloseTo((50 - 10) / 2, 12)
      expect(row.trials).toEqual([19, 19.5, 20, 21, 23])
      expect(row.median).toBeCloseTo(median(row.trials), 12)
      expect(row.spread).toBeCloseTo((23 - 19) / 20, 12)
      // The median of the counts at the trials' ends (2), not the most seen at any moment (3).
      expect([row.chordVoices, row.chordVoicesMax, row.chordDiv4, row.idleMedian]).toEqual([2, 3, 50 / CHORD_VOICES, 10])
      expect('divisor' in row || 'perVoiceExact' in row).toBe(false)
    })

    it('has no row, and says why, when no voice sounded at the trials or the chord costs no more than the idle track', () => {
      expect(perVoice({ voicesSeen: 1, voicesAtTrialEnds: [0, 0, 0, 1, 0] })).toEqual({ reason: 'no per-voice row: no voice sounded at the end of most chord trials' })
      const noisy = perVoice({}, { median: 50 })
      expect('reason' in noisy && noisy.reason).toBe('no per-voice row: the chord (50.00 us per block) costs no more than the idle track (50.00)')
      expect('reason' in perVoice({}, { median: 60 })).toBe(true)
    })

    it('finds the idle rows that made a sound or are not finite', () => {
      const rows = [
        idle,
        { ...idle, id: 'preset/y/idle', voicesSeen: 1 },
        { ...idle, id: 'preset/z/idle', peak: 1e-3 },
        { ...idle, id: 'preset/v/idle', finite: false },
        { ...chord, id: 'preset/w/chord' },
      ] as unknown as PresetRow[]
      expect(soundingIdle(rows)).toEqual(['preset/y/idle', 'preset/z/idle', 'preset/v/idle'])
    })
  })

  describe('the assembly check the measure file makes', () => {
    const instrument = byIdOrThrow('preset/reference/flagship')
    const effect = byIdOrThrow('preset/starters/widener')
    function byIdOrThrow(id: string): PresetCase {
      const found = presetCases().find((preset) => preset.id === id)
      if (!found) throw new Error(id)
      return found
    }
    const row = (id: string) => ({ id, part: id.slice(id.lastIndexOf('/') + 1) }) as unknown as PresetRow
    const rowsOf = (...ids: string[]) => ids.map(row)
    const complete = [...['held', 'chord', 'pattern', 'idle', 'per-voice'].map((part) => `${instrument.id}/${part}`), ...['held', 'chord', 'pattern'].map((part) => `${effect.id}/${part}`)]
    const skipped = (id: string): SkippedCase => ({ id, source: 'reference', name: 'x', reason: 'no per-voice row: test' })

    it('accepts rows in order: an effect has no idle and no per-voice row, a skipped instrument case no per-voice row', () => {
      expect(assemblyProblems([instrument, effect], rowsOf(...complete), [])).toEqual([])
      expect(assemblyProblems([instrument, effect], rowsOf(...complete.filter((id) => !id.endsWith('/per-voice'))), [skipped(instrument.id)])).toEqual([])
    })

    it('reports rows out of order, an idle row of an effect, a missing row and a bad skipped entry', () => {
      const swapped = [...complete]
      swapped.splice(0, 2, complete[1] as string, complete[0] as string)
      expect(assemblyProblems([instrument, effect], rowsOf(...swapped), [])).toHaveLength(1)
      const withIdle = assemblyProblems([instrument, effect], rowsOf(...complete, `${effect.id}/idle`), [])
      expect(withIdle.some((problem) => problem.includes('idle row of an effect'))).toBe(true)
      expect(assemblyProblems([instrument, effect], rowsOf(...complete.slice(1)), [])).toHaveLength(1)
      expect(assemblyProblems([instrument, effect], rowsOf(...complete), [skipped(effect.id)]).length).toBeGreaterThan(0)
      expect(assemblyProblems([instrument, effect], rowsOf(...complete), [skipped(instrument.id)])).toHaveLength(1)
    })
  })
})
