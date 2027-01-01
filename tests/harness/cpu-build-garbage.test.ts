import { describe, expect, it } from 'vitest'
import { GARBAGE_CASES, garbageRowId, measureEditGarbage } from './cpu-build-garbage'

/* The edit-garbage runner's own code (`cpu-build-garbage.ts`); the measurement runs only under `npm run measure`. */

describe('the edit-garbage runner', () => {
  it('measures both edits, with the plans handed over again and with a copy per edit, live and allocated', () => {
    expect(GARBAGE_CASES.flatMap((of) => [garbageRowId(of, 'live'), garbageRowId(of, 'allocated')])).toEqual([
      'garbage/voice80/32x1/count-32-24/live',
      'garbage/voice80/32x1/count-32-24/allocated',
      'garbage/voice80/32x1/one-node/live',
      'garbage/voice80/32x1/one-node/allocated',
      'garbage/voice80/32x1/count-32-24/posted/live',
      'garbage/voice80/32x1/count-32-24/posted/allocated',
      'garbage/voice80/32x1/one-node/posted/live',
      'garbage/voice80/32x1/one-node/posted/allocated',
    ])
  })

  it('reports the heap and the buffers one edit leaves live and allocates', async () => {
    const [live, allocated] = await measureEditGarbage({ edit: 'node', posted: false }, 4, 1, 2, 1)
    expect(live).toMatchObject({ id: 'garbage/voice80/4x1/one-node/live', unit: 'bytes/edit', edit: 'node', posted: false, voices: 4, measure: 'live' })
    expect(allocated).toMatchObject({ id: 'garbage/voice80/4x1/one-node/allocated', measure: 'allocated' })
    // Each edit's own pool at least: six voices of 80 nodes, a block of float32 each.
    expect(live!.bufferBytes).toBeGreaterThan(6 * 80 * 128 * 4)
    // What an edit allocates holds what it leaves.
    expect(allocated!.heapBytes).toBeGreaterThan(live!.heapBytes)
    expect(allocated!.bufferBytes).toBeGreaterThanOrEqual(live!.bufferBytes * 0.9)
  })
})
