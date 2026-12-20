import { type BounceResult, type LibraryItem, type Project, insertLibraryAsset, insertLibraryClip, renderProject } from '../../src/core'
import { createFactoryCatalog } from '../../src/core/examples/factory'
import { emptyBase, presetCases, sineTrack } from './cpu-presets'
import { withPhrase } from './phrase'
import { PHRASE_BARS, REFERENCE_BIT_DEPTH, REFERENCE_MAX_TAIL, REFERENCE_SAMPLE_RATE, bounceOptions, phraseProjectFor } from './references'

/*
 * The preset gate's cases (ADR-0015 rule 6 and its scope: in the PI, the Factory items pass the structural checks; I6 step 5):
 * every item of the Factory, in the catalog's order, as a project that plays it, rendered as the reference renders are (the
 * bounce, scene 1, the reference phrase's 6 bars and up to 4 s of tail, 48 kHz, not normalized). The test is
 * `tests/preset-gate.test.ts` (`npm run test:gate`); the 40 µs is `npm run measure`'s (`tests/measure/engine-presets.measure.test.ts`).
 * The level bound is not held on this render but on the held note of `factory.test.ts` (`held-note.ts`): the phrase's peak is
 * only recorded.
 *
 * What plays each kind of item, the CPU harness's cases where it has one (`cpu-presets.ts`, so an item sounds here as it is timed
 * and as its golden render sounds):
 *   * an instrument, on a track of its own in the Starters' empty project, plays the reference phrase;
 *   * an audio effect sits over the Starters' sine (`sine-sub`) playing the phrase: on the sine's track, on a return the sine sends
 *     to, or on the master, as its input says;
 *   * a note effect (the harness has no case: it is not a sound) is the sine's note graph while the sine plays the phrase;
 *   * a MIDI clip (none either: it is not a patch) is the sine's clip in scene 1, looping over the 6 bars.
 * A note effect or a clip that plays chords takes its phrase peak from the sine, at its own level under every note: the minor
 * seventh's and the two Glass Rain chord clips' peaks of 0.986 to 0.997 are the sine's chords, not the item's level.
 */

/** What an item is to the gate. */
export type GateKind = 'instrument' | 'audio-effect' | 'note-effect' | 'midi-clip'

export interface GateCase {
  /** The catalog's id, `factory:drums/kick`: the test's name. */
  readonly itemId: string
  readonly name: string
  readonly kind: GateKind
  /** The catalog's item, for the held note (`playHeldNote`). */
  readonly item: LibraryItem
  /** The project that plays it, the item already in place. */
  readonly project: Project
}

/** The bounce of a gate case: the reference renders' settings, for the phrase's bars. */
export const GATE_OPTIONS = bounceOptions({ scene: 0, bars: PHRASE_BARS, maxTail: REFERENCE_MAX_TAIL, sampleRate: REFERENCE_SAMPLE_RATE, bitDepth: REFERENCE_BIT_DEPTH, normalize: false })

export const renderGate = (project: Project): BounceResult => renderProject(project, [], GATE_OPTIONS)

/** The Starters' sine alone, with no clip: what a note effect and a clip play through. */
const sineOnly = (): Project => {
  const sine = sineTrack()
  return { ...emptyBase(), tracks: [{ ...sine, clips: sine.clips.map(() => null) }] }
}

/** Every Factory item of `catalog` as a gate case, in the catalog's order. Throws on an item of a kind the gate does not know, so none is left out unseen. */
export const gateCases = (catalog = createFactoryCatalog()): GateCase[] => {
  const harness = new Map(presetCases().filter((preset) => preset.source === 'factory').map((preset) => [preset.id.replace(/^preset\/factory\//, 'factory:'), preset]))
  const payloadOf = (item: LibraryItem) => catalog.revisions.find((revision) => 'revisionId' in item.content && revision.id === item.content.revisionId)?.payload
  return catalog.items.map((item): GateCase => {
    const base = { itemId: item.id, name: item.name, item }
    if (item.content.kind === 'midi-clip') {
      const project = sineOnly()
      return { ...base, kind: 'midi-clip', project: insertLibraryClip(project, catalog, item, (project.tracks[0] as { id: string }).id, 0).project }
    }
    const payload = payloadOf(item)
    if (payload?.kind === 'note-effect') {
      const project = sineOnly()
      const sine = project.tracks[0]
      if (!sine || sine.kind !== 'instrument') throw new Error('The sine is not an instrument track')
      const inserted = insertLibraryAsset(project, catalog, item, { mode: 'replace', scope: { owner: { kind: 'track', trackId: sine.id }, domain: 'notes' } }).project
      return { ...base, kind: 'note-effect', project: { ...inserted, tracks: inserted.tracks.map((track) => (track.id === sine.id && track.kind === 'instrument' ? withPhrase(track, 'phrase') : track)) } }
    }
    const preset = harness.get(item.id)
    if (!preset || (payload?.kind !== 'instrument' && payload?.kind !== 'audio-effect')) throw new Error(`${item.id}: the gate does not know how to play this item`)
    return { ...base, kind: payload.kind, project: phraseProjectFor(preset) }
  })
}

/** The peak of both channels. */
export const gatePeak = (result: BounceResult): number => {
  let value = 0
  for (const channel of [result.left, result.right]) for (let i = 0; i < channel.length; i++) value = Math.max(value, Math.abs(channel[i] as number))
  return value
}

/** The first sample that is not finite, as words, or null. */
export const firstNonFinite = (result: BounceResult): string | null => {
  for (const [name, channel] of [['left', result.left], ['right', result.right]] as const) {
    for (let i = 0; i < channel.length; i++) if (!Number.isFinite(channel[i])) return `${name} frame ${i} is ${channel[i]}`
  }
  return null
}

/** Where two renders first differ in their bits, as words, or null when they are the same bit for bit (lengths included). */
export const firstBitDifference = (a: BounceResult, b: BounceResult): string | null => {
  if (a.left.length !== b.left.length) return `${a.left.length} frames against ${b.left.length}`
  for (const [name, x, y] of [['left', a.left, b.left], ['right', a.right, b.right]] as const) {
    const xs = new Uint32Array(x.buffer, x.byteOffset, x.length)
    const ys = new Uint32Array(y.buffer, y.byteOffset, y.length)
    for (let i = 0; i < xs.length; i++) if (xs[i] !== ys[i]) return `${name} frame ${i}: ${x[i]} against ${y[i]}`
  }
  return null
}
