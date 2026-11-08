import { describe, expect, it } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, createDefaultPatch, noteGraphFrom } from '../patch'
import { Engine } from './engine'

const SAMPLE_RATE = 48000
const FRAMES = 512

/**
 * How a patch gets a non-finite signal. The math nodes zero a result that is not finite themselves (`divide` by 0 is 0,
 * and so is a product that overflows), so the signal is made in a Gain node, which multiplies as it is and stores into a
 * float32 buffer: a value of 1e30 (a constant of 1e5, multiplied up) times a CV of 1e30 is 1e60, which float32 holds as
 * Infinity.
 */
const bigNumber = [
  { id: 'c', type: 'constant', params: { value: 1e5 } },
  { id: 'm1', type: 'multiply' }, // 1e10
  { id: 'm2', type: 'multiply' }, // 1e20
  { id: 'm3', type: 'multiply' }, // 1e30
]
const bigNumberWires = ['c.out>m1.a', 'c.out>m1.b', 'm1.out>m2.a', 'm1.out>m2.b', 'm2.out>m3.a', 'm1.out>m3.b']

/** Infinity at every frame, whatever else is going on: 1e30 through a Gain with 1e30 as its CV. */
const overflow = [...bigNumber, { id: 'g', type: 'gain' }]
const overflowWires = [...bigNumberWires, 'm3.out>g.in', 'm3.out>g.cv']

/** A voice whose output is Infinity while a note is held: the gate (1) times 1e30, times 1e30 again. */
const infiniteVoice = [...bigNumber, { id: 'note', type: 'note' }, { id: 'g1', type: 'gain' }, { id: 'big', type: 'gain' }]
const infiniteVoiceWires = [...bigNumberWires, 'note.gate>g1.in', 'm3.out>g1.cv', 'g1.out>big.in', 'm3.out>big.cv']

/** A voice's first block after its note starts: the gate rises a frame in, so one frame is still 0. */
const FIRST_VOICE_BLOCK = FRAMES - 1

const overflowFx = () => noteGraphFrom([{ id: 'in', type: 'trackIn' }, ...overflow, { id: 'out', type: 'trackOut' }], [...overflowWires, 'g.out>out.in'])
const infiniteVoicePatch = () => noteGraphFrom([...infiniteVoice, { id: 'out', type: 'output' }], [...infiniteVoiceWires, 'big.out>out.in'])
/** Both channels of an overflowing graph, for one block. */
const BLOCK = 2 * FRAMES

const build = (patch = createDefaultPatch(), fx = createDefaultFxGraph()) => {
  const engine = new Engine(SAMPLE_RATE)
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 1, voices: 2 })
  return engine
}

const render = (engine: Engine) => {
  const left = new Float32Array(FRAMES)
  const right = new Float32Array(FRAMES)
  engine.render(left, right)
  return { left, right }
}

const allZero = (buffer: Float32Array) => buffer.every((value) => value === 0)

describe('non-finite frames at the stage boundaries', () => {
  it('a finite patch counts nothing', () => {
    const engine = build()
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
    render(engine)
    expect(engine.status().nonFinite).toBe(0)
  })

  it('an overflowing signal (1e30 times 1e30) in a voice renders silence at the voice sum and is counted, running on and not reset by reading', () => {
    const patch = noteGraphFrom([...infiniteVoice, { id: 'out', type: 'output' }], [...infiniteVoiceWires, 'big.out>out.in'])
    const engine = build(patch)
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
    const first = render(engine)
    expect(allZero(first.left) && allZero(first.right)).toBe(true)
    // The note's gate rises a frame into the block, so the first block counts one frame fewer than the ones after it.
    expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK)
    expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK) // reading did not reset it
    const second = render(engine)
    expect(allZero(second.left) && allZero(second.right)).toBe(true)
    expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES)
  })

  it('an overflowing voice signal into the shared stage is zeroed at its input, so the shared stage and the output stay clean', () => {
    // The delay at mix 0 passes its input through, so without the sanitizing the output would be Infinity.
    const patch = noteGraphFrom(
      [...infiniteVoice, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'out', type: 'output' }],
      [...infiniteVoiceWires, 'big.out>d.in', 'd.out>out.in'],
    )
    const engine = build(patch)
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK)
    render(engine)
    expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES)
  })

  it('a track without effects: an instrument whose output goes non-finite after the shared stage is zeroed where the track hands it on', () => {
    // No voice crosses into the shared stage here, so only the track's output (both channels of the default pass-through graph) is left to catch it.
    // The delay is a shared node, and a Gain after it is shared too: 1e30 through the delay, times a CV of 1e30, in no voice.
    const patch = noteGraphFrom(
      [...bigNumber, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
      [...bigNumberWires, 'm3.out>d.in', 'd.out>g.in', 'm3.out>g.cv', 'g.out>out.in'],
    )
    const engine = build(patch)
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(2 * FRAMES)
    render(engine)
    expect(engine.status().nonFinite).toBe(4 * FRAMES)
  })

  it('an effects graph that overflows renders silence at the track output and counts both channels', () => {
    const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, ...overflow, { id: 'out', type: 'trackOut' }], [...overflowWires, 'g.out>out.in'])
    const engine = build(createDefaultPatch(), fx)
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(2 * FRAMES)
  })

  it('the master graph counts too, and the total survives a track being removed', () => {
    const engine = build()
    engine.apply({ type: 'master/setFx', graph: noteGraphFrom([{ id: 'in', type: 'trackIn' }, ...overflow, { id: 'out', type: 'trackOut' }], [...overflowWires, 'g.out>out.in']) })
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(2 * FRAMES)
    engine.apply({ type: 'track/remove', trackId: 't' })
    render(engine)
    expect(engine.status().nonFinite).toBe(4 * FRAMES)
  })

  describe('on every kind of track, and across rebuilds', () => {
    const fxTrack = (kind: 'return' | 'group' | 'audio', fx = overflowFx()) => {
      const engine = new Engine(SAMPLE_RATE)
      const base = { trackId: 'x', fx, volume: 1 }
      if (kind === 'audio') engine.apply({ type: 'track/add', kind, ...base, clips: [] })
      else engine.apply({ type: 'track/add', kind, ...base })
      return engine
    }

    it.each(['return', 'group', 'audio'] as const)('a %s track with an overflowing effects graph is counted, both channels', (kind) => {
      const engine = fxTrack(kind)
      const { left, right } = render(engine)
      expect(allZero(left) && allZero(right)).toBe(true)
      expect(engine.status().nonFinite).toBe(BLOCK)
      render(engine)
      expect(engine.status().nonFinite).toBe(2 * BLOCK)
    })

    it.each(['return', 'group'] as const)('a %s bus keeps counting into the same total when its effects are replaced', (kind) => {
      const engine = fxTrack(kind)
      render(engine)
      expect(engine.status().nonFinite).toBe(BLOCK)
      engine.apply({ type: 'track/setFx', trackId: 'x', graph: overflowFx() })
      render(engine)
      expect(engine.status().nonFinite).toBe(2 * BLOCK)
    })

    it('survives track/setFx on an instrument track', () => {
      const engine = build(createDefaultPatch(), overflowFx())
      render(engine)
      expect(engine.status().nonFinite).toBe(BLOCK)
      engine.apply({ type: 'track/setFx', trackId: 't', graph: overflowFx() })
      render(engine)
      expect(engine.status().nonFinite).toBe(2 * BLOCK)
    })

    it('survives track/setPatch', () => {
      const engine = build(infiniteVoicePatch())
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK)
      engine.apply({ type: 'track/setPatch', trackId: 't', patch: infiniteVoicePatch() })
      render(engine) // the rebuild's note cancellation runs at the start of this block, before the next note
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(2 * FIRST_VOICE_BLOCK)
    })

    it('survives track/setVoices', () => {
      const engine = build(infiniteVoicePatch())
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK)
      engine.apply({ type: 'track/setVoices', trackId: 't', voices: 3 })
      render(engine) // the rebuild's note cancellation runs at the start of this block, before the next note
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(2 * FIRST_VOICE_BLOCK)
    })
  })
})
