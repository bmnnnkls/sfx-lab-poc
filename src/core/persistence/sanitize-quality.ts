import type { Quality } from '../dsp'
import { readQuality } from '../project'
import type { Warn } from './raw'

/**
 * A saved quality setting (ADR-0011 rule 3; no bump, ADR-0002 rule 2): `draft`, `normal` or `high`. Anything else is dropped with a
 * warning, and the project plays at `normal`, as one with no setting does.
 */
export const sanitizeQuality = (raw: unknown, warn: Warn): Quality | undefined => {
  if (raw === undefined) return undefined
  const quality = readQuality(raw)
  if (quality === undefined) warn('The project: invalid quality dropped; it plays at normal quality')
  return quality
}
