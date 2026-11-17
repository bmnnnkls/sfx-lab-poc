import { MAX_A4, MIN_A4 } from '@core'

/** A file the person chose, as the dialog reads it: its name and its text. */
export interface ChosenFile {
  readonly name: string
  readonly text: string
}

/** A tuning to import: the scale, and the keyboard mapping that came with it, if one did. */
export interface ChosenTuning {
  readonly name: string
  readonly scl: string
  readonly kbm?: string
}

const extensionOf = (name: string): string => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
const stemOf = (name: string): string => (name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name)

/**
 * What a choice of files stands for: one `.scl`, and at most one `.kbm` beside it. The tuning is named after the scale's file. A
 * choice that is not that (no scale, two of one kind, another kind of file) comes back as the message that says so.
 */
export const pairTuningFiles = (files: readonly ChosenFile[]): ChosenTuning | string => {
  const scales = files.filter((file) => extensionOf(file.name) === 'scl')
  const maps = files.filter((file) => extensionOf(file.name) === 'kbm')
  if (files.length === 0) return 'Choose a .scl file.'
  if (scales.length + maps.length < files.length) return 'A tuning is a .scl file, with a .kbm file beside it if it has a keyboard mapping.'
  if (scales.length !== 1) return scales.length === 0 ? 'Choose a .scl file: a .kbm file alone is a mapping without a scale.' : 'Choose one .scl file at a time.'
  if (maps.length > 1) return 'Choose at most one .kbm file with the scale.'
  const scale = scales[0]!
  return { name: stemOf(scale.name), scl: scale.text, ...(maps[0] && { kbm: maps[0].text }) }
}

/** A reference pitch as typed, held to what the core allows; the dialog says the range beside the field. */
export const clampA4 = (a4: number): number => Math.min(MAX_A4, Math.max(MIN_A4, a4))
