import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import { type DownmixMatrix, MAX_CHANNELS, downmixInto, downmixMatrix, layoutOf } from '../layout'
import type { Channels, DspNode, NodeDefinition, NodeIO, NodeSetup, ProcessContext } from '../types'
import { fixedUnits } from './build-units'

/** No input: one silent channel. */
const SILENT_INPUT: Channels = [SILENT_BLOCK]

export const TRACK_IN_TYPE = 'trackIn'

/**
 * Where a track's insert graph starts: the track's own sound, before its effects. Silent anywhere else.
 * It handles the layout itself (ADR-0006 rule 4): its output is what reaches it, the channels the graph's owner hands it (an
 * instrument's output, an audio track's two), or the node's override (`PatchNode.channels`), worked out when the graph is compiled.
 * An input of that many channels is copied channel by channel; a mono one is heard in every channel; any other goes through the
 * downmix table (ADR-0006 rule 3): a stereo input into one channel is its average, as before, and into four L, R, 0, 0.
 */
class TrackIn implements DspNode {
  /** By an input's channel count, the matrix to this node's own count; null where none is needed (1, or the same count). */
  private readonly matrices: ReadonlyArray<DownmixMatrix | null>

  constructor(channels: number) {
    this.matrices = Array.from({ length: MAX_CHANNELS + 1 }, (_, count) =>
      count < 2 || count === channels ? null : downmixMatrix(layoutOf(count), layoutOf(channels)),
    )
  }

  reset(): void {}

  process({ frames, input: given }: ProcessContext, io: NodeIO): void {
    const channels = io.outputs[0]
    const left = channels?.[0]
    if (!channels || !left) return
    const input = given ?? SILENT_INPUT
    const inLeft = input[0] as Float32Array
    if (input.length < 2) {
      // A whole mono block is copied as it is (`set`, no allocation); a shorter one frame by frame.
      if (frames === MAX_BLOCK_FRAMES && inLeft.length === MAX_BLOCK_FRAMES) {
        for (let c = 0; c < channels.length; c++) (channels[c] as Float32Array).set(inLeft)
        return
      }
      for (let c = 0; c < channels.length; c++) {
        const out = channels[c] as Float32Array
        for (let i = 0; i < frames; i++) out[i] = inLeft[i] as number
      }
      return
    }
    if (input.length === channels.length) {
      for (let c = 0; c < channels.length; c++) {
        const from = input[c] as Float32Array, out = channels[c] as Float32Array
        for (let i = 0; i < frames; i++) out[i] = from[i] as number
      }
      return
    }
    if (channels.length === 1 && input.length === 2) {
      const inRight = input[1] as Float32Array
      for (let i = 0; i < frames; i++) left[i] = ((inLeft[i] as number) + (inRight[i] as number)) / 2
      return
    }
    const matrix = this.matrices[input.length]
    if (matrix) downmixInto(matrix, input, channels, frames)
  }
}

export const trackInNode: NodeDefinition = {
  type: TRACK_IN_TYPE,
  label: 'Track in',
  inputs: [],
  // No channel count of its own: what the graph's owner hands it (`ChannelEnds.input`), or its `PatchNode.channels`.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  insertOnly: true,
  channels: 'layout',
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  create: (setup: NodeSetup) => new TrackIn(setup.channels),
}
