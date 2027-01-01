import { describe, expect, it } from 'vitest'
import { QUALITY_CHOICES, draftNote, pickedQuality } from './quality-model'

describe('the sound quality dialog', () => {
  it('offers Normal and High, each with what it costs', () => {
    expect(QUALITY_CHOICES.map((choice) => choice.title)).toEqual(['Normal', 'High'])
    expect(QUALITY_CHOICES.every((choice) => choice.cost.length > 0)).toBe(true)
  })

  it('shows neither as picked for a Draft file, with a line saying so', () => {
    expect(pickedQuality('normal')).toBe('normal')
    expect(pickedQuality('high')).toBe('high')
    expect(pickedQuality('draft')).toBeNull()
    expect(draftNote('draft')).toMatch(/Draft/)
    expect(draftNote('normal')).toBeNull()
    expect(draftNote('high')).toBeNull()
  })
})
