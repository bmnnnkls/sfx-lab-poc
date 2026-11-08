import { describe, expect, it, vi } from 'vitest'
import { TrackRuntime } from '../../src/core/engine/track-runtime'
import { DROP, type Window, allocRow, automationScene, exampleScene, measureWindow, noNotesScene, stealScene } from './alloc'

/*
 * The probe against code whose allocation is known. The measure file renders the engine; this renders almost nothing
 * (the last test, 60 blocks of two one-track projects). What an array costs in bytes depends on the V8 version (an array of 1 000
 * numbers read 8 310 bytes on Node 22 where Node 24 read under 8 200), and whether a window collects depends on the size of
 * the young generation, so nothing here asserts a size or a collection count that the allocator does not force: the tests compare
 * one allocator with another (twice as many arrays a block reads twice the bytes) and with what the elements alone must take.
 */

/** Keeps the allocated arrays reachable, so that the optimiser cannot drop them. */
let sink: unknown

/** Code is measured warm, as the harness measures it: the interpreter boxes numbers that optimised code keeps in registers. */
const warm = (run: (blocks: number) => void): ((blocks: number) => void) => {
  run(3000)
  return run
}

/** A block that makes `arrays` arrays of 100 numbers: 800 bytes of elements each, and a header whose size the V8 version decides. */
const allocator = (arrays: number): ((blocks: number) => void) =>
  warm((blocks) => {
    for (let i = 0; i < blocks; i++) for (let j = 0; j < arrays; j++) sink = new Array(100).fill(i)
  })

const perBlock = (window: Window): number => window.bytes / window.measuredBlocks

describe('allocation probe', () => {
  it('reads 0 bytes and no collections for code that allocates nothing', async () => {
    let total = 0
    const run = warm((blocks) => {
      for (let i = 0; i < blocks * 128; i++) total = (total + i) | 0
    })
    // The optimiser or the loader now and then puts a few hundred bytes into a window (a loaded machine more often): code that
    // allocates does it in every window, so the quietest of three is the one that counts.
    const windows = [await measureWindow(run, 1125), await measureWindow(run, 1125), await measureWindow(run, 1125)]
    expect(total).not.toBe(0)
    expect(windows.map((window) => window.blocks)).toEqual([1125, 1125, 1125])
    expect(Math.min(...windows.map((window) => Math.abs(window.bytes)))).toBe(0)
    expect(windows.map((window) => window.collections)).toEqual([0, 0, 0])
  })

  it('reads at least what the elements take, and twice as much for twice the arrays', async () => {
    const few = await measureWindow(allocator(50), 1125)
    const many = await measureWindow(allocator(100), 1125)
    expect(perBlock(few)).toBeGreaterThanOrEqual(50 * 800)
    expect(perBlock(many) / perBlock(few)).toBeGreaterThan(1.98)
    expect(perBlock(many) / perBlock(few)).toBeLessThan(2.02)
    expect(sink).toBeDefined()
  })

  it('measures a window that collects from the chunks no collection touched, and replays it when it can', async () => {
    const allocate = allocator(100)
    const chunked = await measureWindow(allocate, 1125)
    expect(chunked.collections).toBeGreaterThan(0)
    expect(chunked.measuredBlocks).toBeGreaterThan(0)
    expect(chunked.measuredBlocks).toBeLessThan(chunked.blocks)
    // Against the same allocator at half the rate, which also collects: the ratio is the allocator's, not the chunking's.
    const half = await measureWindow(allocator(50), 1125)
    expect(perBlock(chunked) / perBlock(half)).toBeGreaterThan(1.98)
    expect(perBlock(chunked) / perBlock(half)).toBeLessThan(2.02)
    // The chunked pass runs what `replay` gives it and not the runner it replaces.
    let direct = 0
    let replayed = 0
    const window = await measureWindow(
      (blocks) => {
        direct += blocks
        allocate(blocks)
      },
      1125,
      () => (blocks) => {
        replayed += blocks
        allocate(blocks)
      },
    )
    expect(window.collections).toBeGreaterThan(0)
    expect(direct).toBe(1125)
    expect(replayed).toBe(1125)
  })

  it('makes a row of the trials: the medians decide clean, the trials stay beside them', () => {
    const window = (bytes: number, collections = 0): Window => ({ blocks: 1125, measuredBlocks: 1125, bytes, arrayBufferBytes: 0, collections, rendered: 1125 })
    const row = allocRow('alloc/node/x', [window(1125 * 16), window(1125 * 16), window(1125 * 20, 1)])
    expect(row).toMatchObject({ id: 'alloc/node/x', unit: 'bytes/block', median: 16, bytesPerBlock: 16, collections: 0, clean: false })
    expect(row.trials).toEqual([16, 16, 20])
    expect(allocRow('alloc/node/y', [window(0), window(0), window(0)])).toMatchObject({ median: 0, clean: true, collectionsPerSecond: 0 })
    // One stray window does not make a clean node dirty (the row's own median says 0), and the trials still show it.
    const stray = allocRow('alloc/node/z', [window(0), window(0), window(5625, 1)])
    expect(stray).toMatchObject({ median: 0, clean: true })
    expect(stray.trials).toEqual([0, 0, 5])
    expect(allocRow('alloc/node/w', [window(0), window(5625), window(5625)]).clean).toBe(false)
    expect(allocRow('alloc/scene/s', [window(10, 6), window(10, 6), window(10, 6)]).collectionsPerSecond).toBe(2)
  })

  it('takes a scene trial as a whole number of the scene\'s loop, worked out from its longest launched clip', () => {
    // Drop: 16 beats at 125 BPM, 7.68 s. The other two: 4 beats at 120 BPM, 2 s.
    const drop = exampleScene(DROP.project, DROP.scene)
    expect([drop.loopBlocks, drop.trialBlocks]).toEqual([2880, 2880])
    for (const scene of [stealScene(), automationScene()]) expect([scene.loopBlocks, scene.trialBlocks]).toEqual([750, 1500])
  })

  it('advances a second engine to the same block, which then renders the same audio', () => {
    for (const scene of [automationScene(), stealScene()]) {
      scene.run(60)
      const fork = scene.forkAt(40)
      fork.run(20)
      expect(fork.position).toBe(60)
      expect(Array.from(fork.lastBlock)).toEqual(Array.from(scene.lastBlock))
      expect(Math.max(...scene.lastBlock.map(Math.abs))).toBeGreaterThan(0)
    }
  })

  it('schedules no note event in the no-notes scene after its first blocks, and sounds all the same', () => {
    const scene = noNotesScene()
    expect([scene.loopBlocks, scene.trialBlocks]).toEqual([2880, 2880])
    scene.run(10)
    const applied = vi.spyOn(TrackRuntime.prototype as unknown as { apply(event: unknown): void }, 'apply')
    let loudest = 0
    for (let block = 0; block < scene.trialBlocks; block++) {
      scene.run(1)
      for (const sample of scene.lastBlock) loudest = Math.max(loudest, Math.abs(sample))
    }
    expect(applied).not.toHaveBeenCalled()
    expect(loudest).toBeGreaterThan(0.01)
    applied.mockRestore()
  })
})
