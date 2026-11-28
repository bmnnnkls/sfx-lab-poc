import { describe, expect, it, vi } from 'vitest'
import { type Layout, MAX_BLOCK_FRAMES, type NodeDefinition, type NodeSetup, type Rng, channelsOf, createRng, downmixInto, downmixMatrix } from '../dsp'
import type { Patch, PatchConnection, PatchNode } from '../patch'
import { SampleBank } from '../sample'
import { type RunningSum, instantiateStage, runStage, stageContext, sumFrames } from './executor'
import { type PlanNode, compileGraphPlan } from './plan'
import { heardPatch } from './fixtures/heard'
import { BufferPool, type PlanBuffer } from './pool'
import { bufferKey } from './stages'

/*
 * Channels per wire in the plan and the executor (ADR-0006 rules 2, 3 and 6; I3a step 2): a lifted node runs one instance per
 * channel at any N, each made with its `channel` and handed its channel's views, and equals N mono runs bit for bit; a wider
 * signal reaching a narrower input is the downmix table's (stereo into mono its average, a count above two its first
 * channels), and a mono one is heard in every channel. The four-channel and stereo sources are test definitions: no shipped
 * node makes four channels. A parameter socket reads a wider source's downmix too (I3a step 3), as a declared one-channel port does.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES
const BLOCKS = 120

/** Noise of its own per channel, so every channel of a source is a different signal. */
const noiseOf = (rngs: readonly Rng[], outputs: readonly Float32Array[], frames: number): void => {
  rngs.forEach((rng, channel) => {
    const out = outputs[channel] as Float32Array
    for (let i = 0; i < frames; i++) out[i] = (rng.next() * 2 - 1) * 0.5
  })
}
const seeds = (first: number, count: number): Rng[] => Array.from({ length: count }, (_, channel) => createRng(first + channel))

const source = (type: string, channels: number, first: number): NodeDefinition => ({
  type,
  label: type,
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels }],
  params: [],
  channels: 'layout',
  generator: true,
  create: () => {
    let rngs = seeds(first, channels)
    return { reset: () => void (rngs = seeds(first, channels)), process: (ctx, io) => noiseOf(rngs, io.outputs[0] as Float32Array[], ctx.frames) }
  },
})

/** Four channels of noise, channel k seeded 101 + k. */
const quadSource = source('quadSource', 4, 101)
/** Two channels of noise, seeded 201 and 202. */
const stereoSource = source('stereoSource', 2, 201)
/** One channel of `quadSource`: its structural `channel`. */
const channelSource: NodeDefinition = {
  type: 'channelSource',
  label: 'Channel source',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [{ id: 'channel', label: 'Channel', min: 0, max: 15, default: 0, step: 1, structural: true }],
  channels: 'mono',
  generator: true,
  create: (setup) => {
    const first = 101 + (setup.structural[0] as number)
    let rngs = seeds(first, 1)
    return { reset: () => void (rngs = seeds(first, 1)), process: (ctx, io) => noiseOf(rngs, io.outputs[0] as Float32Array[], ctx.frames) }
  },
}
/** A `mono` node that passes its input through. */
const monoCopy: NodeDefinition = {
  type: 'monoCopy',
  label: 'Mono copy',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  channels: 'mono',
  create: () => ({ reset: () => {}, process: (ctx, io) => (io.outputs[0]?.[0] as Float32Array).set((io.inputs[0]?.[0] ?? new Float32Array(FRAMES)).subarray(0, ctx.frames)) }),
}
/** Every setup a `channelProbe` was made with; each instance writes its `channel` into its output. */
const made: NodeSetup[] = []
const channelProbe: NodeDefinition = {
  type: 'channelProbe',
  label: 'Channel probe',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: [],
  channels: 'lift',
  create: (setup) => {
    made.push(setup)
    return { reset: () => {}, process: (ctx, io) => (io.outputs[0]?.[0] as Float32Array).fill(setup.channel, 0, ctx.frames) }
  },
}
// Hoisted with the mock: the registry is read while the modules load, before the definitions above exist.
const TEST_TYPES = vi.hoisted(() => new Map<string, NodeDefinition>())
for (const entry of [quadSource, stereoSource, channelSource, monoCopy, channelProbe]) TEST_TYPES.set(entry.type, entry)

vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return {
    ...original,
    findNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.findNodeDefinition(type),
    requireNodeDefinition: (type: string) => TEST_TYPES.get(type) ?? original.requireNodeDefinition(type),
  }
})

const node = (id: string, type: string, params: Record<string, number> = {}): PatchNode => ({ id, type, x: 0, y: 0, params })
let wires = 0
const wire = (from: string, to: string): PatchConnection => {
  const [fromNode = '', fromPort = ''] = from.split('.')
  const [toNode = '', toPort = ''] = to.split('.')
  return { id: `w${wires++}`, from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } }
}

/**
 * A graph's plan, instantiated: run a block, read any buffer's channel. Every output nothing reads goes to a sink (`heardPatch`): a node no
 * sink reads does not run (ADR-0008 rule 7).
 */
const running = (patch: Patch, blockMode?: boolean) => {
  const plan = compileGraphPlan(heardPatch(patch), { sampleRate: RATE, ...(blockMode === undefined ? {} : { blockMode }) })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  stage.context.frames = FRAMES
  const buffer = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
  const output = (id: string, channel = 0) => pool.channel(buffer(plan.outputs.get(bufferKey(id, 'out')) as number), channel)
  const planNode = (id: string): PlanNode => plan.stage.nodes.find((candidate) => candidate.id === id) as PlanNode
  /** What a node reads at an input port, channel by channel. */
  const input = (id: string, port = 0) => {
    const index = planNode(id).inputs[port] as number
    return Array.from({ length: buffer(index).channels }, (_, channel) => pool.channel(buffer(index), channel))
  }
  return { plan, run: () => runStage(stage), output, input, planNode, channels: (index: number) => buffer(index).channels, view: (index: number) => pool.channel(buffer(index), 0) }
}

/** A buffer's bits, so `-0` and `+0`, or two NaNs, are told apart. */
const bits = (view: Float32Array): number[] => Array.from(new Uint32Array(view.buffer, view.byteOffset, FRAMES))

describe('a lifted node at four channels', () => {
  const PARAMS = { f: { mode: 0, cutoff: 900, resonance: 3 }, d: { time: 0.004, feedback: 0.6, mix: 0.5 }, g: { gain: 0.7 } }
  // A mono noise into the filter beside the source (heard in every channel), and an LFO routed into the filter's cutoff (a socket:
  // one channel) and wired into the gain's one-channel `cv`, which every instance shares.
  const chain = (head: PatchNode): Patch => ({
    nodes: [head, node('n', 'noise', { seed: 9 }), node('l', 'lfo', { rate: 3 }), node('f', 'filter', PARAMS.f), node('d', 'delay', PARAMS.d), node('g', 'gain', PARAMS.g)],
    connections: [wire('s.out', 'f.in'), wire('n.out', 'f.in'), { ...wire('l.out', 'f.param:cutoff'), role: 'route', depth: 0.2 }, wire('f.out', 'd.in'), wire('d.out', 'g.in'), wire('l.out', 'g.cv')],
  })

  it('is lifted: the filter, the delay and the gain run four instances, each setup carrying its channel', () => {
    const { planNode, channels } = running(chain(node('s', 'quadSource')))
    for (const id of ['f', 'd', 'g']) {
      const lifted = planNode(id)
      expect([lifted.lifted, lifted.setups.map((setup) => setup.channel)], id).toEqual([true, [0, 1, 2, 3]])
      expect(lifted.setups.every((setup) => setup.channels === 1 && setup.layout === 'mono'), id).toBe(true)
      expect(lifted.outputs.map(channels), id).toEqual([4])
    }
    expect(planNode('f').inputs.map(channels)).toEqual([4])
    expect(planNode('g').inputs.map(channels)).toEqual([4, 1])
  })

  it('equals four mono runs bit for bit, channel k against a mono source of channel k', () => {
    const wide = running(chain(node('s', 'quadSource')))
    const mono = [0, 1, 2, 3].map((channel) => running(chain(node('s', 'channelSource', { channel }))))
    for (const run of mono) expect(run.planNode('g').lifted).toBe(false)
    let heard = 0
    for (let block = 0; block < BLOCKS; block++) {
      wide.run()
      mono.forEach((run, channel) => {
        run.run()
        expect(bits(wide.output('g', channel)), `block ${block}, channel ${channel}`).toEqual(bits(run.output('g')))
        heard = Math.max(heard, ...run.output('g').map(Math.abs))
      })
    }
    expect(heard).toBeGreaterThan(0.05)
    expect(bits(wide.output('g', 1))).not.toEqual(bits(wide.output('g', 0))) // four different signals
  })

  it('hands each instance its own channel and makes each with its setup', () => {
    made.length = 0
    const { run, output, planNode } = running({ nodes: [node('s', 'quadSource'), node('c', 'channelProbe')], connections: [wire('s.out', 'c.in')] })
    expect(made.map((setup) => setup.channel)).toEqual([0, 1, 2, 3])
    expect(made.map((setup) => setup)).toEqual(planNode('c').setups)
    run()
    expect([0, 1, 2, 3].map((channel) => output('c', channel)[FRAMES - 1])).toEqual([0, 1, 2, 3])
  })
})

describe('a wider signal into a narrower input, at the plan’s level', () => {
  it('a stereo output into a mono node is heard as 0.5 · (L + R), the downmix table’s, bit for bit', () => {
    const { plan, run, output, input, planNode } = running({ nodes: [node('s', 'stereoSource'), node('m', 'monoCopy')], connections: [wire('s.out', 'm.in')] })
    const sum = planNode('m').sums[0]
    expect(sum?.downmix?.map((matrix) => matrix && [matrix.inChannels, matrix.outChannels, matrix.average])).toEqual([[2, 1, true]])
    expect(plan.buffers[planNode('m').inputs[0] as number]?.channels).toBe(1)
    const table = new Float32Array(FRAMES)
    for (let block = 0; block < 4; block++) {
      run()
      const [left, right] = [output('s', 0), output('s', 1)]
      const average = Float32Array.from(left, (l, i) => (l + (right[i] as number)) * 0.5)
      downmixInto(downmixMatrix('stereo', 'mono'), [left, right], [table], FRAMES)
      expect(bits(input('m')[0] as Float32Array)).toEqual(bits(average))
      expect(bits(input('m')[0] as Float32Array)).toEqual(bits(table))
      expect(bits(output('m'))).toEqual(bits(average))
      expect(bits(average)).not.toEqual(bits(left)) // not the first channel, as before
    }
  })

  it('a four-channel output into a mono node is heard as its first channel (the discrete rule), and into a declared one-channel port', () => {
    const { run, output, input } = running({
      nodes: [node('s', 'quadSource'), node('m', 'monoCopy'), node('g', 'gain')],
      connections: [wire('s.out', 'm.in'), wire('s.out', 'g.cv')],
    })
    for (let block = 0; block < 4; block++) {
      run()
      expect(bits(input('m')[0] as Float32Array)).toEqual(bits(output('s', 0)))
      expect(bits(input('g', 1)[0] as Float32Array)).toEqual(bits(output('s', 0)))
    }
  })

  /** `downmixInto` into a buffer of its own: what a downmixed source adds to a sum. */
  const tableOf = (from: Layout, to: Layout, inputs: readonly Float32Array[]): Float32Array[] => {
    const outputs = Array.from({ length: channelsOf(to) }, () => new Float32Array(FRAMES))
    downmixInto(downmixMatrix(from, to), inputs, outputs, FRAMES)
    return outputs
  }
  /** A sum of a mono source and a downmixed one, as `downmixInto` into a scratch buffer and then added: `fround(fround(0 + m) + d)`. */
  const plus = (mono: Float32Array, downmixed: Float32Array): Float32Array =>
    Float32Array.from(mono, (m, i) => Math.fround(Math.fround(0 + m) + (downmixed[i] as number)))

  it('beside a mono source, a downmixed stereo source adds its float32 average: the same bits in either order', () => {
    const sumOf = (stereoFirst: boolean) => {
      const wires = [wire('s.out', 'm.in'), wire('n.out', 'm.in')]
      const graph = running({ nodes: [node('s', 'stereoSource'), node('n', 'noise', { seed: 4 }), node('m', 'monoCopy')], connections: stereoFirst ? wires : wires.reverse() })
      graph.run()
      return graph
    }
    const [stereoFirst, monoFirst] = [sumOf(true), sumOf(false)]
    const average = tableOf('stereo', 'mono', [stereoFirst.output('s', 0), stereoFirst.output('s', 1)])[0] as Float32Array
    const expected = plus(stereoFirst.output('n'), average)
    expect(bits(stereoFirst.input('m')[0] as Float32Array)).toEqual(bits(expected))
    expect(bits(monoFirst.input('m')[0] as Float32Array)).toEqual(bits(expected))
  })

  it('through a matrix with gains other than 1 (quad and 5.1 into stereo, which the plan can’t build yet), a downmixed source adds downmixInto’s float32 term in either order', () => {
    const rng = createRng(77)
    const noise = () => Float32Array.from({ length: FRAMES }, () => (rng.next() * 2 - 1) * 0.9)
    for (const from of ['quad', '5.1'] as const) {
      const matrix = downmixMatrix(from, 'stereo')
      expect([matrix.average, Array.from(matrix.tapGain).some((gain) => gain !== 1)]).toEqual([false, true])
      const mono = noise()
      const wide = Array.from({ length: channelsOf(from) }, noise)
      const term = tableOf(from, 'stereo', wide)
      const expected = term.map((channel) => plus(mono, channel))
      for (const monoFirst of [true, false]) {
        const targets = [new Float32Array(FRAMES), new Float32Array(FRAMES)]
        const sources = monoFirst ? [[mono, mono], wide] : [wide, [mono, mono]]
        const sum: RunningSum = { targets, sources, downmix: monoFirst ? [null, matrix] : [matrix, null], only: null }
        sumFrames(sum, 0, FRAMES)
        expect(targets.map(bits), `${from}, mono first ${monoFirst}`).toEqual(expected.map(bits))
      }
    }
  })

  it('a four-channel source through the taps (not the average) into a stereo and a mono input equals downmixInto, alone and after a mono source', () => {
    const wide: Layout = { discrete: 4 }
    for (const after of [false, true]) {
      const { run, output, input } = running({
        nodes: [node('n', 'noise', { seed: 6 }), node('s', 'quadSource'), node('m', 'monoCopy'), node('out', 'trackOut')],
        connections: [...(after ? [wire('n.out', 'm.in'), wire('n.out', 'out.in')] : []), wire('s.out', 'm.in'), wire('s.out', 'out.in')],
      })
      for (let block = 0; block < 3; block++) {
        run()
        const quad = [0, 1, 2, 3].map((channel) => output('s', channel))
        expect(downmixMatrix(wide, 'stereo').average || downmixMatrix(wide, 'mono').average).toBe(false)
        const [left, right] = tableOf(wide, 'stereo', quad) as [Float32Array, Float32Array]
        const mono = tableOf(wide, 'mono', quad)[0] as Float32Array
        const heard = (downmixed: Float32Array) => (after ? plus(output('n'), downmixed) : downmixed)
        expect(bits(input('m')[0] as Float32Array), `after ${after}`).toEqual(bits(heard(mono)))
        expect(bits(input('out')[0] as Float32Array), `after ${after}`).toEqual(bits(heard(left)))
        expect(bits(input('out')[1] as Float32Array), `after ${after}`).toEqual(bits(heard(right)))
      }
    }
  })

  it('a narrower source that is not mono reaches a wider input by the table: stereo into four channels is L, R, 0, 0', () => {
    const { run, output, input, planNode } = running({
      nodes: [node('t', 'stereoSource'), node('q', 'quadSource'), node('f', 'filter')],
      connections: [wire('t.out', 'f.in'), wire('q.out', 'f.in')],
    })
    expect([planNode('f').lifted, planNode('f').setups.length]).toEqual([true, 4])
    const matrix = planNode('f').sums[0]?.downmix?.[0]
    expect(matrix && Array.from(matrix.coefficients)).toEqual(Array.from(downmixMatrix('stereo', { discrete: 4 }).coefficients))
    run()
    const spread = tableOf('stereo', { discrete: 4 }, [output('t', 0), output('t', 1)])
    expect(bits(spread[0] as Float32Array)).toEqual(bits(output('t', 0))) // L
    expect(bits(spread[1] as Float32Array)).toEqual(bits(output('t', 1))) // R
    expect(spread.slice(2).every((channel) => channel.every((frame) => frame === 0))).toBe(true) // 0, 0
    for (let channel = 0; channel < 4; channel++) {
      const expected = Float32Array.from(spread[channel] as Float32Array, (s, i) => Math.fround(Math.fround(0 + s) + (output('q', channel)[i] as number)))
      expect(bits(input('f')[channel] as Float32Array), `channel ${channel}`).toEqual(bits(expected))
    }
  })

  it('a block-mode reader takes its downmixed input’s last frame as the full render does, bit for bit', () => {
    // An Abs that only a block-rate parameter reads renders one frame per block (ADR-0005).
    const patch = (): Patch => ({
      nodes: [node('s', 'stereoSource'), node('a', 'abs'), node('p', 'pan'), node('n', 'noise')],
      connections: [wire('s.out', 'a.in'), wire('a.out', 'p.param:pan'), wire('n.out', 'p.in')],
    })
    const oneFrame = running(patch())
    const whole = running(patch(), false)
    expect([oneFrame.planNode('a').blockMode, whole.planNode('a').blockMode]).toEqual([true, false])
    for (let block = 0; block < 6; block++) {
      oneFrame.run()
      whole.run()
      expect(bits(oneFrame.input('a')[0] as Float32Array)[FRAMES - 1]).toBe(bits(whole.input('a')[0] as Float32Array)[FRAMES - 1])
      expect(oneFrame.output('a')[FRAMES - 1]).toBe(whole.output('a')[FRAMES - 1])
    }
  })
})

describe('a wider signal into a parameter socket (I3a step 3)', () => {
  it('a binding and a route read the table’s downmix of a stereo source, 0.5 · (L + R), bit for bit, through one buffer per source', () => {
    const { plan, run, output, planNode, view } = running(
      {
        nodes: [node('s', 'stereoSource'), node('n', 'noise', { seed: 3 }), node('g', 'gain'), node('f', 'filter')],
        connections: [wire('n.out', 'g.in'), wire('s.out', 'g.param:gain'), wire('n.out', 'f.in'), wire('s.out', 'f.param:resonance'), { ...wire('s.out', 'f.param:cutoff'), role: 'route', depth: 0.25 }],
      },
      false,
    )
    const [gain, filter] = [planNode('g'), planNode('f')]
    const bound = gain.tables[0]!.bindings[0]!
    const [resonance, cutoff] = [filter.tables.find((table) => table.bindings.length > 0)!, filter.tables.find((table) => table.routes.length > 0)!]
    expect([plan.buffers[bound]!.channels, plan.buffers[resonance.bindings[0]!]!.channels, plan.buffers[cutoff.routes[0]!.source]!.channels]).toEqual([1, 1, 1])
    expect(resonance.bindings[0]).toBe(cutoff.routes[0]!.source) // one downmix per source and node
    expect(filter.sums.map((sum) => sum.downmix?.map((matrix) => matrix && [matrix.inChannels, matrix.outChannels, matrix.average]))).toEqual([[[2, 1, true]]])
    const table = new Float32Array(FRAMES)
    for (let block = 0; block < 4; block++) {
      run()
      downmixInto(downmixMatrix('stereo', 'mono'), [output('s', 0), output('s', 1)], [table], FRAMES)
      expect(bits(view(bound))).toEqual(bits(table))
      expect(bits(view(cutoff.routes[0]!.source))).toEqual(bits(table))
      expect(bits(table)).not.toEqual(bits(output('s', 0))) // not the left channel alone, as before
    }
  })

  it('a socket and a declared one-channel port read the same of a four-channel source (its first channel, the discrete rule)', () => {
    const { run, output, input, planNode, view } = running(
      { nodes: [node('s', 'quadSource'), node('f', 'filter', { cutoff: 500 }), node('g', 'gain')], connections: [wire('s.out', 'g.cv'), wire('s.out', 'f.param:resonance')] },
      false,
    )
    const socket = planNode('f').tables[0]!.bindings[0]!
    for (let block = 0; block < 3; block++) {
      run()
      expect(bits(view(socket))).toEqual(bits(input('g', 1)[0] as Float32Array))
      expect(bits(view(socket))).toEqual(bits(output('s', 0)))
    }
  })

  it('a one-channel source is read in place, as before: no buffer and no sum', () => {
    const { plan, planNode } = running({ nodes: [node('n', 'noise'), node('l', 'lfo'), node('g', 'gain')], connections: [wire('n.out', 'g.in'), wire('l.out', 'g.param:gain')] })
    expect(planNode('g').tables[0]!.bindings).toEqual([plan.outputs.get(bufferKey('l', 'out'))])
    expect(planNode('g').sums).toEqual([])
  })

  it('a block-rate socket of a block-mode reader takes the downmix’s last frame as the full render does', () => {
    const patch = (): Patch => ({
      nodes: [node('s', 'stereoSource'), node('c', 'constant'), node('p', 'pan'), node('n', 'noise')],
      connections: [wire('s.out', 'c.param:value'), wire('c.out', 'p.param:pan'), wire('n.out', 'p.in')],
    })
    const oneFrame = running(patch())
    const whole = running(patch(), false)
    expect([oneFrame.planNode('c').blockMode, whole.planNode('c').blockMode]).toEqual([true, false])
    for (let block = 0; block < 6; block++) {
      oneFrame.run()
      whole.run()
      expect(oneFrame.output('c')[FRAMES - 1]).toBe(whole.output('c')[FRAMES - 1])
    }
    expect(whole.output('c').some((frame) => frame !== 0)).toBe(true)
  })
})
