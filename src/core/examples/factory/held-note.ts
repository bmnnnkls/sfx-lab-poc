import type { BounceResult } from '../../engine'
import { type LibraryCatalog, type LibraryItem, insertLibraryAsset } from '../../library'
import { randomizeParams } from '../../patch'
import { createClip, createNote } from '../../project'
import { createDemoProject } from '../demo-project'
import { renderScene } from '../test-helpers'

/*
 * How the tests hold a Factory instrument's level (a test helper, as `test-helpers.ts`): one definition, read by `factory.test.ts`
 * and by the preset gate (`tests/preset-gate.test.ts`), which ADR-0015's scope holds to "peak level within today's bounds".
 */

/** The quietest peak that counts as audible (-60 dBFS). */
export const FACTORY_AUDIBLE_PEAK = 0.001
/** The loudest peak an instrument may reach on its held note: today's bound. */
export const FACTORY_PEAK_LIMIT = 0.97

/**
 * The instrument alone on a track, holding one note for two bars (and a bar of tail), as played or after a Randomize roll (seed 7,
 * amount 1): the generative ones play while it is held, and a rain that Randomize slowed to a drop a second needs a couple of bars
 * to be heard at all (as Glass Rain's own test says). A bass or a sub holds E2, the others C4.
 */
export const playHeldNote = (catalog: LibraryCatalog, item: LibraryItem, randomize: boolean): BounceResult => {
  const inserted = insertLibraryAsset({ ...createDemoProject(), tracks: [] }, catalog, item, { mode: 'new-track' }).project
  const track = inserted.tracks[0]
  if (!track || track.kind !== 'instrument') throw new Error('Not an instrument')
  const pitch = /bass|sub/i.test(item.name) ? 40 : 60
  const patch = randomize ? randomizeParams(track.patch, inserted.modules, { seed: 7, amount: 1 }) : track.patch
  const project = { ...inserted, tracks: [{ ...track, patch, clips: [createClip('Held', 8, [createNote(pitch, 0, 8, 0.8)]), ...track.clips.slice(1)] }] }
  return renderScene(project, 0, 2, 1)
}
