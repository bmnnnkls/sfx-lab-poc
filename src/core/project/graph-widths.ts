import { channelsOf } from '../dsp'
import { type EndLayout, endChannelsOf } from './end-layout'

/**
 * What an audio track hands its insert graph's *Track in* (ADR-0006 rule 4, the I3a plan's decision 12): two channels, a mono
 * clip heard in both. On auto *Track in* is stereo; set to 1 it gives their average.
 */
export const AUDIO_TRACK_CHANNELS = 2

/**
 * The channels of the project's output layout (ADR-0006 rule 5): the master graph's input and output, and `masterInput`.
 * Stereo is the only one in the PI (the I3a plan's decision 10), so `render` fills two channels and a bounce writes stereo.
 */
export const OUTPUT_CHANNELS = channelsOf('stereo')

/** Who owns an insert graph: a track of a kind (an instrument's with its instrument's width), or the master. */
export type InsertOwner =
  | { readonly kind: 'instrument'; readonly layout: EndLayout; readonly width: number }
  | { readonly kind: 'audio' | 'return' | 'group'; readonly layout: EndLayout }
  | { readonly kind: 'master' }

/**
 * The widths an insert graph's plan is compiled for (`compileGraphPlan`'s `input` and `output`): what its owner hands its *Track in*
 * (an instrument's width, an audio track's two, a return's or a bus's layout) and its owner's layout's channels (ADR-0006 rules 4
 * and 5); the master's are the output layout's. The command builder (`diffProject`) and an engine made to compile both read them here.
 */
export const insertWidths = (owner: InsertOwner): { readonly input: number; readonly output: number } => {
  switch (owner.kind) {
    case 'master':
      return { input: OUTPUT_CHANNELS, output: OUTPUT_CHANNELS }
    case 'instrument':
      return { input: owner.width, output: endChannelsOf(owner.layout) }
    case 'audio':
      return { input: AUDIO_TRACK_CHANNELS, output: endChannelsOf(owner.layout) }
    default:
      return { input: endChannelsOf(owner.layout), output: endChannelsOf(owner.layout) }
  }
}
