import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { type BounceOptions, type BounceResult, type Project, encodeBounce, findNodeDefinition, renderProject } from '../../src/core'
import { type PresetCase, presetCases } from './cpu-presets'
import { slug, sceneProjects } from './cpu'
import { FINGERPRINT_BANDS, FINGERPRINT_CENTRES, FINGERPRINT_HOP, FINGERPRINT_SIZE, type Fingerprint } from './golden'
import { withPhrase } from './phrase'

/*
 * The reference renders of ADR-0012 rules 6-8: which renders there are (`referenceRenders`), how each is made, and the files
 * around them. The audio is 32-bit float WAV, kept outside git under `$SFX_RENDERS_DIR/<commit>/<id>.wav`; what goes into git,
 * under `MEASUREMENTS_CAMPAIGN` (docs/measurements/engine-pi-i6/ from I6's content rebuild; I5's set, docs/measurements/engine-pi-i5/,
 * and I0's, docs/measurements/engine-pi-i0/, stay as they were taken), is the manifest (`references.json`: the options, frame count, peak, sha256 of the WAV bytes and the fingerprint file
 * of every render) and the fingerprints (`fingerprints/<id>.json`). Pure data and file helpers,
 * no test and no script: the script that renders the set is step 6's, the check over it `tests/golden/content.golden.test.ts`.
 *
 * Every render plays one scene, then up to 4 s of tail, at 48 kHz, 32-bit float, not normalized. A scene of an example or the
 * demo project plays 4 bars of it. A Factory item or a Starters track plays the whole reference phrase (`phrase.ts`, 6 bars: the
 * held note, the chord, the sixteenths) alone (an effect over the Starters' sine, as `cpu-presets.ts` builds them). Each render's
 * bars are in its options, so the manifest says which kind it is.
 */

// ---- The set

export const REFERENCE_SAMPLE_RATE = 48000
/** A scene of an example or the demo project. */
export const SCENE_BARS = 4
/** The reference phrase: 2 bars each of the held note, the chord and the sixteenths. */
export const PHRASE_BARS = 6
export const REFERENCE_MAX_TAIL = 4
export const REFERENCE_BIT_DEPTH = 32

/** How a render is made; the manifest records it, so a render made with other settings is told from one made with these. */
export interface ReferenceOptions {
  /** The scene launched, from 0. */
  readonly scene: number
  readonly bars: number
  readonly maxTail: number
  readonly sampleRate: 48000
  readonly bitDepth: 32
  readonly normalize: false
}

export type ReferenceGroup = 'low-light' | 'glass-rain' | 'demo' | 'starters' | 'factory'

export interface ReferenceRender {
  /** `low-light/scene-7-drop`, `starters/fm-bell`, `factory/keys-and-synths/pad`: also the path of its WAV and its fingerprint. */
  readonly id: string
  readonly group: ReferenceGroup
  readonly options: ReferenceOptions
  /** The patches that play hold a seeded random source (`isStochastic`): the golden check compares the average spectrum, not the frames. */
  readonly stochastic: boolean
  readonly project: () => Project
}

// ---- Stochastic renders

/** The `lfo` shapes and the `arpeggiator` pattern that draw random numbers (the LFO's *random* and *smooth*, I5 step 8; the arpeggiator's last). */
const LFO_RANDOM_SHAPE = 4
const LFO_SMOOTH_SHAPE = 5
const ARPEGGIATOR_RANDOM_PATTERN = 4

/**
 * Whether a node draws random numbers: it has a `seed` parameter (noise, random, perlin, geiger: every user of `dsp/random.ts`), or it
 * is an LFO set to its random or smooth shape or an arpeggiator set to its random pattern, which draw from a generator of their own
 * (ADR-0012 rule 1 moves those onto the note-on counter too). A reseed or that move changes such a render at every frame and no sound.
 * The LFO has a `seed` since I5 step 8, read by those two shapes only, so an LFO on another shape stays exact. It reads the stored
 * `shape` and `pattern` only: a switch to random that is wired in or automated is not seen (no content does that today).
 */
export const isStochasticNode = (type: string, params: Readonly<Record<string, number>> | undefined): boolean => {
  if (type === 'lfo') {
    const shape = Math.round(params?.shape ?? 0)
    return shape === LFO_RANDOM_SHAPE || shape === LFO_SMOOTH_SHAPE
  }
  return (
    (findNodeDefinition(type)?.params.some((param) => param.id === 'seed') ?? false) ||
    (type === 'arpeggiator' && Math.round(params?.pattern ?? 0) === ARPEGGIATOR_RANDOM_PATTERN)
  )
}

const holdsRandomNode = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return false
  const node = value as { type?: unknown; params?: unknown }
  if (typeof node.type === 'string' && node.params !== null && typeof node.params === 'object' && isStochasticNode(node.type, node.params as Record<string, number>)) return true
  return Object.values(value).some(holdsRandomNode)
}

/** Every `moduleId` used by a `module` node anywhere in the value. */
const moduleIdsIn = (value: unknown, found: Set<string>): void => {
  if (value === null || typeof value !== 'object') return
  const node = value as { type?: unknown; moduleId?: unknown }
  if (node.type === 'module' && typeof node.moduleId === 'string') found.add(node.moduleId)
  for (const inner of Object.values(value)) moduleIdsIn(inner, found)
}

const holdsTrackNotes = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return false
  if ((value as { type?: unknown }).type === 'trackNotes') return true
  return Object.values(value).some(holdsTrackNotes)
}

/**
 * Whether a render of `scene` of the project can be stochastic: any node, in anything that sounds in that scene, that draws random
 * numbers. That is the master, the groups, the return tracks, every instrument track that has a clip in the scene or reads another
 * track's notes, and the modules those use (a module a track does not use is not heard). An instrument track that is idle in the
 * scene is left out, so a scene without the noisy tracks is still compared frame by frame. Present, not necessarily connected: a
 * dormant noise node marks the render.
 */
export const isStochastic = (project: Project, scene: number): boolean => {
  const heard: unknown[] = [project.master, project.groups ?? [], ...project.tracks.filter((track) => track.kind === 'return' || track.clips[scene] != null || holdsTrackNotes(track))]
  const used = new Set<string>()
  moduleIdsIn(heard, used)
  // A module can use another: follow them until nothing new turns up.
  for (let size = -1; size !== used.size; ) {
    size = used.size
    for (const module of project.modules) if (used.has(module.id)) moduleIdsIn(module.patch, used)
  }
  return [...heard, ...project.modules.filter((module) => used.has(module.id)).map((module) => module.patch)].some(holdsRandomNode)
}

const options = (scene: number, bars: number): ReferenceOptions => ({
  scene,
  bars,
  maxTail: REFERENCE_MAX_TAIL,
  sampleRate: REFERENCE_SAMPLE_RATE,
  bitDepth: REFERENCE_BIT_DEPTH,
  normalize: false,
})

/** `scene-7-drop`: the scene's number and name; just `scene-1` when it has no name. */
const sceneName = (scene: number, name: string): string => `scene-${scene + 1}${name ? `-${slug(name)}` : ''}`

/** Why a scene or case is not in the set. */
export interface SkippedReference {
  readonly id: string
  readonly reason: string
}

export const EMPTY_SCENE = 'an empty scene'

/** Whether anything plays in the scene, as the bounce counts it: a clip on a track, or an automation slot on the master or a return. */
const sceneHasClip = (project: Project, scene: number): boolean =>
  project.master.automationSlots?.[scene] != null || project.tracks.some((track) => (track.kind === 'return' ? track.automationSlots?.[scene] : track.clips[scene]) != null)

/**
 * Every scene of Low Light, Glass Rain and the demo project in which something plays, and the ones left out (the Starters' one scene
 * is the idle cost of its tracks, not a sound, and is not here at all). A scene without a clip renders exact silence, which could
 * only be compared silent against silent and would not be audible.
 */
const sceneRenders = (): { renders: ReferenceRender[]; skipped: SkippedReference[] } => {
  const renders: ReferenceRender[] = []
  const skipped: SkippedReference[] = []
  for (const { id, create } of sceneProjects().filter((candidate) => candidate.id !== 'starters')) {
    const project = create()
    for (let scene = 0; scene < project.sceneCount; scene++) {
      const renderId = `${id}/${sceneName(scene, project.sceneNames?.[scene] ?? '')}`
      if (!sceneHasClip(project, scene)) {
        skipped.push({ id: renderId, reason: EMPTY_SCENE })
        continue
      }
      renders.push({ id: renderId, group: id as ReferenceGroup, options: options(scene, SCENE_BARS), stochastic: isStochastic(project, scene), project: () => project })
    }
  }
  return { renders, skipped }
}

/** The scenes the set leaves out, with the reason; step 6's manifest carries the list. */
export const skippedReferences = (): SkippedReference[] => sceneRenders().skipped

/** The case's project with the whole reference phrase as the clip of the case's track in scene 1. */
export const phraseProjectFor = (preset: PresetCase): Project => ({
  ...preset.project,
  tracks: preset.project.tracks.map((track) => (track.id === preset.trackId && track.kind === 'instrument' ? withPhrase(track, 'phrase') : track)),
})

/** The Factory's instruments and effects, and the Starters' tracks, each playing the reference phrase. The CPU harness's cases are the source. */
const phraseRenders = (): ReferenceRender[] =>
  presetCases()
    .filter((preset) => preset.source === 'factory' || preset.source === 'starters')
    .map((preset): ReferenceRender => ({
      id: preset.id.replace(/^preset\//, ''),
      group: preset.source as ReferenceGroup,
      options: options(0, PHRASE_BARS),
      stochastic: isStochastic(phraseProjectFor(preset), 0),
      project: () => phraseProjectFor(preset),
    }))

/** The whole set, in a fixed order: Low Light, Glass Rain, the demo project, the Starters, the Factory. */
export const referenceRenders = (): ReferenceRender[] => {
  const phrases = phraseRenders()
  return [...sceneRenders().renders, ...phrases.filter((render) => render.group === 'starters'), ...phrases.filter((render) => render.group === 'factory')]
}

export const bounceOptions = (settings: ReferenceOptions): BounceOptions => ({
  scope: { kind: 'scene', scene: settings.scene },
  sampleRate: settings.sampleRate,
  bars: settings.bars,
  maxTail: settings.maxTail,
  normalize: settings.normalize,
  bitDepth: settings.bitDepth,
})

/** Renders it as the app's bounce would, with no samples (none of these projects play one). */
export const renderReference = (render: ReferenceRender): BounceResult => renderProject(render.project(), [], bounceOptions(render.options))

// ---- WAV

export interface DecodedWav {
  readonly sampleRate: number
  readonly channels: Float32Array[]
}

/** The WAV bytes of a render: `encodeBounce`, 32-bit float. */
export const wavBytes = (result: BounceResult): Uint8Array => encodeBounce(result)

/** Reads a 32-bit float WAV, the kind `wavBytes` writes (chunks walked by size, so extra ones are skipped); anything else throws. */
export const decodeWavFloat = (bytes: Uint8Array): DecodedWav => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at: number): string => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))
  if (bytes.byteLength < 12 || text(0) !== 'RIFF' || text(8) !== 'WAVE') throw new Error('Not a WAV file')
  let format = 0
  let count = 0
  let sampleRate = 0
  let bits = 0
  for (let at = 12; at + 8 <= bytes.byteLength; ) {
    const size = view.getUint32(at + 4, true)
    const body = at + 8
    if (text(at) === 'fmt ') {
      format = view.getUint16(body, true)
      count = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bits = view.getUint16(body + 14, true)
    } else if (text(at) === 'data') {
      if (format !== 3 || bits !== 32 || count < 1) throw new Error(`Not a 32-bit float WAV (format ${format}, ${bits} bits, ${count} channels)`)
      const frames = Math.floor(size / (4 * count))
      const channels = Array.from({ length: count }, () => new Float32Array(frames))
      for (let i = 0; i < frames; i++) for (let c = 0; c < count; c++) (channels[c] as Float32Array)[i] = view.getFloat32(body + (i * count + c) * 4, true)
      return { sampleRate, channels }
    }
    at = body + size + (size % 2)
  }
  throw new Error('The WAV has no data chunk')
}

export const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')

// ---- Where things are

/** The folder of the repository, from this file. */
const REPO_ROOT = resolve(import.meta.dirname, '../..')
/**
 * The folder, from the repository root, of the committed side of the set: the manifest, the fingerprints and `changed-renders.md`,
 * which describes the set and the renders that changed at the retake. I2's retake (step 11) moved it here from
 * `docs/measurements/engine-pi-i0`, whose set stays in git as I0 took it (described in that folder's README), for I6's listening pass.
 */
export const MEASUREMENTS_CAMPAIGN = 'docs/measurements/engine-pi-i6'
export const MEASUREMENTS_DIR = join(REPO_ROOT, MEASUREMENTS_CAMPAIGN)
export const MANIFEST_FILE = join(MEASUREMENTS_DIR, 'references.json')

/** `$SFX_RENDERS_DIR`, or `renders/` in the repository (gitignored; a worktree has its own): where the WAVs live, outside git. */
export const rendersDir = (env: Readonly<Record<string, string | undefined>> = process.env): string => env.SFX_RENDERS_DIR || join(REPO_ROOT, 'renders')

/** Where a render's WAV is for a commit, in the renders folder. */
export const wavPath = (commit: string, id: string, root = rendersDir()): string => join(root, commit, `${id}.wav`)

/** A fingerprint's path relative to `MEASUREMENTS_DIR`, as the manifest records it. */
export const fingerprintPath = (id: string): string => `fingerprints/${id}.json`

const writeFileMaking = (file: string, data: string | Uint8Array): void => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

export const writeWav = (file: string, bytes: Uint8Array): void => writeFileMaking(file, bytes)

/** The WAV's bytes, or null when the file is not there. */
export const readWav = (file: string): Uint8Array | null => (existsSync(file) ? new Uint8Array(readFileSync(file)) : null)

// ---- Fingerprint files

/**
 * The file of a fingerprint: a small JSON envelope around the band values, which are Int16 (tenths of a dB), little-endian,
 * channel after channel (each `frames * bands.length` values, column after column), base64-encoded. No compression, so no
 * dependency; about 210 KB per minute of stereo at 48 kHz.
 */
interface FingerprintFile {
  readonly version: 1
  readonly sampleRate: number
  /** The STFT size; the window is Hann. */
  readonly window: number
  readonly hop: number
  /** The nominal centre of each band, in Hz. */
  readonly bands: readonly number[]
  readonly channels: number
  readonly frames: number
  readonly data: string
}

export const fingerprintToJson = (print: Fingerprint): string => {
  const values = print.frames * FINGERPRINT_BANDS
  const bytes = new Uint8Array(print.channels.length * values * 2)
  const view = new DataView(bytes.buffer)
  print.channels.forEach((channel, index) => {
    for (let i = 0; i < values; i++) view.setInt16((index * values + i) * 2, channel[i] as number, true)
  })
  const file: FingerprintFile = {
    version: 1,
    sampleRate: print.sampleRate,
    window: FINGERPRINT_SIZE,
    hop: FINGERPRINT_HOP,
    bands: FINGERPRINT_CENTRES,
    channels: print.channels.length,
    frames: print.frames,
    data: Buffer.from(bytes).toString('base64'),
  }
  return `${JSON.stringify(file)}\n`
}

/** Throws when the file was taken with other settings than `golden.ts` uses now (window, hop, bands): comparing them would be meaningless. */
export const fingerprintFromJson = (json: string): Fingerprint => {
  const file = JSON.parse(json) as FingerprintFile
  const same = file.version === 1 && file.window === FINGERPRINT_SIZE && file.hop === FINGERPRINT_HOP && JSON.stringify(file.bands) === JSON.stringify(FINGERPRINT_CENTRES)
  if (!same) throw new Error('The fingerprint was taken with other settings than golden.ts uses')
  const bytes = new Uint8Array(Buffer.from(file.data, 'base64'))
  const values = file.frames * FINGERPRINT_BANDS
  if (bytes.length !== file.channels * values * 2) throw new Error('The fingerprint is not as long as its frame count and channels say')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const channels = Array.from({ length: file.channels }, (_, index) => Int16Array.from({ length: values }, (_, i) => view.getInt16((index * values + i) * 2, true)))
  return { sampleRate: file.sampleRate, frames: file.frames, channels }
}

export const writeFingerprint = (id: string, print: Fingerprint, dir = MEASUREMENTS_DIR): void => writeFileMaking(join(dir, fingerprintPath(id)), fingerprintToJson(print))

/** A fingerprint file by the path the manifest records (relative to `dir`). */
export const readFingerprintFile = (relative: string, dir = MEASUREMENTS_DIR): Fingerprint => fingerprintFromJson(readFileSync(join(dir, relative), 'utf8'))

export const readFingerprint = (id: string, dir = MEASUREMENTS_DIR): Fingerprint => readFingerprintFile(fingerprintPath(id), dir)

// ---- The manifest

export interface ManifestEntry {
  readonly id: string
  readonly group: ReferenceGroup
  readonly options: ReferenceOptions
  /** Compared on the average spectrum, not frame by frame (see `isStochastic`). */
  readonly stochastic: boolean
  readonly frames: number
  /** The loudest sample of either channel in dBFS, at least -200. */
  readonly peakDb: number
  /** Of the WAV file's bytes. */
  readonly sha256: string
  /** Relative to `MEASUREMENTS_DIR`. */
  readonly fingerprint: string
}

export interface Manifest {
  readonly version: 1
  /** The commit the set was rendered at; the WAVs are in `<renders folder>/<commit>/`. */
  readonly commit: string
  /** Set by `render-references.ts --allow-dirty`: the set was rendered from a tree with uncommitted changes (`commit` then ends in `-dirty`), so it is a try-out, not a reference. */
  readonly dirty?: true
  readonly renders: readonly ManifestEntry[]
  /** What the set leaves out, and why (`skippedReferences`). */
  readonly skipped: readonly SkippedReference[]
}

export const peakDb = (channels: readonly Float32Array[]): number => {
  let peak = 0
  for (const channel of channels) for (let i = 0; i < channel.length; i++) peak = Math.max(peak, Math.abs(channel[i] as number))
  return peak > 0 ? Math.max(-200, 20 * Math.log10(peak)) : -200
}

/** The manifest line of a finished render and the WAV bytes made of it. */
export const manifestEntry = (render: ReferenceRender, result: BounceResult, bytes: Uint8Array): ManifestEntry => ({
  id: render.id,
  group: render.group,
  options: render.options,
  stochastic: render.stochastic,
  frames: result.left.length,
  peakDb: peakDb([result.left, result.right]),
  sha256: sha256(bytes),
  fingerprint: fingerprintPath(render.id),
})

export const writeManifest = (manifest: Manifest, file = MANIFEST_FILE): void => writeFileMaking(file, `${JSON.stringify(manifest, null, 2)}\n`)

/** The manifest, or null when there is none yet (before step 6 renders the set). Throws when the file is not a manifest. */
export const readManifest = (file = MANIFEST_FILE): Manifest | null => {
  if (!existsSync(file)) return null
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as Manifest
  if (manifest.version !== 1 || typeof manifest.commit !== 'string' || !Array.isArray(manifest.renders)) throw new Error(`${file} is not a reference manifest`)
  return manifest
}
