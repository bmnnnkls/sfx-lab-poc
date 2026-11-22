import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { instantiateStage, stageContext } from './executor'
import { type GraphPlan, type PlanNode, compileGraphPlan, compileInstrumentPlan } from './plan'
import { BufferPool, BufferTable } from './pool'
import { bufferKey } from './stages'

const SETTINGS = { sampleRate: 48000 }

const stereo = (patch: Patch, ids: readonly string[]): Patch => ({
  ...patch,
  nodes: patch.nodes.map((node) => (ids.includes(node.id) ? { ...node, channels: 2 } : node)),
})

const nodeOf = (nodes: readonly PlanNode[], id: string): PlanNode => {
  const node = nodes.find((candidate) => candidate.id === id)
  if (!node) throw new Error(`no node ${id}`)
  return node
}

describe('the buffer pool', () => {
  it('places each region one after the other, a two-channel buffer as two planar views, in one ArrayBuffer', () => {
    const table = new BufferTable()
    const mono = table.add('graph', 1)
    const wide = table.add('graph', 2)
    const voice = table.add('voice', 1)
    expect(table.buffers.map(({ region, offset, channels }) => [region, offset, channels])).toEqual([
      ['graph', 0, 1],
      ['graph', MAX_BLOCK_FRAMES, 2],
      ['voice', 0, 1],
    ])
    const pool = new BufferPool(table.graphFrames, table.voiceFrames, 3)
    expect(pool.memory.byteLength).toBe((3 + 3) * MAX_BLOCK_FRAMES * 4)
    pool.channel(table.buffers[wide]!, 1)[5] = 7
    expect(new Float32Array(pool.memory)[2 * MAX_BLOCK_FRAMES + 5]).toBe(7) // the right channel right after the left, in the one ArrayBuffer
    expect(pool.channel(table.buffers[wide]!, 0).buffer).toBe(pool.memory)
    pool.channel(table.buffers[voice]!, 0, 2)[0] = 3
    expect(new Float32Array(pool.memory)[(3 + 2) * MAX_BLOCK_FRAMES]).toBe(3) // voice 2's region, after the graph's three channels
    expect(pool.channel(table.buffers[mono]!, 1)).toEqual(pool.channel(table.buffers[mono]!, 0)) // a mono buffer's every channel is its one
  })

  it('takes any count from 1 to 16 channels, planar, and refuses any other', () => {
    const table = new BufferTable()
    const quad = table.add('graph', 4)
    const widest = table.add('voice', 16)
    expect([table.graphFrames, table.voiceFrames]).toEqual([4 * MAX_BLOCK_FRAMES, 16 * MAX_BLOCK_FRAMES])
    const pool = new BufferPool(table.graphFrames, table.voiceFrames, 2)
    pool.channel(table.buffers[quad]!, 3)[1] = 5
    expect(new Float32Array(pool.memory)[3 * MAX_BLOCK_FRAMES + 1]).toBe(5)
    expect(pool.channels(table.buffers[widest]!, 1).map((view) => view.byteOffset / 4)).toEqual(Array.from({ length: 16 }, (_, channel) => (4 + 16 + channel) * MAX_BLOCK_FRAMES))
    for (const channels of [0, 17, 1.5, Number.NaN]) expect(() => table.add('graph', channels)).toThrow(RangeError)
  })
})

describe('an insert graph’s plan', () => {
  const patch = stereo(
    noteGraphFrom(
      [
        { id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter' }, { id: 'v', type: 'gain' }, { id: 'l', type: 'lfo' }, { id: 'c', type: 'control' },
        { id: 'k', type: 'control' }, { id: 'g', type: 'gain' }, { id: 'out', type: 'trackOut' },
      ],
      // The LFO into the lifted VCA's one-channel `cv` (the filter's `cutoff` input was this modulation input until I3b step 5).
      ['in.out>f.in', 'c.out>f.param:resonance', 'k.out>f.param:resonance', 'f.out>v.in', 'l.out>v.cv', 'v.out>out.in', 'in.out>g.in', 'g.out>out.in', 'l.out>g.param:gain'],
    ),
    ['f', 'v'],
  )
  const plan = compileGraphPlan(patch, SETTINGS)
  const channels = (index: number) => plan.buffers[index]!.channels

  it('a wire has the channels `PatchNode.channels` gives the port: two on a lifted node’s channel ports, one on its modulation input', () => {
    const filter = nodeOf(plan.stage.nodes, 'f')
    expect(filter.lifted).toBe(true)
    expect(filter.setups).toHaveLength(2) // one instance per channel
    // And the instances are told apart where they are made: each is handed its own channel of the two-channel buffers, and
    // both the one-channel modulation input (the VCA's `cv`).
    const vca = nodeOf(plan.stage.nodes, 'v')
    const pool = new BufferPool(plan.graphFrames, 0, 0)
    const running = instantiateStage(plan.stage, plan.buffers, pool, stageContext(48000, new SampleBank())).byId.get('v')!
    const [left, right] = running.ios
    const input = plan.buffers[vca.inputs[0]!]!
    expect(left!.inputs[0]![0]!.byteOffset).toBe(pool.channel(input, 0).byteOffset)
    expect(right!.inputs[0]![0]!.byteOffset).toBe(pool.channel(input, 1).byteOffset)
    expect(left!.inputs[0]![0]!.byteOffset).not.toBe(right!.inputs[0]![0]!.byteOffset)
    expect(left!.outputs[0]![0]!.byteOffset).not.toBe(right!.outputs[0]![0]!.byteOffset)
    expect(left!.inputs[1]![0]!.byteOffset).toBe(right!.inputs[1]![0]!.byteOffset)
    expect(filter.outputs.map(channels)).toEqual([2])
    expect(filter.inputs.map(channels)).toEqual([2])
    expect(vca.outputs.map(channels)).toEqual([2])
    expect(vca.inputs.map(channels)).toEqual([2, 1])
    expect(nodeOf(plan.stage.nodes, 'g').outputs.map(channels)).toEqual([1])
    expect(channels(plan.out)).toBe(2)
  })

  it('a mono source reaching a two-channel input is summed into a buffer of the input’s own; a matching one is read in place', () => {
    const filter = nodeOf(plan.stage.nodes, 'f')
    const trackIn = plan.outputs.get(bufferKey('in', 'out'))!
    expect(filter.sums).toEqual([{ target: filter.inputs[0], sources: [trackIn] }])
    const vca = nodeOf(plan.stage.nodes, 'v')
    expect(vca.sums).toEqual([])
    expect(vca.inputs).toEqual([plan.outputs.get(bufferKey('f', 'out')), plan.outputs.get(bufferKey('l', 'out'))])
    expect(nodeOf(plan.stage.nodes, 'g').inputs).toEqual([trackIn, -1])
  })

  it('a bound socket is a table of every binding into it, in the patch’s order, with a buffer of its own; it takes no automation', () => {
    const filter = nodeOf(plan.stage.nodes, 'f')
    const resonance = 2 // filter params: mode, cutoff, resonance, ...
    expect(filter.tables).toEqual([
      {
        param: resonance,
        bindings: [plan.outputs.get(bufferKey('c', 'out')), plan.outputs.get(bufferKey('k', 'out'))],
        routes: [],
        scale: { curve: 'log', min: 0.1, max: 20, step: 0 }, // a wide positive range: logarithmic, as its knob
        whole: false,
        rate: 'block',
        smoothMs: 10,
        curve: false,
        buffer: expect.any(Number),
      },
    ])
    expect(plan.buffers[filter.tables[0]!.buffer]).toMatchObject({ region: 'graph', channels: 1 })
    expect(filter.automation[resonance]).toBe(-1)
    // Nor does the switch, its last parameter, which the node never reads (ADR-0008 rule 1).
    expect(filter.automation.at(-1)).toBe(-1)
    expect(filter.automation.filter((slot) => slot >= 0)).toHaveLength(filter.automation.length - 2)
    const gain = nodeOf(plan.stage.nodes, 'g')
    expect(gain.tables.map(({ param, bindings }) => [param, bindings])).toEqual([[0, [plan.outputs.get(bufferKey('l', 'out'))]]])
  })

  it('records the stored values, the sinks and the track output as a sanitizing point', () => {
    expect(nodeOf(plan.stage.nodes, 'f').values[1]).toBe(2000) // the filter's default cutoff
    expect(plan.stage.nodes.filter((node) => node.sink >= 0).map((node) => node.id)).toEqual(['out'])
    expect(plan.sanitize).toEqual([{ kind: 'track-output', buffer: plan.out }])
  })
})

describe('an instrument’s plan', () => {
  const patch = noteGraphFrom(
    [
      { id: 'note', type: 'note' }, { id: 'c', type: 'control' }, { id: 'osc', type: 'oscillator' }, { id: 'g', type: 'gain', params: { gain: 0.5 } },
      { id: 'd', type: 'delay' }, { id: 'out', type: 'output' },
    ],
    ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'c.out>g.param:gain', 'g.out>d.in', 'd.out>out.in'],
  )
  const plan = compileInstrumentPlan(patch, SETTINGS)

  it('splits the stages as planStages does, the voice stage in the voice region', () => {
    expect(plan.global.nodes.map((node) => node.id)).toEqual(['c'])
    expect(plan.voice.nodes.map((node) => node.id)).toEqual(['note', 'osc', 'g'])
    expect(plan.shared.nodes.map((node) => node.id)).toEqual(['d', 'out'])
    for (const node of plan.voice.nodes) for (const index of node.outputs) expect(plan.buffers[index]!.region).toBe('voice')
    for (const node of [...plan.global.nodes, ...plan.shared.nodes]) for (const index of node.outputs) expect(plan.buffers[index]!.region).toBe('graph')
  })

  it('a voice reads the global buffers; the shared stage reads the boundary sum, a mono graph buffer', () => {
    const gain = nodeOf(plan.voice.nodes, 'g')
    expect(gain.tables[0]!.bindings).toEqual([plan.outputs.get(bufferKey('c', 'out'))])
    expect(plan.buffers[gain.tables[0]!.buffer]!.region).toBe('voice') // the ramp is each voice's own
    expect(plan.boundaries).toEqual([{ key: bufferKey('g', 'out'), kind: 'sum', source: gain.outputs[0], target: expect.any(Number) }])
    const boundary = plan.boundaries[0]!
    expect(plan.buffers[boundary.target]).toMatchObject({ region: 'graph', channels: 1 })
    expect(nodeOf(plan.shared.nodes, 'd').inputs).toEqual([boundary.target])
  })

  it('automation of a voice node lands in the graph region, once for every voice; the sanitizing points are the voice sum, the shared input and the mix', () => {
    const slots = nodeOf(plan.voice.nodes, 'osc').automation.filter((slot) => slot >= 0)
    expect(slots.length).toBeGreaterThan(0)
    for (const slot of slots) expect(plan.buffers[slot]!.region).toBe('graph')
    expect(plan.sanitize).toEqual([
      { kind: 'voice-sum', buffer: plan.voiceSum },
      { kind: 'shared-input', buffer: plan.boundaries[0]!.target },
      { kind: 'mix', buffer: plan.mix },
    ])
  })

  it('a stereo voice node into a shared one: the boundary carries its two channels, so the shared node runs two instances, and the mix is two (I3a step 4)', () => {
    const wide = noteGraphFrom(
      [{ id: 'osc', type: 'oscillator' }, { id: 'f', type: 'filter' }, { id: 'd', type: 'delay' }, { id: 'out', type: 'output' }],
      ['osc.out>f.in', 'f.out>d.in', 'd.out>out.in'],
    )
    const compiled = compileInstrumentPlan(stereo(wide, ['f']), SETTINGS)
    const filter = nodeOf(compiled.voice.nodes, 'f')
    const delay = nodeOf(compiled.shared.nodes, 'd')
    const output = nodeOf(compiled.shared.nodes, 'out')
    expect([filter.setups.length, compiled.buffers[filter.outputs[0]!]!.channels]).toEqual([2, 2])
    expect(compiled.buffers[compiled.boundaries[0]!.target]!.channels).toBe(2)
    // The delay reads the boundary's target in place, one instance per channel.
    expect([delay.lifted, delay.setups.length, delay.inputs[0], delay.sums]).toEqual([true, 2, compiled.boundaries[0]!.target, []])
    expect([output.setups[0]!.channels, compiled.buffers[output.sink]!.channels]).toEqual([2, 2])
    // No voice sink: the voice sum stays one channel, and the mix takes the shared Output's two.
    expect([compiled.buffers[compiled.voiceSum]!.channels, compiled.buffers[compiled.mix]!.channels]).toEqual([1, 2])
  })

  it('is pure: the same patch gives the same plan', () => {
    const again = compileInstrumentPlan(patch, SETTINGS)
    expect({ ...again, outputs: [...again.outputs] }).toEqual({ ...plan, outputs: [...plan.outputs] })
  })
})

describe('a node that handles the layout itself', () => {
  const patch = noteGraphFrom(
    [{ id: 'in', type: 'trackIn' }, { id: 'pan', type: 'pan' }, { id: 'sum', type: 'downmix' }, { id: 'out', type: 'trackOut' }],
    ['in.out>pan.in', 'pan.out>sum.in', 'sum.out>out.in'],
  )
  const channels = (plan: ReturnType<typeof compileGraphPlan>, node: string, port: string) => plan.buffers[plan.outputs.get(bufferKey(node, port))!]!.channels

  it('Track in, native: one instance whose output has the node’s channels, two when stereo', () => {
    const mono = compileGraphPlan(patch, SETTINGS)
    const wide = compileGraphPlan(stereo(patch, ['in']), SETTINGS)
    expect(channels(mono, 'in', 'out')).toBe(1)
    expect(channels(wide, 'in', 'out')).toBe(2)
    expect([nodeOf(wide.stage.nodes, 'in').lifted, nodeOf(wide.stage.nodes, 'in').setups.length]).toEqual([false, 1])
    expect([nodeOf(wide.stage.nodes, 'in').setups[0]!.channels, nodeOf(wide.stage.nodes, 'in').setups[0]!.layout]).toEqual([2, 'stereo'])
  })

  it("Track in gives out what the graph's owner hands it on auto, its override when it has one (I3a step 4)", () => {
    const chain = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'f', type: 'filter' }, { id: 'out', type: 'trackOut' }], ['in.out>f.in', 'f.out>out.in'])
    const at = (graph: Patch, input?: number) => {
      const plan = compileGraphPlan(graph, SETTINGS, input)
      const trackIn = nodeOf(plan.stage.nodes, 'in')
      return [channels(plan, 'in', 'out'), trackIn.setups[0]!.layout, nodeOf(plan.stage.nodes, 'f').setups.length]
    }
    expect(at(chain)).toEqual([1, 'mono', 1])
    expect(at(chain, 1)).toEqual([1, 'mono', 1])
    expect(at(chain, 2)).toEqual([2, 'stereo', 2])
    expect(at(stereo(chain, ['in']), 1)).toEqual([2, 'stereo', 2])
    const fixedAtOne = { ...chain, nodes: chain.nodes.map((node) => (node.id === 'in' ? { ...node, channels: 1 } : node)) }
    expect(at(fixedAtOne, 2)).toEqual([1, 'mono', 1])
  })

  it("Output takes what reaches it: one channel for a mono voice, two for a Pan's, read in place (I3a step 4)", () => {
    const voice = (panned: boolean) =>
      noteGraphFrom(
        [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator' }, ...(panned ? [{ id: 'p', type: 'pan' }] : []), { id: 'out', type: 'output' }],
        ['n.pitch>osc.param:pitch', ...(panned ? ['osc.out>p.in', 'p.out>out.in'] : ['osc.out>out.in'])],
      )
    for (const [panned, width, layout] of [[false, 1, 'mono'], [true, 2, 'stereo']] as const) {
      const plan = compileInstrumentPlan(voice(panned), SETTINGS)
      const output = nodeOf(plan.voice.nodes, 'out')
      const source = plan.outputs.get(bufferKey(panned ? 'p' : 'osc', 'out'))
      expect([output.lifted, output.setups.length, output.setups[0]!.channels, output.setups[0]!.layout]).toEqual([false, 1, width, layout])
      expect([output.sink, output.sums]).toEqual([source, []])
      expect([plan.buffers[plan.voiceSum]!.channels, plan.buffers[plan.mix]!.channels]).toEqual([width, width])
    }
  })

  it('Pan and Downmix take what reaches them (I3a step 5): an override of the same count gives the same plan', () => {
    const plan = compileGraphPlan(stereo(patch, ['in', 'pan', 'sum']), SETTINGS)
    const pan = nodeOf(plan.stage.nodes, 'pan')
    const sum = nodeOf(plan.stage.nodes, 'sum')
    // Pan reads the stereo Track in in place (and balances it); Downmix's output is its Layout setting's one channel.
    expect(pan.inputs[0]).toBe(plan.outputs.get(bufferKey('in', 'out')))
    expect(channels(plan, 'pan', 'out')).toBe(2)
    expect([plan.buffers[sum.inputs[0]!]!.channels, channels(plan, 'sum', 'out')]).toEqual([2, 1])
    expect([sum.setups.length, sum.setups[0]!.channels, sum.setups[0]!.layout]).toEqual([1, 2, 'stereo'])
    expect(plan).toEqual(compileGraphPlan(stereo(patch, ['in']), SETTINGS))
    // A mono Track in: Pan places one channel, Downmix passes it as it is.
    const mono = compileGraphPlan(patch, SETTINGS)
    expect([mono.buffers[nodeOf(mono.stage.nodes, 'pan').inputs[0]!]!.channels, channels(mono, 'pan', 'out')]).toEqual([1, 2])
  })
})

describe('a structural parameter (ADR-0005)', () => {
  it('a Reverb’s Spread changes that node’s setups alone: what ADR-0010 rule 4’s install (I4) will rebuild; today the whole graph is rebuilt (`diff-project.test.ts`)', () => {
    const graph = (spread: number) =>
      stereo(
        noteGraphFrom(
          [{ id: 'in', type: 'returnIn' }, { id: 'f', type: 'filter' }, { id: 'r', type: 'reverb', params: { spread } }, { id: 'd', type: 'delay' }, { id: 'out', type: 'trackOut' }],
          ['in.out>f.in', 'f.out>r.in', 'r.out>d.in', 'd.out>out.in'],
        ),
        ['f'],
      )
    const [before, after] = [0, 1].map((spread) => compileGraphPlan(graph(spread), SETTINGS)) as [GraphPlan, GraphPlan]
    const setups = (plan: GraphPlan) => new Map(plan.stage.nodes.map((node) => [node.id, node.setups]))
    for (const [id, setup] of setups(before)) {
      if (id === 'r') expect(setups(after).get(id), id).not.toEqual(setup)
      else expect(setups(after).get(id), id).toEqual(setup)
    }
    expect(nodeOf(after.stage.nodes, 'r').setups.map((setup) => [setup.channel, setup.structural[4]])).toEqual([[0, 1], [1, 1]])
    // Spread has no automation buffer and no socket: the buffers are the same.
    expect(after.buffers).toEqual(before.buffers)
  })
})
