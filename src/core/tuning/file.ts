import { parseKbm, parseScl, type TuningResult } from './scala'
import { scalaTable } from './table'

/** A tuning file the project holds: the scale (`.scl`) and optionally its keyboard mapping (`.kbm`), the texts as imported. */
export interface TuningFile {
  readonly id: string
  readonly name: string
  readonly scl: string
  readonly kbm?: string
}

/** The longest text of a file the project keeps: a scale of 1024 notes is under 20 KB. */
export const MAX_TUNING_TEXT = 65536

/** The table of a file, or the message that says why its texts are not a tuning (the scale, the mapping, or the two together). */
export const tuningTableOf = (file: Pick<TuningFile, 'scl' | 'kbm'>): TuningResult<Float64Array> => {
  if (file.scl.length > MAX_TUNING_TEXT || (file.kbm?.length ?? 0) > MAX_TUNING_TEXT) return { ok: false, error: `A tuning file is longer than ${MAX_TUNING_TEXT} characters` }
  const scale = parseScl(file.scl)
  if (!scale.ok) return { ok: false, error: `Scale: ${scale.error}` }
  if (file.kbm === undefined) return scalaTable(scale.value)
  const mapping = parseKbm(file.kbm)
  if (!mapping.ok) return { ok: false, error: `Mapping: ${mapping.error}` }
  return scalaTable(scale.value, mapping.value)
}
