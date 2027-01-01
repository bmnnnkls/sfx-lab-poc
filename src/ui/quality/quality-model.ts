import type { Quality } from '@core'

/** What the dialog offers: *Draft* is valid in a file but is not a choice here (it is the same as *Normal* for now). */
export type OfferedQuality = Extract<Quality, 'normal' | 'high'>

export interface QualityChoice {
  readonly quality: OfferedQuality
  readonly title: string
  /** What it sounds like and what it costs, for a musician. */
  readonly cost: string
}

export const QUALITY_CHOICES: readonly QualityChoice[] = [
  { quality: 'normal', title: 'Normal', cost: 'Oscillators and filters run at the sample rate. The lightest on the CPU.' },
  {
    quality: 'high',
    title: 'High',
    cost: 'Oscillators and filters run at twice the sample rate: cleaner FM, sync and drive, at about 1.5 times the CPU.',
  },
]

/** The choice to show as picked: none for a project whose file says `draft`, which the dialog does not offer. */
export const pickedQuality = (quality: Quality): OfferedQuality | null => (quality === 'draft' ? null : quality)

/** The line for a project set to *Draft* (only a hand-edited file has it), else null. */
export const draftNote = (quality: Quality): string | null =>
  quality === 'draft' ? 'This project is set to Draft, which sounds the same as Normal for now. Pick one to change it.' : null
