import { clamp } from '../shared'

/*
 * How an instrument track plays its notes (ADR-0007 rule 1), with its defaults, its limits and its sanitizer in one place.
 * Only the count and the lane count change what the engine builds, and so the signature (decision 11 of the I3b plan);
 * the rest are values, as a knob is.
 */

export const MIN_VOICES = 1
export const MAX_VOICES = 32
export const DEFAULT_VOICES = 8
/** The most copies of the voice stage a track holds: its voices times its unison lanes (decision 6). */
export const MAX_VOICE_COPIES = 128
export const MIN_LANES = 1
export const MAX_LANES = 8
export const MAX_DETUNE = 100
export const MAX_GLIDE_TIME = 10

export const VOICE_MODES = ['poly', 'mono', 'legato'] as const
export const VOICE_PRIORITIES = ['last', 'low', 'high'] as const
export const GLIDE_MODES = ['off', 'always', 'legato'] as const
export const GLIDE_UNITS = ['seconds', 'perOctave'] as const

export interface VoiceSettings {
  /** Simultaneous notes, 1 to 32. */
  readonly count: number
  readonly mode: (typeof VOICE_MODES)[number]
  /** Which held note sounds in mono and legato. */
  readonly priority: (typeof VOICE_PRIORITIES)[number]
  readonly glide: { readonly mode: (typeof GLIDE_MODES)[number]; readonly time: number; readonly unit: (typeof GLIDE_UNITS)[number] }
  /** Lanes of the voice stage per voice (1 to 8), their detune in cents, their stereo spread and their blend (0 to 1). */
  readonly unison: { readonly lanes: number; readonly detune: number; readonly spread: number; readonly blend: number }
}

export const defaultVoiceSettings = (count: number = DEFAULT_VOICES): VoiceSettings => ({
  count,
  mode: 'poly',
  priority: 'last',
  glide: { mode: 'off', time: 0.1, unit: 'seconds' },
  unison: { lanes: 1, detune: 20, spread: 0.5, blend: 1 },
})

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const finite = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback)
const oneOf = <T extends string>(options: readonly T[], value: unknown, fallback: T): T => (options.includes(value as T) ? (value as T) : fallback)

/** The count lowered, when it must be, so that count times lanes stays within the cap (decision 6). */
export const capVoiceCount = (count: number, lanes: number): number => Math.min(count, Math.floor(MAX_VOICE_COPIES / lanes))

/**
 * Any value read as settings. A number is the count, as every file and preset saved before the settings holds it (ADR-0002
 * rule 2, no bump); a field out of range is clamped, one of the wrong kind falls back to its default, and the count is
 * lowered to keep count times lanes within the cap.
 */
export const sanitizeVoiceSettings = (raw: unknown): VoiceSettings => {
  const base = defaultVoiceSettings()
  const record = isRecord(raw) ? raw : { count: raw }
  const glide = isRecord(record.glide) ? record.glide : {}
  const unison = isRecord(record.unison) ? record.unison : {}
  const lanes = Math.round(clamp(finite(unison.lanes, base.unison.lanes), MIN_LANES, MAX_LANES))
  const count = capVoiceCount(Math.round(clamp(finite(record.count, DEFAULT_VOICES), MIN_VOICES, MAX_VOICES)), lanes)
  return {
    count,
    mode: oneOf(VOICE_MODES, record.mode, base.mode),
    priority: oneOf(VOICE_PRIORITIES, record.priority, base.priority),
    glide: {
      mode: oneOf(GLIDE_MODES, glide.mode, base.glide.mode),
      time: clamp(finite(glide.time, base.glide.time), 0, MAX_GLIDE_TIME),
      unit: oneOf(GLIDE_UNITS, glide.unit, base.glide.unit),
    },
    unison: {
      lanes,
      detune: clamp(finite(unison.detune, base.unison.detune), 0, MAX_DETUNE),
      spread: clamp(finite(unison.spread, base.unison.spread), 0, 1),
      blend: clamp(finite(unison.blend, base.unison.blend), 0, 1),
    },
  }
}

/** Whether two settings hold the same values, field by field. */
export const sameVoiceSettings = (a: VoiceSettings, b: VoiceSettings): boolean =>
  a === b ||
  (a.count === b.count && a.mode === b.mode && a.priority === b.priority &&
    a.glide.mode === b.glide.mode && a.glide.time === b.glide.time && a.glide.unit === b.glide.unit &&
    a.unison.lanes === b.unison.lanes && a.unison.detune === b.unison.detune && a.unison.spread === b.unison.spread && a.unison.blend === b.unison.blend)
