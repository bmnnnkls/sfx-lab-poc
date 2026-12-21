import { describe, expect, it, vi } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, createDefaultPatch, noteGraphFrom } from '../patch'
import { FxGraph } from '../instrument'
import type { AudioClip } from '../project'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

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
/** An instrument whose shared stage overflows in no voice: 1e30 through a delay (shared), and a Gain after it (shared too) with a CV of 1e30, into the Output. */
const sharedOverflowPatch = () =>
  noteGraphFrom(
    [...bigNumber, { id: 'd', type: 'delay', params: { time: 0.01, feedback: 0, mix: 0 } }, { id: 'g', type: 'gain' }, { id: 'out', type: 'output' }],
    [...bigNumberWires, 'm3.out>d.in', 'd.out>g.in', 'm3.out>g.cv', 'g.out>out.in'],
  )
/** Both channels of an overflowing graph, for one block. */
const BLOCK = 2 * FRAMES

const build = (patch = createDefaultPatch(), fx = createDefaultFxGraph()) => {
  const engine = new Engine(SAMPLE_RATE)
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch, noteGraph: createDefaultNoteGraph(), fx, clips: [], volume: 1, voices: defaultVoiceSettings(2) })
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

  it('an instrument whose output goes non-finite after the shared stage is zeroed at its mix, one channel, before the track hands it on', () => {
    // No voice crosses into the shared stage here, so the instrument's mix (mono) catches it, and the track's output, the default
    // pass-through graph's two channels, finds nothing left (since I2 step 8; before it, the track's output counted both channels).
    // The delay is a shared node, and a Gain after it is shared too: 1e30 through the delay, times a CV of 1e30, in no voice.
    const engine = build(sharedOverflowPatch())
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(FRAMES)
    render(engine)
    expect(engine.status().nonFinite).toBe(2 * FRAMES)
  })

  it('the insert graph reads the zeroed mix: a Gain at 0 there renders 0, not Infinity times 0, and counts nothing more', () => {
    // Infinity times 0 is NaN: had the mix reached the insert graph unsanitized, the track's output would count both channels as well.
    const fx = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'mute', type: 'gain', params: { gain: 0 } }, { id: 'out', type: 'trackOut' }], ['in.out>mute.in', 'mute.out>out.in'])
    const engine = build(sharedOverflowPatch(), fx)
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(FRAMES)
  })

  it('a Send that adds non-finite frames to a return is zeroed and counted on the board, both channels, before the return reads it', () => {
    // The instrument's own sound is finite; its insert graph sends 1e30 times 1e30 to the return. The return passes its input on,
    // and an audio track takes the return's input (its tap before its effects) through Track audio: had the board not been made
    // finite, the return's output and the reader's would each count both channels, twice the board's count.
    const fx = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, ...overflow, { id: 'send', type: 'send', params: { amount: 1 }, trackId: 'r' }, { id: 'out', type: 'trackOut' }],
      [...overflowWires, 'in.out>out.in', 'g.out>send.in'],
    )
    const engine = build(createDefaultPatch(), fx)
    engine.apply({ type: 'track/add', kind: 'return', trackId: 'r', fx: noteGraphFrom([{ id: 'in', type: 'returnIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in']), volume: 1 })
    const reader = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'ta', type: 'trackAudio', trackId: 'r', params: { tap: 0 } }, { id: 'out', type: 'trackOut' }], ['ta.out>out.in'])
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx: reader, clips: [], volume: 1 })
    const { left, right } = render(engine)
    expect(allZero(left) && allZero(right)).toBe(true)
    expect(engine.status().nonFinite).toBe(BLOCK)
    render(engine)
    expect(engine.status().nonFinite).toBe(2 * BLOCK)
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

  describe('on the boards a bus reads', () => {
    // Two audio tracks whose sample is 3e38 for the first 512 frames, then silence: each track's output is finite, their sum is not.
    // Every insert graph's input is watched as the graph is handed it: none may hold a non-finite frame.
    const SAMPLE = 'b'.repeat(64)
    const muted = (input: string) =>
      noteGraphFrom([{ id: 'in', type: input }, { id: 'm', type: 'gain', params: { gain: 0 } }, { id: 'out', type: 'trackOut' }], ['in.out>m.in', 'm.out>out.in'])
    const loud = (output?: string) => {
      const engine = new Engine(SAMPLE_RATE)
      engine.apply({ type: 'transport/setTempo', bpm: 120 })
      const channel = new Float32Array(4 * SAMPLE_RATE)
      channel.fill(3e38, 0, FRAMES)
      engine.apply({ type: 'sample/add', sample: { id: SAMPLE, sampleRate: SAMPLE_RATE, channels: [channel] } })
      if (output) engine.apply({ type: 'track/add', kind: 'group', trackId: output, fx: muted('groupIn'), volume: 1 })
      const clip: AudioClip = { id: 'clip', name: 'clip', sampleId: SAMPLE, lengthBeats: 8, loop: false, warp: 'repitch', gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 }
      for (const id of ['a', 'b']) {
        engine.apply({ type: 'track/add', kind: 'audio', trackId: id, fx: createDefaultFxGraph(), clips: [clip], volume: 1, ...(output ? { output } : {}) })
        engine.apply({ type: 'clip/launch', trackId: id, clipId: 'clip' })
      }
      return engine
    }
    /** Renders a block and returns how many non-finite frames the insert graphs (tracks', buses' and the master's) were handed. */
    const handed = (engine: Engine) => {
      let count = 0
      const process = FxGraph.prototype.process
      const spy = vi.spyOn(FxGraph.prototype, 'process').mockImplementation(function (this: FxGraph, input, frames, boards) {
        for (const channel of input) for (let i = 0; i < frames; i++) if (!Number.isFinite(channel[i])) count++
        return process.call(this, input, frames, boards)
      })
      const out = render(engine)
      spy.mockRestore()
      return { ...out, count }
    }

    it('a group bus: its members\' sum, past float32\'s range, is zeroed and counted before the bus\'s graph reads it', () => {
      const engine = loud('g')
      const first = handed(engine)
      expect(first.count).toBe(0)
      expect(allZero(first.left) && allZero(first.right)).toBe(true)
      expect(engine.status().nonFinite).toBe(BLOCK)
      expect(handed(engine).count).toBe(0)
      expect(engine.status().nonFinite).toBe(BLOCK) // the sample is silent after its first 512 frames
    })

    it('the master: the tracks\' sum, past float32\'s range, is zeroed and counted before the master graph reads it', () => {
      const engine = loud()
      engine.apply({ type: 'master/setFx', graph: muted('trackIn') })
      const first = handed(engine)
      expect(first.count).toBe(0)
      expect(allZero(first.left) && allZero(first.right)).toBe(true)
      expect(engine.status().nonFinite).toBe(BLOCK)
    })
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
      // Installed by identity, the note goes on (ADR-0010 rule 3; until I4a's step 3 the rebuild ended it), counted into the same total.
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES)
      // The next audition releases it (its gate down, it is silent) and counts as the first did.
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES + FIRST_VOICE_BLOCK)
    })

    it('survives track/setVoices', () => {
      const engine = build(infiniteVoicePatch())
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK)
      engine.apply({ type: 'track/setVoices', trackId: 't', voices: defaultVoiceSettings(3) })
      // Built by identity, the note goes on (ADR-0010 rule 2; until I4a's step 4 the rebuild ended it after the duck), counted into the
      // same total.
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES)
      // The next audition releases it (its gate down, it is silent) and counts as the first did.
      engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
      render(engine)
      expect(engine.status().nonFinite).toBe(FIRST_VOICE_BLOCK + FRAMES + FIRST_VOICE_BLOCK)
    })
  })
})
