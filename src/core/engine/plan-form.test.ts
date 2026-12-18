import { describe, expect, it } from 'vitest'
import { compileGraphPlan } from '../instrument'
import { type Patch, audioSources, createDefaultFxGraph, createDefaultMasterGraph, createDefaultNoteGraph, noteGraphFrom, sendTargets } from '../patch'
import { type InstrumentTrack, type Project, addTrack, createAudioTrack, createEmptyProject, createReturnTrack, defaultVoiceSettings, setTrackSoloed } from '../project'
import { SampleBank } from '../sample'
import { diffProject } from '../sync'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { PatchForm } from './patch-form'

/*
 * The patch form of the structural commands (ADR-0010 rule 1, the I4a plan's decision 1): an engine made to compile compiles it where
 * it applies it; a strict one, as the worklet's, refuses it.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128

const mono: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
  ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>out.in'],
)
const panned: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'pan', type: 'pan', params: { pan: 0.5 } }, { id: 'out', type: 'output' }],
  ['note.pitch>osc.param:pitch', 'note.gate>amp.cv', 'osc.out>amp.in', 'amp.out>pan.in', 'pan.out>out.in'],
)

const addInstrument = (patch: Patch = mono): EngineCommand => ({
  type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(4),
})

/** The plan form of `commands`, as `diffProject` would send it: compiled by the patch form's own compiler. */
const planned = (...commands: EngineCommand[]): EngineCommand[] => {
  const out: EngineCommand[] = []
  const form = new PatchForm(SAMPLE_RATE, new SampleBank(), (command) => out.push(command))
  for (const command of commands) form.apply(command)
  return out
}

/** A note, then `blocks` blocks of the left channel (one block first: a rebuild ends the track's notes at the next block's start). */
const heard = (engine: Engine, blocks: number): Float32Array => {
  const left = new Float32Array(BLOCK)
  const right = new Float32Array(BLOCK)
  engine.render(left, right)
  engine.apply({ type: 'track/audition', trackId: 't', pitch: 60, velocity: 1 })
  const out = new Float32Array(blocks * BLOCK * 2)
  for (let block = 0; block < blocks; block++) {
    engine.render(left, right)
    out.set(left, block * 2 * BLOCK)
    out.set(right, (block * 2 + 1) * BLOCK)
  }
  return out
}

describe('a strict engine', () => {
  it('throws on every structural command in the patch form, a patch-form track/setPatch among them', () => {
    const commands: EngineCommand[] = [
      addInstrument(),
      { type: 'track/add', kind: 'audio', trackId: 'a', fx: createDefaultFxGraph(), clips: [], volume: 1 },
      { type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultFxGraph(), volume: 1 },
      { type: 'track/add', kind: 'group', trackId: 'g', fx: createDefaultFxGraph(), volume: 1 },
      { type: 'track/setPatch', trackId: 't', patch: mono },
      { type: 'track/setFx', trackId: 't', graph: createDefaultFxGraph() },
      { type: 'track/setLayout', trackId: 't', layout: 'mono', graph: createDefaultFxGraph() },
      { type: 'master/setFx', graph: createDefaultMasterGraph() },
    ]
    for (const command of commands) expect(() => new Engine(SAMPLE_RATE, { strict: true }).apply(command), command.type).toThrow(`${command.type}: a graph as a patch`)
  })

  it('throws on a change of voices that rebuilds the instrument without its plan, and takes one that does not', () => {
    const strict = new Engine(SAMPLE_RATE, { strict: true })
    for (const command of planned(addInstrument())) strict.apply(command)
    expect(() => strict.apply({ type: 'track/setVoices', trackId: 't', voices: { ...defaultVoiceSettings(4), mode: 'mono' } })).not.toThrow()
    expect(() => strict.apply({ type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(6) })).toThrow(/needs its plan/)
  })
})

describe('a plan compiled at another sample rate', () => {
  it('is refused where the command is applied, by a strict engine and by one made to compile', () => {
    const project = createEmptyProject()
    for (const strict of [true, false]) {
      const engine = new Engine(48000, { strict })
      const commands = diffProject(null, project, true, { sampleRate: 44100 })
      const first = commands.find((command) => command.type === 'master/setFx')!
      expect(() => engine.apply(first), `strict ${strict}`).toThrow('master/setFx: a plan compiled at 44100 Hz, for an engine at 48000 Hz')
      const add = commands.find((command) => command.type === 'track/add')!
      expect(() => engine.apply(add), `strict ${strict}`).toThrow('track/add: a plan compiled at 44100 Hz, for an engine at 48000 Hz')
      // At its own rate the same project builds.
      for (const command of diffProject(null, project, true, { sampleRate: 48000 })) engine.apply(command)
    }
  })

  it('is refused for a track the engine does not have too, and an instrument whose insert graph comes as a patch is refused as the patch form', () => {
    const engine = new Engine(SAMPLE_RATE, { strict: true })
    const [master] = planned({ type: 'master/setFx', graph: createDefaultMasterGraph() }) as [Extract<EngineCommand, { type: 'master/setFx' }>]
    const plan = master.plan!
    expect(() => engine.apply({ type: 'track/setFx', trackId: 'nope', plan: { ...plan, sampleRate: 44100 } })).toThrow(/compiled at 44100 Hz/)
    const [add] = planned(addInstrument()) as [Extract<EngineCommand, { type: 'track/add'; kind: 'instrument' }>]
    const mixed = { ...add, fxPlan: undefined, fx: createDefaultFxGraph() } as unknown as EngineCommand
    expect(() => engine.apply(mixed)).toThrow('track/add: a graph as a patch')
  })
})

describe('the mix order of a cyclic insert graph', () => {
  // in → a, a ⇄ b, b → out, and in → a Send to the return: the graph runs no node (a cycle), and still sends to the return.
  const cyclic = (): Patch => {
    const graph = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain' }, { id: 'b', type: 'gain' }, { id: 'out', type: 'trackOut' }, { id: 's', type: 'send', trackId: 'ret' }, { id: 'tap', type: 'trackAudio', trackId: 'aud' }],
      ['in.out>a.in', 'a.out>b.in', 'b.out>a.in', 'b.out>out.in', 'in.out>s.in'],
    )
    return graph
  }

  it('has the plan carry the patch’s send targets and audio sources, as the patch form read them', () => {
    const plan = compileGraphPlan(cyclic(), { sampleRate: SAMPLE_RATE }, 1, 2)
    expect(plan.stage.nodes).toEqual([])
    expect(plan.sendTargets).toEqual(sendTargets(cyclic()))
    expect(plan.sendTargets).toEqual(['ret'])
    expect(plan.audioSources).toEqual(audioSources(cyclic()))
    expect(plan.audioSources).toEqual(['aud'])
  })

  it('keeps the return heard when the track that sends to it is soloed, and orders the mix by its sends and sources', () => {
    const heardReturn = (fx: Patch): { readonly audible: boolean; readonly sends: string[]; readonly sources: string[] } => {
      const base = createEmptyProject()
      let project: Project = { ...base, tracks: [{ ...(base.tracks[0] as InstrumentTrack), id: 'synth', fx }] }
      project = addTrack(addTrack(project, { ...createReturnTrack('Return'), id: 'ret' }), { ...createAudioTrack('Audio', project.sceneCount), id: 'aud' })
      project = setTrackSoloed(project, 'synth', true)
      const engine = new Engine(SAMPLE_RATE, { strict: true })
      for (const command of diffProject(null, project, true, { sampleRate: SAMPLE_RATE })) engine.apply(command)
      engine.render(new Float32Array(BLOCK), new Float32Array(BLOCK))
      const tracks = (engine as unknown as { tracks: Map<string, { strip: { audible: boolean }; sendTargets(): string[]; audioSources(): string[] }> }).tracks
      const synth = tracks.get('synth')!
      return { audible: tracks.get('ret')!.strip.audible, sends: synth.sendTargets(), sources: synth.audioSources() }
    }
    expect(heardReturn(cyclic())).toEqual({ audible: true, sends: ['ret'], sources: ['aud'] })
    // Without the Send the soloed track keeps no return heard: the check sees the difference.
    expect(heardReturn(createDefaultFxGraph()).audible).toBe(false)
  })
})

describe('an engine made to compile', () => {
  it('builds the patch form as the plan form, an insert graph again at an instrument’s new width included', () => {
    // A mono instrument made two channels wide by its patch, then by the unison's spread crossing 0: the insert graph follows.
    const lanes = (spread: number) => ({ ...defaultVoiceSettings(4), unison: { lanes: 3, detune: 10, spread, blend: 1 } })
    const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 900 } }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const add = { ...addInstrument(), fx } as EngineCommand
    const edits: EngineCommand[][] = [
      [{ type: 'track/setPatch', trackId: 't', patch: panned }],
      [{ type: 'track/setVoices', trackId: 't', voices: lanes(0) }, { type: 'track/setVoices', trackId: 't', voices: lanes(0.7) }],
    ]
    for (const edit of edits) {
      const live = new Engine(SAMPLE_RATE)
      for (const command of [add, ...edit]) live.apply(command)
      // An engine given the result at once: the insert graph compiled for the instrument's width from the start.
      const built = new Engine(SAMPLE_RATE)
      built.apply(edit[0]!.type === 'track/setPatch' ? { ...add, patch: panned } as EngineCommand : add)
      if (edit[0]!.type === 'track/setVoices') for (const command of edit) built.apply(command)
      const a = heard(live, 12)
      expect(Math.max(...a.map(Math.abs))).toBeGreaterThan(0.05)
      expect(Buffer.from(a.buffer).equals(Buffer.from(heard(built, 12).buffer))).toBe(true)
    }
  })

  it('throws on a patch-form structural command for a track it was not told of, instead of dropping it', () => {
    const engine = new Engine(SAMPLE_RATE)
    expect(() => engine.apply({ type: 'track/setPatch', trackId: 'nope', patch: mono })).toThrow('track/setPatch on nope: no track of that id was added')
    expect(() => engine.apply({ type: 'track/setFx', trackId: 'nope', graph: createDefaultFxGraph() })).toThrow('track/setFx on nope: no track of that id was added')
    expect(() => engine.apply({ type: 'track/setLayout', trackId: 'nope', layout: 'mono', graph: createDefaultFxGraph() })).toThrow('track/setLayout on nope: no track of that id was added')
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: createDefaultFxGraph(), clips: [], volume: 1 })
    expect(() => engine.apply({ type: 'track/setPatch', trackId: 'a', patch: mono })).toThrow('track/setPatch on a: not an instrument track')
  })

  it('does not count a track the engine refused as added', () => {
    const engine = new Engine(48000)
    const [add] = diffProject(null, createEmptyProject(), true, { sampleRate: 44100 }).filter((command) => command.type === 'track/add')
    expect(() => engine.apply(add!)).toThrow(/compiled at 44100 Hz/)
    const trackId = (add as Extract<EngineCommand, { type: 'track/add' }>).trackId
    expect(() => engine.apply({ type: 'track/setFx', trackId, graph: createDefaultFxGraph() })).toThrow(`track/setFx on ${trackId}: no track of that id was added`)
    expect(() => engine.apply({ type: 'track/setLayout', trackId, layout: 'mono', graph: createDefaultFxGraph() })).toThrow('no track of that id was added')
  })

  it('refuses the patch form of a command that needs a patch it was given as a plan', () => {
    const compiling = new Engine(SAMPLE_RATE)
    for (const command of planned(addInstrument())) compiling.apply(command)
    // A rebuild for another count needs the instrument's patch; a new patch of another width needs the insert graph's.
    expect(() => compiling.apply({ type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(6) })).toThrow(/its patch came as a plan/)
    expect(() => compiling.apply({ type: 'track/setPatch', trackId: 't', patch: panned })).toThrow(/send the insert graph's plan too/)
    // One of the same width, and an insert graph given as a patch, it compiles.
    expect(() => compiling.apply({ type: 'track/setPatch', trackId: 't', patch: mono })).not.toThrow()
    expect(() => compiling.apply({ type: 'track/setFx', trackId: 't', graph: createDefaultFxGraph() })).not.toThrow()
  })
})
