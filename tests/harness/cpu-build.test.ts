import { describe, expect, it } from 'vitest'
import { SPARE_VOICES } from '../../src/core/instrument'
import { MAX_VOICE_COPIES } from '../../src/core/project'
import { BUILD_SHAPES, buildRowId, measureBuild, shapeSettings } from './cpu-build'

/* The build runner's own code (`cpu-build.ts`); the measurement runs only under `npm run measure`. */

describe('the build runner', () => {
  it('measures today’s default, both shapes of the cap and the 256 copies it rules out', () => {
    expect(BUILD_SHAPES.map(buildRowId)).toEqual(['build/flagship/8x1', 'build/flagship/32x1', 'build/flagship/32x4', 'build/flagship/16x8', 'build/flagship/32x8'])
    const atCap = BUILD_SHAPES.filter(({ count, lanes }) => count * lanes === MAX_VOICE_COPIES)
    expect(atCap.map(({ lanes }) => lanes)).toEqual([4, 8])
    expect(shapeSettings({ count: 16, lanes: 8 })).toMatchObject({ count: 16, mode: 'poly', unison: { lanes: 8, detune: 20, spread: 0.5, blend: 1 } })
  })

  it('reports a shape’s copies, its cap, its times and the memory an instrument holds', () => {
    const row = measureBuild({ count: 2, lanes: 2 }, 2, 1, 2)
    expect(row).toMatchObject({ id: 'build/flagship/2x2', unit: 'ms/build', count: 2, lanes: 2, copies: (2 + SPARE_VOICES) * 2, withinCap: true })
    expect(row.trials).toHaveLength(2)
    expect(row.median).toBeGreaterThan(0)
    expect(row.planMs).toBeGreaterThan(0)
    // The pool, read off the instrument's own: the graph region and a copy of the voice region per voice and spare and lane, at least
    // a block of float32 each, and every buffer in it whole blocks of float32. The process-wide `arrayBufferBytes` is not asserted: other
    // test files in the same worker free buffers inside its window (it read 0 in about one full `npm test` in ten), so it is a figure
    // for `npm run measure` only.
    expect(row.poolBytes).toBeGreaterThan(row.copies * 128 * 4)
    expect(row.poolBytes % (128 * 4)).toBe(0)
    expect(Number.isFinite(row.arrayBufferBytes)).toBe(true)
  })
})
