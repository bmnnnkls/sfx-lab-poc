import { type ChannelEnds, type SampleChannels, patchOutputChannels } from '../patch'
import { insertWidths } from './graph-widths'
import { DEFAULT_END_LAYOUT } from './end-layout'
import type { TrackGraph } from './module-edit'
import type { GroupBus, Project, Track } from './types'

/**
 * What reaches a graph from outside and the width of its end, as the engine builds it, so that the patcher draws the same counts
 * the plan compiles (`wireWidths`): an instrument's insert graph is handed what its patch outputs and an audio track's two; a
 * return's, a group bus's and the master's get their board slot's channels, their layout's; every graph ends at its owner's
 * layout (`insertWidths`, the rule the plans are compiled by). An instrument's own patch, a note graph and a module's inside have none
 * (undefined).
 */
export const graphEnds = (
  project: Pick<Project, 'modules' | 'samples'>,
  owner: Track | { readonly bus: GroupBus } | 'master',
  graph: TrackGraph,
  samples?: SampleChannels,
): ChannelEnds | undefined => {
  if (owner === 'master') return graph === 'notes' ? undefined : insertWidths({ kind: 'master' })
  if ('bus' in owner) return insertWidths({ kind: 'group', layout: owner.bus.layout ?? DEFAULT_END_LAYOUT })
  if (graph !== 'fx') return undefined
  const layout = owner.layout ?? DEFAULT_END_LAYOUT
  if (owner.kind === 'instrument') return insertWidths({ kind: 'instrument', layout, width: patchOutputChannels(owner.patch, project.modules, samples) })
  return insertWidths({ kind: owner.kind, layout })
}
