import { describe, expect, it, vi } from 'vitest'
import type { DspNode } from '../../src/core/dsp'
import { dormancyWalks } from '../../src/core/instrument'
import { dormancyOf } from '../../src/core/instrument/dormancy'
import { PairCase, RETURN_SILENT_BLOCKS, RETURN_SOUND_BLOCKS, ReturnCase, VOICE_BRANCH, VoicePairCase, dormancyPairs, paired, returnPatch, soundingCopies, voicePairPatch, walkInstrument } from './cpu-dormancy'

/*
 * The dormancy harness's cases do what their rows say (`cpu-dormancy.ts`): in each pair the branch never runs once the heavy graph has run
 * its first block, and the two patches play the same, bit for bit; the walk's instrument walks at a chord's note-on (its bound switch) and
 * when its Level is switched. The timing itself runs only under `npm run measure`.
 */

const sameBits = (a: Float32Array, b: Float32Array): boolean => Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength))

describe('the dormancy pairs', () => {
  for (const pair of dormancyPairs()) {
    it(`${pair.id}: the patches play the same from the second block; the branch runs no block after the first`, () => {
      const heavy = new PairCase(`${pair.id}/with-branch`, pair.heavy)
      const light = new PairCase(`${pair.id}/without`, pair.light)
      const stage = heavy.graph.running().stage
      heavy.run(1)
      light.run(1)
      const spies = pair.asleep.flatMap((id) => (stage.byId.get(id)!.runs as DspNode[]).map((run) => vi.spyOn(run, 'process')))
      expect(spies.length).toBe(pair.asleep.length)
      for (let block = 1; block < 200; block++) {
        heavy.run(1)
        light.run(1)
        expect(sameBits(heavy.last.subarray(0, 128), light.last.subarray(0, 128)), `block ${block}`).toBe(true)
      }
      // The walk at the first block's end applies from the second: a dormant node stops at once, the reverb too (it wakes reset).
      const ran = spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
      expect(ran).toBe(0)
      const late = spies.map((spy) => spy.mock.calls.length)
      heavy.run(50)
      expect(spies.map((spy) => spy.mock.calls.length)).toEqual(late)
    })
  }
})

describe('the sleeping return', () => {
  it('given noise and then silence, its reverb sleeps before the timed part and never runs in it; the empty return has nothing that listens', () => {
    const heavy = new ReturnCase('with-reverb', returnPatch(true))
    const light = new ReturnCase('empty', returnPatch(false))
    const stage = heavy.graph.running().stage
    const reverb = stage.byId.get('rev')!
    const spies = (reverb.runs as DspNode[]).map((run) => vi.spyOn(run, 'process'))
    heavy.sound(RETURN_SOUND_BLOCKS)
    expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(RETURN_SOUND_BLOCKS * spies.length)
    heavy.run(RETURN_SILENT_BLOCKS)
    expect(dormancyOf(stage, stage.nodes.indexOf(reverb))).toBe('sleeping')
    const ran = spies.map((spy) => spy.mock.calls.length)
    heavy.run(300)
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual(ran)
    // The empty return scans nothing: no node of it can stop by silence.
    expect(light.graph.running().stage.silence).toBeNull()
    expect(stage.silence).not.toBeNull()
  })
})

describe('the voice-stage pair', () => {
  it('the branch\'s voice nodes never run in any copy from their second block, its shared reverb neither, and the instruments play the same', () => {
    const heavy = new VoicePairCase('heavy', voicePairPatch(true))
    const light = new VoicePairCase('light', voicePairPatch(false))
    // The masks apply from the second block: the walk at the first block's end, the shared stage's before the voices'.
    heavy.run(1)
    light.run(1)
    const running = heavy.instrument.running()
    const copies = soundingCopies(heavy.instrument).flat()
    expect(copies.length).toBe(8 * 4)
    const nodes = [...copies.flatMap((copy) => VOICE_BRANCH.map((id) => copy.byId.get(id)!)), running.shared.byId.get('v_rev')!]
    const spies = nodes.flatMap((each) => (each.runs as DspNode[]).map((run) => vi.spyOn(run, 'process')))
    for (let block = 0; block < 100; block++) {
      heavy.run(1)
      light.run(1)
      expect(sameBits(heavy.last.subarray(0, 128), light.last.subarray(0, 128)), `block ${block}`).toBe(true)
    }
    expect(spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0)).toBe(0)
  })
})

describe('a pair\'s figure', () => {
  const row = (trials: number[]) => ({ id: 'x', unit: 'us/block', median: 0, spread: 0, trials })
  it('is the median of the paired differences, its floor their spread: a steady offset is outside it however the machine drifts, and a heavy patch that measures faster is within it', () => {
    // The machine drifts by 20 across the trials; the heavy patch is 9 above the light one in each, give or take a quarter.
    const light = [380, 384, 388, 392, 396, 400, 396, 392, 388]
    const steady = paired(row(light.map((value, k) => value + 9 + (k % 2 === 0 ? 0.25 : -0.25))), row(light))
    expect(steady.aboveLight).toBe(9.25)
    expect(steady.floor).toBe(0.5)
    expect(steady.withinFloor).toBe(false)
    // No offset: the differences straddle 0.
    const none = paired(row(light.map((value, k) => value + (k % 3) - 1)), row(light))
    expect(none.aboveLight).toBe(0)
    expect(none.withinFloor).toBe(true)
    // Faster by 14 in every trial: within.
    const faster = paired(row(light.map((value) => value - 14)), row(light))
    expect(faster.aboveLight).toBe(-14)
    expect(faster.withinFloor).toBe(true)
  })
})

describe('the walk\'s instrument', () => {
  it('walks at a chord\'s note-on (a switch bound to the velocity) and when its Level is switched; with the walks off it never walks', () => {
    const walked = walkInstrument('walk')
    const before = dormancyWalks()
    for (const pitch of [48, 52, 55]) walked.noteOn(pitch, 0.8)
    walked.render(128)
    walked.render(128)
    expect(soundingCopies(walked).length).toBe(3)
    expect(dormancyWalks() - before).toBe(3 * 4)
    const still = walkInstrument('static')
    const quiet = dormancyWalks()
    for (const pitch of [48, 52, 55]) still.noteOn(pitch, 0.8)
    for (let block = 0; block < 10; block++) still.render(128)
    expect(dormancyWalks() - quiet).toBe(0)
  })
})
