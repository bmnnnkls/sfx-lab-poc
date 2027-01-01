import { MAX_TUNINGS, MAX_TUNING_NAME, type TuningChoice, readTuningChoice } from '../project'
import { type TuningFile, tuningTableOf } from '../tuning'
import { type Warn, asList, isRecord } from './raw'

/**
 * A saved `tunings` list (ADR-0003 "Pitch"; no bump, ADR-0002 rule 2): each entry is `{ id, name, scl, kbm? }` and is kept only when
 * its texts make a tuning. An entry with no id (or one used before), with texts that are not text, or whose scale or mapping does not
 * parse is dropped with a warning that names it and says why; entries past the limit are dropped too. Nothing at all when none is kept.
 */
export const sanitizeTunings = (raw: unknown, warn: Warn): TuningFile[] | undefined => {
  if (raw === undefined) return undefined
  const kept: TuningFile[] = []
  const used = new Set<string>()
  asList(raw).forEach((entry, index) => {
    const fallback = `Tuning ${index + 1}`
    if (!isRecord(entry)) return warn(`${fallback}: skipped a malformed tuning`)
    const name = typeof entry.name === 'string' && entry.name.trim() !== '' ? entry.name.trim().slice(0, MAX_TUNING_NAME) : fallback
    if (typeof entry.id !== 'string' || entry.id === '' || used.has(entry.id)) return warn(`Tuning "${name}": dropped, it has no usable id`)
    if (typeof entry.scl !== 'string' || (entry.kbm !== undefined && typeof entry.kbm !== 'string')) return warn(`Tuning "${name}": dropped, its files are not text`)
    if (kept.length >= MAX_TUNINGS) return warn(`Tuning "${name}": dropped, a project holds at most ${MAX_TUNINGS} tunings`)
    const file: TuningFile = { id: entry.id, name, scl: entry.scl, ...(entry.kbm !== undefined && { kbm: entry.kbm as string }) }
    const table = tuningTableOf(file)
    if (!table.ok) return warn(`Tuning "${name}": dropped, ${table.error}`)
    used.add(file.id)
    kept.push(file)
  })
  return kept.length > 0 ? kept : undefined
}

/**
 * A saved tuning choice of the project or a track: the choice when it is valid (a 12-TET reference from 400 to 480 Hz, or a Scala
 * choice naming a file the project holds), else nothing, so the project plays 12-TET at 440 Hz and a track follows the project. An
 * invalid choice is dropped with a warning.
 */
export const sanitizeTuningChoice = (raw: unknown, files: readonly TuningFile[], where: string, warn: Warn): TuningChoice | undefined => {
  if (raw === undefined) return undefined
  const choice = readTuningChoice(raw)
  if (choice === undefined) warn(`${where}: invalid tuning dropped; ${where === 'The project' ? 'it plays 12-TET at 440 Hz' : 'it follows the project'}`)
  else if (choice.kind === 'scala' && !files.some((file) => file.id === choice.tuningId)) warn(`${where}: its tuning "${choice.tuningId}" is not in the project; ${where === 'The project' ? 'it plays 12-TET at 440 Hz' : 'it follows the project'}`)
  else return choice
  return undefined
}
