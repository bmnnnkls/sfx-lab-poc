import { sanitizeVoiceSettings } from '../project'
import { isRecord } from './raw'

/*
 * Library records saved before I3b, a build before the engine PI among them (catalog and bundle v2), hold an instrument payload's
 * `voices` as a number, the count. A library record is compared with what the sanitizer makes of it and refused when they
 * differ (`validateLibraryPayloads`, a v1 catalog's upgrade), and a stored catalog is used as it is, so a catalog is read here
 * first: a number becomes the whole settings object with the defaults. A project file has no such reader (v16 is one shape):
 * its sanitizer takes a number for the defaults. The signature holds the count as the number was while there is one lane, so
 * no signature or link moves. This reader goes with the catalog's and the bundle's next bump, which sets v2 aside.
 */

const holdsNumber = (payload: unknown): boolean => isRecord(payload) && payload.kind === 'instrument' && typeof payload.voices === 'number'

/**
 * A library catalog (stored, or a bundle's, of either version) with every instrument revision's numeric voices read as
 * settings. The same object when none holds a number, as every catalog saved since does; anything malformed is left for the
 * validation to refuse.
 */
export const readLegacyVoices = <T>(catalog: T): T => {
  if (!isRecord(catalog) || !Array.isArray(catalog.revisions) || !catalog.revisions.some((revision) => isRecord(revision) && holdsNumber(revision.payload))) return catalog
  const read = (payload: Record<string, unknown>) => ({ ...payload, voices: sanitizeVoiceSettings({ count: payload.voices }) })
  return {
    ...catalog,
    revisions: catalog.revisions.map((revision) => (isRecord(revision) && holdsNumber(revision.payload) ? { ...revision, payload: read(revision.payload as Record<string, unknown>) } : revision)),
  } as T
}
