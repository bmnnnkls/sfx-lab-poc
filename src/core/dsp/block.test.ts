import { describe, expect, it } from 'vitest'
import { MODULATION_BLOCK, stretchEnd } from './block'

/** The stretches of a block as `[first, last]` frames, as a node walks them. */
const stretches = (frames: number): Array<[number, number]> => {
  const found: Array<[number, number]> = []
  for (let start = 0; start < frames; start += MODULATION_BLOCK) found.push([start, stretchEnd(start, frames)])
  return found
}

describe('stretchEnd', () => {
  it('cuts a block into stretches of 16 frames, the last one shorter, each ending on its last frame', () => {
    expect(MODULATION_BLOCK).toBe(16)
    expect(stretches(128)).toEqual([[0, 15], [16, 31], [32, 47], [48, 63], [64, 79], [80, 95], [96, 111], [112, 127]])
    expect(stretches(100)).toEqual([[0, 15], [16, 31], [32, 47], [48, 63], [64, 79], [80, 95], [96, 99]])
    expect(stretches(17)).toEqual([[0, 15], [16, 16]])
    expect(stretches(16)).toEqual([[0, 15]])
    expect(stretches(15)).toEqual([[0, 14]])
    expect(stretches(7)).toEqual([[0, 6]])
    expect(stretches(1)).toEqual([[0, 0]])
  })

  it('ends every block on its last frame, whatever its length', () => {
    for (let frames = 1; frames <= 128; frames++) expect(stretches(frames).at(-1)?.[1], `${frames}`).toBe(frames - 1)
  })
})
