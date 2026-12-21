import { describe, expect, it } from 'vitest'
import { clampA4, pairTuningFiles } from './tuning-model'

describe('the files chosen for a tuning', () => {
  it('a scale is named after its file, and takes the mapping chosen with it', () => {
    expect(pairTuningFiles([{ name: 'just.scl', text: 'S' }])).toEqual({ name: 'just', scl: 'S' })
    expect(pairTuningFiles([{ name: 'MAP.KBM', text: 'M' }, { name: 'Just Fifths.SCL', text: 'S' }])).toEqual({ name: 'Just Fifths', scl: 'S', kbm: 'M' })
  })

  it('anything else comes back as the message that says why', () => {
    expect(pairTuningFiles([])).toMatch(/\.scl/)
    expect(pairTuningFiles([{ name: 'map.kbm', text: '' }])).toMatch(/without a scale/)
    expect(pairTuningFiles([{ name: 'a.scl', text: '' }, { name: 'b.scl', text: '' }])).toMatch(/one \.scl/)
    expect(pairTuningFiles([{ name: 'a.scl', text: '' }, { name: 'a.kbm', text: '' }, { name: 'b.kbm', text: '' }])).toMatch(/at most one \.kbm/)
    expect(pairTuningFiles([{ name: 'a.scl', text: '' }, { name: 'a.wav', text: '' }])).toMatch(/\.scl file/)
  })

  it('holds a reference pitch to 400 to 480 Hz', () => {
    expect([clampA4(300), clampA4(432), clampA4(500)]).toEqual([400, 432, 480])
  })
})
