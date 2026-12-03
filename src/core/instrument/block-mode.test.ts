import { afterEach, describe, expect, it, vi } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import { MAX_BLOCK_FRAMES, type NodeDefinition, createRng } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { instantiateStage, runStage, stageContext } from './executor'
import { type PlanNode, compileGraphPlan, compileInstrumentPlan, setBlockModeDefault } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { createNonFiniteCount } from './sanitize'
import { bufferKey } from './stages'

/*
 * Block mode in the plan and the executor (ADR-0005 "Rates are decided by the executor, not by the wire", ADR-0004 "Rates and
 * smoothing" rule 6, the plan's "Block mode"): which nodes the plan puts in block mode, and that a graph renders the same with it
 * on and off, every frame of its output and every block-mode node's frame against the full render's last, over 2000 blocks of
 * 128, 100, 7 and mixed lengths, with parameters moving at block edges in every way they can (a source that moves, a set's ramp,
 * a curve, a press, a reseed), voices starting, and the cases where the executor renders a block-mode node's whole block (a
 * first block, a parameter moving under a node with no wired input). The node's own side is `dsp/nodes/block-mode.test.ts`.
 */

const RATE = 48000
const BLOCKS = 2000

/**
 * A shared node (an effect, run once on the voices' sum) with a structural parameter, which no registered type has today, and a
 * latched one: it passes its input through. A voice signal wired into either would cross into the shared stage, if it were read.
 */
const structuralProbe: NodeDefinition = {
  type: 'structuralProbe',
  label: 'Structural probe',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [
    { id: 'size', label: 'Size', min: 1, max: 16, default: 4, structural: true },
    { id: 'press', label: 'Press', min: 0, max: 1, default: 0, step: 1, latch: 'rise', smoothMs: 0 },
  ],
  shared: true,
  channels: 'mono',
  create: () => ({ reset: () => {}, process: (ctx, io) => io.outputs[0]?.[0]?.set((io.inputs[0]?.[0] ?? new Float32Array(ctx.frames)).subarray(0, ctx.frames)) }),
}

vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => (type === 'structuralProbe' ? structuralProbe : original.findNodeDefinition(type)),
    requireNodeDefinition: (type: string) => (type === 'structuralProbe' ? structuralProbe : original.requireNodeDefinition(type)),
  }
})

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
let wires = 0
const wire = (from: string, to: string, depth?: number): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', ...toPort] = to.split('.')
  return { id: `w${wires++}`, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort.join('.') }, ...(depth === undefined ? {} : { role: 'route' as const, depth }) }
}
const patchOf = (nodes: readonly PatchNode[], connections: readonly PatchConnection[]): Patch => ({ nodes: [...nodes], connections: [...connections] })

/** The ids of the nodes a graph's plan puts in block mode. */
const inBlockMode = (nodes: readonly PlanNode[]): string[] => nodes.filter((entry) => entry.blockMode).map((entry) => entry.id).sort()
const graphBlockMode = (patch: Patch, blockMode?: boolean): string[] => inBlockMode(compileGraphPlan(patch, { sampleRate: RATE, ...(blockMode === undefined ? {} : { blockMode }) }).stage.nodes)

afterEach(() => setBlockModeDefault(true))

describe('the plan', () => {
  const chain = (extra: readonly PatchNode[], connections: readonly PatchConnection[]) =>
    patchOf([node('in', 'trackIn'), node('f', 'filter'), node('p', 'pan'), node('g', 'gain'), node('out', 'trackOut'), ...extra], [wire('in.out', 'f.in'), wire('f.out', 'p.in'), wire('p.out', 'g.in'), wire('g.out', 'out.in'), ...connections])

  it('puts a modulator, a control and the math on them in block mode when only block-rate parameters read them', () => {
    const patch = chain(
      [node('l', 'lfo'), node('k', 'control'), node('m', 'multiply'), node('r', 'random'), node('e', 'envelope')],
      [wire('l.out', 'm.a'), wire('k.out', 'm.param:b'), wire('m.out', 'p.param:pan'), wire('r.out', 'f.param:resonance', 0.2), wire('e.out', 'f.param:mode')],
    )
    expect(graphBlockMode(patch)).toEqual(['e', 'k', 'l', 'm', 'r'])
  })

  it('one audio-rate reader anywhere makes a node full rate, and the nodes that feed its inputs; a parameter of a node at full rate is still a block-rate reader', () => {
    const patch = chain(
      [node('l', 'lfo'), node('k', 'control'), node('m', 'multiply'), node('l2', 'lfo')],
      [wire('l.out', 'm.a'), wire('k.out', 'm.param:b'), wire('m.out', 'p.param:pan'), wire('m.out', 'f.param:cutoff', 0.1), wire('l2.out', 'p.param:pan'), wire('l2.uni', 'g.param:gain')],
    )
    // `m` feeds the cutoff, `l` feeds `m`'s input; `k` is read by `m`'s operand table, which takes its last frame, at either rate.
    expect(graphBlockMode(patch)).toEqual(['k'])
  })

  it('a wire into its own gate or trigger makes a node full rate, and so does a reader at full rate: a sink, an audio input, a rule that keeps state', () => {
    const patch = chain(
      [node('k', 'control'), node('l', 'lfo'), node('r', 'random'), node('l2', 'lfo'), node('l3', 'lfo'), node('s', 'smooth'), node('l4', 'lfo')],
      [
        wire('k.out', 'l.gate'), wire('l.out', 'p.param:pan'), // a gate wired: the LFO at full rate, the knob reading into it too
        wire('l2.out', 'r.roll'), wire('r.out', 'f.param:resonance'), // a trigger wired
        wire('l3.out', 'g.cv'), // the gain's audio input (its VCA)
        wire('l4.out', 's.in'), wire('s.out', 'p.param:pan'), // a Smooth after the LFO: the plan's decision 6
      ],
    )
    expect(graphBlockMode(patch)).toEqual([])
  })

  it('a wire nothing reads counts for nothing: a route into a parameter that takes bindings only, or a port the node does not have', () => {
    const patch = chain([node('l', 'lfo'), node('m', 'multiply'), node('l2', 'lfo')], [wire('l.out', 'm.param:b', 0.5), wire('l2.out', 'g.nope')])
    expect(graphBlockMode(patch)).toEqual(['l', 'l2', 'm'])
  })

  it('a wire into a latched or a structural parameter counts for nothing: neither has a table, so a voice LFO wired into one of a shared node crosses nothing', () => {
    const patch = patchOf(
      [node('n', 'note'), node('o', 'oscillator'), node('sp', 'structuralProbe'), node('out', 'output'), node('l', 'lfo'), node('l2', 'lfo'), node('sw', 'switch'), node('l3', 'lfo')],
      [
        wire('n.pitch', 'o.param:pitch'), wire('o.out', 'sp.in'), wire('sp.out', 'out.in'),
        wire('l.out', 'sp.param:size'), // structural
        wire('l2.out', 'sp.param:press'), // latched ('rise')
        wire('l3.out', 'sw.param:on'), // latched, on a registered node
      ],
    )
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    expect(plan.shared.nodes.map((entry) => entry.id)).toContain('sp')
    expect(plan.shared.nodes.find((entry) => entry.id === 'sp')?.tables).toEqual([])
    expect(inBlockMode([...plan.global.nodes, ...plan.voice.nodes, ...plan.shared.nodes])).toEqual(['l', 'l2', 'l3', 'sw'])
    // A parameter of the shared node that has a table does cross: the same LFO into the shared delay's mix is at full rate.
    const read = patchOf([...patch.nodes, node('d', 'delay')], [...patch.connections, wire('sp.out', 'd.in'), wire('d.out', 'out.in'), wire('l.out', 'd.param:mix')])
    expect(inBlockMode([...compileInstrumentPlan(read, { sampleRate: RATE }).voice.nodes])).toEqual(['l2', 'l3', 'sw'])
  })

  it('across an instrument’s stages: a global control read by a voice is in block mode; a voice output read across into the shared stage is not', () => {
    const patch = patchOf(
      [node('n', 'note'), node('o', 'oscillator'), node('f', 'filter'), node('f2', 'filter'), node('out', 'output'), node('k', 'control'), node('l', 'lfo'), node('l2', 'lfo')],
      [
        wire('n.pitch', 'o.param:pitch'), wire('o.out', 'f.in'), wire('f.out', 'f2.in'), wire('f2.out', 'out.in'), wire('k.out', 'f.param:resonance'),
        wire('l.out', 'f.param:keyTrack', 0.3), wire('l2.out', 'f2.param:resonance', 0.2), // voice LFOs into voice parameters
      ],
    )
    const plan = compileInstrumentPlan(patch, { sampleRate: RATE })
    expect(plan.global.nodes.map((entry) => entry.id)).toEqual(['k'])
    expect(inBlockMode([...plan.global.nodes, ...plan.voice.nodes, ...plan.shared.nodes])).toEqual(['k', 'l', 'l2'])
    // A delay is a shared node: `l`'s output read by its mix crosses the voice→shared boundary.
    const shared = patchOf([...patch.nodes, node('d', 'delay')], [...patch.connections, wire('f2.out', 'd.in'), wire('d.out', 'out.in'), wire('l.uni', 'd.param:mix')])
    const crossing = compileInstrumentPlan(shared, { sampleRate: RATE })
    expect(crossing.shared.nodes.map((entry) => entry.id)).toContain('d')
    expect(inBlockMode([...crossing.global.nodes, ...crossing.voice.nodes, ...crossing.shared.nodes])).toEqual(['k', 'l2'])
  })

  it('PlanSettings.blockMode false, or the default turned off, puts nothing in block mode', () => {
    const patch = chain([node('l', 'lfo')], [wire('l.out', 'p.param:pan')])
    expect(graphBlockMode(patch)).toEqual(['l'])
    expect(graphBlockMode(patch, false)).toEqual([])
    setBlockModeDefault(false)
    expect(graphBlockMode(patch)).toEqual([])
    expect(graphBlockMode(patch, true)).toEqual(['l'])
  })
})

/**
 * An insert graph where every kind of block-mode node feeds block-rate parameters, in each way the executor treats it:
 * - `l2` (an LFO) routes into `l1`'s rate, which therefore ramps every block: `l1` has no wired input, so it renders the whole block;
 * - `n` (Perlin) into `m`'s input, `k1` bound to `m`'s other operand and set now and then (its ramp, then the operand's): `m` has a
 *   wired input, so it takes the moving operand at its last frame;
 * - `k2` under a curve now and then; `sw` pressed; `sel` set; `r` reseeded; `e` an envelope with no gate; `xy` both axes;
 * - `c`, a rule with no input whose operand `l3` moves every block (the whole block); `a`, a rule with an input from `l3` and a
 *   curve now and then on its other operand (the curve's last frame);
 * - `mx` reads two modulators summed into one input; `m2` reads `g2`, an envelope at full rate (its gate is wired);
 * - `l4` into the filter's cutoff: audio rate, full rate.
 */
const busyGraph = (): Patch =>
  patchOf(
    [
      node('in', 'trackIn'), node('f', 'filter'), node('d', 'delay'), node('p', 'pan'), node('w', 'width'), node('out', 'trackOut'),
      node('l1', 'lfo', { rate: 3 }), node('l2', 'lfo', { rate: 0.7, shape: 1 }), node('n', 'perlin', { rate: 2 }), node('m', 'multiply'),
      node('k1', 'control', { value: 0.4 }), node('k2', 'control', { value: 0.5, min: 0.5, max: 4 }), node('sw', 'switch', { mode: 2, offValue: 0.2, onValue: 0.6, pulse: 0.004 }),
      node('sel', 'selector', { count: 3 }), node('r', 'random'), node('e', 'envelope'), node('xy', 'xyPad'), node('c', 'constant'), node('l3', 'lfo', { rate: 5, shape: 2 }),
      node('a', 'add'), node('mx', 'max'), node('l4', 'lfo', { rate: 0.3 }), node('g2', 'envelope', { attack: 0.02, release: 0.05 }), node('m2', 'multiply'),
    ],
    [
      wire('in.out', 'f.in'), wire('f.out', 'd.in'), wire('d.out', 'p.in'), wire('p.out', 'w.in'), wire('w.out', 'out.in'),
      wire('l1.out', 'p.param:pan'), wire('l2.out', 'l1.param:rate', 0.3),
      wire('n.out', 'm.a'), wire('k1.out', 'm.param:b'), wire('m.out', 'd.param:mix'),
      wire('k2.out', 'f.param:resonance'), wire('sw.out', 'd.param:feedback'), wire('sel.out', 'f.param:mode'), wire('r.out', 'f.param:keyTrack'),
      wire('e.out', 'w.param:width', 0.2), wire('xy.out', 'f.param:gain'), wire('xy.y', 'd.param:time'),
      wire('l3.out', 'c.param:value'), wire('c.out', 'p.param:pan'), wire('l3.uni', 'a.a'), wire('a.out', 'w.param:width'),
      wire('l2.out', 'mx.a'), wire('n.uni', 'mx.a'), wire('mx.out', 'd.param:time', 0.1),
      wire('l4.out', 'f.param:cutoff', 0.2), wire('l4.out', 'g2.gate'), wire('g2.out', 'm2.a'), wire('m2.out', 'f.param:gain'),
    ],
  )

const BUSY_IN_BLOCK_MODE = ['a', 'c', 'e', 'k1', 'k2', 'l1', 'l2', 'l3', 'm', 'm2', 'mx', 'n', 'r', 'sel', 'sw', 'xy']

/** An insert graph's plan, run by hand, so every node's output can be read: `block(frames)` runs one block. */
const running = (patch: Patch, blockMode: boolean) => {
  // `off`: its outputs are read from outside the plan, the ones no wire reads too.
  const plan = compileGraphPlan(patch, { sampleRate: RATE, blockMode, dormancy: 'off' })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const context = stageContext(RATE, new SampleBank())
  const stage = instantiateStage(plan.stage, plan.buffers, pool, context)
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  const view = (key: string) => pool.channel(plan.buffers[plan.outputs.get(key)!] as PlanBuffer, 0)
  const signal = new Float32Array(MAX_BLOCK_FRAMES)
  context.input = [signal]
  return { plan, stage, automation, view, signal }
}

/** The lengths a run's blocks take, in turn. */
const LENGTHS: ReadonlyArray<readonly [string, readonly number[]]> = [
  ['128', [128]],
  ['100', [100]],
  ['7', [7]],
  ['mixed', [128, 100, 7, 1, 64, 33, 128, 2, 127, 3]],
]

describe('an insert graph renders the same with block mode on and off', () => {
  it('puts the nodes it should in block mode', () => {
    expect(graphBlockMode(busyGraph())).toEqual(BUSY_IN_BLOCK_MODE)
  })

  for (const [name, lengths] of LENGTHS) {
    it(`every frame of its output, and every block-mode node’s frame against the full render’s last, ${BLOCKS} blocks of ${name} frames`, () => {
      const patch = busyGraph()
      const on = running(patch, true)
      const off = running(patch, false)
      const blockNodes = on.plan.stage.nodes.filter((entry) => entry.blockMode)
      const outputs = blockNodes.flatMap((entry) => (entry.type === 'xyPad' ? ['out', 'y'] : entry.type === 'lfo' || entry.type === 'perlin' ? ['out', 'uni'] : ['out']).map((port) => bufferKey(entry.id, port)))
      const onViews = outputs.map(on.view)
      const offViews = outputs.map(off.view)
      const onOut = [on.view(bufferKey('w', 'out'))]
      const offOut = [off.view(bufferKey('w', 'out'))]
      // How often each node rendered one frame: its frame 1 still holds what was put there before the block.
      const oneFrame = new Map(blockNodes.map((entry) => [entry.id, 0]))
      const draw = createRng(0xb10c).next
      const curve = new Float64Array(MAX_BLOCK_FRAMES)
      let largest = 0
      let largestNode = 0
      for (let b = 0; b < BLOCKS; b++) {
        const frames = lengths[b % lengths.length] as number
        for (let i = 0; i < frames; i++) on.signal[i] = off.signal[i] = Math.sin(i * 0.05 + b) * 0.5
        for (const graph of [on, off]) graph.automation.clear()
        // Parameters moving at the block's edge, the same in both.
        const roll = draw()
        const sets: Array<readonly [string, string, number]> = []
        if (roll < 0.05) sets.push(['k1', 'value', draw()])
        else if (roll < 0.08) sets.push(['sw', 'on', 1], ['sw', 'on', 0])
        else if (roll < 0.1) sets.push(['sel', 'index', Math.floor(draw() * 3)])
        else if (roll < 0.11) sets.push(['r', 'seed', Math.floor(draw() * 9)])
        else if (roll < 0.14) sets.push(['xy', 'x', draw()], ['xy', 'y', draw()])
        else if (roll < 0.16) sets.push(['l2', 'rate', 0.1 + draw() * 5])
        for (const [id, param, value] of sets) for (const graph of [on, off]) graph.automation.setParam(id, param, value)
        const curved = draw() < 0.2
        if (curved && frames > 1) {
          const from = 0.5 + draw() * 3
          const to = 0.5 + draw() * 3
          for (let i = 0; i < frames; i++) curve[i] = from + ((to - from) * i) / frames
          for (const graph of [on, off]) {
            graph.automation.set('k2', 'value', curve.subarray(0, frames))
            graph.automation.set('a', 'b', curve.subarray(0, frames))
          }
        }
        if (frames > 2) for (const view of onViews) view[1] = Number.NaN
        for (const graph of [on, off]) {
          graph.stage.context.frames = frames
          graph.automation.run(frames)
          runStage(graph.stage)
        }
        if (frames > 2) for (const entry of blockNodes) if (Number.isNaN(on.view(bufferKey(entry.id, 'out'))[1])) oneFrame.set(entry.id, oneFrame.get(entry.id)! + 1)
        for (let o = 0; o < onViews.length; o++) largestNode = Math.max(largestNode, Math.abs(onViews[o]![frames - 1]! - offViews[o]![frames - 1]!))
        for (let i = 0; i < frames; i++) largest = Math.max(largest, Math.abs(onOut[0]![i]! - offOut[0]![i]!))
      }
      expect(largestNode).toBeLessThanOrEqual(1e-6)
      expect(largest).toBeLessThanOrEqual(1e-6)
      // Block mode did run, and the whole block where it must: `l1` under its moving rate and `c` under its moving operand never
      // render one frame; the others mostly do (the first block and a moving parameter of a node with no input aside).
      if (name !== '7' || lengths.length > 1) {
        expect(oneFrame.get('l1')).toBe(0)
        expect(oneFrame.get('c')).toBe(0)
        for (const id of ['l2', 'l3', 'n', 'm', 'mx', 'm2', 'e', 'r', 'sel', 'a']) expect(oneFrame.get(id), id).toBeGreaterThan(BLOCKS / 2)
        for (const id of ['k1', 'k2', 'sw', 'xy']) expect(oneFrame.get(id), id).toBeGreaterThan(BLOCKS / 4)
      }
    })
  }
})

describe('an instrument renders the same with block mode on and off', () => {
  /**
   * Voices of an oscillator through a filter whose resonance a global knob and a voice LFO move, an LFO whose rate a global knob
   * sets, a Perlin through a multiply into the key tracking, and a global constant; a global switch's pulses set the envelope's
   * decay, and a global knob through a global multiply its sustain (a block-mode node with a wired input whose output moves
   * inside a block while its knob ramps, as the switch's does when a pulse ends: a voice starting then reads their frame 0).
   * Notes start, stop and steal at block edges.
   */
  const voicePatch = (): Patch =>
    patchOf(
      [
        node('n', 'note'), node('o', 'oscillator'), node('env', 'envelope', { attack: 0.003, release: 0.02 }), node('g', 'gain'), node('f', 'filter'), node('out', 'output'),
        node('k', 'control', { value: 2, min: 0.5, max: 8 }), node('kr', 'control', { value: 3, min: 0.1, max: 10 }), node('l', 'lfo'), node('pn', 'perlin', { rate: 4 }),
        node('m', 'multiply'), node('c', 'constant', { value: 0.5 }), node('sw', 'switch', { mode: 2, pulse: 0.003, offValue: 0.02, onValue: 0.3 }),
        node('k2', 'control', { value: 0.6 }), node('mk', 'multiply', { b: 1 }),
      ],
      [
        wire('n.pitch', 'o.param:pitch'), wire('n.gate', 'env.gate'), wire('o.out', 'g.in'), wire('env.out', 'g.cv'), wire('g.out', 'f.in'), wire('f.out', 'out.in'),
        wire('k.out', 'f.param:resonance'), wire('l.out', 'f.param:resonance', 0.1), wire('kr.out', 'l.param:rate'),
        wire('pn.uni', 'm.a'), wire('c.out', 'm.param:b'), wire('m.out', 'f.param:keyTrack'),
        wire('sw.out', 'env.param:decay'), wire('k2.out', 'mk.a'), wire('mk.out', 'env.param:sustain'),
      ],
    )

  it('plans its knobs, its LFO, its Perlin and its math in block mode', () => {
    const plan = compileInstrumentPlan(voicePatch(), { sampleRate: RATE })
    expect(inBlockMode([...plan.global.nodes, ...plan.voice.nodes, ...plan.shared.nodes])).toEqual(['c', 'k', 'k2', 'kr', 'l', 'm', 'mk', 'pn', 'sw'])
  })

  for (const [name, lengths] of LENGTHS) {
    it(`every frame of its output, ${BLOCKS} blocks of ${name} frames, notes starting at block edges`, () => {
      const make = (on: boolean) => {
        setBlockModeDefault(on)
        const instrument = instrumentFromPatch(voicePatch(), RATE, 3, new SampleBank(), undefined, undefined, createNonFiniteCount())
        setBlockModeDefault(true)
        return instrument
      }
      const on = make(true)
      const off = make(false)
      const draw = createRng(0x1e57).next
      let largest = 0
      let audible = 0
      for (let b = 0; b < BLOCKS; b++) {
        const frames = lengths[b % lengths.length] as number
        const roll = draw()
        for (const instrument of [on, off]) {
          if (roll < 0.06) instrument.noteOn(48 + (b % 24), 0.8)
          else if (roll < 0.1) instrument.noteOff(48 + ((b - 3) % 24))
          else if (roll < 0.13) instrument.setParam('k', 'value', 0.5 + (b % 7))
          else if (roll < 0.15) instrument.setParam('kr', 'value', 0.2 + (b % 9))
          else if (roll < 0.19) instrument.setParam('k2', 'value', 0.3 + (b % 7) * 0.1)
          else if (roll < 0.23) {
            instrument.setParam('sw', 'on', 1)
            instrument.setParam('sw', 'on', 0)
          }
        }
        const a = on.render(frames)[0]!
        const z = off.render(frames)[0]!
        for (let i = 0; i < frames; i++) {
          largest = Math.max(largest, Math.abs(a[i]! - z[i]!))
          audible = Math.max(audible, Math.abs(z[i]!))
        }
      }
      expect(audible).toBeGreaterThan(0.01)
      expect(largest).toBeLessThanOrEqual(1e-6)
    })
  }
})
