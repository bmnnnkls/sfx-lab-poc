import { describe, expect, it } from 'vitest'
import { Engine } from '../engine'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type Project } from '../project'
import { createDemoProject } from '../examples'
import { diffProject } from '../sync'
import { dormancyWalks } from './dormancy'
import type { PlanStage } from './plan'
import { NODE_UNHEARD } from './plan-dormancy'

/*
 * The shipped content and dormancy (I4b steps 6 and 7, "Dormancy" and "Sleep"): nothing of it is switched off, so a walk never runs, at
 * a note-on or between, and its cost says nothing of the walk. Its effects sleep while their input is silent and wake on the next note
 * (step 7), with no walk either: a part stopped by silence still reads its modulators (ADR-0008 rule 7). Its plans hold one kind of node no sink reads,
 * skipped from its creation: Glass Rain's Mallet module's *Starts low* multiply, which no wire reaches or leaves, in the global stage of each
 * track that uses the module.
 */

const RATE = 48000
const BLOCK = 128

/** The shipped projects: the examples, the demo project and the Starters. */
const projects = async (): Promise<Array<readonly [string, Project]>> => [
  ...exampleProjects.map((example) => [example.id, example.create()] as const),
  ['demo', createDemoProject()] as const,
  ['starters', (await loadFactoryModule()).createStarters()] as const,
]

/** Every stage of every plan a project's commands carry, as the engine receives them. */
const stagesOf = (project: Project): Array<readonly [string, PlanStage]> => {
  const found: Array<readonly [string, PlanStage]> = []
  for (const command of diffProject(null, project, true, { sampleRate: RATE })) {
    if (!('plan' in command) || command.plan === undefined) continue
    const plan = command.plan as { readonly stage?: PlanStage; readonly global?: PlanStage; readonly voice?: PlanStage; readonly shared?: PlanStage }
    const name = 'trackId' in command ? `${command.type} ${command.trackId}` : command.type
    for (const [part, stage] of [['stage', plan.stage], ['global', plan.global], ['voice', plan.voice], ['shared', plan.shared]] as const) if (stage !== undefined) found.push([`${name} ${part}`, stage])
  }
  return found
}

describe('the shipped content', () => {
  it('has no node that no sink reads but the Mallet module\'s unwired multiply, in the global stage', async () => {
    let stages = 0
    const found: string[] = []
    for (const [name, project] of await projects()) {
      for (const [where, stage] of stagesOf(project)) {
        stages++
        const flags = stage.dormancy?.flags
        for (const [n, node] of stage.nodes.entries()) if (flags !== undefined && ((flags[n] as number) & NODE_UNHEARD) !== 0) found.push(`${name}: ${where}: ${node.id}`)
      }
    }
    expect(stages).toBeGreaterThan(100)
    expect(found).toEqual(['glass-rain: track/add bells global: n_mallet/flatten', 'glass-rain: track/add drops global: n_mallet/flatten', 'glass-rain: track/add arp global: n_mallet/flatten'])
  })

  it('walks nothing at a note-on: every instrument of every project played, chords and note-ons, as the engine plays them', async () => {
    const left = new Float32Array(BLOCK)
    const right = new Float32Array(BLOCK)
    let tracks = 0
    let walks = 0
    for (const [, project] of await projects()) {
      const engine = new Engine(RATE)
      for (const command of diffProject(null, project)) engine.apply(command)
      // The setup's installs (the master's graph replaced by the project's) work the masks out once, at their first block's end.
      for (let block = 0; block < 3; block++) engine.render(left, right)
      const before = dormancyWalks()
      const instruments = project.tracks.filter((track) => track.kind === 'instrument').map((track) => track.id)
      tracks += instruments.length
      for (let step = 0; step < 6; step++) {
        for (const trackId of instruments) engine.apply({ type: 'track/noteOn', trackId, note: { sourceId: 'dormancy', channel: 0, noteId: `${trackId}-${step}` }, pitch: 48 + 5 * step, velocity: 0.3 + 0.1 * step })
        for (let block = 0; block < 4; block++) engine.render(left, right)
      }
      for (let block = 0; block < 40; block++) engine.render(left, right)
      walks += dormancyWalks() - before
    }
    expect(tracks).toBeGreaterThan(10)
    expect(walks).toBe(0)
  }, 60_000)
})
