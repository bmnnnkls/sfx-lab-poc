import { createId } from '../shared'
import { type TuningResult, tuningTableOf } from '../tuning'
import { updateInstrument } from './edit'
import { MAX_TUNINGS, type TuningChoice, readTuningChoice, sameTuningChoice } from './tuning-settings'
import type { Project } from './types'

/** The longest name of a tuning file. */
export const MAX_TUNING_NAME = 60

/** Whether the project holds the tuning file `id`. */
const holds = (project: Project, id: string): boolean => project.tunings?.some((file) => file.id === id) === true

/** The project's tuning set; undefined puts it back to 12-TET at 440 Hz. A choice that is not valid is refused (not valid, or a file the project doesn't hold): the project is returned as it was. */
export const setProjectTuning = (project: Project, choice: TuningChoice | undefined): Project => {
  const next = choice === undefined ? undefined : readTuningChoice(choice)
  if (choice !== undefined && next === undefined) return project
  if (next?.kind === 'scala' && !holds(project, next.tuningId)) return project
  if (sameTuningChoice(project.tuning, next)) return project
  const { tuning: _previous, ...rest } = project
  return next === undefined ? rest : { ...rest, tuning: next }
}

/** A track's own tuning set; undefined makes it follow the project's again. Audio tracks and unknown ids are left alone, and so is a choice that is not valid or names a file the project doesn't hold. */
export const setTrackTuning = (project: Project, trackId: string, choice: TuningChoice | undefined): Project => {
  const next = choice === undefined ? undefined : readTuningChoice(choice)
  if (choice !== undefined && next === undefined) return project
  if (next?.kind === 'scala' && !holds(project, next.tuningId)) return project
  return updateInstrument(project, trackId, (track) => {
    if (sameTuningChoice(track.tuning, next)) return track
    const { tuning: _previous, ...rest } = track
    return next === undefined ? rest : { ...rest, tuning: next }
  })
}

/**
 * Adds a tuning file from the texts as imported: refused, with the message, when they are not a tuning, or when the project holds
 * as many files as it may. The id is returned with the project.
 */
export const importTuning = (project: Project, name: string, scl: string, kbm?: string): TuningResult<{ readonly project: Project; readonly id: string }> => {
  const table = tuningTableOf({ scl, ...(kbm !== undefined && { kbm }) })
  if (!table.ok) return table
  const tunings = project.tunings ?? []
  if (tunings.length >= MAX_TUNINGS) return { ok: false, error: `A project holds at most ${MAX_TUNINGS} tunings` }
  const id = createId('tuning')
  const label = name.trim().slice(0, MAX_TUNING_NAME) || 'Tuning'
  return { ok: true, value: { project: { ...project, tunings: [...tunings, { id, name: label, scl, ...(kbm !== undefined && { kbm }) }] }, id } }
}

/** Removes a tuning file; the project and the tracks that chose it go back to their defaults (a node that names it plays 12-TET). */
export const removeTuning = (project: Project, id: string): Project => {
  if (!project.tunings?.some((file) => file.id === id)) return project
  const remaining = project.tunings.filter((file) => file.id !== id)
  const { tunings: _files, ...rest } = project
  const named = (choice: TuningChoice | undefined): boolean => choice?.kind === 'scala' && choice.tuningId === id
  const cleared = {
    ...rest,
    ...(remaining.length > 0 && { tunings: remaining }),
    tracks: rest.tracks.map((track) => {
      if (track.kind !== 'instrument' || !named(track.tuning)) return track
      const { tuning: _choice, ...others } = track
      return others
    }),
  }
  if (!named(cleared.tuning)) return cleared
  const { tuning: _choice, ...others } = cleared
  return others
}
