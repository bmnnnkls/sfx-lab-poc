/**
 * The worklet trace's `swap` activity (I4a step 4): the 80-node voice (`voice80Patch`) at 32 voices added as a track while a scene
 * plays, a chord of its own launched on it, then edited, an edit at a time: a wire (a route onto a cutoff, put in and taken out), a
 * node (a gain put into one oscillator's path, heard, and taken out), the count (32 voices to 24 and back). Every command is what the
 * host's own builder sends for that change of the project (`diffProject` with the context's rate): plans, not patches.
 */
import type { EngineCommand } from '../../src/core/engine/index.ts'
import type { Patch, PatchConnection } from '../../src/core/patch/index.ts'
import { createDefaultFxGraph, createDefaultNoteGraph } from '../../src/core/patch/index.ts'
import { type InstrumentTrack, type Project, createClip, createNote, defaultVoiceSettings } from '../../src/core/project/index.ts'
import { diffProject } from '../../src/core/sync/index.ts'
import { voice80Patch } from '../../tests/harness/patches.ts'

export const SWAP_TRACK = 'capacity_swap'
const VOICES = 32
const FEWER = 24

/** The node of `patch` whose id ends with `name` (`patchOf` prefixes ids). */
const idOf = (patch: Patch, name: string): string => {
  const node = patch.nodes.find((candidate) => candidate.id.endsWith(`_${name}`) || candidate.id === name)
  if (!node) throw Error(`voice80Patch has no ${name}`)
  return node.id
}

/** How many edits of `kind` (0 a wire, 1 a node, 2 the count) the first `index + 1` edits make, taking turns. */
const madeOf = (kind: number, index: number): number => (index < kind ? 0 : Math.floor((index - kind) / 3) + 1)

/** The patch and the count after the `index`th edit: each of the wire, the node and the count in at its odd turns, out at its even. */
const edited = (base: Patch, index: number): { readonly patch: Patch; readonly count: number } => {
  const wires = madeOf(0, index) % 2 === 1
  const nodes = madeOf(1, index) % 2 === 1
  const counts = madeOf(2, index) % 2 === 1
  let patch = base
  if (wires) {
    const route: PatchConnection = { id: 'capacity_route', from: { node: idOf(base, 'lfo2'), port: 'out' }, to: { node: idOf(base, 'filt0'), port: 'param:cutoff' }, role: 'route', depth: 0.05 }
    patch = { ...patch, connections: [...patch.connections, route] }
  }
  if (nodes) {
    const amp = idOf(base, 'amp1')
    const mix = idOf(base, 'mix')
    const into = patch.connections.find((wire) => wire.from.node === amp && wire.to.node === mix)
    if (!into) throw Error('voice80Patch has no amp1 → mix')
    patch = {
      nodes: [...patch.nodes, { id: 'capacity_gain', type: 'gain', x: 0, y: 0, params: { gain: 0.8 } }],
      connections: [
        ...patch.connections.filter((wire) => wire !== into),
        { id: 'capacity_in', from: { node: amp, port: 'out' }, to: { node: 'capacity_gain', port: 'in' } },
        { id: 'capacity_out', from: { node: 'capacity_gain', port: 'out' }, to: { node: mix, port: 'in' } },
      ],
    }
  }
  return { patch, count: counts ? FEWER : VOICES }
}

/** What the swap track keeps through its edits: its chord, its note graph and its insert graph (made once: a new one is an edit). */
interface Kept {
  readonly clip: ReturnType<typeof createClip>
  readonly noteGraph: Patch
  readonly fx: Patch
  readonly base: Patch
}

/** The project with the swap track at the `index`th edit (−1: as added). */
const withSwap = (project: Project, scene: number, index: number, kept: Kept): Project => {
  const template = project.tracks.find((track): track is InstrumentTrack => track.kind === 'instrument')
  if (!template) throw Error('the scenario has no instrument track')
  const { patch, count } = index < 0 ? { patch: kept.base, count: VOICES } : edited(kept.base, index)
  const track: InstrumentTrack = {
    ...template,
    id: SWAP_TRACK,
    name: 'Swap',
    patch,
    noteGraph: kept.noteGraph,
    fx: kept.fx,
    voices: defaultVoiceSettings(count),
    clips: Array.from({ length: project.sceneCount }, (_, at) => (at === scene ? kept.clip : null)),
    sends: {},
  }
  return { ...project, tracks: [...project.tracks, track] }
}

/** Plans carry `Map`s, which `page.evaluate` drops: each travels as `{ '@map': entries }` (the page makes it a map again). */
export const encodeMaps = (value: unknown): unknown => {
  if (value instanceof Map) return { '@map': [...value].map(([key, entry]) => [key, encodeMaps(entry)]) }
  if (Array.isArray(value)) return value.map(encodeMaps)
  if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodeMaps(entry)]))
  return value
}

/** The swap track's chord, four notes held for the clip's length; `swapCommands` plays its first `notes`. */
export const SWAP_CHORD: readonly number[] = [48, 55, 60, 64]

/**
 * The swap activity's commands at `sampleRate`: the add and the launch of the track's chord (its first `notes`, `SWAP_CHORD`), then
 * `edits` edits, each the commands of one (the wire, the node and the count in turn), every one encoded for `page.evaluate`
 * (`encodeMaps`).
 */
export const swapCommands = (project: Project, scene: number, sampleRate: number, edits: number, notes = SWAP_CHORD.length): { readonly add: unknown[]; readonly edits: unknown[][]; readonly kinds: string[] } => {
  const settings = { sampleRate }
  // A chord held for the clip's length, so voices sound through every edit.
  const clip = { ...createClip('capacity', 16, SWAP_CHORD.slice(0, notes).map((pitch) => createNote(pitch, 0, 16))), id: 'capacity_chord' }
  const kept: Kept = { clip, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), base: voice80Patch() }
  const added = withSwap(project, scene, -1, kept)
  const add = [...diffProject(project, added, false, settings), { type: 'clip/launch', trackId: SWAP_TRACK, clipId: clip.id } satisfies EngineCommand]
  const out: unknown[][] = []
  const kinds: string[] = []
  let before = added
  for (let index = 0; index < edits; index++) {
    const next = withSwap(project, scene, index, kept)
    const commands = diffProject(before, next, false, settings).filter((command) => 'trackId' in command && command.trackId === SWAP_TRACK)
    out.push(commands.map(encodeMaps))
    kinds.push(['wire', 'node', 'count'][index % 3] as string)
    before = next
  }
  return { add: add.map(encodeMaps), edits: out, kinds }
}
