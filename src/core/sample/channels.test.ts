import { describe, expect, it } from 'vitest'
import { channelAt, frameCount, keptChannels, monoAt, toMono } from '.'

const noise = (length: number, seed: number) => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 31 - 1
  })
}

describe('reading channels', () => {
  it('monoAt is toMono, bit for bit, for one and two channels', () => {
    for (const channels of [[noise(4096, 1)], [noise(4096, 2), noise(4096, 3)]]) {
      const mix = toMono(channels)
      const audio = { sampleRate: 48000, channels }
      for (let i = 0; i < mix.length; i++) expect(Object.is(monoAt(audio, i), mix[i])).toBe(true)
    }
  })

  it('reads 0 outside the sample, and a mono sample the same in both channels', () => {
    const mono = { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25)] }
    const stereo = { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25), Float32Array.of(0.1, 0.2)] }
    expect(frameCount(mono)).toBe(2)
    expect(frameCount({ sampleRate: 48000, channels: [] })).toBe(0)
    expect([monoAt(mono, -1), monoAt(mono, 2), monoAt(stereo, 5), channelAt(stereo, 1, 2)]).toEqual([0, 0, 0, 0])
    expect([channelAt(mono, 0, 1), channelAt(mono, 1, 1)]).toEqual([-0.25, -0.25])
    expect([channelAt(stereo, 0, 0), channelAt(stereo, 1, 0)]).toEqual([0.5, Math.fround(0.1)])
  })

  it('reads 0 where the bounds-checked reader has nothing, as the old `?? 0` did', () => {
    const none = { sampleRate: 48000, channels: [] }
    const mono = { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25)] }
    // A right channel shorter than the left: past its end it adds 0.
    const uneven = { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25), Float32Array.of(0.1)] }
    expect([monoAt(none, 0), channelAt(none, 0, 0), channelAt(none, 1, 0), monoAt(mono, Number.NaN)]).toEqual([0, 0, 0, 0])
    expect(monoAt(uneven, 1)).toBe(Math.fround(Math.fround(-0.25 + 0) / 2))
    expect(Object.is(monoAt(mono, -0), 0.5)).toBe(true)
  })

  it('reads what `channel[index] ?? 0` read for every kind of index: a fraction, a negative, NaN, ±Infinity, past the end', () => {
    // The reader before step 7 of I1, as the oracle.
    const old = (channel: Float32Array | undefined, index: number): number => channel?.[index] ?? 0
    const oldMono = (channels: readonly Float32Array[], index: number): number => {
      const left = old(channels[0], index)
      return channels.length < 2 ? left : Math.fround(Math.fround(left + old(channels[1], index)) / 2)
    }
    const indices = [0, -0, 1, 2, 3, 0.5, 1.5, 2.999, -1, -0.5, -2, 4, 4.5, 2 ** 31, 2 ** 53, 1e300, Number.NaN, Infinity, -Infinity, Number.MIN_VALUE, 1 - Number.EPSILON]
    const audios = [
      { sampleRate: 48000, channels: [] },
      { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25, 0.75, 1)] },
      { sampleRate: 48000, channels: [Float32Array.of(0.5, -0.25, 0.75, 1), Float32Array.of(0.1, 0.2, 0.3)] },
    ]
    for (const audio of audios) {
      for (const index of indices) {
        expect(Object.is(monoAt(audio, index), oldMono(audio.channels, index)), `monoAt ${audio.channels.length} ${index}`).toBe(true)
        for (const channel of [0, 1] as const) {
          const expected = old(audio.channels[channel] ?? audio.channels[0], index)
          expect(Object.is(channelAt(audio, channel, index), expected), `channelAt ${audio.channels.length} ${channel} ${index}`).toBe(true)
        }
      }
    }
  })
})

describe('keptChannels', () => {
  it('is two for a stereo file and one for any other: a file of more than two is kept as their average', () => {
    expect([1, 2, 3, 6, 8, 0].map(keptChannels)).toEqual([1, 2, 1, 1, 1, 1])
  })
})
