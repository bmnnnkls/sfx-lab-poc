import { describe, expect, it } from 'vitest'
import type { ParamFrame, ParamSpec } from '../types'
import { HeldParams, everyParam } from './held-params'

const SPECS: readonly ParamSpec[] = [
  { id: 'gain', label: 'Gain', min: 0, max: 2, default: 1 },
  { id: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 1000 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5 },
]

const frameOf = (values: number[], buffers: Array<Float32Array | null>): ParamFrame => ({ values: Float64Array.from(values), buffers, latched: new Uint16Array(values.length) })

describe('HeldParams', () => {
  it('names an unknown parameter to read per frame as an error', () => {
    expect(() => new HeldParams(SPECS, ['gain', 'nope'])).toThrow(/no parameter nope/)
    expect(everyParam(SPECS)).toEqual(['gain', 'cutoff', 'mix'])
  })

  it('splits the buffers of a block: `frame` takes the named ones, `sample` the others', () => {
    const held = new HeldParams(SPECS, ['gain', 'mix'])
    const gain = Float32Array.from({ length: 8 }, (_, i) => 0.1 * i)
    const cutoff = Float32Array.from({ length: 8 }, (_, i) => 100 + i)
    expect(held.begin(frameOf([1, 1000, 0.5], [gain, cutoff, null]))).toBe(2)
    expect([held.framed, held.sampled]).toEqual([1, 1])
    expect([held.isBuffered(0), held.isBuffered(1), held.isBuffered(2)]).toEqual([true, true, false])
    held.frame(3)
    expect(Array.from(held.current)).toEqual([Math.fround(0.3), 1000, 0.5])
    held.sample(7)
    expect(Array.from(held.current)).toEqual([Math.fround(0.3), 107, 0.5])
    // A block without buffers: none counted, nothing buffered.
    expect(held.begin(frameOf([1, 1000, 0.5], [null, null, null]))).toBe(0)
    expect([held.framed, held.sampled, held.isBuffered(0), held.isBuffered(1)]).toEqual([0, 0, false, false])
  })

  it('holds a frame inside the range and keeps the last finite value, per frame and per stretch alike', () => {
    const held = new HeldParams(SPECS, ['gain'])
    held.begin(frameOf([1, 1000, 0.5], [Float32Array.of(5, Number.NaN), Float32Array.of(1, Number.POSITIVE_INFINITY), null]))
    held.frame(0)
    held.sample(0)
    expect([held.current[0], held.current[1]]).toEqual([2, 20])
    held.frame(1)
    held.sample(1)
    expect([held.current[0], held.current[1]]).toEqual([2, 20])
  })

  it('fills a lane as `frame` would, frame by frame, and leaves the parameter at its last value', () => {
    const buffer = Float32Array.of(0.5, 3, Number.NaN, -1, 1.25)
    const lane = new Float64Array(8)
    const byLane = new HeldParams(SPECS, ['gain'])
    byLane.begin(frameOf([0.75, 1000, 0.5], [buffer, null, null]))
    byLane.lane(0, lane, 5)
    const byFrame = new HeldParams(SPECS, ['gain'])
    byFrame.begin(frameOf([0.75, 1000, 0.5], [buffer, null, null]))
    const expected = Array.from({ length: 5 }, (_, i) => {
      byFrame.frame(i)
      return byFrame.current[0] as number
    })
    expect(Array.from(lane.subarray(0, 5))).toEqual(expected)
    expect(expected).toEqual([0.5, 2, 2, 0, 1.25])
    expect(byLane.current[0]).toBe(1.25)
    // Without a buffer the lane is the held value throughout.
    byLane.lane(2, lane, 5)
    expect(Array.from(lane.subarray(0, 5))).toEqual([0.5, 0.5, 0.5, 0.5, 0.5])
  })
})
