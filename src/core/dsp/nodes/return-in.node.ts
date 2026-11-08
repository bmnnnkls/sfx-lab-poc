import { MAX_BLOCK_FRAMES } from '../block'
import type { DspNode, NodeDefinition, NodeIO, ProcessContext } from '../types'

export const RETURN_IN_TYPE = 'returnIn'
export const MASTER_IN_TYPE = 'masterIn'
export const GROUP_IN_TYPE = 'groupIn'

/** A stereo source: the signal a graph was given to process (a mono one is heard in both channels; none is silence). */
class StereoIn implements DspNode {
  reset(): void {}

  process({ frames, input }: ProcessContext, io: NodeIO): void {
    const channels = io.outputs[0]
    const left = channels?.[0]
    const right = channels?.[1]
    if (!left || !right) return
    if (!input) {
      left.fill(0, 0, frames)
      right.fill(0, 0, frames)
      return
    }
    // A mono input is heard in both channels.
    const inLeft = input[0] as Float32Array
    const inRight = (input.length > 1 ? input[1] : inLeft) as Float32Array
    // A whole block is block copies.
    if (frames === MAX_BLOCK_FRAMES && left.length === MAX_BLOCK_FRAMES && right.length === MAX_BLOCK_FRAMES && inLeft.length === MAX_BLOCK_FRAMES && inRight.length === MAX_BLOCK_FRAMES) {
      left.set(inLeft)
      right.set(inRight)
      return
    }
    // A part of a block (the engine splits blocks at events) frame by frame, 0 past the input's end, read inside a bounds
    // check: `input[i] ?? 0` boxes a double a frame (rule 1).
    const leftLength = inLeft.length, rightLength = inRight.length
    for (let i = 0; i < frames; i++) {
      left[i] = i < leftLength ? (inLeft[i] as number) : 0
      right[i] = i < rightLength ? (inRight[i] as number) : 0
    }
  }
}

const stereoIn = (type: string, label: string): NodeDefinition => ({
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
