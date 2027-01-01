import type { Patch } from '../patch'
import type { Project } from '../project'
import { type NodeSpec, patchOf } from './builder'
import { clipOf, noteAt } from './score'
import { projectOf } from './tracks'

interface DemoVoice {
  /** The track's id, put in front of each node id: a saved sound belongs to the graph whose ids it names, so each track's stays its own. */
  readonly track: string
  readonly waveform: number
  readonly cutoff?: number
  readonly attack?: number
  readonly release?: number
}

/** Where the default voice's cards stand: closer than the builder's columns, so the whole graph shows on a first look. */
const PLACES: Readonly<Record<string, readonly [number, number]>> = {
  note: [20, 120],
  osc: [220, 40],
  filt: [420, 40],
  env: [220, 260],
  amp: [620, 120],
  delay: [820, 120],
  out: [1020, 150],
}

/**
 * The app's default voice (`createDefaultPatch`), written down with the examples' DSL: an oscillator through a low-pass and an
 * enveloped gain into a delay. Nothing in it is locked, unlike an example's nodes: it has no panel, so a Randomize moves the nodes.
 */
const voice = ({ track, waveform, cutoff, attack, release }: DemoVoice): Patch => {
  const nodes: NodeSpec[] = [
    { id: 'note', type: 'note' },
    { id: 'osc', type: 'oscillator', params: { waveform } },
    { id: 'filt', type: 'filter', params: cutoff === undefined ? {} : { cutoff } },
    { id: 'env', type: 'envelope', params: { ...(attack === undefined ? {} : { attack }), ...(release === undefined ? {} : { release }) } },
    { id: 'amp', type: 'gain', params: { gain: 0.3 } },
    { id: 'delay', type: 'delay' },
    { id: 'out', type: 'output' },
  ]
  const prefix = `${track}_`
  const patch = patchOf(
    nodes.map((node) => ({ ...node, locked: false })),
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>delay.in', 'delay.out>out.in'],
    { prefix },
  )
  return {
    ...patch,
    nodes: patch.nodes.map((node) => {
      const [x, y] = PLACES[node.id.slice(prefix.length)]!
      return { ...node, x, y }
    }),
  }
}

const masterThrough = (): Patch => patchOf([{ id: 'in', type: 'masterIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'], { prefix: 'master_' })

/** A bar of eighth notes, `null` for a rest. */
const eighths = (id: string, name: string, pitches: ReadonlyArray<number | null>, length: number) =>
  clipOf(id, name, { notes: pitches.flatMap((pitch, step) => (pitch === null ? [] : [{ pitch, start: step * 0.5 }])).map(({ pitch, start }, index) => noteAt(id, index, pitch, start, length, 0.9)), beats: 4 })

/** A chord held for two bars. */
const chord = (id: string, name: string, pitches: readonly number[]) =>
  clipOf(id, name, { notes: pitches.map((pitch, index) => noteAt(id, index, pitch, 0, 8, 0.7)), beats: 8 })

/** A small starter session so the app makes sound on the first click. The same project, ids included, on every call. */
export const createDemoProject = (): Project => {
  // Its scenes have no names, which a project says by leaving the list out.
  const { sceneNames: _none, ...project } = projectOf({
    name: 'Demo project',
    tempo: 110,
    sceneCount: 4,
    sceneNames: [],
    modules: [],
    master: { fx: masterThrough() },
    tracks: [
      {
        id: 'bass',
        name: 'Bass',
        patch: voice({ track: 'bass', waveform: 1, cutoff: 700 }),
        clips: { 0: eighths('bass-root', 'Root', [36, null, 36, 43, 36, null, 39, 41], 0.4), 1: eighths('bass-walk', 'Walk', [36, 38, 39, 41, 43, 41, 39, 38], 0.4) },
      },
      {
        id: 'lead',
        name: 'Lead',
        patch: voice({ track: 'lead', waveform: 2 }),
        clips: { 0: eighths('lead-arp', 'Arp', [60, 63, 67, 72, 67, 63, 60, 63], 0.3), 2: eighths('lead-hook', 'Hook', [72, null, 70, 67, null, 63, 67, null], 0.4) },
      },
      {
        id: 'pad',
        name: 'Pad',
        patch: voice({ track: 'pad', waveform: 3, attack: 0.4, release: 1.2 }),
        clips: { 0: chord('pad-cm', 'Cm', [60, 63, 67]), 1: chord('pad-ab', 'Ab', [56, 60, 63]) },
      },
    ],
    returns: [],
  })
  return project
}
