import { describe, expect, it } from 'vitest'
import { sanitizeFrames } from './sanitize'

const bits = (values: Float32Array) => Array.from(new Uint32Array(values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength)))

describe('sanitizeFrames', () => {
  it('replaces NaN, +Infinity and -Infinity with 0 and counts them', () => {
    const buffer = Float32Array.of(0.5, NaN, Infinity, -Infinity, -0.25)
    expect(sanitizeFrames(buffer, buffer.length)).toBe(3)
    expect(Array.from(buffer)).toEqual([0.5, 0, 0, 0, -0.25])
  })

  it('leaves finite frames bit for bit as they were, -0 and denormals included', () => {
    const denormal = 2 ** -140
    const buffer = Float32Array.of(-0, denormal, -denormal, 3.4028234663852886e38, -1, 0)
    const before = bits(buffer)
    expect(sanitizeFrames(buffer, buffer.length)).toBe(0)
    expect(bits(buffer)).toEqual(before)
    expect(Object.is(buffer[0], -0)).toBe(true)
  })

  it('touches only the first `frames` frames', () => {
    const buffer = Float32Array.of(NaN, Infinity, NaN, -Infinity)
    expect(sanitizeFrames(buffer, 2)).toBe(2)
    expect(Array.from(buffer.slice(0, 2))).toEqual([0, 0])
    expect(buffer[2]).toBeNaN()
    expect(buffer[3]).toBe(-Infinity)
  })

  it('counts nothing for no frames', () => {
    expect(sanitizeFrames(Float32Array.of(NaN), 0)).toBe(0)
  })
})
