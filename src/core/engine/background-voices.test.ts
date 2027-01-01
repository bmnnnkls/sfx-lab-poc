import { describe, expect, it, vi } from 'vitest'
import type { DspNode } from '../dsp'
import { AGE, GATE, LANE, RANDOM } from '../dsp'
import { Instrument, type InstrumentBuild, SPARE_VOICES, compileInstrumentPlan, createNonFiniteCount, instrumentBuild, instrumentFromPatch } from '../instrument'
import { SampleBank } from '../sample'
import { type Patch, createDefaultFxGraph, createDefaultNoteGraph, createSamplerPatch, noteGraphFrom } from '../patch'
import { type VoiceSettings, defaultVoiceSettings } from '../project'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { BUILD_UNITS_PER_BLOCK } from './graph-builds'
import type { PendingGraph } from './pending-graph'
import type { TrackRuntime } from './track-runtime'

/*
 * Voices in the background, and their count (ADR-0010 rule 2, I4a step 4): an instrument's build is installed once its stages and the
 * voices that sound are built, and its other voices are built after, into the instrument that runs (decision 11); the pool hands out
 * built voices only. A change of the count, the lanes or the spread across 0 is a build like any other, by identity: every copy both
 * layouts have is kept, the notes go on, and a voice the new count no longer has lets its note go and fades over 3 ms, as a stolen
 * voice does (decision 12). The engines here build at once (no budget) unless a budget is set.
 */

const RATE = 48000
const BLOCK = 128
/** A stolen voice's fade, 3 ms (ADR-0007 rule 4; `FADE_SECONDS`), in frames. */
const FADE = Math.round(0.003 * RATE)

const noteOn = (noteId: string, pitch: number, velocity = 1, trackId = 't'): EngineCommand => ({ type: 'track/noteOn', trackId, note: { sourceId: 'keys', channel: 0, noteId }, pitch, velocity })
const noteOff = (noteId: string, trackId = 't'): EngineCommand => ({ type: 'track/noteOff', trackId, note: { sourceId: 'keys', channel: 0, noteId } })
const setVoices = (voices: VoiceSettings, trackId = 't'): EngineCommand => ({ type: 'track/setVoices', trackId, voices })
const withLanes = (count: number, lanes: number, spread = 0): VoiceSettings => ({ ...defaultVoiceSettings(count), unison: { ...defaultVoiceSettings().unison, lanes, spread } })

/** `blocks` blocks of the left channel (both channels when `stereo`), one after the other. */
const render = (engine: Engine, blocks: number, stereo = false): Float32Array => {
  const out = new Float32Array(blocks * BLOCK * (stereo ? 2 : 1))
  for (let b = 0; b < blocks; b++) {
    const left = new Float32Array(BLOCK)
    const right = new Float32Array(BLOCK)
    engine.render(left, right)
    out.set(left, b * BLOCK * (stereo ? 2 : 1))
    if (stereo) out.set(right, b * BLOCK * 2 + BLOCK)
  }
  return out
}

/** Both channels of `blocks` blocks, each channel apart. */
const channelsOf = (engine: Engine, blocks: number): [Float32Array, Float32Array] => {
  const both = render(engine, blocks, true)
  const channel = (c: number) => Float32Array.from({ length: both.length / 2 }, (_, i) => both[Math.floor(i / BLOCK) * 2 * BLOCK + c * BLOCK + (i % BLOCK)] as number)
  return [channel(0), channel(1)]
}

const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Int32Array(a.buffer, a.byteOffset, a.length)
  const y = new Int32Array(b.buffer, b.byteOffset, b.length)
  return x.length === y.length && x.every((bits, i) => bits === y[i])
}

/**
 * The largest second difference, |x[n] − 2x[n−1] + x[n−2]|, in dBFS, of the render before the master's soft clip (`Math.atanh`, as I4a
 * step 3's rows take it): a step or a corner shows there.
 */
const secondDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 2; i < signal.length; i++) {
    const [a, b, c] = [Math.atanh(signal[i] as number), Math.atanh(signal[i - 1] as number), Math.atanh(signal[i - 2] as number)]
    largest = Math.max(largest, Math.abs(a - 2 * b + c))
  }
  return 20 * Math.log10(largest)
}

const runtime = (engine: Engine, trackId = 't'): TrackRuntime => (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get(trackId) as TrackRuntime
const instrumentOf = (engine: Engine, trackId = 't'): Instrument => runtime(engine, trackId).effectivePatch() as Instrument
/** The instrument's build under way: pending, or building its other voices after its install. */
const buildOf = (engine: Engine, trackId = 't'): InstrumentBuild | null => {
  const track = runtime(engine, trackId) as unknown as { pendingInstrument: PendingGraph | null; instrumentTail: PendingGraph | null }
  return ((track.pendingInstrument ?? track.instrumentTail)?.build as InstrumentBuild | undefined) ?? null
}
/** The slots the pool may hand out now. */
const builtSlots = (engine: Engine): number[] => {
  const pool = (instrumentOf(engine) as unknown as { pool: { built: Uint8Array } }).pool
  return [...pool.built].flatMap((built, slot) => (built === 1 ? [slot] : []))
}

/** The same instances, object by object. */
const expectSame = (after: readonly DspNode[] | undefined, before: readonly DspNode[] | undefined, label = ''): void => {
  expect(after?.length, label).toBe(before?.length)
  for (let k = 0; k < (before?.length ?? 0); k++) expect(after![k], `${label} ${k}`).toBe(before![k])
}

/** A node's own state, its numbers and arrays (a `DspNode`'s fields), for comparing two instances. */
const stateOf = (node: DspNode): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(node as unknown as Record<string, unknown>).flatMap(([key, value]): Array<[string, unknown]> =>
      typeof value === 'number' || typeof value === 'boolean' ? [[key, value]] : ArrayBuffer.isView(value) ? [[key, Array.from(value as Float32Array)]] : [],
    ),
  )

/** Each sounding voice's slot and its instances of `nodeId` in each lane. */
const instances = (instrument: Instrument, nodeId: string): Array<{ readonly slot: number; readonly lanes: ReadonlyArray<readonly DspNode[]> }> =>
  instrument.voiceNotes().map(({ slot }) => ({ slot, lanes: instrument.running().copies[slot]!.map((stage) => stage.byId.get(nodeId)!.runs) }))

/** A sine through a filter and an enveloped gain in the voice, then a shared delay (dry) into the Output. */
const voicePatch = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'filt', type: 'filter', params: { cutoff: 9000 } },
      { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'room', type: 'delay', params: { time: 0.05, feedback: 0.3, mix: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>room.in', 'room.out>out.in'],
  )

/** A sine at the note's frequency, its level the note's velocity (velocity 0.1 is −20 dBFS): the steal test's patch. */
const sinePatch = (): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'note.velocity>g.cv', 'g.out>out.in'],
  )

/**
 * The voice patch with a chain of forty unity gains after its amp, so a voice is about fifty units, more than what a block's budget
 * leaves after an install: the install's block builds no other whole voice. Each voice's tone is at −20 dBFS once its envelope has
 * settled (the amp at a sixth, the sustain at 0.6), the level the steal's bound is set for. `filter` and `loose` name the filter and
 * an LFO wired to nothing.
 */
const longVoice = (filter = 'filt', loose = 'loose'): Patch => {
  const base = voicePatch()
  const chain = Array.from({ length: 40 }, (_, k) => ({ id: `u${k}`, type: 'gain', x: 0, y: 0, params: { gain: 1 } }))
  const wires = ['amp.out>u0.in', ...chain.slice(1).map((_, k) => `u${k}.out>u${k + 1}.in`), 'u39.out>room.in']
  const kept = base.connections.filter(({ from, to }) => !(from.node === 'amp' && to.node === 'room'))
  const rename = (id: string) => (id === 'filt' ? filter : id)
  return {
    nodes: [...base.nodes.map((node) => ({ ...node, id: rename(node.id), ...(node.id === 'amp' && { params: { gain: 1 / 6 } }) })), ...chain, { id: loose, type: 'lfo', x: 0, y: 0, params: {} }],
    connections: [...kept.map((wire) => ({ ...wire, from: { ...wire.from, node: rename(wire.from.node) }, to: { ...wire.to, node: rename(wire.to.node) } })), ...noteGraphFrom([], wires).connections],
  }
}

const addInstrument = (engine: Engine, patch: Patch, voices: VoiceSettings, trackId = 't'): void =>
  engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices })

const CHORD = [['c', 48], ['e', 52], ['g', 55]] as const

/** Two engines with the same track and the same notes held (at `velocity`), the budget set after: one to edit, its twin not. */
const twins = (voices: VoiceSettings, budget: number | null = null, notes: ReadonlyArray<readonly [string, number]> = CHORD, patch: () => Patch = voicePatch, velocity = 0.8): [Engine, Engine] =>
  [0, 1].map(() => {
    const engine = new Engine(RATE)
    addInstrument(engine, patch(), voices)
    for (const [id, pitch] of notes) engine.apply(noteOn(id, pitch, velocity))
    render(engine, 40)
    engine.setBuildBudget(budget)
    return engine
  }) as [Engine, Engine]

/** Renders `engine` until its builds are done (at most `blocks`), and returns what it rendered. */
const renderBuilt = (engine: Engine, blocks = 2000): Float32Array => {
  const out: number[] = []
  for (let i = 0; i < blocks && engine.building.count > 0; i++) out.push(...render(engine, 1))
  return Float32Array.from(out)
}

describe('a change of the count keeps the notes that sound', () => {
  it.each([
    ['8 to 16', null, 8, 16],
    ['8 to 16', BUILD_UNITS_PER_BLOCK, 8, 16],
    ['16 to 8', null, 16, 8],
    ['16 to 8', BUILD_UNITS_PER_BLOCK, 16, 8],
  ] as const)('%s voices (budget %s): the chord goes on bit for bit as the unedited render, each voice keeping its instances, its note and its age', (_, budget, from, to) => {
    const [edited, twin] = twins(defaultVoiceSettings(from), budget)
    // Five notes played and let go first: the silent voices have a past (their note-on counts, `TRIGGER`), which a voice built after
    // the install takes over from the running one of its slot.
    for (const engine of [edited, twin]) {
      engine.setBuildBudget(null)
      for (let n = 0; n < 5; n++) engine.apply(noteOn(`p${n}`, 60 + n, 0.5))
      render(engine, 2)
      for (let n = 0; n < 5; n++) engine.apply(noteOff(`p${n}`))
      render(engine, 300)
      engine.setBuildBudget(budget)
    }
    expect(instrumentOf(edited).activeVoiceCount).toBe(3)
    const osc = instances(instrumentOf(edited), 'osc')
    const env = instances(instrumentOf(edited), 'env')
    edited.apply(setVoices(defaultVoiceSettings(to)))
    // Nothing the plan holds changed: no duck, no fade (ADR-0010 rule 2). With a budget its other voices are built over many blocks.
    const during = renderBuilt(edited)
    expect(sameBits(during, render(twin, during.length / BLOCK))).toBe(true)
    expect(instrumentOf(edited).activeVoiceCount).toBe(3)
    expect(sameBits(render(edited, 20), render(twin, 20))).toBe(true)
    for (const [nodeId, was] of [['osc', osc], ['env', env]] as const) {
      const now = instances(instrumentOf(edited), nodeId)
      expect(now.map(({ slot }) => slot)).toEqual(was.map(({ slot }) => slot))
      now.forEach(({ lanes }, k) => expectSame(lanes[0], was[k]!.lanes[0], nodeId))
    }
    expect(instrumentOf(edited).voiceNotes()).toEqual(instrumentOf(twin).voiceNotes())
    for (const { slot } of instrumentOf(edited).voiceNotes()) expect(instrumentOf(edited).laneFacts(slot)[0]![AGE]).toBe(instrumentOf(twin).laneFacts(slot)[0]![AGE])
    // Every voice both pools have holds the twin's facts, the silent ones built after the install too.
    for (let slot = 0; slot < Math.min(from, to) + SPARE_VOICES; slot++) expect(instrumentOf(edited).laneFacts(slot), `slot ${slot}`).toEqual(instrumentOf(twin).laneFacts(slot))
    // Its note-offs release the same voices, bit for bit, and the new count plays: `to` notes at once, none stolen.
    for (const engine of [edited, twin]) for (const [id] of CHORD) engine.apply(noteOff(id))
    expect(sameBits(render(edited, 200), render(twin, 200))).toBe(true)
    expect(instrumentOf(edited).voiceNotes()).toEqual([])
    for (let n = 0; n < to; n++) edited.apply(noteOn(`n${n}`, 40 + n))
    render(edited, 2)
    expect(instrumentOf(edited).voiceNotes().filter(({ fading }) => !fading)).toHaveLength(to)
  })

  it('16 to 8 with fourteen notes: those on the slots that remain go on, and the voices above the count fade out over 3 ms, as stolen voices', () => {
    const notes = Array.from({ length: 14 }, (_, n) => [`n${n}`, 40 + n] as const)
    const [edited] = twins(defaultVoiceSettings(16), null, notes)
    expect(instrumentOf(edited).voiceNotes().map(({ slot }) => slot)).toEqual(Array.from({ length: 14 }, (_, n) => n))
    const before = new Map(instances(instrumentOf(edited), 'env').map(({ slot, lanes }) => [slot, lanes[0]]))
    edited.apply(setVoices(defaultVoiceSettings(8)))
    // Slots 12 and 13 are past the new pool's twelve (eight and the four spares): their notes fade out before the install (two blocks
    // with no budget); then twelve sound where eight may, and the steal's order lets four more go, the oldest but the lowest and the
    // highest (ADR-0007 rule 4).
    expect(instrumentOf(edited).voiceNotes().filter(({ fading }) => fading).map(({ slot }) => slot)).toEqual([12, 13])
    // The install waits for their fades: 144 frames, then the block's edge after.
    render(edited, 2)
    expect(edited.building.count).toBe(1)
    render(edited, 1)
    expect(edited.building.count).toBe(0)
    const fading = instrumentOf(edited).voiceNotes().filter(({ fading }) => fading).map(({ slot }) => slot)
    expect(fading).toEqual([1, 2, 3, 4])
    render(edited, Math.ceil(FADE / BLOCK) + 1)
    const sounding = instrumentOf(edited).voiceNotes()
    expect(sounding.map(({ slot }) => slot)).toEqual([0, 5, 6, 7, 8, 9, 10, 11])
    expect(sounding.every(({ fading, released }) => !fading && !released)).toBe(true)
    // Those go on with their instances.
    for (const { slot, lanes } of instances(instrumentOf(edited), 'env')) expectSame(lanes[0], before.get(slot), `env ${slot}`)
  })

  it('a note-off for a note whose voice the count took away releases nothing else', () => {
    const notes = Array.from({ length: 14 }, (_, n) => [`n${n}`, 40 + n] as const)
    const [edited] = twins(defaultVoiceSettings(16), null, notes)
    edited.apply(setVoices(defaultVoiceSettings(8)))
    render(edited, 3 + Math.ceil(FADE / BLOCK) + 1)
    const held = instrumentOf(edited).voiceNotes()
    expect(held).toHaveLength(8)
    // n13 was on slot 13, n12 on 12, n1 to n4 stolen: their note-offs find no voice.
    for (const id of ['n13', 'n12', 'n1', 'n2', 'n3', 'n4']) edited.apply(noteOff(id))
    render(edited, 1)
    expect(instrumentOf(edited).voiceNotes()).toEqual(held)
    edited.apply(noteOff('n5'))
    render(edited, 1)
    expect(instrumentOf(edited).voiceNotes().filter(({ released }) => released).map(({ pitch }) => pitch)).toEqual([45])
  })
})

describe('a voice the count no longer has', () => {
  /** A sine of 110 Hz and up, a semitone a note, at −20 dBFS in each voice listed, `count` voices: the steal test's measure. */
  const sines = (count: number, notes: readonly string[][]): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), defaultVoiceSettings(count))
    let key = 45
    for (const group of notes) {
      for (const id of group) engine.apply(noteOn(id, key++, 0.1))
      render(engine, 10)
    }
    return engine
  }

  it.each([
    // Two voices held, the count from 2 to 1: the pool keeps five slots (one and the four spares), both notes on them; at the install
    // one of the two is above the count, and fades out there: the older, a in slot 0; b in slot 1 stays.
    ['above the count at the install', 2, [['a'], ['b']], [0, 1], 1],
    // Four voices held, then three notes within 3 ms steal three of them (the lowest, a, is kept): they land in the spares, slots 4, 5
    // and 6, and the two in slots 5 and 6, past the new pool's five, fade out before the install; at the install a (slot 0), the older
    // of the two left, is above the count and fades out there: e in slot 4 stays.
    ['past the new pool, before the install', 4, [['a', 'b', 'c', 'd'], ['e', 'f', 'g']], [0, 4, 5, 6], 4],
  ] as const)('%s: it fades out in 3 ms, with no corner above −60 dBFS (the steal’s bound)', (_, count, notes, slots, stays) => {
    const engine = sines(count, notes.map((group) => [...group]))
    expect(instrumentOf(engine).voiceNotes().filter(({ fading }) => !fading).map(({ slot }) => slot)).toEqual(slots)
    // A block before the command in the window: with no budget the fade begins inside it, at the next frame.
    const before = render(engine, 1)
    engine.apply(setVoices(defaultVoiceSettings(1)))
    const out = Float32Array.from([...before, ...render(engine, 12)])
    expect(engine.building.count).toBe(0)
    expect(secondDifference(out)).toBeLessThan(-60)
    // One voice sounds, the other gone within the fade (and the install's two blocks before it, for a voice past the pool).
    const left = instrumentOf(engine).voiceNotes()
    expect(left).toHaveLength(1)
    expect(left[0]!.slot).toBe(stays)
    expect(left[0]!.fading).toBe(false)
  })
})

describe('a change of the lanes or of the spread across 0 keeps the notes that sound', () => {
  it('1 to 4 lanes: every voice keeps lane 0’s instances, its note and its age; the new lanes come in under the held note, with no step', () => {
    const [edited, twin] = twins(defaultVoiceSettings(4), null, [['a', 45]], sinePatchWithEnvelope, 0.1)
    const osc = instances(instrumentOf(edited), 'osc')
    const env = instances(instrumentOf(edited), 'env')
    const notes = instrumentOf(edited).voiceNotes()
    const out = [...render(edited, 4)]
    render(twin, 4)
    edited.apply(setVoices(withLanes(4, 4)))
    out.push(...render(edited, 40))
    render(twin, 40)
    // The plan is the same at a spread of 0: no duck. The lanes' gains ramp from lane 0's alone, and the new lanes' envelopes attack.
    expect(secondDifference(Float32Array.from(out))).toBeLessThan(-60)
    expect(instrumentOf(edited).voiceNotes()).toEqual(notes)
    const now = instances(instrumentOf(edited), 'osc')
    expect(now[0]!.lanes).toHaveLength(4)
    expectSame(now[0]!.lanes[0], osc[0]!.lanes[0], 'osc')
    expectSame(instances(instrumentOf(edited), 'env')[0]!.lanes[0], env[0]!.lanes[0], 'env')
    // Lane 0's envelope goes on as the twin's: no restart. Its age goes on, and every lane has its place.
    expect(stateOf(instances(instrumentOf(edited), 'env')[0]!.lanes[0]![0]!)).toEqual(stateOf(instances(instrumentOf(twin), 'env')[0]!.lanes[0]![0]!))
    const facts = instrumentOf(edited).laneFacts(notes[0]!.slot)
    expect(facts.map((lane) => lane[AGE])).toEqual(facts.map(() => instrumentOf(twin).laneFacts(notes[0]!.slot)[0]![AGE]))
    ;[1 / 3, -1 / 3, 1, -1].forEach((place, lane) => expect(facts[lane]![LANE]).toBeCloseTo(place, 12))
    // The new lanes sound: the voice is louder than lane 0 alone at its new gain (a half).
    const level = Math.max(...render(edited, 10).map(Math.abs))
    expect(level).toBeGreaterThan(0.07)
  })

  it('the lanes a change adds take the running values: a knob turned while the build was pending reaches every lane', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatchWithEnvelope(), defaultVoiceSettings(4))
    engine.apply(noteOn('a', 45, 0.1))
    render(engine, 10)
    engine.setBuildBudget(2)
    engine.apply(setVoices(withLanes(4, 4)))
    render(engine, 1)
    expect(engine.building.lastInstalls).toBe(0)
    // On the running instrument at once; the build's kept amp takes it from there.
    engine.apply({ type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: 0.5 })
    renderBuilt(engine)
    render(engine, 10)
    const { slot } = instrumentOf(engine).voiceNotes()[0]!
    const gains = instrumentOf(engine).running().copies[slot]!.map((stage) => stage.byId.get('amp')!.values[0])
    expect(gains).toEqual([0.5, 0.5, 0.5, 0.5])
  })

  it('4 lanes to 1: the lanes taken away go down before the install, with no step, and the voice goes on as lane 0', () => {
    const [edited] = twins(withLanes(4, 4), null, [['a', 45]], sinePatchWithEnvelope, 0.1)
    const osc = instances(instrumentOf(edited), 'osc')
    const out = [...render(edited, 4)]
    edited.apply(setVoices(defaultVoiceSettings(4)))
    out.push(...render(edited, 40))
    expect(edited.building.count).toBe(0)
    expect(secondDifference(Float32Array.from(out))).toBeLessThan(-60)
    const now = instances(instrumentOf(edited), 'osc')
    expect(now[0]!.lanes).toHaveLength(1)
    expectSame(now[0]!.lanes[0], osc[0]!.lanes[0], 'osc')
    expect(Math.max(...render(edited, 10).map(Math.abs))).toBeGreaterThan(0.09)
  })

  it('a spread across 0: the voices keep their lanes’ instances, notes and ages under one dip, and their envelopes go on', () => {
    const [edited, twin] = twins(withLanes(4, 4), null, CHORD)
    const env = instances(instrumentOf(edited), 'env')
    edited.apply(setVoices(withLanes(4, 4, 0.5)))
    render(edited, 20, true)
    render(twin, 20, true)
    expect(edited.building.count).toBe(0)
    expect(instrumentOf(edited).voiceNotes()).toEqual(instrumentOf(twin).voiceNotes())
    const now = instances(instrumentOf(edited), 'env')
    now.forEach(({ lanes }, k) => lanes.forEach((runs, lane) => expectSame(runs, env[k]!.lanes[lane], `env ${k} ${lane}`)))
    // Their envelopes' state is the twin's: the gate went on, none restarted.
    expect(now.map(({ lanes }) => lanes.map((runs) => stateOf(runs[0]!)))).toEqual(instances(instrumentOf(twin), 'env').map(({ lanes }) => lanes.map((runs) => stateOf(runs[0]!))))
    for (const { slot } of instrumentOf(edited).voiceNotes()) expect(instrumentOf(edited).laneFacts(slot)[0]![AGE]).toBe(instrumentOf(twin).laneFacts(slot)[0]![AGE])
    // Stereo now, and sounding.
    const after = render(edited, 10, true)
    expect(Math.max(...after.map(Math.abs))).toBeGreaterThan(0.05)
  })
})

describe('a spread across 0, no step', () => {
  /** Both channels of `blocks` blocks, each channel apart. */
  const stereo = (engine: Engine, blocks: number): [Float32Array, Float32Array] => {
    const both = render(engine, blocks, true)
    const channel = (c: number) => Float32Array.from({ length: both.length / 2 }, (_, i) => both[Math.floor(i / BLOCK) * 2 * BLOCK + c * BLOCK + (i % BLOCK)] as number)
    return [channel(0), channel(1)]
  }
  it.each([44100, 48000, 96000].flatMap((rate) => [
    [rate, 4, 0.5, 4, 0],
    [rate, 2, 0.5, 3, 0],
    [rate, 4, 1, 4, 0],
    [rate, 4, 0, 4, 0.5],
  ] as const))('%s Hz, %s lanes at spread %s to %s at %s: a 110 Hz tone at −20 dBFS has no corner above −60 dBFS (the steal’s bound)', (rate, lanes, spread, nextLanes, nextSpread) => {
    // Several phases of the tone at the change. Taken to 0, the lanes' pans go to the centre before the install (`Lanes.retire`). With a
    // mono source the spread across 0 changes the instrument's width too, so its insert graph is rebuilt and ducks: what these rows read
    // (−63 to −71 dBFS) is that duck's corners, the larger, not the lanes' own ramp; the rows below, with a stereo source, read the ramp.
    for (const warm of [40, 42, 45]) {
      const engine = new Engine(rate)
      addInstrument(engine, sinePatch(), withLanes(4, lanes, spread))
      engine.apply(noteOn('a', 45, 0.1))
      render(engine, warm)
      const before = stereo(engine, 4)
      engine.apply(setVoices(withLanes(4, nextLanes, nextSpread)))
      const after = stereo(engine, 30)
      for (const c of [0, 1]) expect(secondDifference(Float32Array.from([...(before[c] as Float32Array), ...(after[c] as Float32Array)])), `channel ${c}, warm ${warm}`).toBeLessThan(-60)
      expect(engine.building.count).toBe(0)
    }
  })
})

describe('a change of the lanes, its edges', () => {
  it('a lane added under a held note is new: its envelope attacks, so a decayed note sounds again in the added lanes (ADR-0010 rule 3)', () => {
    // A pluck: no sustain. Held a second, it has decayed to silence; a second lane added then is a new copy, which sees the held note as
    // a note-on. Pinned as built: whether an added lane should start silent is the owner's call.
    const pluck = (): Patch => ({ ...sinePatchWithEnvelope(), nodes: sinePatchWithEnvelope().nodes.map((node) => (node.id === 'env' ? { ...node, params: { attack: 0.002, decay: 0.05, sustain: 0, release: 0.05 } } : node)) })
    const engine = new Engine(RATE)
    addInstrument(engine, pluck(), defaultVoiceSettings(4))
    engine.apply(noteOn('a', 45, 0.5))
    render(engine, 400)
    expect(Math.max(...render(engine, 4).map(Math.abs))).toBeLessThan(1e-4)
    engine.apply(setVoices(withLanes(4, 2)))
    expect(Math.max(...render(engine, 10).map(Math.abs))).toBeGreaterThan(0.05)
    expect(instrumentOf(engine).voiceNotes().map(({ pitch }) => pitch)).toEqual([45])
  })

  it.each([2, 4])('lanes added to a released voice (1 to %s) take lane 0’s gate, which is down: they stay silent, in its release and after it has ended', (lanes) => {
    // A slow release (0.3 s), so the voice is still heard 50 ms into it. The added lanes are new instances, but the gate they see is the
    // released one: their envelopes do not attack, and the voice goes on as lane 0 at its new gain.
    const slow = (): Patch => ({ ...sinePatchWithEnvelope(), nodes: sinePatchWithEnvelope().nodes.map((node) => (node.id === 'env' ? { ...node, params: { attack: 0.002, decay: 0.05, sustain: 1, release: 0.3 } } : node)) })
    const make = (): Engine => {
      const engine = new Engine(RATE)
      addInstrument(engine, slow(), defaultVoiceSettings(4))
      engine.apply(noteOn('a', 45, 0.5))
      render(engine, 40)
      engine.apply(noteOff('a'))
      render(engine, 20)
      return engine
    }
    const [edited, twin] = [make(), make()]
    expect(instrumentOf(edited).voiceNotes()).toEqual([{ slot: 0, pitch: 45, number: 0, fading: false, released: true }])
    edited.apply(setVoices(withLanes(4, lanes)))
    expect(edited.building.count).toBe(0)
    const heard = render(edited, 40)
    const alone = render(twin, 40)
    // Lane 0 alone, at its gain among the lanes: at most the twin's level, and nothing the added lanes start. Were their envelopes to
    // attack, the voice would rise to its full level.
    const peak = (signal: Float32Array, from: number, to: number) => Math.max(...signal.slice(from * BLOCK, to * BLOCK).map(Math.abs))
    expect(peak(heard, 0, 4)).toBeLessThanOrEqual(peak(alone, 0, 4) * 1.0001)
    expect(peak(heard, 4, 40)).toBeLessThanOrEqual(peak(alone, 4, 40) * 1.0001)
    const facts = instrumentOf(edited).laneFacts(0)
    expect(facts.map((lane) => lane[GATE])).toEqual(facts.map(() => 0))
    // After it has ended: silent, with the lanes added or not; the next note sounds in every lane.
    render(edited, 400)
    render(twin, 400)
    expect(instrumentOf(edited).voiceNotes()).toEqual([])
    const ended = make()
    render(ended, 400)
    expect(instrumentOf(ended).voiceNotes()).toEqual([])
    ended.apply(setVoices(withLanes(4, lanes)))
    expect(Math.max(...render(ended, 40).map(Math.abs))).toBe(0)
    ended.apply(noteOn('b', 45, 0.5))
    render(ended, 10)
    const slot = instrumentOf(ended).voiceNotes()[0]!.slot
    expect(instrumentOf(ended).laneFacts(slot).map((lane) => lane[GATE])).toEqual(Array.from({ length: lanes }, () => 1))
    expect(Math.max(...render(ended, 4).map(Math.abs))).toBeGreaterThan(0.05)
  })

  it('a spread to 0 called off by a spread back while its lanes go down: they come back spread, as the unedited twin', () => {
    const make = (): Engine => {
      const engine = new Engine(RATE)
      addInstrument(engine, sinePatch(), withLanes(4, 4, 1))
      engine.apply(noteOn('a', 45, 0.1))
      render(engine, 40)
      engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
      return engine
    }
    const [edited, twin] = [make(), make()]
    const [l0, r0] = channelsOf(twin, 2)
    render(edited, 2)
    const apart = Math.max(...l0.map((value, i) => Math.abs(value - (r0[i] as number))))
    expect(apart).toBeGreaterThan(0.02)
    edited.apply(setVoices(withLanes(4, 4, 0)))
    while (edited.building.lastInstallsBegun === 0) {
      render(edited, 1)
      render(twin, 1)
    }
    render(edited, 1)
    render(twin, 1)
    // Back to 1: the build to 0 is dropped, and the lanes ramp back to their own pans (`Lanes.restore`).
    edited.apply(setVoices(withLanes(4, 4, 1)))
    render(edited, 60)
    render(twin, 60)
    const [l, r] = channelsOf(edited, 4)
    const [tl, tr] = channelsOf(twin, 4)
    expect(Math.max(...l.map((value, i) => Math.abs(value - (r[i] as number))))).toBeGreaterThan(apart * 0.5)
    expect(sameBits(l, tl) && sameBits(r, tr)).toBe(true)
  })

  it('a unison set while the lanes go down outlives the build when it fails: the running lanes come back at that set', () => {
    const make = (): Engine => {
      const engine = new Engine(RATE)
      addInstrument(engine, sinePatch(), withLanes(4, 4, 0.5))
      engine.apply(noteOn('a', 45, 0.1))
      render(engine, 40)
      engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
      return engine
    }
    const [edited, twin] = [make(), make()]
    const detuned = (spread: number): VoiceSettings => ({ ...withLanes(4, 4, spread), unison: { ...withLanes(4, 4, spread).unison, detune: 40 } })
    edited.apply(setVoices(withLanes(4, 4, 0)))
    while (edited.building.lastInstallsBegun === 0) render(edited, 1)
    render(edited, 1)
    // A detune while the lanes go down, then back across 0 with it, an install that throws: the running instrument is all that plays.
    edited.apply(setVoices(detuned(0)))
    const adopt = vi.spyOn(Instrument.prototype, 'adopt').mockImplementation(() => {
      throw new Error('adopt threw')
    })
    try {
      edited.apply(setVoices(detuned(0.5)))
      for (let i = 0; i < 100 && edited.building.count > 0; i++) render(edited, 1)
    } finally {
      adopt.mockRestore()
    }
    expect(edited.building.failures).toBe(1)
    twin.apply(setVoices(detuned(0.5)))
    render(edited, 100)
    render(twin, 100)
    const detunes = (engine: Engine): number[] => Array.from((instrumentOf(engine) as unknown as { lanes: { detunes: Float64Array } }).lanes.detunes)
    expect(detunes(edited)).toEqual(detunes(twin))
    expect(detunes(twin).some((detune) => detune !== 0)).toBe(true)
  })

  it('a lane added has its own random value from the install on, not lane 0’s (ADR-0007 rule 3)', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatchWithEnvelope(), defaultVoiceSettings(4))
    engine.apply(noteOn('a', 45, 0.5))
    render(engine, 10)
    engine.apply(setVoices(withLanes(4, 4)))
    // Installed inside the command (nothing to fade): read before any block.
    expect(engine.building.count).toBe(0)
    const { slot } = instrumentOf(engine).voiceNotes()[0]!
    const randoms = instrumentOf(engine).laneFacts(slot).map((facts) => facts[RANDOM])
    expect(new Set(randoms).size).toBe(4)
  })

  it('a unison set while lanes go down for an install is left to that install: the lanes taken away do not come back, no step', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), withLanes(4, 4))
    engine.apply(noteOn('a', 45, 0.1))
    render(engine, 40)
    const before = render(engine, 2)
    engine.apply(setVoices(withLanes(4, 1)))
    const during = render(engine, 1)
    expect(engine.building.count).toBe(1)
    // A blend (a value, not structural): the install's instrument takes it; the running lanes keep going down.
    engine.apply(setVoices({ ...withLanes(4, 1), unison: { ...withLanes(4, 1).unison, blend: 0.3 } }))
    const after = render(engine, 30)
    expect(engine.building.count).toBe(0)
    expect(secondDifference(Float32Array.from([...before, ...during, ...after]))).toBeLessThan(-60)
  })
})

describe('a mono voice across a change of the count', () => {
  it('a mono voice in a slot the new pool has not is let go: its note-off and the next note find no voice that is gone', () => {
    const samples = new SampleBank()
    const running = instrumentFromPatch(voicePatch(), RATE, 4, samples, undefined, undefined, createNonFiniteCount())
    for (const pitch of [40, 41, 42]) running.noteOn(pitch, 0.8)
    running.setVoiceSettings({ ...defaultVoiceSettings(4), mode: 'mono' })
    running.noteOn(50, 0.8)
    expect(running.voiceNotes().find(({ pitch }) => pitch === 50)?.slot).toBe(3)
    // One voice: a pool of three slots, installed at once (nothing has played, so nothing waits).
    const plan = compileInstrumentPlan(voicePatch(), { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, 1, samples, undefined, running.running()).finish()
    const next = new Instrument(plan, RATE, 1, samples, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(running, build)
    next.setVoiceSettings({ ...defaultVoiceSettings(1), mode: 'mono' })
    expect(() => next.noteOff(50)).not.toThrow()
    expect(() => next.noteOn(52, 0.8)).not.toThrow()
    next.render(BLOCK)
    expect(next.voiceNotes().filter(({ pitch }) => pitch === 52)).toHaveLength(1)
  })
})

describe('a spread to 0 with a stereo source in the voice: the lanes’ own ramp', () => {
  /** The steal test's sine through a *Pan* at 0.3: the voice is stereo whatever the spread, so a spread across 0 swaps no graph and ducks nothing. */
  const panned = (): Patch =>
    noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'p', type: 'pan', params: { pan: 0.3 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>g.in', 'note.velocity>g.cv', 'g.out>out.in'],
    )
  it.each([44100, 48000, 96000].flatMap((rate) => [
    [rate, 4, 0.5, 4, 0],
    [rate, 4, 0.5, 2, 0],
    [rate, 2, 0.5, 4, 0],
    [rate, 8, 1, 8, 0],
  ] as const))('%s Hz, %s lanes at spread %s to %s at %s: the pans ramp to the centre, no corner above −70 dBFS', (rate, lanes, spread, nextLanes, nextSpread) => {
    // The ramp alone reads −78 to −93 dBFS here; without it the lanes' pans snap at the install, −26 to −45 dBFS.
    for (const warm of [40, 42, 45]) {
      const engine = new Engine(rate)
      addInstrument(engine, panned(), withLanes(4, lanes, spread))
      engine.apply(noteOn('a', 45, 0.1))
      render(engine, warm)
      const before = channelsOf(engine, 4)
      engine.apply(setVoices(withLanes(4, nextLanes, nextSpread)))
      const after = channelsOf(engine, 30)
      for (const c of [0, 1]) expect(secondDifference(Float32Array.from([...(before[c] as Float32Array), ...(after[c] as Float32Array)])), `channel ${c}, warm ${warm}`).toBeLessThan(-70)
      expect(engine.building.count).toBe(0)
    }
  })
})

/** The sine of the steal test through an envelope with a gentle attack. */
function sinePatchWithEnvelope(): Patch {
  return noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.1, sustain: 1, release: 0.05 } },
      { id: 'g', type: 'gain' },
      { id: 'amp', type: 'gain' },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>g.in', 'note.velocity>g.cv', 'g.out>amp.in', 'env.out>amp.cv', 'amp.out>out.in'],
  )
}

describe('the build in the background', () => {
  /** A track of `count` voices of the voice patch, `notes` held, rendered, the budget set. */
  const track = (count: number, notes: ReadonlyArray<readonly [string, number]> = [], budget: number | null = BUILD_UNITS_PER_BLOCK): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, voicePatch(), defaultVoiceSettings(count))
    for (const [id, pitch] of notes) engine.apply(noteOn(id, pitch, 0.8))
    render(engine, 40)
    engine.setBuildBudget(budget)
    return engine
  }
  /** The voice patch with an LFO wired to nothing: an edit nobody hears. */
  const loose = (): Patch => ({ ...voicePatch(), nodes: [...voicePatch().nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] })

  it('is installed once the stages and the sounding voices are built, the others after it, no block placing more than the budget', () => {
    const engine = track(32, [['a', 45], ['b', 52]])
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
    const build = buildOf(engine) as InstrumentBuild
    let installedAt = -1
    let blocks = 0
    while (engine.building.count > 0) {
      render(engine, 1)
      expect(engine.building.lastUnits).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
      if (engine.building.lastInstalls > 0) {
        installedAt = blocks
        // The two sounding voices were built before it, then the voice a note takes (slot 2) and a spare (slot 32); after it, in what
        // was left of that block's budget, a few more (a voice is seven nodes, at least a unit each).
        expect(build.order.slice(0, 4)).toEqual([0, 1, 2, 32])
        expect(builtSlots(engine)).toEqual([...build.built].flatMap((built, slot) => (built ? [slot] : [])))
        expect(builtSlots(engine).length - 4).toBeLessThan(BUILD_UNITS_PER_BLOCK / 7)
      }
      blocks++
    }
    expect(installedAt).toBeGreaterThanOrEqual(0)
    // 36 voices of seven nodes (32 and the spares): the install came after the units of two of them, the build after all.
    expect(blocks).toBeGreaterThan(3 * (installedAt + 1))
    expect(builtSlots(engine)).toEqual(Array.from({ length: 32 + SPARE_VOICES }, (_, slot) => slot))
  })

  it('a structural command makes no voice’s copies where it is applied: each voice’s are made when its turn in the counted steps comes', () => {
    const engine = track(32, [['a', 45], ['b', 52]])
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
    const build = buildOf(engine) as InstrumentBuild
    // The command decided the build (the match) and placed nothing: none of the 36 voices' copies exists yet.
    expect(build.copiesBegun).toBe(0)
    render(engine, 1)
    expect(engine.building.lastUnits).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
    expect(build.copiesBegun).toBeLessThan(5)
    renderBuilt(engine)
    expect(build.copiesBegun).toBe(32 + SPARE_VOICES)
  })

  it('builds the copies in the order: the sounding voices, a voice a note takes, a spare, then the other spares and the others in slot order, the same in two runs', () => {
    const orderOf = (): readonly number[] => {
      // Six notes, then four released and let fall silent: slots 2 and 5 sound.
      const engine = track(8, [['a', 40], ['b', 42], ['c', 44], ['d', 46], ['e', 48], ['f', 50]])
      engine.setBuildBudget(null)
      for (const id of ['a', 'b', 'd', 'e']) engine.apply(noteOff(id))
      render(engine, 200)
      expect(instrumentOf(engine).voiceNotes().map(({ slot }) => slot)).toEqual([2, 5])
      engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
      engine.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
      const build = buildOf(engine) as InstrumentBuild
      renderBuilt(engine)
      return [...build.order]
    }
    const order = orderOf()
    // Slots 2 and 5 sound; slot 0 is the voice a note takes after the install, slot 8 a spare; then the other spares and the rest.
    expect(order).toEqual([2, 5, 0, 8, 9, 10, 11, 1, 3, 4, 6, 7])
    expect(orderOf()).toEqual(order)
    // A track added while the engine renders: none sounds, so the first voice first (the voice a note takes), a spare, then the other
    // spares and the others.
    const engine = new Engine(RATE)
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    addInstrument(engine, voicePatch(), defaultVoiceSettings(4))
    const added = buildOf(engine) as InstrumentBuild
    renderBuilt(engine)
    expect([...added.order]).toEqual([0, 4, 5, 6, 7, 1, 2, 3])
  })

  it.each([
    // An edit nobody hears, at 8 voices with three sounding: the voice a note takes is slot 3, the spare slot 8.
    ['an edit', 8, 3, 'edit', [0, 1, 2, 3, 8]],
    // Every voice of the count sounds: no voice is free to build, a spare still is.
    ['an edit with every voice sounding', 4, 4, 'edit', [0, 1, 2, 3, 4]],
    // A change of the count, 8 to 16 (a build by identity that keeps every copy): the running spares stay where they are (8 to 11).
    ['8 to 16 voices', 8, 3, 16, [0, 1, 2, 3, 8]],
    // 16 to 8 with fourteen notes: the twelve slots of the new pool all sound (the two past it fade out), so no voice is free and none
    // can be a spare: the voices the install lets go become the spares when their fades end, built.
    ['16 to 8 voices', 16, 14, 8, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]],
  ] as const)('%s: before the install, the voices that sound, then the voice a note takes and a spare; nothing else', (_, count, held, change, before) => {
    const engine = track(count, Array.from({ length: held }, (_, n) => [`n${n}`, 40 + n] as const))
    engine.apply(change === 'edit' ? { type: 'track/setPatch', trackId: 't', patch: loose() } : setVoices(defaultVoiceSettings(change)))
    const build = buildOf(engine) as InstrumentBuild
    let wanted: number[] = []
    while (engine.building.lastInstalls === 0) {
      // What the build had built when its install came: its last block may build more after it.
      wanted = [...build.order]
      render(engine, 1)
    }
    expect([...build.order].slice(0, before.length)).toEqual(before)
    expect(wanted.every((slot) => (before as readonly number[]).includes(slot))).toBe(true)
    renderBuilt(engine)
    expect(builtSlots(engine)).toEqual(Array.from({ length: (change === 'edit' ? count : change) + SPARE_VOICES }, (_, slot) => slot))
  })

  it('a spare below the voice a note takes (moved there by a steal) is not built as that voice: the first note after the install takes a free one', () => {
    // Four voices: four notes, the fifth steals the oldest that is neither the lowest nor the highest (slot 1), which fades out while
    // the note starts in spare 4; its slot is a spare from then on. All let go and ended, then one note held: in slot 0.
    const engine = track(4, [], null)
    for (const [id, pitch] of [['a', 40], ['b', 45], ['c', 50], ['d', 55]] as const) engine.apply(noteOn(id, pitch, 0.8))
    render(engine, 4)
    engine.apply(noteOn('e', 47, 0.8))
    render(engine, 4)
    for (const id of ['a', 'b', 'c', 'd', 'e']) engine.apply(noteOff(id))
    render(engine, 400)
    expect([0, 1, 2, 3, 4, 5].filter((slot) => instrumentOf(engine).spareSlot(slot))).toEqual([1, 5])
    engine.apply(noteOn('f', 60, 0.8))
    render(engine, 4)
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
    const build = buildOf(engine) as InstrumentBuild
    while (engine.building.lastInstalls === 0) render(engine, 1)
    // The sounding voice, the voice a note takes (slot 2: slot 1 is a spare), then a spare (slot 1).
    expect([...build.order].slice(0, 3)).toEqual([0, 2, 1])
    engine.apply(noteOn('g', 62, 0.8))
    render(engine, 1)
    expect(instrumentOf(engine).voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading])).toEqual([[0, 60, false], [2, 62, false]])
  })

  it('a note during the build takes a built voice; with none free it steals one, faded in the spare built before the install, cut while no second spare is built', () => {
    // A unit a block: a voice of the patch takes about eight blocks.
    const engine = new Engine(RATE)
    engine.setBuildBudget(1)
    addInstrument(engine, voicePatch(), defaultVoiceSettings(8))
    // Both the instrument and its insert graph installed: the track plays from then on (ADR-0010 rule 2). Built before the install: the
    // first voice, the one a note takes, and a spare.
    while ((runtime(engine) as unknown as { holding: boolean }).holding) render(engine, 1)
    expect(builtSlots(engine)).toEqual([0, 8])
    const playing = (): Array<[number, number, boolean]> => instrumentOf(engine).voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading])
    engine.apply(noteOn('a', 45, 0.8))
    render(engine, 1)
    expect(playing()).toEqual([[0, 45, false]])
    // No other voice is free: the note steals the one there is, which fades out in the built spare (ADR-0007 rule 4).
    engine.apply(noteOn('b', 52, 0.8))
    render(engine, 1)
    expect(builtSlots(engine)).toEqual([0, 8])
    expect(playing()).toEqual([[0, 45, true], [8, 52, false]])
    // The next steal, while that fade lasts and no second spare is built, cuts its victim: the note starts in its place (the fade
    // in slot 0 ends inside this block).
    engine.apply(noteOn('c', 55, 0.8))
    render(engine, 1)
    expect(builtSlots(engine)).toEqual([0, 8])
    expect(playing()).toEqual([[8, 55, false]])
    // Once a second spare is built, a steal fades its victim out in a spare again (slot 0, a spare since its fade ended).
    while (!builtSlots(engine).includes(9)) render(engine, 1)
    expect(builtSlots(engine)).toEqual([0, 8, 9])
    expect(playing()).toEqual([[8, 55, false]])
    engine.apply(noteOn('d', 57, 0.8))
    render(engine, 1)
    expect(playing()).toEqual([[0, 57, false], [8, 55, true]])
    // And once every voice is built, a note takes a free one.
    renderBuilt(engine, 20000)
    engine.apply(noteOn('e', 59, 0.8))
    render(engine, 1)
    expect(playing().filter(([, , fading]) => !fading)).toEqual([[0, 57, false], [1, 59, false]])
  })

  it('a note that starts in a voice not built yet before the install waits is built before it; those while it waits take built voices, stealing among them', () => {
    // A heard edit: the install waits for the duck.
    const heard = (): Patch => ({ ...voicePatch(), connections: [...voicePatch().connections, ...noteGraphFrom([], ['note.velocity>filt.param:cutoff']).connections] })
    for (const when of ['before', 'while'] as const) {
      const engine = track(8, [['a', 45]], 4)
      engine.apply({ type: 'track/setPatch', trackId: 't', patch: heard() })
      if (when === 'before') engine.apply(noteOn('late', 52, 0.8))
      let started = false
      while (engine.building.lastInstalls === 0) {
        render(engine, 1)
        if (when === 'while' && !started && engine.building.lastInstallsBegun > 0) {
          started = true
          engine.apply(noteOn('late', 52, 0.8))
          engine.apply(noteOn('later', 55, 0.8))
        }
      }
      // The notes sound in the new instrument, each on a voice it built before the install. While it waits the running pool hands out
      // only the voices built: the first note takes the voice built for it (slot 1), and the second, with no other built voice free,
      // steals the oldest (45, slot 0), which fades out while it starts in the built spare (slot 8), where a pool handing out every
      // voice would have put it in slot 2, not built.
      const notes = instrumentOf(engine).voiceNotes().filter(({ fading }) => !fading)
      expect(notes.map(({ slot, pitch }) => [slot, pitch]), when).toEqual(when === 'before' ? [[0, 45], [1, 52]] : [[1, 52], [8, 55]])
      for (const { slot } of notes) expect(builtSlots(engine), when).toContain(slot)
      render(engine, 10)
      expect(Math.max(...render(engine, 4).map(Math.abs)), when).toBeGreaterThan(0.01)
    }
  })

  it.each(['after the install', 'while the install waits'] as const)('with no voice sounding, the first voice built is not a spare: a note %s plays, and nothing throws', (when) => {
    // One voice, two notes played and let go: the running pool's spares are slot 0 and slots 2 to 4 (a steal moved one), slot 1 free.
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatchWithEnvelope(), defaultVoiceSettings(1))
    engine.apply(noteOn('a', 60, 0.5))
    render(engine, 10)
    engine.apply(noteOn('b', 64, 0.5))
    render(engine, 10)
    engine.apply(noteOff('b'))
    engine.apply(noteOff('a'))
    render(engine, 400)
    expect(instrumentOf(engine).voiceNotes()).toEqual([])
    const spares = Array.from({ length: 1 + SPARE_VOICES }, (_, slot) => slot).filter((slot) => instrumentOf(engine).spareSlot(slot))
    expect(spares).toEqual([0, ...Array.from({ length: SPARE_VOICES - 1 }, (_, k) => k + 2)])
    engine.setBuildBudget(2)
    // While it waits a heard edit ducks; after the install an unheard one is enough.
    const edit = when === 'while the install waits' ? { ...sinePatchWithEnvelope(), connections: [...sinePatchWithEnvelope().connections, ...noteGraphFrom([], ['note.velocity>amp.param:gain']).connections] } : { ...sinePatchWithEnvelope(), nodes: [...sinePatchWithEnvelope().nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] }
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: edit })
    const build = buildOf(engine) as InstrumentBuild
    const waitFor = when === 'while the install waits' ? () => engine.building.lastInstallsBegun > 0 : () => engine.building.lastInstalls > 0
    for (let i = 0; i < 500 && !waitFor(); i++) render(engine, 1)
    // The first voice is the running pool's free one, not a spare.
    expect(spares).not.toContain(build.order[0])
    engine.apply(noteOn('c', 67, 0.5))
    expect(() => render(engine, 4)).not.toThrow()
    renderBuilt(engine)
    expect(instrumentOf(engine).voiceNotes().map(({ pitch }) => pitch)).toEqual([67])
  })

  it('a whole replacement (the fallback) builds its first voice in a slot its own new pool does not hold back as a spare', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatchWithEnvelope(), defaultVoiceSettings(1))
    engine.apply(noteOn('a', 60, 0.5))
    render(engine, 10)
    engine.apply(noteOn('b', 64, 0.5))
    render(engine, 10)
    engine.apply(noteOff('b'))
    engine.apply(noteOff('a'))
    render(engine, 400)
    const slots = Array.from({ length: 1 + SPARE_VOICES }, (_, slot) => slot)
    const last = slots.slice(1)
    expect(slots.filter((slot) => instrumentOf(engine).spareSlot(slot))).not.toEqual(last)
    engine.setBuildBudget(2)
    // A node id twice in the plan: no match, a whole replacement, whose new pool keeps its spares in its last slots, 1 to 4.
    const plan = compileInstrumentPlan(sinePatchWithEnvelope(), { sampleRate: RATE })
    engine.apply({ type: 'track/setPatch', trackId: 't', plan: { ...plan, voice: { nodes: [...plan.voice.nodes, plan.voice.nodes[0]!] } } } as unknown as EngineCommand)
    const build = buildOf(engine) as InstrumentBuild
    expect(build.contradicted).toBe(true)
    for (let i = 0; i < 500 && engine.building.lastInstalls === 0; i++) render(engine, 1)
    expect(engine.building.fallbacks).toBe(1)
    expect(build.order[0]).toBe(0)
    engine.apply(noteOn('c', 67, 0.5))
    render(engine, 2)
    expect(instrumentOf(engine).voiceNotes().map(({ slot, pitch }) => [slot, pitch])).toEqual([[0, 67]])
    expect(slots.filter((slot) => instrumentOf(engine).spareSlot(slot))).toEqual(last)
  })

  it('a voice that starts to sound after the sounding voices were built, before the install asks its gate, is built first (the build’s `before`)', () => {
    const running = instrumentFromPatch(voicePatch(), RATE, 8, new SampleBank(), undefined, undefined, createNonFiniteCount())
    running.noteOn(45, 0.8)
    running.render(BLOCK)
    const build = instrumentBuild(compileInstrumentPlan(loose(), { sampleRate: RATE }), RATE, 8, new SampleBank(), undefined, running.running())
    // Held at its gate: every part before the install made, the sounding voice among them, the voice a note takes (1) and a spare (8).
    let open = false
    build.gate = () => open
    build.complete()
    expect(build.waiting).toBe(true)
    expect([...build.order]).toEqual([0, 1, 8])
    // Two notes (nothing restricts this running pool: no owner's gate asked it to): one in the voice built to take it, one in a voice
    // the build has not built.
    running.noteOn(52, 0.8)
    running.noteOn(55, 0.8)
    running.render(BLOCK)
    expect(running.voiceNotes().map(({ slot }) => slot)).toEqual([0, 1, 2])
    open = true
    build.advance(Number.POSITIVE_INFINITY)
    expect(build.ready).toBe(true)
    // The voice that sounds now, then a voice a note takes again.
    expect([...build.order]).toEqual([0, 1, 8, 2, 3])
    expect([...build.built].slice(0, 4)).toEqual([1, 1, 1, 1])
  })

  it('sets made after the install reach the voices built later: their notes play as an instrument built at once with the same sets', () => {
    const routed = (): Patch => ({
      ...voicePatch(),
      connections: [...voicePatch().connections, { id: 'r', from: { node: 'note', port: 'velocity' }, to: { node: 'filt', port: 'param:cutoff' }, role: 'route', depth: 0.1 }],
    })
    const [a, c] = [8, null].map((budget) => {
      const engine = new Engine(RATE)
      addInstrument(engine, routed(), defaultVoiceSettings(8))
      render(engine, 4)
      engine.setBuildBudget(budget)
      return engine
    }) as [Engine, Engine]
    for (const engine of [a, c]) engine.apply(setVoices(defaultVoiceSettings(12)))
    // A is installed with its first voice; its others are built over the blocks after, C's at once.
    render(a, 1)
    render(c, 1)
    expect(a.building.count).toBe(1)
    const sets: EngineCommand[] = [
      { type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: 0.05 },
      { type: 'track/setRouteDepth', trackId: 't', graph: 'patch', wireId: 'r', depth: 0.6 },
    ]
    for (const engine of [a, c]) for (const set of sets) engine.apply(set)
    const blocks = renderBuilt(a).length / BLOCK
    expect(blocks).toBeGreaterThan(2)
    render(c, blocks)
    // Twelve notes, one in each voice but the spares: each plays the sets.
    for (const engine of [a, c]) for (let n = 0; n < 12; n++) engine.apply(noteOn(`n${n}`, 40 + n, 0.3 + n / 20))
    const heard = render(a, 40)
    expect(sameBits(heard, render(c, 40))).toBe(true)
    expect(Math.max(...heard.map(Math.abs))).toBeGreaterThan(0.01)
    // Every copy joined its targets once: a parameter's instances and a route's tables, one per copy of the 16 voices (12 and the spares).
    const automation = (instrumentOf(a) as unknown as { automation: { targets: Map<string, Map<string, { nodes: unknown[] }>>; routes: Map<string, { tables: unknown[] }> } }).automation
    expect(automation.targets.get('amp')!.get('gain')!.nodes).toHaveLength(12 + SPARE_VOICES)
    expect(new Set(automation.targets.get('amp')!.get('gain')!.nodes).size).toBe(12 + SPARE_VOICES)
    expect(automation.routes.get('r')!.tables).toHaveLength(12 + SPARE_VOICES)
  })

  it('a sample set after the install reaches the voices built later: their notes play it, as an instrument built at once', () => {
    const sampleA = { id: 'a'.repeat(64), sampleRate: RATE, channels: [new Float32Array(RATE).fill(0.5)] }
    const sampleB = { id: 'b'.repeat(64), sampleRate: RATE, channels: [new Float32Array(RATE).fill(-0.25)] }
    const patch = createSamplerPatch(sampleA.id)
    const sampler = patch.nodes.find((node) => node.type === 'sampler')!.id
    const [a, c] = [4, null].map((budget) => {
      const engine = new Engine(RATE)
      engine.apply({ type: 'sample/add', sample: sampleA })
      engine.apply({ type: 'sample/add', sample: sampleB })
      addInstrument(engine, patch, defaultVoiceSettings(6))
      render(engine, 4)
      engine.setBuildBudget(budget)
      return engine
    }) as [Engine, Engine]
    for (const engine of [a, c]) engine.apply(setVoices(defaultVoiceSettings(8)))
    render(a, 1)
    render(c, 1)
    expect(a.building.count).toBe(1)
    for (const engine of [a, c]) engine.apply({ type: 'track/setSample', trackId: 't', nodeId: sampler, sampleId: sampleB.id })
    const blocks = renderBuilt(a).length / BLOCK
    expect(blocks).toBeGreaterThan(2)
    render(c, blocks)
    for (const engine of [a, c]) for (let n = 0; n < 8; n++) engine.apply(noteOn(`n${n}`, 60 + n))
    const heard = render(a, 4)
    expect(sameBits(heard, render(c, 4))).toBe(true)
    // Sample B's level, in every voice: none plays A.
    expect(heard.slice(BLOCK).every((value) => value < 0)).toBe(true)
  })

  it('a change of the count dropped before its install gives the running pool back: its voices, and its spares laid out again', () => {
    const engine = track(16, Array.from({ length: 14 }, (_, n) => [`n${n}`, 40 + n] as const), BUILD_UNITS_PER_BLOCK)
    engine.apply(setVoices(defaultVoiceSettings(8)))
    // Its wait begins: the voices past the new pool fade out, and the running pool hands out only what it built.
    while (engine.building.lastInstallsBegun === 0) render(engine, 1)
    expect(engine.building.lastInstalls).toBe(0)
    expect(builtSlots(engine)).toEqual(Array.from({ length: 8 + SPARE_VOICES }, (_, slot) => slot))
    expect(instrumentOf(engine).voiceNotes().filter(({ fading }) => fading).map(({ slot }) => slot)).toEqual([12, 13])
    // Replaced by a build of the same count: nothing of the first is installed.
    engine.apply(setVoices(defaultVoiceSettings(16)))
    renderBuilt(engine)
    render(engine, 10)
    expect(builtSlots(engine)).toEqual(Array.from({ length: 16 + SPARE_VOICES }, (_, slot) => slot))
    // Sixteen notes sound at once: the spares held back, as a pool of sixteen has.
    for (const id of instrumentOf(engine).voiceNotes().map(({ pitch }) => `n${pitch - 40}`)) engine.apply(noteOff(id))
    render(engine, 200)
    expect(instrumentOf(engine).voiceNotes()).toEqual([])
    for (let n = 0; n < 16; n++) engine.apply(noteOn(`m${n}`, 50 + n, 0.5))
    render(engine, 2)
    expect(instrumentOf(engine).voiceNotes().filter(({ fading }) => !fading)).toHaveLength(16)
    engine.apply(noteOn('more', 70, 0.5))
    render(engine, 1)
    expect(instrumentOf(engine).voiceNotes().filter(({ fading }) => fading)).toHaveLength(1)
  })

  it('an install that throws is dropped as a failed build: the running instrument plays on, the duck comes back up, the pool is its own', () => {
    const engine = track(8, [['a', 45]], 4)
    const heard = { ...voicePatch(), connections: [...voicePatch().connections, ...noteGraphFrom([], ['note.velocity>filt.param:cutoff']).connections] }
    const adopt = vi.spyOn(Instrument.prototype, 'adopt').mockImplementationOnce(() => {
      throw new Error('adopt threw')
    })
    try {
      engine.apply({ type: 'track/setPatch', trackId: 't', patch: heard })
      render(engine, 40)
    } finally {
      adopt.mockRestore()
    }
    const owner = runtime(engine) as unknown as { pendingInstrument: unknown; duck: { silent: boolean } }
    expect(engine.building.failures).toBe(1)
    expect(owner.pendingInstrument).toBeNull()
    expect(owner.duck.silent).toBe(false)
    expect(builtSlots(engine)).toEqual(Array.from({ length: 8 + SPARE_VOICES }, (_, slot) => slot))
    expect(Math.max(...render(engine, 4).map(Math.abs))).toBeGreaterThan(0.05)
  })

  it('a new track’s insert graph installs in the block its instrument does: the instrument’s other voices take what is left after it', () => {
    const engine = new Engine(RATE)
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    addInstrument(engine, voicePatch(), defaultVoiceSettings(32))
    render(engine, 1)
    expect(engine.building.lastInstalls).toBe(2)
    expect((runtime(engine) as unknown as { holding: boolean }).holding).toBe(false)
    expect(engine.building.count).toBe(1)
  })

  it('a track removed while its other voices are built leaves no build behind', () => {
    const engine = track(32, [['a', 45]])
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
    while (engine.building.lastInstalls === 0) render(engine, 1)
    expect(engine.building.count).toBe(1)
    engine.apply({ type: 'track/remove', trackId: 't' })
    expect(engine.building.count).toBe(0)
    expect(() => render(engine, 10)).not.toThrow()
  })

  it('a second structural command while the other voices are built replaces that build: the latest is installed, the notes go on, all voices built', () => {
    const [edited, twin] = twins(defaultVoiceSettings(8), 12)
    edited.apply(setVoices(defaultVoiceSettings(16)))
    const out: number[] = []
    while (edited.building.lastInstalls === 0) out.push(...render(edited, 1))
    out.push(...render(edited, 2))
    expect(edited.building.count).toBe(1)
    const partly = builtSlots(edited)
    expect(partly.length).toBeLessThan(16 + SPARE_VOICES)
    // The second: an edit nobody hears, over the instrument that runs, whose unbuilt voices are new in it. The first build's voices
    // stop being built: one build is left, the new one.
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: loose() })
    expect(edited.building.count).toBe(1)
    let most = 0
    let installs = 0
    while (edited.building.count > 0) {
      out.push(...render(edited, 1))
      most = Math.max(most, edited.building.lastUnits)
      installs += edited.building.lastInstalls
    }
    expect(installs).toBe(1)
    expect(most).toBeLessThanOrEqual(12)
    expect(builtSlots(edited)).toEqual(Array.from({ length: 16 + SPARE_VOICES }, (_, slot) => slot))
    expect(instrumentOf(edited).plan.voice.nodes.some(({ id }) => id === 'loose')).toBe(true)
    // The chord went on through both, bit for bit as the unedited render.
    expect(sameBits(Float32Array.from(out), render(twin, out.length / BLOCK))).toBe(true)
    expect(sameBits(render(edited, 20), render(twin, 20))).toBe(true)
    for (let n = 0; n < 16; n++) edited.apply(noteOn(`n${n}`, 40 + n))
    render(edited, 2)
    expect(instrumentOf(edited).voiceNotes().filter(({ fading }) => !fading)).toHaveLength(16)
  })
})

describe('the first notes after an install with a budget (I4a decision 11)', () => {
  /**
   * The edits, each a voice node of every voice replaced by a new one of another id (the same settings): the LFO wired to nothing (not
   * heard: installed as soon as it is built, at full level), or the filter (heard: the install waits at the bottom of the duck).
   */
  const EDITS = { unheard: () => longVoice('filt', 'loose_b'), heard: () => longVoice('filt_b') } as const
  type EditKind = keyof typeof EDITS
  const edit = (kind: EditKind): EngineCommand => ({ type: 'track/setPatch', trackId: 't', patch: EDITS[kind]() })
  const make = (budget: number | null): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, longVoice(), defaultVoiceSettings(32))
    for (const [id, pitch] of CHORD) engine.apply(noteOn(id, pitch, 0.8))
    render(engine, 40)
    engine.setBuildBudget(budget)
    return engine
  }
  /** The block of the install after the edit, counted from 1 (it renders with the new instrument); 0 when installed in the command. */
  const installBlock = (budget: number | null, kind: EditKind): number => {
    const engine = make(budget)
    engine.apply(edit(kind))
    if (engine.building.count === 0) return 0
    let blocks = 1
    for (render(engine, 1); engine.building.lastInstalls === 0; blocks++) render(engine, 1)
    return blocks
  }
  /**
   * The edit, then `notes` played in the first block the new instrument renders (before its render), then that block: the render from
   * the edit on, the block it starts at, and the engine, to render on.
   */
  const run = (budget: number | null, kind: EditKind, notes: ReadonlyArray<readonly [string, number]>): { out: Float32Array; readonly engine: Engine; readonly at: number } => {
    const at = installBlock(budget, kind)
    const engine = make(budget)
    engine.apply(edit(kind))
    const out = [...render(engine, Math.max(0, at - 1))]
    for (const [id, pitch] of notes) engine.apply(noteOn(id, pitch, 0.8))
    out.push(...render(engine, 1))
    return { out: Float32Array.from(out), engine, at: Math.max(0, at - 1) }
  }
  /** `run`'s render with `blocks` more. */
  const more = (r: ReturnType<typeof run>, blocks = 30): Float32Array => Float32Array.from([...r.out, ...render(r.engine, blocks)])
  /** `a − b` before the master's soft clip (`Math.atanh`), the samples from `from` on. */
  const minus = (a: Float32Array, b: Float32Array, from = 0): Float32Array => Float32Array.from({ length: a.length - from }, (_, i) => Math.atanh(a[from + i] as number) - Math.atanh(b[from + i] as number))
  /** The largest second difference, in dBFS, of a signal taken before the soft clip already. */
  const secondOf = (signal: Float32Array): number => {
    let largest = 0
    for (let i = 2; i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
    return 20 * Math.log10(largest)
  }
  const playing = (engine: Engine) => instrumentOf(engine).voiceNotes().map(({ slot, pitch, fading }) => [slot, pitch, fading])

  it.each(['unheard', 'heard'] as const)('%s edit: a note in the install’s first block takes a free voice, the slot a fully built instrument gives it, and plays the same; the chord goes on', (kind) => {
    const plain = run(BUILD_UNITS_PER_BLOCK, kind, [])
    const noted = run(BUILD_UNITS_PER_BLOCK, kind, [['x', 60]])
    expect(noted.at).toBeGreaterThan(0)
    // Built before the install: the chord's three voices, the voice a note takes (slot 3) and a spare (slot 32); the install's block
    // builds no other whole voice.
    expect(builtSlots(noted.engine)).toEqual([0, 1, 2, 3, 32])
    expect(playing(noted.engine)).toEqual([[0, 48, false], [1, 52, false], [2, 55, false], [3, 60, false]])
    // Its difference from the render without it is the note alone: no held voice cut (the steal's bound, as the rows above take it).
    const alone = minus(more(noted), more(plain))
    expect(secondOf(alone)).toBeLessThan(-60)
    expect(Math.max(...alone.map(Math.abs))).toBeGreaterThan(0.01)
    // An instrument built at once (no budget): the same slot, and the same note, sample for sample from the install's block on.
    const whole = run(null, kind, [['x', 60]])
    const wholePlain = run(null, kind, [])
    expect(playing(whole.engine)).toEqual([[0, 48, false], [1, 52, false], [2, 55, false], [3, 60, false]])
    const ours = minus(more(noted, 0), more(plain, 0), noted.at * BLOCK)
    const theirs = minus(more(whole), more(wholePlain), whole.at * BLOCK).slice(0, ours.length)
    expect(theirs.length).toBe(ours.length)
    expect(Math.max(...ours.map((value, i) => Math.abs(value - (theirs[i] as number))))).toBeLessThan(1e-6)
  })

  it.each(['unheard', 'heard'] as const)('%s edit: a second note in that block steals a held voice, which fades out over 3 ms in the spare built before the install, under the steal’s bound', (kind) => {
    const plain = run(BUILD_UNITS_PER_BLOCK, kind, [])
    const two = run(BUILD_UNITS_PER_BLOCK, kind, [['x', 60], ['y', 62]])
    // The oldest held voice that is neither the lowest nor the highest (52, slot 1) fades out; the note takes the spare's place.
    expect(playing(two.engine)).toEqual([[0, 48, false], [1, 52, true], [2, 55, false], [3, 60, false], [32, 62, false]])
    expect(secondOf(minus(more(two), more(plain)))).toBeLessThan(-60)
  })
})

describe('nothing a note does holds an install whose wait has begun (ADR-0010 rule 2: a dip lasts 10 ms and at most a block more)', () => {
  /** `patch` (the long voice) at `voices`, `held` notes held (and those listed in `release` let go and ended), the worklet's budget set. */
  const make = (voices: VoiceSettings, held: number, release: readonly number[] = [], patch: Patch = longVoice()): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, patch, voices)
    for (let n = 0; n < held; n++) engine.apply(noteOn(`n${n}`, 40 + n, 0.8))
    render(engine, 40)
    for (const n of release) engine.apply(noteOff(`n${n}`))
    render(engine, release.length > 0 ? 400 : 0)
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    return engine
  }
  /**
   * `change` applied, then blocks until its install, with a note at the start of every block from the one its wait began in (`notes`):
   * the block it installs in, the block its wait began in, the notes played meanwhile and the blocks heard as silence (peak under 1e-4).
   */
  const waitOf = (engine: Engine, change: EngineCommand, notes: boolean) => {
    engine.apply(change)
    let blocks = 0
    let began = -1
    let played = 0
    let silent = 0
    while (engine.building.lastInstalls === 0 && blocks < 500) {
      if (began < 0 && engine.building.lastInstallsBegun > 0) began = blocks
      if (notes && began >= 0) engine.apply(noteOn(`w${played}`, 60 + (played++ % 12), 0.8))
      if (Math.max(...render(engine, 1).map(Math.abs)) < 1e-4) silent++
      blocks++
    }
    return { blocks, began, played, silent }
  }

  /**
   * The long voice's amp also into a shared delay with feedback whose output nobody hears, through a gain of 0.5 when `gain`: the gain
   * put in is not heard, so its install does not duck, and waits for the kept delay's changed input to fade down.
   */
  const echoVoice = (gain: boolean): Patch => {
    const base = longVoice()
    return {
      nodes: [...base.nodes, ...(gain ? [{ id: 'g', type: 'gain', x: 0, y: 0, params: { gain: 0.5 } }] : []), { id: 'echo', type: 'delay', x: 0, y: 0, params: { time: 0.2, feedback: 0.9, mix: 1 } }],
      connections: [...base.connections, ...noteGraphFrom([], gain ? ['amp.out>g.in', 'g.out>echo.in'] : ['amp.out>echo.in']).connections],
    }
  }

  /** The long voice through a *Pan* at 0.3 before its delay: stereo whatever the spread, so a spread across 0 rebuilds no insert graph. */
  const pannedVoice = (): Patch => {
    const base = longVoice()
    const into = base.connections.filter(({ from, to }) => !(from.node === 'u39' && to.node === 'room'))
    return {
      nodes: [...base.nodes, { id: 'p', type: 'pan', x: 0, y: 0, params: { pan: 0.3 } }],
      connections: [...into, ...noteGraphFrom([], ['u39.out>p.in', 'p.out>room.in']).connections],
    }
  }

  it.each([
    // Heard: it waits at the bottom of its duck. The chord's three voices sound; the voice a note takes is slot 3, the spare slot 32.
    ['a heard edit (the duck)', () => make(defaultVoiceSettings(32), 3), { type: 'track/setPatch', trackId: 't', patch: longVoice('filt_b') } as EngineCommand],
    // 16 to 8 with slots 0, 1, 12 and 13 sounding: it waits for 12 and 13, past the new pool's twelve, to fade out; the voice a note
    // takes is slot 2.
    ['a change of the count (the voices letting go)', () => make(defaultVoiceSettings(16), 14, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]), setVoices(defaultVoiceSettings(8))],
    // 4 lanes to 3 at 8 voices: it waits for the lane taken away to ramp down over 10 ms, four blocks; a voice of three lanes is three
    // blocks of the budget.
    ['a change of the lanes (their ramp down)', () => make(withLanes(8, 4), 2), setVoices(withLanes(8, 3))],
    // Not heard: a gain put before a kept delay nobody hears; it waits for the delay's changed input to fade down over 5 ms.
    ['an unheard edit (a kept delay\'s input fading down)', () => make(defaultVoiceSettings(32), 3, [], echoVoice(false)), { type: 'track/setPatch', trackId: 't', patch: echoVoice(true) } as EngineCommand],
    // A spread taken to 0 at 8 voices of three lanes, a stereo voice: it waits for the lanes' pans to ramp to the centre over 10 ms.
    ['a spread taken to 0 (the pans to the centre)', () => make(withLanes(8, 3, 0.5), 2, [], pannedVoice()), setVoices(withLanes(8, 3, 0))],
  ] as const)('%s: a note in every block of the wait leaves the install where it was, with no more silence', (_, engine, change) => {
    const quiet = waitOf(engine(), change, false)
    const busy = waitOf(engine(), change, true)
    expect(quiet.began).toBeGreaterThanOrEqual(0)
    expect(busy.began).toBe(quiet.began)
    // The notes took the voice a note takes, then stole: the install still comes at its own block.
    expect(busy.played).toBeGreaterThanOrEqual(1)
    expect(busy.blocks).toBe(quiet.blocks)
    expect(busy.silent).toBe(quiet.silent)
  })
})
