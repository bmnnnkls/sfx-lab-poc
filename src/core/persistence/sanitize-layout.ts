import { END_LAYOUTS, type EndLayout } from '../project'
import type { Warn } from './raw'

/**
 * A saved `layout` of a track, a return or a group bus (ADR-0006 rule 5): `mono` or `stereo`, anything else is dropped with a
 * warning and the owner is stereo. The result is what is saved: `mono` only, since `stereo` is the default (a mix field is
 * written only when it differs from its default, as a pan is).
 */
export const sanitizeEndLayout = (raw: unknown, where: string, warn: Warn): EndLayout | undefined => {
  if (raw === undefined) return undefined
  const layout = END_LAYOUTS.find((candidate) => candidate === raw)
  if (layout === undefined) warn(`${where}: invalid layout dropped; it is stereo`)
  return layout === 'mono' ? 'mono' : undefined
}

/**
 * The project's `outputLayout`: only `stereo` can be chosen in the PI, so it is never saved and any other value is dropped with a
 * warning (a mono output would need a mono device path and bounce).
 */
export const sanitizeOutputLayout = (raw: unknown, warn: Warn): void => {
  if (raw !== undefined && raw !== 'stereo') warn('Output layout: only stereo is supported; the project plays in stereo')
}
