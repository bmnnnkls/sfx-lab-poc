import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import type { Channels, DspNode, NodeDefinition, NodeIO, ProcessContext } from '../types'

/** No input: one silent channel. */
const SILENT_INPUT: Channels = [SILENT_BLOCK]

export const TRACK_IN_TYPE = 'trackIn'

/**
 * Where a track's insert graph starts: the track's own sound, before its effects. Silent anywhere else.
 * It handles the layout itself (ADR-0006 rule 4): its output has the node's channels (`PatchNode.stereo`), one or two.
 * With one it reads a mono input as it is and a stereo one as the average of its channels; with two each channel reads its
 * own, and a mono input is heard in both.
 */
class TrackIn implements DspNode {
  reset(): void {}

  process({ frames, input: given }: ProcessContext, io: NodeIO): void {
    const channels = io.outputs[0]
    const left = channels?.[0]
    if (!channels || !left) return
    const right = channels[1]
    const input = given ?? SILENT_INPUT
    const inLeft = input[0] as Float32Array
    if (input.length < 2) {
      // A whole mono block is copied as it is (`set`, no allocation); a shorter one frame by frame.
      if (frames === MAX_BLOCK_FRAMES && inLeft.length === MAX_BLOCK_FRAMES) {
        left.set(inLeft)
        right?.set(inLeft)
        return
      }
      for (let i = 0; i < frames; i++) left[i] = inLeft[i] as number
      if (right) for (let i = 0; i < frames; i++) right[i] = inLeft[i] as number
      return
    }
    const inRight = input[1] as Float32Array
    if (!right) {
      for (let i = 0; i < frames; i++) left[i] = ((inLeft[i] as number) + (inRight[i] as number)) / 2
    } else {
      for (let i = 0; i < frames; i++) {
        left[i] = inLeft[i] as number
        right[i] = inRight[i] as number
      }
    }
  }
}

export const trackInNode: NodeDefinition = {
  type: TRACK_IN_TYPE,
  label: 'Track in',
  inputs: [],
  // No channel count of its own: the node's (one, or two when `PatchNode.stereo`), until I3a's layouts.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  insertOnly: true,
  channels: 'layout',
  create: () => new TrackIn(),
}
