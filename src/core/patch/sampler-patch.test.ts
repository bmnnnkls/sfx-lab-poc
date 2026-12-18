import { describe, expect, it } from 'vitest'
import { createNonFiniteCount, instrumentFromPatch } from '../instrument'
import { SampleBank } from '../sample'
import { createSamplerPatch } from './sampler-patch'

describe('a sample added as a track (`createSamplerPatch`)', () => {
  it('binds the Note\'s pitch to the sampler\'s (a wire without a role, I3b step 4) and its gate to the gate', () => {
    const patch = createSamplerPatch('s')
    const id = (type: string) => patch.nodes.find((node) => node.type === type)!.id
    const into = (port: string) => patch.connections.find((wire) => wire.to.node === id('sampler') && wire.to.port === port)
    expect(into('param:pitch')).toMatchObject({ from: { node: id('note'), port: 'pitch' } })
    expect(into('param:pitch')?.role).toBeUndefined()
    expect(into('gate')).toMatchObject({ from: { node: id('note'), port: 'gate' } })
    expect(patch.nodes.find((node) => node.type === 'sampler')?.sampleId).toBe('s')
  })

  it('plays the sample at its original speed on the root (C4) and twice as fast an octave up', () => {
    const bank = new SampleBank()
    const length = 2 ** 16
    bank.set({ id: 's', sampleRate: 48000, channels: [Float32Array.from({ length }, (_, i) => i / length)] })
    /** Where the read is after `blocks` blocks of the note `key`, in frames of the sample (the gain is 0.8). */
    const readAfter = (key: number, blocks: number) => {
      const instrument = instrumentFromPatch(createSamplerPatch('s'), 48000, 1, bank, undefined, undefined, createNonFiniteCount())
      instrument.noteOn(key)
      let last = 0
      for (let block = 0; block < blocks; block++) last = instrument.render(128)[0]![127]!
      return (last / 0.8) * length
    }
    // The Note's gate rises at the note's second frame (its one-frame dip), so the read is a frame behind the frames rendered.
    expect(readAfter(60, 10)).toBeCloseTo(10 * 128 - 2, 1)
    expect(readAfter(72, 10)).toBeCloseTo(2 * (10 * 128 - 2), 1)
  })
})
