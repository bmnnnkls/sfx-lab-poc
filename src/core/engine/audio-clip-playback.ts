import type { AudioClip } from '../project'
import { type SampleAudio, type SampleChannel, channelAt, frameCount, monoAt } from '../sample'

/** What a read takes from a sample: its mono value (the one channel, or the average of two), or one channel. */
export type ReadChannel = 'mono' | SampleChannel

/** The slice of a sample that plays, in (fractional) sample frames: a record its reader keeps and fills (`regionInto`). */
export interface Region {
  startPos: number
  endPos: number
}

/**
 * An audio clip's numbers, copied once per clip object into one typed array (`clipSettings`): a double read from clip
 * objects of several shapes, or passed to a call that isn't inlined, is boxed, and a clip is read every block.
 */
export const CLIP_START = 0
export const CLIP_END = 1
export const CLIP_FADE_IN = 2
export const CLIP_FADE_OUT = 3
export const CLIP_GAIN = 4
export const CLIP_LENGTH_BEATS = 5

const settingsByClip = new WeakMap<AudioClip, Float64Array>()

/** `clip`'s numbers (`CLIP_START` and the rest), made the first time the clip object is played. */
export const clipSettings = (clip: AudioClip): Float64Array => {
  let settings = settingsByClip.get(clip)
  if (!settings) {
    settings = Float64Array.of(clip.start, clip.end, clip.fadeIn, clip.fadeOut, clip.gain, clip.lengthBeats)
    settingsByClip.set(clip, settings)
  }
  return settings
}

/** The region of the clip's `start`..`end` (fractions, in `settings`) in a sample of `sampleLength` frames (`frameCount`), into `into`. */
export const regionInto = (settings: Float64Array, sampleLength: number, into: Region): void => {
  const startPos = settings[CLIP_START]! * sampleLength
  const past = startPos + 1, endPos = settings[CLIP_END]! * sampleLength
  into.startPos = startPos
  // `Math.max(past, endPos)` written out (a tier that calls the builtin boxes its result).
  into.endPos = endPos > past ? endPos : past !== past ? past : endPos !== endPos ? endPos : past
}

/**
 * Where a clip that ignores tempo (`warp: 'off'`) is `beatsSinceStart` beats after it started, reading
 * `framesPerBeat` sample frames a beat: where an arrangement region joined after its start (a seek, or the loop's
 * jump into it) reads from, so it plays in phase. -1 once a non-looping clip has finished.
 */
export const joinedPosition = (beatsSinceStart: number, framesPerBeat: number, region: Region, loop: boolean): number => {
  const advanced = Math.max(0, beatsSinceStart) * framesPerBeat
  const length = region.endPos - region.startPos
  if (!loop && advanced >= length) return -1
  return region.startPos + (loop ? advanced % length : advanced)
}

const valueAt = (sample: SampleAudio, channel: ReadChannel, index: number): number =>
  channel === 'mono' ? monoAt(sample, index) : channelAt(sample, channel, index)

/**
 * The linearly interpolated value of `channel` at a fractional position inside `region`, in place: `io[0]` is the position,
 * and becomes the value (a double passed to or returned from a call that isn't inlined is boxed, three reads a frame). At
 * the end of the region it blends towards the region's start when looping (so loop seams are continuous) or towards
 * silence otherwise.
 */
export const readRegionAt = (sample: SampleAudio, channel: ReadChannel, io: Float64Array, region: Region, loop: boolean): void => {
  const position = io[0]!
  const index = Math.floor(position)
  const fraction = position - index
  const endIndex = Math.min(frameCount(sample), Math.ceil(region.endPos))
  const next = index + 1 < endIndex ? index + 1 : loop ? Math.floor(region.startPos) : -1
  const a = valueAt(sample, channel, index)
  const b = next >= 0 ? valueAt(sample, channel, next) : 0
  io[0] = a + (b - a) * fraction
}
