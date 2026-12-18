import { createDemoProject, defaultVoiceSettings, type InstrumentTrack } from '@core'
import { describe, expect, it } from 'vitest'
import { capNote, tuningChoiceOf, tuningValueOf, voiceCap } from './voices-model'

describe('the voices popover’s numbers', () => {
  it('the count the cap allows follows the lanes: 128 copies in all, 32 voices at most', () => {
    expect([1, 2, 3, 4, 8].map(voiceCap)).toEqual([32, 32, 32, 32, 16])
  })

  it('says it beside the lanes', () => {
    expect(capNote({ ...defaultVoiceSettings(), unison: { ...defaultVoiceSettings().unison, lanes: 8 } })).toBe('16 voices at most with 8 lanes (128 copies of the voice in all)')
    expect(capNote(defaultVoiceSettings())).toContain('with 1 lane ')
  })

  it('a track’s tuning is follow, 12-TET or a file, and each comes back as the choice that made it', () => {
    const track = createDemoProject().tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
    expect(tuningValueOf(track)).toBe('follow')
    expect(tuningValueOf({ tuning: { kind: '12tet', a4: 440 } })).toBe('12tet')
    expect(tuningValueOf({ tuning: { kind: 'scala', tuningId: 'tuning-1' } })).toBe('file:tuning-1')
    expect(tuningChoiceOf('follow')).toBeUndefined()
    expect(tuningChoiceOf('12tet')).toEqual({ kind: '12tet', a4: 440 })
    expect(tuningChoiceOf('file:tuning-1')).toEqual({ kind: 'scala', tuningId: 'tuning-1' })
  })
})
