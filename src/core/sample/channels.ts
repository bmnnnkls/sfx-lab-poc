import type { SampleAudio } from './types'

/**
 * The only ways engine code reads a sample's channels. Playing everything as mono again, or reading more channels,
 * is a change here and nowhere else.
 */

/** Which channel a stereo read wants: 0 left, 1 right. A mono sample gives its one channel for both. */
export type SampleChannel = 0 | 1

/**
 * How many channels a sample keeps of a file of `fileChannels` (`SampleInfo.channels`): two for a stereo file, one for any
 * other, a file of more than two being kept as their average (the decoder's `keepChannels`). What the sampler plays and what
 * the wave editor shows before the audio is loaded.
 */
export const keptChannels = (fileChannels: number): 1 | 2 => (fileChannels === 2 ? 2 : 1)

/** How many frames the sample has. */
export const frameCount = (audio: SampleAudio): number => audio.channels[0]?.length ?? 0

/** How much memory the decoded audio takes: 4 bytes per frame and channel. What the caches' budgets count. */
export const decodedBytes = (audio: SampleAudio): number => frameCount(audio) * audio.channels.length * 4

/**
 * `channel`'s value at `index`, and 0 wherever `channel[index] ?? 0` gave 0: a missing channel, and an index that isn't
 * an element (a fraction, a negative, NaN, ±Infinity, or past the end). Most callers pass a floored position, but not all:
 * a sampler looping from a fractional loop start (`SampleLoop.from`, stored as given) wraps to that fraction. Read inside
 * a check rather than as `channel[index] ?? 0`: a read that may miss gives a number or `undefined`, which boxes the double
 * in the audio loops that call this (ADR-0005 rule 1). `-0` reads element 0, as the property key "0" did.
 */
const valueAt = (channel: Float32Array | undefined, index: number): number =>
  channel !== undefined && index >= 0 && index < channel.length && Math.floor(index) === index ? (channel[index] as number) : 0

/**
 * The sample's mono value at `index`, 0 where it has none (see `valueAt`): the one channel, or the average of two. The same
 * arithmetic as `toMono` (the sum rounded to 32 bits, then halved and rounded), so a stereo file reads what the old mix
 * gave, bit for bit.
 */
export const monoAt = (audio: SampleAudio, index: number): number => {
  const { channels } = audio
  const left = valueAt(channels[0], index)
  if (channels.length < 2) return left
  return Math.fround(Math.fround(left + valueAt(channels[1], index)) / 2)
}

/** One channel's value at `index`, 0 where it has none (see `valueAt`). A mono sample is the same in both. */
export const channelAt = (audio: SampleAudio, channel: SampleChannel, index: number): number =>
  valueAt(audio.channels[channel] ?? audio.channels[0], index)
