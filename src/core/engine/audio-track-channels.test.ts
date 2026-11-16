import { describe, expect, it } from 'vitest'
import { type Patch, channelOverride, createDefaultFxGraph, noteGraphFrom } from '../patch'
import { type AudioClip, addTrack, createAudioClip, createAudioTrack, createEmptyProject, setAudioClipAt } from '../project'
import { type SampleInfo, monoAt } from '../sample'
import { parseProject, serializeProject } from '../persistence'
import { renderProject } from './bounce'
import { Engine } from './engine'

/*
 * What an audio track hands its insert graph's Track in (ADR-0006 rule 4, I3a step 4 and its decision 12): two channels, a mono
 * clip heard in both. On auto Track in gives out what reaches it, so the track plays in stereo; fixed at 1 it gives their
 * average, which is the mono path the track took before (round 11a's tracks whose Track in was mono).
 */

const SAMPLE_RATE = 48000
const BEAT = 24000
const SAMPLE_ID = 'a'.repeat(64)

const clip = (overrides: Partial<AudioClip> = {}): AudioClip => ({
  id: 'clip', name: 'clip', sampleId: SAMPLE_ID, lengthBeats: 4, loop: true, warp: 'repitch',
  gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0, ...overrides,
})

/** The default insert graph with its Track in fixed at `channels`. */
const fixedAt = (channels: number): Patch => {
  const graph = createDefaultFxGraph()
  return { ...graph, nodes: graph.nodes.map((node) => (node.type === 'trackIn' ? { ...node, channels } : node)) }
}

const AUTO = createDefaultFxGraph()
const MONO = fixedAt(1)

/** A track with `fx` playing `channels` (at `rate`) in `clipOf`, launched; plus any other tracks. */
const play = (channels: Float32Array[], fx: Patch, clipOf = clip(), rate = SAMPLE_RATE, others: Array<{ id: string; fx: Patch }> = []) => {
  const engine = new Engine(SAMPLE_RATE)
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  engine.apply({ type: 'sample/add', sample: { id: SAMPLE_ID, sampleRate: rate, channels } })
  engine.apply({ type: 'track/add', kind: 'audio', trackId: 'a', fx, clips: [clipOf], volume: 1 })
  for (const other of others) engine.apply({ type: 'track/add', kind: 'audio', trackId: other.id, fx: other.fx, clips: [null], volume: 1 })
  engine.apply({ type: 'clip/launch', trackId: 'a', clipId: clipOf.id })
  return engine
}

const render = (engine: Engine, frames: number) => {
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  engine.render(left, right)
  return { left, right }
}

const same = (a: Float32Array, b: Float32Array) => a.length === b.length && a.every((value, i) => Object.is(value, b[i]))
const largestGap = (a: Float32Array, b: Float32Array) => a.reduce((largest, value, i) => Math.max(largest, Math.abs(value - b[i]!)), 0)

const noise = (length: number, seed: number, level = 0.3) => {
  let state = seed
  return Float32Array.from({ length }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return level * (state / 2 ** 31 - 1)
  })
}

/** Loops, trims, fades, re-pitch and warp off, at 44.1 kHz into 48 kHz: reads between frames, at gains below 1. */
const SETTINGS: ReadonlyArray<Partial<AudioClip>> = [
  {},
  { start: 0.13, end: 0.71, fadeIn: 0.02, fadeOut: 0.05, gain: 0.6 },
  { lengthBeats: 1.5, start: 0.2, end: 0.9 },
  { warp: 'off', loop: true, start: 0.5, end: 0.8, fadeIn: 0.01, fadeOut: 0.01 },
  { warp: 'off', loop: false, gain: 0.8 },
]

describe('an audio track', () => {
  it('starts with its Track in on auto, which plays a stereo clip in stereo', () => {
    const track = createAudioTrack('Audio', 4)
    const trackIn = track.fx.nodes.find((node) => node.type === 'trackIn')
    expect(trackIn && channelOverride(trackIn)).toBeUndefined()
    const channels = [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT).fill(-0.1)]
    const heard = render(play(channels, track.fx), 4800)
    expect(heard.left[4000]).toBeCloseTo(Math.tanh(0.2), 6)
    expect(heard.right[4000]).toBeCloseTo(Math.tanh(-0.1), 6)
  })

  it("keeps its Track in's channel override in a file, and auto as auto", () => {
    const overrideAfterLoad = (fx: Patch) => {
      const loaded = parseProject(serializeProject({ ...createEmptyProject(), tracks: [{ ...createAudioTrack('Audio', 4), fx }] }))
      if (!loaded.ok) throw new Error(loaded.error)
      const trackIn = loaded.project.tracks[0]!.fx.nodes.find((node) => node.type === 'trackIn')
      return trackIn && channelOverride(trackIn)
    }
    expect(overrideAfterLoad(AUTO)).toBeUndefined()
    expect(overrideAfterLoad(MONO)).toBe(1)
    expect(overrideAfterLoad(fixedAt(2))).toBe(2)
  })

  it('plays each channel on its side on auto, as Track in fixed at 2 does; fixed at 1, both sides play their average', () => {
    const channels = [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT).fill(-0.1)]
    const auto = render(play(channels, AUTO), 4800)
    expect(auto.left[4000]).toBeCloseTo(Math.tanh(0.2), 6)
    expect(auto.right[4000]).toBeCloseTo(Math.tanh(-0.1), 6)
    const two = render(play(channels, fixedAt(2)), 4800)
    expect(same(two.left, auto.left) && same(two.right, auto.right)).toBe(true)
    const mono = render(play(channels, MONO), 4800)
    expect(mono.left[4000]).toBeCloseTo(Math.tanh(0.05), 6)
    expect(same(mono.left, mono.right)).toBe(true)
  })

  it('plays a mono clip identically in both channels on auto, and fixed at 1 bit for bit the same', () => {
    const channels = [noise(44100, 1)]
    for (const overrides of SETTINGS) {
      const auto = render(play(channels, AUTO, clip(overrides), 44100), 3 * BEAT)
      const mono = render(play(channels, MONO, clip(overrides), 44100), 3 * BEAT)
      expect(auto.left.some((value) => value !== 0), JSON.stringify(overrides)).toBe(true)
      expect(same(auto.left, auto.right), JSON.stringify(overrides)).toBe(true)
      expect(same(mono.left, auto.left) && same(mono.right, auto.right), JSON.stringify(overrides)).toBe(true)
    }
  })

  it("fixed at 1, gives a stereo clip's average: the clip's mono mix played as a mono clip, bit for bit on whole frames at unity gain", () => {
    const left = noise(44100, 2)
    const right = noise(44100, 3, 0.2)
    // The mono mix the track played before decision 12 (`monoAt`, the average rounded to float32), as a sample of its own.
    const mix = Float32Array.from(left, (_, i) => monoAt({ sampleRate: 44100, channels: [left, right] }, i))
    // Read frame by frame at the sample's own rate and at gain 1: each read is a frame of each channel, and the average of the two
    // reads is the read of their average, bit for bit.
    for (const overrides of [{ warp: 'off', loop: true }, { warp: 'off', loop: false, start: 0.25 }] as const) {
      const stereo = render(play([left, right], MONO, clip(overrides), SAMPLE_RATE), 3 * BEAT)
      const mono = render(play([mix], MONO, clip(overrides), SAMPLE_RATE), 3 * BEAT)
      expect(same(stereo.left, mono.left) && same(stereo.right, mono.right), JSON.stringify(overrides)).toBe(true)
    }
    // Between frames, or under a gain or a fade, each channel's read is rounded before the average where the mono mix was rounded
    // before the read: the two differ in the last bit or two of a float32 (the larger of 2^-26 and 2^-25 at these levels).
    for (const overrides of SETTINGS) {
      const stereo = render(play([left, right], MONO, clip(overrides), 44100), 3 * BEAT)
      const mono = render(play([mix], MONO, clip(overrides), 44100), 3 * BEAT)
      expect(largestGap(stereo.left, mono.left), JSON.stringify(overrides)).toBeLessThanOrEqual(2 ** -25)
      expect(same(stereo.left, stereo.right), JSON.stringify(overrides)).toBe(true)
    }
  })

  it('reads both channels at the same position and level: loops, trims, fades, re-pitch and warp off', () => {
    const left = noise(44100, 2)
    const right = noise(44100, 3, 0.2)
    for (const overrides of SETTINGS) {
      const both = render(play([left, right], AUTO, clip(overrides), 44100), 3 * BEAT)
      const onlyLeft = render(play([left], AUTO, clip(overrides), 44100), 3 * BEAT)
      const onlyRight = render(play([right], AUTO, clip(overrides), 44100), 3 * BEAT)
      expect(same(both.left, onlyLeft.left), JSON.stringify(overrides)).toBe(true)
      expect(same(both.right, onlyRight.right), JSON.stringify(overrides)).toBe(true)
    }
  })

  it("gives the track's tap one signal: the average of its channels", () => {
    const channels = [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT).fill(-0.1)]
    const takingFrom = noteGraphFrom(
      [{ id: 'in', type: 'trackIn' }, { id: 'ta', type: 'trackAudio', trackId: 'a', params: { tap: 0 } }, { id: 'out', type: 'trackOut' }],
      ['ta.out>out.in'],
    )
    const engine = play(channels, AUTO, clip(), SAMPLE_RATE, [{ id: 'copy', fx: takingFrom }])
    engine.apply({ type: 'track/setVolume', trackId: 'a', volume: 0 })
    const { left, right } = render(engine, 4800)
    expect(left[4000]).toBeCloseTo(Math.tanh(0.05), 6)
    expect(right[4000]).toBeCloseTo(Math.tanh(0.05), 6)
  })

  it('switches path when its Track in is switched', () => {
    const channels = [new Float32Array(4 * BEAT).fill(0.2), new Float32Array(4 * BEAT).fill(0)]
    const engine = play(channels, MONO)
    expect(render(engine, 4800).right[4000]).toBeCloseTo(Math.tanh(0.1), 6)
    engine.apply({ type: 'track/setFx', trackId: 'a', graph: AUTO })
    expect(render(engine, 4800).right[4000]).toBeCloseTo(0, 6)
    engine.apply({ type: 'track/setFx', trackId: 'a', graph: MONO })
    expect(render(engine, 4800).right[4000]).toBeCloseTo(Math.tanh(0.1), 6)
  })

  it('keeps its channels in the bounce', () => {
    const left = Float32Array.from({ length: SAMPLE_RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / SAMPLE_RATE))
    const info: SampleInfo = { id: SAMPLE_ID, name: 'left only', extension: 'wav', durationSeconds: 1, sampleRate: SAMPLE_RATE, channels: 2, bytes: 0 }
    const track = createAudioTrack('Audio', 4)
    const project = setAudioClipAt(addTrack({ ...createEmptyProject(), tracks: [], samples: [info] }, track), track.id, 0, createAudioClip(info, 120))
    const result = renderProject(project, [{ id: SAMPLE_ID, sampleRate: SAMPLE_RATE, channels: [left, new Float32Array(SAMPLE_RATE)] }], {
      scope: { kind: 'scene', scene: 0 }, bars: 0.5, maxTail: 0,
    })
    const peak = (data: Float32Array) => data.reduce((max, value) => Math.max(max, Math.abs(value)), 0)
    expect(peak(result.left)).toBeGreaterThan(0.2)
    expect(peak(result.right)).toBe(0)
  })
})
