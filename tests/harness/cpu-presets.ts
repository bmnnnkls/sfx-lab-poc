import { Engine, EFFECT_INPUTS, createClip, createReturnTrack, defaultVoiceSettings, diffProject, exampleProjects, insertLibraryAsset } from '../../src/core'
import type { Clip, InstrumentTrack, LibraryCatalog, LibraryItem, Note, Project } from '../../src/core'
import { createFactoryCatalog } from '../../src/core/examples/factory'
import { createStarters } from '../../src/core/examples/factory/starters'
import { instrumentTrack } from '../../src/core/examples/tracks'
import { BLOCK_SIZE, SAMPLE_RATE, type SceneInventory, TRIALS, TRIAL_SECONDS, inventory } from './cpu'
import { flagshipPatch, unison7Patch } from './patches'
import { BEATS_PER_BAR, CHORD_VOICES, PART_BEATS, PHRASE_PARTS, PHRASE_TEMPO, type PhrasePart, partNotes } from './phrase'
import { type MeasuredRow, measuredRow, median, spread, timeInterleaved } from './timing'

/*
 * The engine's CPU cost per preset: ADR-0013 rule 4's "per preset", µs per voice per block for a patch playing ADR-0015's
 * reference phrase. Each Factory instrument item, each Factory effect item over a sine, each instrument track of the two
 * examples alone, each Starters track, the two reference patches (`patches.ts`) and the flagship voice at 4 and 8 unison lanes are a case. The three parts of the
 * phrase, and a fourth, `idle` (the same track with an empty clip: launched, no notes), are measured one after another,
 * each as its own row: a fresh engine takes the case's project, launches scene 1, which holds the part as a clip, renders
 * 1 s untimed and then five trials of 1 s, then 1 s more untimed to inspect. Only an instrument case has an idle row.
 *
 * **µs per voice per block** is the cost each voice adds: the chord's cost less the same track's idle cost, divided by the
 * voices sounding during the chord (`perVoiceRow`). A track costs its idle part plus its voices times this. The chord's
 * cost divided by the chord's four notes stays beside it as `chordDiv4`, for comparison: it puts the track's fixed cost into
 * the voices, and counts four voices where a one-shot sounds two or three and the Organ stab eight.
 *
 * The clip is longer than the whole window, so nothing restarts inside it: the measured clip is 4 bars (8 s at 120 BPM)
 * against a 7 s window (`measuredNotes`). Held and chord hold their notes for all 4 bars, with no retrigger and no
 * loop; the pattern is the 2-bar pattern twice. (With the phrase's own 2-bar clip looping, the restart fell in trials 4
 * and 5, and a long release made the median depend on which trial was cleaner.) `phrase.ts` keeps its 2-bar parts for
 * ADR-0015's gate.
 *
 * Within a part, all cases are warmed up first and the trials are interleaved across them (`timeInterleaved`), as the
 * per-node loop does: load that drifts during the run lands on every case alike, and no case is measured only after the
 * heaviest ones. That keeps one engine per case resident, so a pass holds about 60 engines; the four parts are four
 * passes, and a pass lets go of its engines before the next.
 *
 * The Factory's note-effect items (2) and clip items (12) are left out on purpose: a note effect is not a sound and a
 * clip is not a patch; the cases are the 26 instruments and 10 audio effects.
 */

export const PRESET_WARM_UP_SECONDS = 1
/** Untimed, after the trials: the second the row's peak is read in. */
export const INSPECT_SECONDS = 1
export const WINDOW_SECONDS = PRESET_WARM_UP_SECONDS + TRIALS * TRIAL_SECONDS + INSPECT_SECONDS
/** The measured clip: 4 bars, 8 s at 120 BPM. The window must end before it does. */
export const MEASURED_BEATS = 4 * BEATS_PER_BAR
export const MEASURED_SECONDS = (MEASURED_BEATS * 60) / PHRASE_TEMPO
if (WINDOW_SECONDS >= MEASURED_SECONDS) throw new Error(`The ${WINDOW_SECONDS} s window does not end inside the ${MEASURED_SECONDS} s clip`)

/** The phrase's three parts, and the same track with no notes. */
export type MeasuredPart = PhrasePart | 'idle'
export const MEASURED_PARTS: readonly MeasuredPart[] = [...PHRASE_PARTS, 'idle']

export type PresetSource = 'factory' | 'low-light' | 'glass-rain' | 'starters' | 'reference'

/** What a preset case is: a patch that plays voices (`instrument`), or an effect over a sine, which has no voices to divide by. */
export type PresetKind = 'instrument' | 'effect'

export interface PresetCase {
  /** `preset/<source>/<key>`; a row's id is this plus `/held`, `/chord`, `/pattern`, `/idle` or `/per-voice`. */
  readonly id: string
  readonly source: PresetSource
  readonly name: string
  readonly category: string
  readonly kind: PresetKind
  /** The project with the phrase track and no other instrument track (see `alone`), the phrase track empty of clips. */
  readonly project: Project
  /** The track that plays the phrase. */
  readonly trackId: string
}

export interface PresetRow extends MeasuredRow, SceneInventory {
  readonly source: PresetSource
  readonly name: string
  readonly category: string
  readonly kind: PresetKind
  readonly part: MeasuredPart | 'per-voice'
  /** The blocks each trial ran. */
  readonly blocksPerTrial: number
  /** The highest sample of the stereo output in the 1 s rendered after the trials (untimed). */
  readonly peak: number
  /** The same for the 1 s of warm-up: a one-shot that has decayed by the trials still shows here. */
  readonly peakWarmUp: number
  /** The trials sounded: `peak` is at least `AUDIBLE_PEAK`. False for a one-shot that has decayed, whose rows then time idle or releasing voices. */
  readonly audibleInTrials: boolean
  /** Every sample of the warm-up and of the second after was finite. */
  readonly finite: boolean
  /** The most voices seen sounding: after every block of the warm-up, at the end of every trial and after every block of the second after. */
  readonly voicesSeen: number
  /** The voices sounding at the end of each trial: what the timed seconds held, as `voicesSeen`'s peak may be a moment of overlap. */
  readonly voicesAtTrialEnds: readonly number[]
  /** Per-voice rows only: the voices that sounded in the chord, the median of the chord row's `voicesAtTrialEnds`; what the figure is divided by. */
  readonly chordVoices?: number
  /** Per-voice rows only: the chord row's `voicesSeen`, the most seen at any moment (a one-shot's overlap can read higher than `chordVoices`). */
  readonly chordVoicesMax?: number
  /** Per-voice rows only: the old figure, the chord's median divided by the chord's four notes, kept for comparison. */
  readonly chordDiv4?: number
  /** Per-voice rows only: the idle row's median, the part of the chord's cost that is subtracted. */
  readonly idleMedian?: number
}

/** Below this peak the second after the trials is taken to be silent. */
export const AUDIBLE_PEAK = 0.001

/** A case left out of the run, or measured without a per-voice row, and why. */
export interface SkippedCase {
  readonly id: string
  readonly source: PresetSource
  readonly name: string
  readonly reason: string
}

// ---- The cases

/** The project every inserted preset goes into: the Starters' one, with no tracks (empty master, tempo 120, one scene). */
export const emptyBase = (): Project => ({ ...createStarters(), tracks: [], tempo: PHRASE_TEMPO })

/** The sine the Starters' effects sit over (the `sine-sub` track), alone in the Starters' project. */
export const sineTrack = (): InstrumentTrack => {
  const track = createStarters().tracks.find((candidate) => candidate.id === 'sine-sub')
  if (!track || track.kind !== 'instrument') throw new Error('The Starters have no sine-sub track')
  return track
}

const payloadOf = (catalog: LibraryCatalog, item: LibraryItem) => catalog.revisions.find((revision) => 'revisionId' in item.content && revision.id === item.content.revisionId)?.payload

/** The folder path of an item, `Effects / Returns`. */
const folderPath = (catalog: LibraryCatalog, item: LibraryItem): string => {
  const names: string[] = []
  for (let id = item.folderId; id !== null; ) {
    const folder = catalog.folders.find((candidate) => candidate.id === id)
    if (!folder) break
    names.unshift(folder.name)
    id = folder.parentId
  }
  return names.join(' / ')
}

/** The Factory's sounds: an instrument on a track of its own, an effect on the sine's track (a return track fed by it, or the master). */
const factoryCases = (): PresetCase[] => {
  const catalog = createFactoryCatalog()
  const cases: PresetCase[] = []
  for (const item of catalog.items) {
    const payload = 'revisionId' in item.content ? payloadOf(catalog, item) : undefined
    if (!payload) continue
    const base = { id: `preset/factory/${item.id.replace(/^factory:/, '')}`, source: 'factory' as const, name: item.name, category: folderPath(catalog, item) }
    if (payload.kind === 'instrument') {
      const { project } = insertLibraryAsset(emptyBase(), catalog, item, { mode: 'new-track' })
      cases.push({ ...base, kind: 'instrument', project, trackId: (project.tracks[0] as InstrumentTrack).id })
    } else if (payload.kind === 'audio-effect') {
      const sine = sineTrack()
      const inputs = [payload.graph, ...payload.modules.map((module) => module.patch)].flatMap((graph) => graph.nodes).map((node) => node.type)
      const input = EFFECT_INPUTS.find((type) => inputs.includes(type))
      let project: Project = { ...emptyBase(), tracks: [sine] }
      if (input === 'masterIn') {
        project = insertLibraryAsset(project, catalog, item, { mode: 'replace', scope: { owner: { kind: 'master' }, domain: 'fx' } }).project
      } else if (input === 'returnIn') {
        const echo = createReturnTrack('Return')
        project = { ...project, tracks: [{ ...sine, sends: { [echo.id]: 1 } }, echo] }
        project = insertLibraryAsset(project, catalog, item, { mode: 'replace', scope: { owner: { kind: 'track', trackId: echo.id }, domain: 'fx' } }).project
      } else {
        project = insertLibraryAsset(project, catalog, item, { mode: 'replace', scope: { owner: { kind: 'track', trackId: sine.id }, domain: 'fx' } }).project
      }
      cases.push({ ...base, kind: 'effect', project, trackId: sine.id })
    }
  }
  return cases
}

const instrumentTracks = (project: Project): InstrumentTrack[] => project.tracks.filter((track): track is InstrumentTrack => track.kind === 'instrument')

/**
 * The project with one instrument track and nothing else that plays: the track's patch, notes and own effects, on a
 * pass-through master. The other tracks are taken out, not just emptied, since an idle track still costs (the Starters'
 * eight idle at about 30 us per block, Low Light's 14 at about 145), and so are the returns and the master's effects
 * with the track's sends and group: those are the project's, and the scene rows cover them. Whatever read a track that
 * is gone (a sidechain's tap, a note feed) reads silence.
 */
const alone = (project: Project, trackId: string): Project => {
  const { groups: _groups, ...rest } = project
  return {
    ...rest,
    tempo: PHRASE_TEMPO,
    master: emptyBase().master,
    tracks: project.tracks.flatMap((track) => {
      if (track.id !== trackId || track.kind !== 'instrument') return []
      const { groupId: _group, ...own } = track
      return [{ ...own, sends: {} }]
    }),
  }
}

const FEEDS_ON_ANOTHER_TRACK = 'its notes come from another track; measured in the scene rows'

/** A track whose note graph reads another track's notes plays nothing once it is alone. */
const readsAnotherTrack = (track: InstrumentTrack): boolean => track.noteGraph.nodes.some((node) => node.type === 'trackNotes')

/** Each instrument track of an example, alone (see `alone`), except one that feeds on another track's notes. */
const exampleCases = (): PresetCase[] =>
  exampleProjects.flatMap(({ id, create }) => {
    const project = create()
    return instrumentTracks(project).filter((track) => !readsAnotherTrack(track)).map((track): PresetCase => ({
      id: `preset/${id}/${track.id}`,
      source: id as PresetSource,
      name: track.name,
      category: 'instrument track',
      kind: 'instrument',
      project: alone(project, track.id),
      trackId: track.id,
    }))
  })

/** Each Starters track alone. A Starters effect is a track that plays the Starters' own sine (the `sine-sub` patch) through the effect, so it is an `effect` case, without voices of its own to divide by. */
const starterCases = (): PresetCase[] => {
  const starters = createStarters()
  const sine = JSON.stringify(sineTrack().patch)
  return instrumentTracks(starters).map((track): PresetCase => {
    const effect = track.id !== 'sine-sub' && JSON.stringify(track.patch) === sine
    return {
      id: `preset/starters/${track.id}`,
      source: 'starters',
      name: track.name,
      category: effect ? 'effect over a sine' : 'instrument',
      kind: effect ? 'effect' : 'instrument',
      project: alone(starters, track.id),
      trackId: track.id,
    }
  })
}

/**
 * The lane counts the flagship voice is measured at beside its one (ADR-0007 rule 3, I3b step 6): the voice with all its lanes is
 * what ADR-0015 rule 6's 40 µs reads (decision 7). The default unison otherwise (20 cents, spread 0.5, blend 1), so a voice is
 * stereo.
 */
export const FLAGSHIP_LANES = [4, 8] as const

/** The reference patches of `patches.ts` on a plain track, then the flagship voice at `FLAGSHIP_LANES`, after them so no row moves. */
export const referenceCases = (): PresetCase[] =>
  [
    { key: 'flagship', name: 'Flagship reference voice', patch: flagshipPatch() },
    { key: 'unison-7', name: '7-saw unison', patch: unison7Patch() },
    ...FLAGSHIP_LANES.map((lanes) => ({
      key: `flagship-${lanes}-lanes`,
      name: `Flagship reference voice, ${lanes} lanes`,
      patch: flagshipPatch(),
      voices: { ...defaultVoiceSettings(), unison: { ...defaultVoiceSettings().unison, lanes } },
    })),
  ].map(({ key, name, patch, ...rest }): PresetCase => {
    const base = emptyBase()
    const voices = 'voices' in rest ? rest.voices : undefined
    const track = instrumentTrack({ id: key, name, patch, clips: {}, ...(voices ? { voices } : {}) }, base.sceneCount)
    return { id: `preset/reference/${key}`, source: 'reference', name, category: 'reference patch', kind: 'instrument', project: { ...base, tracks: [track] }, trackId: key }
  })

/** The example tracks that are not cases, with the reason; the report lists them as `skipped`. */
export const skippedCases = (): SkippedCase[] =>
  exampleProjects.flatMap(({ id, create }) =>
    instrumentTracks(create())
      .filter(readsAnotherTrack)
      .map((track): SkippedCase => ({ id: `preset/${id}/${track.id}`, source: id as PresetSource, name: track.name, reason: FEEDS_ON_ANOTHER_TRACK })),
  )

/** Every case, in a fixed order: the Factory, Low Light, Glass Rain, the Starters, the reference patches. */
export const presetCases = (): PresetCase[] => [...factoryCases(), ...exampleCases(), ...starterCases(), ...referenceCases()]

/**
 * A part as the measured clip, `MEASURED_BEATS` long: held and chord hold their notes for all of it, so nothing is
 * retriggered; the pattern is the 2-bar pattern twice; idle has no notes.
 */
export const measuredNotes = (part: MeasuredPart): Note[] => {
  if (part === 'idle') return []
  const notes = partNotes(part)
  if (part === 'pattern') return Array.from({ length: MEASURED_BEATS / PART_BEATS }, (_, pass) => notes.map((note) => ({ ...note, id: `${note.id}-${pass}`, start: note.start + pass * PART_BEATS }))).flat()
  return notes.map((note) => ({ ...note, duration: MEASURED_BEATS }))
}

export const measuredClip = (part: MeasuredPart): Clip => ({ ...createClip(`Measured ${part}`, MEASURED_BEATS, measuredNotes(part)), id: `measured-clip-${part}` })

/** The case's project with the measured clip of the part as the phrase track's clip in scene 1. */
export const projectFor = (preset: PresetCase, part: MeasuredPart): Project => {
  const clip = measuredClip(part)
  return {
    ...preset.project,
    tracks: preset.project.tracks.map((track) =>
      track.id === preset.trackId && track.kind === 'instrument' ? { ...track, clips: track.clips.map((_, scene) => (scene === 0 ? clip : null)) } : track,
    ),
  }
}

// ---- The runs

/** One case playing one part: a fresh engine with the scene launched, and the block loop around it. */
export class PresetRun {
  // Strict, as the worklet's: the project comes in the plan form (ADR-0010 rule 1).
  private readonly engine = new Engine(SAMPLE_RATE, { strict: true })
  private readonly left = new Float32Array(BLOCK_SIZE)
  private readonly right = new Float32Array(BLOCK_SIZE)
  readonly project: Project

  constructor(
    readonly preset: PresetCase,
    readonly part: MeasuredPart,
  ) {
    this.project = projectFor(preset, part)
    for (const command of diffProject(null, this.project, true, { sampleRate: SAMPLE_RATE })) this.engine.apply(command)
    this.engine.apply({ type: 'scene/launch', scene: 0 })
  }

  render(seconds: number): void {
    const { engine, left, right } = this
    for (let i = 0; i < (SAMPLE_RATE * seconds) / BLOCK_SIZE; i++) engine.render(left, right)
  }

  /** The voices sounding now, all tracks: a short walk, cheap enough to take at the end of a timed trial. */
  voices(): number {
    let sounding = 0
    for (const track of (this.engine as unknown as { tracks: ReadonlyMap<string, { instrument?: { activeVoiceCount: number } }> }).tracks.values()) sounding += track.instrument?.activeVoiceCount ?? 0
    return sounding
  }

  /** Renders `seconds` untimed block by block; the highest sample, whether all were finite, and the most voices seen at the end of a block. */
  listen(seconds: number): { peak: number; finite: boolean; voices: number } {
    let peak = 0
    let finite = true
    let voices = 0
    for (let i = 0; i < (SAMPLE_RATE * seconds) / BLOCK_SIZE; i++) {
      this.engine.render(this.left, this.right)
      voices = Math.max(voices, this.voices())
      for (let n = 0; n < BLOCK_SIZE; n++) {
        const l = this.left[n] as number
        const r = this.right[n] as number
        if (!Number.isFinite(l) || !Number.isFinite(r)) finite = false
        else peak = Math.max(peak, Math.abs(l), Math.abs(r))
      }
    }
    return { peak, finite, voices }
  }

  inventory(): SceneInventory {
    return inventory(this.project, this.engine)
  }
}

const blocksPerTrial = (): number => (SAMPLE_RATE * TRIAL_SECONDS) / BLOCK_SIZE

/** One part of every case: warmed up one after the other, then the trials interleaved across them. Rows in the order of `cases`. */
export const measurePart = (cases: readonly PresetCase[], part: MeasuredPart): PresetRow[] => {
  const runs = cases.map((preset) => new PresetRun(preset, part))
  const warmUp = runs.map((run) => run.listen(PRESET_WARM_UP_SECONDS))
  // The voice count is read after each trial's render inside the timed call: one short walk against some milliseconds of audio.
  const seen = warmUp.map((heard) => heard.voices)
  const ends = runs.map(() => new Array<number>(TRIALS).fill(0))
  const done = runs.map(() => 0)
  const times = timeInterleaved(
    runs.map((run, index) => () => {
      run.render(TRIAL_SECONDS)
      const voices = run.voices()
      seen[index] = Math.max(seen[index] as number, voices)
      ;(ends[index] as number[])[done[index] as number] = voices
      done[index] = (done[index] as number) + 1
    }),
    TRIALS,
  )
  return runs.map((run, index): PresetRow => {
    const { preset } = run
    const after = run.listen(INSPECT_SECONDS)
    const warm = warmUp[index] as ReturnType<PresetRun['listen']>
    return {
      ...measuredRow(`${preset.id}/${part}`, 'us/block', times[index] as number[], blocksPerTrial(), 1000),
      source: preset.source,
      name: preset.name,
      category: preset.category,
      kind: preset.kind,
      part,
      blocksPerTrial: blocksPerTrial(),
      peak: after.peak,
      peakWarmUp: warm.peak,
      audibleInTrials: after.peak >= AUDIBLE_PEAK,
      finite: warm.finite && after.finite,
      voicesSeen: Math.max(seen[index] as number, after.voices),
      voicesAtTrialEnds: ends[index] as number[],
      ...run.inventory(),
    }
  })
}

/** The per-voice row of a case, or the reason it has none. */
export type PerVoice = { readonly row: PresetRow } | { readonly reason: string }

/**
 * The cost each voice adds: (the chord's median less the idle median) divided by `chordVoices`, the voices sounding in the
 * chord (the median of the count at each trial's end; the most seen at any moment is `chordVoicesMax`). Each trial of the row is (the chord's trial less the idle median) divided by the same, so its spread says how
 * much the chord's trials scatter, in the unit of the figure; the idle median is one number, with no scatter of its own in
 * the row. No row when no voice sounded in the chord, or the chord does not cost more than the idle track (noise): the
 * reason says which, with the figures. `chordDiv4` is the chord's median divided by the chord's four notes.
 */
export const perVoiceRow = (chord: PresetRow, idle: PresetRow): PerVoice => {
  const voices = median(chord.voicesAtTrialEnds)
  const added = chord.median - idle.median
  if (voices <= 0) return { reason: 'no per-voice row: no voice sounded at the end of most chord trials' }
  if (added <= 0) return { reason: `no per-voice row: the chord (${chord.median.toFixed(2)} us per block) costs no more than the idle track (${idle.median.toFixed(2)})` }
  const trials = chord.trials.map((trial) => (trial - idle.median) / voices)
  return {
    row: {
      ...chord,
      id: chord.id.replace(/\/chord$/, '/per-voice'),
      unit: 'us/voice/block',
      part: 'per-voice',
      median: median(trials),
      spread: spread(trials),
      trials,
      chordVoices: voices,
      chordVoicesMax: chord.voicesSeen,
      chordDiv4: chord.median / CHORD_VOICES,
      idleMedian: idle.median,
    },
  }
}

/**
 * Every case, the four parts as four passes (an effect case has no idle pass). The rows come out grouped by case: held,
 * chord, pattern, and for an instrument case idle and the per-voice row after them, unless `perVoiceRow` gives a reason:
 * then the case is in `skipped` with it.
 */
export const measurePresets = (cases: readonly PresetCase[] = presetCases()): { rows: PresetRow[]; skipped: SkippedCase[] } => {
  const byPart = PHRASE_PARTS.map((part) => measurePart(cases, part))
  const instruments = cases.filter((preset) => preset.kind === 'instrument')
  const idle = new Map(measurePart(instruments, 'idle').map((row, index) => [(instruments[index] as PresetCase).id, row]))
  const skipped: SkippedCase[] = []
  const rows = cases.flatMap((preset, index) => {
    const [held, chord, pattern] = byPart.map((part) => part[index] as PresetRow) as [PresetRow, PresetRow, PresetRow]
    const idleRow = idle.get(preset.id)
    if (!idleRow) return [held, chord, pattern]
    const perVoice = perVoiceRow(chord, idleRow)
    if ('row' in perVoice) return [held, chord, pattern, idleRow, perVoice.row]
    skipped.push({ id: preset.id, source: preset.source, name: preset.name, reason: perVoice.reason })
    return [held, chord, pattern, idleRow]
  })
  return { rows, skipped }
}

/** The smallest peak that counts as sound for `silentCases`; well under `AUDIBLE_PEAK`, since a riser's peak is about 2e-4. */
export const SOUND_PEAK = 1e-6

/**
 * The cases that sound nothing in any part (idle is not a part that sounds), or whose output is not finite. A case sounds when one part row saw a voice
 * sounding and, in that same row, a peak of at least `SOUND_PEAK` (in the warm-up or after the trials): a voice that puts
 * out 1e-30 does not count. A case like that times an idle engine. The measure file asserts there are none.
 */
export const silentCases = (rows: readonly PresetRow[]): string[] => {
  const byCase = new Map<string, PresetRow[]>()
  for (const row of rows) {
    if (row.part === 'per-voice' || row.part === 'idle') continue
    const id = row.id.slice(0, row.id.lastIndexOf('/'))
    byCase.set(id, [...(byCase.get(id) ?? []), row])
  }
  const sounds = (row: PresetRow): boolean => row.voicesSeen > 0 && Math.max(row.peak, row.peakWarmUp) >= SOUND_PEAK
  return [...byCase].filter(([, parts]) => !parts.every((row) => row.finite) || !parts.some(sounds)).map(([id]) => id)
}

/**
 * ADR-0015 rule 6's CPU budget: µs per voice per block, as this harness measures it in Node (the per-voice row), a voice with all of
 * the preset's unison lanes. The rule's scope holds every Factory item to it in the PI.
 */
export const PRESET_BUDGET_US = 40

/** The Factory's per-voice rows over `budget` (or not a number), as `<id> <median> µs`. The measure file asserts there are none. */
export const overBudget = (rows: readonly PresetRow[], budget = PRESET_BUDGET_US): string[] =>
  rows.filter((row) => row.source === 'factory' && row.part === 'per-voice' && !(row.median <= budget)).map((row) => `${row.id} ${row.median.toFixed(2)} µs`)

/**
 * The Factory's instrument cases that have no per-voice row (`perVoiceRow` gave a reason: no voice sounding, or a chord that costs
 * no more than idle), which `overBudget` therefore cannot hold to the budget. None today; the measure file asserts the list.
 */
export const missingPerVoice = (cases: readonly PresetCase[], rows: readonly PresetRow[]): string[] => {
  const measured = new Set(rows.filter((row) => row.part === 'per-voice').map((row) => row.id))
  return cases.filter((preset) => preset.source === 'factory' && preset.kind === 'instrument' && !measured.has(`${preset.id}/per-voice`)).map((preset) => preset.id)
}

/** The idle rows that made a sound or are not finite: a voice sounding, a peak of at least `SOUND_PEAK`, or a sample that is not finite. An idle track has no notes, so there should be none. */
export const soundingIdle = (rows: readonly PresetRow[]): string[] =>
  rows.filter((row) => row.part === 'idle' && (!row.finite || row.voicesSeen > 0 || Math.max(row.peak, row.peakWarmUp) >= SOUND_PEAK)).map((row) => row.id)

/**
 * What the assembly of `measurePresets` must have done, checked on its output (the measure file asserts the list is empty,
 * so `npm test` need not render to cover it). `skipped` is `measurePresets`' own list. Rows come out grouped by case in the
 * order of `cases`: held, chord, pattern for an effect case; for an instrument case also idle and, unless the case is in
 * `skipped`, per-voice. Every `skipped` entry is an instrument case with a reason, and has no per-voice row.
 */
export const assemblyProblems = (cases: readonly PresetCase[], rows: readonly PresetRow[], skipped: readonly SkippedCase[]): string[] => {
  const problems: string[] = []
  const known = new Map(cases.map((preset) => [preset.id, preset]))
  const lacking = new Set(skipped.map((entry) => entry.id))
  for (const entry of skipped) {
    if (known.get(entry.id)?.kind !== 'instrument') problems.push(`${entry.id} is skipped but is not an instrument case`)
    if (!entry.reason) problems.push(`${entry.id} is skipped with no reason`)
  }
  for (const row of rows) if (row.part === 'idle' && known.get(row.id.slice(0, row.id.lastIndexOf('/')))?.kind === 'effect') problems.push(`${row.id} is an idle row of an effect case`)
  const expected = cases.flatMap((preset) => {
    const parts = preset.kind === 'effect' ? ['held', 'chord', 'pattern'] : ['held', 'chord', 'pattern', 'idle', ...(lacking.has(preset.id) ? [] : ['per-voice'])]
    return parts.map((part) => `${preset.id}/${part}`)
  })
  const actual = rows.map((row) => row.id)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    const missing = expected.filter((id) => !actual.includes(id))
    const extra = actual.filter((id) => !expected.includes(id))
    problems.push(`rows are not in the expected order or are not the expected ones (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`)
  }
  return problems
}
