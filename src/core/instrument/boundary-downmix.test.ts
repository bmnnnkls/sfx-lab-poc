import { describe, expect, it } from 'vitest'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { Instrument } from './instrument'
import { createNonFiniteCount } from './sanitize'

/*
 * A voice output wider than the voice→shared boundary it crosses (ADR-0006 rule 3; I3a step 3, until step 4 makes the
 * boundaries N channels): the shared stage hears the table's downmix of it, `(L + R) · 0.5` for stereo, never its first channel
 * alone, both through an audio input (a `sum` boundary) and through a parameter socket (a `newest` one). The reference
 * downmixes inside the voice instead, through a gain fixed at 1 channel (the plan's sum, `downmixInto`'s arithmetic), so the
 * two instruments must agree bit for bit.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128
const BLOCKS = 100

const instrumentOf = (patch: Patch) => new Instrument(patch, SAMPLE_RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())

/** `blocks` of the instrument's output after a note-on. */
const render = (patch: Patch): Float32Array => {
  const instrument = instrumentOf(patch)
  instrument.noteOn(57, 1)
  const out = new Float32Array(BLOCKS * BLOCK)
  for (let block = 0; block < BLOCKS; block++) out.set(instrument.render(BLOCK).subarray(0, BLOCK), block * BLOCK)
  return out
}

const bits = (view: Float32Array): number[] => Array.from(new Uint32Array(view.buffer, view.byteOffset, view.length))
const rms = (view: Float32Array): number => Math.sqrt(view.reduce((sum, frame) => sum + frame * frame, 0) / view.length)

/** The voice's oscillator panned, its stereo output crossing into the shared stage, or first downmixed in the voice (`downmixed`). */
const voiceIntoShared = (pan: number, downmixed: boolean, into: 'sum' | 'newest'): Patch => {
  const voice: Array<{ id: string; type: string; params?: Record<string, number> }> = [
    { id: 'n', type: 'note' },
    { id: 'osc', type: 'oscillator' },
    { id: 'p', type: 'pan', params: { pan } },
    ...(downmixed ? [{ id: 'm', type: 'gain', params: { gain: 1 } }] : []),
  ]
  const voiceWires = ['n.frequency>osc.freq', 'osc.out>p.in', ...(downmixed ? ['p.out>m.in'] : [])]
  const crossing = downmixed ? 'm.out' : 'p.out'
  const patch =
    into === 'sum'
      ? noteGraphFrom([...voice, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'out', type: 'output' }], [...voiceWires, `${crossing}>d.in`, 'd.out>out.in'])
      : // A shared Add after an unwired delay (shared, so the Add is too): 0 + its `b`, which the newest voice's signal sets.
        noteGraphFrom([...voice, { id: 'd', type: 'delay' }, { id: 'a', type: 'add' }, { id: 'out', type: 'output' }], [...voiceWires, 'd.out>a.a', `${crossing}>a.param:b`, 'a.out>out.in'])
  return downmixed ? { ...patch, nodes: patch.nodes.map((node) => (node.id === 'm' ? { ...node, channels: 1 } : node)) } : patch
}

describe('a stereo voice output into the shared stage', () => {
  for (const into of ['sum', 'newest'] as const) {
    it(`is heard as the table's downmix through a ${into} boundary, bit for bit, hard left, centre and hard right`, () => {
      const heard = [-1, 0, 1].map((pan) => {
        const wide = render(voiceIntoShared(pan, false, into))
        const reference = render(voiceIntoShared(pan, true, into))
        expect(bits(wide), `pan ${pan}`).toEqual(bits(reference))
        return rms(wide)
      })
      // Hard right is heard (its first channel alone was silent), and hard left no louder than hard right: the downmix is symmetric.
      expect(heard[2]).toBeGreaterThan(0.05)
      expect(heard[0]).toBeCloseTo(heard[2]!, 6)
    })
  }
})

describe('a voice whose only audio crosses the boundary wider than one channel', () => {
  it('stays alive while it still sounds after its release: the silence check reads the downmix, not the first channel alone', () => {
    // Hard right: the pan's first channel is silent, its downmix is not. The envelope's 2 s release keeps it sounding.
    const patch = noteGraphFrom(
      [
        { id: 'n', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'env', type: 'envelope', params: { release: 2 } },
        { id: 'g', type: 'gain' },
        { id: 'p', type: 'pan', params: { pan: 1 } },
        { id: 'd', type: 'delay', params: { mix: 0 } },
        { id: 'out', type: 'output' },
      ],
      ['n.frequency>osc.freq', 'n.gate>env.gate', 'osc.out>g.in', 'env.out>g.cv', 'g.out>p.in', 'p.out>d.in', 'd.out>out.in'],
    )
    const instrument = instrumentOf(patch)
    instrument.noteOn(57, 1)
    for (let block = 0; block < 40; block++) instrument.render(BLOCK)
    instrument.noteOff(57)
    let heard = 0
    for (let block = 0; block < 100; block++) heard = Math.max(heard, rms(instrument.render(37).subarray(0, 37)))
    expect(instrument.activeVoiceCount).toBe(1)
    expect(heard).toBeGreaterThan(0.01)
  })
})

describe('a voice output of four channels into the shared stage', () => {
  /**
   * The panned oscillator through a gain fixed at 4 in the voice (the pan's two channels widened by the table, L, R, 0, 0),
   * crossing into a shared delay or a shared Add's `b`; or (`reference`) first downmixed in the voice by a gain fixed at 1.
   */
  const fourInVoice = (into: 'sum' | 'newest', reference: boolean): Patch => {
    const voice: Array<{ id: string; type: string; params?: Record<string, number> }> = [
      { id: 'n', type: 'note' },
      { id: 'osc', type: 'oscillator' },
      { id: 'p', type: 'pan', params: { pan: 0.6 } },
      { id: 'q', type: 'gain', params: { gain: 1 } },
      ...(reference ? [{ id: 'r', type: 'gain', params: { gain: 1 } }] : []),
    ]
    const wires = ['n.frequency>osc.freq', 'osc.out>p.in', 'p.out>q.in', ...(reference ? ['q.out>r.in'] : [])]
    const crossing = reference ? 'r.out' : 'q.out'
    const patch =
      into === 'sum'
        ? noteGraphFrom([...voice, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'out', type: 'output' }], [...wires, `${crossing}>d.in`, 'd.out>out.in'])
        : noteGraphFrom([...voice, { id: 'd', type: 'delay' }, { id: 'a', type: 'add' }, { id: 'out', type: 'output' }], [...wires, 'd.out>a.a', `${crossing}>a.param:b`, 'a.out>out.in'])
    return { ...patch, nodes: patch.nodes.map((node) => (node.id === 'q' ? { ...node, channels: 4 } : node.id === 'r' ? { ...node, channels: 1 } : node)) }
  }

  for (const into of ['sum', 'newest'] as const) {
    it(`crosses a ${into} boundary as the table's downmix (the discrete rule, through the taps), bit for bit with one downmixed in the voice`, () => {
      const wide = render(fourInVoice(into, false))
      const reference = render(fourInVoice(into, true))
      expect(bits(wide)).toEqual(bits(reference))
      expect(rms(wide)).toBeGreaterThan(0.05)
    })
  }
})

