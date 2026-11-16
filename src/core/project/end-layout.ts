import { type Layout, channelsOf } from '../dsp'

/**
 * The layout of the end of a graph (ADR-0006 rule 5): the width of a track's, return's or group bus's insert graph, its *Track
 * out* and its channel strip, and of the project's output. Only mono and stereo can be chosen until spatial nodes exist; the
 * sanitizer keeps these two.
 */
export type EndLayout = Extract<Layout, 'mono' | 'stereo'>

/** What an owner without a `layout` has, and what is never saved. */
export const DEFAULT_END_LAYOUT: EndLayout = 'stereo'

/** The layouts a saved `layout` may name. */
export const END_LAYOUTS: readonly EndLayout[] = ['mono', 'stereo']

/** An owner's layout as the engine takes it: absent is stereo. */
export const endLayoutOf = (owner: { readonly layout?: EndLayout }): EndLayout => owner.layout ?? DEFAULT_END_LAYOUT

/** The channels of an owner's layout: one for mono, two for stereo (absent). */
export const endChannelsOf = (layout: EndLayout | undefined): number => channelsOf(layout ?? DEFAULT_END_LAYOUT)
