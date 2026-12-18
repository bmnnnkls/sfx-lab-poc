import { describe, expect, it } from 'vitest'
import type { DspNode } from '../dsp'
import { AGE, MASTER_IN_TYPE } from '../dsp'
import { type Instrument, compileInstrumentPlan } from '../instrument'
import { type ModuleDefinition, type Patch, type PatchConnection, type PatchNode, createDefaultFxGraph, createDefaultMasterGraph, createDefaultNoteGraph, createDefaultReturnGraph, flattenPatch, noteGraphFrom } from '../patch'
import { type EndLayout, defaultVoiceSettings } from '../project'
import { TUNING_KEYS, tuningDataOf } from '../tuning'
import type { EngineCommand } from './commands'
import { Engine } from './engine'
import { BUILD_UNITS_PER_BLOCK } from './graph-builds'
import type { TrackRuntime } from './track-runtime'

/*
 * The install by identity and the duck (ADR-0010 rules 3 and 4, I4a step 3): a structural edit installs its plan over the running
 * graph, a kept node's instances moving with their state, so held notes go on and tails ring on; an edit of a heard node ducks the
 * output of the graph that swaps for 5 ms either side of the install. The engines here build at once (no budget), as the tests and
 * the bounce do: the install still waits for the duck when the graph has played. The figures each check measured are in the I4a
 * plan's ledger.
 */

const RATE = 48000
const BLOCK = 128

const route = (id: string, from: string, to: string, depth = 0): PatchConnection => {
  const [fromNode, fromPort] = from.split('.') as [string, string]
  const [toNode, toPort] = to.split('.') as [string, string]
  return { id, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort }, role: 'route', depth }
}
const withRoutes = (patch: Patch, routes: readonly PatchConnection[]): Patch => ({ ...patch, connections: [...patch.connections, ...routes] })
/** The patch with more wires, given as `from.port>to.port`. */
const withWires = (patch: Patch, wires: readonly string[]): Patch => ({ ...patch, connections: [...patch.connections, ...noteGraphFrom([], wires).connections] })

const noteOn = (noteId: string, pitch: number, velocity = 1, trackId = 't'): EngineCommand => ({ type: 'track/noteOn', trackId, note: { sourceId: 'keys', channel: 0, noteId }, pitch, velocity })
const noteOff = (noteId: string, trackId = 't'): EngineCommand => ({ type: 'track/noteOff', trackId, note: { sourceId: 'keys', channel: 0, noteId } })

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

const sameBits = (a: Float32Array, b: Float32Array): boolean => {
  const x = new Int32Array(a.buffer, a.byteOffset, a.length)
  const y = new Int32Array(b.buffer, b.byteOffset, b.length)
  return x.length === y.length && x.every((bits, i) => bits === y[i])
}

/** The largest second difference, |x[n] − 2x[n−1] + x[n−2]|, in dBFS: a step or a corner shows there. */
const secondDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 2; i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return 20 * Math.log10(largest)
}

const runtime = (engine: Engine, trackId = 't'): TrackRuntime => (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get(trackId) as TrackRuntime
const instrumentOf = (engine: Engine, trackId = 't'): Instrument => runtime(engine, trackId).effectivePatch() as Instrument

/** Each node's instances in an insert graph that runs, by id. */
const fxRuns = (engine: Engine, trackId = 't'): Map<string, readonly DspNode[]> => {
  const graph = (runtime(engine, trackId) as unknown as { fx: { running: { running(): { stage: { nodes: ReadonlyArray<{ id: string; runs: readonly DspNode[] }> } } } } }).fx.running
  return new Map(graph.running().stage.nodes.map((node) => [node.id, node.runs]))
}

/** The same instances, object by object (`toEqual` would take two instances of one type in the same state for the same). */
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

/** Each sounding voice's slot and its instances of `nodeId` in every lane. */
const instances = (instrument: Instrument, nodeId: string): Array<{ readonly slot: number; readonly runs: readonly DspNode[] }> =>
  instrument.voiceNotes().map(({ slot }) => ({ slot, runs: instrument.running().copies[slot]!.flatMap((stage) => stage.byId.get(nodeId)!.runs) }))

/** A sine at `waveform` 0 through a filter and an enveloped gain in the voice, a spare gain wired to nothing, then a shared delay (dry) into the Output. */
const voicePatch = (): Patch =>
  noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'filt', type: 'filter', params: { cutoff: 9000 } },
      { id: 'env', type: 'envelope', params: { attack: 0.02, decay: 0.3, sustain: 0.6, release: 0.05 } },
      { id: 'amp', type: 'gain', params: { gain: 0.2 } },
      { id: 'spare', type: 'gain' },
      { id: 'k', type: 'control', params: { value: 0.5 } },
      { id: 'room', type: 'delay', params: { time: 0.05, feedback: 0.3, mix: 0.2 } },
      { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>room.in', 'room.out>out.in'],
  )

const addInstrument = (engine: Engine, patch: Patch, fx: Patch = createDefaultFxGraph(), voices = 4, trackId = 't'): void =>
  engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 1, voices: defaultVoiceSettings(voices) })

/** Two engines with the same track and the same chord held: one to edit, its twin not. */
const twins = (patch: Patch, fx?: Patch): [Engine, Engine] =>
  [0, 1].map(() => {
    const engine = new Engine(RATE)
    addInstrument(engine, patch, fx)
    for (const [id, pitch] of [['c', 48], ['e', 52], ['g', 55]] as const) engine.apply(noteOn(id, pitch, 0.8))
    render(engine, 40)
    return engine
  }) as [Engine, Engine]

describe('held notes', () => {
  it('a wire added to an unconnected node: the chord goes on bit for bit as the unedited render, and its note-offs release it', () => {
    const [edited, twin] = twins(voicePatch())
    const before = instrumentOf(edited)
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: withWires(voicePatch(), ['osc.out>spare.in']) })
    expect(instrumentOf(edited)).not.toBe(before)
    expect(sameBits(render(edited, 20), render(twin, 20))).toBe(true)
    for (const engine of [edited, twin]) for (const id of ['c', 'e', 'g']) engine.apply(noteOff(id))
    expect(sameBits(render(edited, 200), render(twin, 200))).toBe(true)
    expect(instrumentOf(edited).voiceNotes()).toEqual([])
  })

  it('a kept filter whose input sums two sources goes on bit for bit under an edit off its path: no fade where every source goes on', () => {
    // Two oscillators into the filter's input: a sum, whose sources (not its target) say whether the input changed.
    const summed = (): Patch => ({
      nodes: [...voicePatch().nodes, { id: 'osc2', type: 'oscillator', x: 0, y: 0, params: { waveform: 1 } }],
      connections: [...voicePatch().connections, ...noteGraphFrom([], ['note.pitch>osc2.param:pitch', 'osc2.out>filt.in']).connections],
    })
    const [edited, twin] = twins(summed())
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: withWires(summed(), ['osc.out>spare.in']) })
    expect(sameBits(render(edited, 20), render(twin, 20))).toBe(true)
  })

  it.each([
    ['a voice node', withRoutes(voicePatch(), [route('r', 'note.velocity', 'filt.param:cutoff')])],
    ['a shared node', withRoutes(voicePatch(), [route('r', 'k.out', 'room.param:mix')])],
  ] as const)('a wire added to %s: the chord goes on under one dip, every envelope and oscillator going on from its state, every voice keeping its note and age', (_, edit) => {
    const [edited, twin] = twins(voicePatch())
    const osc = instances(instrumentOf(edited), 'osc')
    const env = instances(instrumentOf(edited), 'env')
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: edit })
    const heard = render(edited, 20)
    const unedited = render(twin, 20)
    expect(sameBits(heard, unedited)).toBe(false)
    // Kept: the same instances, moved into the new instrument, in the same voices.
    for (const [nodeId, was] of [['osc', osc], ['env', env]] as const) {
      const now = instances(instrumentOf(edited), nodeId)
      expect(now.map(({ slot }) => slot)).toEqual(was.map(({ slot }) => slot))
      now.forEach(({ runs }, k) => expectSame(runs, was[k]!.runs, nodeId))
    }
    // And their state is the twin's, bit for bit: no envelope restarted, no oscillator lost its phase.
    for (const nodeId of ['osc', 'env']) {
      const ours = instances(instrumentOf(edited), nodeId).map(({ runs }) => runs.map(stateOf))
      const theirs = instances(instrumentOf(twin), nodeId).map(({ runs }) => runs.map(stateOf))
      expect(ours, nodeId).toEqual(theirs)
    }
    expect(instrumentOf(edited).voiceNotes()).toEqual(instrumentOf(twin).voiceNotes())
    for (const { slot } of instrumentOf(edited).voiceNotes()) expect(instrumentOf(edited).laneFacts(slot)[0]![AGE]).toBe(instrumentOf(twin).laneFacts(slot)[0]![AGE])
    // The note-offs release the same voices, and both fall silent.
    for (const engine of [edited, twin]) for (const id of ['c', 'e', 'g']) engine.apply(noteOff(id))
    render(edited, 100)
    render(twin, 100)
    expect(instrumentOf(edited).voiceNotes()).toEqual(instrumentOf(twin).voiceNotes())
    render(edited, 300)
    expect(instrumentOf(edited).voiceNotes()).toEqual([])
  })
})

/** A track's insert graph: its sound through a reverb. */
const reverbGraph = (): Patch =>
  noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { size: 0.9, decay: 0.9, mix: 1 } }, { id: 'out', type: 'trackOut' }],
    ['in.out>rev.in', 'rev.out>out.in'],
  )

/** A short note into the reverb, released, its tail ringing: the engine's next blocks are the tail alone. */
const ringing = (): Engine => {
  const engine = new Engine(RATE)
  addInstrument(engine, voicePatch(), reverbGraph())
  engine.apply(noteOn('n', 60))
  render(engine, 20)
  engine.apply(noteOff('n'))
  render(engine, 40)
  return engine
}

/** The frames where `a` and `b` differ: the first, the last, and whether `a` stayed at or under `b` in level there (a dip). */
const dipOf = (a: Float32Array, b: Float32Array): { readonly first: number; readonly last: number; readonly under: boolean } => {
  let first = -1
  let last = -1
  let under = true
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue
    if (first < 0) first = i
    last = i
    if (Math.abs(a[i] as number) > Math.abs(b[i] as number) + 1e-9) under = false
  }
  return { first, last, under }
}

describe('tails', () => {
  it("a reverb's tail in an insert graph, under an edit off its path, is the unedited render bit for bit, with no duck", () => {
    const edited = ringing()
    const twin = ringing()
    const rev = fxRuns(edited).get('rev')
    edited.apply({ type: 'track/setFx', trackId: 't', graph: { ...reverbGraph(), nodes: [...reverbGraph().nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] } })
    const tail = render(edited, 200, true)
    expect(sameBits(tail, render(twin, 200, true))).toBe(true)
    expect(Math.max(...tail.map(Math.abs))).toBeGreaterThan(1e-3)
    // Kept: the same instance, its buffers ringing on.
    expectSame(fxRuns(edited).get('rev'), rev, 'rev')
  })

  it('under an edit on its path it dips once, 10 ms and at most a block more, and goes on from its state', () => {
    const edited = ringing()
    const twin = ringing()
    // A gain of 1 put between the reverb and the output: the output's wiring changes, so the install ducks; the reverb is kept.
    const onPath = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { size: 0.9, decay: 0.9, mix: 1 } }, { id: 'unity', type: 'gain', params: { gain: 1 } }, { id: 'out', type: 'trackOut' }],
      ['in.out>rev.in', 'rev.out>unity.in', 'unity.out>out.in'],
    )
    edited.apply({ type: 'track/setFx', trackId: 't', graph: onPath })
    const tail = render(edited, 200)
    const unedited = render(twin, 200)
    const dip = dipOf(tail, unedited)
    // One dip, starting with the block after the edit: 240 frames down, the block edge, 240 frames up.
    expect(dip.first).toBe(0)
    expect(dip.under).toBe(true)
    const length = dip.last - dip.first + 1
    expect(length).toBeGreaterThanOrEqual(2 * 240)
    expect(length).toBeLessThanOrEqual(2 * 240 + BLOCK)
    // After it, the tail is the unedited one bit for bit: the reverb's buffers went on.
    expect(sameBits(tail.subarray(dip.last + 1), unedited.subarray(dip.last + 1))).toBe(true)
    expect(Math.max(...tail.subarray(dip.last + 1).map(Math.abs))).toBeGreaterThan(1e-3)
  })
})

/** A module of one gain, and a second definition that adds a filter after it: what a module's edit sends, flattened. */
const moduleOf = (filtered: boolean): ModuleDefinition => ({
  id: 'trim',
  name: 'Trim',
  patch: filtered
    ? noteGraphFrom([{ id: 'g', type: 'gain', params: { gain: 1 } }, { id: 'f', type: 'filter', params: { cutoff: 16000 } }], ['g.out>f.in'])
    : noteGraphFrom([{ id: 'g', type: 'gain', params: { gain: 1 } }], []),
  inputs: [{ id: 'g:in', label: 'In', inner: { node: 'g', port: 'in' } }],
  outputs: [{ id: filtered ? 'f:out' : 'g:out', label: 'Out', inner: { node: filtered ? 'f' : 'g', port: 'out' } }],
  knobs: [],
})

/**
 * A 110 Hz sine (the note 45) at −20 dBFS through a gain and a module use, into the Output; a second gain into it too, with nothing
 * into it. Flattened with the module's first or second definition.
 */
const sinePatch = (options: { filtered?: boolean; edit?: (nodes: PatchNode[], wires: string[]) => void } = {}): Patch => {
  const nodes: PatchNode[] = noteGraphFrom(
    [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'amp', type: 'gain', params: { gain: 0.1 } },
      { id: 'amp2', type: 'gain', params: { gain: 0.05 } },
      { id: 'out', type: 'output' },
    ],
    [],
  ).nodes.concat({ id: 'trim', type: 'module', moduleId: 'trim', x: 0, y: 0, params: {} } as PatchNode)
  const wires = ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'amp2.out>out.in']
  options.edit?.(nodes, wires)
  const connections = [
    ...noteGraphFrom([], wires).connections,
    { id: 'into-trim', from: { node: 'amp', port: 'out' }, to: { node: 'trim', port: 'g:in' } },
    { id: 'from-trim', from: { node: 'trim', port: options.filtered ? 'f:out' : 'g:out' }, to: { node: 'out', port: 'in' } },
  ]
  return flattenPatch({ nodes, connections }, [moduleOf(options.filtered === true)])
}

/** The insert graph of the sine's track: a reverb, dry. */
const dryReverb = (spread = 0, mix = 0): Patch =>
  noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { mix, spread } }, { id: 'out', type: 'trackOut' }], ['in.out>rev.in', 'rev.out>out.in'])

/** The track's sound dry to the output, and through a wet reverb to the return `r` by a *Send* at 0.1. */
const sendReverb = (spread = 0): Patch =>
  withWires(
    noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { mix: 1, spread } }, { id: 'send', type: 'send', params: { amount: 0.1 }, trackId: 'r' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']),
    ['in.out>rev.in', 'rev.out>send.in'],
  )

/** `dryReverb` and a *Send* of the track's sound to the return `r` at 0.1 (the output stays near −20 dBFS), halved by a gain on its way when `halved`. */
const sentReverb = (spread = 0, halved = false): Patch => {
  const graph = dryReverb(spread)
  const send: PatchNode = { id: 'send', type: 'send', x: 0, y: 0, params: { amount: 0.1 }, trackId: 'r' }
  const half: PatchNode = { id: 'half', type: 'gain', x: 0, y: 0, params: { gain: 0.5 } }
  return withWires({ ...graph, nodes: [...graph.nodes, send, ...(halved ? [half] : [])] }, halved ? ['in.out>half.in', 'half.out>send.in'] : ['in.out>send.in'])
}

const replaceNode = (nodes: PatchNode[], id: string, by: (node: PatchNode) => PatchNode): void => {
  const at = nodes.findIndex((node) => node.id === id)
  nodes[at] = by(nodes[at] as PatchNode)
}

/** Each kind of edit, and the insert graph the track starts with when it isn't `sentReverb()`. */
const EDITS: ReadonlyArray<readonly [string, EngineCommand, Patch?]> = [
  ['a wire', { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (_, wires) => wires.push('osc.out>amp2.in') }) }],
  ['a node added', { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes, wires) => {
    nodes.push({ id: 'more', type: 'gain', x: 0, y: 0, params: { gain: 0.5 } })
    wires.push('osc.out>more.in', 'more.out>amp2.in')
  } }) }],
  ['a node removed', { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes, wires) => {
    nodes.splice(nodes.findIndex((node) => node.id === 'amp2'), 1)
    wires.splice(wires.indexOf('amp2.out>out.in'), 1)
  } }) }],
  ['a node retyped', { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => replaceNode(nodes, 'amp2', (node) => ({ ...node, type: 'filter', params: {} })) }) }],
  ['a structural parameter', { type: 'track/setFx', trackId: 't', graph: sentReverb(0.5) }],
  // A rebuilt reverb fed the sine already sounding: without its input faded in, its first echo replays the step, about 65 ms on.
  ['a structural parameter (a wet reverb)', { type: 'track/setFx', trackId: 't', graph: dryReverb(0.5, 0.5) }, dryReverb(0, 0.5)],
  ['a structural parameter (a wet reverb behind a Send)', { type: 'track/setFx', trackId: 't', graph: sendReverb(0.5) }, sendReverb()],
  ['a channel override', { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => replaceNode(nodes, 'amp', (node) => ({ ...node, channels: 2 })) }) }],
  ['a layout', { type: 'track/setLayout', trackId: 't', layout: 'mono' as EndLayout, graph: sentReverb() }],
  ["a Send's path (a node added on it)", { type: 'track/setFx', trackId: 't', graph: sentReverb(0, true) }],
  ["a module's definition", { type: 'track/setPatch', trackId: 't', patch: sinePatch({ filtered: true }) }],
]

describe('no click', () => {
  it.each(EDITS.map(([name, edit, fx]): [string, EngineCommand, Patch | undefined] => [name, edit, fx]))('%s on a 110 Hz sine at −20 dBFS: the largest second difference stays under −60 dBFS, 5120 frames on', (_, edit, fx) => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1 })
    addInstrument(engine, sinePatch(), fx ?? sentReverb())
    engine.apply({ type: 'master/setFx', graph: createDefaultMasterGraph() })
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    const steady = render(engine, 20)
    engine.apply(edit)
    // From the block before the edit's first: the frames on both sides of its edge.
    const swapped = Float32Array.from([...steady.subarray(-BLOCK), ...render(engine, 40)])
    // The sine alone: about −93.7 dBFS (−89 with a wet reverb's own tail). The duck's corners, 0.1 × 1/240 a frame, about −67.6;
    // where two ramps end together (a fade-in and the duck, or the instrument's duck and its insert graph's), twice that, about −61.
    // Every row reads its largest at the dip's end, 10.3 ms on; a kept node's input fading down with the duck doubles its start.
    expect(secondDifference(steady)).toBeLessThan(fx === undefined ? -90 : -85)
    expect(secondDifference(swapped)).toBeLessThan(-60)
    expect(Math.max(...swapped.subarray(-BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
    expect(engine.building.count).toBe(0)
  })
})

/** Each node's instances in every stage and voice copy of an instrument, by id. */
const instrumentRuns = (instrument: Instrument): Map<string, DspNode[]> => {
  const { global, shared, copies } = instrument.running()
  const found = new Map<string, DspNode[]>()
  for (const stage of [global, shared, ...copies.flat()]) for (const node of stage.nodes) found.set(node.id, [...(found.get(node.id) ?? []), ...node.runs])
  return found
}

describe('that node alone', () => {
  // The delay has no structural maximum here (its line is a fixed length): the reverb's spread is the structural parameter of an effect.
  const effects = (spread: number): Patch =>
    noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'filt', type: 'filter' }, { id: 'rev', type: 'reverb', params: { mix: 0.3, spread } }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>filt.in', 'filt.out>rev.in', 'rev.out>g.in', 'g.out>out.in', 'l.out>g.param:gain'],
    )

  it('a changed structural parameter rebuilds that node and keeps every other instance, by identity, in an insert graph and in an instrument', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, withWires(voicePatch(), []), effects(0))
    engine.apply(noteOn('n', 60))
    render(engine, 10)
    const before = fxRuns(engine)
    engine.apply({ type: 'track/setFx', trackId: 't', graph: effects(0.5) })
    render(engine, 10)
    const after = fxRuns(engine)
    for (const [id, runs] of before) {
      if (id === 'rev') expect(after.get(id)![0]).not.toBe(runs[0])
      else expectSame(after.get(id), runs, id)
    }
    // The same in an instrument's shared stage, every voice copy's instances kept.
    const shared = (spread: number): Patch => {
      const patch = voicePatch()
      return noteGraphFrom(
        [...patch.nodes, { id: 'rev', type: 'reverb', x: 0, y: 0, params: { mix: 0.3, spread } }].filter((node) => node.id !== 'room'),
        ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>filt.in', 'filt.out>amp.in', 'env.out>amp.cv', 'amp.out>rev.in', 'rev.out>out.in'],
      )
    }
    const synth = new Engine(RATE)
    addInstrument(synth, shared(0))
    synth.apply(noteOn('n', 60))
    render(synth, 10)
    const was = instrumentRuns(instrumentOf(synth))
    synth.apply({ type: 'track/setPatch', trackId: 't', patch: shared(0.5) })
    render(synth, 10)
    const now = instrumentRuns(instrumentOf(synth))
    for (const [id, runs] of was) {
      if (id === 'rev') expect(now.get(id)![0]).not.toBe(runs[0])
      else expectSame(now.get(id), runs, id)
    }
  })

  it('a layout change keeps the nodes whose setup did not change', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, voicePatch(), noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain']))
    engine.apply({ type: 'track/setLayout', trackId: 't', layout: 'stereo', graph: noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain']) })
    engine.apply(noteOn('n', 60))
    render(engine, 10)
    const before = fxRuns(engine)
    expect(before.get('g')).toHaveLength(1)
    engine.apply({ type: 'track/setLayout', trackId: 't', layout: 'mono', graph: noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain']) })
    render(engine, 10)
    const after = fxRuns(engine)
    // The LFO and the gain run at one channel either way (a mono instrument): kept. *Track out* takes the track's layout: rebuilt.
    expectSame(after.get('l'), before.get('l'), 'l')
    expectSame(after.get('g'), before.get('g'), 'g')
    expect(after.get('out')![0]).not.toBe(before.get('out')![0])
  })
})

describe('the install', () => {
  it('a new voice-stage envelope attacks under a held note', () => {
    const plain = (): Patch => noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'amp', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'amp.out>out.in'])
    const engine = new Engine(RATE)
    addInstrument(engine, plain())
    engine.apply(noteOn('held', 57))
    render(engine, 20)
    const patch = plain()
    const enveloped = withWires({ ...patch, nodes: [...patch.nodes, { id: 'env', type: 'envelope', x: 0, y: 0, params: { attack: 0.05, decay: 0.1, sustain: 1, release: 0.1 } }] }, ['note.gate>env.gate', 'env.out>amp.cv'])
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: enveloped })
    // Installed after the dip: the envelope is new, and its first block sees the held gate as a note-on.
    render(engine, 3)
    const [voice] = instances(instrumentOf(engine), 'env')
    const level = (): number => stateOf(voice!.runs[0]!).level as number
    const start = level()
    expect(start).toBeGreaterThan(0)
    expect(start).toBeLessThan(0.15)
    render(engine, 10)
    expect(level()).toBeGreaterThan(start * 3)
    render(engine, 20)
    expect(level()).toBeCloseTo(1, 3)
  })

  it('a build replaced during its fade-out leaves no step: the output comes back up and dips again for the one that replaced it', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), dryReverb())
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    engine.setBuildBudget(8)
    const heard: number[] = [...render(engine, 1)]
    engine.apply(EDITS[0]![1])
    // Built over a few blocks, then its install begins: the output starts to fade.
    let begun = 0
    while (begun === 0) {
      heard.push(...render(engine, 1))
      begun = engine.building.lastInstallsBegun
    }
    heard.push(...render(engine, 1))
    expect(engine.building.lastInstalls).toBe(0)
    // Replaced halfway down by a bigger edit, which takes some blocks to build: the output comes back up meanwhile.
    engine.apply(EDITS[1]![1])
    let installs = 0
    for (let i = 0; i < 60; i++) {
      heard.push(...render(engine, 1))
      installs += engine.building.lastInstalls
    }
    expect(installs).toBe(1)
    const signal = Float32Array.from(heard)
    expect(secondDifference(signal)).toBeLessThan(-60)
    // And back to full level, the second edit's: the sine and the gain added on top of it.
    expect(Math.max(...signal.subarray(-BLOCK).map(Math.abs))).toBeGreaterThan(0.11)
  })

  it('a knob turned between the two plans ramps, as `track/setParam` would set it there', () => {
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addInstrument(engine, sinePatch(), dryReverb())
      engine.apply(noteOn('a', 45))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    // An unheard node added (no duck), and the gain's stored value moved from 0.1 to 0.2.
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => {
      nodes.push({ id: 'loose', type: 'lfo', x: 0, y: 0, params: {} })
      replaceNode(nodes, 'amp', (node) => ({ ...node, params: { gain: 0.2 } }))
    } }) })
    twin.apply({ type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: 0.2 })
    const ramped = render(edited, 20)
    expect(sameBits(ramped, render(twin, 20))).toBe(true)
    // A ramp of the gain over 10 ms: its corners, about −73 dBFS; a step there would be the sine's own level.
    expect(secondDifference(ramped)).toBeLessThan(-60)
    expect(Math.max(...ramped.subarray(-BLOCK).map(Math.abs))).toBeGreaterThan(0.15)
  })

  it('the fallback (plans whose ids can not be matched) replaces the instrument whole: its notes end under one duck, and it is counted', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), dryReverb())
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    const before = render(engine, 1)
    const plan = compileInstrumentPlan(sinePatch(), { sampleRate: RATE })
    // A node twice: the ids can't be matched one to one.
    const contradicted = { ...plan, voice: { nodes: [...plan.voice.nodes, plan.voice.nodes[0]!] } }
    engine.apply({ type: 'track/setPatch', trackId: 't', plan: contradicted })
    const after = render(engine, 20)
    expect(engine.building.fallbacks).toBe(1)
    expect(instrumentOf(engine).voiceNotes()).toEqual([])
    const signal = Float32Array.from([...before, ...after])
    expect(secondDifference(signal)).toBeLessThan(-60)
    // One dip: down to silence over 5 ms, and silent from the install on.
    let silentFrom = -1
    for (let i = 0; i < after.length; i++) if (after[i] === 0 && silentFrom < 0) silentFrom = i
    expect(silentFrom).toBeGreaterThan(200)
    expect(silentFrom).toBeLessThanOrEqual(240)
    expect(after.subarray(silentFrom).every((value) => value === 0)).toBe(true)
  })

  it('a swap in the master ducks the mix once, 10 ms and at most a block more, then goes on as before', () => {
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addInstrument(engine, sinePatch(), dryReverb())
      engine.apply({ type: 'master/setFx', graph: createDefaultMasterGraph() })
      engine.apply(noteOn('a', 45))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    const master = createDefaultMasterGraph()
    const out = master.nodes.find((node) => node.type === 'trackOut')!.id
    const into = master.connections.find((wire) => wire.to.node === out)!
    // A gain of 1 put before the master's output: heard, so the master ducks.
    edited.apply({ type: 'master/setFx', graph: { nodes: [...master.nodes, { id: 'unity', type: 'gain', x: 0, y: 0, params: { gain: 1 } }], connections: [...master.connections.filter((wire) => wire !== into), { ...into, id: 'a', to: { node: 'unity', port: 'in' } }, { ...into, id: 'b', from: { node: 'unity', port: 'out' } }] } })
    const ducked = render(edited, 20)
    const unedited = render(twin, 20)
    const dip = dipOf(ducked, unedited)
    expect(dip.first).toBe(0)
    expect(dip.under).toBe(true)
    expect(dip.last - dip.first + 1).toBeLessThanOrEqual(2 * 240 + BLOCK)
    expect(dip.last - dip.first + 1).toBeGreaterThanOrEqual(2 * 240)
    expect(sameBits(ducked.subarray(dip.last + 1), unedited.subarray(dip.last + 1))).toBe(true)
  })
})

describe('values at the install', () => {
  it('a set made while the build is pending wins over the older value its plan stores, on the running graph at once and after the install', () => {
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addInstrument(engine, sinePatch(), dryReverb())
      engine.apply(noteOn('a', 45))
      render(engine, 40)
      engine.setBuildBudget(8)
      return engine
    }) as [Engine, Engine]
    // The plan stores the gain at 0.2; a knob sets 0.3 while it builds. The twin gets the knob alone.
    edited.apply({ type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => {
      nodes.push({ id: 'loose', type: 'lfo', x: 0, y: 0, params: {} })
      replaceNode(nodes, 'amp', (node) => ({ ...node, params: { gain: 0.2 } }))
    } }) })
    expect(edited.building.count).toBe(1)
    render(edited, 1)
    render(twin, 1)
    const knob: EngineCommand = { type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: 0.3 }
    edited.apply(knob)
    twin.apply(knob)
    let installs = 0
    for (let i = 0; i < 40; i++) {
      expect(sameBits(render(edited, 1), render(twin, 1)), `block ${i}`).toBe(true)
      installs += edited.building.lastInstalls
    }
    expect(installs).toBe(1)
  })

  it('a sample the new plan names on a kept sampler is set on its instance at the install', () => {
    const [A, B] = ['a'.repeat(64), 'b'.repeat(64)]
    const sampled = (sampleId: string, loose = false): Patch => {
      const graph = noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'one', type: 'constant' }, { id: 's', type: 'sampler' }, { id: 'out', type: 'trackOut' }, ...(loose ? [{ id: 'loose', type: 'lfo' }] : [])],
        ['in.out>out.in', 'one.out>s.gate', 's.out>out.in'],
      )
      return { ...graph, nodes: graph.nodes.map((node) => (node.id === 's' ? { ...node, sampleId } : node)) }
    }
    const engine = new Engine(RATE)
    for (const [id, level] of [[A, 0.1], [B, 0.4]] as const) engine.apply({ type: 'sample/add', sample: { id, sampleRate: RATE, channels: [new Float32Array(4 * RATE).fill(level)] } })
    addInstrument(engine, sinePatch(), sampled(A))
    render(engine, 40)
    const sampler = fxRuns(engine).get('s')![0]
    expect(render(engine, 1)[100]).toBeCloseTo(Math.tanh(0.1), 6)
    engine.apply({ type: 'track/setFx', trackId: 't', graph: sampled(B, true) })
    // The sampler is heard and plays another sample: the install ducks, and the new sample is heard once the dip is over.
    render(engine, 6)
    expect(fxRuns(engine).get('s')![0]).toBe(sampler)
    expect(render(engine, 1)[100]).toBeCloseTo(Math.tanh(0.4), 6)
  })
})

describe('the duck and the builds around it', () => {
  const sineTrack = (voices = 2): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), createDefaultFxGraph(), voices)
    engine.apply(noteOn('a', 45))
    render(engine, 20)
    return engine
  }
  const heard: EngineCommand = { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (_, wires) => void wires.push('osc.out>amp2.in') }) }
  const unheard: EngineCommand = { type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => void nodes.push({ id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }) }) }
  const longestZeroRun = (signal: Float32Array): number => {
    let run = 0
    let longest = 0
    for (const value of signal) {
      run = value === 0 ? run + 1 : 0
      longest = Math.max(longest, run)
    }
    return longest
  }

  it.each([null, 8] as const)('a heard edit replaced at once by one that needs no duck lets the output come back up (budget %s)', (budget) => {
    const engine = sineTrack()
    if (budget !== null) engine.setBuildBudget(budget)
    engine.apply(heard)
    engine.apply(unheard)
    render(engine, 40)
    expect(engine.building.count).toBe(0)
    expect(Math.max(...render(engine, 1).map(Math.abs))).toBeGreaterThan(0.09)
  })

  it('a ducked install whose output is silent goes at that edge, ahead of a bigger build started before it', () => {
    const engine = sineTrack(32)
    addInstrument(engine, sinePatch(), createDefaultFxGraph(), 2, 'u')
    render(engine, 2)
    engine.setBuildBudget(48)
    // Sixty ping-pongs on another track: hundreds of units, ahead in the queue.
    const nodes: PatchNode[] = [{ id: 'in', type: 'trackIn', x: 0, y: 0, params: {} }, { id: 'out', type: 'trackOut', x: 0, y: 0, params: {} }]
    const wires: string[] = []
    let previous = 'in'
    for (let i = 0; i < 60; i++) {
      nodes.push({ id: `p${i}`, type: 'pingPong', x: 0, y: 0, params: {} })
      wires.push(`${previous}.out>p${i}.in`)
      previous = `p${i}`
    }
    wires.push(`${previous}.out>out.in`)
    engine.apply({ type: 'track/setFx', trackId: 'u', graph: noteGraphFrom(nodes, wires) })
    engine.apply(heard)
    const out: number[] = []
    let pendingAtInstall = -1
    for (let i = 0; i < 60; i++) {
      out.push(...render(engine, 1))
      if (pendingAtInstall < 0 && engine.building.lastInstalls > 0) pendingAtInstall = engine.building.count
    }
    // The other build was still being placed when this one went (and this one's other voices are built after it, I4a step 4).
    expect(pendingAtInstall).toBe(2)
    // 240 frames down to 0 end 16 frames into the second block, and the install is at the next edge: 16 frames at 0, not more.
    expect(longestZeroRun(Float32Array.from(out))).toBeLessThanOrEqual(BLOCK)
  })

  it('installs waiting at the bottom of their ducks share the edge: several at once, and no quantum places more than the budget', () => {
    const engine = new Engine(RATE)
    for (let t = 0; t < 6; t++) {
      addInstrument(engine, sinePatch(), createDefaultFxGraph(), 2, `t${t}`)
      engine.apply(noteOn('a', 45 + t, 1, `t${t}`))
    }
    render(engine, 10)
    engine.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    for (let t = 0; t < 6; t++) engine.apply({ ...heard, trackId: `t${t}` } as EngineCommand)
    let most = 0
    let together = 0
    let installs = 0
    for (let i = 0; i < 60 && engine.building.count > 0; i++) {
      render(engine, 1)
      most = Math.max(most, engine.building.lastUnits)
      together = Math.max(together, engine.building.lastInstalls)
      installs += engine.building.lastInstalls
    }
    expect(installs).toBe(6)
    expect(together).toBeGreaterThanOrEqual(2)
    // The builds that reach their gate together shared one block's budget, so their installs fit in one block's too.
    expect(most).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
  })

  it('a node rebuilt on a Send’s path dips what the graph sends with its output: no step on the return track at the install', () => {
    const sent = (spread: number): Patch =>
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'rev', type: 'reverb', params: { mix: 1, spread, size: 0.9, decay: 0.9 } }, { id: 'send', type: 'send', params: { amount: 1 }, trackId: 'r' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>rev.in', 'rev.out>send.in'],
      )
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: createDefaultReturnGraph(), volume: 1 })
    addInstrument(engine, sinePatch(), sent(0))
    engine.apply(noteOn('a', 45))
    render(engine, 200)
    const before = render(engine, 1)
    engine.apply({ type: 'track/setFx', trackId: 't', graph: sent(0.5) })
    // The block before the edit and the dip's 5 blocks: the reverb's tail fades out of the return with the dry signal. (Un-ducked, the
    // sends stepped from the old tail to the new reverb's silence here: −31 dBFS.)
    expect(secondDifference(Float32Array.from([...before, ...render(engine, 5)]))).toBeLessThan(-60)
  })

  it.each([1000, 2000])('a parameter whose route goes away takes its stored value (%s Hz, from 1000) at the install, under the dip: no sweep after it', (stored) => {
    const filtered = (routed: boolean, cutoff = 1000): Patch => {
      const graph = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo', params: { rate: 3 } }, { id: 'filt', type: 'filter', params: { cutoff } }, { id: 'out', type: 'trackOut' }], ['in.out>filt.in', 'filt.out>out.in'])
      return routed ? withRoutes(graph, [route('rt', 'l.out', 'filt.param:cutoff', 0.8)]) : graph
    }
    const engine = new Engine(RATE)
    addInstrument(engine, sinePatch(), filtered(true))
    engine.apply(noteOn('a', 45))
    render(engine, 23)
    const before = render(engine, 1)
    engine.apply({ type: 'track/setFx', trackId: 't', graph: filtered(false, stored) })
    const filter = fxRuns(engine).get('filt')
    // A ramp from where the route left the cutoff to its stored 1000 Hz, started at the dip's bottom, would sweep through the up-fade
    // and after it (−47 dBFS); taken at once there, it is hidden by the dip.
    expect(secondDifference(Float32Array.from([...before, ...render(engine, 12)]))).toBeLessThan(-60)
    // The filter was kept (rewired), and holds the stored value now.
    expectSame(fxRuns(engine).get('filt'), filter, 'filt')
    const graph = (runtime(engine) as unknown as { fx: { running: { running(): { stage: { byId: Map<string, { values: Float64Array; params: Map<string, number> }> } } } } }).fx.running.running().stage.byId.get('filt')!
    expect(graph.values[graph.params.get('cutoff')!]).toBe(stored)
  })

  it('a build dropped for another leaves nothing in the running automation: the next install follows no ramp into its nodes', () => {
    const engine = sineTrack()
    engine.setBuildBudget(8)
    engine.apply(heard)
    for (let i = 0; i < 100 && engine.building.lastInstallsBegun === 0; i++) render(engine, 1)
    // Replaced by an edit that rebuilds `amp` (a channel override); once its install has begun, a ramp starts on the running gain, still
    // running at the install.
    engine.apply({ type: 'track/setPatch', trackId: 't', patch: sinePatch({ edit: (nodes) => replaceNode(nodes, 'amp', (node) => ({ ...node, channels: 2 })) }) })
    for (let i = 0; i < 100; i++) {
      render(engine, 1)
      if (engine.building.lastInstallsBegun > 0) break
    }
    engine.apply({ type: 'track/setParam', trackId: 't', graph: 'patch', nodeId: 'amp', paramId: 'gain', value: 0.3 })
    let installs = 0
    for (let i = 0; i < 100 && installs === 0; i++) {
      render(engine, 1)
      installs += engine.building.lastInstalls
    }
    // The instrument, and its insert graph again at two channels.
    expect(installs).toBeGreaterThan(0)
    const instrument = instrumentOf(engine)
    const { global, shared, copies } = instrument.running()
    const live = new Set<unknown>([global, shared, ...copies.flat()].flatMap((stage) => stage.nodes))
    const automation = (instrument as unknown as { automation: { ramps: Array<{ nodes: unknown[] }>; rampCount: number } }).automation
    const listed = automation.ramps.slice(0, automation.rampCount)
    expect(listed.filter((target) => !live.has(target.nodes[0]))).toEqual([])
  })
})

/*
 * No step into a node's state (ADR-0010 rule 3, the owner's rule of 2026-11-20): a node that keeps its input in its state (a delay line,
 * a reverb, a filter) fades every changed audio input around the install, a new one up from 0, a kept one down with the duck and up after,
 * so nothing is replayed as a click after the dip. A change counts however far upstream it is, through kept nodes that keep nothing, up to
 * a kept node that fades it. The cases are the reviews' probes. Each runs with its twin (the same engine, not edited) for two seconds
 * after the edit, longer than every delay in them (the twin makes the row's `twin` edits, if any: the same ones without the change under
 * test), and is measured on the difference from the twin, so the tone itself is not in the measure: only what the edit changed (the dip,
 * the new sound) and any step. Both are taken before the master's soft clip (`Math.atanh` of the render, its exact inverse): near full
 * scale the clip bends the two waveforms differently, and the difference would hold the clip's harmonics, which no bound here covers
 * (at gain 1, one row read 3.95 corners through the clip and 0.44 before it). Its largest third difference, x[n] − 3x[n−1] + 3x[n−2] −
 * x[n−3], reads a linear fade's corner on a tone of peak A as A / T for a fade of T frames (1.055 A / T on a 1 kHz sine), two ramps that
 * start or end together twice that (2.11 at 1 kHz), a step twice its height, and a tone ω³ of its peak, −53 dB at 1 kHz, where the second
 * difference (ω², −35 dB) hid a replayed step. The bound is 2.5 (A + 3D) / T, D the edited render's largest step per frame, plus the
 * difference's own tone with a quarter's margin: its peak times the twin's third difference per unit of its peak. On a 110 Hz sine that
 * is 2.61 A / T, 2.3 dB over two ramps together; on a 1 kHz sine 3.53 A / T before the tone's share (about 5 with it), 4.4 dB over. The
 * tone is taken over the twin's first 20 ms, which hold the tone (and a triangle's corners) and not the note's onset that a delay with
 * feedback brings round again later: the window can only lower the bound, so at worst a row fails falsely (an edit that drops an onset
 * echo the twin holds), never lets a step through.
 *
 * The measure is a high-pass: it assumes nothing low-passes between the node that keeps its state and the output. There, a step the fades
 * should take away reads about the tone's peak; replayed through a two-pole low-pass at 2 kHz it passes up to −19.5 dBFS (the DSP review's
 * probe). The smallest unfiltered step it lets through, added to the twin: −65.3 dBFS at 48 kHz, −64.5 at 44.1 and −71.5 at 96 (110 Hz at
 * −20 dBFS); −44.2 dBFS at 1 kHz near 0 dBFS. Two rows catch what they were written for only at the 110 Hz settings, where the tone's share
 * is small: a new gain before a kept pan before a kept wet reverb (the change counted one node back only), and a kept wet reverb losing its
 * input wire (a removed wire not faded down). At 1 kHz near 0 dBFS the reverb's own texture in the tone's share covers both.
 *
 * Each row also keeps the bound it was first written with, on the edited render itself (its largest second difference against the twin's
 * curvature plus 2.5 corners). Every 110 Hz row whose twin plays at step 3's level or under, −20 dBFS at the output, holds the plan's
 * absolute −60 dBFS on that second difference too; the others play louder (−16.9 to −7.8 dBFS: through a delay with feedback before the
 * output, or with a second path beside the dry one).
 */
interface StateCase {
  readonly name: string
  readonly patch: Patch
  readonly fx?: Patch
  /** The edits, each before the block it names (0: the first after the steady stretch). */
  readonly edits: ReadonlyArray<readonly [number, EngineCommand]>
  readonly voices?: number
  readonly budget?: number
  /** What the row holds beyond the measure, after each block of the edited run (`last` on the final one); made fresh for each run. */
  readonly check?: () => (engine: Engine, last: boolean) => void
  /** The twin's edits: none, unless the row's change needs another one around it (the same edits without the change under test). */
  readonly twin?: ReadonlyArray<readonly [number, EngineCommand]>
  /** What the engine holds before the track is added (the samples a sampler plays). */
  readonly setup?: (engine: Engine, rate: number) => void
}

/** A node's fade around an install, as the executor keeps it (`RunningNode`). */
interface FadeState {
  readonly fadeDir: number
  readonly fadeLevel: number
  readonly fadeTotal: number
  readonly fadePorts: Uint8Array
}

/** The node `id` of the insert graph that runs, with its fade; undefined when the graph has none. */
const fxFade = (engine: Engine, id: string): FadeState | undefined =>
  (runtime(engine) as unknown as { fx: { running: { running(): { stage: { byId: Map<string, FadeState> } } } | null } }).fx.running?.running().stage.byId.get(id)

const stateVoice = (amp: number, waveform = 0, extra: { nodes?: PatchNode[]; wires?: string[] } = {}, into = 'osc.out>amp.in'): Patch =>
  noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform } }, { id: 'amp', type: 'gain', params: { gain: amp } }, { id: 'out', type: 'output' }, ...(extra.nodes ?? [])],
    ['note.pitch>osc.param:pitch', ...(into ? [into] : []), ...(extra.wires ?? ['amp.out>out.in'])],
  )
const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
const fxOf = (nodes: PatchNode[], wires: string[]): Patch => noteGraphFrom([{ id: 'in', type: 'trackIn' }, ...nodes, { id: 'out', type: 'trackOut' }], wires)
const wetReverb = (spread = 0): PatchNode => node('rev', 'reverb', { mix: 0.5, spread })
const echo = (): PatchNode => node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 })
const withChannels = (patch: Patch, id: string, channels: number): Patch => ({ ...patch, nodes: patch.nodes.map((n) => (n.id === id ? { ...n, channels } : n)) })
const setFx = (graph: Patch): EngineCommand => ({ type: 'track/setFx', trackId: 't', graph })
const [SAMPLE_A, SAMPLE_B, SAMPLE_C] = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64)]
const [TUNING_A, TUNING_B, TUNING_C] = ['tuning-a', 'tuning-b', 'tuning-c']
/** Three tuning files: each key itself (A), the major scale's keys an octave up (B), every key half a semitone up (C). */
const threeTunings = (engine: Engine): void => {
  const major = [0, 2, 4, 5, 7, 9, 11]
  for (const [tuningId, pitch] of [[TUNING_A, (key: number) => key], [TUNING_B, (key: number) => (major.includes(key % 12) ? key + 12 : Number.NaN)], [TUNING_C, (key: number) => key + 0.5]] as const) {
    engine.apply({ type: 'tuning/setFile', tuningId, data: tuningDataOf(Float64Array.from({ length: TUNING_KEYS }, (_, key) => pitch(key))) })
  }
}
const setPatch = (patch: Patch): EngineCommand => ({ type: 'track/setPatch', trackId: 't', patch })

const stateCases = (amp: number): StateCase[] => {
  const reverbIn = fxOf([wetReverb()], ['in.out>rev.in', 'rev.out>out.in'])
  const delayVoice = (waveform: number) => stateVoice(amp, waveform, { nodes: [echo()], wires: ['osc.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'] }, '')
  const plainDelay = (gain: boolean) =>
    fxOf([...(gain ? [node('g', 'gain', { gain: 1 })] : []), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 })], [...(gain ? ['in.out>g.in', 'g.out>dly.in'] : ['in.out>dly.in']), 'dly.out>out.in'])
  const through = fxOf([], ['in.out>out.in'])
  /** The voice with a second, heard path (a gain of 0 from the oscillator to the Output): an edit of the instrument that ducks it. */
  const more = (patch: Patch): Patch => withWires({ ...patch, nodes: [...patch.nodes, node('more', 'gain', { gain: 0 })] }, ['osc.out>more.in', 'more.out>out.in'])
  /** The sine through a gain into a delay with feedback (in the shared stage), with `extra` nodes and `into` wires in place of `osc.out>g.in`. */
  const gainDelay = (extra: PatchNode[], into: string[]): Patch =>
    stateVoice(amp, 0, { nodes: [...extra, node('g', 'gain', { gain: 1 }), echo()], wires: [...(into.length > 0 ? into : ['osc.out>g.in']), 'g.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'] }, '')
  /** An insert graph: `pre` nodes, wired by `into` in place of `in.out>g.in`, then a gain into a delay with feedback. */
  const before = (pre: PatchNode[], into: string[]): Patch =>
    fxOf([...pre, node('g', 'gain', { gain: 1 }), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 })], [...(into.length > 0 ? into : ['in.out>g.in']), 'g.out>dly.in', 'dly.out>out.in'])
  const panReverb = (gain: boolean): Patch =>
    fxOf([...(gain ? [node('g0', 'gain', { gain: 0.5 })] : []), node('p', 'pan'), wetReverb()], [...(gain ? ['in.out>g0.in', 'g0.out>p.in'] : ['in.out>p.in']), 'p.out>rev.in', 'rev.out>out.in'])
  /** An insert graph: `first` (when `wired`) before a gain before a delay. */
  const twoUp = (first: PatchNode, wired: boolean): Patch =>
    fxOf([...(wired ? [first] : []), node('g', 'gain', { gain: 1 }), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 })], [...(wired ? [`in.out>${first.id}.in`, `${first.id}.out>g.in`] : ['in.out>g.in']), 'g.out>dly.in', 'dly.out>out.in'])
  const filter = node('f1', 'filter', { cutoff: 20000 })
  const short = node('d1', 'delay', { time: 0.05, feedback: 0.3, mix: 0.5 })
  /** `first` before a delay with feedback, in a voice (after the oscillator, `ends` its graph) or an insert graph, a gain of 0.5 before it when `gain`. */
  const series = (ends: typeof stateVoice | typeof fxOf, gain: boolean, first: PatchNode): Patch => {
    const from = ends === fxOf ? 'in' : 'osc'
    const to = ends === fxOf ? 'out' : 'amp'
    const nodes = [...(gain ? [node('g', 'gain', { gain: 0.5 })] : []), first, ends === fxOf ? node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 }) : echo()]
    const wires = [...(gain ? [`${from}.out>g.in`, `g.out>${first.id}.in`] : [`${from}.out>${first.id}.in`]), `${first.id}.out>dly.in`, `dly.out>${to}.in`]
    return ends === fxOf ? fxOf(nodes, wires) : stateVoice(amp, 0, { nodes, wires: [...wires, 'amp.out>out.in'] }, '')
  }
  /** An insert graph: a delay with feedback holding its echo, a gain of 0.5 after it when `gain`, then a second delay. */
  const twoDelays = (gain: boolean): Patch =>
    fxOf(
      [node('d1', 'delay', { time: 0.15, feedback: 0.5, mix: 1 }), ...(gain ? [node('g', 'gain', { gain: 0.5 })] : []), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 })],
      ['in.out>d1.in', ...(gain ? ['d1.out>g.in', 'g.out>dly.in'] : ['d1.out>dly.in']), 'dly.out>out.in'],
    )
  const fbDelay = (): PatchNode => node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 })
  /** A voice whose note's pitch goes through a tuning node (`tuningId`) into an oscillator's pitch, then into a delay with feedback. */
  const tuned = (tuningId: string): Patch => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, node('tun', 'tuning'), node('osc', 'oscillator', { waveform: 0 }), node('pre', 'gain', { gain: amp }), echo(), { id: 'out', type: 'output' }],
      ['note.pitch>tun.in', 'tun.out>osc.param:pitch', 'osc.out>pre.in', 'pre.out>dly.in', 'dly.out>out.in'],
    )
    return { ...patch, nodes: patch.nodes.map((n) => (n.id === 'tun' ? { ...n, tuningId } : n)) }
  }
  /** Two samples, sines of 220 and 330 Hz at the setting's level. */
  const twoSamples = (engine: Engine, rate: number): void => {
    for (const [id, f] of [[SAMPLE_A, 220], [SAMPLE_B, 330]] as const) {
      engine.apply({ type: 'sample/add', sample: { id, sampleRate: rate, channels: [Float32Array.from({ length: 6 * rate }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / rate))] } })
    }
  }
  /** An insert graph: a sampler held on by a constant gate, playing `sampleId` into a delay with feedback. */
  const sampledFx = (sampleId: string): Patch => {
    const graph = fxOf([node('one', 'constant', { value: 1 }), node('s', 'sampler'), fbDelay()], ['one.out>s.gate', 's.out>dly.in', 'dly.out>out.in'])
    return { ...graph, nodes: graph.nodes.map((n) => (n.id === 's' ? { ...n, sampleId } : n)) }
  }
  /** A voice: a sampler held on by the note's gate, playing `sampleId` into a delay with feedback (in the shared stage). */
  const sampledVoice = (sampleId: string): Patch => {
    const patch = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 's', type: 'sampler' }, fbDelay(), { id: 'out', type: 'output' }], ['note.gate>s.gate', 's.out>dly.in', 'dly.out>out.in'])
    return { ...patch, nodes: patch.nodes.map((n) => (n.id === 's' ? { ...n, sampleId } : n)) }
  }
  /**
   * The sine to the Output, and into a delay with feedback (mix 1, in the shared stage) through a gain of 0.5 when `gain`, its output
   * wired when `heard`.
   */
  const unheardVoice = (gain: boolean, heard: boolean): Patch =>
    stateVoice(amp, 0, {
      nodes: [...(gain ? [node('g', 'gain', { gain: 0.5 })] : []), node('dly', 'delay', { time: 0.2, feedback: 0.9, mix: 1 })],
      wires: ['amp.out>out.in', ...(gain ? ['amp.out>g.in', 'g.out>dly.in'] : ['amp.out>dly.in']), ...(heard ? ['dly.out>out.in'] : [])],
    })
  /**
   * An insert graph: the input dry to the output, and into a delay with feedback (mix 1) whose output is wired when `heard`; its input
   * is the graph's (`direct`), through a gain of 0.5 (`gain`), or not wired (`cut`).
   */
  const unheardDelay = (input: 'direct' | 'gain' | 'cut', heard: boolean): Patch =>
    fxOf(
      [...(input === 'gain' ? [node('g', 'gain', { gain: 0.5 })] : []), node('dly', 'delay', { time: 0.2, feedback: 0.9, mix: 1 })],
      ['in.out>out.in', ...(input === 'direct' ? ['in.out>dly.in'] : input === 'gain' ? ['in.out>g.in', 'g.out>dly.in'] : []), ...(heard ? ['dly.out>out.in'] : [])],
    )
  /**
   * The sine through a gain into a delay with feedback; a gain `k` of a knob at 0.5 (or of a new one at 1, `moved`) into its `gain` by
   * `role`: the edit changes the level and nothing else, and the gain steps at the install.
   */
  const tabled = (role: 'binding' | 'route', moved: boolean): Patch => {
    const patch = stateVoice(amp, 0, {
      nodes: [node('c1', 'control', { value: 0.5 }), ...(moved ? [node('c2', 'control', { value: 1 })] : []), node('k', 'gain', { gain: 1 }), node('g', 'gain', { gain: 1 }), echo()],
      wires: [moved ? 'c2.out>k.in' : 'c1.out>k.in', ...(role === 'binding' ? ['k.out>g.param:gain'] : []), 'osc.out>g.in', 'g.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'],
    }, '')
    return role === 'route' ? { ...patch, connections: [...patch.connections, { id: 'r', from: { node: 'k', port: 'out' }, to: { node: 'g', port: 'param:gain' }, role: 'route', depth: 0.5 }] } : patch
  }
  /** An insert graph: a gain into a delay with feedback, the gain's `gain` routed from the LFO `from` (of two, at other rates), or none. */
  const lfoRouted = (from: string | null): Patch => {
    // At the install, a second and a half on, `l1` is at its trough and `l2` at its crest: the largest step the route can make.
    const graph = fxOf([node('l1', 'lfo', { rate: 2.5 }), node('l2', 'lfo', { rate: 29 / 6 }), node('g', 'gain', { gain: 0.5 }), fbDelay()], ['in.out>g.in', 'g.out>dly.in', 'dly.out>out.in'])
    return from === null ? graph : { ...graph, connections: [...graph.connections, { id: 'r', from: { node: from, port: 'out' }, to: { node: 'g', port: 'param:gain' }, role: 'route', depth: 0.5 }] }
  }
  /** An insert graph: the input dry to the output, and through a delay with feedback beside it, its input wire taken away when `cut`. */
  const echoed = (cut: boolean): Patch => fxOf([fbDelay()], [...(cut ? [] : ['in.out>dly.in']), 'in.out>out.in', 'dly.out>out.in'])
  /** The sine to the Output, and into a delay with feedback beside it (in the shared stage) when `wired`. */
  const echoVoice = (wired: boolean): Patch =>
    stateVoice(amp, 0, { nodes: [node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 1 })], wires: ['amp.out>out.in', ...(wired ? ['amp.out>dly.in'] : []), 'dly.out>out.in'] })
  const reverbAside = (wired: boolean): Patch => fxOf([wetReverb()], [...(wired ? ['in.out>rev.in'] : []), 'in.out>out.in', 'rev.out>out.in'])
  /** An insert graph: two gains into a delay with feedback, the second's wire into it when `both`. */
  const twoInto = (both: boolean): Patch =>
    fxOf([node('g1', 'gain', { gain: 1 }), node('g2', 'gain', { gain: 0.5 }), fbDelay()], ['in.out>g1.in', 'in.out>g2.in', 'g1.out>dly.in', ...(both ? ['g2.out>dly.in'] : []), 'dly.out>out.in'])
  /** An insert graph: the input dry to the output, and through a gain into a delay with feedback, the gain's input wire there when `wired`. */
  const gainAside = (wired: boolean): Patch => fxOf([node('g', 'gain', { gain: 1 }), fbDelay()], [...(wired ? ['in.out>g.in'] : []), 'g.out>dly.in', 'dly.out>out.in', 'in.out>out.in'])
  return [
    { name: 'a new delay behind a new gain (an insert graph)', patch: stateVoice(amp), fx: through, edits: [[0, setFx(plainDelay(true))]] },
    { name: 'a new delay behind a new gain (an instrument)', patch: stateVoice(amp), edits: [[0, setPatch(stateVoice(amp, 0, { nodes: [node('g', 'gain', { gain: 1 }), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 })], wires: ['amp.out>g.in', 'g.out>dly.in', 'dly.out>out.in'] }))]] },
    { name: 'a second install while a new delay fades in: the fade goes on', patch: stateVoice(amp), fx: through, edits: [[0, setFx(plainDelay(false))], [3, setFx({ ...plainDelay(false), nodes: [...plainDelay(false).nodes, node('loose', 'lfo')] })]] },
    { name: 'an insert graph installed while the instrument ducks', patch: stateVoice(amp), fx: through, edits: [[0, setFx(fxOf([node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 })], ['in.out>dly.in', 'dly.out>out.in']))], [1, setPatch({ ...stateVoice(amp), nodes: [...stateVoice(amp).nodes, node('more', 'gain', { gain: 0 })], connections: [...stateVoice(amp).connections, ...noteGraphFrom([], ['osc.out>more.in', 'more.out>out.in']).connections] })]] },
    { name: 'a kept delay rewired behind a new gain', patch: stateVoice(amp), fx: plainDelay(false), edits: [[0, setFx(fxOf([node('g', 'gain', { gain: 0.5 }), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 })], ['in.out>g.in', 'g.out>dly.in', 'dly.out>out.in']))]] },
    { name: 'a rebuilt wet reverb behind a new gain', patch: stateVoice(amp), fx: reverbIn, edits: [[0, setFx(fxOf([wetReverb(0.5), node('g', 'gain', { gain: 1 })], ['in.out>g.in', 'g.out>rev.in', 'rev.out>out.in']))]] },
    { name: 'a new wet reverb behind a new pan', patch: stateVoice(amp), fx: through, edits: [[0, setFx(fxOf([node('rev2', 'reverb', { mix: 0.5 }), node('p', 'pan')], ['in.out>p.in', 'p.out>rev2.in', 'rev2.out>out.in']))]] },
    { name: 'a kept wet reverb, a new gain before it', patch: stateVoice(amp), fx: reverbIn, edits: [[0, setFx(fxOf([wetReverb(), node('g', 'gain', { gain: 0.5 })], ['in.out>g.in', 'g.out>rev.in', 'rev.out>out.in']))]] },
    { name: 'a kept wet reverb, a new filter before it', patch: stateVoice(amp), fx: reverbIn, edits: [[0, setFx(fxOf([wetReverb(), node('f', 'filter', { cutoff: 20000 })], ['in.out>f.in', 'f.out>rev.in', 'rev.out>out.in']))]] },
    { name: 'a kept wet reverb, the gain before it retyped to a filter', patch: stateVoice(amp), fx: fxOf([wetReverb(), node('f', 'gain', { gain: 1 })], ['in.out>f.in', 'f.out>rev.in', 'rev.out>out.in']), edits: [[0, setFx(fxOf([wetReverb(), node('f', 'filter', { cutoff: 20000 })], ['in.out>f.in', 'f.out>rev.in', 'rev.out>out.in']))]] },
    { name: 'an instrument: a new gain before a kept delay with feedback', patch: delayVoice(0), edits: [[0, setPatch(stateVoice(amp, 0, { nodes: [node('g', 'gain', { gain: 0.5 }), echo()], wires: ['osc.out>g.in', 'g.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'] }, ''))]] },
    { name: 'an instrument: a new triangle into a kept delay', patch: delayVoice(3), edits: [[0, setPatch(stateVoice(amp, 3, { nodes: [node('osc2', 'oscillator', { waveform: 3 }), echo()], wires: ['note.pitch>osc2.param:pitch', 'osc2.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'] }, ''))]] },
    { name: 'an instrument: a kept sine, a rebuilt delay with feedback', patch: delayVoice(0), edits: [[0, setPatch(withChannels(delayVoice(0), 'dly', 2))]] },
    { name: 'the instrument and its insert graph rebuilt wider at once, built in slices', patch: stateVoice(amp), fx: reverbIn, voices: 8, budget: 8, edits: [[0, setPatch(withChannels(stateVoice(amp), 'amp', 2))], [0, setFx(reverbIn)]] },
    // A change two hops or more up, behind kept nodes that keep nothing (the third review's blocker): the delay or the reverb is kept and
    // wired as before, but what it reads changes, so it fades as if the change were in front of it.
    { name: 'an instrument: a kept gain rewired to a new oscillator, before a kept delay with feedback', patch: gainDelay([], []), edits: [[0, setPatch(gainDelay([node('osc2', 'oscillator', { waveform: 0 })], ['note.pitch>osc2.param:pitch', 'osc2.out>g.in']))]] },
    { name: 'an instrument: a new oscillator into the cv of a kept gain before a kept delay with feedback', patch: gainDelay([], []), edits: [[0, setPatch(gainDelay([node('osc2', 'oscillator', { waveform: 0 })], ['note.pitch>osc2.param:pitch', 'osc.out>g.in', 'osc2.out>g.cv']))]] },
    { name: 'a new filter before a kept gain before a kept delay with feedback', patch: stateVoice(amp), fx: before([], []), edits: [[0, setFx(before([node('f', 'filter', { cutoff: 20000 })], ['in.out>f.in', 'f.out>g.in']))]] },
    { name: 'a new gain before a kept pan before a kept wet reverb', patch: stateVoice(amp), fx: panReverb(false), edits: [[0, setFx(panReverb(true))]] },
    { name: 'a new gain before a kept gain before a kept delay', patch: stateVoice(amp), fx: twoUp(node('h', 'gain', { gain: 1 }), false), edits: [[0, setFx(twoUp(node('h', 'gain', { gain: 0.5 }), true))]] },
    { name: 'the gain two before a kept delay retyped to a filter', patch: stateVoice(amp), fx: twoUp(node('h', 'gain', { gain: 1 }), true), edits: [[0, setFx(twoUp(node('h', 'filter', { cutoff: 20000 }), true))]] },
    { name: 'the reverb two before a kept delay rebuilt by its spread', patch: stateVoice(amp), fx: twoUp(node('h', 'reverb', { mix: 0.5 }), true), edits: [[0, setFx(twoUp(node('h', 'reverb', { mix: 0.5, spread: 0.5 }), true))]] },
    // A kept node that fades its own changed input passes no step on: the kept delay behind it reads it as unchanged. The rows hold the
    // measure; the insert graph's filter row also holds that the delay behind fades nothing, before the install or after it (the unit
    // rows in `install-match.test.ts` hold the rule itself).
    { name: 'an instrument: a new gain before a kept filter before a kept delay with feedback', patch: series(stateVoice, false, filter), edits: [[0, setPatch(series(stateVoice, true, filter))]] },
    { name: 'an instrument: a new gain before a kept delay before a kept delay with feedback', patch: series(stateVoice, false, short), edits: [[0, setPatch(series(stateVoice, true, short))]] },
    { name: 'a new gain before a kept filter before a kept delay with feedback', patch: stateVoice(amp), fx: series(fxOf, false, filter), edits: [[0, setFx(series(fxOf, true, filter))]], check: () => (engine, last) => {
      const dly = fxFade(engine, 'dly')!
      expect([dly.fadeDir, dly.fadePorts.some((port) => port === 1)]).toEqual([0, false])
      if (last) expect(fxFade(engine, 'g')).toBeDefined()
    } },
    { name: 'a new gain before a kept delay before a kept delay with feedback', patch: stateVoice(amp), fx: series(fxOf, false, short), edits: [[0, setFx(series(fxOf, true, short))]] },
    // A heard edit replaced a block on by one into a kept delay: the duck goes on down from where it is, the delay's input from full, and
    // the install waits for the input too.
    { name: 'an instrument: a heard edit replaced a block on by a new gain before a kept delay with feedback', patch: delayVoice(0), edits: [[0, setPatch(more(delayVoice(0)))], [1, setPatch(more(stateVoice(amp, 0, { nodes: [node('g', 'gain', { gain: 0.5 }), echo()], wires: ['osc.out>g.in', 'g.out>dly.in', 'dly.out>amp.in', 'amp.out>out.in'] }, '')))]] },
    { name: 'a heard edit replaced a block on by a new gain before a kept delay', patch: stateVoice(amp), fx: plainDelay(false), edits: [[0, setFx(fxOf([node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 }), node('more', 'gain', { gain: 0 })], ['in.out>dly.in', 'dly.out>out.in', 'in.out>more.in', 'more.out>out.in']))], [1, setFx(fxOf([node('g', 'gain', { gain: 0.5 }), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 }), node('more', 'gain', { gain: 0 })], ['in.out>g.in', 'g.out>dly.in', 'dly.out>out.in', 'in.out>more.in', 'more.out>out.in']))]] },
    // The instrument and its insert graph installed at one edge, the instrument's mix all the way down: a node that reads only the graph's
    // input rises with it and fades nothing more; a kept delay's echo is not that input, so what reads it fades.
    { name: 'an insert graph installed with the instrument: a new filter on its input', patch: stateVoice(amp), fx: through, edits: [[0, setPatch(more(stateVoice(amp)))], [0, setFx(fxOf([node('f', 'filter', { cutoff: 20000 })], ['in.out>f.in', 'f.out>out.in']))]], check: () => {
      // Installed where the instrument's mix is all the way down: the new filter reads only the graph's input, and fades nothing.
      let installed = false
      return (engine, last) => {
        const f = fxFade(engine, 'f')
        if (f !== undefined && !installed) {
          installed = true
          expect([f.fadeDir, f.fadeLevel]).toEqual([0, f.fadeTotal])
        }
        if (last) expect(installed).toBe(true)
      }
    } },
    { name: 'an insert graph installed with the instrument: a new gain between two kept delays', patch: stateVoice(amp), fx: twoDelays(false), edits: [[0, setPatch(more(stateVoice(amp)))], [0, setFx(twoDelays(true))]] },
    // A change that reaches a kept gain only through its `gain` (an audio-rate parameter): what its table reads changes (a binding or
    // a route from a gain rewired to a new knob), or the table goes, or is wired from another source. The delay behind it fades.
    { name: 'an instrument: the binding into a kept gain before a kept delay with feedback reads a new knob', patch: tabled('binding', false), edits: [[0, setPatch(tabled('binding', true))]] },
    { name: 'an instrument: the route into a kept gain before a kept delay with feedback reads a new knob', patch: tabled('route', false), edits: [[0, setPatch(tabled('route', true))]] },
    { name: 'the route into a kept gain before a kept delay with feedback taken away', patch: stateVoice(amp), fx: lfoRouted('l1'), edits: [[0, setFx(lfoRouted(null))]] },
    { name: 'the route into a kept gain before a kept delay with feedback moved to another kept LFO', patch: stateVoice(amp), fx: lfoRouted('l1'), edits: [[0, setFx(lfoRouted('l2'))]] },
    // A wire into a kept node taken away: the input fades down with the duck and nothing comes up after; given one, it comes up from 0;
    // a sum that loses a source fades down and up.
    { name: 'a kept delay with feedback loses its only input wire', patch: stateVoice(amp), fx: echoed(false), edits: [[0, setFx(echoed(true))]] },
    { name: 'an instrument: a kept delay with feedback loses its only input wire', patch: echoVoice(true), edits: [[0, setPatch(echoVoice(false))]] },
    { name: 'a kept wet reverb loses its input wire', patch: stateVoice(amp), fx: reverbAside(true), edits: [[0, setFx(reverbAside(false))]] },
    { name: 'a kept delay with feedback, its input a sum of two, loses one', patch: stateVoice(amp), fx: twoInto(true), edits: [[0, setFx(twoInto(false))]] },
    { name: 'a kept gain before a kept delay with feedback loses its input wire', patch: stateVoice(amp), fx: gainAside(true), edits: [[0, setFx(gainAside(false))]] },
    { name: 'a kept delay with feedback given an input wire', patch: stateVoice(amp), fx: echoed(true), edits: [[0, setFx(echoed(false))]] },
    { name: 'a kept delay with feedback loses its input wire and is given it again', patch: stateVoice(amp), fx: echoed(false), edits: [[0, setFx(echoed(true))], [40, setFx(echoed(false))]] },
    // A kept sampler set to play another sample: kept, its output a change, so the install ducks and the delay behind it fades.
    { name: 'a kept sampler before a kept delay with feedback plays another sample', patch: stateVoice(amp), fx: sampledFx(SAMPLE_A), setup: twoSamples, edits: [[0, setFx(sampledFx(SAMPLE_B))]] },
    { name: 'an instrument: a kept sampler before a kept delay with feedback plays another sample', patch: sampledVoice(SAMPLE_A), setup: twoSamples, edits: [[0, setPatch(sampledVoice(SAMPLE_B))]] },
    // A kept tuning node set to another file: what it pitches changes, so the install ducks and the kept delay behind fades. An
    // oscillator's phase goes on, its pitch moving: within the bound. (A comb's period jumps: see "what a kept node plays".)
    { name: 'an instrument: an oscillator pitched through a kept tuning node set to a file half a semitone up, before a kept delay with feedback', patch: tuned(TUNING_A), setup: threeTunings, edits: [[0, setPatch(tuned(TUNING_C))]] },
    // An edit nobody hears, over a kept delay whose output is not wired: its input still fades down before the install and up after,
    // so when its output is wired later, it replays no step.
    // The twin wires the output too, the delay's input unchanged: the delay's line holds the note's onset, going round.
    { name: 'a new gain put before a kept delay with feedback nobody hears, its output wired later', patch: stateVoice(amp), fx: unheardDelay('direct', false), edits: [[0, setFx(unheardDelay('gain', false))], [100, setFx(unheardDelay('gain', true))]], twin: [[100, setFx(unheardDelay('direct', true))]] },
    { name: 'an instrument: a new gain put before a kept delay with feedback nobody hears, its output wired later', patch: unheardVoice(false, false), edits: [[0, setPatch(unheardVoice(true, false))], [100, setPatch(unheardVoice(true, true))]], twin: [[100, setPatch(unheardVoice(false, true))]], check: () => {
      // Until the output is wired, nothing heard changes: the mix is not ducked while the install waits for the delay's input.
      let block = 0
      return (engine) => {
        if (block++ < 100) expect((runtime(engine) as unknown as { duck: { idle: boolean } }).duck.idle).toBe(true)
      }
    } },
    { name: 'the input wire of a kept delay with feedback nobody hears taken away, its output wired later', patch: stateVoice(amp), fx: unheardDelay('direct', false), edits: [[0, setFx(unheardDelay('cut', false))], [100, setFx(unheardDelay('cut', true))]], twin: [[100, setFx(unheardDelay('direct', true))]] },
    // The everyday order of patching: a delay put in with its input wired and its output not (nobody hears it: it fades its input in
    // from 0 after the install), its output wired a little later.
    { name: 'a new delay with feedback, its input wired, its output wired later', patch: stateVoice(amp), fx: through, edits: [[0, setFx(unheardDelay('direct', false))], [40, setFx(unheardDelay('direct', true))]] },
  ]
}

const runState = (c: StateCase, rate: number, pitch: number, edited: boolean): { readonly signal: Float32Array } => {
  const engine = new Engine(rate)
  c.setup?.(engine, rate)
  addInstrument(engine, c.patch, c.fx ?? createDefaultFxGraph(), c.voices ?? 4)
  engine.apply(noteOn('a', pitch))
  // A second and a half first, as the review's probes play: the delays fill, and the oscillators reach the phases they measured.
  render(engine, Math.round((1.5 * rate) / BLOCK))
  const steady = render(engine, 1)
  if (c.budget !== undefined) engine.setBuildBudget(c.budget)
  const blocks = Math.ceil((2 * rate) / BLOCK)
  const out = new Float32Array((blocks + 1) * BLOCK)
  out.set(steady)
  const check = edited ? c.check?.() : undefined
  for (let b = 0; b < blocks; b++) {
    for (const [at, edit] of (edited ? c.edits : (c.twin ?? []))) if (at === b) engine.apply(edit)
    out.set(render(engine, 1), (b + 1) * BLOCK)
    if (check !== undefined) check(engine, b === blocks - 1)
  }
  return { signal: out }
}

const largestSecondDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 2; i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return largest
}

/** The largest third difference, |x[n] − 3x[n−1] + 3x[n−2] − x[n−3]|: a corner reads as in the second, a step twice, a tone ω³ of its peak. */
const largestThirdDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 3; i < signal.length; i++) {
    largest = Math.max(largest, Math.abs((signal[i] as number) - 3 * (signal[i - 1] as number) + 3 * (signal[i - 2] as number) - (signal[i - 3] as number)))
  }
  return largest
}

/** The largest step from one frame to the next. */
const largestFirstDifference = (signal: Float32Array): number => {
  let largest = 0
  for (let i = 1; i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - (signal[i - 1] as number)))
  return largest
}

/**
 * A render before the master's soft clip (`Math.tanh`, the engine's last step): its exact inverse. Near full scale the clip bends two
 * waveforms differently, and their difference holds harmonics that are the clip's, not the edit's.
 */
const unclipped = (signal: Float32Array): Float32Array => {
  const mix = signal.map((value) => Math.atanh(value))
  expect(mix.every((value) => Number.isFinite(value))).toBe(true)
  return mix
}

const peakOf = (signal: Float32Array): number => signal.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)

describe('no step into a node’s state', () => {
  // The probes' settings: a 110 Hz note at −20 dBFS at 48, 44.1 and 96 kHz, and at 1 kHz near 0 dBFS (amp 1).
  for (const [rate, pitch, amp] of [[48000, 45, 0.1], [44100, 45, 0.1], [96000, 45, 0.1], [48000, 84, 1]] as const) {
    it.each(stateCases(amp).map((c) => [c.name, c] as const))(`%s (${rate} Hz, note ${pitch}, gain ${amp})`, (_, c) => {
      const edited = runState(c, rate, pitch, true).signal
      const twin = runState(c, rate, pitch, false).signal
      const fade = Math.round(0.005 * rate)
      // The edited render itself, against the twin's curvature: the bound the rows were first written with.
      const curvature = largestSecondDifference(twin) / peakOf(twin)
      expect(largestSecondDifference(edited)).toBeLessThanOrEqual(peakOf(edited) * (1.25 * curvature + 2.5 / fade))
      // What the edit changed, before the master's soft clip (its exact inverse, `Math.atanh`): 2.5 corners, and the difference's own
      // tone with a quarter's margin.
      const [mix, twinMix] = [unclipped(edited), unclipped(twin)]
      const difference = mix.map((value, i) => value - (twinMix[i] as number))
      const tone = largestThirdDifference(twinMix.subarray(0, Math.round(0.02 * rate))) / peakOf(twinMix)
      const corner = (peakOf(mix) + 3 * largestFirstDifference(mix)) / fade
      expect(largestThirdDifference(difference)).toBeLessThanOrEqual(2.5 * corner + 1.25 * tone * peakOf(difference))
      // At step 3's level, a 110 Hz sine at −20 dBFS or under at the output, the plan's absolute bound too.
      if (amp < 1 && peakOf(twin) <= 0.1) expect(20 * Math.log10(largestSecondDifference(edited))).toBeLessThan(-60)
    })
  }
})

describe('a voice that starts again or is reset while its inputs fade', () => {
  // A filter stays in each voice's stage (a delay or a reverb is shared: it runs once, after the voices are summed).
  const filterVoice = stateVoice(0.1, 0, { nodes: [node('filt', 'filter', { cutoff: 20000 })], wires: ['osc.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in'] }, '')
  const gainBefore = stateVoice(0.1, 0, { nodes: [node('g', 'gain', { gain: 0.5 }), node('filt', 'filter', { cutoff: 20000 })], wires: ['osc.out>g.in', 'g.out>filt.in', 'filt.out>amp.in', 'amp.out>out.in'] }, '')

  /** A mono track holding a note, the gain put before its filter (or not, the twin), and a second note at block `restartAt` after the edit. */
  const runMono = (edited: boolean, restartAt: number): { readonly signal: Float32Array; readonly installedAt: number } => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: filterVoice, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: { ...defaultVoiceSettings(1), mode: 'mono' } })
    engine.apply(noteOn('a', 45))
    render(engine, Math.round((1.5 * RATE) / BLOCK))
    const before = instrumentOf(engine)
    if (edited) engine.apply(setPatch(gainBefore))
    const blocks = Math.ceil((2 * RATE) / BLOCK)
    const out = new Float32Array(blocks * BLOCK)
    let installedAt = -1
    for (let b = 0; b < blocks; b++) {
      if (b === restartAt) engine.apply(noteOn('b', 52))
      out.set(render(engine, 1), b * BLOCK)
      if (installedAt < 0 && instrumentOf(engine) !== before) installedAt = b
    }
    return { signal: out, installedAt }
  }

  it('a mono voice that starts its next note mid-fade keeps the fade: the new gain’s input does not step into the filter', () => {
    // The install happens inside a block; the fade (240 frames) runs on through the next, where the next note starts.
    const { installedAt } = runMono(true, -1)
    expect(installedAt).toBeGreaterThan(0)
    const edited = runMono(true, installedAt + 1)
    const twin = runMono(false, installedAt + 1)
    const peak = (signal: Float32Array): number => signal.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)
    const curvature = largestSecondDifference(twin.signal) / peak(twin.signal)
    expect(largestSecondDifference(edited.signal)).toBeLessThanOrEqual(peak(edited.signal) * (1.25 * curvature + 2.5 / Math.round(0.005 * RATE)))
  })

  const filterOf = (instrument: Instrument, slot: number): { readonly fadeDir: number; readonly fadeLevel: number; readonly fadeTotal: number } =>
    instrument.running().copies[slot]![0]!.byId.get('filt')!
  const slotOf = (instrument: Instrument, pitch: number): number => instrument.voiceNotes().find((note) => note.pitch === pitch)!.slot

  /** At a high rate (a fade of 480 frames at 96 kHz, 960 at 192), the edit installed and its first block rendered, the fade running. */
  const installedAt = (rate: number, voices: { readonly count: number; readonly mode: 'poly' | 'mono' }): { readonly engine: Engine; readonly instrument: Instrument } => {
    const engine = new Engine(rate)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: filterVoice, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [], volume: 1, voices: { ...defaultVoiceSettings(voices.count), mode: voices.mode } })
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    const before = instrumentOf(engine)
    engine.apply(setPatch(gainBefore))
    for (let b = 0; b < 40 && instrumentOf(engine) === before; b++) render(engine, 1)
    const instrument = instrumentOf(engine)
    expect(instrument).not.toBe(before)
    const filter = filterOf(instrument, slotOf(instrument, 45))
    expect(filter.fadeDir).toBe(1)
    return { engine, instrument }
  }

  it('a mono voice that starts its next note mid-fade keeps the fade where it was', () => {
    const { engine, instrument } = installedAt(96000, { count: 1, mode: 'mono' })
    const slot = slotOf(instrument, 45)
    const level = filterOf(instrument, slot).fadeLevel
    engine.apply(noteOn('b', 52))
    render(engine, 1)
    expect(slotOf(instrument, 52)).toBe(slot)
    expect([filterOf(instrument, slot).fadeDir, filterOf(instrument, slot).fadeLevel]).toEqual([1, level + BLOCK])
  })

  it('a voice reset mid-fade (stolen, its steal fade over) ends its fade: its state is cleared, nothing in it to step into', () => {
    // At 192 kHz the install's fade is 960 frames, the steal's (3 ms) 576: the voice is reset while its inputs still fade in.
    const { engine, instrument } = installedAt(192000, { count: 1, mode: 'poly' })
    const stolen = slotOf(instrument, 45)
    engine.apply(noteOn('b', 52))
    render(engine, 1)
    expect(instrument.voiceNotes().find((note) => note.slot === stolen)?.fading).toBe(true)
    let blocks = 1
    while (instrument.voiceNotes().some((note) => note.slot === stolen)) {
      render(engine, 1)
      blocks++
    }
    expect(BLOCK * (blocks + 1)).toBeLessThan(Math.round(0.005 * 192000))
    const filter = filterOf(instrument, stolen)
    expect([filter.fadeDir, filter.fadeLevel]).toEqual([0, filter.fadeTotal])
    expect(instrument.running().copies[stolen]![0]!.fading).toBe(0)
  })

  it('a note that starts in a silent voice while the install’s duck goes down holds the changed inputs at 0; the install fades them up', () => {
    const engine = new Engine(RATE)
    addInstrument(engine, filterVoice)
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    const before = instrumentOf(engine)
    engine.apply(setPatch(gainBefore))
    render(engine, 1)
    expect(instrumentOf(engine)).toBe(before)
    engine.apply(noteOn('b', 52))
    render(engine, 1)
    expect(instrumentOf(engine)).toBe(before)
    const slot = slotOf(before, 52)
    // The old graph's filter in the new note's voice: its old source never runs into the state the install keeps.
    expect([filterOf(before, slot).fadeDir, filterOf(before, slot).fadeLevel]).toEqual([-1, 0])
    for (let b = 0; b < 40 && instrumentOf(engine) === before; b++) {
      render(engine, 1)
      if (instrumentOf(engine) === before) expect(filterOf(before, slot).fadeLevel).toBe(0)
    }
    const after = filterOf(instrumentOf(engine), slot)
    expect(after.fadeDir).toBe(1)
    expect(after.fadeLevel).toBeLessThan(after.fadeTotal)
  })
})

describe('the fades around builds that are dropped or follow each other', () => {
  /** A track whose insert graph is a delay, its input `in` or a gain of 0.5 before it, holding a 110 Hz sine. */
  const delayed = (gain: boolean, loose = 0): Patch =>
    fxOf(
      [...(gain ? [node('g', 'gain', { gain: 0.5 })] : []), node('dly', 'delay', { time: 0.05, feedback: 0, mix: 1 }), ...Array.from({ length: loose }, (_, i) => node(`l${i}`, 'lfo'))],
      [...(gain ? ['in.out>g.in', 'g.out>dly.in'] : ['in.out>dly.in']), 'dly.out>out.in'],
    )
  const fxNode = (engine: Engine, id: string): { readonly fadeDir: number; readonly fadeLevel: number; readonly fadeTotal: number } =>
    (runtime(engine) as unknown as { fx: { running: { running(): { stage: { byId: Map<string, { fadeDir: number; fadeLevel: number; fadeTotal: number }> } } } } }).fx.running.running().stage.byId.get(id)!
  const delayTrack = (rate = RATE): Engine => {
    const engine = new Engine(rate)
    addInstrument(engine, stateVoice(0.1), delayed(false))
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    return engine
  }

  it('a build dropped while it fades a kept node’s input down brings the input back up: the delay records the dip and nothing more', () => {
    const [edited, twin] = [delayTrack(), delayTrack()]
    // A gain put before the kept delay: the running delay's input fades down with the duck, a block of it.
    edited.apply(setFx(delayed(true)))
    render(edited, 1)
    render(twin, 1)
    expect(fxNode(edited, 'dly').fadeDir).toBe(-1)
    // Replaced by an edit that changes nothing heard, built a unit a block (forty LFOs): the first build is dropped.
    edited.setBuildBudget(1)
    edited.apply(setFx(delayed(false, 40)))
    const out = render(edited, 40)
    const unedited = render(twin, 40)
    expect(edited.building.count).toBe(1)
    // Back up within the fade, the delay's input is the twin's again; 50 ms after the dip its echo is too, bit for bit.
    expect(fxNode(edited, 'dly').fadeDir).toBe(0)
    const after = Math.round(0.06 * RATE) + 2 * BLOCK
    expect(sameBits(out.subarray(after), unedited.subarray(after))).toBe(true)
  })

  it('a kept node whose fade still rises at an install that finds the graph’s input silent carries the fade on', () => {
    // At 192 kHz a fade is 960 frames, seven and a half blocks: the next install comes while it rises.
    const engine = delayTrack(192000)
    const fx = (): unknown => (runtime(engine) as unknown as { fx: { running: unknown } }).fx.running
    // The gain before the kept delay, installed after the insert graph's dip (8 blocks); the instrument's own dip starts a block later.
    engine.apply(setFx(delayed(true)))
    render(engine, 1)
    engine.apply(setPatch({ ...stateVoice(0.1), nodes: [...stateVoice(0.1).nodes, node('more', 'gain', { gain: 0 })], connections: [...stateVoice(0.1).connections, ...noteGraphFrom([], ['osc.out>more.in', 'more.out>out.in']).connections] }))
    const first = fx()
    for (let b = 0; b < 20 && fx() === first; b++) render(engine, 1)
    expect(fx()).not.toBe(first)
    const rising = fxNode(engine, 'dly')
    expect(rising.fadeDir).toBe(1)
    // An edit that ducks nothing, installed at once (no budget): the instrument's mix is all the way down, and the delay reads only the
    // graph's input, but its fade from the last install is not cut short.
    const level = rising.fadeLevel
    const second = fx()
    engine.apply(setFx(delayed(true, 1)))
    expect(fx()).not.toBe(second)
    expect((runtime(engine) as unknown as { duck: { silent: boolean } }).duck.silent).toBe(true)
    const now = fxNode(engine, 'dly')
    expect([now.fadeDir, now.fadeLevel]).toEqual([1, level])
  })

  it('an input wire taken from a kept delay fades down, the install waits for it and leaves the stage at rest; wired again, it fades up from 0', () => {
    const engine = delayTrack()
    const fxStage = (): { readonly fading: number } => (runtime(engine) as unknown as { fx: { running: { running(): { stage: { fading: number } } } } }).fx.running.running().stage
    const fx = (): unknown => (runtime(engine) as unknown as { fx: { running: unknown } }).fx.running
    const cut = fxOf([node('dly', 'delay', { time: 0.05, feedback: 0, mix: 1 })], ['dly.out>out.in'])
    engine.apply(setFx(cut))
    render(engine, 1)
    const running = fxNode(engine, 'dly')
    expect(running.fadeDir).toBe(-1)
    const first = fx()
    for (let b = 0; b < 20 && fx() === first; b++) render(engine, 1)
    expect(fx()).not.toBe(first)
    // Down to 0 before the install; after it, nothing wired to fade up: the node and its stage at rest.
    expect(running.fadeLevel).toBe(0)
    expect([fxNode(engine, 'dly').fadeDir, fxStage().fading]).toEqual([0, 0])
    // Wired again: the install comes after the dip, and the input comes up from 0.
    engine.apply(setFx(delayed(false)))
    const second = fx()
    for (let b = 0; b < 20 && fx() === second; b++) render(engine, 1)
    expect(fx()).not.toBe(second)
    expect([fxNode(engine, 'dly').fadeDir, fxNode(engine, 'dly').fadeLevel, fxStage().fading]).toEqual([1, BLOCK, 1])
  })

  it.each([false, true])('a kept delay in the shared stage, its input unchanged, under a heard edit in the voice: after the dip, the unedited render bit for bit (a global knob bound into the gain before it: %s)', (knob) => {
    // The voice's sum reaches the delay through a boundary, and the knob (in the global stage) reaches the gain before it through its
    // table: nothing upstream of the delay changes, so its input does not fade.
    const voice = (more: boolean): Patch =>
      stateVoice(0.1, 0, {
        nodes: [node('room', 'delay', { time: 0.1, feedback: 0, mix: 1 }), ...(knob ? [node('k', 'control', { value: 0.2 })] : []), ...(more ? [node('more', 'gain', { gain: 0 })] : [])],
        wires: ['amp.out>room.in', 'room.out>out.in', ...(knob ? ['k.out>amp.param:gain'] : []), ...(more ? ['osc.out>more.in', 'more.out>out.in'] : [])],
      })
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addInstrument(engine, voice(false))
      engine.apply(noteOn('a', 45))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    edited.apply(setPatch(voice(true)))
    const out = render(edited, 80)
    const unedited = render(twin, 80)
    const dip = dipOf(out, unedited)
    expect(dip.first).toBe(0)
    expect(dip.last).toBeLessThan(2 * 240 + 2 * BLOCK)
    expect(sameBits(out.subarray(dip.last + 1), unedited.subarray(dip.last + 1))).toBe(true)
  })
})

describe('what a kept node plays, and an install nobody hears', () => {
  const peakOfSignal = (signal: Float32Array): number => signal.reduce((largest, value) => Math.max(largest, Math.abs(value)), 0)
  const duckOf = (engine: Engine, trackId = 't'): { readonly idle: boolean } => (runtime(engine, trackId) as unknown as { fx: { duck: { idle: boolean } } }).fx.duck
  const fxGraph = (engine: Engine): unknown => (runtime(engine) as unknown as { fx: { running: unknown } }).fx.running

  it('a kept Track audio node set to read another track ducks the install, and the kept delay behind it replays nothing', () => {
    const read = (trackId: string): Patch => {
      const graph = fxOf([node('ta', 'trackAudio'), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 })], ['ta.out>dly.in', 'dly.out>out.in', 'in.out>out.in'])
      return { ...graph, nodes: graph.nodes.map((n) => (n.id === 'ta' ? { ...n, trackId } : n)) }
    }
    const run = (edited: boolean): { readonly signal: Float32Array; readonly ducked: boolean } => {
      const engine = new Engine(RATE)
      addInstrument(engine, stateVoice(0.1), createDefaultFxGraph(), 4, 'a')
      addInstrument(engine, stateVoice(0.1), createDefaultFxGraph(), 4, 'b')
      addInstrument(engine, stateVoice(0.1), read('a'))
      engine.apply(noteOn('x', 45, 1, 'a'))
      engine.apply(noteOn('y', 52, 1, 'b'))
      render(engine, Math.round((1.5 * RATE) / BLOCK))
      const before = fxRuns(engine).get('ta')![0]
      if (edited) engine.apply(setFx(read('b')))
      let ducked = false
      const blocks = Math.ceil((2 * RATE) / BLOCK)
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) {
        out.set(render(engine, 1), b * BLOCK)
        if (!duckOf(engine).idle) ducked = true
      }
      expect(fxRuns(engine).get('ta')![0]).toBe(before)
      return { signal: out, ducked }
    }
    const edited = run(true)
    const twin = run(false)
    expect([edited.ducked, twin.ducked]).toEqual([true, false])
    const difference = edited.signal.map((value, i) => value - (twin.signal[i] as number))
    const fade = Math.round(0.005 * RATE)
    const corner = (peakOfSignal(edited.signal) + 3 * largestFirstDifference(edited.signal)) / fade
    const tone = largestThirdDifference(twin.signal.subarray(0, Math.round(0.02 * RATE))) / peakOfSignal(twin.signal)
    expect(largestThirdDifference(difference)).toBeLessThanOrEqual(2.5 * corner + 1.25 * tone * peakOfSignal(difference))
  })

  it('a comb pitched through a kept tuning node set to another file: the install ducks, and the kept delay behind it fades its input', () => {
    // The tuning node's output is a change (ADR-0010 rule 3: a kept node set to another tuning), so what it pitches does not go on. The
    // comb's own period jump still comes round inside it, every new period, after the dip: that is the comb's (open: no fade covers it).
    const combed = (tuningId: string): Patch => {
      const patch = noteGraphFrom(
        [{ id: 'note', type: 'note' }, node('tun', 'tuning'), node('osc', 'oscillator', { waveform: 0 }), node('pre', 'gain', { gain: 0.01 }), node('cmb', 'comb', { feedback: 0.9, damping: 0, mix: 1 }), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 }), { id: 'out', type: 'output' }],
        ['note.pitch>tun.in', 'note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>cmb.in', 'tun.out>cmb.param:pitch', 'cmb.out>dly.in', 'dly.out>out.in'],
      )
      return { ...patch, nodes: patch.nodes.map((n) => (n.id === 'tun' ? { ...n, tuningId } : n)) }
    }
    const engine = new Engine(RATE)
    threeTunings(engine)
    addInstrument(engine, combed(TUNING_A))
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    const before = instrumentOf(engine)
    const dly = (): { readonly fadeDir: number } => before.running().shared.byId.get('dly')!
    expect(dly().fadeDir).toBe(0)
    engine.apply(setPatch(combed(TUNING_B)))
    render(engine, 1)
    expect(instrumentOf(engine)).toBe(before)
    expect([(runtime(engine) as unknown as { duck: { idle: boolean } }).duck.idle, dly().fadeDir]).toEqual([false, -1])
    render(engine, 4)
    expect(instrumentOf(engine)).not.toBe(before)
  })

  it('a kept sampler that plays the same sample, under a heard edit elsewhere: after the dip, the unedited render bit for bit', () => {
    const graph = (more: boolean): Patch => {
      const g = fxOf(
        [node('one', 'constant', { value: 1 }), node('s', 'sampler'), node('dly', 'delay', { time: 0.1, feedback: 0, mix: 1 }), ...(more ? [node('more', 'gain', { gain: 0 })] : [])],
        ['one.out>s.gate', 's.out>dly.in', 'dly.out>out.in', ...(more ? ['in.out>more.in', 'more.out>out.in'] : [])],
      )
      return { ...g, nodes: g.nodes.map((n) => (n.id === 's' ? { ...n, sampleId: SAMPLE_A } : n)) }
    }
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      engine.apply({ type: 'sample/add', sample: { id: SAMPLE_A, sampleRate: RATE, channels: [Float32Array.from({ length: 4 * RATE }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 220 * i) / RATE))] } })
      addInstrument(engine, stateVoice(0.1), graph(false))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    edited.apply(setFx(graph(true)))
    const out = render(edited, 80)
    const unedited = render(twin, 80)
    const dip = dipOf(out, unedited)
    expect(dip.first).toBe(0)
    expect(dip.last).toBeLessThan(2 * 240 + 2 * BLOCK)
    expect(sameBits(out.subarray(dip.last + 1), unedited.subarray(dip.last + 1))).toBe(true)
  })

  /** An insert graph: the input dry to the output and into a delay with feedback, the delay's output wired when `heard`, a gain put before it when `gain`, and `loose` LFOs wired to nothing. */
  const aside = (gain: boolean, heard: boolean, loose = 0): Patch =>
    fxOf(
      [...(gain ? [node('g', 'gain', { gain: 0.5 })] : []), node('dly', 'delay', { time: 0.2, feedback: 0.9, mix: 1 }), ...Array.from({ length: loose }, (_, i) => node(`l${i}`, 'lfo'))],
      ['in.out>out.in', ...(gain ? ['in.out>g.in', 'g.out>dly.in'] : ['in.out>dly.in']), ...(heard ? ['dly.out>out.in'] : [])],
    )
  /** A track holding a 110 Hz sine through `aside(false, heard)`, played 40 blocks. */
  const asideTrack = (heard: boolean): Engine => {
    const engine = new Engine(RATE)
    addInstrument(engine, stateVoice(0.1), aside(false, heard))
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    return engine
  }
  const dly = (engine: Engine): FadeState => fxFade(engine, 'dly')!

  it('an install nobody hears with nothing to fade goes as before: inside its command with no budget, at the next edge with one', () => {
    const engine = asideTrack(true)
    const first = fxGraph(engine)
    engine.apply(setFx(aside(false, true, 1)))
    expect(fxGraph(engine)).not.toBe(first)
    expect(dly(engine).fadeDir).toBe(0)
    const sliced = asideTrack(true)
    sliced.setBuildBudget(BUILD_UNITS_PER_BLOCK)
    const before = fxGraph(sliced)
    sliced.apply(setFx(aside(false, true, 1)))
    expect(fxGraph(sliced)).toBe(before)
    render(sliced, 1)
    expect([sliced.building.lastInstalls, fxGraph(sliced) !== before]).toEqual([1, true])
  })

  it('an install nobody hears that changes the input of a kept delay nobody hears: the delay does not run (ADR-0008 rule 7), so its input is down at once and the install comes at the next edge; heard later, it takes its input in with no step', () => {
    const engine = asideTrack(false)
    const first = fxGraph(engine)
    const running = dly(engine)
    engine.apply(setFx(aside(true, false)))
    // Not installed in the command: the running delay's input is to fade down first; the output is not ducked.
    expect(fxGraph(engine)).toBe(first)
    expect(running.fadeDir).toBe(-1)
    let blocks = 0
    while (fxGraph(engine) === first && blocks < 10) {
      render(engine, 1)
      blocks++
      expect(duckOf(engine).idle).toBe(true)
    }
    // No sink reads the delay, so it does not run: its fade down is settled at its first skipped block, and the install is at the next
    // edge, before the second renders. The new delay, not heard either, does not run: its fade up is settled too.
    expect(blocks).toBe(2)
    expect(running.fadeLevel).toBe(0)
    expect([dly(engine).fadeDir, dly(engine).fadeLevel]).toEqual([0, dly(engine).fadeTotal])
    // What the fade guarded: the delay heard at a later install (its output wired) wakes as from dormancy, its input in over the wake's
    // fade (ADR-0008 rule 4), so no step enters its line to be replayed (the 110 Hz sine at −20 dBFS: no second difference above −60 dBFS, its echoes and feedback included).
    render(engine, 20)
    engine.apply(setFx(aside(true, true)))
    const heard = render(engine, Math.ceil((2 * RATE) / BLOCK))
    let largest = 0
    for (let i = 2; i < heard.length; i++) largest = Math.max(largest, Math.abs((heard[i] as number) - 2 * (heard[i - 1] as number) + (heard[i - 2] as number)))
    expect(20 * Math.log10(largest)).toBeLessThan(-60)
  })

  it('a build nobody hears, dropped while a kept delay’s input fades down, brings the input back up', () => {
    const engine = asideTrack(false)
    engine.apply(setFx(aside(true, false)))
    render(engine, 1)
    const running = dly(engine)
    expect(running.fadeDir).toBe(-1)
    // Replaced by an edit that changes nothing of the delay's, built a unit a block (forty LFOs): the first build is dropped.
    engine.setBuildBudget(1)
    engine.apply(setFx(aside(false, false, 40)))
    render(engine, 3)
    expect(engine.building.count).toBe(1)
    expect([running.fadeDir, running.fadeLevel]).toEqual([0, running.fadeTotal])
  })
})

describe('the sample a kept node plays now', () => {
  // A sample picked in the app arrives as `track/setSample` (or `master/setSample`): it sets the running instances and no plan. An
  // install compares the new plan with what the node plays now (`RunningNode.playing`), not with the running plan's field.
  const addSamples = (engine: Engine): void => {
    for (const [id, f] of [[SAMPLE_A, 220], [SAMPLE_B, 330], [SAMPLE_C, 440]] as const) {
      engine.apply({ type: 'sample/add', sample: { id, sampleRate: RATE, channels: [Float32Array.from({ length: 6 * RATE }, (_, i) => 0.1 * Math.sin((2 * Math.PI * f * i) / RATE))] } })
    }
  }
  /** A sampler held on by a constant gate, playing `sampleId` into a delay with feedback, in an insert graph (`start` its input node), with a loose LFO when `loose`. */
  const sampledGraph = (sampleId: string, loose: boolean, start = 'trackIn'): Patch => {
    const graph = noteGraphFrom(
      [{ id: 'in', type: start }, { id: 'one', type: 'constant' }, { id: 's', type: 'sampler' }, { id: 'dly', type: 'delay', params: { time: 0.2, feedback: 0.7, mix: 0.5 } }, { id: 'out', type: 'trackOut' }, ...(loose ? [{ id: 'loose', type: 'lfo' }] : [])],
      ['in.out>out.in', 'one.out>s.gate', 's.out>dly.in', 'dly.out>out.in'],
    )
    return { ...graph, nodes: graph.nodes.map((n) => (n.id === 's' ? { ...n, sampleId } : n)) }
  }
  /** The same in a voice: the sampler held on by the note's gate. */
  const sampledVoice = (sampleId: string, loose: boolean): Patch => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 's', type: 'sampler' }, { id: 'dly', type: 'delay', params: { time: 0.2, feedback: 0.7, mix: 0.5 } }, { id: 'out', type: 'output' }, ...(loose ? [{ id: 'loose', type: 'lfo' }] : [])],
      ['note.gate>s.gate', 's.out>dly.in', 'dly.out>out.in'],
    )
    return { ...patch, nodes: patch.nodes.map((n) => (n.id === 's' ? { ...n, sampleId } : n)) }
  }
  /**
   * The same in an instrument's shared stage: the sampler's constant gate comes through a dry delay (mix 0: the gate passes as it is),
   * a shared node, so the sampler is shared too (`planStages`).
   */
  const sampledShared = (sampleId: string, loose: boolean): Patch => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'one', type: 'constant' }, { id: 'dry', type: 'delay', params: { mix: 0 } }, { id: 's', type: 'sampler' }, { id: 'dly', type: 'delay', params: { time: 0.2, feedback: 0.7, mix: 0.5 } }, { id: 'out', type: 'output' }, ...(loose ? [{ id: 'loose', type: 'lfo' }] : [])],
      ['one.out>dry.in', 'dry.out>s.gate', 's.out>dly.in', 'dly.out>out.in'],
    )
    return { ...patch, nodes: patch.nodes.map((n) => (n.id === 's' ? { ...n, sampleId } : n)) }
  }
  /** A running node's instances and what it plays. */
  type Sampled = { readonly runs: readonly DspNode[]; readonly playing: { readonly sampleId: string | null } }
  const fxSampler = (engine: Engine): Sampled =>
    (runtime(engine) as unknown as { fx: { running: { running(): { stage: { byId: Map<string, Sampled> } } } } }).fx.running.running().stage.byId.get('s')!
  const instrumentDuck = (engine: Engine): { readonly idle: boolean } => (runtime(engine) as unknown as { duck: { idle: boolean } }).duck
  const fxDuck = (engine: Engine): { readonly idle: boolean } => (runtime(engine) as unknown as { fx: { duck: { idle: boolean } } }).fx.duck
  const masterDuck = (engine: Engine): { readonly idle: boolean } => (engine as unknown as { master: { duck: { idle: boolean } } }).master.duck
  /** Where the sampler is, how to set its sample and to send a plan, and which duck is its graph's. */
  const places = {
    'an insert graph': {
      start: (engine: Engine) => addInstrument(engine, stateVoice(0.1), sampledGraph(SAMPLE_A, false)),
      set: (sampleId: string): EngineCommand => ({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId }),
      plan: (sampleId: string): EngineCommand => setFx(sampledGraph(sampleId, true)),
      duck: fxDuck,
      sampler: fxSampler,
    },
    'a voice': {
      start: (engine: Engine) => {
        addInstrument(engine, sampledVoice(SAMPLE_A, false))
        engine.apply(noteOn('a', 45))
      },
      set: (sampleId: string): EngineCommand => ({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId }),
      plan: (sampleId: string): EngineCommand => setPatch(sampledVoice(sampleId, true)),
      duck: instrumentDuck,
      sampler: (engine: Engine): Sampled => {
        const instrument = instrumentOf(engine)
        return instrument.running().copies[instrument.voiceNotes()[0]!.slot]![0]!.byId.get('s') as unknown as Sampled
      },
    },
    'the shared stage': {
      start: (engine: Engine) => {
        addInstrument(engine, sampledShared(SAMPLE_A, false))
        engine.apply(noteOn('a', 45))
        expect(instrumentOf(engine).running().shared.byId.has('s')).toBe(true)
      },
      set: (sampleId: string): EngineCommand => ({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId }),
      plan: (sampleId: string): EngineCommand => setPatch(sampledShared(sampleId, true)),
      duck: instrumentDuck,
      sampler: (engine: Engine): Sampled => instrumentOf(engine).running().shared.byId.get('s') as unknown as Sampled,
    },
    'the master': {
      start: (engine: Engine) => {
        addInstrument(engine, stateVoice(0.1))
        engine.apply({ type: 'master/setFx', graph: sampledGraph(SAMPLE_A, false, MASTER_IN_TYPE) })
      },
      set: (sampleId: string): EngineCommand => ({ type: 'master/setSample', nodeId: 's', sampleId }),
      plan: (sampleId: string): EngineCommand => ({ type: 'master/setFx', graph: sampledGraph(sampleId, true, MASTER_IN_TYPE) }),
      duck: masterDuck,
      sampler: (engine: Engine): Sampled => (engine as unknown as { master: { running: { running(): { stage: { byId: Map<string, Sampled> } } } } }).master.running.running().stage.byId.get('s')!,
    },
  } as const

  it.each(Object.keys(places) as Array<keyof typeof places>)('set to another sample, then a plan naming that sample: no duck, bit for bit the unedited render (%s)', (where) => {
    const place = places[where]
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addSamples(engine)
      place.start(engine)
      render(engine, 40)
      engine.apply(place.set(SAMPLE_B))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    // An edit that adds a loose LFO: its plan names the sample the sampler plays now.
    edited.apply(place.plan(SAMPLE_B))
    const out = new Float32Array(80 * BLOCK)
    for (let b = 0; b < 80; b++) {
      out.set(render(edited, 1), b * BLOCK)
      expect(place.duck(edited).idle).toBe(true)
    }
    expect(sameBits(out, render(twin, 80))).toBe(true)
    // The sampler sounds there: the render is not bit for bit for want of anything to hear.
    expect(peakOf(out)).toBeGreaterThan(0.01)
  })

  it.each(['an insert graph', 'a voice'] as const)('a sample set live while a build of a plan naming another is pending wins at its install; a plan naming it then does not duck (%s)', (where) => {
    // The running sampler plays A; the pending plan names B; the set of C, made during the build, wins (`sampled`) and is recorded.
    const place = places[where]
    const engine = new Engine(RATE)
    addSamples(engine)
    place.start(engine)
    render(engine, 40)
    engine.setBuildBudget(1)
    engine.apply(place.plan(SAMPLE_B))
    render(engine, 2)
    expect(engine.building.count).toBe(1)
    engine.apply(place.set(SAMPLE_C))
    for (let b = 0; b < 200 && engine.building.count > 0; b++) render(engine, 1)
    render(engine, 20)
    const sampler = place.sampler(engine)
    expect([(sampler.runs[0] as unknown as { sampleId: string }).sampleId, sampler.playing.sampleId]).toEqual([SAMPLE_C, SAMPLE_C])
    engine.setBuildBudget(Number.POSITIVE_INFINITY)
    engine.apply(place.plan(SAMPLE_C))
    for (let b = 0; b < 40; b++) {
      render(engine, 1)
      expect(place.duck(engine).idle).toBe(true)
    }
  })

  it('a sample set live after the pending build has placed the kept sampler reaches the new graph (they share what it plays): no duck at the next plan naming it', () => {
    const engine = new Engine(RATE)
    addSamples(engine)
    addInstrument(engine, stateVoice(0.1), sampledGraph(SAMPLE_A, false))
    render(engine, 40)
    engine.setBuildBudget(1)
    engine.apply(setFx({ ...sampledGraph(SAMPLE_A, true), nodes: [...sampledGraph(SAMPLE_A, true).nodes, ...Array.from({ length: 4 }, (_, i) => node(`more${i}`, 'lfo'))] }))
    // Rendered until the build has made its node for the sampler, which shares the running one's `playing`.
    const placed = (): boolean => ((runtime(engine) as unknown as { fx: { pending: { build: { stage: { nodes: Array<{ id: string }> } } } | null } }).fx.pending?.build.stage.nodes ?? []).some((n) => n.id === 's')
    for (let b = 0; b < 100 && !placed(); b++) render(engine, 1)
    expect([placed(), engine.building.count]).toEqual([true, 1])
    engine.apply({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId: SAMPLE_B })
    for (let b = 0; b < 200 && engine.building.count > 0; b++) render(engine, 1)
    render(engine, 20)
    expect([(fxSampler(engine).runs[0] as unknown as { sampleId: string }).sampleId, fxSampler(engine).playing.sampleId]).toEqual([SAMPLE_B, SAMPLE_B])
    engine.setBuildBudget(Number.POSITIVE_INFINITY)
    engine.apply(setFx(sampledGraph(SAMPLE_B, false)))
    for (let b = 0; b < 40; b++) {
      render(engine, 1)
      expect(fxDuck(engine).idle).toBe(true)
    }
  })

  it('a Track audio node set to read another track by a plan, then a later plan naming it again: no duck', () => {
    const read = (trackId: string, loose: boolean): Patch => {
      const graph = fxOf([node('ta', 'trackAudio'), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 }), ...(loose ? [node('loose', 'lfo')] : [])], ['ta.out>dly.in', 'dly.out>out.in', 'in.out>out.in'])
      return { ...graph, nodes: graph.nodes.map((n) => (n.id === 'ta' ? { ...n, trackId } : n)) }
    }
    const engine = new Engine(RATE)
    addInstrument(engine, stateVoice(0.1), createDefaultFxGraph(), 4, 'a')
    addInstrument(engine, stateVoice(0.1), createDefaultFxGraph(), 4, 'b')
    addInstrument(engine, stateVoice(0.1), read('a', false))
    engine.apply(noteOn('x', 45, 1, 'a'))
    engine.apply(noteOn('y', 52, 1, 'b'))
    render(engine, 40)
    // The install records what the node reads now: track b.
    engine.apply(setFx(read('b', false)))
    render(engine, 40)
    engine.apply(setFx(read('b', true)))
    for (let b = 0; b < 40; b++) {
      render(engine, 1)
      expect(fxDuck(engine).idle).toBe(true)
    }
  })

  it('a tuning node set to another file by a plan, then a later plan naming it again: no duck', () => {
    const tuned = (tuningId: string, loose: boolean): Patch => {
      const patch = noteGraphFrom(
        [{ id: 'note', type: 'note' }, node('tun', 'tuning'), node('osc', 'oscillator', { waveform: 0 }), node('amp', 'gain', { gain: 0.1 }), { id: 'out', type: 'output' }, ...(loose ? [node('loose', 'lfo')] : [])],
        ['note.pitch>tun.in', 'tun.out>osc.param:pitch', 'osc.out>amp.in', 'amp.out>out.in'],
      )
      return { ...patch, nodes: patch.nodes.map((n) => (n.id === 'tun' ? { ...n, tuningId } : n)) }
    }
    const engine = new Engine(RATE)
    threeTunings(engine)
    addInstrument(engine, tuned(TUNING_A, false))
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    // The install records what the node maps through now: file C.
    engine.apply(setPatch(tuned(TUNING_C, false)))
    render(engine, 40)
    engine.apply(setPatch(tuned(TUNING_C, true)))
    for (let b = 0; b < 40; b++) {
      render(engine, 1)
      expect(instrumentDuck(engine).idle).toBe(true)
    }
  })

  it('a set whose node id is also a gain’s in the insert graph is not recorded on the gain: the insert graph’s next plan does not duck', () => {
    // `track/setSample` goes to the instrument and to the insert graph alike; a node there that plays no sample takes nothing.
    const voice = noteGraphFrom([{ id: 'note', type: 'note' }, { id: 's', type: 'sampler' }, { id: 'out', type: 'output' }], ['note.gate>s.gate', 's.out>out.in'])
    const fx = (loose: boolean): Patch => fxOf([node('s', 'gain', { gain: 1 }), node('dly', 'delay', { time: 0.2, feedback: 0.7, mix: 0.5 }), ...(loose ? [node('loose', 'lfo')] : [])], ['in.out>s.in', 's.out>dly.in', 'dly.out>out.in'])
    const engine = new Engine(RATE)
    addSamples(engine)
    addInstrument(engine, { ...voice, nodes: voice.nodes.map((n) => (n.id === 's' ? { ...n, sampleId: SAMPLE_A } : n)) }, fx(false))
    engine.apply(noteOn('a', 45))
    render(engine, 40)
    engine.apply({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId: SAMPLE_B })
    render(engine, 40)
    expect(fxSampler(engine).playing.sampleId).toBeNull()
    engine.apply(setFx(fx(true)))
    for (let b = 0; b < 40; b++) {
      render(engine, 1)
      expect(fxDuck(engine).idle).toBe(true)
    }
  })

  it('set to another sample, then a plan naming the first again: the install plays the plan’s, under a dip, and the delay behind replays nothing', () => {
    const run = (edited: boolean): { readonly signal: Float32Array; readonly ducked: boolean; readonly sampleId: string } => {
      const engine = new Engine(RATE)
      addSamples(engine)
      addInstrument(engine, stateVoice(0.1), sampledGraph(SAMPLE_A, false))
      render(engine, Math.round((1.5 * RATE) / BLOCK))
      engine.apply({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId: SAMPLE_B })
      render(engine, 40)
      if (edited) engine.apply(setFx(sampledGraph(SAMPLE_A, true)))
      let ducked = false
      const blocks = Math.ceil((2 * RATE) / BLOCK)
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) {
        out.set(render(engine, 1), b * BLOCK)
        if (!fxDuck(engine).idle) ducked = true
      }
      return { signal: out, ducked, sampleId: (fxRuns(engine).get('s')![0] as unknown as { sampleId: string }).sampleId }
    }
    const edited = run(true)
    const twin = run(false)
    expect([edited.sampleId, edited.ducked]).toEqual([SAMPLE_A, true])
    expect(twin.sampleId).toBe(SAMPLE_B)
    const difference = edited.signal.map((value, i) => value - (twin.signal[i] as number))
    const fade = Math.round(0.005 * RATE)
    const corner = (peakOf(edited.signal) + 3 * largestFirstDifference(edited.signal)) / fade
    const tone = largestThirdDifference(twin.signal.subarray(0, Math.round(0.02 * RATE))) / peakOf(twin.signal)
    expect(largestThirdDifference(difference)).toBeLessThanOrEqual(2.5 * corner + 1.25 * tone * peakOf(difference))
  })

  it('set to another sample by a plan, then a later plan naming it again: the second install is bit for bit, with no duck', () => {
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addSamples(engine)
      addInstrument(engine, stateVoice(0.1), sampledGraph(SAMPLE_A, false))
      render(engine, 40)
      // The install records what the sampler plays now: B.
      engine.apply(setFx(sampledGraph(SAMPLE_B, false)))
      render(engine, 40)
      return engine
    }) as [Engine, Engine]
    edited.apply(setFx(sampledGraph(SAMPLE_B, true)))
    const out = new Float32Array(80 * BLOCK)
    for (let b = 0; b < 80; b++) {
      out.set(render(edited, 1), b * BLOCK)
      expect(fxDuck(edited).idle).toBe(true)
    }
    expect(sameBits(out, render(twin, 80))).toBe(true)
  })

  it('a sample set while a build is pending wins at its install, and the next install compares with it: no duck, bit for bit', () => {
    const [edited, twin] = [0, 1].map(() => {
      const engine = new Engine(RATE)
      addSamples(engine)
      addInstrument(engine, stateVoice(0.1), sampledGraph(SAMPLE_A, false))
      render(engine, 40)
      engine.setBuildBudget(1)
      return engine
    }) as [Engine, Engine]
    // A build of a plan naming A, a unit a block; sample B set on the running graph while it is pending.
    edited.apply(setFx(sampledGraph(SAMPLE_A, true)))
    const out: number[] = []
    const unedited: number[] = []
    for (let b = 0; b < 60; b++) {
      if (b === 2) for (const engine of [edited, twin]) engine.apply({ type: 'track/setSample', trackId: 't', nodeId: 's', sampleId: SAMPLE_B })
      // Then a plan naming B, once the first is installed.
      if (b === 40) {
        expect(edited.building.count).toBe(0)
        edited.apply(setFx(sampledGraph(SAMPLE_B, false)))
      }
      out.push(...render(edited, 1))
      unedited.push(...render(twin, 1))
      expect(fxDuck(edited).idle).toBe(true)
    }
    expect((fxRuns(edited).get('s')![0] as unknown as { sampleId: string }).sampleId).toBe(SAMPLE_B)
    expect(sameBits(Float32Array.from(out), Float32Array.from(unedited))).toBe(true)
  })
})
