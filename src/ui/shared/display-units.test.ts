import type { ParamSpec } from '@core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_UNITS, displayUnits, isKeyParam, pitchUnitFor, formatPhase, formatPitch, hzToNote, noteToHz, resetDisplayUnits, setPitchUnit } from './display-units'
import { formatParam } from './param-scale'

describe('a pitch in three units', () => {
  it('as a note name with the cents off the nearest note', () => {
    expect(formatPitch(60, 'name')).toBe('C4')
    expect(formatPitch(69, 'name')).toBe('A4')
    expect(formatPitch(60.25, 'name')).toBe('C4 +25 ct')
    expect(formatPitch(59.8, 'name')).toBe('C4 −20 ct')
    // Half way between two notes is the upper one, 50 cents flat of it.
    expect(formatPitch(60.5, 'name')).toBe('C#4 −50 ct')
  })

  it('in Hz, with the digits a frequency needs', () => {
    expect(formatPitch(69, 'hz')).toBe('440.00 Hz')
    expect(formatPitch(60, 'hz')).toBe('261.63 Hz')
    expect(formatPitch(33, 'hz')).toBe('55.00 Hz')
    expect(formatPitch(105, 'hz')).toBe('3520.0 Hz')
  })

  it('as the note number, a fraction to two decimals', () => {
    expect(formatPitch(60, 'note')).toBe('60')
    expect(formatPitch(60.256, 'note')).toBe('60.26')
  })

  it('goes between Hz and a note number both ways', () => {
    expect(noteToHz(69)).toBe(440)
    expect(noteToHz(57)).toBeCloseTo(220, 9)
    for (const note of [0, 21.5, 60, 69, 127.25]) expect(hzToNote(noteToHz(note))).toBeCloseTo(note, 9)
  })
})

describe('a phase in two units', () => {
  it('as 0 to 1, or in degrees', () => {
    expect(formatPhase(0.25, 'turns')).toBe('0.25')
    expect(formatPhase(0.25, 'degrees')).toBe('90°')
    expect(formatPhase(1 / 3, 'degrees')).toBe('120°')
    expect(formatPhase(0, 'degrees')).toBe('0°')
  })
})

describe('the unit a browser chose', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    resetDisplayUnits()
  })

  const stubStorage = (initial: Record<string, string> = {}) => {
    const stored = new Map(Object.entries(initial))
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value) })
    resetDisplayUnits()
    return stored
  }

  it('is kept, and read back by the next visit', () => {
    const stored = stubStorage()
    expect(displayUnits()).toEqual(DEFAULT_UNITS)
    setPitchUnit('hz')
    expect(stored.get('sfxlab:pitch-unit')).toBe('"hz"')
    resetDisplayUnits()
    expect(displayUnits().pitch).toBe('hz')
  })

  it('a stored phase unit wins over the default, and without one (or with a bad one) phases show in degrees', () => {
    const quarter: ParamSpec = { id: 'phase', label: 'Phase', min: 0, max: 1, default: 0, format: 'phase' }
    stubStorage({ 'sfxlab:phase-unit': '"turns"' })
    expect(displayUnits().phase).toBe('turns')
    expect(formatParam(quarter, 0.25)).toBe('0.25')
    stubStorage({ 'sfxlab:phase-unit': '"degrees"' })
    expect(displayUnits().phase).toBe('degrees')
    stubStorage()
    expect(displayUnits().phase).toBe('degrees')
    expect(formatParam(quarter, 0.25)).toBe('90°')
    stubStorage({ 'sfxlab:phase-unit': '"radians"' })
    expect(displayUnits().phase).toBe('degrees')
  })

  it('falls back to the default when what was kept is not a unit, or storage is not there', () => {
    stubStorage({ 'sfxlab:pitch-unit': '"cents"', 'sfxlab:phase-unit': 'not json' })
    expect(displayUnits()).toEqual(DEFAULT_UNITS)
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    resetDisplayUnits()
    expect(displayUnits()).toEqual(DEFAULT_UNITS)
    expect(() => setPitchUnit('note')).not.toThrow()
    expect(displayUnits().pitch).toBe('note')
  })

  it('shows a pitch parameter in it', () => {
    stubStorage()
    const spec = { id: 'pitch', label: 'Pitch', min: 0, max: 135, default: 60, format: 'midiNote' } as const
    setPitchUnit('hz')
    expect(formatParam(spec, 69)).toBe('440.00 Hz')
    setPitchUnit('note')
    expect(formatParam(spec, 69)).toBe('69')
    // A key (whole steps: a split's limit, a sampler's root) is never shown in Hz, which under another tuning is not what it sounds.
    const key = { ...spec, id: 'root', step: 1 }
    expect(isKeyParam(key)).toBe(true)
    expect(isKeyParam(spec)).toBe(false)
    setPitchUnit('hz')
    expect(pitchUnitFor(key, 'hz')).toBe('name')
    expect(formatParam(key, 69)).toBe('A4')
    setPitchUnit('note')
    expect(formatParam(key, 69)).toBe('69')
    setPitchUnit('name')
    expect(formatParam(spec, 69.5)).toBe('A#4 −50 ct')
  })
})
