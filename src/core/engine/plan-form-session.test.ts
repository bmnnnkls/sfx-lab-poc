import { describe, expect, it, vi } from 'vitest'
import { compileGraphPlan, compileInstrumentPlan } from '../instrument'
import { topologicalOrder } from '../patch'
import { type InstrumentTrack, type Project, addTrack, createAudioTrack, createReturnTrack, groupTrack, setGroupBus, setTrackLayout } from '../project'
import { createDemoProject } from '../examples'
import { diffProject } from '../sync'
import type { EngineCommand } from './commands'
import { Engine } from './engine'

/*
 * The worklet never sorts or plans (ADR-0010 rule 1; the I4a plan's step 1): a strict engine given a session of every structural
 * command in the plan form never calls the compilers. Each is spied on where it is defined, so a call from anywhere counts.
 */

vi.mock('../instrument/plan', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../instrument/plan')>()
  return { ...actual, compileInstrumentPlan: vi.fn(actual.compileInstrumentPlan), compileGraphPlan: vi.fn(actual.compileGraphPlan) }
})
vi.mock('../instrument/stages', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../instrument/stages')>()
  return { ...actual, planStages: vi.fn(actual.planStages) }
})
vi.mock('../patch/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../patch/graph')>()
  return { ...actual, topologicalOrder: vi.fn(actual.topologicalOrder) }
})

const SAMPLE_RATE = 48000
const SETTINGS = { sampleRate: SAMPLE_RATE }

const withExtraNode = <T extends { readonly nodes: readonly unknown[] }>(patch: T): T => ({ ...patch, nodes: [...patch.nodes, { id: 'extra', type: 'gain', x: 0, y: 0, params: {} }] })

const instrumentOf = (project: Project): InstrumentTrack => project.tracks.find((track) => track.kind === 'instrument') as InstrumentTrack

const mapSynth = (project: Project, change: (track: InstrumentTrack) => InstrumentTrack): Project => {
  const id = instrumentOf(project).id
  return { ...project, tracks: project.tracks.map((track) => (track.id === id && track.kind === 'instrument' ? change(track) : track)) }
}

/** Every structural command, in the plan form: the four kinds of track added, then a patch, an insert graph, layouts, the master and the voices. */
const session = (): EngineCommand[] => {
  let project = createDemoProject()
  project = addTrack(project, { ...createReturnTrack('Return'), id: 'ret' })
  project = addTrack(project, { ...createAudioTrack('Audio', project.sceneCount), id: 'aud' })
  const grouped = groupTrack(project, 'aud')
  project = setGroupBus(grouped.project, grouped.groupId!, true)
  const synth = instrumentOf(project).id
  const steps: Array<(project: Project) => Project> = [
    (p) => mapSynth(p, (track) => ({ ...track, patch: withExtraNode(track.patch) })),
    (p) => mapSynth(p, (track) => ({ ...track, fx: withExtraNode(track.fx) })),
    (p) => ({ ...p, tracks: p.tracks.map((track) => (track.id === 'ret' ? { ...track, fx: withExtraNode(track.fx) } : track)) }),
    (p) => setTrackLayout(setTrackLayout(setTrackLayout(p, synth, 'mono'), 'aud', 'mono'), 'ret', 'mono'),
    (p) => ({ ...p, groups: p.groups!.map((group) => (group.bus ? { ...group, bus: { ...group.bus, layout: 'mono' as const, fx: withExtraNode(group.bus.fx) } } : group)) }),
    (p) => ({ ...p, master: { ...p.master, fx: withExtraNode(p.master.fx) } }),
    (p) => mapSynth(p, (track) => ({ ...track, voices: { ...track.voices, count: track.voices.count + 3 } })),
    (p) => mapSynth(p, (track) => ({ ...track, voices: { ...track.voices, unison: { lanes: 3, detune: 12, spread: 0.6, blend: 1 } } })),
    (p) => mapSynth(p, (track) => ({ ...track, voices: { ...track.voices, unison: { ...track.voices.unison, spread: 0 } } })),
  ]
  const commands = diffProject(null, project, true, SETTINGS)
  for (const step of steps) {
    const next = step(project)
    commands.push(...diffProject(project, next, true, SETTINGS))
    project = next
  }
  return commands
}

describe('a strict engine through a session of every structural command in the plan form', () => {
  it('never compiles, sorts or plans stages', async () => {
    const { planStages } = await import('../instrument/stages')
    const spies = [compileInstrumentPlan, compileGraphPlan, planStages, topologicalOrder].map((fn) => vi.mocked(fn))
    const commands = session()
    // The spies see the builder compile (they are live), and the engine's own default master in its constructor.
    expect(vi.mocked(compileInstrumentPlan).mock.calls.length).toBeGreaterThan(5)
    const engine = new Engine(SAMPLE_RATE, { strict: true })
    for (const spy of spies) spy.mockClear()
    const types = new Set<string>()
    const left = new Float32Array(128)
    const right = new Float32Array(128)
    engine.apply({ type: 'scene/launch', scene: 0 })
    for (const command of commands) {
      engine.apply(command)
      types.add(command.type === 'track/add' ? `track/add ${command.kind}` : command.type === 'track/setVoices' && command.plan ? 'track/setVoices with a plan' : command.type)
      engine.render(left, right)
    }
    for (let block = 0; block < 40; block++) engine.render(left, right)
    for (const kind of ['track/add instrument', 'track/add audio', 'track/add return', 'track/add group', 'track/setPatch', 'track/setFx', 'track/setLayout', 'master/setFx', 'track/setVoices with a plan']) expect(types, kind).toContain(kind)
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0, 0])
    // The spies count: the same session in the patch form, on an engine made to compile, calls them.
    const compiling = new Engine(SAMPLE_RATE)
    for (const command of diffProject(null, createDemoProject())) compiling.apply(command)
    expect(spies.every((spy) => spy.mock.calls.length > 0)).toBe(true)
  })
})
