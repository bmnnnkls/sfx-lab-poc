import { afterEach, describe, expect, it } from 'vitest'
import { OVERSAMPLED_TYPE, created, registerOversampled } from '../../../tests/harness/oversampled-node'
import type { DspNode } from '../dsp'
import type { Instrument } from '../instrument'
import { type Patch, noteGraphFrom } from '../patch'
import { type InstrumentTrack, type Project, addTrack, createClip, createEmptyProject, createNote, createTrack, setClipAt, setProjectQuality } from '../project'
import { diffProject } from '../sync'
import { Bounce, renderProject } from './bounce'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import type { TrackRuntime } from './track-runtime'

/*
 * The quality setting from the project to the engine (I5 step 4, ADR-0011 rule 3): which graphs `diffProject` sends again when it
 * changes, what the install rebuilds and keeps, and the bounce's override. A test node declares `oversampling`; the sound source is a
 * noise, which declares none (the oscillator declares 1 since I5 step 5, so it would be rebuilt beside the test node). One test plays a
 * shipped oscillator alone, with no test node.
 */

const RATE = 48000
const BLOCK = 128

let unregister: (() => void) | undefined
afterEach(() => {
  unregister?.()
  unregister = undefined
})

/** A noise through the test node, an enveloped gain and a shared delay into the Output. */
const withNode = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'src', type: 'noise' },
      { id: 'os', type: OVERSAMPLED_TYPE },
      { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.2, sustain: 0.8, release: 0.1 } },
      { id: 'amp', type: 'gain', params: { gain: 0.3 } },
      { id: 'room', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 0.4 } },
      { id: 'out', type: 'output' },
    ],
    ['note.gate>env.gate', 'src.out>os.in', 'os.out>amp.in', 'env.out>amp.cv', 'amp.out>room.in', 'room.out>out.in'],
  )

const without = (): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'src', type: 'noise' }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
    ['src.out>amp.in', 'amp.out>out.in'],
  )

const fxWithNode = (): Patch =>
  noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'os', type: OVERSAMPLED_TYPE }, { id: 'out', type: 'trackOut' }], ['in.out>os.in', 'os.out>out.in'])

const projectOf = (...tracks: InstrumentTrack[]): Project => tracks.reduce(addTrack, { ...createEmptyProject(), tracks: [] })

const plan = (previous: Project | null, next: Project, quality?: 'draft' | 'normal' | 'high'): EngineCommand[] =>
  diffProject(previous, next, true, { sampleRate: RATE, ...(quality && { quality }) })

const typesOf = (commands: readonly EngineCommand[]): string[] => commands.map((command) => ('trackId' in command ? `${command.type}:${command.trackId}` : command.type))

describe('which graphs a change of quality sends again', () => {
  it('a plan for the graph that holds a node declaring oversampling, and for no other', () => {
    unregister = registerOversampled(1)
    const a = createTrack('A', 1, withNode())
    const b = createTrack('B', 1, without())
    const c = { ...createTrack('C', 1, without()), fx: fxWithNode() }
    const normal = projectOf(a, b, c)
    const high = setProjectQuality(normal, 'high')
    expect(typesOf(plan(normal, high))).toEqual([`track/setPatch:${a.id}`, `track/setFx:${c.id}`])
    // Back again, and to draft, the same two; the same quality sends nothing.
    expect(typesOf(plan(high, normal))).toEqual([`track/setPatch:${a.id}`, `track/setFx:${c.id}`])
    expect(typesOf(plan(normal, setProjectQuality(normal, 'draft')))).toEqual([`track/setPatch:${a.id}`, `track/setFx:${c.id}`])
    expect(plan(high, high)).toEqual([])
  })

  it('the master\'s graph and a project of no such node send nothing', () => {
    unregister = registerOversampled(1)
    const plain = projectOf(createTrack('B', 1, without()))
    expect(plan(plain, setProjectQuality(plain, 'high'))).toEqual([])
    const master = { ...plain, master: { ...plain.master, fx: fxWithNode() } }
    expect(typesOf(plan(master, setProjectQuality(master, 'high')))).toEqual(['master/setFx'])
  })

  it('the plans carry the new quality in the setups of the node, and normal in the others', () => {
    unregister = registerOversampled(1)
    const a = createTrack('A', 1, withNode())
    const normal = projectOf(a)
    const [command] = plan(normal, setProjectQuality(normal, 'high'))
    if (command?.type !== 'track/setPatch' || !command.plan) throw new Error('no plan')
    const nodes = [...command.plan.global.nodes, ...command.plan.shared.nodes, ...command.plan.voice.nodes]
    const qualities = (id: string) => new Set(nodes.find((node) => node.id === id)?.setups.map((setup) => setup.quality))
    expect(qualities('os')).toEqual(new Set(['high']))
    for (const id of ['src', 'env', 'amp', 'room']) expect(qualities(id), id).toEqual(new Set(['normal']))
  })

  it('the settings\' override wins: a project\'s change under it sends nothing, the override against the project\'s own sends the plans', () => {
    unregister = registerOversampled(1)
    const a = createTrack('A', 1, withNode())
    const normal = projectOf(a)
    expect(plan(normal, setProjectQuality(normal, 'draft'), 'high')).toEqual([])
    const added = plan(null, normal, 'high').find((command) => command.type === 'track/add' && command.kind === 'instrument')
    if (added?.type !== 'track/add' || added.kind !== 'instrument' || !added.plan) throw new Error('no plan')
    expect(added.plan.voice.nodes.find((node) => node.id === 'os')?.setups[0]?.quality).toBe('high')
  })
})

const instrumentOf = (engine: Engine, trackId: string): Instrument => (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get(trackId)!.effectivePatch() as Instrument

const instrumentRuns = (instrument: Instrument): Map<string, DspNode[]> => {
  const { global, shared, copies } = instrument.running()
  const found = new Map<string, DspNode[]>()
  for (const stage of [global, shared, ...copies.flat()]) for (const node of stage.nodes) found.set(node.id, [...(found.get(node.id) ?? []), ...node.runs])
  return found
}

const render = (engine: Engine, blocks: number): Float32Array => {
  const out = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    const left = new Float32Array(BLOCK)
    engine.render(left, new Float32Array(BLOCK))
    out.set(left, b * BLOCK)
  }
  return out
}

const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))

describe('the install after a change of quality', () => {
  it('rebuilds the node that reads it and keeps the delay beside it with its tail; a held note sounds on under the dip', () => {
    unregister = registerOversampled(1)
    const a = createTrack('A', 1, withNode())
    const normal = projectOf(a)
    const high = setProjectQuality(normal, 'high')
    const twins = [0, 1].map(() => {
      const engine = new Engine(RATE)
      for (const command of plan(null, normal)) engine.apply(command)
      engine.apply({ type: 'track/noteOn', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' }, pitch: 57, velocity: 0.9 })
      render(engine, 60)
      return engine
    }) as [Engine, Engine]
    const [edited, twin] = twins
    const beforeRuns = instrumentRuns(instrumentOf(edited, a.id))
    const createdBefore = created.length
    expect(created.every((entry) => entry.quality === 'normal' && entry.factor === 1)).toBe(true)

    for (const command of plan(normal, high)) edited.apply(command)
    const tail = render(edited, 200)
    const unedited = render(twin, 200)

    // The node was built again, at high, a declared 1 now running at 2; the delay and the noise are the instances they were.
    const rebuilt = created.slice(createdBefore)
    expect(rebuilt.length).toBeGreaterThan(0)
    expect(rebuilt.every((entry) => entry.quality === 'high' && entry.factor === 2)).toBe(true)
    const afterRuns = instrumentRuns(instrumentOf(edited, a.id))
    expect(afterRuns.get('os')![0]).not.toBe(beforeRuns.get('os')![0])
    for (const id of ['room', 'src', 'env', 'amp']) {
      expect(afterRuns.get(id)).toHaveLength(beforeRuns.get(id)!.length)
      afterRuns.get(id)!.forEach((node, k) => expect(node, `${id} ${k}`).toBe(beforeRuns.get(id)![k]))
    }
    // Held: the note is still held, and sounds after the dip. A held note's peak over the last 50 blocks is 0.12 with this patch
    // (0.26 with the sine it had before I5 step 5); a released note leaves only the delay's tail, released 0.1 s before that window.
    expect(instrumentOf(edited, a.id).voiceNotes()).toHaveLength(1)
    expect(Math.max(...tail.subarray(tail.length - 50 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
    // The dip is there: somewhere in the first 20 ms the output is under the unedited one's.
    expect(tail.subarray(0, 2 * 240 + BLOCK).some((value, i) => Math.abs(value) < Math.abs(unedited[i] as number) - 1e-6)).toBe(true)
  })

  it('a shipped oscillator (it declares 1) gets `high` in its setup and is rebuilt; the envelope, the gain and the delay are kept', () => {
    const patch = noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator', params: { waveform: 1 } },
        { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.2, sustain: 0.8, release: 0.1 } },
        { id: 'amp', type: 'gain', params: { gain: 0.3 } },
        { id: 'room', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 0.4 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>room.in', 'room.out>out.in'],
    )
    const a = createTrack('A', 1, patch)
    const normal = projectOf(a)
    const high = setProjectQuality(normal, 'high')
    const commands = plan(normal, high)
    const [command] = commands
    expect(typesOf(commands)).toEqual([`track/setPatch:${a.id}`])
    if (command?.type !== 'track/setPatch' || !command.plan) throw new Error('no plan')
    const nodes = [...command.plan.global.nodes, ...command.plan.shared.nodes, ...command.plan.voice.nodes]
    const qualities = (id: string) => new Set(nodes.find((node) => node.id === id)?.setups.map((setup) => setup.quality))
    expect(qualities('osc')).toEqual(new Set(['high']))
    for (const id of ['env', 'amp', 'room']) expect(qualities(id), id).toEqual(new Set(['normal']))

    const engine = new Engine(RATE)
    for (const next of plan(null, normal)) engine.apply(next)
    engine.apply({ type: 'track/noteOn', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' }, pitch: 57, velocity: 0.9 })
    render(engine, 40)
    const beforeRuns = instrumentRuns(instrumentOf(engine, a.id))
    for (const next of commands) engine.apply(next)
    const tail = render(engine, 100)
    const afterRuns = instrumentRuns(instrumentOf(engine, a.id))
    expect(afterRuns.get('osc')!.length).toBeGreaterThan(0)
    afterRuns.get('osc')!.forEach((node, k) => expect(node, `osc ${k}`).not.toBe(beforeRuns.get('osc')![k]))
    for (const id of ['room', 'env', 'amp']) {
      expect(afterRuns.get(id)).toHaveLength(beforeRuns.get(id)!.length)
      afterRuns.get(id)!.forEach((node, k) => expect(node, `${id} ${k}`).toBe(beforeRuns.get(id)![k]))
    }
    // The held note sounds on through the rebuilt oscillator.
    expect(instrumentOf(engine, a.id).voiceNotes()).toHaveLength(1)
    expect(Math.max(...tail.subarray(tail.length - 50 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
  })

  it('keeps the delay\'s tail: with the note released and the delay ringing, the output is the unedited render bit for bit once the dip is over', () => {
    unregister = registerOversampled(1)
    const ringing = (): Patch => ({ ...withNode(), nodes: withNode().nodes.map((node) => (node.id === 'room' ? { ...node, params: { time: 0.05, feedback: 0.9, mix: 0.6 } } : node)) })
    const a = createTrack('A', 1, ringing())
    const normal = projectOf(a)
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      for (const command of plan(null, normal)) engine.apply(command)
      engine.apply({ type: 'track/noteOn', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' }, pitch: 57, velocity: 0.9 })
      render(engine, 40)
      engine.apply({ type: 'track/noteOff', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' } })
      render(engine, 80)
      return engine
    }) as [Engine, Engine]
    const room = instrumentRuns(instrumentOf(edited, a.id)).get('room')
    expect(room).toHaveLength(1)
    for (const command of plan(normal, setProjectQuality(normal, 'high'))) edited.apply(command)
    const tail = render(edited, 200)
    const unedited = render(twin, 200)
    expect(instrumentRuns(instrumentOf(edited, a.id)).get('room')![0]).toBe(room![0])
    let last = -1
    tail.forEach((value, i) => {
      if (value !== unedited[i]) last = i
    })
    // One dip of the output (10 ms and at most a block more), then the tail's samples go on as they would have.
    expect(last).toBeGreaterThanOrEqual(0)
    expect(last).toBeLessThan(2 * 240 + BLOCK)
    expect(sameBits(tail.subarray(last + 1), unedited.subarray(last + 1))).toBe(true)
    expect(Math.max(...tail.subarray(last + 1).map(Math.abs))).toBeGreaterThan(1e-3)
  })

  it('an insert graph: one track/setFx, the node rebuilt, the delay the same instance, its tail bit for bit after the dip', () => {
    unregister = registerOversampled(1)
    const fx = (): Patch =>
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'os', type: OVERSAMPLED_TYPE }, { id: 'room', type: 'delay', params: { time: 0.05, feedback: 0.9, mix: 0.6 } }, { id: 'out', type: 'trackOut' }],
        ['in.out>os.in', 'os.out>room.in', 'room.out>out.in'],
      )
    // An envelope that ends the voice with the note, so nothing but the delay's tail is left to hear.
    const voice = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'src', type: 'noise' }, { id: 'env', type: 'envelope', params: { attack: 0.01, decay: 0.2, sustain: 0.8, release: 0.05 } }, { id: 'amp', type: 'gain', params: { gain: 0.3 } }, { id: 'out', type: 'output' }],
      ['note.gate>env.gate', 'src.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const a = { ...createTrack('A', 1, voice), fx: fx() }
    const normal = projectOf(a)
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      for (const command of plan(null, normal)) engine.apply(command)
      engine.apply({ type: 'track/noteOn', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' }, pitch: 57, velocity: 0.9 })
      render(engine, 40)
      engine.apply({ type: 'track/noteOff', trackId: a.id, note: { sourceId: 'keys', channel: 0, noteId: 'n' } })
      render(engine, 80)
      return engine
    }) as [Engine, Engine]
    const runs = (engine: Engine): Map<string, readonly DspNode[]> => {
      const graph = (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get(a.id) as unknown as { fx: { running: { running(): { stage: { nodes: ReadonlyArray<{ id: string; runs: readonly DspNode[] }> } } } } }
      return new Map(graph.fx.running.running().stage.nodes.map((node) => [node.id, node.runs]))
    }
    const before = runs(edited)
    const createdBefore = created.length
    const commands = plan(normal, setProjectQuality(normal, 'high'))
    expect(typesOf(commands)).toEqual([`track/setFx:${a.id}`])
    for (const command of commands) edited.apply(command)
    const tail = render(edited, 200)
    const unedited = render(twin, 200)
    expect(created.slice(createdBefore).map((entry) => [entry.quality, entry.factor])).toEqual([['high', 2]])
    const after = runs(edited)
    expect(after.get('os')![0]).not.toBe(before.get('os')![0])
    expect(after.get('room')![0]).toBe(before.get('room')![0])
    let last = -1
    tail.forEach((value, i) => {
      if (value !== unedited[i]) last = i
    })
    expect(last).toBeGreaterThanOrEqual(0)
    expect(last).toBeLessThan(2 * 240 + BLOCK)
    expect(sameBits(tail.subarray(last + 1), unedited.subarray(last + 1))).toBe(true)
    expect(Math.max(...tail.subarray(last + 1).map(Math.abs))).toBeGreaterThan(1e-3)
  })

  it('keeps every node when no node of the graph reads the quality', () => {
    unregister = registerOversampled(1)
    const b = createTrack('B', 1, noteGraphFrom([...without().nodes, { id: 'room', type: 'delay', x: 0, y: 0, params: {} }], [...without().connections.map((wire) => `${wire.from.node}.${wire.from.port}>${wire.to.node}.${wire.to.port}`)]))
    const normal = projectOf(b)
    const engine = new Engine(RATE)
    for (const command of plan(null, normal)) engine.apply(command)
    const before = instrumentOf(engine, b.id)
    const commands = plan(normal, setProjectQuality(normal, 'high'))
    expect(commands).toEqual([])
    expect(instrumentOf(engine, b.id)).toBe(before)
  })
})

describe('the bounce', () => {
  const clipProject = (): { project: Project; trackId: string; clipId: string } => {
    const track = createTrack('A', 4, withNode())
    const clip = createClip('clip', 4, [createNote(69, 0, 2, 1)])
    return { project: setClipAt(addTrack({ ...createEmptyProject(), tracks: [] }, track), track.id, 0, clip), trackId: track.id, clipId: clip.id }
  }
  const scope = (trackId: string, clipId: string) => ({ kind: 'clip' as const, trackId, clipId })
  const factors = (): number[] => [...new Set(created.map((entry) => entry.factor))]

  it('builds the node at 2x under quality high from a project stored at normal, and at the project\'s own with no option', () => {
    unregister = registerOversampled(1)
    const { project, trackId, clipId } = clipProject()
    renderProject(project, [], { scope: scope(trackId, clipId), maxTail: 0 })
    expect(factors()).toEqual([1])
    created.length = 0
    renderProject(project, [], { scope: scope(trackId, clipId), maxTail: 0, quality: 'high' })
    expect(factors()).toEqual([2])
    expect(new Set(created.map((entry) => entry.quality))).toEqual(new Set(['high']))
    // The project's own `draft` is played when no option is given, and the option beats it.
    created.length = 0
    renderProject(setProjectQuality(project, 'draft'), [], { scope: scope(trackId, clipId), maxTail: 0 })
    expect(new Set(created.map((entry) => entry.quality))).toEqual(new Set(['draft']))
    created.length = 0
    renderProject(setProjectQuality(project, 'draft'), [], { scope: scope(trackId, clipId), maxTail: 0, quality: 'high' })
    expect(new Set(created.map((entry) => entry.quality))).toEqual(new Set(['high']))
  })

  it('a bounce is a Bounce: the option reaches the engine it builds', () => {
    unregister = registerOversampled(2)
    const { project, trackId, clipId } = clipProject()
    new Bounce(project, [], { scope: scope(trackId, clipId), quality: 'high' })
    expect(factors()).toEqual([4])
  })
})
