import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hasChannelOverride, nodeDefinitions, requireNodeDefinition } from '../../src/core/dsp'
import { RING_BLOCKS, TRIAL_BLOCKS, filterCases, nodeCases, ringFor, trialBlocks, wiredCases } from './cpu-nodes'
import { reportPath, writeReport } from './report'

describe('node cpu harness', () => {
  const cases = nodeCases()

  it('has a case for every registered type, and a stereo one for every type with a stereo toggle', () => {
    const toggled = nodeDefinitions.filter(hasChannelOverride).length
    expect(cases).toHaveLength(nodeDefinitions.length + toggled)
    expect(new Set(cases.map((nodeCase) => nodeCase.id)).size).toBe(cases.length)
    for (const definition of nodeDefinitions) expect(cases.map((nodeCase) => nodeCase.id)).toContain(`node/${definition.type}`)
  })

  it('names what every input port was given', () => {
    const oscillator = cases.find((nodeCase) => nodeCase.id === 'node/oscillator')
    // Its pitch is a parameter since I3b step 5, played at its default (57, 220 Hz): the 220 Hz its `freq` input was fed.
    expect(oscillator?.row.inputs).toEqual({ pm: 'unconnected', fm: 'unconnected', sync: 'unconnected' })
    expect(440 * 2 ** ((requireNodeDefinition('oscillator').params.find((spec) => spec.id === 'pitch')!.default - 69) / 12)).toBe(220)
    expect(cases.find((nodeCase) => nodeCase.id === 'node/envelope')?.row.inputs).toEqual({ gate: 'gate 2 Hz' })
    expect(cases.find((nodeCase) => nodeCase.id === 'node/gain')?.row.inputs).toEqual({ in: 'noise -12 dBFS', cv: 'constant 0.5' })
  })

  it('feeds a gate that rises twice a second, a sine that comes round every 75 blocks and noise that stays', () => {
    const gate = ringFor('gate', 128)
    const high = gate.map((block) => block[0] === 1)
    expect(high.filter((now, i) => now && !high[(i + RING_BLOCKS - 1) % RING_BLOCKS]).length).toBe(2)
    const sine = ringFor('sine', 128)
    expect(sine[75]).toBe(sine[0])
    expect(sine[1]).not.toBe(sine[0])
    expect(Math.max(...(sine[19] as Float32Array))).toBeGreaterThan(0.2)
    expect(Math.max(...(sine[19] as Float32Array))).toBeLessThanOrEqual(10 ** (-12 / 20))
    expect(new Set(ringFor('noise', 256)).size).toBe(RING_BLOCKS)
    expect(ringFor('noise', 128, 0)[0]).not.toEqual(ringFor('noise', 128, 1)[0])
    expect(ringFor('noise', 128, 0)[0]).not.toEqual(ringFor('noise', 128, 0)[1])
    expect(ringFor('noise', 128, 3)).toBe(ringFor('noise', 128, 3))
    expect(Math.max(...ringFor('noise', 128).flatMap((block) => [...block].map(Math.abs)))).toBeLessThanOrEqual(10 ** (-12 / 20))
    expect(ringFor('half', 128)[0]?.every((value) => value === 0.5)).toBe(true)
  })

  it('gives a reset that rises once a second, between the rises of the trigger', () => {
    const rises = (ring: readonly Float32Array[]): number[] => {
      const levels = ring.flatMap((block) => [...block])
      return levels.flatMap((level, i) => (level === 1 && levels[(i + levels.length - 1) % levels.length] === 0 ? [i / 48000] : []))
    }
    expect(rises(ringFor('gate', 128))).toEqual([0, 0.5])
    expect(rises(ringFor('reset', 128))).toEqual([0.25])
  })

  it('leaves the flip-flop, the counter and the divider counting, not held at 0', () => {
    for (const type of ['flipFlop', 'counter', 'divider']) {
      const nodeCase = cases.find((candidate) => candidate.id === `node/${type}`)
      nodeCase?.run(RING_BLOCKS * 2)
      // A divider is only 1 while its clock is high, so look at every block of a second, not at the last.
      let moved = 0
      for (let block = 0; block < RING_BLOCKS; block++) {
        nodeCase?.run(1)
        if (nodeCase?.outputs[0]?.some((value) => value !== 0)) moved++
      }
      expect(moved, type).toBeGreaterThan(RING_BLOCKS / 10)
    }
  })

  it('runs the oscillator with its `fm`, `pm` and `sync` each wired in a case of its own, and at `high`, after the others: the plain row leaves them unconnected', () => {
    const wired = wiredCases()
    expect(wired.map((nodeCase) => nodeCase.id)).toEqual(['node/oscillator/fm', 'node/oscillator/pm', 'node/oscillator/sync', 'node/oscillator/high'])
    const sine = 'sine 220 Hz -12 dBFS'
    expect(wired.map((nodeCase) => nodeCase.row.inputs)).toEqual([
      { pm: 'unconnected', fm: sine, sync: 'unconnected' },
      { pm: sine, fm: 'unconnected', sync: 'unconnected' },
      { pm: 'unconnected', fm: 'unconnected', sync: sine },
      { pm: 'unconnected', fm: 'unconnected', sync: 'unconnected' },
    ])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/oscillator')!
    plain.run(RING_BLOCKS)
    for (const nodeCase of wired) {
      nodeCase.run(RING_BLOCKS)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
  })

  it('runs the filter with its drive, at `res` 1 and at `high`, after the others: the plain row has none of them', () => {
    const filters = filterCases()
    expect(filters.map((nodeCase) => nodeCase.id)).toEqual(['node/filter/drive', 'node/filter/res', 'node/filter/high'])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/filter')!
    plain.run(RING_BLOCKS)
    for (const nodeCase of filters) {
      nodeCase.run(RING_BLOCKS)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
  })

  it('runs a trial of at least the fewest blocks, and longer when the node is cheap', () => {
    expect(trialBlocks(8, TRIAL_BLOCKS)).toBe(TRIAL_BLOCKS)
    expect(trialBlocks(0.04, TRIAL_BLOCKS)).toBe(250_000)
  })

  it('runs every case for a second of blocks without throwing', () => {
    for (const nodeCase of cases) nodeCase.run(RING_BLOCKS)
    expect(cases.every((nodeCase) => nodeCase.finite)).toBe(true)
  })
})

describe('measure report files', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('writes one file per section into the folder', () => {
    dir = mkdtempSync(join(tmpdir(), 'measure-'))
    expect(writeReport(dir, 'nodes', '{"a":1}\n')).toBe(reportPath(dir, 'nodes'))
    expect(readFileSync(join(dir, 'cpu-nodes.json'), 'utf8')).toBe('{"a":1}\n')
  })
})
