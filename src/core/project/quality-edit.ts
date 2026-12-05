import type { Quality } from '../dsp'
import type { Project } from './types'

/** The three settings a file may hold. */
export const QUALITIES: readonly Quality[] = ['draft', 'normal', 'high']

/** A saved quality when it is one of the three, else nothing. */
export const readQuality = (raw: unknown): Quality | undefined => (QUALITIES as readonly unknown[]).includes(raw) ? (raw as Quality) : undefined

/** What a project plays at: its setting, `normal` when it holds none. */
export const qualityOf = (project: Pick<Project, 'quality'>): Quality => project.quality ?? 'normal'

/**
 * The project's quality; `normal` (or undefined) takes the field away, as it is what an absent one means. A value that is not one of
 * the three is refused: the project is returned as it was, and so it is when the setting does not change.
 */
export const setProjectQuality = (project: Project, quality: Quality | undefined): Project => {
  if (quality !== undefined && readQuality(quality) === undefined) return project
  if (qualityOf(project) === (quality ?? 'normal')) return project
  const { quality: _previous, ...rest } = project
  return quality === undefined || quality === 'normal' ? rest : { ...rest, quality }
}
