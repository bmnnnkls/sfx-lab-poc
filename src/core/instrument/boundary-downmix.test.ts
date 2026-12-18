import { describe, expect, it } from 'vitest'
import { instrumentFromPatch } from './from-patch'
import type { Channels } from '../dsp'
import { type Patch, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * A voice output wider than one channel at the voice→shared boundaries (ADR-0006 rules 3 and 4, I3a step 4): a `sum` boundary
 * carries what reaches it, the voices added channel by channel, so a shared node behind a voice with a *Pan* inside runs at two
 * channels and each voice's placement lands on its own side; a `newest` boundary feeds a parameter table, one channel, and a
 * wider voice output reaches it as the table's downmix, `(L + R) · 0.5` for stereo, never its first channel alone. The
 * `newest` reference downmixes inside the voice instead, through a gain fixed at 1 channel (the plan's sum, `downmixInto`'s
 * arithmetic), so the two instruments must agree bit for bit.
 */

const SAMPLE_RATE = 48000
const BLOCK = 128
const BLOCKS = 100

const instrumentOf = (patch: Patch) => instrumentFromPatch(patch, SAMPLE_RATE, 4, new SampleBank(), undefined, undefined, createNonFiniteCount())

/** `blocks` of every channel of the instrument's output after a note-on at each velocity (one voice each). */
const render = (patch: Patch, velocities: readonly number[] = [1]): Float32Array[] => {
  const instrument = instrumentOf(patch)
  velocities.forEach((velocity, at) => instrument.noteOn(57 + 4 * at, velocity))
  let out: Float32Array[] = []
  for (let block = 0; block < BLOCKS; block++) {
    const channels: Channels = instrument.render(BLOCK)
    if (block === 0) out = channels.map(() => new Float32Array(BLOCKS * BLOCK))
    channels.forEach((channel, c) => (out[c] as Float32Array).set(channel.subarray(0, BLOCK), block * BLOCK))
  }
  return out
}

const bits = (view: Float32Array): number[] => Array.from(new Uint32Array(view.buffer, view.byteOffset, view.length))
const rms = (view: Float32Array): number => Math.sqrt(view.reduce((sum, frame) => sum + frame * frame, 0) / view.length)
/** Equal frame by frame as numbers (a shared delay at `mix` 0 adds +0, which turns a −0 into +0). */
const equal = (a: Float32Array, b: Float32Array): boolean => a.length === b.length && a.every((value, i) => value === b[i])

type Spec = { id: string; type: string; params?: Record<string, number> }

/**
 * Each voice's oscillator through a *Pan* placed by its velocity (0 hard left, 1 hard right, through a *Map range*), the pan's
 * two channels into the Output straight (`voice`), or across a `sum` boundary into a shared *Delay* at `mix` 0, which passes them
 * through (`shared`).
 */
const pannedVoices = (path: 'voice' | 'shared'): Patch => {
  const voice: Spec[] = [
    { id: 'n', type: 'note' },
    { id: 'osc', type: 'oscillator' },
    { id: 'm', type: 'mapRange', params: { outMin: -1, outMax: 1 } },
    { id: 'p', type: 'pan' },
  ]
  const wires = ['n.pitch>osc.param:pitch', 'n.velocity>m.in', 'm.out>p.param:pan', 'osc.out>p.in']
  return path === 'voice'
    ? noteGraphFrom([...voice, { id: 'out', type: 'output' }], [...wires, 'p.out>out.in'])
    : noteGraphFrom([...voice, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'out', type: 'output' }], [...wires, 'p.out>d.in', 'd.out>out.in'])
}

describe('a voice with a Pan inside, across a sum boundary', () => {
  it('reaches the shared stage in two channels, which the instrument outputs: what the voice alone outputs, hard left, centre and hard right', () => {
    const plan = compileInstrumentPlan(pannedVoices('shared'), { sampleRate: SAMPLE_RATE })
    const sum = plan.boundaries.find(({ kind }) => kind === 'sum')
    expect(sum && plan.buffers[sum.target]?.channels).toBe(2)
    expect(plan.shared.nodes.find((node) => node.type === 'delay')?.setups.length).toBe(2) // lifted: one delay per channel
    expect(plan.buffers[plan.mix]?.channels).toBe(2)
    for (const velocity of [0, 0.5, 1]) {
      const shared = render(pannedVoices('shared'), [velocity])
      const voice = render(pannedVoices('voice'), [velocity])
      expect(shared.length, `velocity ${velocity}`).toBe(2)
      expect(equal(shared[0]!, voice[0]!) && equal(shared[1]!, voice[1]!), `velocity ${velocity}`).toBe(true)
    }
    // Hard left is heard on the left alone, hard right on the right alone (the pan's other gain is cos 90°, about 6e-17).
    const [left, right] = render(pannedVoices('shared'), [0])
    expect(rms(left!)).toBeGreaterThan(0.1)
    expect(rms(right!)).toBeLessThan(1e-12)
    const [leftOfRight, rightOfRight] = render(pannedVoices('shared'), [1])
    expect(rms(rightOfRight!)).toBeGreaterThan(0.1)
    expect(rms(leftOfRight!)).toBeLessThan(1e-12)
  })

  it("adds the voices per channel: two voices, hard left and hard right, land on their own channels, each channel the sum of the two voices' own", () => {
    const both = render(pannedVoices('shared'), [0, 1])
    // Each voice alone, in its own slot and at its own pitch, as it plays beside the other.
    const instrument = instrumentOf(pannedVoices('shared'))
    const alone = (velocity: number, pitch: number): Float32Array[] => {
      const one = instrumentOf(pannedVoices('shared'))
      one.noteOn(pitch, velocity)
      const out = [new Float32Array(BLOCKS * BLOCK), new Float32Array(BLOCKS * BLOCK)]
      for (let block = 0; block < BLOCKS; block++) one.render(BLOCK).forEach((channel, c) => out[c]!.set(channel.subarray(0, BLOCK), block * BLOCK))
      return out
    }
    expect(instrument.output.length).toBe(2)
    const left = alone(0, 57)
    const right = alone(1, 61)
    for (const c of [0, 1]) {
      const summed = Float32Array.from(both[c]!, (_, i) => Math.fround(left[c]![i]! + right[c]![i]!))
      expect(equal(both[c]!, summed), `channel ${c}`).toBe(true)
    }
    expect(rms(both[0]!)).toBeCloseTo(rms(left[0]!), 6)
    expect(rms(both[1]!)).toBeCloseTo(rms(right[1]!), 6)
  })

  it('carries four channels when four reach it: a voice output widened to four (L, R, 0, 0) runs the shared delay at four', () => {
    // The panned voices through a gain fixed at 4 (the pan's two channels widened by the table), then as `pannedVoices`.
    const fourWide = (path: 'voice' | 'shared'): Patch => {
      const nodes: Spec[] = [
        { id: 'n', type: 'note' },
        { id: 'osc', type: 'oscillator' },
        { id: 'm', type: 'mapRange', params: { outMin: -1, outMax: 1 } },
        { id: 'p', type: 'pan' },
        { id: 'q', type: 'gain' },
        ...(path === 'shared' ? [{ id: 'd', type: 'delay', params: { mix: 0 } }] : []),
        { id: 'out', type: 'output' },
      ]
      const wires = ['n.pitch>osc.param:pitch', 'n.velocity>m.in', 'm.out>p.param:pan', 'osc.out>p.in', 'p.out>q.in', ...(path === 'shared' ? ['q.out>d.in', 'd.out>out.in'] : ['q.out>out.in'])]
      const patch = noteGraphFrom(nodes, wires)
      return { ...patch, nodes: patch.nodes.map((node) => (node.id === 'q' ? { ...node, channels: 4 } : node)) }
    }
    const plan = compileInstrumentPlan(fourWide('shared'), { sampleRate: SAMPLE_RATE })
    const sum = plan.boundaries.find(({ kind }) => kind === 'sum')
    expect(sum && plan.buffers[sum.target]?.channels).toBe(4)
    const shared = render(fourWide('shared'), [0.8])
    const voice = render(fourWide('voice'), [0.8])
    expect(shared.length).toBe(4)
    for (let c = 0; c < 4; c++) expect(equal(shared[c]!, voice[c]!), `channel ${c}`).toBe(true)
    expect(rms(shared[1]!)).toBeGreaterThan(0.05)
    expect(rms(shared[2]!) + rms(shared[3]!)).toBe(0)
  })
})

/** The voice's oscillator panned, its stereo output into a shared Add's `b` (a `newest` boundary), or first downmixed in the voice (`downmixed`). */
const voiceIntoSocket = (pan: number, downmixed: boolean): Patch => {
  const voice: Spec[] = [
    { id: 'n', type: 'note' },
    { id: 'osc', type: 'oscillator' },
    { id: 'p', type: 'pan', params: { pan } },
    ...(downmixed ? [{ id: 'm', type: 'gain', params: { gain: 1 } }] : []),
  ]
  const voiceWires = ['n.pitch>osc.param:pitch', 'osc.out>p.in', ...(downmixed ? ['p.out>m.in'] : [])]
  const crossing = downmixed ? 'm.out' : 'p.out'
  // A shared Add after an unwired delay (shared, so the Add is too): 0 + its `b`, which the newest voice's signal sets.
  const patch = noteGraphFrom([...voice, { id: 'd', type: 'delay' }, { id: 'a', type: 'add' }, { id: 'out', type: 'output' }], [...voiceWires, 'd.out>a.a', `${crossing}>a.param:b`, 'a.out>out.in'])
  return downmixed ? { ...patch, nodes: patch.nodes.map((node) => (node.id === 'm' ? { ...node, channels: 1 } : node)) } : patch
}

describe('a stereo voice output into a shared parameter socket', () => {
  it("is downmixed by the table into the newest table's one channel, bit for bit, hard left, centre and hard right", () => {
    const plan = compileInstrumentPlan(voiceIntoSocket(0, false), { sampleRate: SAMPLE_RATE })
    const newest = plan.boundaries.find(({ kind }) => kind === 'newest')
    expect(newest && plan.buffers[newest.source]?.channels).toBe(2)
    expect(newest && plan.buffers[newest.target]?.channels).toBe(1)
    const heard = [-1, 0, 1].map((pan) => {
      const [wide] = render(voiceIntoSocket(pan, false))
      const [reference] = render(voiceIntoSocket(pan, true))
      expect(bits(wide!), `pan ${pan}`).toEqual(bits(reference!))
      return rms(wide!)
    })
    // Hard right is heard (its first channel alone was silent), and hard left no louder than hard right: the downmix is symmetric.
    expect(heard[2]).toBeGreaterThan(0.05)
    expect(heard[0]).toBeCloseTo(heard[2]!, 6)
  })

  it('wired to a shared input as well, crosses the sum boundary in two channels and the newest one downmixed, once', () => {
    const patch = noteGraphFrom(
      // The Add is shared through an unwired delay, as in `voiceIntoSocket`.
      [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'p', type: 'pan', params: { pan: 0.7 } }, { id: 'd', type: 'delay', params: { mix: 0 } }, { id: 'e', type: 'delay' }, { id: 'a', type: 'add' }, { id: 'out', type: 'output' }],
      ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>d.in', 'e.out>a.a', 'p.out>a.param:b', 'd.out>out.in', 'a.out>out.in'],
    )
    const plan = compileInstrumentPlan(patch, { sampleRate: SAMPLE_RATE })
    expect(plan.boundaries.map(({ kind, target }) => [kind, plan.buffers[target]?.channels])).toEqual([['sum', 2], ['newest', 1]])
    // The Output adds the delay's two channels (the pan's, passed through) and the Add's one, heard in both: the Add's `b` is the
    // pan's downmix, as the reference that downmixes in the voice hears it.
    const [left, right] = render(patch)
    const [pannedLeft, pannedRight] = render(noteGraphFrom(
      [{ id: 'n', type: 'note' }, { id: 'osc', type: 'oscillator' }, { id: 'p', type: 'pan', params: { pan: 0.7 } }, { id: 'out', type: 'output' }],
      ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>out.in'],
    ))
    const [downmix] = render(voiceIntoSocket(0.7, true))
    expect(equal(left!, Float32Array.from(left!, (_, i) => Math.fround(pannedLeft![i]! + downmix![i]!)))).toBe(true)
    expect(equal(right!, Float32Array.from(right!, (_, i) => Math.fround(pannedRight![i]! + downmix![i]!)))).toBe(true)
    expect(rms(downmix!)).toBeGreaterThan(0.05)
  })
})

describe('a voice whose only audio crosses the boundary wider than one channel', () => {
  it('stays alive while it still sounds after its release: the silence check reads every channel, not the first alone', () => {
    // Hard right: the pan's first channel is silent, its second is not. The envelope's 2 s release keeps it sounding.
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
      ['n.pitch>osc.param:pitch', 'n.gate>env.gate', 'osc.out>g.in', 'env.out>g.cv', 'g.out>p.in', 'p.out>d.in', 'd.out>out.in'],
    )
    const instrument = instrumentOf(patch)
    instrument.noteOn(57, 1)
    for (let block = 0; block < 40; block++) instrument.render(BLOCK)
    instrument.noteOff(57)
    let heard = 0
    for (let block = 0; block < 100; block++) heard = Math.max(heard, rms(instrument.render(37)[1]!.subarray(0, 37)))
    expect(instrument.activeVoiceCount).toBe(1)
    expect(heard).toBeGreaterThan(0.01)
  })
})

describe('a voice output of four channels into a shared parameter socket', () => {
  /**
   * The panned oscillator through a gain fixed at 4 in the voice (the pan's two channels widened by the table, L, R, 0, 0),
   * into a shared Add's `b`; or (`reference`) first downmixed in the voice by a gain fixed at 1.
   */
  const fourInVoice = (reference: boolean): Patch => {
    const voice: Spec[] = [
      { id: 'n', type: 'note' },
      { id: 'osc', type: 'oscillator' },
      { id: 'p', type: 'pan', params: { pan: 0.6 } },
      { id: 'q', type: 'gain', params: { gain: 1 } },
      ...(reference ? [{ id: 'r', type: 'gain', params: { gain: 1 } }] : []),
    ]
    const wires = ['n.pitch>osc.param:pitch', 'osc.out>p.in', 'p.out>q.in', ...(reference ? ['q.out>r.in'] : [])]
    const crossing = reference ? 'r.out' : 'q.out'
    const patch = noteGraphFrom([...voice, { id: 'd', type: 'delay' }, { id: 'a', type: 'add' }, { id: 'out', type: 'output' }], [...wires, 'd.out>a.a', `${crossing}>a.param:b`, 'a.out>out.in'])
    return { ...patch, nodes: patch.nodes.map((node) => (node.id === 'q' ? { ...node, channels: 4 } : node.id === 'r' ? { ...node, channels: 1 } : node)) }
  }

  it("crosses as the table's downmix (the discrete rule, through the taps), bit for bit with one downmixed in the voice", () => {
    const [wide] = render(fourInVoice(false))
    const [reference] = render(fourInVoice(true))
    expect(bits(wide!)).toEqual(bits(reference!))
    expect(rms(wide!)).toBeGreaterThan(0.05)
  })
})
