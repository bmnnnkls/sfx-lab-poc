import { TRACK_IN_TYPE, TRACK_OUT_TYPE } from '../dsp'
import { channelOverride } from './channel-counts'
import { addNode, connect, createNode, setNodeChannels } from './edit'
import type { Patch } from './types'

/** The insert graph every track starts with: the track's sound straight through, untouched; `channels` is *Track in*'s override. */
export const createDefaultFxGraph = (channels?: number): Patch => {
  const source = createNode(TRACK_IN_TYPE, 20, 40)
  const sink = createNode(TRACK_OUT_TYPE, 620, 40)
  const patch = connect(
    addNode(addNode({ nodes: [], connections: [] }, source), sink),
    { node: source.id, port: 'out' },
    { node: sink.id, port: 'in' },
  )
  return setNodeChannels(patch, source.id, channels)
}

/**
 * The channels the graph's `Track in` gives out, so the track hands it that many of its audio: its override, else one (auto is
 * mono until I3a step 4 makes it what reaches it); the widest where a graph holds several. The one place the audio track
 * runtime asks; a track whose `Track in` has no override (every track saved before 11a) plays today's mono mix.
 */
export const trackInChannels = (patch: Patch): number =>
  patch.nodes.reduce((widest, node) => (node.type === TRACK_IN_TYPE ? Math.max(widest, channelOverride(node) ?? 1) : widest), 1)
