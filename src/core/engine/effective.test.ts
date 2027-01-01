import { describe, expect, it } from 'vitest'
import { effectiveKeyOf } from '../control'
import { type Patch, createDefaultFxGraph, createDefaultNoteGraph, effectiveParamKey, flattenPatch, groupIntoModule, noteGraphFrom } from '../patch'
import { Engine } from './engine'
import type { EffectiveStatus } from './effective-report'
import { defaultVoiceSettings } from '../project'

/*
 * What `engine/watchParams` reports (the plan's Telemetry; ADR-0004 "Voices and visibility"): nothing while nothing is watched, then
 * the effective value of every parameter of the owner's graphs that a wire moves, under keys sent once per revision.
 */

const RATE = 48000
const BLOCK = 128

const render = (engine: Engine, blocks = 1): void => {
  for (let i = 0; i < blocks; i++) engine.render(new Float32Array(BLOCK), new Float32Array(BLOCK))
}

/** A copy of the engine's report: the record the engine hands out is the same object every time. */
const snapshot = (engine: Engine): { owner: string; revision: number; keys: readonly string[] | undefined; values: number[] } | undefined => {
  const report: EffectiveStatus | undefined = engine.effective()
  return report && { owner: report.owner, revision: report.revision, keys: report.keys, values: [...report.values] }
}

/** The wire from `from` into `to` as a route at `depth`. */
const routed = (patch: Patch, from: string, to: string, depth: number): Patch => ({
  ...patch,
  connections: patch.connections.map((wire) =>
    `${wire.from.node}.${wire.from.port}` === from && `${wire.to.node}.${wire.to.port}` === to ? { ...wire, role: 'route' as const, depth } : wire,
  ),
})

/**
 * A voice's note frequency bound to a voice Add's `b` (no audio of its own, shown on a *Display* so it is heard: a node no sink reads does
 * not run, ADR-0008 rule 7), a tone at the oscillator's own pitch to the output (a bound pitch would be a reported parameter too), a
 * control routed into a shared Gain.
 */
const instrumentPatch = (): Patch =>
  routed(
    noteGraphFrom(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.01, sustain: 1, release: 0.02 } },
        { id: 'amp', type: 'gain' },
        { id: 'probe', type: 'add' },
        { id: 'k', type: 'control', params: { value: 0.25, min: 0, max: 1 } },
        { id: 'd', type: 'delay' },
        { id: 'g', type: 'gain' },
        { id: 'show', type: 'display' },
        { id: 'out', type: 'output' },
      ],
      ['note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>d.in', 'd.out>g.in', 'g.out>out.in', 'note.gate>probe.a', 'note.frequency>probe.param:b', 'k.out>g.param:gain', 'probe.out>show.in'],
    ),
    'k.out',
    'g.param:gain',
    0.5,
  )

/** An insert graph with a control routed into its gain. */
const fxPatch = (value: number): Patch =>
  routed(
    noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value, min: 0, max: 1 } }, { id: 'fg', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>fg.in', 'fg.out>out.in', 'k.out>fg.param:gain'],
    ),
    'k.out',
    'fg.param:gain',
    0.5,
  )

const addTrack = (engine: Engine, trackId = 't', patch = instrumentPatch(), fx = fxPatch(0.5), voices = 3): void =>
  engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 1, voices: defaultVoiceSettings(voices) })

const noteOn = (engine: Engine, id: string, pitch: number, trackId = 't'): void =>
  engine.apply({ type: 'track/noteOn', trackId, note: { sourceId: 'test', channel: 0, noteId: id }, pitch, velocity: 1 })

const hz = (pitch: number): number => Math.fround(440 * 2 ** ((pitch - 69) / 12))

const setup = (): Engine => {
  const engine = new Engine(RATE)
  addTrack(engine)
  return engine
}

describe('telemetry in the engine status', () => {
  it('carries nothing while nothing is watched, before and after a watch', () => {
    const engine = setup()
    render(engine, 4)
    expect(engine.effective()).toBeUndefined()
    expect('effective' in engine.status()).toBe(false)
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    expect('effective' in engine.status()).toBe(true)
    engine.apply({ type: 'engine/watchParams', owner: null })
    render(engine)
    expect(engine.effective()).toBeUndefined()
    expect('effective' in engine.status()).toBe(false)
  })

  it('reports the owner\'s routed and bound parameters, the patch\'s then the insert graph\'s, as the engine holds them', () => {
    const engine = setup()
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    noteOn(engine, 'a', 69)
    render(engine, 4)
    const report = snapshot(engine)!
    expect(report.owner).toBe('t')
    expect(report.keys).toEqual([effectiveParamKey('patch', 'g', 'gain'), effectiveParamKey('patch', 'probe', 'b'), effectiveParamKey('fx', 'fg', 'gain')])
    // A control at 0.25 (range 0 to 1) routed at half depth into a gain on its 0..2 knob, whose stored value is 1: the knob's position
    // 0.5 plus 0.5 × 0.25, back on the scale. The insert graph's control is at 0.5.
    const [gain, probe, fxGain] = report.values as [number, number, number]
    expect(gain).toBeCloseTo(2 * (0.5 + 0.5 * 0.25), 6)
    expect(probe).toBe(hz(69))
    expect(fxGain).toBeCloseTo(2 * (0.5 + 0.5 * 0.5), 6)
  })

  it('while the insert sleeps (its input silent: ADR-0008 rule 9), its watched value stands still as a knob that drives it turns, and follows again once a note wakes it: a stated limit', () => {
    const engine = setup()
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    const set = (value: number) => engine.apply({ type: 'track/setParam', trackId: 't', graph: 'fx', nodeId: 'k', paramId: 'value', value })
    const gain = (): number => snapshot(engine)!.values[2] as number
    // No note: the insert's gain has no tail and sleeps from its second block.
    render(engine, 10)
    const asleep = gain()
    set(0.8)
    render(engine, 10)
    expect(gain()).toBe(asleep)
    // A note wakes it: the value the formula gives for the knob as it stands now.
    noteOn(engine, 'a', 69)
    render(engine, 6)
    expect(gain()).toBeCloseTo(2 * (0.5 + 0.5 * 0.8), 6)
  })

  it('follows a moving source from block to block, to the value the formula gives once a set has ramped', () => {
    const engine = setup()
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    const set = (value: number) => engine.apply({ type: 'track/setParam', trackId: 't', graph: 'fx', nodeId: 'k', paramId: 'value', value })
    const gain = (): number => snapshot(engine)!.values[2] as number
    // A note sounds: an insert whose input is silent sleeps (ADR-0008 rule 9), and what a sleeping node's parameters were last worked
    // out at stands still, as an unheard node's does.
    noteOn(engine, 'a', 69)
    set(0.2)
    render(engine, 6) // the set ramps over 10 ms: 480 frames
    expect(gain()).toBeCloseTo(2 * (0.5 + 0.5 * 0.2), 6)
    set(0.8)
    render(engine)
    const midway = gain()
    expect(midway).toBeGreaterThan(2 * (0.5 + 0.5 * 0.2))
    expect(midway).toBeLessThan(2 * (0.5 + 0.5 * 0.8))
    render(engine, 6)
    expect(gain()).toBeCloseTo(2 * (0.5 + 0.5 * 0.8), 6)
  })

  it('sends the keys once, and changes their revision only when the watched owner or one of its graphs changes', () => {
    const engine = new Engine(RATE)
    const fx = fxPatch(0.5)
    const routeId = fx.connections.find((wire) => wire.role === 'route')!.id
    addTrack(engine, 't', instrumentPatch(), fx)
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    // A note sounds, so the insert graph is awake and its parameters follow their sources (a sleeping node's stand still).
    noteOn(engine, 'a', 69)
    render(engine)
    const first = snapshot(engine)!
    expect(first.keys).toBeDefined()
    for (let i = 0; i < 5; i++) {
      render(engine, 3)
      const again = snapshot(engine)!
      expect(again.keys).toBeUndefined()
      expect(again.revision).toBe(first.revision)
    }
    // A knob turn or a depth is not a change of the graph: the value moves (the insert gain: 2 × (0.5 + depth × control)), the revision doesn't.
    const fxGain = (): number => snapshot(engine)!.values[2] as number
    expect(first.values[2]).toBeCloseTo(2 * (0.5 + 0.5 * 0.5), 6)
    engine.apply({ type: 'track/setRouteDepth', graph: 'fx', trackId: 't', wireId: routeId, depth: 0.2 })
    render(engine, 6)
    expect(fxGain()).toBeCloseTo(2 * (0.5 + 0.2 * 0.5), 6)
    engine.apply({ type: 'track/setParam', trackId: 't', graph: 'fx', nodeId: 'k', paramId: 'value', value: 0.9 })
    render(engine, 6)
    expect(fxGain()).toBeCloseTo(2 * (0.5 + 0.2 * 0.9), 6)
    expect(snapshot(engine)).toMatchObject({ revision: first.revision, keys: undefined })
    // A rebuild of the insert graph, of the patch, of the voices: each is a new revision with its keys, once.
    let revision = first.revision
    for (const command of [
      { type: 'track/setFx', trackId: 't', graph: fxPatch(0.1) },
      { type: 'track/setPatch', trackId: 't', patch: instrumentPatch() },
      { type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(5) },
    ] as const) {
      engine.apply(command)
      // A rebuild on a heard path is installed after the graph's output ducks: 5 ms, then the block edge after (ADR-0010 rule 3). A
      // change of the count changes nothing heard (I4a step 4: no duck), so it is installed inside its command.
      if (command.type !== 'track/setVoices') {
        render(engine, 2)
        expect(snapshot(engine)!.revision, command.type).toBe(revision)
      }
      render(engine)
      const changed = snapshot(engine)!
      expect(changed.revision, command.type).toBe(revision + 1)
      expect(changed.keys, command.type).toHaveLength(3)
      revision = changed.revision
      render(engine)
      expect(snapshot(engine), command.type).toMatchObject({ revision, keys: undefined })
    }
    // Another owner, and this one again after nothing was watched.
    engine.apply({ type: 'engine/watchParams', owner: 'master' })
    render(engine)
    expect(snapshot(engine)).toMatchObject({ owner: 'master', revision: revision + 1, keys: [] })
    engine.apply({ type: 'engine/watchParams', owner: null })
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    expect(snapshot(engine)).toMatchObject({ owner: 't', revision: revision + 2 })
    expect(snapshot(engine)!.keys).toBeUndefined()
  })

  it('shows a voice parameter of the newest voice over a chord, a steal and a release, and NaN while none sounds', () => {
    const engine = new Engine(RATE)
    addTrack(engine, 't', instrumentPatch(), fxPatch(0.5), 3)
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    const probe = (): number => (snapshot(engine)!.values as number[])[1] as number
    render(engine, 2)
    expect(probe()).toBeNaN()
    noteOn(engine, 'a', 60)
    render(engine, 2)
    expect(probe()).toBe(hz(60))
    noteOn(engine, 'b', 64)
    render(engine, 2)
    expect(probe()).toBe(hz(64))
    noteOn(engine, 'c', 67)
    render(engine, 2)
    expect(probe()).toBe(hz(67))
    noteOn(engine, 'd', 72)
    render(engine, 2)
    expect(probe()).toBe(hz(72))
    for (const id of ['d', 'c', 'b', 'a']) engine.apply({ type: 'track/noteOff', trackId: 't', note: { sourceId: 'test', channel: 0, noteId: id } })
    render(engine, 600)
    expect(probe()).toBeNaN()
  })

  it('reports an insert graph owner: the master, a return track, an audio track; and nothing for an owner that is gone', () => {
    const engine = new Engine(RATE)
    addTrack(engine)
    engine.apply({ type: 'master/setFx', graph: fxPatch(0.5) })
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: fxPatch(0.5), volume: 1 })
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: fxPatch(0.5), clips: [], volume: 1 })
    for (const owner of ['master', 'r', 'a']) {
      engine.apply({ type: 'engine/watchParams', owner })
      render(engine, 2)
      const report = snapshot(engine)!
      expect(report.owner).toBe(owner)
      expect(report.keys).toEqual([effectiveParamKey('fx', 'fg', 'gain')])
      expect(report.values[0]).toBeGreaterThan(0)
    }
    engine.apply({ type: 'engine/watchParams', owner: 'gone' })
    render(engine)
    expect(engine.effective()).toBeUndefined()
    engine.apply({ type: 'engine/watchParams', owner: 'r' })
    engine.apply({ type: 'track/remove', trackId: 'r' })
    render(engine)
    expect('effective' in engine.status()).toBe(false)
  })

  it('reports a group bus\'s insert graph under the group\'s id', () => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'group', trackId: 'bus', fx: fxPatch(0.5), volume: 1 })
    engine.apply({ type: 'engine/watchParams', owner: 'bus' })
    render(engine, 2)
    expect(snapshot(engine)).toMatchObject({ owner: 'bus', keys: [effectiveParamKey('fx', 'fg', 'gain')] })
    expect(snapshot(engine)!.values[0]).toBeCloseTo(2 * (0.5 + 0.5 * 0.5), 6)
  })

  it('keys a module\'s inner parameter as the control target of its use does, so a view finds it', () => {
    const grouped = groupIntoModule(
      noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'k', type: 'control', params: { value: 0.3, min: 0, max: 1 } }, { id: 'd', type: 'delay' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>g.in', 'g.out>out.in', 'k.out>g.param:gain'],
      ),
      ['k', 'g'],
      'M',
      [],
    )!
    const engine = new Engine(RATE)
    // The engine is given the flattened patch (`diffProject` does that), where the module's nodes are `<use>/<inner>`.
    addTrack(engine, 't', flattenPatch(grouped.patch, [grouped.module]), fxPatch(0.5))
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine, 2)
    const report = snapshot(engine)!
    const inner = grouped.module.patch.nodes.find((node) => node.type === 'gain')!
    const key = effectiveKeyOf({ kind: 'graph', owner: { kind: 'track', trackId: 't' }, domain: 'patch', path: [{ nodeId: grouped.use.id, moduleId: grouped.module.id }], nodeId: inner.id, nodeType: 'gain', paramId: 'gain' })
    expect(key).not.toBeNull()
    expect(report.keys).toContain(key)
    expect(report.keys![0]).toContain('/')
    expect(report.values[report.keys!.indexOf(key!)]).toBeCloseTo(0.3, 6)
  })

  it('does not change the sound: a watched engine renders the bits of an unwatched one', () => {
    const play = (watch: boolean): Float32Array => {
      const engine = setup()
      if (watch) engine.apply({ type: 'engine/watchParams', owner: 't' })
      noteOn(engine, 'a', 60)
      const left = new Float32Array(BLOCK * 40)
      for (let block = 0; block < 40; block++) {
        engine.render(left.subarray(block * BLOCK, (block + 1) * BLOCK), new Float32Array(BLOCK))
        if (watch) engine.status()
      }
      return left
    }
    expect(play(true)).toEqual(play(false))
  })

  it('an effective report is a plain record of numbers and strings: it clones, keys only in the first', () => {
    const engine = setup()
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    const first = structuredClone(engine.status().effective)!
    expect(first.keys).toHaveLength(3)
    expect(first.values).toBeInstanceOf(Float32Array)
    expect(first.values).toHaveLength(3)
    render(engine)
    expect(structuredClone(engine.status().effective)!.keys).toBeUndefined()
  })
})

// The default insert graph has no parameter a wire moves: a watched owner with nothing modulated reports an empty list.
describe('an owner with nothing modulated', () => {
  it('reports no keys and no values', () => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: noteGraphFrom([{ id: 'out', type: 'output' }], []), noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(2) })
    engine.apply({ type: 'engine/watchParams', owner: 't' })
    render(engine)
    expect(snapshot(engine)).toMatchObject({ owner: 't', keys: [], values: [] })
  })
})
