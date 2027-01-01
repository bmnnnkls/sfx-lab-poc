import { Engine, createDemoProject, diffProject, exampleProjects } from '../../src/core'
import type { Project } from '../../src/core'
import { createStarters } from '../../src/core/examples/factory/starters'
import { createArpeggioScene } from './arpeggio-scene'
import { type MeasuredRow, measuredRow, timeTrials } from './timing'

/*
 * The engine's CPU cost per scene: the method of docs/measurements/browser-capacity/examples.mjs, as a library.
 * A fresh engine takes the whole project and launches one scene; it renders 2 s untimed, then five trials of 1 s of
 * 128-frame blocks. Offline engine render only: no status, no message transport, no worklet.
 */

export const SAMPLE_RATE = 48000
export const BLOCK_SIZE = 128
export const WARM_UP_SECONDS = 2
export const TRIALS = 5
export const TRIAL_SECONDS = 1

/** What a scene is made of, as examples.mjs counted it. */
export interface SceneInventory {
  readonly tracks: number
  readonly instruments: number
  readonly returns: number
  readonly voiceSlots: number
  readonly nodeInstances: number
  /** Voices still sounding after the last trial. */
  readonly soundingVoices: number
}

export interface SceneRow extends MeasuredRow, SceneInventory {
  readonly project: string
  readonly scene: number
  readonly name: string
}

// The engine keeps its tracks, stages and voice pool private. The inventory reads them without changing anything;
// these shapes name only what it touches.
interface StageLike {
  readonly nodes: readonly unknown[]
}
interface InstrumentLike {
  readonly global: StageLike
  readonly shared: StageLike
  readonly pool: { readonly voices: readonly { readonly stage: StageLike }[] }
  readonly activeVoiceCount: number
}
/** An owner's insert graph (`InsertGraph`): the graph that runs. */
interface InsertLike {
  readonly running: { readonly stage: StageLike }
}
interface EngineInternals {
  readonly master: InsertLike
  readonly tracks: ReadonlyMap<string, { readonly fx: InsertLike; readonly instrument?: InstrumentLike | null }>
}

export const inventory = (project: Project, engine: Engine): SceneInventory => {
  const { master, tracks: all } = engine as unknown as EngineInternals
  const tracks = [...all.values()]
  const instruments = tracks.flatMap((track) => (track.instrument ? [track.instrument] : []))
  const stages = [master.running.stage, ...tracks.map((track) => track.fx.running.stage), ...instruments.flatMap((i) => [i.global, i.shared, ...i.pool.voices.map((voice) => voice.stage)])]
  return {
    tracks: project.tracks.length,
    instruments: instruments.length,
    returns: project.tracks.filter((track) => track.kind === 'return').length,
    voiceSlots: instruments.reduce((n, i) => n + i.pool.voices.length, 0),
    nodeInstances: stages.reduce((n, stage) => n + stage.nodes.length, 0),
    soundingVoices: instruments.reduce((n, i) => n + i.activeVoiceCount, 0),
  }
}

export const slug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/** `scene/low-light/7-drop`: the scene's number and name; just the number when the scene has no name. */
export const sceneId = (projectId: string, scene: number, name: string): string => `scene/${projectId}/${scene + 1}${name ? `-${slug(name)}` : ''}`

/** Every project the scene rows cover: the two examples, the project a new user gets, and the Starters. */
export const sceneProjects = (): { id: string; create: () => Project }[] => [
  ...exampleProjects.map(({ id, create }) => ({ id, create })),
  { id: 'demo', create: createDemoProject },
  { id: 'starters', create: createStarters },
]

const blocksPerTrial = (): number => (SAMPLE_RATE * TRIAL_SECONDS) / BLOCK_SIZE

/** Renders one scene of a project and returns its row. */
export const measureScene = (projectId: string, project: Project, scene: number): SceneRow => {
  // Strict, as the worklet's: the project comes in the plan form (ADR-0010 rule 1).
  const engine = new Engine(SAMPLE_RATE, { strict: true })
  for (const command of diffProject(null, project, true, { sampleRate: SAMPLE_RATE })) engine.apply(command)
  engine.apply({ type: 'scene/launch', scene })
  const left = new Float32Array(BLOCK_SIZE)
  const right = new Float32Array(BLOCK_SIZE)
  const render = (seconds: number): void => {
    for (let i = 0; i < (SAMPLE_RATE * seconds) / BLOCK_SIZE; i++) engine.render(left, right)
  }
  const times = timeTrials(() => render(TRIAL_SECONDS), { trials: TRIALS, warmUp: () => render(WARM_UP_SECONDS) })
  const name = project.sceneNames?.[scene] ?? ''
  return {
    ...measuredRow(sceneId(projectId, scene, name), 'ms/block', times, blocksPerTrial()),
    project: projectId,
    scene: scene + 1,
    name,
    ...inventory(project, engine),
  }
}

/**
 * The projects the scene rows measure: `sceneProjects`, then (last, so the rows before keep their place) the arpeggio scene, 32nd notes
 * on one track beside eight held pads (`arpeggio-scene.ts`, I4a step 5). Not in `sceneProjects`, which the reference set and the build
 * rows also read.
 */
export const measuredProjects = (): { id: string; create: () => Project }[] => [...sceneProjects(), { id: 'arpeggio', create: createArpeggioScene }]

/**
 * Every scene of every project in `measuredProjects`, in a fixed order. A row depends a little on what ran before it in the
 * process (JIT state, heap): the demo rows come out 5 to 15% lower after the examples have run. Compare runs of the same
 * set in the same order, not a row measured alone.
 */
export const measureScenes = (): SceneRow[] =>
  measuredProjects().flatMap(({ id, create }) => {
    const project = create()
    return Array.from({ length: project.sceneCount }, (_, scene) => measureScene(id, project, scene))
  })
