import { describe, expect, it } from 'vitest'
import { Engine, type EngineCommand, PatchForm } from '../engine'
import { exampleProjects, loadFactoryModule } from '../examples'
import { type GraphPlan, type InstrumentPlan, instrumentWidth } from '../instrument'
import { type Patch, createSamplerPatch, noteGraphFrom } from '../patch'
import { type InstrumentTrack, type Project, addTrack, createAudioTrack, createEmptyProject, createReturnTrack, defaultVoiceSettings, groupTrack, setGroupBus, setTrackLayout } from '../project'
import { createDemoProject } from '../examples'
import { SampleBank } from '../sample'
import { diffProject } from './diff-project'

/*
 * The plan form of the structural commands (ADR-0010 rule 1, the I4a plan's step 1): `diffProject` given the engine's settings sends
 * each graph's plan in place of its flat patch, sends the insert graph again when the instrument's width changes, and builds what
 * the patch form builds.
 */

const SAMPLE_RATE = 48000
const SETTINGS = { sampleRate: SAMPLE_RATE }
const BLOCK = 128

/** The commands that name a graph (the note graph is no plan: it is no graph of nodes the executor runs). */
const STRUCTURAL = new Set(['track/add', 'track/setPatch', 'track/setFx', 'track/setLayout', 'master/setFx', 'track/setVoices'])

const mono: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
  ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>out.in'],
)
/** `mono` with a *Pan* before its output: two channels. */
const panned: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'pan', type: 'pan', params: { pan: -0.4 } }, { id: 'out', type: 'output' }],
  ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>pan.in', 'pan.out>out.in'],
)
/** An insert graph with state, so a rebuild shows. */
const delayFx: Patch = noteGraphFrom(
  [{ id: 'in', type: 'trackIn' }, { id: 'echo', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 0.5 } }, { id: 'out', type: 'trackOut' }],
  ['in.out>echo.in', 'echo.out>out.in'],
)

const withExtraNode = (patch: Patch, id = 'extra'): Patch => ({ ...patch, nodes: [...patch.nodes, { id, type: 'gain', x: 0, y: 0, params: {} }] })

/** The project every case edits: one instrument track (its graphs replaced by `projectWith`), the default master. */
const BASE = createEmptyProject()

/** One instrument track playing `patch` through `delayFx`, with `voices`. */
const projectWith = (patch: Patch, voices = defaultVoiceSettings(4)): Project => {
  const track = BASE.tracks[0] as InstrumentTrack
  return { ...BASE, tracks: [{ ...track, id: 'synth', patch, fx: delayFx, voices }] }
}

const updateSynth = (project: Project, change: (track: InstrumentTrack) => InstrumentTrack): Project => ({
  ...project,
  tracks: project.tracks.map((track) => (track.id === 'synth' && track.kind === 'instrument' ? change(track) : track)),
})

const engineOf = (commands: readonly EngineCommand[], strict: boolean): Engine => {
  const engine = new Engine(SAMPLE_RATE, { strict })
  for (const command of commands) engine.apply(command)
  return engine
}

/**
 * `blocks` blocks of both channels, a note on `trackId` at the first. One block is rendered before it: a rebuild ends the track's
 * notes at the next block's start (`cancelTrackNotes`), which would end an audition played right after it.
 */
const render = (engine: Engine, blocks: number, trackId = 'synth'): Float32Array => {
  const left = new Float32Array(BLOCK)
  const right = new Float32Array(BLOCK)
  engine.render(left, right)
  engine.apply({ type: 'track/audition', trackId, pitch: 57, velocity: 0.9 })
  const out = new Float32Array(blocks * BLOCK * 2)
  for (let block = 0; block < blocks; block++) {
    engine.render(left, right)
    out.set(left, block * BLOCK * 2)
    out.set(right, block * BLOCK * 2 + BLOCK)
  }
  return out
}

/** Bit for bit: the same bytes (0 and −0 told apart, every NaN by its bits). */
const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))

/** Every structural command of `commands` names its graphs by plans and carries no patch. */
const expectPlanForm = (commands: readonly EngineCommand[]): void => {
  for (const command of commands.filter((each) => STRUCTURAL.has(each.type))) {
    expect(command, command.type).not.toHaveProperty('patch')
    expect(command, command.type).not.toHaveProperty('fx')
    expect(command, command.type).not.toHaveProperty('graph')
  }
}

describe('diffProject given the engine’s settings', () => {
  it('sends no patch in any structural command, through a session of every kind of them', () => {
    let project = createDemoProject()
    project = addTrack(project, { ...createReturnTrack('Return'), id: 'ret' })
    project = addTrack(project, { ...createAudioTrack('Audio', project.sceneCount), id: 'aud' })
    const grouped = groupTrack(project, 'aud')
    project = setGroupBus(grouped.project, grouped.groupId!, true)
    const synth = project.tracks.find((track) => track.kind === 'instrument') as InstrumentTrack
    const steps: Array<[string, (project: Project) => Project]> = [
      ['patch', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === synth.id && t.kind === 'instrument' ? { ...t, patch: withExtraNode(t.patch) } : t)) })],
      ['fx', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === 'ret' ? { ...t, fx: withExtraNode(t.fx) } : t)) })],
      ['layout', (p) => setTrackLayout(setTrackLayout(p, synth.id, 'mono'), 'aud', 'mono')],
      ['bus layout', (p) => ({ ...p, groups: p.groups!.map((group) => (group.bus ? { ...group, bus: { ...group.bus, layout: 'mono' as const } } : group)) })],
      ['master', (p) => ({ ...p, master: { ...p.master, fx: withExtraNode(p.master.fx) } })],
      ['count', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === synth.id && t.kind === 'instrument' ? { ...t, voices: { ...t.voices, count: t.voices.count + 2 } } : t)) })],
      ['glide', (p) => ({ ...p, tracks: p.tracks.map((t) => (t.id === synth.id && t.kind === 'instrument' ? { ...t, voices: { ...t.voices, glide: { ...t.voices.glide, time: 0.2 } } } : t)) })],
    ]
    const sent: EngineCommand[] = diffProject(null, project, true, SETTINGS)
    let before = project
    for (const [, step] of steps) {
      const after = step(before)
      sent.push(...diffProject(before, after, true, SETTINGS))
      before = after
    }
    expectPlanForm(sent)
    const kinds = sent.filter((command) => STRUCTURAL.has(command.type)).map((command) => (command.type === 'track/add' ? `track/add ${command.kind}` : command.type))
    for (const kind of ['track/add instrument', 'track/add audio', 'track/add return', 'track/add group', 'track/setPatch', 'track/setFx', 'track/setLayout', 'master/setFx', 'track/setVoices']) expect(kinds, kind).toContain(kind)
    // A change of voices that rebuilds carries the plan; one that does not carries none.
    const voices = sent.filter((command) => command.type === 'track/setVoices')
    expect(voices.map((command) => command.plan !== undefined)).toEqual([true, false])
    // The same session, in the patch form, sends patches where this sends plans, and the strict engine takes this one whole.
    const strict = engineOf(sent, true)
    expect(render(strict, 4, synth.id).some((value) => value !== 0)).toBe(true)
  })

  it('without them sends the patch form, which a strict engine refuses', () => {
    const commands = diffProject(null, projectWith(mono))
    expect(commands.find((command) => command.type === 'track/add')).toHaveProperty('patch')
    expect(() => engineOf(commands, true)).toThrow(/master\/setFx: a graph as a patch/)
  })

  describe('an instrument whose width changes', () => {
    it('sends its insert graph again at the new width: a mono patch gaining a Pan, and losing it', () => {
      const commands = diffProject(projectWith(mono), projectWith(panned), true, SETTINGS)
      expect(commands.map((command) => command.type)).toEqual(['track/setPatch', 'track/setFx'])
      const [patch, fx] = commands as [Extract<EngineCommand, { type: 'track/setPatch' }>, Extract<EngineCommand, { type: 'track/setFx' }>]
      expect(instrumentWidth(patch.plan as InstrumentPlan)).toBe(2)
      expect((fx.plan as GraphPlan).input).toBe(2)
      const back = diffProject(projectWith(panned), projectWith(mono), true, SETTINGS)
      expect(back.map((command) => command.type)).toEqual(['track/setPatch', 'track/setFx'])
      expect((back[1] as Extract<EngineCommand, { type: 'track/setFx' }>).plan?.input).toBe(1)
    })

    it('sends it again when the unison’s spread crosses 0, the instrument’s plan riding on the voices’ command', () => {
      const lanes = (spread: number) => ({ ...defaultVoiceSettings(4), unison: { lanes: 4, detune: 10, spread, blend: 1 } })
      const commands = diffProject(projectWith(mono, lanes(0)), projectWith(mono, lanes(0.5)), true, SETTINGS)
      expect(commands.map((command) => command.type)).toEqual(['track/setVoices', 'track/setFx'])
      const [voices, fx] = commands as [Extract<EngineCommand, { type: 'track/setVoices' }>, Extract<EngineCommand, { type: 'track/setFx' }>]
      expect(instrumentWidth(voices.plan!)).toBe(2)
      expect(fx.plan?.input).toBe(2)
      // On one side of 0 nothing is built: no plan, no insert graph.
      expect(diffProject(projectWith(mono, lanes(0.5)), projectWith(mono, lanes(0.8)), true, SETTINGS)).toEqual([{ type: 'track/setVoices', trackId: 'synth', voices: lanes(0.8) }])
    })

    it('sends nothing more when the width stays, and one build when the patch and the voices change together', () => {
      expect(diffProject(projectWith(mono), projectWith(withExtraNode(mono)), true, SETTINGS).map((command) => command.type)).toEqual(['track/setPatch'])
      const both = diffProject(projectWith(mono), projectWith(panned, defaultVoiceSettings(6)), true, SETTINGS)
      expect(both.map((command) => command.type)).toEqual(['track/setVoices', 'track/setFx'])
      expect(instrumentWidth((both[0] as Extract<EngineCommand, { type: 'track/setVoices' }>).plan!)).toBe(2)
    })

    it('ends where the patch form ends: the same render after the edit, bit for bit', () => {
      const lanes = (spread: number) => ({ ...defaultVoiceSettings(4), unison: { lanes: 3, detune: 10, spread, blend: 1 } })
      const edits: Array<[Project, Project]> = [
        [projectWith(mono), projectWith(panned)],
        [projectWith(panned), projectWith(mono)],
        [projectWith(mono, lanes(0)), projectWith(mono, lanes(0.6))],
        [projectWith(mono), projectWith(panned, defaultVoiceSettings(6))],
      ]
      edits.forEach(([before, after], index) => {
        const planned = engineOf([...diffProject(null, before, true, SETTINGS), ...diffProject(before, after, true, SETTINGS)], true)
        const patched = engineOf([...diffProject(null, before), ...diffProject(before, after)], false)
        const heard = render(planned, 24)
        expect(heard.some((value) => value !== 0), `edit ${index}`).toBe(true)
        expect(sameBits(heard, render(patched, 24)), `edit ${index}`).toBe(true)
      })
    })
  })

  describe('a value set since the last structural command', () => {
    const knob = (project: Project, gain: number): Project => updateSynth(project, (track) => ({ ...track, patch: { ...track.patch, nodes: track.patch.nodes.map((node) => (node.id === 'amp' ? { ...node, params: { ...node.params, gain } } : node)) } }))

    it('is in the next plan: a knob turned, then a structural edit, and the new graph plays the knob’s value', () => {
      const start = projectWith(mono)
      const turned = knob(start, 0.8)
      const edited = updateSynth(turned, (track) => ({ ...track, patch: withExtraNode(track.patch) }))
      const turn = diffProject(start, turned, true, SETTINGS)
      expect(turn).toEqual([{ type: 'track/setParam', graph: 'patch', trackId: 'synth', nodeId: 'amp', paramId: 'gain', value: 0.8 }])
      const edit = diffProject(turned, edited, true, SETTINGS)
      const plan = (edit[0] as Extract<EngineCommand, { type: 'track/setPatch' }>).plan!
      const amp = [...plan.global.nodes, ...plan.voice.nodes, ...plan.shared.nodes].find((node) => node.id === 'amp')!
      expect(amp.values[0]).toBe(0.8)
      // The engine that took the knob and then the edit plays what an engine built from the edited project plays.
      const live = engineOf([...diffProject(null, start, true, SETTINGS), ...turn, ...edit], true)
      const built = engineOf(diffProject(null, edited, true, SETTINGS), true)
      const heard = render(live, 16)
      expect(Math.max(...heard.map(Math.abs))).toBeGreaterThan(0.1)
      expect(sameBits(heard, render(built, 16))).toBe(true)
    })

    it('a sample set since is in the next plan too', () => {
      const start = projectWith(createSamplerPatch('a'.repeat(64)))
      const sampler = (start.tracks[0] as InstrumentTrack).patch.nodes.find((node) => node.type === 'sampler')!.id
      const swapped = updateSynth(start, (track) => ({ ...track, patch: { ...track.patch, nodes: track.patch.nodes.map((node) => (node.id === sampler ? { ...node, sampleId: 'b'.repeat(64) } : node)) } }))
      expect(diffProject(start, swapped, true, SETTINGS)).toEqual([{ type: 'track/setSample', trackId: 'synth', nodeId: sampler, sampleId: 'b'.repeat(64) }])
      const [patch] = diffProject(swapped, updateSynth(swapped, (track) => ({ ...track, patch: withExtraNode(track.patch) })), true, SETTINGS) as [Extract<EngineCommand, { type: 'track/setPatch' }>]
      const node = [...patch.plan!.global.nodes, ...patch.plan!.voice.nodes, ...patch.plan!.shared.nodes].find((each) => each.id === sampler)!
      expect(node.sampleId).toBe('b'.repeat(64))
    })

    it('is in the plan a change of voices carries too', () => {
      const start = projectWith(mono)
      const turned = knob(start, 0.65)
      const counted = updateSynth(turned, (track) => ({ ...track, voices: defaultVoiceSettings(7) }))
      const [voices] = diffProject(turned, counted, true, SETTINGS) as [Extract<EngineCommand, { type: 'track/setVoices' }>]
      const amp = voices.plan!.voice.nodes.find((node) => node.id === 'amp')!
      expect(amp.values[0]).toBe(0.65)
    })
  })
})

/** The shipped projects: both examples, the demo project and the Starters. */
const shippedProjects = async (): Promise<Array<[string, Project]>> => [
  ...exampleProjects.map((example): [string, Project] => [example.id, example.create()]),
  ['demo', createDemoProject()],
  ['starters', (await loadFactoryModule()).createStarters()],
]

describe('the plan form and the patch form of every shipped project', () => {
  it('compile the same plans: the patch form compiled where it is applied equals what diffProject compiles', async () => {
    for (const [name, project] of await shippedProjects()) {
      const bank = new SampleBank()
      const compiled: EngineCommand[] = []
      const form = new PatchForm(SAMPLE_RATE, bank, (command) => {
        if (command.type === 'sample/setChannels') bank.setChannels(command.sampleId, command.channels)
        compiled.push(command)
      })
      for (const command of diffProject(null, project)) form.apply(command)
      const planned = diffProject(null, project, true, SETTINGS)
      expectPlanForm(planned)
      expect(compiled, name).toEqual(planned)
      expect(structuredClone(planned), name).toEqual(planned)
    }
  })

  it('render the same, bit for bit: a strict engine from the plans and an engine compiling the patches, each scene a second', async () => {
    for (const [name, project] of await shippedProjects()) {
      let heard = 0
      // The scene, and a note on every instrument (the Starters have no clips).
      const play = (scene: number): EngineCommand[] => [
        { type: 'scene/launch', scene },
        ...project.tracks.filter((track) => track.kind === 'instrument').map((track): EngineCommand => ({ type: 'track/audition', trackId: track.id, pitch: 60, velocity: 0.8 })),
      ]
      for (let scene = 0; scene < Math.min(project.sceneCount, 3); scene++) {
        const planned = engineOf([...diffProject(null, project, true, SETTINGS), ...play(scene)], true)
        const patched = engineOf([...diffProject(null, project), ...play(scene)], false)
        const left = [new Float32Array(BLOCK), new Float32Array(BLOCK)]
        const right = [new Float32Array(BLOCK), new Float32Array(BLOCK)]
        for (let block = 0; block < SAMPLE_RATE / BLOCK; block++) {
          planned.render(left[0]!, right[0]!)
          patched.render(left[1]!, right[1]!)
          if (!sameBits(left[0]!, left[1]!) || !sameBits(right[0]!, right[1]!)) expect.fail(`${name}, scene ${scene}: block ${block} differs`)
          for (let i = 0; i < BLOCK; i++) heard = Math.max(heard, Math.abs(left[0]![i]!))
        }
      }
      // Not silence that matches.
      expect(heard, name).toBeGreaterThan(0.01)
    }
  }, 60_000)
})
