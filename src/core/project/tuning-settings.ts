import { DEFAULT_A4, MAX_A4, MIN_A4, equalTemperamentTable, tuningTableOf, type TuningFile } from '../tuning'
import type { InstrumentTrack, Project } from './types'

/*
 * The project's and a track's tuning (ADR-0003 "Pitch"): 12-TET at a reference pitch, or one of the project's Scala files. Both fields
 * are optional and read under the current version (ADR-0002 rule 2): the project's absent is 12-TET at 440 Hz, a track's absent is
 * the project's. What a track plays is the table of the first of these that resolves (`tuningTableFor`).
 */

export type TuningChoice = { readonly kind: '12tet'; readonly a4: number } | { readonly kind: 'scala'; readonly tuningId: string }

export const DEFAULT_TUNING: TuningChoice = { kind: '12tet', a4: DEFAULT_A4 }

/** The most tuning files a project holds. */
export const MAX_TUNINGS = 64

/**
 * A saved choice: a 12-TET choice with a reference from 400 to 480 Hz, or a Scala choice naming a file (whether the project holds it is
 * for the caller to check). Anything else is not one, and the caller falls back to the default.
 */
export const readTuningChoice = (raw: unknown): TuningChoice | undefined => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  if (record.kind === '12tet') {
    const a4 = record.a4
    return typeof a4 === 'number' && Number.isFinite(a4) && a4 >= MIN_A4 && a4 <= MAX_A4 ? { kind: '12tet', a4 } : undefined
  }
  if (record.kind === 'scala') return typeof record.tuningId === 'string' && record.tuningId !== '' ? { kind: 'scala', tuningId: record.tuningId } : undefined
  return undefined
}

/** Whether two choices are the same. */
export const sameTuningChoice = (a: TuningChoice | undefined, b: TuningChoice | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && (a.kind === '12tet' ? b.kind === '12tet' && a.a4 === b.a4 : b.kind === 'scala' && a.tuningId === b.tuningId))

/** What a choice resolves to: a reference pitch, or the file it names. */
export type ResolvedTuning = { readonly a4: number } | { readonly file: TuningFile }

const resolveChoice = (choice: TuningChoice | undefined, files: readonly TuningFile[]): ResolvedTuning | undefined => {
  if (choice === undefined) return undefined
  if (choice.kind === '12tet') return { a4: choice.a4 }
  const file = files.find((candidate) => candidate.id === choice.tuningId)
  return file === undefined ? undefined : { file }
}

/** The tuning a track plays by: its own choice when the project holds what it names, else the project's, else 12-TET at 440 Hz. */
export const resolveTuning = (project: Pick<Project, 'tuning' | 'tunings'>, track: Pick<InstrumentTrack, 'tuning'>): ResolvedTuning => {
  const files = project.tunings ?? []
  return resolveChoice(track.tuning, files) ?? resolveChoice(project.tuning, files) ?? { a4: DEFAULT_A4 }
}

/** Whether two resolved tunings give the same table: the same reference pitch, or a file of the same texts. */
export const sameResolvedTuning = (a: ResolvedTuning, b: ResolvedTuning): boolean => {
  if ('a4' in a) return 'a4' in b && a.a4 === b.a4
  return 'file' in b && (a.file === b.file || (a.file.scl === b.file.scl && a.file.kbm === b.file.kbm))
}

/**
 * The table of a resolved tuning, or undefined for the default (12-TET at 440 Hz, each key itself) so that a command that has no table
 * leaves the instrument as it was built. A file that does not parse (the sanitizer and `importTuning` keep none) is the default too.
 */
export const tableOfResolved = (tuning: ResolvedTuning): Float64Array | undefined => {
  if ('a4' in tuning) return tuning.a4 === DEFAULT_A4 ? undefined : equalTemperamentTable(tuning.a4)
  const table = tuningTableOf(tuning.file)
  return table.ok ? table.value : undefined
}

/** The table `track` plays by (`resolveTuning`), undefined for the default. */
export const tuningTableFor = (project: Pick<Project, 'tuning' | 'tunings'>, track: Pick<InstrumentTrack, 'tuning'>): Float64Array | undefined =>
  tableOfResolved(resolveTuning(project, track))
