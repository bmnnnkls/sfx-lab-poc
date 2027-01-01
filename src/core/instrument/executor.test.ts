import { createNonFiniteCount } from './sanitize'
import { fxGraphFromPatch, instrumentFromPatch } from './from-patch'
import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES, createRng, hasChannelOverride, nodeDefinitions } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { type RunningStage, instantiateStage, runStage, setStageParam, stageContext } from './executor'
import { compileGraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { bufferKey } from './stages'

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

/** An insert graph's plan, instantiated: the stage, its automation, and a view of any node output. */
const running = (patch: Patch) => {
  const plan = compileGraphPlan(patch, { sampleRate: RATE })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  stage.context.frames = FRAMES
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  const output = (node: string, port = 'out') => pool.channel(plan.buffers[plan.outputs.get(bufferKey(node, port))!] as PlanBuffer, 0)
  return { stage, automation, output }
}

const nodeOf = (stage: RunningStage, id: string) => stage.byId.get(id)!

describe('the parameter frame', () => {
  // The gains and the pan reach a *Track out*, so a sink hears them (a node no sink reads does not run, ADR-0008 rule 7).
  const patch = noteGraphFrom(
    [{ id: 'c', type: 'control', params: { value: 0.25 } }, { id: 'l', type: 'lfo', params: { rate: 3 } }, { id: 'g', type: 'gain', params: { gain: 0.5 } }, { id: 'h', type: 'gain' }, { id: 'q', type: 'pan' }, { id: 'out', type: 'trackOut' }],
    ['c.out>g.param:gain', 'l.out>h.param:gain', 'l.out>q.param:pan', 'g.out>out.in', 'h.out>out.in', 'q.out>out.in'],
  )

  it('holds the stored value, or a bound socket’s last frame; a bound parameter ignores the stored one', () => {
    const { stage } = running(patch)
    const gain = nodeOf(stage, 'g')
    expect(gain.values[0]).toBe(0.5)
    runStage(stage)
    expect(gain.values[0]).toBe(0.25)
    expect(gain.buffers[0]).toBeNull()
    setStageParam(stage, 'g', 'gain', 1.5)
    runStage(stage)
    expect(gain.values[0]).toBe(0.25)
    setStageParam(stage, 'c', 'value', 0.75)
    runStage(stage)
    expect(gain.values[0]).toBe(0.75)
  })

  it('ignores a value that is not a finite number and a parameter the node does not have', () => {
    const { stage } = running(patch)
    setStageParam(stage, 'h', 'gain', Number.NaN)
    setStageParam(stage, 'h', 'nope', 3)
    // The gain, then its switch (ADR-0008 rule 1), both as they were.
    expect(Array.from(nodeOf(stage, 'h').values)).toEqual([1, 1])
  })

  it('a curve is the buffer until cleared; afterwards the value is what the node last received from it, the float32 frame', () => {
    const { stage, automation } = running(patch)
    const curve = Float64Array.from({ length: FRAMES }, (_, i) => 0.1 + i * 0.0012345678901)
    automation.set('l', 'rate', curve)
    runStage(stage)
    const lfo = nodeOf(stage, 'l')
    expect(Array.from(lfo.buffers[1]!)).toEqual(Array.from(Float32Array.from(curve)))
    expect(lfo.values[1]).toBe(Math.fround(curve[FRAMES - 1]!))
    expect(lfo.values[1]).not.toBe(curve[FRAMES - 1]) // not the engine's double, which the node never received
    automation.clear()
    runStage(stage)
    expect(lfo.buffers[1]).toBeNull()
    expect(lfo.values[1]).toBe(Math.fround(curve[FRAMES - 1]!))
  })

  it('a wired parameter takes no curve', () => {
    const { stage, automation } = running(patch)
    automation.set('g', 'gain', new Float64Array(FRAMES).fill(2))
    runStage(stage)
    expect(nodeOf(stage, 'g').buffers[0]).toBeNull()
    expect(nodeOf(stage, 'g').curveCount).toBe(0)
  })

  it('after a block a bound block-rate parameter holds its source’s last frame, where the next block’s ramp starts', () => {
    const { stage, output } = running(patch)
    runStage(stage)
    const pan = nodeOf(stage, 'q')
    expect(pan.values[0]).toBe(output('l')[FRAMES - 1])
    expect(pan.buffers[0]![0]).toBe(output('l')[0]) // the graph's first block starts at its source's frame 0
    expect(pan.buffers[0]!.byteOffset).not.toBe(output('l').byteOffset) // a ramp of its own, not the source
    const end = pan.values[0]!
    runStage(stage)
    expect(pan.values[0]).toBe(output('l')[FRAMES - 1])
    expect(pan.buffers[0]![FRAMES - 1]).toBe(output('l')[FRAMES - 1])
    expect(pan.buffers[0]![0]).toBeCloseTo(end + (pan.values[0]! - end) / FRAMES, 6) // the line from where the last block ended
  })

  it('a bound audio-rate parameter (a gain) reads its source’s own buffer, and holds its last frame after the block', () => {
    const { stage, output } = running(patch)
    for (let block = 0; block < 2; block++) {
      runStage(stage)
      const gain = nodeOf(stage, 'h')
      // The LFO's own memory (the fixture's `output` makes a new view of it each call).
      expect([gain.buffers[0]!.buffer, gain.buffers[0]!.byteOffset]).toEqual([output('l').buffer, output('l').byteOffset])
      expect(gain.values[0]).toBe(output('l')[FRAMES - 1])
    }
  })
})

describe('as the stage loop did it', () => {
  const fx = (patch: Patch) => fxGraphFromPatch(patch, RATE, new SampleBank(), undefined, createNonFiniteCount())

  it('a lifted node has two channels on a lifted channel port and one on a modulation input or a control port', () => {
    // The widths I0's `stereoPorts` gave each port of a node run in stereo, written out, so a change to how channels
    // are declared or counted fails here.
    const widths: Record<string, { inputs: number[]; outputs: number[] }> = {
      gain: { inputs: [2, 1], outputs: [2] },
      // I3b step 5: the filter's one-channel `cutoff` input is gone (a route on its cutoff does its work).
      filter: { inputs: [2], outputs: [2] },
      comb: { inputs: [2], outputs: [2] },
      delay: { inputs: [2], outputs: [2] },
      compressor: { inputs: [2, 2], outputs: [2, 1] },
      eq: { inputs: [2], outputs: [2] },
      trackIn: { inputs: [], outputs: [2] },
      // I3a step 5: Reverb is lifted; the sampler is a `layout` node with a port that follows the node (its output), so it takes an
      // override too. Pan and Downmix take none (the converters: Pan places a mono input and balances a stereo one, Downmix's output
      // is its Layout setting's; the owner's call before step 7).
      reverb: { inputs: [2], outputs: [2] },
      sampler: { inputs: [1], outputs: [2] },
      // I4b step 8: the routing nodes, lifted like a gain.
      audioSelector: { inputs: [2, 2, 2, 2, 2, 2, 2, 2], outputs: [2] },
      audioRouter: { inputs: [2], outputs: [2, 2, 2, 2, 2, 2, 2, 2] },
      crossfader: { inputs: [2, 2], outputs: [2] },
      audioSwitch: { inputs: [2], outputs: [2] },
    }
    expect(nodeDefinitions.filter(hasChannelOverride).map((definition) => definition.type).sort()).toEqual(Object.keys(widths).sort())
    for (const [type, expected] of Object.entries(widths)) {
      const definition = nodeDefinitions.find((candidate) => candidate.type === type)!
      const patch: Patch = { nodes: [{ id: 'n', type, x: 0, y: 0, params: {}, channels: 2 }], connections: [] }
      const plan = compileGraphPlan(patch, { sampleRate: RATE })
      const node = plan.stage.nodes[0]!
      expect(node.outputs.map((index) => plan.buffers[index]!.channels), type).toEqual(expected.outputs)
      // The inputs as the plan sees them: a declared count, else the two channels of a lifted port.
      expect(definition.inputs.map((port) => port.channels ?? 2), type).toEqual(expected.inputs)
    }
  })

  it('a linked compressor’s gain reduction is one signal, from the louder channel at each frame (I3a step 5, decision 8)', () => {
    // Loud on the left, quiet on the right: one detector hears both, the louder of the two at each frame.
    const rng = createRng(5)
    const blocks = Array.from({ length: 40 }, () => {
      const block = [new Float32Array(FRAMES), new Float32Array(FRAMES)] as const
      for (let i = 0; i < FRAMES; i++) {
        block[0][i] = (rng.next() - 0.5) * 1.6
        block[1][i] = (rng.next() - 0.5) * 0.1
      }
      return block
    })
    const stereoPatch = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'c', type: 'compressor', params: { threshold: -40 } }, { id: 'out', type: 'trackOut' }], ['in.out>c.in', 'c.gr>out.in'])
    const linked = { ...stereoPatch, nodes: stereoPatch.nodes.map((node) => (node.id === 'out' ? node : { ...node, channels: 2 })) }
    const both = fx(linked)
    const loudest = fx(stereoPatch)
    const plan = compileGraphPlan(linked, { sampleRate: RATE })
    const compressor = plan.stage.nodes.find((node) => node.id === 'c')!
    expect(compressor.setups).toHaveLength(1)
    expect(compressor.outputs.map((index) => plan.buffers[index]!.channels)).toEqual([2, 1])
    for (const block of blocks) {
      const out = both.process(block, FRAMES).map((channel) => channel.slice())
      const magnitude = Float32Array.from(block[0], (left, i) => Math.max(Math.abs(left), Math.abs(block[1][i]!)))
      const expected = loudest.process([magnitude], FRAMES).map((channel) => channel.slice())
      expect(Array.from(out[0]!)).toEqual(Array.from(expected[0]!))
      expect(Array.from(out[1]!)).toEqual(Array.from(out[0]!)) // one signal, heard in both channels
    }
  })

  it('after a curve float32 cannot hold ends, nothing more reaches the node: a seed is not set once more (no extra reseed)', () => {
    // 5.3 is not a float32: the node receives Math.fround(5.3) every frame of the curve. A curve of that float32 value
    // itself is the same thing for the node, so the two graphs must agree in every block, after the curve too.
    const patch = noteGraphFrom([{ id: 'n', type: 'noise', params: { seed: 7 } }, { id: 'out', type: 'trackOut' }], ['n.out>out.in'])
    const graphs = [5.3, Math.fround(5.3)].map((value) => ({ graph: fx(patch), value }))
    const silence = new Float32Array(FRAMES)
    for (let block = 0; block < 8; block++) {
      const [a, b] = graphs.map(({ graph, value }) => {
        graph.clearAutomation()
        if (block >= 2 && block < 4) graph.setAutomationCurve('n', 'seed', new Float64Array(FRAMES).fill(value))
        return Array.from(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))
      })
      expect(a, `block ${block}`).toEqual(b)
    }
  })

  it('a trigger switch pressed and released between two blocks still pulses: every set reaches the node when it is made', () => {
    const graph = fx(noteGraphFrom([{ id: 'sw', type: 'switch', params: { mode: 2 } }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']))
    const silence = new Float32Array(FRAMES)
    expect(Math.max(...graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))).toBe(0)
    graph.setParam('sw', 'on', 1)
    graph.setParam('sw', 'on', 0)
    expect(Math.max(...graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))).toBe(1)
  })

  it('a seed set to another value and back between two blocks reseeds, as it did', () => {
    const patch = noteGraphFrom([{ id: 'n', type: 'noise', params: { seed: 7 } }, { id: 'out', type: 'trackOut' }], ['n.out>out.in'])
    const silence = new Float32Array(FRAMES)
    const first = fx(patch).process([silence], FRAMES)[0]!.slice(0, FRAMES)
    const graph = fx(patch)
    graph.process([silence], FRAMES)
    graph.setParam('n', 'seed', 8)
    graph.setParam('n', 'seed', 7)
    expect(Array.from(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))).toEqual(Array.from(first))
    graph.setParam('n', 'seed', 7) // set again to the value it has: reseeds too, as setParam did
    expect(Array.from(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))).toEqual(Array.from(first))
  })

  it('a voice→shared boundary adds the voices up under a lane on a voice node, as the voices reaching the output would', () => {
    // The delay at mix 0 passes its input through exactly, so the shared stage's output is the boundary sum itself.
    const voiceNodes = [{ id: 'note', type: 'note' }, { id: 'osc', type: 'oscillator', params: { waveform: 1 } }, { id: 'g', type: 'gain' }]
    const shared = noteGraphFrom([...voiceNodes, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>d.in', 'd.out>out.in'])
    const direct = noteGraphFrom([...voiceNodes, { id: 'out', type: 'output' }], ['note.pitch>osc.param:pitch', 'osc.out>g.in', 'g.out>out.in'])
    const instruments = [shared, direct].map((patch) => instrumentFromPatch(patch, RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount()))
    for (const instrument of instruments) for (const pitch of [48, 55, 64]) instrument.noteOn(pitch, 0.8)
    let heard = 0
    for (let block = 0; block < 60; block++) {
      const curve = Float64Array.from({ length: FRAMES }, (_, i) => 0.2 + 0.7 * Math.abs(Math.sin((block * FRAMES + i) / 500)))
      const [a, b] = instruments.map((instrument) => {
        instrument.clearAutomation()
        if (block >= 10 && block < 40) instrument.setAutomationCurve('g', 'gain', curve)
        return instrument.render(FRAMES)[0]!.slice()
      })
      expect(Array.from(a!), `block ${block}`).toEqual(Array.from(b!))
      heard = Math.max(heard, ...a!.map(Math.abs))
    }
    expect(heard).toBeGreaterThan(0.1)
  })
})
