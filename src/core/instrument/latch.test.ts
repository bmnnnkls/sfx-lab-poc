import { createNonFiniteCount } from './sanitize'
import { fxGraphFromPatch } from './from-patch'
import { describe, expect, it, vi } from 'vitest'
import { MAX_BLOCK_FRAMES, MAX_LATCHED, type NodeDefinition, type ParamFrame } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { type RunningStage, instantiateStage, runStage, setStageParam, stageContext } from './executor'
import { FxGraph } from './fx-graph'
import { compileGraphPlan } from './plan'
import { BufferPool } from './pool'

/*
 * The parameter latch (ADR-0005 `latch`, I1 plan decision 8), through the real plan and executor, with v2 nodes run
 * natively: the Switch (`'rise'` on `on`) as ported, and a probe node declared here with `'set'` on a seed, standing in for
 * the seeded sources step 5 ports. The probe is added to the definitions the executor creates nodes from, nothing else.
 */

/** What the probe saw in each block: the seed's value and its latch count at the block's start, and whether it reseeded. */
const seen: Array<{ seed: number; latched: number; reseeded: boolean }> = []

/** A v2 node with `latch: 'set'` on `seed`: it reseeds whenever the count is not 0, and outputs its seed then. */
const probe: NodeDefinition = {
  type: 'latchProbe',
  label: 'Latch probe',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'value' }],
  params: [
    { id: 'seed', label: 'Seed', min: 0, max: 1000, default: 1, latch: 'set' },
    { id: 'level', label: 'Level', min: 0, max: 1, default: 1 },
  ],
  channels: 'mono',
  create: () => {
    let state = 0
    return {
      reset: () => {
        state = 0
      },
      process: (ctx, io, { values, latched }: ParamFrame) => {
        const reseeded = (latched[0] as number) > 0
        if (reseeded) state = values[0] as number
        seen.push({ seed: values[0] as number, latched: latched[0] as number, reseeded })
        // A sequence that only a reseed puts back: the state counts up every block.
        io.outputs[0]?.[0]?.fill(state++, 0, ctx.frames)
      },
    }
  },
}

vi.mock('../dsp', async (importOriginal) => {
  const original = await importOriginal<typeof import('../dsp')>()
  return { ...original, requireNodeDefinition: (type: string) => (type === 'latchProbe' ? probe : original.requireNodeDefinition(type)) }
})

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES
const silence = new Float32Array(FRAMES)

/**
 * Block mode off: the tests read every frame a node renders, which block mode would render as one frame where only a block-rate reader
 * takes it (ADR-0005). Each graph's node reaches a *Track out*, so a sink hears it (a node no sink reads does not run, ADR-0008 rule 7).
 */
const running = (patch: Patch) => {
  const plan = compileGraphPlan(patch, { sampleRate: RATE, blockMode: false })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  stage.context.frames = FRAMES
  return { stage, automation: new Automation([[plan.stage, [stage]]], plan.buffers, pool) }
}

const nodeOf = (stage: RunningStage, id: string) => stage.byId.get(id)!

const switchGraph = (params: Record<string, number>) => fxGraphFromPatch(noteGraphFrom([{ id: 'sw', type: 'switch', params }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']), RATE, new SampleBank(), undefined, createNonFiniteCount())

/** The left channel of one block of a graph, as an array. */
const block = (graph: FxGraph) => Array.from(graph.process([silence], FRAMES)[0]!.subarray(0, FRAMES))

describe('the rise latch, on the Switch', () => {
  it('the switch declares a rise latch on its state and no other', () => {
    const { stage } = running(noteGraphFrom([{ id: 'sw', type: 'switch' }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']))
    expect(nodeOf(stage, 'sw').latches).toEqual(['rise', undefined, undefined, undefined, undefined])
  })

  it('a press and its release between two blocks give one pulse', () => {
    const graph = switchGraph({ mode: 2, pulse: 0.001 })
    expect(Math.max(...block(graph))).toBe(0)
    graph.setParam('sw', 'on', 1)
    graph.setParam('sw', 'on', 0)
    const pulse = block(graph)
    // 0.001 s at 48 kHz: 48 frames high, from the block's start.
    expect(pulse.slice(0, 48).every((v) => v === 1)).toBe(true)
    expect(pulse.slice(48).every((v) => v === 0)).toBe(true)
    expect(Math.max(...block(graph))).toBe(0)
  })

  it('a set that does not cross 0.5 upwards gives none', () => {
    const graph = switchGraph({ mode: 2, pulse: 0.001 })
    block(graph)
    for (const sets of [[0.4], [0.2, 0.49999], [0]]) {
      for (const value of sets) graph.setParam('sw', 'on', value)
      expect(Math.max(...block(graph)), sets.join(', ')).toBe(0)
    }
    graph.setParam('sw', 'on', 0.6)
    expect(Math.max(...block(graph))).toBe(1) // the press
    graph.setParam('sw', 'on', 0.7) // still on: not a press
    graph.setParam('sw', 'on', 1)
    expect(Math.max(...block(graph))).toBe(0)
  })

  it('counts each press between two blocks, shows the count for exactly one block, and saturates', () => {
    const { stage } = running(noteGraphFrom([{ id: 'sw', type: 'switch', params: { mode: 2 } }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']))
    const node = nodeOf(stage, 'sw')
    for (const value of [1, 0, 1, 0.3, 0.9, 1]) setStageParam(stage, 'sw', 'on', value)
    expect(node.latched[0]).toBe(3)
    expect(Array.from(node.latched.slice(1))).toEqual([0, 0, 0, 0])
    runStage(stage)
    expect(node.latched[0]).toBe(0)
    runStage(stage)
    expect(node.latched[0]).toBe(0)
    for (let i = 0; i < MAX_LATCHED + 10; i++) {
      setStageParam(stage, 'sw', 'on', 0)
      setStageParam(stage, 'sw', 'on', 1)
    }
    expect(node.latched[0]).toBe(MAX_LATCHED)
  })

  it('a curve on `on` presses nothing: as a trigger it stays off, as a toggle it follows the curve frame by frame', () => {
    const rising = Float64Array.from({ length: FRAMES }, (_, i) => (i < 64 ? 0 : 1))
    for (const [mode, expected] of [
      [2, Array.from({ length: FRAMES }, () => 0)],
      [0, Array.from(rising, (v) => v)],
    ] as const) {
      const { stage, automation } = running(noteGraphFrom([{ id: 'sw', type: 'switch', params: { mode, pulse: 0.5 } }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']))
      automation.set('sw', 'on', rising)
      runStage(stage)
      expect(nodeOf(stage, 'sw').latched[0]).toBe(0)
      const out = stage.nodes[0]!.ios[0]!.outputs[0]![0]!
      expect(Array.from(out), `mode ${mode}`).toEqual(expected)
      // After the curve the switch holds its last frame (on): setting it on again is no press either.
      automation.clear()
      setStageParam(stage, 'sw', 'on', 1)
      expect(nodeOf(stage, 'sw').latched[0]).toBe(0)
    }
  })

  /** How many frames of the next `blocks` blocks are high (the on value 1). */
  const high = (graph: FxGraph, blocks: number) => Array.from({ length: blocks }, () => block(graph).filter((v) => v === 1).length).reduce((a, b) => a + b, 0)

  it('a switch stored on pulses once at creation, timed by the default pulse, as I0 did for a patch storing `on` before `pulse`', () => {
    // 0.05 s at 48 kHz: 2400 frames, whatever the stored pulse. I0's compiler set the stored parameters in the order the
    // patch stores them (`Object.entries`), which is the definition's for patches made by the app; a patch storing `pulse`
    // before `on` is the named divergence (creation counts as one gap between blocks), where I0 took the stored pulse.
    expect(high(switchGraph({ mode: 2, on: 1, pulse: 0.001 }), 30)).toBe(2400)
    expect(high(switchGraph({ mode: 2, on: 0, pulse: 0.001 }), 30)).toBe(0)
  })

  it('a pulse set after a press, between the same two blocks, times only the presses after it, as I0 did', () => {
    const graph = switchGraph({ mode: 2, pulse: 0.01 })
    block(graph)
    graph.setParam('sw', 'on', 1)
    graph.setParam('sw', 'pulse', 0.001)
    expect(high(graph, 10)).toBe(480)
    graph.setParam('sw', 'on', 0)
    graph.setParam('sw', 'on', 1)
    expect(high(graph, 10)).toBe(48)
  })

  it('a pulse set before a press, between the same two blocks, does not time it: the one divergence from I0, which took the new pulse', () => {
    // The press takes the pulse held at the end of the block before (the owner's call); I0 read it at the moment of the press.
    const graph = switchGraph({ mode: 2, pulse: 0.01 })
    block(graph)
    graph.setParam('sw', 'pulse', 0.001)
    graph.setParam('sw', 'on', 1)
    expect(high(graph, 10)).toBe(480)
  })

  it('a press is timed by the last frame of a pulse under a curve in the block before', () => {
    const { stage, automation } = running(noteGraphFrom([{ id: 'sw', type: 'switch', params: { mode: 2, pulse: 0.5 } }, { id: 'out', type: 'trackOut' }], ['sw.out>out.in']))
    const out = stage.nodes[0]!.ios[0]!.outputs[0]![0]!
    automation.set('sw', 'pulse', Float64Array.from({ length: FRAMES }, (_, i) => (i === FRAMES - 1 ? 0.001 : 0.3)))
    runStage(stage)
    automation.clear()
    setStageParam(stage, 'sw', 'on', 1)
    runStage(stage)
    expect(Array.from(out).filter((v) => v === 1)).toHaveLength(48)
  })
})

/**
 * A patch of one probe (`noteGraphFrom` checks types against the registry, which the probe is not in), into a *Track out* so a sink hears
 * it (a node no sink reads does not run, ADR-0008 rule 7).
 */
const probePatch = (params: Record<string, number>): Patch => ({
  nodes: [{ id: 'p', type: 'latchProbe', x: 0, y: 0, params }, { id: 'out', type: 'trackOut', x: 0, y: 0, params: {} }],
  connections: [{ id: 'p-out', from: { node: 'p', port: 'out' }, to: { node: 'out', port: 'in' } }],
})

describe('the set latch, on a seeded probe', () => {
  const patch = probePatch({ seed: 7 })

  it('a seed set and set back between two blocks reseeds', () => {
    seen.length = 0
    const { stage } = running(patch)
    runStage(stage) // the stored seed counts as one set: the first block seeds from it
    runStage(stage)
    setStageParam(stage, 'p', 'seed', 8)
    setStageParam(stage, 'p', 'seed', 7)
    runStage(stage)
    runStage(stage)
    expect(seen).toEqual([
      { seed: 7, latched: 1, reseeded: true },
      { seed: 7, latched: 0, reseeded: false },
      { seed: 7, latched: 2, reseeded: true },
      { seed: 7, latched: 0, reseeded: false },
    ])
  })

  it('counts a set to the value it has, and nothing for a parameter without a latch or for a curve', () => {
    seen.length = 0
    const { stage, automation } = running(patch)
    runStage(stage)
    setStageParam(stage, 'p', 'seed', 7)
    setStageParam(stage, 'p', 'level', 0.5)
    runStage(stage)
    automation.set('p', 'seed', new Float64Array(FRAMES).fill(9))
    runStage(stage)
    automation.clear()
    runStage(stage)
    expect(seen.map(({ latched }) => latched)).toEqual([1, 1, 0, 0])
    expect(Array.from(nodeOf(stage, 'p').latched)).toEqual([0, 0])
  })

  it('a seed the patch does not store sets nothing at creation', () => {
    seen.length = 0
    const { stage } = running(probePatch({}))
    runStage(stage)
    expect(seen).toEqual([{ seed: 1, latched: 0, reseeded: false }])
  })

  it('a set that is not a finite number is ignored and counts nothing', () => {
    seen.length = 0
    const { stage } = running(probePatch({}))
    setStageParam(stage, 'p', 'seed', Number.NaN)
    runStage(stage)
    expect(seen).toEqual([{ seed: 1, latched: 0, reseeded: false }])
  })
})
