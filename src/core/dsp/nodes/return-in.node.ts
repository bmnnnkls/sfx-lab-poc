import { MAX_BLOCK_FRAMES } from '../block'
import { RIGHT, STEREO_FRAMES } from '../stereo'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ProcessContextV2 } from '../types'

export const RETURN_IN_TYPE = 'returnIn'
export const MASTER_IN_TYPE = 'masterIn'
export const GROUP_IN_TYPE = 'groupIn'

/** A stereo source: the signal a graph was given to process (a mono one is heard in both channels; none is silence). */
class StereoIn implements DspNodeV2 {
  /** A copy of a stereo input, made each whole block, and its two channels as views: all made here, none in `process`. */
  private readonly scratch = new Float32Array(STEREO_FRAMES)
  private readonly scratchLeft = this.scratch.subarray(0, MAX_BLOCK_FRAMES)
  private readonly scratchRight = this.scratch.subarray(RIGHT, STEREO_FRAMES)

  reset(): void {}

  process({ frames, input }: ProcessContextV2, io: NodeIO): void {
    const channels = io.outputs[0]
    const left = channels?.[0]
    const right = channels?.[1]
    if (!left || !right) return
    if (!input) {
      left.fill(0, 0, frames)
      right.fill(0, 0, frames)
      return
    }
    // A whole block is block copies: a mono input into both channels, a stereo one through the scratch, half by half.
    if (frames === MAX_BLOCK_FRAMES && left.length === MAX_BLOCK_FRAMES && right.length === MAX_BLOCK_FRAMES) {
      if (input.length === MAX_BLOCK_FRAMES) {
        left.set(input)
        right.set(input)
        return
      }
      if (input.length === STEREO_FRAMES) {
        this.scratch.set(input)
        left.set(this.scratchLeft)
        right.set(this.scratchRight)
        return
      }
    }
    // A part of a block (the engine splits blocks at events) frame by frame, 0 past the input's end, read inside a bounds
    // check: `input[i] ?? 0` boxes a double a frame (rule 1).
    const length = input.length
    const from = length === STEREO_FRAMES ? RIGHT : 0
    for (let i = 0; i < frames; i++) {
      const j = from + i
      left[i] = i < length ? (input[i] as number) : 0
      right[i] = j < length ? (input[j] as number) : 0
    }
  }
}

const stereoIn = (type: string, label: string): NodeDefinitionV2 => ({
  type,
  label,
  inputs: [],
  // Two channels, until I3a's layouts (ADR-0006).
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: [],
  insertOnly: true,
  channels: 'layout',
  create: () => new StereoIn(),
})

/** Where a return track's insert graph starts: everything the other tracks have sent to it, summed. */
export const returnInNode = stereoIn(RETURN_IN_TYPE, 'Return in')

/** Where the master graph starts: the mix of all tracks and returns. */
export const masterInNode = stereoIn(MASTER_IN_TYPE, 'Master in')

/** Where a group bus's graph starts: its members' sound after their faders, summed. */
export const groupInNode = stereoIn(GROUP_IN_TYPE, 'Group in')
