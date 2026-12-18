import { describe, expect, it } from 'vitest'
import { nodeDefinitions } from '../../src/core/dsp'
import { BUILD_UNITS_PER_BLOCK } from '../../src/core/engine'
import { SLICE_BUDGETS, VOICE80_SHAPE, measureNodeBuilds, measurePool, measureRealSlices, measureReplay, measureSlices, oscillatorsPatch, withCollections } from './cpu-build-slices'
import { voice80Patch } from './patches'
import { measuredRow } from './timing'

/* The slice runner's own code (`cpu-build-slices.ts`); the measurement runs only under `npm run measure`. */

describe('the slice runner', () => {
  it('runs the worklet’s budget, half it and twice it', () => {
    expect(SLICE_BUDGETS).toEqual([BUILD_UNITS_PER_BLOCK / 2, BUILD_UNITS_PER_BLOCK, BUILD_UNITS_PER_BLOCK * 2])
  })

  it('times every slice of a build, its install and its start, with its units and its slices', () => {
    const row = measureSlices(10, { count: 2, lanes: 2 }, 2)
    expect(row).toMatchObject({ id: 'build/slice/flagship/2x2@10', unit: 'ms/slice', budget: 10 })
    expect(row.trials).toHaveLength(2 * row.slices)
    // Its voices after the install too (I4a step 4): the slices the units give.
    expect(row.slices).toBeGreaterThanOrEqual(Math.ceil(row.units / 10))
    expect(row.slices).toBe(row.unitBlocks)
    expect(row.installSlices).toBeLessThan(row.slices)
    expect(row.unitMicros).toBeGreaterThan(0)
    expect(row.installMs).toBeGreaterThan(0)
    expect(row.p99).toBeGreaterThanOrEqual(row.p90)
    // No step of the flagship's build is bigger than one of its nodes' creates.
    expect(row.largestStep).toBeLessThanOrEqual(10)
  })

  it('builds every plan of the shipped content, after the warming as the worklet warms or cold', () => {
    const spans: number[] = []
    const warm = measureRealSlices(48, true, spans)
    expect(warm).toMatchObject({ id: 'build/slice/real@48', unit: 'ms/slice', budget: 48, warm: true })
    expect(warm.warmMs).toBeGreaterThan(0)
    expect(warm.plans).toBeGreaterThan(50)
    expect(warm.trials.length).toBeGreaterThanOrEqual(warm.plans)
    expect(spans).toHaveLength(2 * warm.trials.length)
    const cold = measureRealSlices(48, false)
    expect(cold).toMatchObject({ id: 'build/slice/real-cold@48', warm: false, warmMs: 0, plans: warm.plans })
    expect(cold.trials).toHaveLength(warm.trials.length)
  })

  it('tells the slices a collection fell in from the others, and lists each collection with its kind, length and slice', () => {
    // Three slices, 0-1, 2-4 and 5-5.5 ms; one collection in the second.
    const row = { ...measuredRow('build/slice/real@48', 'ms/slice', [1, 2, 0.5], 1), budget: 48, warm: true, warmMs: 1, plans: 1, p90: 2, p99: 2, max: 2, largestStep: 0, installMaxMs: 0 }
    const split = withCollections(row, [0, 1, 2, 4, 5, 5.5], [3, 3.5, 4.2, 4.4], [1, 4])
    expect(split).toMatchObject({ collected: 1, p99Uncollected: 1, maxUncollected: 1 })
    expect(split.collections).toEqual([{ kind: 'minor', ms: 0.5, slice: 1 }, { kind: 'major', ms: expect.closeTo(0.2, 9), slice: -1 }])
    // A collection in every slice: nothing left to read, said as NaN.
    const all = withCollections(row, [0, 1, 2, 4, 5, 5.5], [0.5, 5.2])
    expect(all.collected).toBe(row.trials.length)
    expect(all.p99Uncollected).toBeNaN()
    expect(all.maxUncollected).toBeNaN()
  })

  it('builds the 80-node voice at 32 voices within the worklet’s budget, in the blocks its units give, the same in two runs (I4a step 4)', () => {
    expect(voice80Patch().nodes).toHaveLength(80)
    const rows = [0, 1].map(() => measureSlices(BUILD_UNITS_PER_BLOCK, VOICE80_SHAPE, 1, 'voice80'))
    for (const row of rows) {
      expect(row).toMatchObject({ id: 'build/slice/voice80/32x1@48', budget: 48 })
      expect(row.largestStep).toBeLessThanOrEqual(BUILD_UNITS_PER_BLOCK)
      expect(row.slices).toBe(row.unitBlocks)
      // 36 voices (32 and the spares) of 80 creates, their joins and the install, packed at most 48 a block: a few blocks over the units'
      // share, at most 34.
      expect(row.slices).toBeLessThanOrEqual(Math.ceil(row.units / BUILD_UNITS_PER_BLOCK) + 34)
      // Installed after its first voice: about two blocks, where the whole build is some sixty.
      expect(row.installSlices).toBeLessThan(5)
    }
    expect(rows[1]).toMatchObject({ units: rows[0]!.units, slices: rows[0]!.slices, installSlices: rows[0]!.installSlices })
  })

  it('builds the oscillators patch, and plays a set of every parameter onto a new instrument', () => {
    expect(oscillatorsPatch(3).nodes.filter((node) => node.type === 'oscillator')).toHaveLength(3)
    expect(measureSlices(10, { count: 1, lanes: 1 }, 1, 'oscillators')).toMatchObject({ id: 'build/slice/oscillators/1x1@10' })
    const replay = measureReplay({ count: 2, lanes: 2 }, 'flagship', 2)
    expect(replay).toMatchObject({ id: 'build/replay/flagship/2x2', unit: 'ms/replay' })
    expect(replay.sets).toBeGreaterThan(20)
  })

  it('reports every node type’s create, its units and what it declares', () => {
    const rows = measureNodeBuilds(3, 1, 2, 2)
    expect(rows.map((row) => row.type)).toEqual(nodeDefinitions.map((definition) => definition.type))
    expect(rows.find((row) => row.type === 'delay')).toMatchObject({ id: 'build/node/delay', unit: 'µs/create', declared: 9 })
    expect(rows.every((row) => row.units >= 1)).toBe(true)
  })

  it('allocates the pool at a shape and writes it once', () => {
    const row = measurePool({ count: 2, lanes: 2 }, 2)
    expect(row).toMatchObject({ id: 'build/pool/flagship/2x2', unit: 'ms/alloc' })
    expect(row.bytes).toBeGreaterThan(8 * 128 * 4)
  })
})
