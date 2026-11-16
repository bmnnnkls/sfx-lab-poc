import { type ChannelEnds, type SampleChannels, patchOutputChannels } from '../patch'
import { endChannelsOf } from './end-layout'
import type { TrackGraph } from './module-edit'
import type { GroupBus, Project, Track } from './types'

/** The channels an audio track hands its *Track in* (ADR-0006 rule 4, decision 12): the clips' two, a mono clip heard in both. */
const AUDIO_TRACK_CHANNELS = 2

/** The channels of the master graph, handed and ended (the project's `outputLayout`, stereo only). */
const MASTER_CHANNELS = 2

/**
 * What reaches a graph from outside and the width of its end, as the engine builds it, so that the patcher draws the same counts
 * the plan compiles (`wireWidths`): an instrument's insert graph is handed what its patch outputs and an audio track's two; a
 * return's, a group bus's and the master's get their board slot's channels, their layout's; every graph ends at its owner's
 * layout. An instrument's own patch, a note graph and a module's inside have none (undefined).
 */
export const graphEnds = (
  project: Pick<Project, 'modules' | 'samples'>,
  owner: Track | { readonly bus: GroupBus } | 'master',
  graph: TrackGraph,
  samples?: SampleChannels,
): ChannelEnds | undefined => {
  if (owner === 'master') return graph === 'notes' ? undefined : { input: MASTER_CHANNELS, output: MASTER_CHANNELS }
  if ('bus' in owner) {
    const channels = endChannelsOf(owner.bus.layout)
    return { input: channels, output: channels }
  }
  if (graph !== 'fx') return undefined
  const output = endChannelsOf(owner.layout)
  if (owner.kind === 'instrument') return { input: patchOutputChannels(owner.patch, project.modules, samples), output }
  return { input: owner.kind === 'audio' ? AUDIO_TRACK_CHANNELS : output, output }
}
