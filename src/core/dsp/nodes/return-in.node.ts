import { MAX_BLOCK_FRAMES } from '../block'
import { type DownmixMatrix, MAX_CHANNELS, downmixInto, downmixMatrix, layoutOf } from '../layout'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ProcessContext } from '../types'
import { fixedUnits } from './build-units'

export const RETURN_IN_TYPE = 'returnIn'
export const MASTER_IN_TYPE = 'masterIn'
export const GROUP_IN_TYPE = 'groupIn'

/**
 * A graph's start at its owner's layout: the signal the graph was given to process, in as many channels as the layout has
 * (`ChannelEnds.input`; two for a stereo return, group bus or master). An input of that many channels is copied, a mono one is
 * heard in every channel, any other goes through the downmix table (ADR-0006 rule 3); none is silence.
 */
class GraphIn implements DspNode {
  /** By an input's channel count, the matrix to this node's own count; null where none is needed (1, or the same count). */
  private readonly matrices: ReadonlyArray<DownmixMatrix | null>

  constructor(channels: number) {
    this.matrices = Array.from({ length: MAX_CHANNELS + 1 }, (_, count) =>
      count < 2 || count === channels ? null : downmixMatrix(layoutOf(count), layoutOf(channels)),
    )
  }

  reset(): void {}

  process({ frames, input }: ProcessContext, io: NodeIO): void {
    const channels = io.outputs[0]
    if (!channels || !channels[0]) return
    if (!input) {
      for (let c = 0; c < channels.length; c++) (channels[c] as Float32Array).fill(0, 0, frames)
      return
    }
    if (input.length !== channels.length && input.length > 1) {
      const matrix = this.matrices[input.length]
      if (matrix) downmixInto(matrix, input, channels, frames)
      return
    }
    for (let c = 0; c < channels.length; c++) {
      const out = channels[c] as Float32Array
      // A mono input is heard in every channel.
      const from = (input.length > 1 ? input[c] : input[0]) as Float32Array
      // A whole block is a block copy.
      if (frames === MAX_BLOCK_FRAMES && out.length === MAX_BLOCK_FRAMES && from.length === MAX_BLOCK_FRAMES) {
        out.set(from)
        continue
      }
      // A part of a block (the engine splits blocks at events) frame by frame, 0 past the input's end, read inside a bounds
      // check: `input[i] ?? 0` boxes a double a frame (rule 1).
      const length = from.length
      for (let i = 0; i < frames; i++) out[i] = i < length ? (from[i] as number) : 0
    }
  }
}

const graphIn = (type: string, label: string): NodeDefinition => ({
  type,
  label,
  inputs: [],
  // No channel count of its own: what the graph's owner hands it (`ChannelEnds.input`), its layout's.
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  insertOnly: true,
  channels: 'layout',
  // About twice a light node's work to make (the build harness).
  buildUnits: fixedUnits(2),
  create: (setup: NodeSetup) => new GraphIn(setup.channels),
})

/** Where a return track's insert graph starts: everything the other tracks have sent to it, summed. */
export const returnInNode = graphIn(RETURN_IN_TYPE, 'Return in')

/** Where the master graph starts: the mix of all tracks and returns. */
export const masterInNode = graphIn(MASTER_IN_TYPE, 'Master in')

/** Where a group bus's graph starts: its members' sound after their faders, summed. */
export const groupInNode = graphIn(GROUP_IN_TYPE, 'Group in')
