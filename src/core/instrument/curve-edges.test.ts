import { describe, expect, it } from 'vitest'
import { MAX_BLOCK_FRAMES } from '../dsp'
import { noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Automation } from './automation'
import { instantiateStage, runStage, stageContext } from './executor'
import { compileGraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { bufferKey } from './stages'

/*
 * The edges of an automation curve (ADR-0005, ADR-0003 rule 4): a curve that ends in frames that are not numbers, and a
 * curve that covers fewer frames than a full block, as the engine hands one when it splits a block at an event.
 */

const RATE = 48000
const FRAMES = MAX_BLOCK_FRAMES

/**
 * A control (a node that holds the last finite value it was given) with a curve on its value. Block mode off: the tests read
 * every frame the node renders into an output nothing reads, which block mode would render as one frame (ADR-0005). It reaches a
 * *Track out*, so a sink hears it (a node no sink reads does not run, ADR-0008 rule 7).
 */
const running = () => {
  const patch = noteGraphFrom([{ id: 'k', type: 'control', params: { value: 0.5 } }, { id: 'out', type: 'trackOut' }], ['k.out>out.in'])
  const plan = compileGraphPlan(patch, { sampleRate: RATE, blockMode: false })
  const pool = new BufferPool(plan.graphFrames, 0, 0)
  const stage = instantiateStage(plan.stage, plan.buffers, pool, stageContext(RATE, new SampleBank()))
  const automation = new Automation([[plan.stage, [stage]]], plan.buffers, pool)
  const output = pool.channel(plan.buffers[plan.outputs.get(bufferKey('k', 'out'))!] as PlanBuffer, 0)
  const node = stage.byId.get('k')!
  return { stage, automation, output, node }
}

/** Where the curve of a `control` lands: its `value` is the first parameter. */
const VALUE = 'value'

describe('a curve that ends in frames that are not numbers', () => {
  const ramp = (frames: number, finite: number) => Float64Array.from({ length: frames }, (_, i) => (i < finite ? 0.2 + i * 0.005 : Number.NaN))

  it('the node keeps the last finite frame through the NaN ones, and holds it after the curve', () => {
    const { stage, automation, output, node } = running()
    stage.context.frames = FRAMES
    const curve = ramp(FRAMES, 100)
    automation.set('k', VALUE, curve)
    runStage(stage)
    const last = Math.fround(curve[99]!)
    expect(node.values[0]).toBe(last)
    expect(output[99]).toBe(last)
    for (let i = 100; i < FRAMES; i++) expect(output[i], `frame ${i}`).toBe(last)
    automation.clear()
    runStage(stage)
    expect(node.buffers[0]).toBeNull()
    for (let i = 0; i < FRAMES; i++) expect(output[i], `after, frame ${i}`).toBe(last)
  })

  it('a curve of nothing but NaN leaves the value the node had', () => {
    const { stage, automation, output, node } = running()
    stage.context.frames = FRAMES
    automation.set('k', VALUE, ramp(FRAMES, 0))
    runStage(stage)
    expect(node.values[0]).toBe(0.5)
    expect(Array.from(output.subarray(0, FRAMES)).every((value) => value === 0.5)).toBe(true)
  })

  it('an infinite last frame counts as not a number', () => {
    const { stage, automation, node } = running()
    stage.context.frames = FRAMES
    const curve = ramp(FRAMES, FRAMES)
    curve[FRAMES - 1] = Number.POSITIVE_INFINITY
    automation.set('k', VALUE, curve)
    runStage(stage)
    expect(node.values[0]).toBe(Math.fround(curve[FRAMES - 2]!))
  })
})

describe('a curve shorter than a block', () => {
  it('a block split at an event runs the frames it has: the node sees the curve, and the value held is its last frame', () => {
    const { stage, automation, output, node } = running()
    stage.context.frames = 40
    const curve = Float64Array.from({ length: 40 }, (_, i) => 0.3 + i * 0.01)
    automation.set('k', VALUE, curve)
    runStage(stage)
    for (let i = 0; i < 40; i++) expect(output[i], `frame ${i}`).toBe(Math.fround(curve[i]!))
    expect(node.values[0]).toBe(Math.fround(curve[39]!))
    automation.clear()
    runStage(stage)
    for (let i = 0; i < 40; i++) expect(output[i], `after, frame ${i}`).toBe(Math.fround(curve[39]!))
  })

  it('a longer curve after a shorter one overwrites all of it; frames the first did not cover are not read as part of it', () => {
    const { stage, automation, output, node } = running()
    stage.context.frames = 40
    automation.set('k', VALUE, new Float64Array(40).fill(0.9))
    runStage(stage)
    automation.clear()
    stage.context.frames = FRAMES
    const long = Float64Array.from({ length: FRAMES }, (_, i) => 0.1 + i * 0.001)
    automation.set('k', VALUE, long)
    runStage(stage)
    for (let i = 0; i < FRAMES; i++) expect(output[i], `frame ${i}`).toBe(Math.fround(long[i]!))
    expect(node.values[0]).toBe(Math.fround(long[FRAMES - 1]!))
  })

  it('a curve that covers fewer frames than the block runs finite: the frames past it hold what the buffer held', () => {
    const { stage, automation, output } = running()
    stage.context.frames = FRAMES
    automation.set('k', VALUE, new Float64Array(10).fill(0.7))
    runStage(stage)
    expect(Array.from(output.subarray(0, FRAMES)).every(Number.isFinite)).toBe(true)
    for (let i = 0; i < 10; i++) expect(output[i]).toBe(Math.fround(0.7))
  })
})
