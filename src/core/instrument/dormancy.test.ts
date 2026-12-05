import { describe, expect, it, vi } from 'vitest'
import { ACTIVE_PARAM, ACTIVE_SPEC, type DspNode, LANE, type NodeDefinition, defaultNodeSetup, requireNodeDefinition } from '../dsp'
import { type ModuleDefinition, type Patch, type PatchNode, flattenScopes, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { dormancyOf, dormancyWalks } from './dormancy'
import { type RunningNode, type RunningStage, restartStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import type { DormancyMode } from './plan-dormancy'
import { type Given, givenTo } from './fixtures/given'
import { createNonFiniteCount } from './sanitize'
import { fadeGain } from './switch-fade'
import { LEAVING, OFF, RUNNING, SWITCH_STATE, SWITCH_TAIL, switchDormant } from './switch'

/*
 * Dormancy (ADR-0008 rules 5 to 8 and 10, I4b step 6's check): a node no sink reads never runs; a node nothing running reads stops
 * (backward), a node whose audio inputs read only buffers of parts that do not run stops once its tail has passed (forward: by the
 * buffers' silent state, as the stage's order reaches it, I4b step 7; sleep, the same rule under a quiet entry, is `sleep.test.ts`'s),
 * each in every stage copy on its own; what a dormant node leaves is what an off node leaves. It stops at once; a node that keeps its
 * input in its state wakes reset, its inputs in over one fade where nothing running read it (rule 4), with none where nothing arrived,
 * any other by rule 6. What a wake must sound like, block by block, is `dormancy-twin.test.ts`'s; the
 * faults the first build of the step had are `dormancy-wake.test.ts`'s.
 */

/**
 * A test node with 64 frames of latency (no shipped node declares any; `bypass.test.ts`'s): a pure delay of 64 frames, with a switch and
 * the pair `in`→`out`, so bypassed it passes its input 64 frames late through its latency line.
 */
const LATENCY = 64
const latent: NodeDefinition = {
  type: 'latent64',
  label: 'Latent',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [ACTIVE_SPEC],
  channels: 'lift',
  bypass: [{ input: 'in', output: 'out' }],
  latencySamples: () => LATENCY,
  tailSeconds: (setup) => LATENCY / setup.sampleRate,
  create: () => {
    const ring = new Float32Array(LATENCY)
    let at = 0
    return {
      reset: () => {
        ring.fill(0)
        at = 0
      },
      process: (ctx, io) => {
        const input = io.inputs[0]?.[0]
        const output = io.outputs[0]?.[0] as Float32Array
        for (let i = 0; i < ctx.frames; i++) {
          output[i] = ring[at] as number
          ring[at] = input === undefined ? 0 : (input[i] as number)
          at = (at + 1) % LATENCY
        }
      },
    }
  },
}
// Hoisted with the mock: the registry is read while the modules load, before the definition above exists.
const TEST_TYPES = vi.hoisted(() => new Map<string, NodeDefinition>())
TEST_TYPES.set(latent.type, latent)
/** The same node declaring no tail: it does not keep its input by its definition (`keepsInput`), and its latency line still does (ADR-0008 rule 3). */
const { tailSeconds: _tail, ...tailless } = latent
const bare: NodeDefinition = { ...tailless, type: 'latent64bare' }
TEST_TYPES.set(bare.type, bare)
/** The same node with a fade of 20 ms: its wake fade outlasts its reader's switch fade. */
const slow: NodeDefinition = { ...latent, type: 'latent64slow', fadeMs: 20 }
TEST_TYPES.set(slow.type, slow)

vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.findNodeDefinition(type),
    requireNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.requireNodeDefinition(type),
  }
})

const RATE = 48000
const BLOCK = 128
const SAMPLES = new SampleBank()
/** The switch's fade at the default 5 ms, in frames. */
const FADE = Math.round(0.005 * RATE)
/** The tick of a free-running sine at 55 Hz entering a reset filter at a voice's start (dBFS): the stated limit's figure in these tests. */
const TICK = -5.0

const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS. */
const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

/** A graph from node specs and wires `from.port>to.port` (`noteGraphFrom`), a modulation route where `@depth` follows. */
const graphOf = (nodes: Parameters<typeof noteGraphFrom>[0], wires: readonly string[]): Patch => {
  const patch = noteGraphFrom(nodes, wires.filter((wire) => !wire.includes('@')))
  const routes = wires.flatMap((wire, k) => {
    if (!wire.includes('@')) return []
    const [body = '', depth = '0'] = wire.split('@')
    const [from = '', to = ''] = body.split('>')
    const [fromNode = '', fromPort = ''] = from.split('.')
    const at = to.indexOf('.')
    return [{ id: `route-${k}`, from: { node: fromNode, port: fromPort }, to: { node: to.slice(0, at), port: to.slice(at + 1) }, role: 'route' as const, depth: Number(depth) }]
  })
  return { ...patch, connections: [...patch.connections, ...routes] }
}

const fxOf = (patch: Patch): FxGraph => new FxGraph(compileGraphPlan(patch, { sampleRate: RATE }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())

/** Each instance's `process` and `reset` calls (test-only spies on the instances). */
const spyOn = (node: RunningNode): { readonly calls: () => number; readonly resets: () => number } => {
  const runs = node.runs as DspNode[]
  const processes = runs.map((run) => vi.spyOn(run, 'process'))
  const resets = runs.map((run) => vi.spyOn(run, 'reset'))
  return { calls: () => processes.reduce((sum, spy) => sum + spy.mock.calls.length, 0), resets: () => resets.reduce((sum, spy) => sum + spy.mock.calls.length, 0) }
}

const stageOf = (fx: FxGraph): RunningStage => fx.running().stage
const sameBits = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
/**
 * The same bit for bit but at the frames whose input (`input`, frame by frame) is under −100 dBFS, and there within what that input
 * carried: what sleep cuts where a block of the entry is quiet, which with blocks of one frame the sine's zero crossings are (I4b step
 * 7, decision 23).
 */
const sameButSleep = (a: Float32Array, b: Float32Array, input: Float32Array): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (Object.is(a[i], b[i])) continue
    // Only a frame whose input is under −100 dBFS (a block of one frame there is quiet, and a node with no tail sleeps through it), and
    // by no more than that input carried.
    if (!(Math.abs(input[i] as number) < 1e-5) || !(Math.abs((a[i] as number) - (b[i] as number)) < 1e-5)) return false
  }
  return true
}
const nodeOf = (stage: RunningStage, id: string): RunningNode => stage.byId.get(id) as RunningNode
const indexOf = (stage: RunningStage, id: string): number => stage.nodes.findIndex((node) => node.id === id)
const stateOf = (stage: RunningStage, id: string): 'unheard' | 'dormant' | 'sleeping' | 'running' => dormancyOf(stage, indexOf(stage, id))

/** Block `block` of the 110 Hz sine at −20 dBFS. */
const sineBlock = (block: number, frames = BLOCK): Float32Array => {
  const x = new Float32Array(frames)
  for (let i = 0; i < frames; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 110 * (block * frames + i)) / RATE)
  return x
}

/** `blocks` blocks of the sine through the graph, `before(b)` called before block `b`: the left channel. */
const play = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0): Float32Array => {
  const left = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) {
    before?.(from + b)
    left.set((fx.process([sineBlock(from + b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  }
  return left
}

describe('static: a node no sink reads (ADR-0008 rule 7, decision 18)', () => {
  it('an unwired oscillator, and an LFO and a control on a math node with nothing after them, never run, from the graph\'s first block', () => {
    const fx = fxOf(
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'osc', type: 'oscillator' }, { id: 'l', type: 'lfo' }, { id: 'k', type: 'control' }, { id: 'm', type: 'add' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'l.out>m.a', 'k.out>m.param:b'],
      ),
    )
    const stage = stageOf(fx)
    const spies = ['osc', 'l', 'k', 'm'].map((id) => spyOn(nodeOf(stage, id)))
    play(fx, 20)
    for (const spy of spies) expect(spy.calls()).toBe(0)
    for (const id of ['osc', 'l', 'k', 'm']) expect(stateOf(stage, id)).toBe('unheard')
    expect(stateOf(stage, 'in')).toBe('running')
  })

  it('in every voice: an unwired oscillator in the voice stage never runs, a note played or not', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'loose', type: 'oscillator' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>out.in', 'note.pitch>loose.param:pitch'],
    )
    const instrument = new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    const spies = instrument.running().copies.flat().map((copy) => spyOn(nodeOf(copy, 'loose')))
    instrument.noteOn(57, 0.8)
    instrument.noteOn(60, 0.8)
    for (let b = 0; b < 10; b++) instrument.render(BLOCK)
    for (const spy of spies) expect(spy.calls()).toBe(0)
  })
})

describe('backward: nothing running reads it (rule 7)', () => {
  /** The sine dry to the output, and through a gain `g` whose `gain` an LFO is routed into, the gain's switch set by the test. */
  const routedInto = (): Patch =>
    graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo', params: { rate: 3 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>out.in', 'in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain@0.2'],
    )

  it('a node read only by a route into an off node is dormant once the node is off, and runs again from the block it comes on', () => {
    const fx = fxOf(routedInto())
    const stage = stageOf(fx)
    const lfo = spyOn(nodeOf(stage, 'l'))
    play(fx, 10)
    expect(lfo.calls()).toBe(10)
    fx.setParam('g', ACTIVE_PARAM, 0)
    // Read at block 10's end, the gain fades over blocks 11 and 12 (240 frames), off at block 12's end: the LFO runs through the fade.
    play(fx, 3, undefined, 10)
    expect(lfo.calls()).toBe(13)
    play(fx, 20, undefined, 13)
    expect(lfo.calls()).toBe(13)
    expect(stateOf(stage, 'l')).toBe('dormant')
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 33's end: the gain comes on from block 34, and the LFO with it.
    play(fx, 1, undefined, 33)
    expect(lfo.calls()).toBe(13)
    play(fx, 5, undefined, 34)
    expect(lfo.calls()).toBe(18)
    expect(stateOf(stage, 'l')).toBe('running')
  })

  it('a binding of a node dormant backward is not held: nothing that ran read it, and it follows the node again from the block both wake', () => {
    // A gain of the sine bound to a pan's position: the pan is its only reader. Off, the gain is dormant; back on, the pan follows it at once.
    const fx = fxOf(
      graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'n', type: 'gain', params: { gain: 0.5 } }, { id: 'r', type: 'pan' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>n.in', 'in.out>r.in', 'n.out>r.param:pan', 'r.out>out.in'],
      ),
    )
    const stage = stageOf(fx)
    play(fx, 10)
    fx.setParam('r', ACTIVE_PARAM, 0)
    play(fx, 20, undefined, 10)
    expect(stateOf(stage, 'n')).toBe('dormant')
    expect(switchDormant(nodeOf(stage, 'n'))).toBe(false)
    fx.setParam('r', ACTIVE_PARAM, 1)
    play(fx, 2, undefined, 30)
    // The pan's position (block rate) is the gain's last frame of the block, as a binding that follows reads it.
    const last = nodeOf(stage, 'n').ios[0]!.outputs[0]![0]![BLOCK - 1] as number
    expect(nodeOf(stage, 'r').values[0]).toBe(last)
  })

  it('a node fading by its own switch while its reader goes away finishes its fade before it stops, switched on or off', () => {
    // `x`, a delay, takes two fades to switch (480 frames), its only reader `g` one (240): switched in the same block, `g` is off while
    // `x` is still fading. Frozen there, `x` would stay half on or half off, and go on from there when `g` comes back.
    const patch = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'delay', params: { time: 0.01, mix: 1 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'])
    for (const [label, from, to, end] of [['switched on', 0, 1, RUNNING], ['switched off', 1, 0, OFF]] as const) {
      const fx = fxOf(patch)
      fx.setParam('x', ACTIVE_PARAM, from)
      play(fx, 20)
      const x = spyOn(nodeOf(stageOf(fx), 'x'))
      fx.setParam('x', ACTIVE_PARAM, to)
      fx.setParam('g', ACTIVE_PARAM, 0)
      play(fx, 15, undefined, 20)
      const sw = nodeOf(stageOf(fx), 'x').switch as NonNullable<RunningNode['switch']>
      expect(sw.state[SWITCH_STATE], label).toBe(end)
      // Its two fades (480 frames, read at block 20's end: blocks 21 to 24) run whole, though `g` is off from block 23: switching
      // off it runs block 20 too; switching on it then stops, unread.
      expect(x.calls(), label).toBe(to === 0 ? 5 : 4)
      // The freeze is its switch's, not dormancy's: both back inside its tail, it resumes what it froze, with no reset.
      fx.setParam('x', ACTIVE_PARAM, 1)
      fx.setParam('g', ACTIVE_PARAM, 1)
      play(fx, 6, undefined, 35)
      expect(x.resets(), label).toBe(to === 0 ? 0 : 1)
    }
  })

  it('an indicator keeps its source awake: an LFO shown on a display, nothing else after it, runs every block', () => {
    const fx = fxOf(noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'show', type: 'display' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'l.out>show.in']))
    const lfo = spyOn(nodeOf(stageOf(fx), 'l'))
    play(fx, 30)
    expect(lfo.calls()).toBe(30)
  })

  it('a compare node that feeds only a switch stays awake while the part it switches is off, so the part comes back', () => {
    const fx = fxOf(
      noteGraphFrom(
        [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 1 } }, { id: 'c', type: 'compare' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['in.out>g.in', 'g.out>out.in', 'k.out>c.a', 'c.out>g.param:active'],
      ),
    )
    const stage = stageOf(fx)
    const compare = spyOn(nodeOf(stage, 'c'))
    const control = spyOn(nodeOf(stage, 'k'))
    play(fx, 5)
    fx.setParam('k', 'value', 0)
    const off = play(fx, 40, undefined, 5)
    expect(off.subarray(10 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(compare.calls()).toBe(45)
    expect(control.calls()).toBe(45)
    expect(stateOf(stage, 'c')).toBe('running')
    fx.setParam('k', 'value', 1)
    const on = play(fx, 10, undefined, 45)
    expect(Math.max(...on.subarray(5 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
  })

  it('a bypassed reader still reads its pair\'s input: a compressor bypassed keeps what feeds its `in` running and leaves its sidechain\'s sources unread', () => {
    const patch = withBypass(
      noteGraphFrom(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'f', type: 'filter', params: { cutoff: 3000 } },
          { id: 'n', type: 'noise' },
          { id: 'side', type: 'gain' },
          { id: 'c', type: 'compressor' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>f.in', 'f.out>c.in', 'n.out>side.in', 'side.out>c.sidechain', 'c.out>out.in'],
      ),
      'c',
    )
    const fx = fxOf(patch)
    const stage = stageOf(fx)
    const [filter, noise, side] = ['f', 'n', 'side'].map((id) => spyOn(nodeOf(stage, id)))
    play(fx, 5)
    fx.setParam('c', ACTIVE_PARAM, 0)
    play(fx, 30, undefined, 5)
    expect(filter!.calls()).toBe(35)
    expect(stateOf(stage, 'f')).toBe('running')
    for (const id of ['n', 'side']) expect(stateOf(stage, id), id).toBe('dormant')
    const [noiseCalls, sideCalls] = [noise!.calls(), side!.calls()]
    expect(noiseCalls).toBeLessThan(15)
    play(fx, 10, undefined, 35)
    expect([noise!.calls(), side!.calls()]).toEqual([noiseCalls, sideCalls])
  })
})

/** `patch` with the node `id` set to be bypassed while inactive. */
const withBypass = (patch: Patch, id: string): Patch => ({ ...patch, nodes: patch.nodes.map((node) => (node.id === id ? { ...node, whenInactive: 'bypass' as const } : node)) })

describe('forward: nothing running feeds it at an audio input, its tail passed (rule 8, decision 17)', () => {
  /** The sine dry to the output; an oscillator into a resonant low-pass (a tail of about 15 blocks) whose cutoff an LFO moves, to the output. */
  const filtered = (): Patch =>
    graphOf(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'f', type: 'filter', params: { cutoff: 300, resonance: 4 } },
        { id: 'l', type: 'lfo', params: { rate: 2 } },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>out.in', 'osc.out>f.in', 'f.out>out.in', 'l.out>f.param:cutoff@0.05'],
    )
  /** The filter's tail as the switch worked it out, in frames. */
  const tailOf = (stage: RunningStage): number => (nodeOf(stage, 'f').switch as NonNullable<RunningNode['switch']>).state[SWITCH_TAIL] as number

  it('a filter after a switched-off oscillator stops after its tail though a running LFO moves its cutoff: by the longest tail its values gave since the count began; the LFO runs on (it still reads it); its output is 0', () => {
    const fx = fxOf(filtered())
    const stage = stageOf(fx)
    const [filter, lfo] = ['f', 'l'].map((id) => spyOn(nodeOf(stage, id)))
    play(fx, 10)
    fx.setParam('osc', ACTIVE_PARAM, 0)
    // Read at block 10's end, faded over 240 frames, off at block 12's end: from block 13 the oscillator's output is silent (cleared as it
    // is first skipped), and the filter's count begins there.
    play(fx, 3, undefined, 10)
    expect(stateOf(stage, 'f')).toBe('running')
    // The tail is worked out where the count begins and again after every block it runs, from the cutoff the LFO has brought it to. Its
    // deadline is the count's start plus the longest of those (a shorter tail never brings it in): it runs a block while that block's
    // first frame is before the deadline as it stands, and stops, at its turn, in the first block where it is not.
    const definition = requireNodeDefinition('filter')
    const declared = (): number => Math.ceil((definition.tailSeconds as NonNullable<NodeDefinition['tailSeconds']>)(defaultNodeSetup(definition, RATE), nodeOf(stage, 'f').values) * RATE)
    const tails: number[] = []
    let longest = 0
    let stopped = -1
    const walks = dormancyWalks()
    for (let block = 13; block < 80 && stopped < 0; block++) {
      const due = block > 13 && block * BLOCK >= 13 * BLOCK + longest
      play(fx, 1, undefined, block)
      if (stateOf(stage, 'f') === 'dormant') stopped = block
      else {
        // What it ran this block against: its declaration at the values it holds now.
        expect(tailOf(stage), `block ${block}`).toBe(declared())
        tails.push(tailOf(stage))
        longest = Math.max(longest, tailOf(stage))
      }
      expect(stopped === block, `block ${block}`).toBe(due)
    }
    expect(stopped).toBeGreaterThan(13 + 5)
    // The LFO moved the tail; the longest it gave set the stop, later than the tail it ended on.
    expect(new Set(tails).size).toBeGreaterThan(5)
    expect(longest).toBeGreaterThan(tails[tails.length - 1] as number)
    play(fx, 20, undefined, stopped + 1)
    expect(stateOf(stage, 'f')).toBe('dormant')
    // It ran every block before the one it stopped in, and stopped at once, with no fade (it wakes reset). The filter, stopped by
    // silence, still reads the LFO (ADR-0008 rule 7, the owner's call on 2026-11-29): the LFO runs every block, and no walk followed.
    expect(stateOf(stage, 'l')).toBe('running')
    expect(filter!.calls()).toBe(stopped)
    expect(lfo!.calls()).toBe(stopped + 21)
    expect(dormancyWalks()).toBe(walks)
    expect(nodeOf(stage, 'f').ios[0]!.outputs[0]!.every((view) => view.every((value) => value === 0))).toBe(true)
    expect(nodeOf(stage, 'l').ios[0]!.outputs[0]!.some((view) => view.some((value) => value !== 0))).toBe(true)
    expect(switchDormant(nodeOf(stage, 'f'))).toBe(true)
  })

  it('is reset when it wakes, past its tail or not: a node that keeps its input in its state wakes from dormancy empty (rule 4)', () => {
    const fx = fxOf(filtered())
    const stage = stageOf(fx)
    const filter = spyOn(nodeOf(stage, 'f'))
    play(fx, 10)
    fx.setParam('osc', ACTIVE_PARAM, 0)
    play(fx, 60, undefined, 10)
    expect(stateOf(stage, 'f')).toBe('dormant')
    expect(filter.resets()).toBe(0)
    // Long after: the oscillator comes on, the filter wakes with it, reset first.
    play(fx, 200, undefined, 70)
    fx.setParam('osc', ACTIVE_PARAM, 1)
    play(fx, 3, undefined, 270)
    expect(stateOf(stage, 'f')).toBe('running')
    expect(filter.resets()).toBe(1)
    // Off again until it is dormant, then on a block after it stopped: reset again, whatever the absence (its input ran on meanwhile
    // in the render without walks; what it held would come back displaced in time).
    fx.setParam('osc', ACTIVE_PARAM, 0)
    let block = 273
    while (stateOf(stage, 'f') === 'running' && block < 400) play(fx, 1, undefined, block++)
    expect(stateOf(stage, 'f')).toBe('dormant')
    fx.setParam('osc', ACTIVE_PARAM, 1)
    play(fx, 3, undefined, block)
    expect(stateOf(stage, 'f')).toBe('running')
    expect(filter.resets()).toBe(2)
  })

  it('a node with a tail and no audio input keeps rule 6: an envelope read only by an off gain resumes inside its tail, and is reset past it', () => {
    // The envelope (a release of 2 s: its tail) on a gain's cv, the gain its only reader: off, the envelope is dormant backward.
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 1 } }, { id: 'e', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 2 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>g.in', 'k.out>e.gate', 'e.out>g.cv', 'g.out>out.in'],
    )
    for (const [away, resets] of [[20, 0], [1200, 1]] as const) {
      const fx = fxOf(patch)
      const stage = stageOf(fx)
      const envelope = spyOn(nodeOf(stage, 'e'))
      play(fx, 10)
      fx.setParam('g', ACTIVE_PARAM, 0)
      play(fx, away, undefined, 10)
      expect(stateOf(stage, 'e'), `${away} blocks`).toBe('dormant')
      fx.setParam('g', ACTIVE_PARAM, 1)
      play(fx, 5, undefined, 10 + away)
      expect(stateOf(stage, 'e'), `${away} blocks`).toBe('running')
      expect(envelope.resets(), `${away} blocks`).toBe(resets)
    }
  })

  /** The same patch rendered with the walks (`walk`) and without them (`static`): its output, the watched node's state at the end. */
  const bothWays = (patch: Patch, blocks: number, offAt: number, watch: string, also?: (fx: FxGraph, block: number) => void): { walk: Float32Array; plain: Float32Array; state: string } => {
    const renders = (['walk', 'static'] as const).map((dormancy) => {
      const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE, dormancy }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
      const before = (b: number): void => {
        if (b === offAt) fx.setParam('osc', ACTIVE_PARAM, 0)
        also?.(fx, b)
      }
      return { out: play(fx, blocks, before), state: stateOf(stageOf(fx), watch) }
    })
    return { walk: (renders[0] as { out: Float32Array }).out, plain: (renders[1] as { out: Float32Array }).out, state: (renders[0] as { state: string }).state }
  }

  it('a node none of whose outputs carries audio does not go forward dormant: a follower, a level meter and a pitch detector after a switched-off oscillator run on, their readers bit for bit the render without walks', () => {
    const osc = { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } }
    const ends = [{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }]
    const cases: ReadonlyArray<readonly [string, Patch, string]> = [
      // A gate of a meter: at rest the meter reads its floor (−120 dB), the map 0, the gain closed; a cleared meter would read 0 dB, open.
      ['level → map range → binding', graphOf([...ends, osc, { id: 'lv', type: 'level', params: { mode: 1, time: 100 } }, { id: 'm', type: 'mapRange', params: { inMin: -60, inMax: 0, outMin: 0, outMax: 1 } }, { id: 'g', type: 'gain' }], ['in.out>g.in', 'g.out>out.in', 'osc.out>lv.in', 'lv.out>m.in', 'm.out>g.param:gain']), 'lv'],
      ['level → route', graphOf([...ends, osc, { id: 'lv', type: 'level', params: { mode: 1, time: 100 } }, { id: 'g', type: 'gain' }], ['in.out>g.in', 'g.out>out.in', 'osc.out>lv.in', 'lv.out>g.param:gain@0.005']), 'lv'],
      ['follower → binding', graphOf([...ends, osc, { id: 'f', type: 'follower', params: { release: 20 } }, { id: 'g', type: 'gain' }], ['in.out>g.in', 'g.out>out.in', 'osc.out>f.in', 'f.out>g.param:gain']), 'f'],
      ['follower → route', graphOf([...ends, osc, { id: 'f', type: 'follower', params: { release: 20 } }, { id: 'g', type: 'gain' }], ['in.out>g.in', 'g.out>out.in', 'osc.out>f.in', 'f.out>g.param:gain@0.5']), 'f'],
      // A second oscillator tuned by the pitch it heard: the detector holds its last pitch; a cleared one would drop it to 8 Hz.
      ['pitch → Hz to MIDI → a second oscillator, its confidence → route', graphOf([...ends, osc, { id: 'p', type: 'pitch' }, { id: 'h', type: 'hzToMidi' }, { id: 'o2', type: 'oscillator', params: { waveform: 0, pitch: 60 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }], ['osc.out>p.in', 'p.out>h.hz', 'h.out>o2.param:pitch', 'o2.out>g.in', 'g.out>out.in', 'p.confidence>g.param:gain@0.5']), 'p'],
    ]
    // 1300 blocks: 3.5 s, past what was a level meter's tail (2.78 s).
    for (const [label, patch, watch] of cases) {
      const { walk, plain, state } = bothWays(patch, 1300, 40, watch)
      expect(state, label).toBe('running')
      expect(sameBits(walk, plain), label).toBe(true)
    }
  })

  it('a compressor whose gain reduction is read stays awake after its source stops, its readers bit for bit the render without walks; with `gr` unread it goes forward dormant', () => {
    // Threshold −40, ratio 10: 35 dB of reduction while it compresses, still 34.8 dB three blocks after the source's switch is read off,
    // where it went dormant: a binding held that, a route jumped to 0 (−23.2 dBFS against −85.8).
    const compressor = (wire: string | null): Patch =>
      graphOf(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'c', type: 'compressor', params: { threshold: -40, ratio: 10, release: 120 } },
          { id: 'g', type: 'gain' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>g.in', 'g.out>out.in', 'osc.out>c.in', 'c.out>out.in', ...(wire === null ? [] : [wire])],
      )
    for (const [label, wire] of [['binding', 'c.gr>g.param:gain'], ['route', 'c.gr>g.param:gain@0.05']] as const) {
      const { walk, plain, state } = bothWays(compressor(wire), 300, 40, 'c')
      expect(state, label).toBe('running')
      expect(sameBits(walk, plain), label).toBe(true)
    }
    // Its `gr` unread: nothing it gives at rest is read, so it goes forward dormant once its source has stopped and it has let go (it
    // declares no tail: 120 ms of release from 0 dBFS, about 3.3 s). Not before: it holds 34.8 dB of reduction there.
    expect(bothWays(compressor(null), 300, 40, 'c').state).toBe('running')
    const { walk, plain, state } = bothWays(compressor(null), 1400, 40, 'c')
    expect(state).toBe('dormant')
    expect(sameBits(walk, plain)).toBe(true)
  })

  it('a tail at the cap of `tailSeconds` is not known to have ended: a delay at 2 s, feedback 0.95 (208 s to −80 dB), and 0.7 s at 0.9 never go forward dormant', () => {
    for (const params of [{ time: 2, feedback: 0.95, mix: 1 }, { time: 0.7, feedback: 0.9, mix: 1 }]) {
      const patch = graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } }, { id: 'd', type: 'delay', params }, { id: 'k', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['osc.out>d.in', 'd.out>out.in', 'in.out>k.in', 'k.out>out.in'],
      )
      // 32 s after the oscillator's switch: past the cap's 30 s, where the echoes were cut (−6.7 dBFS, and −48.8 dBFS rms mid-echo). At
      // 31 s a gain on the input is switched off: a walk there, past the cap, which must still leave the delay running.
      const late = 40 + Math.ceil((31 * RATE) / BLOCK)
      const { walk, plain, state } = bothWays(patch, 40 + Math.ceil((32 * RATE) / BLOCK), 40, 'd', (fx, b) => b === late && fx.setParam('k', ACTIVE_PARAM, 0))
      expect(state, `${params.time} s`).toBe('running')
      expect(sameBits(walk, plain), `${params.time} s`).toBe(true)
    }
  })

  it('a binding from a node dormant forward holds its last value while it sleeps (rule 5), and goes back to it when it wakes', () => {
    // A filter (its output carries audio) after an oscillator, bound to a pan's position, the pan on the sine.
    const fx = fxOf(
      graphOf(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'flt', type: 'filter' },
          { id: 'p', type: 'pan' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>p.in', 'p.out>out.in', 'osc.out>flt.in', 'flt.out>p.param:pan'],
      ),
    )
    const stage = stageOf(fx)
    const pan = nodeOf(stage, 'p')
    const panAt = (): number => pan.values[0] as number
    play(fx, 30)
    fx.setParam('osc', ACTIVE_PARAM, 0)
    // The filter runs its tail after the oscillator's fade, then sleeps.
    let blocks = 0
    while (stateOf(stage, 'flt') !== 'dormant' && blocks < 400) play(fx, 1, undefined, 30 + blocks++)
    expect(blocks).toBeLessThan(400)
    // The pan holds what it read at that block's last frame.
    const held = panAt()
    play(fx, 20, undefined, 30 + blocks)
    expect(panAt()).toBe(held)
    expect(nodeOf(stage, 'flt').ios[0]!.outputs[0]!.every((view) => view.every((value) => value === 0))).toBe(true)
    fx.setParam('osc', ACTIVE_PARAM, 1)
    play(fx, 30, undefined, 50 + blocks)
    expect(stateOf(stage, 'flt')).toBe('running')
    expect(panAt()).not.toBe(held)
  })

  it('a gain whose audio input an off oscillator feeds stops at once though a running LFO moves its cv, and the LFO runs on; a math node fed only by an off LFO does not stop', () => {
    const fx = fxOf(
      graphOf(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'osc', type: 'oscillator' },
          { id: 'l', type: 'lfo' },
          { id: 'l2', type: 'lfo' },
          { id: 'g', type: 'gain' },
          { id: 'm', type: 'add' },
          { id: 'show', type: 'display' },
          { id: 'out', type: 'trackOut' },
        ],
        ['in.out>out.in', 'osc.out>g.in', 'l.out>g.cv', 'g.out>out.in', 'l2.out>m.a', 'm.out>show.in'],
      ),
    )
    const stage = stageOf(fx)
    const [gain, math, lfo] = ['g', 'm', 'l'].map((id) => spyOn(nodeOf(stage, id)))
    play(fx, 5)
    fx.setParam('osc', ACTIVE_PARAM, 0)
    fx.setParam('l2', ACTIVE_PARAM, 0)
    play(fx, 3, undefined, 5)
    // Off at block 7's end (its fade over blocks 6 and 7): from block 8 its output is silent, and the gain, which has no tail, stops at
    // its turn in that block, its cv's LFO running (a wire into a value input does not count). The gain, stopped by silence, still reads
    // the LFO (rule 7): the LFO runs on, every block.
    expect(gain!.calls()).toBe(8)
    play(fx, 1, undefined, 8)
    expect(gain!.calls()).toBe(8)
    expect(stateOf(stage, 'g')).toBe('dormant')
    play(fx, 9, undefined, 9)
    expect(gain!.calls()).toBe(8)
    expect(lfo!.calls()).toBe(18)
    expect(stateOf(stage, 'l')).toBe('running')
    expect(math!.calls()).toBe(18)
    expect(stateOf(stage, 'm')).toBe('running')
  })
})

/** An instrument of `patch` with `voices` voices (one lane, or the unison's), compiled as the diff compiles it. */
const instrumentOf = (patch: Patch, voices: number | { readonly count: number; readonly unison: { readonly lanes: number; readonly detune: number; readonly spread: number; readonly blend: number } } = 2): Instrument =>
  new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount())

/** `blocks` blocks of the instrument's first channel. */
const renderOf = (instrument: Instrument, blocks: number): Float32Array => {
  const out = new Float32Array(blocks * BLOCK)
  for (let b = 0; b < blocks; b++) out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
  return out
}

describe('per voice and lane (rule 10, decision 6)', () => {
  /**
   * Two velocity layers, each an oscillator into a filter into the amp, both switched by a compare on the note's velocity (A above 0.5, B
   * below), each filter's cutoff moved by an LFO of its layer that has no switch of its own; `layers` the ones the patch keeps.
   */
  const layered = (layers: 'AB' | 'A' | 'B'): Patch => {
    const layer = (name: 'A' | 'B', compare: string): { readonly nodes: Array<{ id: string; type: string; params: Record<string, number> }>; readonly wires: string[] } => ({
      nodes: [
        { id: `osc${name}`, type: 'oscillator', params: { waveform: 0 } },
        { id: `f${name}`, type: 'filter', params: { cutoff: name === 'A' ? 1200 : 800 } },
        { id: `l${name}`, type: 'lfo', params: { rate: name === 'A' ? 3 : 5 } },
      ],
      wires: [`note.pitch>osc${name}.param:pitch`, `osc${name}.out>f${name}.in`, `f${name}.out>amp.in`, `l${name}.out>f${name}.param:cutoff@0.05`, `${compare}.out>osc${name}.param:active`, `${compare}.out>f${name}.param:active`],
    })
    const a = layer('A', 'cA')
    const b = layer('B', 'cB')
    const kept = [...(layers.includes('A') ? [a] : []), ...(layers.includes('B') ? [b] : [])]
    return graphOf(
      [
        { id: 'note', type: 'note' },
        { id: 'cA', type: 'compare' },
        { id: 'cB', type: 'compare', params: { a: 0.5 } },
        ...kept.flatMap((each) => each.nodes),
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
        { id: 'amp', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.velocity>cA.a', 'note.velocity>cB.param:b', ...kept.flatMap((each) => each.wires), 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
  }

  it('a node off at one note\'s end and read on at the next note\'s first read wakes as from long ago: a comb is reset, nothing of the last note rings in it', () => {
    // A comb (its line per voice, its tail seconds at feedback 0.9) switched off while the note rings, so it freezes ringing; the next
    // note, the oscillator off, reads it on in its first block: reset, it gives nothing; not reset, the last note's ring.
    const patch = graphOf(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'cb', type: 'comb', params: { feedback: 0.9 } },
        { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
        { id: 'amp', type: 'gain' },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>cb.in', 'cb.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const instrument = new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    const copy = instrument.running().copies[0]?.[0] as RunningStage
    instrument.noteOn(57, 0.8)
    for (let b = 0; b < 20; b++) instrument.render(BLOCK)
    instrument.setParam('cb', ACTIVE_PARAM, 0)
    for (let b = 0; b < 10; b++) instrument.render(BLOCK)
    instrument.noteOff(57)
    for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    instrument.setParam('cb', ACTIVE_PARAM, 1)
    instrument.setParam('osc', ACTIVE_PARAM, 0)
    instrument.noteOn(57, 0.8)
    let largest = 0
    for (let b = 0; b < 10; b++) {
      instrument.render(BLOCK)
      for (const value of nodeOf(copy, 'cb').ios[0]!.outputs[0]![0]!) largest = Math.max(largest, Math.abs(value))
    }
    expect(largest).toBe(0)
  })

  it('velocity layers: two held voices on different layers each run only their own branch from their first frame, the masks from their second', () => {
    const instrument = instrumentOf(layered('AB'))
    const copies = instrument.running().copies
    const spies = copies.map((stages) => Object.fromEntries(['oscA', 'fA', 'lA', 'oscB', 'fB', 'lB'].map((id) => [id, spyOn(nodeOf(stages[0] as RunningStage, id))])))
    instrument.noteOn(57, 0.8)
    instrument.noteOn(64, 0.3)
    const slots = instrument.voiceNotes().map((note) => note.slot)
    renderOf(instrument, 20)
    const [high, low] = slots.map((slot) => spies[slot] as Record<string, ReturnType<typeof spyOn>>) as [Record<string, ReturnType<typeof spyOn>>, Record<string, ReturnType<typeof spyOn>>]
    // Its own layer every block; the other's switched nodes never, and the other's LFO (no switch of its own) in the first block only.
    expect([high.oscA!.calls(), high.fA!.calls(), high.lA!.calls()]).toEqual([20, 20, 20])
    expect([high.oscB!.calls(), high.fB!.calls(), high.lB!.calls()]).toEqual([0, 0, 1])
    expect([low.oscB!.calls(), low.fB!.calls(), low.lB!.calls()]).toEqual([20, 20, 20])
    expect([low.oscA!.calls(), low.fA!.calls(), low.lA!.calls()]).toEqual([0, 0, 1])
  })

  it('a voice that starts again from silence runs, in its first block, every part that is not switched off, what its last note left dormant too', () => {
    const instrument = instrumentOf(layered('AB'), 1)
    const slot = (): number => instrument.voiceNotes()[0]!.slot
    instrument.noteOn(45, 0.8)
    const copy = instrument.running().copies[slot()]![0]!
    renderOf(instrument, 10)
    // Layer B off by velocity: its LFO dormant from the second block.
    expect(stateOf(copy, 'lB')).toBe('dormant')
    instrument.noteOff(45)
    for (let b = 0; b < 400 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    expect(instrument.activeVoiceCount).toBe(0)
    const lfo = spyOn(nodeOf(copy, 'lB'))
    instrument.noteOn(52, 0.3)
    expect(instrument.running().copies[slot()]![0]).toBe(copy)
    renderOf(instrument, 1)
    expect(lfo.calls()).toBe(1)
    renderOf(instrument, 5)
    expect(lfo.calls()).toBe(6)
  })

  it('velocity layers: the output is the same notes with the other branch removed, bit for bit, with no click', () => {
    // The 110 Hz sine and a fifth above it, at −20 dBFS each at the amp's full level.
    const both = instrumentOf(layered('AB'))
    both.noteOn(45, 0.8)
    both.noteOn(52, 0.3)
    const out = renderOf(both, 60)
    const onlyA = instrumentOf(layered('A'))
    onlyA.noteOn(45, 0.8)
    const onlyB = instrumentOf(layered('B'))
    onlyB.noteOn(52, 0.3)
    const [a, b] = [renderOf(onlyA, 60), renderOf(onlyB, 60)]
    const sum = a.map((value, i) => value + (b[i] as number))
    expect(Buffer.from(out.buffer).equals(Buffer.from(Float32Array.from(sum).buffer))).toBe(true)
    expect(secondDifference(out)).toBeLessThan(-60)
  })

  it('a voice node read only by a shared node that is not running is dormant in every copy, and wakes with it', () => {
    const patch = graphOf(
      [
        { id: 'note', type: 'note' },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'l', type: 'lfo' },
        { id: 'g', type: 'gain', params: { gain: 0.2 } },
        { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0.5 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'l.out>g.param:gain@0.05', 'g.out>d.in', 'd.out>out.in'],
    )
    const instrument = instrumentOf(patch, 3)
    const copies = instrument.running().copies
    instrument.noteOn(57, 0.8)
    instrument.noteOn(60, 0.8)
    renderOf(instrument, 5)
    const sounding = instrument.voiceNotes().map((note) => copies[note.slot]![0]!)
    instrument.setParam('d', ACTIVE_PARAM, 0)
    renderOf(instrument, 10)
    for (const copy of sounding) for (const id of ['osc', 'l', 'g']) expect(stateOf(copy, id), id).toBe('dormant')
    const spies = sounding.map((copy) => spyOn(nodeOf(copy, 'osc')))
    renderOf(instrument, 5)
    for (const spy of spies) expect(spy.calls()).toBe(0)
    instrument.setParam('d', ACTIVE_PARAM, 1)
    const back = renderOf(instrument, 10)
    for (const copy of sounding) expect(stateOf(copy, 'osc')).toBe('running')
    for (const spy of spies) expect(spy.calls()).toBeGreaterThan(5)
    expect(Math.max(...back.map(Math.abs))).toBeGreaterThan(0.01)
    expect(secondDifference(back)).toBeLessThan(-60)
  })

  it('per lane: a switch bound to the lane\'s position runs each lane\'s own branch, and an LFO of the other branch is dormant per lane', () => {
    const patch = graphOf(
      [
        { id: 'note', type: 'note' },
        { id: 'right', type: 'compare', params: { b: 0 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
        { id: 'l', type: 'lfo' },
        { id: 'g', type: 'gain', params: { gain: 0.1 } },
        { id: 'dry', type: 'gain', params: { gain: 0.1 } },
        { id: 'out', type: 'output' },
      ],
      ['note.lane>right.a', 'note.pitch>osc.param:pitch', 'osc.out>g.in', 'osc.out>dry.in', 'l.out>g.param:gain@0.05', 'right.out>g.param:active', 'g.out>out.in', 'dry.out>out.in'],
    )
    const instrument = instrumentOf(patch, { count: 2, unison: { lanes: 4, detune: 10, spread: 0, blend: 1 } })
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 10)
    const slot = instrument.voiceNotes()[0]!.slot
    const lanes = instrument.running().copies[slot]!
    const facts = instrument.laneFacts(slot)
    lanes.forEach((copy, lane) => {
      // Lanes left of the centre (a position below 0) leave the gain off, and its LFO dormant; those right of it run both.
      const on = (facts[lane]![LANE] as number) > 0
      expect(stateOf(copy, 'l'), `lane ${lane}`).toBe(on ? 'running' : 'dormant')
      expect(stateOf(copy, 'osc')).toBe('running')
    })
  })

  it('a global switch causes no walk in a voice: a Random on a parameter changes nothing there, one into an audio input stops what it feeds by its silence, and wakes it', () => {
    const patch = (feed: boolean): Patch =>
      graphOf(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'r', type: 'random' }, { id: 'g', type: 'gain' }, { id: 'side', type: 'gain' }, { id: 'd', type: 'delay' }, { id: 'out', type: 'output' }],
        // A shared delay after the voices too: no global node feeds it, so the shared stage does not walk for the Random's switch either.
        ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in', 'side.out>out.in', ...(feed ? ['r.out>side.in'] : ['osc.out>side.in', 'r.out>side.param:gain@0.1'])],
      )
    for (const feed of [false, true]) {
      const instrument = instrumentOf(patch(feed), 2)
      instrument.noteOn(57, 0.8)
      instrument.noteOn(60, 0.8)
      renderOf(instrument, 5)
      const copies = instrument.voiceNotes().map((note) => instrument.running().copies[note.slot]![0]!)
      const before = dormancyWalks()
      instrument.setParam('r', ACTIVE_PARAM, 0)
      renderOf(instrument, 10)
      // The Random's switch is read, fades and stops. Its output silent, the gain it feeds stops as the voice's order reaches it (it has
      // no tail), in each voice; nothing only that gain reads is left to find, so no walk runs, fed by it or not.
      expect(dormancyWalks() - before, `feed ${feed}`).toBe(0)
      for (const copy of copies) expect(stateOf(copy, 'side'), `feed ${feed}`).toBe(feed ? 'dormant' : 'running')
      instrument.setParam('r', ACTIVE_PARAM, 1)
      renderOf(instrument, 5)
      for (const copy of copies) expect(stateOf(copy, 'side'), `feed ${feed}`).toBe('running')
    }
  })

  it('a voice node read only by a shared node that is dormant (its own reader off) is dormant in every copy too, and wakes with it', () => {
    // The voices into a shared delay `d`, read only by a shared gain `after`: `after` off, `d` is dormant (not off), and so are the voices.
    const instrument = instrumentOf(
      graphOf(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0.5 } }, { id: 'after', type: 'gain' }, { id: 'out', type: 'output' }],
        ['note.pitch>osc.param:pitch', 'osc.out>d.in', 'd.out>after.in', 'after.out>out.in'],
      ),
      3,
    )
    instrument.noteOn(57, 0.8)
    instrument.noteOn(60, 0.8)
    renderOf(instrument, 5)
    const copies = instrument.voiceNotes().map((note) => instrument.running().copies[note.slot]![0]!)
    instrument.setParam('after', ACTIVE_PARAM, 0)
    renderOf(instrument, 10)
    expect(stateOf(instrument.running().shared, 'd')).toBe('dormant')
    for (const copy of copies) expect(stateOf(copy, 'osc')).toBe('dormant')
    // A voice that starts now runs its first block whole, and is walked at its end for what the shared stage leaves unread.
    instrument.noteOn(64, 0.8)
    const late = instrument.running().copies[instrument.voiceNotes().find((note) => note.pitch === 64)!.slot]![0]!
    const oscillator = spyOn(nodeOf(late, 'osc'))
    renderOf(instrument, 4)
    expect(oscillator.calls()).toBe(1)
    expect(stateOf(late, 'osc')).toBe('dormant')
    instrument.setParam('after', ACTIVE_PARAM, 1)
    renderOf(instrument, 3)
    for (const copy of [...copies, late]) expect(stateOf(copy, 'osc')).toBe('running')
  })

  it('the global stage runs what an off voice node alone reads (decision 5): a control bound to an off oscillator\'s detune runs', () => {
    const patch = graphOf(
      [
        { id: 'note', type: 'note' },
        { id: 'k', type: 'control', params: { value: 0.3 } },
        { id: 'osc', type: 'oscillator', params: { waveform: 0, active: 0 } },
        { id: 'osc2', type: 'oscillator', params: { waveform: 0 } },
        { id: 'out', type: 'output' },
      ],
      ['note.pitch>osc.param:pitch', 'k.out>osc.param:detune', 'osc.out>out.in', 'note.pitch>osc2.param:pitch', 'osc2.out>out.in'],
    )
    const instrument = instrumentOf(patch)
    const control = spyOn(nodeOf(instrument.running().global, 'k'))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 10)
    expect(control.calls()).toBe(10)
  })
})

describe('waking: a node that keeps its input in its state wakes empty (rule 4)', () => {
  /** The sine dry to the output, and into a delay with feedback whose only reader is a gain the test switches. */
  const echoed = (): Patch =>
    graphOf(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } },
        { id: 'g', type: 'gain' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>out.in', 'in.out>d.in', 'd.out>g.in', 'g.out>out.in'],
    )
  /** What the graph adds to the dry sine from block `from` on. */
  const wetOf = (out: Float32Array, from: number): Float32Array => Float32Array.from(out, (value, i) => value - (sineBlock(from + Math.floor(i / BLOCK))[i % BLOCK] as number))

  it('a delay that slept while its source ran on stops at once and wakes reset, its input in over one fade from the first frame of the block it wakes in', () => {
    for (const away of [6, 60]) {
      const fx = fxOf(echoed())
      const stage = stageOf(fx)
      const delay = givenTo(nodeOf(stage, 'd'))
      play(fx, 40)
      fx.setParam('g', ACTIVE_PARAM, 0)
      play(fx, away, undefined, 40)
      // Read at block 40's end, `g` fades over blocks 41 and 42: the delay reads through that fade and is dormant from block 43, with
      // no block and no fade of its own.
      expect(stateOf(stage, 'd')).toBe('dormant')
      expect(delay.calls(), `away ${away} blocks`).toBe(43)
      expect(delay.resets()).toBe(0)
      fx.setParam('g', ACTIVE_PARAM, 1)
      // Read at the next block's end: the delay runs from the block after, the one `g` begins to fade in, reset before it.
      const after = play(fx, 60, undefined, 40 + away)
      expect(delay.resets(), `away ${away} blocks`).toBe(1)
      expect(delay.calls(), `away ${away} blocks`).toBe(43 + 59)
      // What it was given from its reset on: the sine at the wake fade's gain, the switch's curve from frame 0 of that block (frame i at
      // `fadeGain(i + 1)`), then the sine as it is.
      const given = delay.last()
      const woke = 41 + away
      for (let i = 0; i < 2 * FADE; i++) {
        const dry = sineBlock(woke + Math.floor(i / BLOCK))[i % BLOCK] as number
        expect(Math.abs((given[i] as number) - Math.fround(dry * fadeGain(i + 1, FADE))), `away ${away} blocks, frame ${i}`).toBeLessThan(1e-9)
      }
      // No step at its input (its line plays back whatever enters it), none at the output, and nothing of before the pause in its line:
      // until its first echo of the wake, 50 ms on, it gives silence.
      expect(delay.click(BLOCK), `away ${away} blocks`).toBeLessThan(-60)
      const wet = wetOf(after, 40 + away)
      expect(secondDifference(wet), `away ${away} blocks`).toBeLessThan(-60)
      expect(wet.subarray(BLOCK, BLOCK + 2400).every((value) => value === 0), `away ${away} blocks`).toBe(true)
      // The fade over, the stage is at rest again: no byte set, nothing for its loop to test.
      expect(stage.skips, `away ${away} blocks`).toBeNull()
    }
  })

  it('whatever its reader does meanwhile (back at once, off again in the wake, chattering), nothing enters its state as a step', () => {
    // The reader `g` of `x` (and `x` alone) switched. The sine comes up over its first 1024 frames (a sine started at full level has a
    // corner at frame 0, which a delay echoes); what `x` adds (the output less the dry sine) is read from block 36. Patterns: off and on;
    // back at every 48 frames across `g`'s fade and after it; off again at every 48 frames across `x`'s wake fade; off/on/off a block
    // apart; every block; every 3 blocks.
    const LENGTH = 120 * BLOCK
    const onset = (n: number): number => (n >= 1024 ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / 1024))
    const dry = Float32Array.from({ length: LENGTH }, (_, n) => 0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * onset(n))
    const render = (x: PatchNode, frames: number, events: ReadonlyArray<readonly [number, number]>): { wet: Float32Array; given: number } => {
      const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, x, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>x.in', 'x.out>g.in', 'g.out>out.in']))
      const tap = givenTo(nodeOf(stageOf(fx), 'x'))
      const wet = new Float32Array(LENGTH)
      let next = 0
      for (let start = 0; start < LENGTH; start += frames) {
        const count = Math.min(frames, LENGTH - start)
        while (next < events.length && (events[next] as readonly [number, number])[0] < start + count) fx.setParam('g', ACTIVE_PARAM, (events[next++] as readonly [number, number])[1])
        const out = fx.process([dry.subarray(start, start + count)], count)[0] as Float32Array
        for (let i = 0; i < count; i++) wet[start + i] = (out[i] as number) - (dry[start + i] as number)
      }
      return { wet, given: tap.click() }
    }
    const at = (block: number): number => block * BLOCK
    const patterns: Array<readonly [string, ReadonlyArray<readonly [number, number]>]> = [['off and on', [[at(40), 0], [at(80), 1]]]]
    for (let d = 256; d <= 1024; d += 48) patterns.push([`back after ${d}`, [[at(40), 0], [at(40) + d, 1]]])
    for (let d = 0; d <= 512; d += 48) patterns.push([`off again ${d} into the wake`, [[at(40), 0], [at(60), 1], [at(61) + d, 0], [at(90), 1]]])
    patterns.push(['off/on/off', [[at(40), 0], [at(41), 1], [at(42), 0], [at(60), 1]]])
    for (const every of [1, 3]) {
      const flips: Array<readonly [number, number]> = []
      for (let block = 40; block < 100; block += every) flips.push([at(block), ((block - 40) / every) % 2 === 0 ? 0 : 1])
      patterns.push([`every ${every} blocks`, [...flips, [at(100), 1]]])
    }
    const nodes: PatchNode[] = []
    for (const time of [0.05, 0.003]) for (const feedback of [0, 0.5, 0.9]) nodes.push({ id: 'x', type: 'delay', x: 0, y: 0, params: { time, feedback, mix: 1 } })
    nodes.push({ id: 'x', type: 'filter', x: 0, y: 0, params: { cutoff: 800, resonance: 15 } })
    let worst = -Infinity
    let worstGiven = -Infinity
    let where = ''
    for (const x of nodes) {
      for (const frames of [128, 37, 1]) {
        for (const [label, events] of patterns) {
          // Blocks of one frame at every other point of the two sweeps: the wake falls anywhere at them already.
          const swept = /^(back after|off again) (\d+)/.exec(label)
          if (frames === 1 && swept !== null && Number(swept[2]) % 96 !== 0) continue
          const { wet, given } = render(x, frames, events)
          const click = secondDifference(wet.subarray(36 * BLOCK))
          if (Math.max(click, given) > Math.max(worst, worstGiven)) where = `${x.type} ${JSON.stringify(x.params)} blocks of ${frames}, ${label}`
          worst = Math.max(worst, click)
          worstGiven = Math.max(worstGiven, given)
        }
      }
    }
    process.env.DORMANCY_REPORT === '1' && process.stdout.write(`wakes under every pattern: worst ${worst.toFixed(1)} dBFS at the output, ${worstGiven.toFixed(1)} dBFS at the node's input, at ${where}\n`)
    expect(worst, where).toBeLessThan(-60)
    expect(worstGiven, where).toBeLessThan(-60)
  }, 120_000)

  it('a part read only by a dormant one stops with it, and both wake empty: a reverb before a delay, neither given a step', () => {
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'rv', type: 'reverb' }, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0.5 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>rv.in', 'rv.out>d.in', 'd.out>g.in', 'g.out>out.in'],
    )
    for (const frames of [128, 37]) {
      const fx = fxOf(patch)
      const stage = stageOf(fx)
      const [reverb, delay] = [givenTo(nodeOf(stage, 'rv')), givenTo(nodeOf(stage, 'd'))] as [Given, Given]
      const out = new Float32Array(80 * 128)
      const calls: number[][] = []
      for (let start = 0; start < out.length; start += frames) {
        const count = Math.min(frames, out.length - start)
        if (start <= 16 * 128 && start + count > 16 * 128) fx.setParam('g', ACTIVE_PARAM, 0)
        if (start <= 27 * 128 && start + count > 27 * 128) fx.setParam('g', ACTIVE_PARAM, 1)
        const x = Float32Array.from({ length: count }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 110 * (start + i)) / RATE) * Math.min(1, (start + i) / 1024))
        out.set((fx.process([x], count)[0] as Float32Array).subarray(0, count), start)
        calls.push([reverb.calls(), delay.calls()])
      }
      // Both stopped in the same block (the reverb is read by the delay alone), and neither ran again until `g` came back.
      const stopped = calls.findIndex((each, k) => k > 0 && each[0] === (calls[k - 1] as number[])[0])
      expect(stopped, `blocks of ${frames}`).toBeGreaterThan(0)
      expect((calls[stopped] as number[])[1], `blocks of ${frames}`).toBe((calls[stopped - 1] as number[])[1])
      expect([reverb.resets(), delay.resets()], `blocks of ${frames}`).toEqual([1, 1])
      expect(reverb.click(1024), `blocks of ${frames}`).toBeLessThan(-60)
      expect(delay.click(1024), `blocks of ${frames}`).toBeLessThan(-60)
      expect(secondDifference(out.subarray(27 * 128)), `blocks of ${frames}`).toBeLessThan(-60)
    }
  })

  it('switched off while its inputs fade in from the wake, a delay fades them from where that fade is: the two gains multiply, no jump', () => {
    // A short line, so what entered it is heard within the delay's own fade out; with its pair passing (its outputs fade first) and not.
    const short = (bypass: boolean): Patch => {
      const patch = echoed()
      return { ...patch, nodes: patch.nodes.map((node) => (node.id !== 'd' ? node : { ...node, params: { time: 0.002, feedback: 0.5, mix: 1 }, ...(bypass ? { whenInactive: 'bypass' as const } : {}) })) }
    }
    for (const bypass of [false, true]) {
      for (const into of [0, 1]) {
        const fx = fxOf(short(bypass))
        const stage = stageOf(fx)
        const delay = givenTo(nodeOf(stage, 'd'))
        play(fx, 40)
        fx.setParam('g', ACTIVE_PARAM, 0)
        play(fx, 10, undefined, 40)
        expect(stateOf(stage, 'd')).toBe('dormant')
        fx.setParam('g', ACTIVE_PARAM, 1)
        // The wake is read at the next block's end; its inputs' fade in (240 frames) runs over the two blocks after, and the switch's
        // fade is read at the end of the block `into` of them.
        play(fx, 1 + into, undefined, 50)
        fx.setParam('d', ACTIVE_PARAM, 0)
        const after = play(fx, 20, undefined, 51 + into)
        expect(secondDifference(after), `bypass ${bypass}, ${into} blocks into the fade`).toBeLessThan(-60)
        expect(delay.click(BLOCK), `bypass ${bypass}, ${into} blocks into the fade`).toBeLessThan(-60)
      }
    }
  })
})

describe('fed through a node bypassed from its first block', () => {
  /** `patch` with dormancy `mode`, its uses as scopes where `modules` are given. */
  const graphIn = (patch: Patch, mode: DormancyMode, modules: readonly ModuleDefinition[] = []): FxGraph => {
    const scoped = flattenScopes(patch, modules)
    return new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes, dormancy: mode }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
  }
  /** `blocks` blocks of silence from block `from`, `before(b)` before each. */
  const silent = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0): Float32Array => {
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) {
      before?.(from + b)
      out.set((fx.process([new Float32Array(BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return out
  }

  it('a delay fed through a filter stored off and bypassed wakes as any fed delay does: no step when its reader comes back', () => {
    // The bypassed filter passes the sine from frame 0: the delay is fed, and wakes reset with its input in over a fade.
    const patch: Patch = {
      ...graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter', params: { cutoff: 20000, [ACTIVE_PARAM]: 0 } }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>f.in', 'f.out>d.in', 'd.out>g.in', 'g.out>out.in'],
      ),
    }
    const bypassed: Patch = { ...patch, nodes: patch.nodes.map((each) => (each.id === 'f' ? { ...each, whenInactive: 'bypass' as const } : each)) }
    const fx = graphIn(bypassed, 'walk')
    play(fx, 40)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 20, undefined, 40)
    expect(stateOf(stageOf(fx), 'd')).toBe('dormant')
    fx.setParam('g', ACTIVE_PARAM, 1)
    const out = play(fx, 60, undefined, 60)
    const wet = Float32Array.from(out, (value, i) => value - (sineBlock(60 + Math.floor(i / BLOCK))[i % BLOCK] as number))
    expect(secondDifference(wet)).toBeLessThan(-60)
  })

  it('a delay fed through a bypassed filter off since its first block, inside a use switched off, runs its tail: the same as without walks', () => {
    // The filter in the use passes an oscillator; the use off at block 100, the delay (0.2 s, feedback 0.7) rings for seconds: it was
    // stopped at once as never fed, its echoes cut (−20.7 dBFS against −53.9).
    const layer: ModuleDefinition = {
      id: 'lay',
      name: 'Layer',
      patch: graphOf([{ id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57 } }, { id: 'x', type: 'filter', params: { cutoff: 5000, [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' } as never], ['osc.out>x.in']),
      inputs: [],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'x', port: 'out' } }],
      knobs: [],
    }
    const flat = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 1 } }, { id: 'c', type: 'compare' }, { id: 'd', type: 'delay', params: { time: 0.2, feedback: 0.7, mix: 1 } }, { id: 'g', type: 'gain', params: { gain: 0.1 } }, { id: 'out', type: 'trackOut' }],
      ['k.out>c.a', 'd.out>g.in', 'g.out>out.in'],
    )
    const patch: Patch = {
      nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'lay', x: 0, y: 0, params: {} }],
      connections: [...flat.connections, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'd', port: 'in' } }, { id: 'u-on', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'param:active' } }],
    }
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [layer])
      const out = silent(fx, 600, (b) => b === 100 && fx.setParam('k', 'value', 0))
      return { out, state: stateOf(stageOf(fx), 'd') }
    })
    expect((renders[0] as { state: string }).state).toBe('running')
    expect(sameBits((renders[0] as { out: Float32Array }).out, (renders[1] as { out: Float32Array }).out)).toBe(true)
  })

  it('a delay fed through a bypassed filter off since its first block, the filter made off by an install, rings on: the same as without walks', () => {
    // After the install the filter passes nothing; the delay (0.2 s, feedback 0.7) is still ringing at −3 dBFS rms: it was stopped there.
    const patchOf = (bypass: boolean): Patch =>
      graphOf(
        [
          { id: 'in', type: 'trackIn' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0, pitch: 57, gain: 0.1 } },
          { id: 'x', type: 'filter', params: { [ACTIVE_PARAM]: 0, cutoff: 5000 }, whenInactive: bypass ? 'bypass' : 'off' } as never,
          { id: 'd', type: 'delay', params: { time: 0.2, feedback: 0.7, mix: 1 } },
          { id: 'u', type: 'gain' },
          { id: 'out', type: 'trackOut' },
        ],
        ['osc.out>x.in', 'x.out>d.in', 'd.out>out.in', 'in.out>u.in', 'u.out>out.in'],
      )
    const renders = (['walk', 'static'] as const).map((mode) => {
      let fx = graphIn(patchOf(true), mode)
      const before = silent(fx, 100)
      const plan = compileGraphPlan(patchOf(false), { sampleRate: RATE, dormancy: mode }, 1, 2)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      const edge = silent(fx, 1, undefined, 100)
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      fx = next
      // A walk at block 150 (`u` off): the delay judged there, ringing.
      const after = silent(fx, 400, (b) => b === 150 && fx.setParam('u', ACTIVE_PARAM, 0), 101)
      return { out: Float32Array.of(...before, ...edge, ...after), state: stateOf(stageOf(fx), 'd') }
    })
    expect((renders[0] as { state: string }).state).toBe('running')
    expect(sameBits((renders[0] as { out: Float32Array }).out, (renders[1] as { out: Float32Array }).out)).toBe(true)
  })
})

describe('installs (I4b "Installs and switches")', () => {
  /** An install as the engine makes one (ADR-0010 rule 3): the running graph's changed inputs fade down over a block, then the adopt. */
  const install = (fx: FxGraph, patch: Patch, block = 0): FxGraph => {
    const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    build.stage.fadeDown()
    play(fx, 1, undefined, block)
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(fx, build)
    build.stage.startFades()
    return next
  }
  /** The sine through a gain `g` (its `gain` moved by an LFO) to the output; an extra loose LFO when `loose`. */
  const graph = (loose: boolean): Patch =>
    graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'l', type: 'lfo' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }, ...(loose ? [{ id: 'x', type: 'lfo' }] : [])],
      ['in.out>g.in', 'l.out>g.param:gain@0.1', 'g.out>out.in'],
    )

  it('a kept dormant node stays dormant through an install: nothing runs because an install happened, and a new node no sink reads never does', () => {
    const fx = fxOf(graph(false))
    play(fx, 5)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 5)
    expect(stateOf(stageOf(fx), 'l')).toBe('dormant')
    const lfo = spyOn(nodeOf(stageOf(fx), 'l'))
    const next = install(fx, graph(true), 15)
    const stage = stageOf(next)
    // The walk ran at the adopt: dormant from the install's first block.
    expect(stateOf(stage, 'l')).toBe('dormant')
    play(next, 6, undefined, 16)
    expect(lfo.calls()).toBe(0)
    expect(stateOf(stage, 'l')).toBe('dormant')
    expect(stateOf(stage, 'x')).toBe('unheard')
    // And it wakes as it would have with no install: with its reader.
    next.setParam('g', ACTIVE_PARAM, 1)
    play(next, 3, undefined, 22)
    expect(lfo.calls()).toBe(2)
  })

  it('a kept node the running plan did not hear, heard now, wakes as from dormancy: its inputs in over the wake\'s fade, no step in its state', () => {
    const delayed = (heard: boolean): Patch =>
      graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.6, mix: 1 } }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>d.in', ...(heard ? ['d.out>out.in'] : [])],
      )
    const fx = fxOf(delayed(false))
    const delay = givenTo(nodeOf(stageOf(fx), 'd'))
    play(fx, 40)
    expect(stateOf(stageOf(fx), 'd')).toBe('unheard')
    expect(delay.calls()).toBe(0)
    const next = install(fx, delayed(true), 40)
    const out = play(next, 60, undefined, 41)
    expect(secondDifference(out)).toBeLessThan(-60)
    // From the install's first block, at the wake fade's gain from its frame 0.
    expect(delay.calls()).toBe(60)
    const given = delay.last()
    for (let i = 0; i < 2 * FADE; i++) expect(Math.abs((given[i] as number) - Math.fround((sineBlock(41 + Math.floor(i / BLOCK))[i % BLOCK] as number) * fadeGain(i + 1, FADE))), `frame ${i}`).toBeLessThan(1e-9)
  })

  /**
   * A delay `d` on the input into a gain `g` (heard) or not; a gain `r` on the input into a gain `k`; `x`, a filter on the input, into `r`
   * or not; a loose LFO or not.
   */
  const kept = (heard: boolean, into = false, loose = false): Patch =>
    graphOf(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } },
        { id: 'g', type: 'gain' },
        { id: 'x', type: 'filter' },
        { id: 'r', type: 'gain' },
        { id: 'k', type: 'gain' },
        { id: 'out', type: 'trackOut' },
        ...(loose ? [{ id: 'l', type: 'lfo' }] : []),
      ],
      ['in.out>out.in', 'in.out>d.in', 'g.out>out.in', 'in.out>r.in', 'r.out>k.in', 'k.out>out.in', 'in.out>x.in', ...(heard ? ['d.out>g.in'] : []), ...(into ? ['x.out>r.in'] : [])],
    )
  /** `blocks` blocks of silence. */
  const quiet = (fx: FxGraph, blocks: number): Float32Array => {
    const left = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) left.set((fx.process([new Float32Array(BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    return left
  }

  it('a kept node the new plan does not hear does not run, from the install on, dormant before it or running', () => {
    for (const before of ['dormant', 'running'] as const) {
      const fx = fxOf(kept(true))
      play(fx, 20)
      // Dormant: its only reader, `g`, off.
      if (before === 'dormant') {
        fx.setParam('g', ACTIVE_PARAM, 0)
        play(fx, 10, undefined, 20)
        expect(stateOf(stageOf(fx), 'd')).toBe('dormant')
      } else play(fx, 10, undefined, 20)
      const next = install(fx, kept(false), 30)
      const stage = stageOf(next)
      const delay = spyOn(nodeOf(stage, 'd'))
      play(next, 30, undefined, 31)
      expect(delay.calls(), before).toBe(0)
      expect(stateOf(stage, 'd'), before).toBe('unheard')
    }
  })

  it('a kept running node the new plan does not hear stops at the install: heard again it wakes empty, inside its tail or past it', () => {
    // Its tail at 50 ms and feedback 0.5: 0.76 s (286 blocks). Its line holds the sine, cut at full level, when the install stops it:
    // resumed, that cut would play (the first build's −35.8 dBFS); it is reset, whatever the absence.
    for (const away of [10, 400]) {
      const fx = fxOf(kept(true))
      const delay = givenTo(nodeOf(stageOf(fx), 'd'))
      play(fx, 40)
      const unheard = install(fx, kept(false), 40)
      quiet(unheard, away)
      expect(delay.calls(), `${away} blocks away`).toBe(41)
      const heard = install(unheard, kept(true), 41 + away)
      const out = quiet(heard, 20)
      expect(delay.resets(), `${away} blocks away`).toBe(1)
      expect(out.reduce((m, value) => Math.max(m, Math.abs(value)), 0), `${away} blocks away`).toBe(0)
    }
  })

  it('a kept node unheard before and heard after, its reader dormant: a kept node has no first block, so it is dormant from the install on', () => {
    const fx = fxOf(kept(true))
    play(fx, 10)
    fx.setParam('k', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 10)
    expect(stateOf(stageOf(fx), 'r')).toBe('dormant')
    expect(stateOf(stageOf(fx), 'x')).toBe('unheard')
    const next = install(fx, kept(true, true), 20)
    const stage = stageOf(next)
    const filter = spyOn(nodeOf(stage, 'x'))
    expect(stateOf(stage, 'x')).toBe('dormant')
    play(next, 20, undefined, 21)
    expect(stateOf(stage, 'x')).toBe('dormant')
    expect(filter.calls()).toBe(0)
    // Its reader back: it runs, from the block the gain after it begins to fade in.
    next.setParam('k', ACTIVE_PARAM, 1)
    play(next, 4, undefined, 41)
    expect(stateOf(stage, 'x')).toBe('running')
    expect(filter.calls()).toBe(3)
  })

  it('a node an install makes new runs its first block, heard and not switched off, and the walk at that block\'s end applies from the second', () => {
    // `g` off: a new LFO routed into its gain has no reader that runs. New, it runs the install's first block, then is dormant.
    const routed = (extra: boolean): Patch =>
      graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }, ...(extra ? [{ id: 'l2', type: 'lfo' }, { id: 'm', type: 'add' }] : [])],
        ['in.out>out.in', 'in.out>g.in', 'g.out>out.in', ...(extra ? ['l2.out>m.a', 'm.out>g.param:gain@0.1'] : [])],
      )
    const fx = fxOf(routed(false))
    play(fx, 5)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 5)
    const next = install(fx, routed(true), 15)
    const stage = stageOf(next)
    const [lfo, math] = [spyOn(nodeOf(stage, 'l2')), spyOn(nodeOf(stage, 'm'))]
    expect([stateOf(stage, 'l2'), stateOf(stage, 'm')]).toEqual(['running', 'running'])
    play(next, 1, undefined, 16)
    expect([stateOf(stage, 'l2'), stateOf(stage, 'm')]).toEqual(['dormant', 'dormant'])
    play(next, 5, undefined, 17)
    expect([lfo!.calls(), math!.calls()]).toEqual([1, 1])
  })

  it('a kept node unheard before and after an install never runs', () => {
    const fx = fxOf(kept(true))
    play(fx, 10)
    const next = install(fx, kept(true, false, true), 10)
    const stage = stageOf(next)
    const filter = spyOn(nodeOf(stage, 'x'))
    play(next, 20, undefined, 11)
    expect(filter.calls()).toBe(0)
    expect(stateOf(stage, 'x')).toBe('unheard')
  })

  it('an install that leaves a running node read only by a node that is off: no reason held and no fade in flight, yet the graph is not at rest, and the node is dormant from the install\'s first block', () => {
    const wired = (direct: boolean): Patch =>
      graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain' }, { id: 'b', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>a.in', 'a.out>b.in', 'b.out>out.in', ...(direct ? ['a.out>out.in'] : [])],
      )
    const fx = fxOf(wired(true))
    play(fx, 5)
    fx.setParam('b', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 5)
    expect(stateOf(stageOf(fx), 'a')).toBe('running')
    const next = install(fx, wired(false), 15)
    const a = spyOn(nodeOf(stageOf(next), 'a'))
    expect(stateOf(stageOf(next), 'a')).toBe('dormant')
    play(next, 3, undefined, 16)
    expect(a.calls()).toBe(0)
  })

  it('an install while a wake fade is all that is in flight (every switch running, no reason held): the fade goes on through it, frame for frame', () => {
    // A node with a fade of 20 ms (960 frames) behind a gain `g`; `g` off and on. `g`'s own fade is over after two blocks; the node's
    // wake fade runs for eight. The install comes five blocks into it.
    const lined = (): Patch => graphOf([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64slow' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'])
    let fx = fxOf(lined())
    const x = givenTo(nodeOf(stageOf(fx), 'x'))
    play(fx, 10)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 20, undefined, 10)
    expect(stateOf(stageOf(fx), 'x')).toBe('dormant')
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 30's end; the wake fade from block 31. The install's edge block is 35.
    play(fx, 5, undefined, 30)
    expect(stageOf(fx).switches.every((node) => node.switch!.state[SWITCH_STATE] === RUNNING)).toBe(true)
    fx = install(fx, lined(), 35)
    play(fx, 6, undefined, 36)
    const given = x.last()
    const slowFade = Math.round(0.02 * RATE)
    expect(given.length).toBe(11 * BLOCK)
    for (let i = 0; i < 11 * BLOCK; i++) expect(Math.abs((given[i] as number) - Math.fround((sineBlock(31 + Math.floor(i / BLOCK))[i % BLOCK] as number) * fadeGain(Math.min(i + 1, slowFade), slowFade))), `frame ${i}`).toBeLessThan(1e-9)
  })

  it('an install does nothing for a copy whose voice is idle: a comb its use stopped inside its tail, the use gone with the install, starts the next note from silence', () => {
    // Settled at the install, the comb would be woken by the idle copy's clock, which stands at the note's last block: inside its tail,
    // so it would resume. Left for the voice's start, any absence counts, and it is reset.
    const combed: ModuleDefinition = {
      id: 'combed',
      name: 'Combed',
      patch: graphOf([{ id: 'cb', type: 'comb', params: { feedback: 0.9 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'cb', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'cb', port: 'out' } }],
      knobs: [],
    }
    const flat = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.01 } }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const scoped = flattenScopes(
      {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'combed', x: 0, y: 0, params: {} }],
        connections: [...flat.connections, { id: 'u-in', from: { node: 'osc', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'amp', port: 'in' } }],
      },
      [combed],
    )
    let instrument = new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    const copy = (): RunningStage => instrument.running().copies[0]?.[0] as RunningStage
    const comb = spyOn(nodeOf(copy(), 'u/cb'))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 20)
    instrument.setParam('u', ACTIVE_PARAM, 0)
    renderOf(instrument, 4)
    instrument.noteOff(57)
    let ended = 0
    for (; ended < 2000 && instrument.activeVoiceCount > 0; ended++) instrument.render(BLOCK)
    expect(ended).toBeLessThan(30)
    // The same nodes with no use around the comb.
    const plan = compileInstrumentPlan(scoped.patch, { sampleRate: RATE })
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    instrument = next
    // The oscillator off for the next note: what the comb gives is only what it held.
    instrument.setParam('osc', ACTIVE_PARAM, 0)
    const resets = comb.resets()
    instrument.noteOn(57, 0.8)
    let largest = 0
    for (let b = 0; b < 10; b++) {
      instrument.render(BLOCK)
      for (const value of (nodeOf(copy(), 'u/cb').ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK)) largest = Math.max(largest, Math.abs(value))
    }
    expect(comb.resets()).toBe(resets + 1)
    expect(largest).toBe(0)
  })

  describe('an install over an instrument: which copies it walks', () => {
    /** A voice: an oscillator into a filter into a gain `g`; beside it, with `shared`, a shared delay read by a shared gain `after`, the voice's `g` into the delay too or (`only`) into nothing else. */
    const voice = ({ loose = false, only = false, more = false } = {}): Patch =>
      graphOf(
        [
          { id: 'note', type: 'note' },
          { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
          { id: 'f', type: 'filter', params: { cutoff: 2000 } },
          { id: 'g', type: 'gain' },
          { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0.5 } },
          { id: 'after', type: 'gain' },
          { id: 'out', type: 'output' },
          ...(loose ? [{ id: 'x', type: 'lfo' }] : []),
          ...(more ? [{ id: 'g2', type: 'gain' }] : []),
        ],
        ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>g.in', 'g.out>d.in', 'd.out>after.in', 'after.out>out.in', ...(only ? [] : ['g.out>out.in']), ...(more ? ['f.out>g2.in', 'g2.out>d.in'] : [])],
      )
    const reinstall = (instrument: Instrument, patch: Patch, voices = 4): Instrument => {
      const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
      const build = instrumentBuild(plan, RATE, voices, SAMPLES, undefined, instrument.running()).finish()
      const next = new Instrument(plan, RATE, voices, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
      next.adopt(instrument, build)
      return next
    }

    it('only the copies of the voices that sound, and none while they and the stages they read are at rest: an idle or a never-played copy is settled when its voice next starts', () => {
      const instrument = instrumentOf(voice(), 4)
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 10)
      // At rest: every switch running, nothing dormant. The install (the same patch, compiled again) walks nothing.
      let before = dormancyWalks()
      const rested = reinstall(instrument, voice())
      expect(dormancyWalks() - before).toBe(0)
      // `g` off: the voice's oscillator and filter are dormant in the one copy that sounds, and the shared delay and the gain after it,
      // fed nothing but that voice, sleep. The install walks that copy and the shared stage (neither is at rest), and no other copy.
      rested.setParam('g', ACTIVE_PARAM, 0)
      renderOf(rested, 10)
      expect(stateOf(rested.running().shared, 'd')).toBe('sleeping')
      before = dormancyWalks()
      const next = reinstall(rested, voice())
      expect(dormancyWalks() - before).toBe(2)
      expect(stateOf(next.running().shared, 'd')).toBe('sleeping')
      const slot = next.voiceNotes()[0]!.slot
      expect(stateOf(next.running().copies[slot]![0]!, 'f')).toBe('dormant')
      // At rest again (a new instrument, no switch touched), an install that makes a node of the voice new walks the copy that sounds:
      // the running copy cannot speak for a switch it does not have.
      const fresh = instrumentOf(voice(), 4)
      fresh.noteOn(57, 0.8)
      renderOf(fresh, 10)
      before = dormancyWalks()
      reinstall(fresh, voice({ more: true }))
      expect(dormancyWalks() - before).toBe(1)
    })

    it('a copy at rest is walked where a stage it reads is not: its output read only by a shared node that is off from the install on, it is dormant from the install\'s first block', () => {
      // `after` off: the shared delay is dormant, and the voice's `g` is read by the output still. The install takes that wire away.
      const instrument = instrumentOf(voice(), 2)
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 5)
      instrument.setParam('after', ACTIVE_PARAM, 0)
      renderOf(instrument, 10)
      const slot = instrument.voiceNotes()[0]!.slot
      expect(stateOf(instrument.running().copies[slot]![0]!, 'osc')).toBe('running')
      const next = reinstall(instrument, voice({ only: true }), 2)
      const copy = next.running().copies[slot]![0]!
      const oscillator = spyOn(nodeOf(copy, 'osc'))
      expect(stateOf(copy, 'osc')).toBe('dormant')
      renderOf(next, 3)
      expect(oscillator.calls()).toBe(0)
    })

    it('a voice that has started and not rendered at the install runs every part in its first block: the install walks nothing away from it', () => {
      // `g` stored off, so the oscillator and the filter are dormant from a note's second block. A second note is struck (from
      // silence), and the install comes before its first block.
      const stored = (loose: boolean): Patch => {
        const patch = voice({ loose })
        return { ...patch, nodes: patch.nodes.map((node) => (node.id === 'g' ? { ...node, params: { ...node.params, [ACTIVE_PARAM]: 0 } } : node)) }
      }
      const instrument = instrumentOf(stored(false), 1)
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 10)
      instrument.noteOff(57)
      for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
      instrument.noteOn(57, 0.8)
      const slot = instrument.voiceNotes()[0]!.slot
      const next = reinstall(instrument, stored(true), 1)
      const oscillator = spyOn(nodeOf(next.running().copies[slot]![0]!, 'osc'))
      renderOf(next, 4)
      expect(oscillator.calls()).toBe(1)
    })
  })

  it('a voice that starts from silence after an install starts as it does with none, bit for bit: from an idle copy, from one that never played, and from one that sounded at the install', () => {
    // A filter on the oscillator, a gain `g` after it switched off and on: the filter goes dormant and wakes in the copies.
    const voice = (loose: boolean): Patch =>
      noteGraphFrom(
        [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }, ...(loose ? [{ id: 'x', type: 'lfo' }] : [])],
        ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>g.in', 'g.out>out.in'],
      )
    const render = (instrument: Instrument, blocks: number): Float32Array => {
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) out.set((instrument.render(BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      return out
    }
    const untilIdle = (instrument: Instrument): void => {
      for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    }
    const run = (copy: 'idle' | 'sounding' | 'never', withInstall: boolean): Float32Array => {
      let instrument = new Instrument(compileInstrumentPlan(voice(false), { sampleRate: RATE }), RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
      const reinstall = (): void => {
        const plan = compileInstrumentPlan(voice(true), { sampleRate: RATE })
        const build = instrumentBuild(plan, RATE, 2, SAMPLES, undefined, instrument.running()).finish()
        const next = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
        next.adopt(instrument, build)
        instrument = next
      }
      instrument.noteOn(57, 0.8)
      render(instrument, 10)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      render(instrument, 20)
      if (copy === 'sounding' && withInstall) reinstall()
      instrument.noteOff(57)
      untilIdle(instrument)
      if (copy !== 'sounding' && withInstall) reinstall()
      render(instrument, 4)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      render(instrument, 4)
      instrument.noteOn(57, 0.8)
      // The copy that never played takes the second note.
      if (copy === 'never') instrument.noteOn(64, 0.8)
      return render(instrument, 10)
    }
    // Sounding at the install too: its dormant oscillator and filter stay dormant through it (nothing runs because an install
    // happened), so the oscillator's phase at the next note is the one it has with no install.
    for (const copy of ['idle', 'never', 'sounding'] as const) expect(sameBits(run(copy, true), run(copy, false)), copy).toBe(true)
  })
})

describe('module uses (rule 17: dormancy sees through scopes)', () => {
  /** A layer module: an oscillator into a filter, its output the module's. */
  const LAYER: ModuleDefinition = {
    id: 'dormancy-layer',
    name: 'Layer',
    patch: graphOf([{ id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'f', type: 'filter', params: { cutoff: 2000 } }], ['osc.out>f.in']),
    inputs: [],
    outputs: [{ id: 'out', label: 'Out', inner: { node: 'f', port: 'out' } }],
    knobs: [],
  }
  /** The sine dry to the output; a use of the layer into a gain `after` to the output; a control into a compare into the use's socket. */
  const graph = (): Patch => {
    const flat = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 1 } }, { id: 'c', type: 'compare' }, { id: 'after', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>out.in', 'k.out>c.a', 'after.out>out.in'],
    )
    return {
      nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: LAYER.id, x: 0, y: 0, params: {} }],
      connections: [
        ...flat.connections,
        { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'after', port: 'in' } },
        { id: 'u-on', from: { node: 'c', port: 'out' }, to: { node: 'u', port: 'param:active' } },
      ],
    }
  }
  const fxOfUses = (patch: Patch): FxGraph => {
    const scoped = flattenScopes(patch, [LAYER])
    return new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
  }

  it('a compare node outside a use, wired only into its socket, stays awake while the use is off; a gain after the off use stops (forward)', () => {
    const fx = fxOfUses(graph())
    const stage = stageOf(fx)
    const compare = spyOn(nodeOf(stage, 'c'))
    play(fx, 5)
    fx.setParam('k', 'value', 0)
    play(fx, 30, undefined, 5)
    expect(compare.calls()).toBe(35)
    expect(stateOf(stage, 'after')).toBe('dormant')
    fx.setParam('k', 'value', 1)
    const back = play(fx, 10, undefined, 35)
    expect(stateOf(stage, 'after')).toBe('running')
    expect(Math.max(...back.subarray(5 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
  })
})

describe('a use off longer than a member\'s tail, across installs', () => {
  it('a delay inside a use off longer than its tail, unheard by one install and heard by the next, is reset when the use comes on', () => {
    // The use's going off stopped the delay there (its absence counted from then); an install that does not hear it must not move that
    // stop to the install, or the use, on again soon after the second install, would wake it unreset, its echoes from before playing.
    const echo: ModuleDefinition = {
      id: 'echo',
      name: 'Echo',
      patch: graphOf([{ id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'd', port: 'out' } }],
      knobs: [],
    } as ModuleDefinition
    const patchOf = (heard: boolean): Patch => {
      const flat = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'k', type: 'control', params: { value: 1 } }, { id: 'out', type: 'trackOut' }], [])
      return {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'echo', x: 0, y: 0, params: {} }],
        connections: [
          { id: 'u-in', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } },
          { id: 'u-on', from: { node: 'k', port: 'out' }, to: { node: 'u', port: 'param:active' } },
          ...(heard ? [{ id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }] : []),
        ],
      }
    }
    const planOf = (heard: boolean) => {
      const scoped = flattenScopes(patchOf(heard), [echo])
      return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
    }
    const quietBlocks = (fx: FxGraph, blocks: number): Float32Array => {
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) out.set((fx.process([new Float32Array(BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      return out
    }
    const reinstall = (fx: FxGraph, heard: boolean): FxGraph => {
      const plan = planOf(heard)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      quietBlocks(fx, 1)
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      return next
    }
    let fx = new FxGraph(planOf(true), RATE, SAMPLES, 120, createNonFiniteCount())
    play(fx, 20)
    fx.setParam('k', 'value', 0)
    // Its tail at 50 ms and feedback 0.5 is 0.76 s (286 blocks): the use stays off for 400.
    quietBlocks(fx, 400)
    fx = reinstall(fx, false)
    quietBlocks(fx, 5)
    fx = reinstall(fx, true)
    quietBlocks(fx, 5)
    fx.setParam('k', 'value', 1)
    // Silence in: reset, the delay gives nothing; not reset, the sine's echoes from 400 blocks ago.
    const out = quietBlocks(fx, 40)
    expect(out.reduce((m, value) => Math.max(m, Math.abs(value)), 0)).toBe(0)
  })
})

describe('beside the twin: uses that pass or leave the graph, latency lines, latched parameters', () => {
  /** `patch` with dormancy `mode`, its uses as scopes. */
  const graphIn = (patch: Patch, mode: DormancyMode, modules: readonly ModuleDefinition[]): FxGraph => {
    const scoped = flattenScopes(patch, modules)
    return new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes, dormancy: mode }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
  }
  const moduleOf = (id: string, nodes: Parameters<typeof noteGraphFrom>[0], wires: readonly string[], inputs: ReadonlyArray<readonly [string, string, string]>, outputs: ReadonlyArray<readonly [string, string, string]>): ModuleDefinition => ({
    id,
    name: id,
    patch: graphOf(nodes, wires),
    inputs: inputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    outputs: outputs.map(([port, node, inner]) => ({ id: port, label: port, inner: { node, port: inner } })),
    knobs: [],
  })
  /** `flat` with a use `u` of `moduleId` (bypassed when off, or not) and the wires `[from node, from port, to node, to port]`. */
  const withUse = (flat: Patch, moduleId: string, wires: ReadonlyArray<readonly [string, string, string, string]>, bypass = false): Patch => ({
    nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId, x: 0, y: 0, params: {}, ...(bypass ? { whenInactive: 'bypass' as const } : {}) }],
    connections: [...flat.connections, ...wires.map(([from, fromPort, to, toPort], k) => ({ id: `u-${k}`, from: { node: from, port: fromPort }, to: { node: to, port: toPort } }))],
  })

  it('a bypassed use: what feeds its pair stays awake while it passes, what follows it is fed, nothing inside it runs; walked as not, bit for bit', () => {
    // The sine through a gain `a` into a use of a filter (its pair `in`→`out` by default), a gain `after` behind it. The use off (it
    // passes) from block 10 to 50; `after` off from 20 to 30.
    const filtered = moduleOf('filtered', [{ id: 'f', type: 'filter', params: { cutoff: 900 } }], [], [['in', 'f', 'in']], [['out', 'f', 'out']])
    const patch = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain', params: { gain: 0.8 } }, { id: 'after', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'after.out>out.in']), 'filtered', [['a', 'out', 'u', 'in'], ['u', 'out', 'after', 'in']], true)
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [filtered])
      const stage = stageOf(fx)
      const [a, f] = [spyOn(nodeOf(stage, 'a')), spyOn(nodeOf(stage, 'u/f'))]
      const states: string[] = []
      const out = play(fx, 70, (b) => {
        if (b === 10) fx.setParam('u', ACTIVE_PARAM, 0)
        if (b === 20) fx.setParam('after', ACTIVE_PARAM, 0)
        if (b === 30) fx.setParam('after', ACTIVE_PARAM, 1)
        if (b === 50) fx.setParam('u', ACTIVE_PARAM, 1)
        if (b === 18 || b === 28) states.push(stateOf(stage, 'after'), stateOf(stage, 'a'))
      })
      return { out, a: a!.calls(), f: f!.calls(), states }
    })
    const [walk, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    // While the use passes, the gain behind it is fed (not forward dormant) and the gain before it is read (the pair's input), `after`
    // on or off: the pass is read by the use itself.
    expect(walk.states).toEqual(['running', 'running', 'running', 'running'])
    expect(walk.a).toBe(70)
    // Inside the use nothing runs while it is off: the filter stops after the use's fades (its inputs', then the boundary's).
    expect(walk.f).toBe(plain.f)
    expect(walk.f).toBeLessThan(40)
    expect(sameBits(walk.out, plain.out)).toBe(true)
    expect(secondDifference(walk.out, 2 * BLOCK)).toBeLessThan(-60)
  })

  it('a Send inside a use: what feeds only the Send is dormant while the use is off and wakes with it; the bus and the output as without walks, bit for bit', () => {
    const sender = moduleOf('sender', [{ id: 's', type: 'send', params: { amount: 1 }, trackId: 'ret' } as never], [], [['in', 's', 'in']], [])
    const patch = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain', params: { gain: 0.5 } }, { id: 'out', type: 'trackOut' }], ['in.out>a.in', 'in.out>out.in']), 'sender', [['a', 'out', 'u', 'in']])
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [sender])
      const stage = stageOf(fx)
      const a = spyOn(nodeOf(stage, 'a'))
      const out = new Float32Array(60 * BLOCK)
      const bus = new Float32Array(60 * BLOCK)
      let state = ''
      for (let b = 0; b < 60; b++) {
        if (b === 20) fx.setParam('u', ACTIVE_PARAM, 0)
        if (b === 40) fx.setParam('u', ACTIVE_PARAM, 1)
        if (b === 35) state = stateOf(stage, 'a')
        const sends = {
          add: (track: string, source: ReadonlyArray<Float32Array>, amount: number, n: number, offset = 0): void => {
            if (track !== 'ret') return
            for (let i = 0; i < n; i++) bus[b * BLOCK + offset + i] = (bus[b * BLOCK + offset + i] as number) + Math.fround(((source[0] as Float32Array)[i] as number) * amount)
          },
        }
        out.set((fx.process([sineBlock(b)], BLOCK, { sends } as never)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return { out, bus, calls: a.calls(), state }
    })
    const [walk, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(walk.state).toBe('dormant')
    // The use's fade over blocks 21 and 22, off from 23; on again read at block 40's end: `a` back from 41.
    expect(walk.calls).toBe(23 + 19)
    expect(plain.calls).toBe(60)
    expect(sameBits(walk.out, plain.out)).toBe(true)
    expect(sameBits(walk.bus, plain.bus)).toBe(true)
    expect(walk.bus.some((value) => value !== 0)).toBe(true)
    expect(secondDifference(walk.bus, 2 * BLOCK)).toBeLessThan(-60)
  })

  it('a sink inside a use: what feeds only it is dormant while the use is off and wakes with it; the output as without walks, bit for bit', () => {
    const tail = moduleOf('tail', [{ id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'o', type: 'trackOut' }], ['g.out>o.in'], [['in', 'g', 'in']], [])
    const patch = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'a', type: 'gain', params: { gain: 0.5 } }], ['in.out>a.in']), 'tail', [['a', 'out', 'u', 'in']])
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [tail])
      const stage = stageOf(fx)
      const a = spyOn(nodeOf(stage, 'a'))
      let state = ''
      const out = play(fx, 60, (b) => {
        if (b === 20) fx.setParam('u', ACTIVE_PARAM, 0)
        if (b === 40) fx.setParam('u', ACTIVE_PARAM, 1)
        if (b === 35) state = stateOf(stage, 'a')
      })
      return { out, calls: a.calls(), state }
    })
    const [walk, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(walk.state).toBe('dormant')
    expect(walk.calls).toBe(23 + 19)
    expect(sameBits(walk.out, plain.out)).toBe(true)
    expect(walk.out.subarray(24 * BLOCK, 40 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(secondDifference(walk.out, 2 * BLOCK)).toBeLessThan(-60)
  })

  it('a sink inside a use whose input sums two sources falls silent with the use and stays silent: the sum it no longer runs is cleared', () => {
    const mixed = moduleOf('mixed', [{ id: 'g1', type: 'gain', params: { gain: 0.5 } }, { id: 'g2', type: 'gain', params: { gain: 0.25 } }, { id: 'o', type: 'trackOut' }], ['g1.out>o.in', 'g2.out>o.in'], [['in', 'g1', 'in'], ['in2', 'g2', 'in']], [])
    const patch = withUse(graphOf([{ id: 'in', type: 'trackIn' }], []), 'mixed', [['in', 'out', 'u', 'in'], ['in', 'out', 'u', 'in2']])
    const fx = graphIn(patch, 'walk', [mixed])
    const out = play(fx, 60, (b) => b === 20 && fx.setParam('u', ACTIVE_PARAM, 0))
    expect(Math.max(...out.subarray(10 * BLOCK, 20 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
    expect(out.subarray(24 * BLOCK).every((value) => value === 0)).toBe(true)
    expect(secondDifference(out, 2 * BLOCK)).toBeLessThan(-60)
  })

  /** `total` frames of the sine (its 1024-frame onset) through `fx` in blocks of `frames`, the sets `[frame, node, value]` made before the block their frame falls in. */
  const playFrames = (fx: FxGraph, total: number, frames: number, sets: ReadonlyArray<readonly [number, string, number]>): { out: Float32Array; wet: Float32Array; dry: Float32Array } => {
    const dry = Float32Array.from({ length: total }, (_, n) => 0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= 1024 ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / 1024)))
    const out = new Float32Array(total)
    let next = 0
    for (let start = 0; start < total; start += frames) {
      const count = Math.min(frames, total - start)
      while (next < sets.length && (sets[next] as readonly [number, string, number])[0] <= start) {
        const [, id, value] = sets[next++] as readonly [number, string, number]
        fx.setParam(id, ACTIVE_PARAM, value)
      }
      out.set((fx.process([dry.subarray(start, start + count)], count)[0] as Float32Array).subarray(0, count), start)
    }
    return { out, wet: Float32Array.from(out, (value, n) => value - (dry[n] as number)), dry }
  }
  /** The sine dry to the output (`dry`), and through a use `u`, bypassed when off, of a module `x` → `g` (its `in` and `out`). */
  const through = (x: { type: string; params?: Record<string, number> }, dry: boolean): { patch: Patch; module: ModuleDefinition } => {
    const module = moduleOf('through', [{ id: 'x', ...x }, { id: 'g', type: 'gain' }], ['x.out>g.in'], [['in', 'x', 'in']], [['out', 'g', 'out']])
    return { module, patch: withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], dry ? ['in.out>out.in'] : []), 'through', [['in', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']], true) }
  }

  it('a dormant node that writes a bypassed use\'s output owes it silence each block the use\'s boundary works on it: the fade into bypass and back is the render\'s without walks, bit for bit', () => {
    // `u/x` off: `u/g`, which writes the use's output, is dormant forward (nothing feeds it). Then the use off, `d` frames later: its
    // boundary crossfades the buffer with the bypass in place, block after block. Cleared once only, the boundary read back its own last
    // block: the fade jumped to full (−32.4 dBFS at blocks of 1, −50.8 at 37). The twin does not generate a bypassed use (its reading 8).
    for (const x of [{ type: 'gain' }, { type: 'delay', params: { time: 0.003, feedback: 0.5, mix: 1 } }]) {
      for (const frames of [128, 37, 1]) {
        for (const d of [0, 64, 128, 200, 256, 300, 400, 480, 520]) {
          const { patch, module } = through(x, true)
          const sets = [[5120, 'u/x', 0], [5120 + d, 'u', 0], [9000, 'u/x', 1], [9000 + d, 'u', 1]] as const
          const [walk, plain] = (['walk', 'static'] as const).map((mode) => playFrames(graphIn(patch, mode, [module]), 100 * BLOCK, frames, sets)) as [{ out: Float32Array; wet: Float32Array; dry: Float32Array }, { out: Float32Array; wet: Float32Array; dry: Float32Array }]
          const label = `${x.type}, blocks of ${frames}, the use ${d} frames after its node`
          expect(secondDifference(walk.wet, 39 * BLOCK), label).toBeLessThan(-60)
          // A gain keeps nothing: the two renders are the same. (A delay inside wakes empty: the twin's to compare.)
          // (With blocks of one frame the sine's zero crossings are blocks under −100 dBFS: what sleep cuts there, under −80 dBFS.)
          if (x.type === 'gain') expect(frames === 1 ? sameButSleep(walk.out, plain.out, walk.dry) : sameBits(walk.out, plain.out), label).toBe(true)
        }
      }
    }
  }, 60_000)

  it('a use back from bypass while the node that writes its output is still dormant: the buffer is silent, not the boundary\'s last block for good', () => {
    for (const frames of [128, 37, 1]) {
      const { patch, module } = through({ type: 'gain' }, false)
      const sets = [[5120, 'u/x', 0], [5248, 'u', 0], [12000, 'u', 1]] as const
      const [walked, still] = (['walk', 'static'] as const).map((mode) => playFrames(graphIn(patch, mode, [module]), 200 * BLOCK, frames, sets)) as [{ out: Float32Array; wet: Float32Array; dry: Float32Array }, { out: Float32Array; wet: Float32Array; dry: Float32Array }]
      const [walk, plain] = [walked.out, still.out]
      // While it passes, the sine; back on with `u/x` off, silence (the stale block looped at −32.8 dBFS rms).
      expect(Math.max(...walk.subarray(6000, 11000).map(Math.abs)), `blocks of ${frames}`).toBeGreaterThan(0.09)
      expect(walk.subarray(13000).every((value) => value === 0), `blocks of ${frames}`).toBe(true)
      expect(frames === 1 ? sameButSleep(walk, plain, walked.dry) : sameBits(walk, plain), `blocks of ${frames}`).toBe(true)
    }
  })

  it('an install that removes an off use and keeps a node from inside it leaves nothing of the use on the node: its switch fades as any other', () => {
    // A delay inside a use, the use off; the install's patch has the delay with no use around it. The node carries "inside an off use"
    // from the graph it is kept from; the new stage has no use and nothing dormant, and still settles it (a stale mark ended its switch's
    // fades at once: a step at −15.4 dBFS when it was next switched off).
    const delay = { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }
    const echo = moduleOf('echo', [delay], [], [['in', 'd', 'in']], [['out', 'd', 'out']])
    const used = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), 'echo', [['in', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']])
    const flat = graphOf([{ id: 'in', type: 'trackIn' }, { ...delay, id: 'u/d' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>u/d.in', 'u/d.out>out.in'])
    for (const mode of ['static', 'walk', 'off'] as const) {
      const fx = graphIn(used, mode, [echo])
      play(fx, 20)
      fx.setParam('u', ACTIVE_PARAM, 0)
      play(fx, 10, undefined, 20)
      const plan = compileGraphPlan(flat, { sampleRate: RATE, dormancy: mode }, 1, 2)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      play(fx, 1, undefined, 30)
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      const node = nodeOf(stageOf(next), 'u/d')
      const ran = spyOn(node)
      play(next, 30, undefined, 31)
      expect(ran.calls(), mode).toBe(30)
      next.setParam('u/d', ACTIVE_PARAM, 0)
      const after = play(next, 30, undefined, 61)
      // Read at block 61's end: two fades (it keeps its input), blocks 62 to 65.
      expect(ran.calls(), mode).toBe(35)
      const wet = Float32Array.from(after, (value, i) => value - (sineBlock(61 + Math.floor(i / BLOCK))[i % BLOCK] as number))
      expect(secondDifference(wet), mode).toBeLessThan(-60)
    }
  })

  it('a copy an install left unsettled, starting from silence, counts any absence as longer than a tail: a delay its use stopped three blocks before is reset, not resumed', () => {
    // The same delay and use; the use off three blocks before the build (the delay stopped, ringing, well inside its tail). The copy
    // made over it has no use: as a voice's copy that does not sound, the install does not settle it, and its clock shows those three
    // blocks only. Its start from silence wakes the delay, whatever the clock says.
    const delay = { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }
    const echo = moduleOf('echo', [delay], [], [['in', 'd', 'in']], [['out', 'd', 'out']])
    const used = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], []), 'echo', [['in', 'out', 'u', 'in'], ['u', 'out', 'out', 'in']])
    const flat = graphOf([{ id: 'in', type: 'trackIn' }, { ...delay, id: 'u/d' }, { id: 'out', type: 'trackOut' }], ['in.out>u/d.in', 'u/d.out>out.in'])
    const fx = graphIn(used, 'walk', [echo])
    play(fx, 40)
    fx.setParam('u', ACTIVE_PARAM, 0)
    play(fx, 6, undefined, 40)
    const plan = compileGraphPlan(flat, { sampleRate: RATE, dormancy: 'walk' }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    const stage = stageOf(next)
    const ran = spyOn(nodeOf(stage, 'u/d'))
    expect(stage.unsettled).toBe(true)
    stage.clock[0] = stageOf(fx).clock[0] as number
    restartStage(stage)
    let largest = 0
    for (let b = 0; b < 40; b++) for (const value of (next.process([new Float32Array(BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK)) largest = Math.max(largest, Math.abs(value))
    expect(ran.resets()).toBe(1)
    expect(largest).toBe(0)
  })

  it('a global node no sink read, heard after an install whose global stage has nothing dormant: nothing of "not heard" stays on it, and its switch fades', () => {
    // A Random wired to nothing (the global stage's one unheard node), then wired into the oscillator's detune: the new global stage
    // has no use and no unheard node, and still settles the node it keeps.
    const patch = (wired: boolean): Patch =>
      noteGraphFrom([{ id: 'note', type: 'note' }, { id: 'r', type: 'random' }, { id: 'osc', type: 'oscillator' }, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>out.in', ...(wired ? ['r.out>osc.param:detune'] : [])])
    let instrument = new Instrument(compileInstrumentPlan(patch(false), { sampleRate: RATE }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 5)
    expect(stateOf(instrument.running().global, 'r')).toBe('unheard')
    const plan = compileInstrumentPlan(patch(true), { sampleRate: RATE })
    expect(plan.global.dormancy).toBeUndefined()
    const build = instrumentBuild(plan, RATE, 1, SAMPLES, undefined, instrument.running()).finish()
    const next = new Instrument(plan, RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
    next.adopt(instrument, build)
    instrument = next
    const random = nodeOf(instrument.running().global, 'r')
    const ran = spyOn(random)
    renderOf(instrument, 3)
    expect(ran.calls()).toBe(3)
    instrument.setParam('r', ACTIVE_PARAM, 0)
    renderOf(instrument, 2)
    // Read at the first block's end: fading in the second (a node kept as "not heard" would be off at once, with no fade).
    expect((random.switch as NonNullable<RunningNode['switch']>).state[SWITCH_STATE]).toBe(LEAVING)
    expect(ran.calls()).toBe(5)
  })

  it('a bypassed node switched off, then dormant with its reader, then back: dormancy did not stop it while it ran, so its freeze is its switch\'s and it resumes inside its tail', () => {
    // The delay off (bypassed: it passes), its line frozen with the sine's echoes; its reader off and on (the pass dormant meanwhile);
    // then the delay on, 25 blocks after it stopped (its tail is 286): the echoes it froze, as in the render without walks.
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 }, whenInactive: 'bypass' } as never, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>d.in', 'd.out>g.in', 'g.out>out.in'],
    )
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [])
      const stage = stageOf(fx)
      const delay = spyOn(nodeOf(stage, 'd'))
      let state = ''
      const out = new Float32Array(120 * BLOCK)
      for (let b = 0; b < 120; b++) {
        if (b === 20) fx.setParam('d', ACTIVE_PARAM, 0)
        if (b === 30) fx.setParam('g', ACTIVE_PARAM, 0)
        if (b === 38) state = stateOf(stage, 'd')
        if (b === 40) fx.setParam('g', ACTIVE_PARAM, 1)
        if (b === 50) fx.setParam('d', ACTIVE_PARAM, 1)
        out.set((fx.process([b >= 25 ? new Float32Array(BLOCK) : sineBlock(b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return { out, state, resets: delay.resets() }
    })
    const [walk, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(walk.state).toBe('dormant')
    expect(walk.resets).toBe(0)
    expect(Math.max(...walk.out.subarray(52 * BLOCK).map(Math.abs))).toBeGreaterThan(0.05)
    expect(sameBits(walk.out, plain.out)).toBe(true)
  })

  it('a latency line is not fed while its node is dormant and starts from silence when it wakes, what feeds it in over the wake fade: nothing from before the pause plays, and the pass comes back with no step', () => {
    // The node with 64 frames of latency, stored off and bypassed: it passes the sine 64 frames late. Its only reader `g` off and on.
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64', params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' } as never, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'],
    )
    const passed = (mode: DormancyMode): { own: Float32Array; out: Float32Array; state: string; rest: boolean } => {
      const fx = graphIn(patch, mode, [])
      const stage = stageOf(fx)
      const own = new Float32Array(50 * BLOCK)
      const out = new Float32Array(50 * BLOCK)
      let state = ''
      for (let b = 0; b < 50; b++) {
        if (b === 10) fx.setParam('g', ACTIVE_PARAM, 0)
        if (b === 30) fx.setParam('g', ACTIVE_PARAM, 1)
        if (b === 25) state = stateOf(stage, 'x')
        out.set((fx.process([sineBlock(b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
        own.set((nodeOf(stage, 'x').ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return { own, out, state, rest: stage.skips === null }
    }
    const [walk, plain] = [passed('walk'), passed('static')]
    expect(walk.state).toBe('dormant')
    // Dormant from block 13 (`g`'s fade over 11 and 12) to 30: it passes nothing.
    expect(walk.own.subarray(13 * BLOCK, 31 * BLOCK).every((value) => value === 0)).toBe(true)
    // It wakes at block 31: its line starts from silence (what it held is from before the gap) and takes its input at the wake fade's
    // gain from that block's frame 0 (ADR-0008 rule 3: a line keeps its input), so the pass, 64 frames late, comes back over the fade,
    // then is the render's without walks, bit for bit.
    const woke = 31 * BLOCK
    expect(walk.own.subarray(woke, woke + LATENCY).every((value) => value === 0)).toBe(true)
    for (let i = 0; i < FADE; i++) expect(Math.abs((walk.own[woke + LATENCY + i] as number) - Math.fround((sineBlock(31 + Math.floor(i / BLOCK))[i % BLOCK] as number) * fadeGain(i + 1, FADE))), `frame ${i}`).toBeLessThan(1e-9)
    expect(sameBits(walk.own.subarray(woke + LATENCY + FADE), plain.own.subarray(woke + LATENCY + FADE))).toBe(true)
    expect(sameBits(walk.own.subarray(0, 13 * BLOCK), plain.own.subarray(0, 13 * BLOCK))).toBe(true)
    expect(secondDifference(walk.out, 2 * BLOCK)).toBeLessThan(-60)
    expect(secondDifference(walk.own.subarray(woke))).toBeLessThan(-60)
    // The fade over, the stage is at rest.
    expect(walk.rest).toBe(true)
  })

  it('a running node\'s latency line wakes with it: switched to bypass in the block it wakes, it passes nothing from before the pause and no step', () => {
    // The same node stored on: it runs, and its line is fed for the day it is bypassed. Its reader `g` off and on, and the node itself
    // off in the block `g` is read on: its fade into bypass plays the line it has been fed since the wake.
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64', whenInactive: 'bypass' } as never, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'],
    )
    const fx = graphIn(patch, 'walk', [])
    const stage = stageOf(fx)
    const own = new Float32Array(50 * BLOCK)
    for (let b = 0; b < 50; b++) {
      if (b === 10) fx.setParam('g', ACTIVE_PARAM, 0)
      if (b === 25) expect(stateOf(stage, 'x')).toBe('dormant')
      if (b === 30) fx.setParam('g', ACTIVE_PARAM, 1)
      if (b === 31) fx.setParam('x', ACTIVE_PARAM, 0)
      fx.process([sineBlock(b)], BLOCK)
      own.set((nodeOf(stage, 'x').ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    const woke = 31 * BLOCK
    expect(secondDifference(own.subarray(woke))).toBeLessThan(-60)
    // Bypassed for good, it passes the sine 64 frames late.
    expect(sameBits(own.subarray(40 * BLOCK + LATENCY, 41 * BLOCK), sineBlock(40).subarray(0, BLOCK - LATENCY))).toBe(true)
    expect(stage.skips).toBeNull()
  })

  it('a running node that declares latency and no tail holds frames all the same: woken from dormancy it is reset, and what feeds it and its line comes in over the wake fade', () => {
    // Silence until block 31, then the sine from the middle of a wave. The node's reader `g` off, the node dormant; then the node itself
    // to bypass: it wakes for its fade (blocks 31 and 32, 240 frames), crossfading from what it makes to its line. Both are its input
    // 64 frames late, taken in under the wake fade from the wake's first frame; from the fade's end it gives the line alone.
    const patch = graphOf(
      [{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64bare', whenInactive: 'bypass' } as never, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
      ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'],
    )
    const fx = graphIn(patch, 'walk', [])
    const stage = stageOf(fx)
    const node = spyOn(nodeOf(stage, 'x'))
    const own = new Float32Array(50 * BLOCK)
    for (let b = 0; b < 50; b++) {
      if (b === 10) fx.setParam('g', ACTIVE_PARAM, 0)
      if (b === 25) expect(stateOf(stage, 'x')).toBe('dormant')
      if (b === 30) fx.setParam('x', ACTIVE_PARAM, 0)
      if (b === 31) fx.setParam('g', ACTIVE_PARAM, 1)
      if (b === 30) expect(node.resets()).toBe(0)
      if (b === 32) expect(node.resets()).toBe(1)
      fx.process([b < 31 ? new Float32Array(BLOCK) : sineBlock(b)], BLOCK)
      own.set((nodeOf(stage, 'x').ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    const woke = 31 * BLOCK
    expect(own.subarray(0, woke + LATENCY).every((value) => value === 0)).toBe(true)
    for (let i = 0; i < FADE; i++) expect(Math.abs((own[woke + LATENCY + i] as number) - (sineBlock(31 + Math.floor(i / BLOCK))[i % BLOCK] as number) * fadeGain(i + 1, FADE)), `frame ${i}`).toBeLessThan(1e-6)
    expect(secondDifference(own.subarray(woke))).toBeLessThan(-60)
    expect(sameBits(own.subarray(40 * BLOCK + LATENCY, 41 * BLOCK), sineBlock(40).subarray(0, BLOCK - LATENCY))).toBe(true)
    expect(stage.skips).toBeNull()
  })

  it('that node\'s own switch and an install treat it as its definition says: switched off and on with nothing dormant, what it is given is its input, unfaded', () => {
    // Its scratch is for a wake from dormancy alone. A node that keeps its input by its definition fades its inputs with its switch.
    for (const [type, fades] of [['latent64bare', false], ['latent64', true]] as const) {
      const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'x', type, whenInactive: 'bypass' } as never, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>out.in']))
      const x = givenTo(nodeOf(stageOf(fx), 'x'))
      play(fx, 10)
      fx.setParam('x', ACTIVE_PARAM, 0)
      play(fx, 3, undefined, 10)
      const given = x.last()
      const whole = Float32Array.from({ length: given.length }, (_, i) => sineBlock(Math.floor(i / BLOCK))[i % BLOCK] as number)
      expect(sameBits(given, whole), type).toBe(!fades)
    }
  })

  it('that node switched off by its own switch and on again, nothing else stopping it: the walks leave it to its switch, and it replays what it froze as it does without them, bit for bit', () => {
    // Off and not bypassed, nothing reads it: the walk has it dormant too, after its switch stopped it. Its definition declares no
    // tail, so its switch wakes it where it froze; only a dormancy that stops it while it runs resets it.
    const patch = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'x', type: 'latent64bare' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>x.in', 'x.out>g.in', 'g.out>out.in'])
    const renders = (['walk', 'static'] as const).map((mode) => {
      const fx = graphIn(patch, mode, [])
      const node = spyOn(nodeOf(stageOf(fx), 'x'))
      const out = play(fx, 60, (b) => {
        if (b === 10) fx.setParam('x', ACTIVE_PARAM, 0)
        if (b === 30) fx.setParam('x', ACTIVE_PARAM, 1)
      })
      return { out, resets: node.resets() }
    })
    expect(renders[0]!.resets).toBe(0)
    expect(sameBits(renders[0]!.out, renders[1]!.out)).toBe(true)
  })

  it('a latency line inside a use that fades back in as its node wakes takes its input at both gains: the use\'s inner fade times the wake fade', () => {
    // The bypassed node in a use, read by `after`. `after` off (the node dormant), then the use off too. The use back on before block
    // 30: its outputs fade over 31 and 32 (240 frames), then its inner inputs fade in from frame 112 of block 32. `after` back on before
    // block 32: the node wakes at 33, 16 frames into that inner fade, so what its line is fed is under both. Without walks there is
    // the use's fade alone.
    const module = moduleOf('lined', [{ id: 'x', type: 'latent64', params: { [ACTIVE_PARAM]: 0 }, whenInactive: 'bypass' } as never], [], [['in', 'x', 'in']], [['out', 'x', 'out']])
    const patch = withUse(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'after', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['after.out>out.in']), 'lined', [['in', 'out', 'u', 'in'], ['u', 'out', 'after', 'in']])
    const passed = (mode: DormancyMode): Float32Array => {
      const fx = graphIn(patch, mode, [module])
      const stage = stageOf(fx)
      const own = new Float32Array(50 * BLOCK)
      for (let b = 0; b < 50; b++) {
        if (b === 10) fx.setParam('after', ACTIVE_PARAM, 0)
        if (b === 15) fx.setParam('u', ACTIVE_PARAM, 0)
        // Dormant from block 13, before its use goes off.
        if (b === 14 && mode === 'walk') expect(stateOf(stage, 'u/x')).toBe('dormant')
        if (b === 30) fx.setParam('u', ACTIVE_PARAM, 1)
        if (b === 32) fx.setParam('after', ACTIVE_PARAM, 1)
        fx.process([sineBlock(b)], BLOCK)
        own.set((nodeOf(stage, 'u/x').ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return own
    }
    const [walk, plain] = [passed('walk'), passed('static')]
    const woke = 33 * BLOCK
    expect(walk.subarray(woke, woke + LATENCY).every((value) => value === 0)).toBe(true)
    // Without walks the line was fed from the inner fade's first frame.
    expect(plain.subarray(woke, woke + LATENCY).some((value) => value !== 0)).toBe(true)
    let largest = 0
    for (let i = 0; i < FADE; i++) {
      largest = Math.max(largest, Math.abs(plain[woke + LATENCY + i] as number))
      expect(Math.abs((walk[woke + LATENCY + i] as number) - (plain[woke + LATENCY + i] as number) * fadeGain(i + 1, FADE)), `frame ${i}`).toBeLessThan(1e-6)
    }
    expect(largest).toBeGreaterThan(0.01)
    expect(sameBits(walk.subarray(woke + LATENCY + FADE), plain.subarray(woke + LATENCY + FADE))).toBe(true)
  })

  it('a latched parameter set while its node is dormant keeps its count for when the node wakes, and shows it for that block only', () => {
    // A noise source (its seed latched: every set restarts the noise) read only by a gain; the gain off, the seed set twice.
    const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'n', type: 'noise' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'n.out>g.in', 'g.out>out.in']))
    const stage = stageOf(fx)
    const noise = nodeOf(stage, 'n')
    const seed = noise.params.get('seed') as number
    play(fx, 10)
    expect(noise.latched[seed]).toBe(0)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 10)
    expect(stateOf(stage, 'n')).toBe('dormant')
    fx.setParam('n', 'seed', 7)
    play(fx, 3, undefined, 20)
    fx.setParam('n', 'seed', 9)
    play(fx, 3, undefined, 23)
    expect(noise.latched[seed]).toBe(2)
    expect(noise.latchPending).toBe(true)
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 26's end: the noise runs from block 27, sees the count there, and it is cleared.
    play(fx, 1, undefined, 26)
    expect(noise.latched[seed]).toBe(2)
    const seen: number[] = []
    const run = noise.runs[0] as DspNode
    const process = run.process.bind(run)
    run.process = (context, io, params) => {
      seen.push(params.latched[seed] as number)
      process(context, io, params)
    }
    play(fx, 3, undefined, 27)
    expect(seen).toEqual([2, 0, 0])
    expect(noise.latchPending).toBe(false)
  })
})

describe('one stop, one wake: when a node last ran, and where its parameters start', () => {
  /** `blocks` blocks of silence from the graph, `before(b)` before each: the left channel. */
  const silent = (fx: FxGraph, blocks: number, before?: (block: number) => void, from = 0): Float32Array => {
    const out = new Float32Array(blocks * BLOCK)
    for (let b = 0; b < blocks; b++) {
      before?.(from + b)
      out.set((fx.process([new Float32Array(BLOCK)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
    }
    return out
  }

  it('a node whose own switch comes on at the edge its use goes off has not run since its own stop: the absence counts from there, and it is reset past its tail', () => {
    // A delay (a tail of 0.76 s, 286 blocks) inside a use. Its own switch off at block 100 (its line frozen with the sine's echoes), on
    // again at block 200, read at the same block's end at which the use's fade off ends: it does not run. The use on at block 400: 300
    // blocks since it last ran (reset), though only 200 since its switch came on (a stop recorded there would resume it, echoes and all).
    const echo: ModuleDefinition = {
      id: 'echo',
      name: 'Echo',
      patch: graphOf([{ id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }], []),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'd', port: 'out' } }],
      knobs: [],
    }
    const flat = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], [])
    const patch: Patch = {
      nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'echo', x: 0, y: 0, params: {} }],
      connections: [{ id: 'u-in', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }],
    }
    const scoped = flattenScopes(patch, [echo])
    const fx = new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
    const delay = spyOn(nodeOf(stageOf(fx), 'u/d'))
    play(fx, 100)
    fx.setParam('u/d', ACTIVE_PARAM, 0)
    // The use's two fades (the delay inside keeps its input: 480 frames) from block 197 to 200; the delay's switch on, read at 200's end.
    silent(fx, 101, (b) => {
      if (b === 196) fx.setParam('u', ACTIVE_PARAM, 0)
      if (b === 200) fx.setParam('u/d', ACTIVE_PARAM, 1)
    }, 100)
    const ran = delay.calls()
    silent(fx, 199, undefined, 201)
    expect(delay.calls()).toBe(ran)
    fx.setParam('u', ACTIVE_PARAM, 1)
    const out = silent(fx, 60, undefined, 400)
    expect(delay.resets()).toBe(1)
    expect(out.reduce((m, value) => Math.max(m, Math.abs(value)), 0)).toBe(0)
  })

  describe('when a node inside a use last ran (rule 6: "the engine records once when it last ran")', () => {
    /** The sine (silence from block 95) through a use `u` of a delay (50 ms, feedback 0.5: a tail of 286 blocks); the sets per block. */
    const render = (blocks: number, sets: ReadonlyArray<readonly [number, string, number]>): { out: Float32Array; resets: number } => {
      const echo: ModuleDefinition = {
        id: 'echo',
        name: 'Echo',
        patch: graphOf([{ id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }], []),
        inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }],
        outputs: [{ id: 'out', label: 'Out', inner: { node: 'd', port: 'out' } }],
        knobs: [],
      }
      const flat = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], [])
      const scoped = flattenScopes(
        { nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'echo', x: 0, y: 0, params: {} }], connections: [{ id: 'u-in', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }] },
        [echo],
      )
      const fx = new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
      const delay = spyOn(nodeOf(stageOf(fx), 'u/d'))
      const out = new Float32Array(blocks * BLOCK)
      for (let b = 0; b < blocks; b++) {
        for (const [at, id, value] of sets) if (at === b) fx.setParam(id, ACTIVE_PARAM, value)
        out.set((fx.process([b >= 95 ? new Float32Array(BLOCK) : sineBlock(b)], BLOCK)[0] as Float32Array).subarray(0, BLOCK), b * BLOCK)
      }
      return { out, resets: delay.resets() }
    }
    const peakFrom = (out: Float32Array, block: number): number => out.subarray(block * BLOCK).reduce((m, value) => Math.max(m, Math.abs(value)), 0)

    it('a node whose switch was fading on when its use stopped ran in that fade: back inside its tail of those blocks it resumes, past it it is reset', () => {
      // The delay off at block 100 (its line frozen with the sine's echoes), on again at 300 (200 blocks: inside its tail, it resumes),
      // fading on over 301 and 302, the use's own fade off ending at 302. It last ran at block 302, not at 100.
      const sets = [[100, 'u/d', 0], [298, 'u', 0], [300, 'u/d', 1]] as const
      // The use back at 400: 98 blocks since it ran. It resumes: the echoes it froze.
      const inside = render(430, [...sets, [400, 'u', 1]])
      expect(inside.resets).toBe(0)
      expect(peakFrom(inside.out, 402)).toBeGreaterThan(1e-3)
      // The use back at 700: 398 blocks. Reset: silence.
      const past = render(730, [...sets, [700, 'u', 1]])
      expect(past.resets).toBe(1)
      expect(peakFrom(past.out, 700)).toBe(0)
    })

    it('a node switched off and on while its use is off has not run: the absence counts from the use\'s stop, and it is reset past its tail', () => {
      // The use off at block 20 (the delay stops at 24); the delay's own switch off at 250 and on at 260, unheard; the use on at 320: 296
      // blocks since the delay ran (past its tail: reset), 60 since its switch came on (a stop moved there would replay its echoes).
      const moved = render(350, [[20, 'u', 0], [250, 'u/d', 0], [260, 'u/d', 1], [320, 'u', 1]])
      expect(moved.resets).toBe(1)
      expect(peakFrom(moved.out, 320)).toBe(0)
      // Inside its tail it resumes, switched meanwhile or not.
      const inside = render(250, [[20, 'u', 0], [100, 'u/d', 0], [110, 'u/d', 1], [200, 'u', 1]])
      expect(inside.resets).toBe(0)
      expect(peakFrom(inside.out, 202)).toBeGreaterThan(1e-3)
    })
  })

  it('a node inside an off use, or one an install stopped hearing, whose own switch is set fades nothing: the switch is where it goes at once', () => {
    const delay = { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }
    // Inside a use that is off.
    const echo: ModuleDefinition = { id: 'echo', name: 'Echo', patch: graphOf([delay], []), inputs: [{ id: 'in', label: 'In', inner: { node: 'd', port: 'in' } }], outputs: [{ id: 'out', label: 'Out', inner: { node: 'd', port: 'out' } }], knobs: [] }
    const flat = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], [])
    const scoped = flattenScopes(
      { nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'echo', x: 0, y: 0, params: {} }], connections: [{ id: 'u-in', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'out', port: 'in' } }] },
      [echo],
    )
    const used = new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
    play(used, 10)
    used.setParam('u', ACTIVE_PARAM, 0)
    play(used, 10, undefined, 10)
    // Not heard by the plan an install brought.
    const heard = (wired: boolean): Patch => graphOf([{ id: 'in', type: 'trackIn' }, delay, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>d.in', ...(wired ? ['d.out>out.in'] : [])])
    const first = fxOf(heard(true))
    play(first, 20)
    const plan = compileGraphPlan(heard(false), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, first.running()).complete()
    const unheard = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    unheard.adopt(first, build)
    expect(stateOf(stageOf(unheard), 'd')).toBe('unheard')
    for (const [label, fx, id] of [['inside an off use', used, 'u/d'], ['unheard', unheard, 'd']] as const) {
      const sw = nodeOf(stageOf(fx), id).switch as NonNullable<RunningNode['switch']>
      const calls = spyOn(nodeOf(stageOf(fx), id))
      expect(sw.state[SWITCH_STATE], label).toBe(RUNNING)
      fx.setParam(id, ACTIVE_PARAM, 0)
      play(fx, 1, undefined, 20)
      expect(sw.state[SWITCH_STATE], label).toBe(OFF)
      fx.setParam(id, ACTIVE_PARAM, 1)
      play(fx, 1, undefined, 21)
      expect(sw.state[SWITCH_STATE], label).toBe(RUNNING)
      expect(calls.calls(), label).toBe(0)
    }
  })

  /** A module: a control at 1 on an envelope's gate (a release of 2 s: its tail, 750 blocks), the envelope its output. */
  const SHAPED: ModuleDefinition = {
    id: 'shaped',
    name: 'Shaped',
    patch: graphOf([{ id: 'kk', type: 'control', params: { value: 1 } }, { id: 'e', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 2 } }], ['kk.out>e.gate']),
    inputs: [],
    outputs: [{ id: 'out', label: 'Out', inner: { node: 'e', port: 'out' } }],
    knobs: [],
  }
  /** The sine through a gain `g` whose cv is a use `u` of the envelope: the gain is the envelope's only reader. */
  const shapedGraph = (): FxGraph => {
    const flat = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>g.in', 'g.out>out.in'])
    const scoped = flattenScopes(
      { nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: 'shaped', x: 0, y: 0, params: {} }], connections: [...flat.connections, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'g', port: 'cv' } }] },
      [SHAPED],
    )
    return new FxGraph(compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
  }

  it('a second reason records nothing: an envelope dormant, then inside an off use, wakes by when it last ran, not by when its use went off', () => {
    // Dormant from block 8 (its reader off); its use off at block 700; both back at 800: 792 blocks since it ran (past its tail of 750:
    // reset), 97 since the use went off (a stop recorded there would resume it).
    const fx = shapedGraph()
    const envelope = spyOn(nodeOf(stageOf(fx), 'u/e'))
    play(fx, 800, (b) => {
      if (b === 5) fx.setParam('g', ACTIVE_PARAM, 0)
      if (b === 700) fx.setParam('u', ACTIVE_PARAM, 0)
    })
    expect(envelope.calls()).toBe(8)
    expect(envelope.resets()).toBe(0)
    fx.setParam('u', ACTIVE_PARAM, 1)
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 800's end: it is woken there, and runs from 801.
    play(fx, 6, undefined, 800)
    expect(envelope.resets()).toBe(1)
    expect(envelope.calls()).toBe(8 + 5)
  })

  it('a wake and a stop at the same block edge record nothing: its use back on while its reader is still off, the envelope has not run', () => {
    // Dormant from block 8; its use off at 10 and on again at 700, where the walk finds it unread still: it does not run. Its reader on
    // at 800: 792 blocks since it ran (reset), 100 since the use came on (a stop recorded at that edge would resume it).
    const fx = shapedGraph()
    const envelope = spyOn(nodeOf(stageOf(fx), 'u/e'))
    play(fx, 800, (b) => {
      if (b === 5) fx.setParam('g', ACTIVE_PARAM, 0)
      if (b === 10) fx.setParam('u', ACTIVE_PARAM, 0)
      if (b === 700) fx.setParam('u', ACTIVE_PARAM, 1)
    })
    expect(stateOf(stageOf(fx), 'u/e')).toBe('dormant')
    expect(envelope.calls()).toBe(8)
    expect(envelope.resets()).toBe(0)
    fx.setParam('g', ACTIVE_PARAM, 1)
    play(fx, 6, undefined, 800)
    expect(envelope.resets()).toBe(1)
  })

  it('a node cut by a plan that stopped hearing it, its switch off when the plan hears it again, takes the wake fade when its switch brings it back: the two gains multiply', () => {
    // A delay bypassed when off (out of bypass its inputs come up first: both fades on its input from the same frame). Running, it is
    // switched off in the block of the install that stops hearing it (cut mid-fade), heard again while off, then switched on.
    const patchOf = (heard: boolean): Patch => {
      const patch = graphOf([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>d.in', ...(heard ? ['d.out>out.in'] : [])])
      return { ...patch, nodes: patch.nodes.map((node) => (node.id === 'd' ? { ...node, whenInactive: 'bypass' as const } : node)) }
    }
    const installOf = (fx: FxGraph, patch: Patch, block: number): FxGraph => {
      const plan = compileGraphPlan(patch, { sampleRate: RATE }, 1, 2)
      const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
      build.stage.fadeDown()
      play(fx, 1, undefined, block)
      const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
      next.adopt(fx, build)
      build.stage.startFades()
      return next
    }
    let fx = fxOf(patchOf(true))
    const delay = givenTo(nodeOf(stageOf(fx), 'd'))
    play(fx, 40)
    fx.setParam('d', ACTIVE_PARAM, 0)
    fx = installOf(fx, patchOf(false), 40)
    play(fx, 10, undefined, 41)
    fx = installOf(fx, patchOf(true), 51)
    play(fx, 5, undefined, 52)
    expect(delay.resets()).toBe(1)
    const ran = delay.calls()
    fx.setParam('d', ACTIVE_PARAM, 1)
    // Read at block 57's end: it runs from block 58, its inputs under its switch's fade and the wake's, each one frame in at frame 0.
    play(fx, 6, undefined, 57)
    expect(delay.calls()).toBe(ran + 5)
    const given = delay.last()
    for (let i = 0; i < 2 * FADE; i++) {
      const gain = fadeGain(i + 1, FADE)
      expect(Math.abs((given[i] as number) - (sineBlock(58 + Math.floor(i / BLOCK))[i % BLOCK] as number) * gain * gain), `frame ${i}`).toBeLessThan(1e-7)
    }
  })

  it('a voice that starts from silence counts any absence of a dormant node as longer than its tail: an envelope dormant at its note\'s end is reset, though the idle voice\'s clock stood still', () => {
    const patch = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'e', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 2 } }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'note.gate>e.gate', 'e.out>amp.cv', 'amp.out>out.in'],
    )
    const instrument = new Instrument(compileInstrumentPlan(patch, { sampleRate: RATE }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
    const copy = instrument.running().copies[0]?.[0] as RunningStage
    const envelope = spyOn(nodeOf(copy, 'e'))
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 10)
    instrument.setParam('amp', ACTIVE_PARAM, 0)
    renderOf(instrument, 10)
    expect(stateOf(copy, 'e')).toBe('dormant')
    instrument.noteOff(57)
    for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    expect(instrument.activeVoiceCount).toBe(0)
    instrument.setParam('amp', ACTIVE_PARAM, 1)
    renderOf(instrument, 4)
    expect(envelope.resets()).toBe(0)
    instrument.noteOn(57, 0.8)
    renderOf(instrument, 2)
    expect(envelope.resets()).toBe(1)
  })

  /** A voice whose oscillator feeds a use `u` of `module` (its `in` and `out`), into an amp under an envelope. */
  const voiceWith = (module: ModuleDefinition, more: Parameters<typeof noteGraphFrom>[0] = [], wires: Patch['connections'] = []): Instrument => {
    const flat = noteGraphFrom(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } }, { id: 'amp', type: 'gain' }, { id: 'out', type: 'output' }, ...more],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const scoped = flattenScopes(
      {
        nodes: [...flat.nodes, { id: 'u', type: 'module', moduleId: module.id, x: 0, y: 0, params: {} }],
        connections: [...flat.connections, { id: 'u-in', from: { node: 'osc', port: 'out' }, to: { node: 'u', port: 'in' } }, { id: 'u-out', from: { node: 'u', port: 'out' }, to: { node: 'amp', port: 'in' } }, ...wires],
      },
      [module],
    )
    return new Instrument(compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }), RATE, 1, SAMPLES, 120, undefined, createNonFiniteCount())
  }
  /** The largest frame of node `id`'s output in the voice's copy over `blocks` blocks. */
  const ringOf = (instrument: Instrument, id: string, blocks: number): number => {
    const copy = instrument.running().copies[0]?.[0] as RunningStage
    let largest = 0
    for (let b = 0; b < blocks; b++) {
      instrument.render(BLOCK)
      for (const value of (nodeOf(copy, id).ios[0]!.outputs[0]![0] as Float32Array).subarray(0, BLOCK)) largest = Math.max(largest, Math.abs(value))
    }
    return largest
  }

  for (const [label, during] of [['switched off while its voice was idle', false], ['off since the last note (read off again)', true]] as const) {
    it(`a use read off in a voice's first block, ${label}: what is inside it holds what it held from long ago, and is reset when the use comes on in that note`, () => {
      // A comb (its line ringing for seconds at feedback 0.9) inside a use. The next note finds the use off; switched on five blocks in,
      // the comb gives nothing of the last note (the oscillator off: all it could give is what it held), though the voice's clock has
      // moved only those five blocks since the comb last ran.
      const ringing: ModuleDefinition = { id: 'ringing', name: 'Ringing', patch: graphOf([{ id: 'cb', type: 'comb', params: { feedback: 0.9 } }], []), inputs: [{ id: 'in', label: 'In', inner: { node: 'cb', port: 'in' } }], outputs: [{ id: 'out', label: 'Out', inner: { node: 'cb', port: 'out' } }], knobs: [] }
      const instrument = voiceWith(ringing)
      const comb = spyOn(nodeOf(instrument.running().copies[0]?.[0] as RunningStage, 'u/cb'))
      instrument.noteOn(57, 0.8)
      expect(ringOf(instrument, 'u/cb', 20)).toBeGreaterThan(0.1)
      if (during) {
        instrument.setParam('u', ACTIVE_PARAM, 0)
        renderOf(instrument, 8)
      }
      instrument.noteOff(57)
      for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
      instrument.setParam('u', ACTIVE_PARAM, 0)
      instrument.setParam('osc', ACTIVE_PARAM, 0)
      renderOf(instrument, 2)
      instrument.noteOn(57, 0.8)
      renderOf(instrument, 5)
      instrument.setParam('u', ACTIVE_PARAM, 1)
      expect(ringOf(instrument, 'u/cb', 10)).toBe(0)
      expect(comb.resets()).toBe(1)
    })
  }

  it('a node cut by dormancy and then inside an off use, its switch still to be read when the next note brings the use back: reset before that read', () => {
    // A comb whose switch is bound to a control outside its use (so it stays on while the use is off), read by a gain inside the use:
    // the gain off (the comb dormant, its line cut), then the use off; the next note, the use and the gain on again, reads the use and
    // then the comb's switch in its first block.
    const bound: ModuleDefinition = {
      id: 'bound',
      name: 'Bound',
      patch: graphOf([{ id: 'cb', type: 'comb', params: { feedback: 0.9 } }, { id: 'g', type: 'gain' }], ['cb.out>g.in']),
      inputs: [{ id: 'in', label: 'In', inner: { node: 'cb', port: 'in' } }, { id: 'on', label: 'On', inner: { node: 'cb', port: 'param:active' } }],
      outputs: [{ id: 'out', label: 'Out', inner: { node: 'g', port: 'out' } }],
      knobs: [],
    }
    const instrument = voiceWith(bound, [{ id: 'k', type: 'control', params: { value: 1 } }], [{ id: 'u-on', from: { node: 'k', port: 'out' }, to: { node: 'u', port: 'on' } }])
    const copy = instrument.running().copies[0]?.[0] as RunningStage
    const comb = spyOn(nodeOf(copy, 'u/cb'))
    const sw = nodeOf(copy, 'u/cb').switch as NonNullable<RunningNode['switch']>
    instrument.noteOn(57, 0.8)
    expect(ringOf(instrument, 'u/cb', 20)).toBeGreaterThan(0.1)
    instrument.setParam('u/g', ACTIVE_PARAM, 0)
    renderOf(instrument, 6)
    expect(stateOf(copy, 'u/cb')).toBe('dormant')
    instrument.setParam('u', ACTIVE_PARAM, 0)
    renderOf(instrument, 6)
    expect(sw.state[SWITCH_STATE]).toBe(RUNNING)
    instrument.noteOff(57)
    for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    instrument.setParam('u', ACTIVE_PARAM, 1)
    instrument.setParam('u/g', ACTIVE_PARAM, 1)
    instrument.setParam('osc', ACTIVE_PARAM, 0)
    renderOf(instrument, 2)
    instrument.noteOn(57, 0.8)
    // Still to be read as in a first block (its switch is bound), and kept from its turn by the use.
    expect(sw.state[SWITCH_STATE]).toBe(RUNNING + 4)
    expect(ringOf(instrument, 'u/cb', 10)).toBe(0)
    expect(comb.resets()).toBe(1)
  })

  it('a dormant node\'s output is left out of its readers\' sums, as an off node\'s is, and read again when it wakes', () => {
    // The sine dry to the output, and an oscillator through a gain into the same input: the oscillator off, the gain is dormant forward.
    const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'osc.out>g.in', 'g.out>out.in']))
    const stage = stageOf(fx)
    const skip = nodeOf(stage, 'out').sums[0]!.skip as Uint16Array
    play(fx, 5)
    expect(skip[skip.length - 1]).toBe(0)
    fx.setParam('osc', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 5)
    expect(stateOf(stage, 'g')).toBe('dormant')
    expect(skip[skip.length - 1]).toBe(1)
    fx.setParam('osc', ACTIVE_PARAM, 1)
    play(fx, 3, undefined, 15)
    expect(skip[skip.length - 1]).toBe(0)
  })

  it('a stage that starts from silence settles a wake fade in flight: what the node is given next is at full level', () => {
    const fx = fxOf(graphOf([{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in', 'in.out>d.in', 'd.out>g.in', 'g.out>out.in']))
    const stage = stageOf(fx)
    const delay = givenTo(nodeOf(stage, 'd'))
    play(fx, 20)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 20)
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 30's end; block 31 is the first of the wake fade's two.
    play(fx, 2, undefined, 30)
    expect(stage.skips).not.toBeNull()
    restartStage(stage)
    expect(stage.skips).toBeNull()
    play(fx, 1, undefined, 32)
    const given = delay.last()
    expect(sameBits(given.subarray(given.length - BLOCK), sineBlock(32))).toBe(true)
  })

  it('a copy an install left unsettled, starting from silence, ends a wake fade its kept node carried: the node ran to the end, and takes no fade', () => {
    const echo = (): Patch =>
      graphOf(
        [{ id: 'in', type: 'trackIn' }, { id: 'd', type: 'delay', params: { time: 0.05, feedback: 0.5, mix: 1 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' }],
        ['in.out>out.in', 'in.out>d.in', 'd.out>g.in', 'g.out>out.in'],
      )
    const fx = fxOf(echo())
    const delay = givenTo(nodeOf(stageOf(fx), 'd'))
    play(fx, 20)
    fx.setParam('g', ACTIVE_PARAM, 0)
    play(fx, 10, undefined, 20)
    fx.setParam('g', ACTIVE_PARAM, 1)
    // Read at block 30's end; block 31 is the first of the wake fade's two. Then the install.
    play(fx, 2, undefined, 30)
    const plan = compileGraphPlan(echo(), { sampleRate: RATE }, 1, 2)
    const build = fxGraphBuild(plan, RATE, SAMPLES, fx.running()).complete()
    const next = new FxGraph(plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    // As for a voice's copy that does not sound: made over the running one and not settled by the install, then started from silence.
    const stage = stageOf(next)
    expect(stage.unsettled).toBe(true)
    stage.clock[0] = stageOf(fx).clock[0] as number
    restartStage(stage)
    expect(stage.unsettled).toBe(false)
    expect(stage.skips).toBeNull()
    play(next, 1, undefined, 32)
    const given = delay.last()
    expect(sameBits(given.subarray(given.length - BLOCK), sineBlock(32))).toBe(true)
  })

  it('a node woken from dormancy takes its wired parameters from their sources\' frame 0, not from the value it held when it stopped: as the render without walks, bit for bit', () => {
    // A control `k` (shown on a display, so it runs on) bound to a gain's `gain` and, through an Add `m` (no switch) into a second
    // gain's cv, both gains read only by `g`. While `g` is off (the gains and `m` dormant) the control moves from 0.2 to 0.9.
    const patch = graphOf(
      [
        { id: 'in', type: 'trackIn' },
        { id: 'k', type: 'control', params: { value: 0.2 } },
        { id: 'show', type: 'display' },
        { id: 'a', type: 'gain' },
        { id: 'm', type: 'add' },
        { id: 'b', type: 'gain' },
        { id: 'g', type: 'gain' },
        { id: 'out', type: 'trackOut' },
      ],
      ['in.out>a.in', 'k.out>a.param:gain', 'k.out>show.in', 'k.out>m.param:b', 'in.out>b.in', 'm.out>b.cv', 'a.out>g.in', 'b.out>g.in', 'g.out>out.in'],
    )
    const renders = (['walk', 'static'] as const).map((dormancy) => {
      const fx = new FxGraph(compileGraphPlan(patch, { sampleRate: RATE, dormancy }, 1, 2), RATE, SAMPLES, 120, createNonFiniteCount())
      const stage = stageOf(fx)
      const states: string[] = []
      const out = play(fx, 80, (b) => {
        if (b === 10) fx.setParam('g', ACTIVE_PARAM, 0)
        if (b === 30) fx.setParam('k', 'value', 0.9)
        if (b === 45) states.push(stateOf(stage, 'a'), stateOf(stage, 'm'), stateOf(stage, 'b'), stateOf(stage, 'k'))
        if (b === 50) fx.setParam('g', ACTIVE_PARAM, 1)
      })
      return { out, states }
    })
    const [walk, plain] = renders as [(typeof renders)[number], (typeof renders)[number]]
    expect(walk.states).toEqual(['dormant', 'dormant', 'dormant', 'running'])
    expect(sameBits(walk.out, plain.out)).toBe(true)
    // And it is heard: the gains at 0.9 after the wake, not at 0.2.
    expect(Math.max(...walk.out.subarray(60 * BLOCK).map(Math.abs))).toBeGreaterThan(0.15)
  })

  describe('a voice that starts from silence (rule 4 at a voice\'s start)', () => {
    /** A voice: a free-running sine into a filter `f` (it keeps its input) into a gain `g`, an amp under an envelope, the output. */
    const voiced = (voices = 2): Instrument =>
      new Instrument(
        compileInstrumentPlan(
          noteGraphFrom(
            [
              { id: 'note', type: 'note' },
              { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
              { id: 'f', type: 'filter', params: { cutoff: 2000 } },
              { id: 'g', type: 'gain' },
              { id: 'env', type: 'envelope', params: { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 } },
              { id: 'amp', type: 'gain' },
              { id: 'out', type: 'output' },
            ],
            ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
          ),
          { sampleRate: RATE },
        ),
        RATE,
        voices,
        SAMPLES,
        120,
        undefined,
        createNonFiniteCount(),
      )
    const untilIdle = (instrument: Instrument): void => {
      for (let b = 0; b < 2000 && instrument.activeVoiceCount > 0; b++) instrument.render(BLOCK)
    }
    /** What node `id` of the copy made in the block just rendered. */
    const made = (copy: RunningStage, id: string): Float32Array => (nodeOf(copy, id).ios[0]!.outputs[0]![0] as Float32Array).slice(0, BLOCK)

    it('a node that was dormant in the last block its voice rendered is reset at the start, and takes its input unfaded from the note\'s first frame: a first block has no fade', () => {
      // The oscillator has no tail: it is not reset and runs on from its old phase, so its first frame is anywhere on the sine, and
      // enters the empty filter as a step. That tick is a stated limit (−5.0 dBFS at the filter's input here; the review's comb gives
      // −9.5 at the output): a node switched by its own `active` has the same one at HEAD.
      const instrument = voiced()
      const copy = instrument.running().copies[0]?.[0] as RunningStage
      const filter = givenTo(nodeOf(copy, 'f'))
      instrument.noteOn(33, 0.8)
      renderOf(instrument, 10)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 20)
      expect(stateOf(copy, 'f')).toBe('dormant')
      instrument.noteOff(33)
      untilIdle(instrument)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      renderOf(instrument, 4)
      instrument.noteOn(33, 0.8)
      const blocks: Float32Array[] = []
      for (let b = 0; b < 3; b++) {
        instrument.render(BLOCK)
        blocks.push(made(copy, 'osc'))
      }
      expect(filter.resets()).toBe(1)
      const given = filter.last()
      expect(given.length).toBe(3 * BLOCK)
      expect(Math.abs((blocks[0] as Float32Array)[0] as number)).toBeGreaterThan(1e-3)
      expect(sameBits(given, Float32Array.of(...(blocks[0] as Float32Array), ...(blocks[1] as Float32Array), ...(blocks[2] as Float32Array)))).toBe(true)
      // The tick's figure, as it is.
      expect(filter.click()).toBeGreaterThan(TICK - 0.5)
      expect(filter.click()).toBeLessThan(TICK + 0.5)
      // Nothing is left for the blocks after the first: no byte set, no fade in flight.
      expect(copy.skips).toBeNull()
    })

    it('nothing of a wake fade is left on the node by the start: an install five blocks into the note finds none to go on with', () => {
      let instrument = voiced()
      const copy = (): RunningStage => instrument.running().copies[0]?.[0] as RunningStage
      const filter = givenTo(nodeOf(copy(), 'f'))
      instrument.noteOn(33, 0.8)
      renderOf(instrument, 10)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 20)
      instrument.noteOff(33)
      untilIdle(instrument)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      renderOf(instrument, 4)
      instrument.noteOn(33, 0.8)
      const blocks: number[] = []
      for (let b = 0; b < 10; b++) {
        if (b === 5) {
          // A switch set since its copy's last full read: the install reads every switch of the copy, and their wake fades.
          instrument.setParam('g', ACTIVE_PARAM, 1)
          const plan = instrument.plan
          const build = instrumentBuild(plan, RATE, 2, SAMPLES, undefined, instrument.running()).finish()
          const next = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount(), undefined, build)
          next.adopt(instrument, build)
          instrument = next
        }
        instrument.render(BLOCK)
        blocks.push(...made(copy(), 'osc'))
      }
      expect(sameBits(filter.last(), Float32Array.from(blocks))).toBe(true)
    })

    it('where the sources start alike the note is a new voice\'s, bit for bit: an envelope into a filter or a comb that was dormant at the voice\'s last note', () => {
      // The envelope is the source: it starts from 0 at every note, as in a new voice. `x`'s reader `g` is off through the second
      // note, so `x` is dormant when it ends; the third note is rendered, and compared with a new instrument's first. (The review's
      // other kinds, an EQ, a delay, a reverb, sit in the shared stage, which does not start with a voice.)
      const kinds: Array<[string, Record<string, number>]> = [
        ['filter', { cutoff: 2000, resonance: 2 }],
        ['filter', { cutoff: 300, resonance: 15 }],
        ['comb', { feedback: 0.7, damping: 0.2 }],
        ['comb', { feedback: 0.95, damping: 0 }],
      ]
      for (const [type, params] of kinds) {
        const plucked = (): Instrument =>
          new Instrument(
            compileInstrumentPlan(
              noteGraphFrom(
                [{ id: 'note', type: 'note' }, { id: 'env', type: 'envelope', params: { attack: 0, decay: 0.08, sustain: 0.3, release: 0.05 } }, { id: 'x', type, params }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
                ['note.gate>env.gate', 'env.out>x.in', 'x.out>g.in', 'g.out>out.in'],
              ),
              { sampleRate: RATE },
            ),
            RATE,
            1,
            SAMPLES,
            120,
            undefined,
            createNonFiniteCount(),
          )
        const note = (instrument: Instrument): Float32Array => {
          instrument.noteOn(57, 0.8)
          const out = renderOf(instrument, 47)
          instrument.noteOff(57)
          return Float32Array.of(...out, ...renderOf(instrument, 30))
        }
        const label = `${type} ${JSON.stringify(params)}`
        const instrument = plucked()
        const copy = instrument.running().copies[0]?.[0] as RunningStage
        expect(nodeOf(copy, 'x'), label).toBeDefined()
        const x = spyOn(nodeOf(copy, 'x'))
        note(instrument)
        untilIdle(instrument)
        instrument.setParam('g', ACTIVE_PARAM, 0)
        note(instrument)
        expect(stateOf(copy, 'x'), label).toBe('dormant')
        untilIdle(instrument)
        instrument.setParam('g', ACTIVE_PARAM, 1)
        const resets = x.resets()
        const reused = note(instrument)
        expect(x.resets(), label).toBeGreaterThan(resets)
        const fresh = note(plucked())
        expect(reused.some((value) => value !== 0), label).toBe(true)
        expect(sameBits(reused, fresh), label).toBe(true)
      }
    })

    it('the review\'s envelope-first patch (an oscillator through its envelope into the node): the reused voice\'s attack is the new voice\'s but for the oscillator\'s phase, not a softened one', () => {
      // The first 2 ms of the note, as the review measured them: the comb read 0.0 dBFS new and −9.4 reused under the fade, the resonant
      // filter +3.8 and −28.2. Unfaded, the comb is the new voice's within a decibel; the filter's first peak moves with the sine's phase.
      const cells: Array<[string, Record<string, number>, number]> = [
        ['comb', { feedback: 0.7, damping: 0.2 }, 1],
        ['filter', { cutoff: 300, resonance: 15 }, 9],
      ]
      for (const [type, params, within] of cells) {
        const enveloped = (): Instrument =>
          new Instrument(
            compileInstrumentPlan(
              noteGraphFrom(
                [
                  { id: 'note', type: 'note' },
                  { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
                  { id: 'env', type: 'envelope', params: { attack: 0, decay: 0.08, sustain: 0.3, release: 0.05 } },
                  { id: 'amp', type: 'gain' },
                  { id: 'x', type, params },
                  { id: 'g', type: 'gain' },
                  { id: 'out', type: 'output' },
                ],
                ['note.pitch>osc.param:pitch', 'osc.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>x.in', 'x.out>g.in', 'g.out>out.in'],
              ),
              { sampleRate: RATE },
            ),
            RATE,
            1,
            SAMPLES,
            120,
            undefined,
            createNonFiniteCount(),
          )
        /** The note's first 2 ms: their peak in dBFS. */
        const attack = (instrument: Instrument, off: boolean): number => {
          instrument.setParam('g', ACTIVE_PARAM, off ? 0 : 1)
          instrument.noteOn(57, 0.8)
          const out = renderOf(instrument, 47)
          instrument.noteOff(57)
          untilIdle(instrument)
          return dbfs(out.subarray(0, 96).reduce((peak, value) => Math.max(peak, Math.abs(value)), 0))
        }
        const instrument = enveloped()
        const amp = givenTo(nodeOf(instrument.running().copies[0]?.[0] as RunningStage, 'x'))
        attack(instrument, false)
        attack(instrument, true)
        const resets = amp.resets()
        const reused = attack(instrument, false)
        expect(amp.resets(), type).toBe(resets + 1)
        const fresh = attack(enveloped(), false)
        expect(Math.abs(reused - fresh), `${type}: ${reused.toFixed(1)} reused, ${fresh.toFixed(1)} new`).toBeLessThan(within)
      }
    })

    it('a stolen voice\'s dormant node still counts when its copy next starts a note: reset with the voice, its input unfaded from the first frame', () => {
      // One voice, and the spare copy a steal starts the next note in while the stolen one fades out.
      const instrument = voiced(1)
      const copies = instrument.running().copies.map((stages) => stages[0] as RunningStage)
      const filters = copies.map((copy) => givenTo(nodeOf(copy, 'f')))
      const slotOf = (pitch: number): number => instrument.voiceNotes().find((note) => note.pitch === pitch)!.slot
      instrument.noteOn(33, 0.8)
      renderOf(instrument, 10)
      const first = slotOf(33)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 20)
      expect(stateOf(copies[first]!, 'f')).toBe('dormant')
      // Stolen with its filter dormant; the copy is reset when its fade is out, and renders nothing more.
      instrument.noteOn(45, 0.8)
      for (let b = 0; b < 200 && instrument.voiceNotes().length > 1; b++) instrument.render(BLOCK)
      expect(slotOf(45)).not.toBe(first)
      instrument.setParam('g', ACTIVE_PARAM, 1)
      renderOf(instrument, 4)
      // The next steal starts its note in the first copy: the filter, dormant when the copy last rendered, runs from the first block.
      instrument.noteOn(52, 0.8)
      expect(slotOf(52)).toBe(first)
      const calls = filters[first]!.calls()
      const blocks: Float32Array[] = []
      for (let b = 0; b < 3; b++) {
        instrument.render(BLOCK)
        blocks.push(made(copies[first]!, 'osc'))
      }
      expect(filters[first]!.calls()).toBe(calls + 3)
      const given = filters[first]!.last()
      expect(given.length).toBe(3 * BLOCK)
      expect(Math.abs((blocks[0] as Float32Array)[40] as number)).toBeGreaterThan(1e-3)
      expect(sameBits(given, Float32Array.of(...(blocks[0] as Float32Array), ...(blocks[1] as Float32Array), ...(blocks[2] as Float32Array)))).toBe(true)
    })

    it('a node that ran to its last note\'s end takes no fade, nor does a voice that never played', () => {
      const instrument = voiced()
      const copies = instrument.running().copies
      const filters = copies.map((stages) => givenTo(nodeOf(stages[0] as RunningStage, 'f')))
      instrument.noteOn(33, 0.8)
      renderOf(instrument, 10)
      const first = filters.findIndex((filter) => filter.calls() > 0)
      instrument.noteOff(33)
      untilIdle(instrument)
      // The same voice again (it ran to the end), and another, which never played.
      for (const pitch of [33, 40]) instrument.noteOn(pitch, 0.8)
      const before = filters.map((filter) => filter.calls())
      instrument.render(BLOCK)
      const slots = filters.flatMap((filter, slot) => (filter.calls() > (before[slot] as number) ? [slot] : []))
      expect(slots.length).toBe(2)
      expect(slots).toContain(first)
      for (const slot of slots) {
        const given = (filters[slot] as Given).last()
        expect(sameBits(given.subarray(given.length - BLOCK), made(copies[slot]![0] as RunningStage, 'osc')), `voice ${slot}`).toBe(true)
        expect((filters[slot] as Given).resets(), `voice ${slot}`).toBe(0)
      }
    })

    it('a key struck again while its voice sounds is no start from silence: what was dormant stays so until its reader is back, and wakes then with the ordinary fade', () => {
      const instrument = new Instrument(
        compileInstrumentPlan(
          noteGraphFrom(
            [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 0 } }, { id: 'f', type: 'filter', params: { cutoff: 2000 } }, { id: 'g', type: 'gain' }, { id: 'dry', type: 'gain', params: { gain: 0.2 } }, { id: 'out', type: 'output' }],
            ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>g.in', 'g.out>out.in', 'osc.out>dry.in', 'dry.out>out.in'],
          ),
          { sampleRate: RATE },
        ),
        RATE,
        1,
        SAMPLES,
        120,
        undefined,
        createNonFiniteCount(),
      )
      instrument.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds' } })
      const copy = instrument.running().copies[0]?.[0] as RunningStage
      const filter = givenTo(nodeOf(copy, 'f'))
      instrument.noteOn(33, 0.8)
      renderOf(instrument, 10)
      instrument.setParam('g', ACTIVE_PARAM, 0)
      renderOf(instrument, 10)
      expect(stateOf(copy, 'f')).toBe('dormant')
      const ran = filter.calls()
      const oscillator = spyOn(nodeOf(copy, 'osc'))
      instrument.noteOn(40, 0.8)
      renderOf(instrument, 6)
      // The same copy went on (one voice, sounding: its oscillator ran every block); the filter did not run, and was not reset.
      expect(oscillator.calls()).toBe(6)
      expect(filter.calls()).toBe(ran)
      expect(filter.resets()).toBe(0)
      expect(stateOf(copy, 'f')).toBe('dormant')
      instrument.setParam('g', ACTIVE_PARAM, 1)
      renderOf(instrument, 4)
      expect(filter.resets()).toBe(1)
      expect(filter.calls()).toBe(ran + 3)
      // From the second block: the sine's own onset at the voice's start (from 0, a corner of −42.9 dBFS two frames into what the
      // filter takes, since the oscillator runs two frames late from I5 step 5) is not the wake's.
      expect(filter.click(BLOCK)).toBeLessThan(-60)
    })
  })
})

describe('the shipped content', () => {
  it('walks nothing at a note-on: a plan with nothing switched off and no node unheard', () => {
    const patch = graphOf(
      [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'env', type: 'envelope' }, { id: 'amp', type: 'gain' }, { id: 'd', type: 'delay' }, { id: 'out', type: 'output' }],
      ['note.pitch>osc.param:pitch', 'note.gate>env.gate', 'osc.out>amp.in', 'env.out>amp.cv', 'amp.out>d.in', 'd.out>out.in'],
    )
    const instrument = instrumentOf(patch, 4)
    const before = dormancyWalks()
    for (let n = 0; n < 8; n++) {
      instrument.noteOn(48 + n, 0.7)
      renderOf(instrument, 3)
      instrument.noteOff(48 + n)
    }
    renderOf(instrument, 50)
    expect(dormancyWalks() - before).toBe(0)
  })
})
