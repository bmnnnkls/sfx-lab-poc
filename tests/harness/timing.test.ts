import { describe, expect, it } from 'vitest'
import { differsBy, measuredRow, median, relativeDifference, spread, timeInterleaved, timeTrials } from './timing'

describe('harness timing', () => {
  it('takes the median of an odd and an even count', () => {
    expect(median([5, 1, 3])).toBe(3)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(() => median([])).toThrow()
  })

  it('measures the spread as the range over the median', () => {
    expect(spread([9, 10, 11])).toBeCloseTo(0.2)
    expect(spread([0, 0])).toBe(0)
  })

  it('compares two medians symmetrically, as a fraction of the smaller', () => {
    expect(relativeDifference(90, 108)).toBeCloseTo(0.2)
    expect(relativeDifference(108, 90)).toBeCloseTo(0.2)
    expect(relativeDifference(0, 0)).toBe(0)
    expect(relativeDifference(0, 1)).toBe(Infinity)
    expect(differsBy(100, 105)).toBe(false)
    expect(differsBy(100, 115)).toBe(true)
    expect(differsBy(115, 100)).toBe(true)
  })

  it('flags a row one median of which is more than 10% above the other', () => {
    expect(differsBy(100, 110)).toBe(false)
    expect(differsBy(100, 110.5)).toBe(true)
    expect(differsBy(110.5, 100)).toBe(true)
    expect(differsBy(0, 1)).toBe(true)
  })

  it('never flags two medians within an absolute tolerance, and still flags the relative difference beyond it', () => {
    expect(differsBy(0, 0.1)).toBe(true)
    expect(differsBy(0, 0.1, 0.1, 1)).toBe(false)
    expect(differsBy(0.1, 0, 0.1, 1)).toBe(false)
    expect(differsBy(0, 1, 0.1, 1)).toBe(false)
    expect(differsBy(0, 1.01, 0.1, 1)).toBe(true)
    expect(differsBy(10, 12, 0.1, 1)).toBe(true)
    expect(differsBy(10, 10.9, 0.1, 1)).toBe(false)
    expect(differsBy(100, 115, 0.1, 0)).toBe(true)
  })

  it('warms up once, then times every trial', () => {
    let calls = 0
    let warm = 0
    const times = timeTrials(() => calls++, { trials: 5, warmUp: () => warm++ })
    expect(times).toHaveLength(5)
    expect(calls).toBe(5)
    expect(warm).toBe(1)
  })

  it('divides the trials into a per-unit row', () => {
    const row = measuredRow('x', 'ms/block', [375, 750, 375], 375)
    expect(row.trials).toEqual([1, 2, 1])
    expect(row.median).toBe(1)
    expect(row.spread).toBe(1)
  })

  it('scales a row to another unit', () => {
    const row = measuredRow('x', 'us/block', [1, 2, 3], 1000, 1000)
    expect(row.trials).toEqual([1, 2, 3])
    expect(row.median).toBe(2)
  })

  it('interleaves the trials and reverses the order on every odd one', () => {
    const order: string[] = []
    const times = timeInterleaved(['a', 'b', 'c'].map((name) => () => order.push(name)), 3)
    expect(order).toEqual(['a', 'b', 'c', 'c', 'b', 'a', 'a', 'b', 'c'])
    expect(times.map((trials) => trials.length)).toEqual([3, 3, 3])
  })
})
