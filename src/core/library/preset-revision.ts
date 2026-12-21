import { type AssetRevision, type ProjectPreset, restoresAlike } from '../preset'
import { createId } from '../shared'

/** What of a preset a revision is chosen by: its values and sample choices. */
type PresetState = Pick<ProjectPreset, 'values' | 'samples'>

/** The samples `preset` chooses. */
const chosenSamples = (preset: PresetState): string[] => preset.samples.flatMap((binding) => (binding.sampleId ? [binding.sampleId] : []))

/**
 * The library revision a preset of a library sound is kept with, as `saveProjectPreset` keeps a project's: the
 * first of `candidates` (the sound's own first) that has `own`'s signature, is alike in everything the preset's values and sample
 * choices do not restore (the voice settings, every route's depth, …; `restoresAlike`) and lists every sample the preset
 * chooses; otherwise `own`, the preset's own copy, under a fresh id and listing those samples too, as `added` for the caller to
 * store. So a preset saved with its sound, or added to it, brings its own voice settings and depths when it is inserted.
 */
export const presetRevision = (candidates: readonly AssetRevision[], own: AssetRevision, preset: PresetState): { readonly revision: AssetRevision; readonly added?: AssetRevision } => {
  const samples = chosenSamples(preset)
  const kept = candidates.find((candidate) => candidate.signature === own.signature && restoresAlike(candidate.payload, own.payload, preset) && samples.every((id) => candidate.payload.sampleIds.includes(id)))
  if (kept) return { revision: kept }
  const added: AssetRevision = { ...own, id: createId('revision'), payload: { ...own.payload, sampleIds: [...new Set([...own.payload.sampleIds, ...samples])] } }
  return { revision: added, added }
}
