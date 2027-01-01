import { describe, expect, it } from 'vitest'
import { createNonFiniteCount } from '../instrument'
import { AudioBoard } from './audio-board'

const bits = (values: Float32Array) => Array.from(new Uint32Array(values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength)))

describe('AudioBoard.readFinite: the send board’s sanitizing point', () => {
  const denormal = 2 ** -140
  /** A slot holding, in both channels, finite frames of every awkward kind with non-finite frames between them. */
  const filled = () => {
    const board = new AudioBoard()
    board.sync(['r'])
    // Written into the slot as they are: an `add` onto the cleared slot would make -0 into 0 + -0, which is 0.
    const [left, right] = board.read('r') as [Float32Array, Float32Array]
    left.set([-0, denormal, NaN, -denormal, 3.4028234663852886e38, Infinity, -1, 0.25])
    right.set([-Infinity, 0.5, -0, NaN, NaN, denormal, 1, -0.75])
    return board
  }

  it('replaces each non-finite frame of both channels with 0 and counts it', () => {
    const board = filled()
    const count = createNonFiniteCount()
    const [left, right] = board.readFinite('r', 8, count) as [Float32Array, Float32Array]
    expect(count.frames).toBe(5)
    expect([left[2], left[5], right[0], right[3], right[4]]).toEqual([0, 0, 0, 0, 0])
  })

  it('leaves every finite frame bit for bit as it was, -0 and denormals included, and counts on into the same total', () => {
    const board = filled()
    const [left, right] = board.read('r') as [Float32Array, Float32Array]
    const finite = (channel: Float32Array) => bits(channel).filter((_, i) => Number.isFinite(channel[i]))
    const before = [finite(left), finite(right)]
    const count = { frames: 7 }
    board.readFinite('r', 8, count)
    expect(count.frames).toBe(12)
    const kept = (channel: Float32Array, nonFinite: readonly number[]) => bits(channel).filter((_, i) => !nonFinite.includes(i))
    expect([kept(left, [2, 5]), kept(right, [0, 3, 4])]).toEqual(before)
    expect(Object.is(left[0], -0) && Object.is(right[2], -0)).toBe(true)
  })

  it('touches only the first `frames`, and reads nothing for a track without a slot', () => {
    const board = filled()
    const count = createNonFiniteCount()
    const [left] = board.readFinite('r', 4, count) as [Float32Array, Float32Array]
    expect(count.frames).toBe(3) // left[2], right[0], right[3]
    expect(left[5]).toBe(Infinity)
    expect(board.readFinite('nowhere', 8, count)).toBeUndefined()
    expect(count.frames).toBe(3)
  })
})
