import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { hasChannelOverride, nodeDefinitions, requireNodeDefinition } from '../../src/core/dsp'
import { VELOCITY, VELOCITY_DONE, VELOCITY_FROM } from '../../src/core/dsp/voice-facts'
import { RING_BLOCKS, TRIAL_BLOCKS, caseOf, combCases, envelopeCases, filterCases, lfoCases, nodeCases, nodeContext, ringFor, trialBlocks, waveformCases, wiredCases } from './cpu-nodes'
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

  it('runs the envelope with its curves at 1 and −1 and with `velocity` 1 on a ramping velocity, full rate and in block mode, after the others: the plain row has none of them', () => {
    const envelopes = envelopeCases()
    expect(envelopes.map((nodeCase) => nodeCase.id)).toEqual(['node/envelope/curves=1', 'node/envelope/curves=-1', 'node/envelope/velocity-ramp', 'node/envelope/velocity-ramp/block'])
    expect(envelopes.map((nodeCase) => nodeCase.ctx.hop)).toEqual([1, 1, 1, 128])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/envelope')!
    // A second and 110 blocks: every stage passed, and the last block in the release (the gate falls 0.25 s into each half second).
    plain.run(RING_BLOCKS + 110)
    for (const nodeCase of envelopes.slice(0, 3)) {
      nodeCase.run(RING_BLOCKS + 110)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
    // The ramp case takes the ramping path: its voice is mid-ramp at every block (the fact never arrives), and its output is not
    // that of the same case with the velocity held at the ramp's target (the plain context's voice, 0.8).
    const ramp = envelopes[2]!
    const facts = ramp.ctx.voice!
    expect([facts[VELOCITY_FROM], facts[VELOCITY], facts[VELOCITY_DONE]]).toEqual([0.2, 0.8, 0])
    const arrived = caseOf(requireNodeDefinition('envelope'), false, nodeContext(), {}, undefined, 'normal', { velocity: 1 })
    expect(arrived.ctx.voice![VELOCITY]).toBe(0.8)
    arrived.run(RING_BLOCKS + 110)
    expect(Array.from(ramp.outputs[0]!)).not.toEqual(Array.from(arrived.outputs[0]!))
    // In block mode one frame a call, the gate read at it: over a second of blocks the level rises and falls.
    const block = envelopes[3]!
    const levels = new Set<number>()
    for (let b = 0; b < RING_BLOCKS; b++) {
      block.run(1)
      levels.add(block.outputs[0]![0]!)
    }
    expect(block.finite).toBe(true)
    expect(levels.size).toBeGreaterThan(50)
  })

  it('runs the LFO smooth, in one-shot, with a fade and in block mode, after the others: the plain row has none of them', () => {
    const lfos = lfoCases()
    expect(lfos.map((nodeCase) => nodeCase.id)).toEqual(['node/lfo/smooth', 'node/lfo/one-shot', 'node/lfo/fade', 'node/lfo/block'])
    expect(lfos.map((nodeCase) => nodeCase.ctx.hop)).toEqual([1, 1, 1, 128])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/lfo')!
    // A second and 50 blocks: the last block a little after a rise of the 2 Hz gate.
    plain.run(RING_BLOCKS + 50)
    for (const nodeCase of lfos.slice(0, 3)) {
      nodeCase.run(RING_BLOCKS + 50)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
    // One-shot holds: over a second of blocks, many end on the same value as the block before.
    const oneShot = lfos[1]!
    let same = 0
    let before = Number.NaN
    for (let b = 0; b < RING_BLOCKS; b++) {
      oneShot.run(1)
      if (oneShot.outputs[0]![127] === before) same++
      before = oneShot.outputs[0]![127]!
    }
    expect(same).toBeGreaterThan(100)
    // In block mode one frame a call: over a second of blocks the sine moves through its range.
    const block = lfos[3]!
    const levels = new Set<number>()
    for (let b = 0; b < RING_BLOCKS; b++) {
      block.run(1)
      levels.add(block.outputs[0]![0]!)
    }
    expect(block.finite).toBe(true)
    expect(levels.size).toBeGreaterThan(300)
  })

  it('runs the comb with a pick position and a pitch gliding on a buffer, after the others: the plain row has neither', () => {
    const combs = combCases()
    expect(combs.map((nodeCase) => nodeCase.id)).toEqual(['node/comb/position', 'node/comb/glide'])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/comb')!
    plain.run(RING_BLOCKS + 3)
    for (const nodeCase of combs) {
      nodeCase.run(RING_BLOCKS + 3)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
    // The glide's pitch is a buffer that jumps an octave inside every block: the read is re-aimed twice a block and is never at rest
    // at a block's end (at rest its three stages, `comb.node.ts`'s state at 1, 3 and 4, are on its target at 2, `still`).
    const glide = combs[1]!
    expect(glide.copies[0]!.frame.buffers.some((buffer) => buffer !== null)).toBe(true)
    const state = (glide.copies[0]!.dsp as unknown as { state: Float64Array }).state
    expect(state[1] === state[2] && state[3] === state[2] && state[4] === state[2]).toBe(false)
  })

  it('runs the oscillator as a saw and as a pulse at width 0.5, after the others: the plain row is a sine', () => {
    const waves = waveformCases()
    expect(waves.map((nodeCase) => nodeCase.id)).toEqual(['node/oscillator/saw', 'node/oscillator/pulse'])
    const oscillator = requireNodeDefinition('oscillator')
    const at = (id: string) => oscillator.params.findIndex((spec) => spec.id === id)
    expect(oscillator.params[at('waveform')]?.options).toEqual(['sine', 'saw', 'pulse', 'triangle'])
    expect(waves.map((nodeCase) => nodeCase.copies[0]!.frame.values[at('waveform')])).toEqual([1, 2])
    expect(waves[1]!.copies[0]!.frame.values[at('width')]).toBe(0.5)
    const unconnected = { pm: 'unconnected', fm: 'unconnected', sync: 'unconnected' }
    expect(waves.map((nodeCase) => nodeCase.row.inputs)).toEqual([unconnected, unconnected])
    const plain = cases.find((nodeCase) => nodeCase.id === 'node/oscillator')!
    plain.run(RING_BLOCKS)
    for (const nodeCase of waves) {
      nodeCase.run(RING_BLOCKS)
      expect(nodeCase.finite, nodeCase.id).toBe(true)
      expect(Array.from(nodeCase.outputs[0]!), nodeCase.id).not.toEqual(Array.from(plain.outputs[0]!))
    }
    // The waves are the ones asked for: a block of the pulse (128 frames at 220 Hz, about 218 a cycle) sits on its two levels but
    // for the few frames the correction moves around an edge (7 to 14 values a block over a second of them), where every frame of
    // the saw's differs (128).
    const levels = (nodeCase: (typeof waves)[number]) => new Set(nodeCase.outputs[0]!).size
    expect(levels(waves[1]!)).toBeLessThan(20)
    expect(levels(waves[0]!)).toBeGreaterThan(100)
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
