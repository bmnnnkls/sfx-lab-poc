import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import { RIGHT, isStereoBuffer } from '../stereo'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ProcessContextV2 } from '../types'

export const TRACK_IN_TYPE = 'trackIn'

/**
 * Where a track's insert graph starts: the track's own sound, before its effects. Silent anywhere else.
 * It handles the layout itself (ADR-0006 rule 4): its output has the node's channels (`PatchNode.stereo`), one or two.
 * With one it reads a mono input as it is and a stereo one as the average of its channels; with two each channel reads its
 * own, and a mono input is heard in both.
 */
class TrackIn implements DspNodeV2 {
  reset(): void {}

  process({ frames, input: given }: ProcessContextV2, io: NodeIO): void {
    const channels = io.outputs[0]
    const left = channels?.[0]
    if (!channels || !left) return
    const right = channels[1]
    const input = given ?? SILENT_BLOCK
    if (!isStereoBuffer(input)) {
      // A whole mono block is copied as it is (`set`, no allocation); a shorter one frame by frame.
      if (frames === MAX_BLOCK_FRAMES && input.length === MAX_BLOCK_FRAMES) {
        left.set(input)
        right?.set(input)
        return
      }
      for (let i = 0; i < frames; i++) left[i] = input[i] as number
      if (right) for (let i = 0; i < frames; i++) right[i] = input[i] as number
    } else if (!right) {
      for (let i = 0; i < frames; i++) left[i] = ((input[i] as number) + (input[RIGHT + i] as number)) / 2
    } else {
      for (let i = 0; i < frames; i++) {
        left[i] = input[i] as number
        right[i] = input[RIGHT + i] as number
      }
    }
  }
}

export const trackInNode: NodeDefinitionV2 = {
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
