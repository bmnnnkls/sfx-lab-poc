import { type InstrumentTrack, MAX_DETUNE, MAX_GLIDE_TIME, MAX_LANES, MAX_VOICES, MAX_VOICE_COPIES, MIN_LANES, MIN_VOICES, type TuningChoice, DEFAULT_TUNING, type VoiceSettings } from '@core'

/** The most voices the cap lets a track hold at this many unison lanes: 128 copies of the voice stage in all (ADR-0007 rule 5). */
export const voiceCap = (lanes: number): number => Math.min(MAX_VOICES, Math.floor(MAX_VOICE_COPIES / Math.max(1, lanes)))

export const VOICE_LIMITS = {
  count: { min: MIN_VOICES, max: MAX_VOICES },
  lanes: { min: MIN_LANES, max: MAX_LANES },
  detune: { min: 0, max: MAX_DETUNE },
  glideTime: { min: 0, max: MAX_GLIDE_TIME },
} as const

/** What the cap allows at the settings' lanes, as a line shown beside them. */
export const capNote = (settings: VoiceSettings): string => {
  const cap = voiceCap(settings.unison.lanes)
  const lanes = settings.unison.lanes
  return `${cap} voices at most with ${lanes} lane${lanes === 1 ? '' : 's'} (${MAX_VOICE_COPIES} copies of the voice in all)`
}

/** What a track's tuning menu stands for: `follow` (the project's), 12-TET, or a file's id. */
export type TrackTuningValue = 'follow' | '12tet' | `file:${string}`

export const tuningValueOf = (track: Pick<InstrumentTrack, 'tuning'>): TrackTuningValue =>
  track.tuning === undefined ? 'follow' : track.tuning.kind === '12tet' ? '12tet' : `file:${track.tuning.tuningId}`

/** The choice a menu value stands for (undefined: follow the project). 12-TET here is at 440 Hz, the plain one, whatever the project's reference. */
export const tuningChoiceOf = (value: TrackTuningValue): TuningChoice | undefined =>
  value === 'follow' ? undefined : value === '12tet' ? DEFAULT_TUNING : { kind: 'scala', tuningId: value.slice('file:'.length) }
