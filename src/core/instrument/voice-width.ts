import { type UnisonSettings, laneCount } from './lanes'

/** The voices an instrument is built for: a count with one lane each, or the count and the unison (`VoiceSettings` is one). */
export type BuiltVoices = number | { readonly count: number; readonly unison: UnisonSettings }

/**
 * Whether a unison spreads its lanes (more than one lane, `spread` above 0; ADR-0007 rule 3, I3b decision 8): its voices then reach
 * the voice sum and the `sum` boundaries at two channels at least. `Lanes.spreads` is this rule.
 */
export const unisonSpreads = (unison: UnisonSettings): boolean => laneCount(unison.lanes) > 1 && unison.spread > 0

/** The fewest channels an instrument's voices reach its voice sum with (`PlanSettings.voiceWidth`): 2 while the unison spreads, else 1. */
export const voiceWidthOf = (voices: BuiltVoices): number => (typeof voices !== 'number' && unisonSpreads(voices.unison) ? 2 : 1)

/**
 * Whether going from `before` to `after` changes what the instrument is built with (ADR-0010 "What is a structural change", I3b
 * decision 8): the count, the unison's lanes, or, with more than one lane, its spread across 0. The command builder sends the
 * instrument's plan with such a change (`track/setVoices`), and the track builds it; any other setting is set on the running pool.
 */
export const rebuildsInstrument = (before: { readonly count: number; readonly unison: UnisonSettings }, after: { readonly count: number; readonly unison: UnisonSettings }): boolean =>
  after.count !== before.count ||
  after.unison.lanes !== before.unison.lanes ||
  (after.unison.lanes > 1 && (after.unison.spread > 0) !== (before.unison.spread > 0))
