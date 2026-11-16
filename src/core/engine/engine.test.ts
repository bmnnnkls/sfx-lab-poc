import { describe, expect, it } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, createDefaultPatch, createSamplerPatch } from '../patch'
import { createClip, createNote } from '../project'
import { Engine } from './engine'
import { defaultVoiceSettings } from '../project'

const SAMPLE_RATE = 48000

const setup = () => {
  const engine = new Engine(SAMPLE_RATE)
  const clip = createClip('c', 4, [createNote(69, 0, 1, 1)])
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: createDefaultPatch(), noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [clip], volume: 1, voices: defaultVoiceSettings(8) })
  return { engine, clip }
}

const render = (engine: Engine, frames: number) => {
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  engine.render(left, right)
  return { left, right }
}

const peak = (buffer: Float32Array) => buffer.reduce((max, value) => Math.max(max, Math.abs(value)), 0)

describe('Engine', () => {
  it('is silent and stopped until something is launched', () => {
    const { engine } = setup()
    const { left } = render(engine, 4800)

    expect(peak(left)).toBe(0)
    expect(engine.status().playing).toBe(false)
  })

  it('launching a clip starts the transport and produces audio', () => {
    const { engine, clip } = setup()
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    const { left, right } = render(engine, 24000)

    expect(engine.status().playing).toBe(true)
    expect(peak(left)).toBeGreaterThan(0.01)
    expect(left).toEqual(right)
    expect(left.every(Number.isFinite)).toBe(true)
  })

  it('starts the note on the exact sample of its beat', () => {
    const { engine } = setup()
    const second = createClip('later', 4, [createNote(69, 1, 1, 1)])
    engine.apply({ type: 'track/setClips', trackId: 't', clips: [second] })
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: second.id })

    // 120 bpm at 48 kHz: one beat is 24000 samples.
    const { left } = render(engine, 30000)
    const firstSound = left.findIndex((value) => Math.abs(value) > 1e-6)

    expect(firstSound).toBeGreaterThanOrEqual(24000)
    expect(firstSound).toBeLessThan(24000 + 64)
  })

  it('renders identically regardless of how the output is chunked', () => {
    const run = (chunk: number) => {
      const { engine, clip } = setup()
      engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
      const out = new Float32Array(48000)
      for (let offset = 0; offset < out.length; offset += chunk) {
        out.set(render(engine, chunk).left, offset)
      }
      return out
    }

    expect(run(128)).toEqual(run(4000))
  })

  it('stopping rewinds, silences and clears launch state', () => {
    const { engine, clip } = setup()
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    render(engine, 24000)
    engine.apply({ type: 'transport/stop' })

    // The envelope releases and the delay tail (feedback 0.4) decays away.
    render(engine, 240000)
    expect(peak(render(engine, 4800).left)).toBeLessThan(1e-3)
    expect(engine.status()).toMatchObject({ playing: false, beat: 0 })
    expect(engine.status().tracks.t).toMatchObject({ playingClipId: null, queued: null })
  })
})

describe('Engine scene launch', () => {
  it("launches only the given tracks' clips in a scene, and leaves the others playing", () => {
    const { engine, clip } = setup()
    const other = createClip('o', 4, [createNote(60, 0, 1, 1)])
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'u', patch: createDefaultPatch(), noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [other, null], volume: 1, voices: defaultVoiceSettings(8) })
    engine.apply({ type: 'track/setClips', trackId: 't', clips: [clip, null] })
    engine.apply({ type: 'scene/launch', scene: 0, trackIds: ['u'] })
    render(engine, 2400)
    expect(engine.status().tracks.u!.playingClipId).toBe(other.id)
    expect(engine.status().tracks.t!.playingClipId).toBeNull()
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    // An empty slot stops its track, as a scene launch does; tracks not named keep playing.
    engine.apply({ type: 'scene/launch', scene: 1, trackIds: ['u'] })
    render(engine, 4 * 24000)
    expect(engine.status().tracks.u!.playingClipId).toBeNull()
    expect(engine.status().tracks.t!.playingClipId).toBe(clip.id)
  })
})

describe('Engine bar length', () => {
  it('is four beats, and a launch waits for the next multiple of it', () => {
    const { engine, clip } = setup()
    expect(engine.beatsPerBar).toBe(4)
    engine.apply({ type: 'transport/play' })
    render(engine, 24000) // beat 1
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    render(engine, 24000 * 2) // beat 3: the boundary at 4 is still ahead
    expect(engine.status().tracks.t).toMatchObject({ playingClipId: null, queued: clip.id })
    render(engine, 24000 * 2)
    expect(engine.status().tracks.t).toMatchObject({ playingClipId: clip.id, startBeat: 4 })
  })

  it('moves the launch boundary of the tracks it has, and of the tracks added after', () => {
    const { engine, clip } = setup()
    engine.setBeatsPerBar(3)
    expect(engine.beatsPerBar).toBe(3)
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 'u', patch: createDefaultPatch(), noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [clip], volume: 1, voices: defaultVoiceSettings(8) })
    engine.apply({ type: 'transport/play' })
    render(engine, 24000) // beat 1
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    engine.apply({ type: 'clip/launch', trackId: 'u', clipId: clip.id })
    render(engine, 24000 * 3)
    expect(engine.status().tracks.t).toMatchObject({ playingClipId: clip.id, startBeat: 3 })
    expect(engine.status().tracks.u).toMatchObject({ playingClipId: clip.id, startBeat: 3 })
  })

  it('moves the launch boundary of an audio track', () => {
    const engine = new Engine(SAMPLE_RATE)
    const audio = { id: 'a', name: 'a', sampleId: 's', lengthBeats: 4, loop: true, warp: 'repitch' as const, gain: 1, start: 0, end: 1, fadeIn: 0, fadeOut: 0 }
    engine.apply({ type: 'track/add', kind: 'audio', trackId: 'x', fx: createDefaultFxGraph(), clips: [audio], volume: 1 })
    engine.setBeatsPerBar(3)
    engine.apply({ type: 'transport/play' })
    render(engine, 24000)
    engine.apply({ type: 'clip/launch', trackId: 'x', clipId: 'a' })
    expect(engine.status().tracks.x).toMatchObject({ queued: 'a' })
    render(engine, 24000 * 3)
    expect(engine.status().tracks.x).toMatchObject({ queued: null, startBeat: 3 })
  })

  it('ignores a value that is not a positive number', () => {
    const { engine } = setup()
    for (const bad of [0, -4, Number.NaN, Number.POSITIVE_INFINITY]) engine.setBeatsPerBar(bad)
    expect(engine.beatsPerBar).toBe(4)
  })
})

describe('Engine samples', () => {
  const SAMPLE = {
    id: 'a'.repeat(64),
    sampleRate: SAMPLE_RATE,
    channels: [Float32Array.from({ length: 24000 }, (_, i) => 0.8 * Math.sin((2 * Math.PI * 220 * i) / SAMPLE_RATE))],
  }

  const samplerSetup = () => {
    const engine = new Engine(SAMPLE_RATE)
    const clip = createClip('hit', 4, [createNote(60, 0, 1, 1)])
    engine.apply({ type: 'transport/setTempo', bpm: 120 })
    engine.apply({ type: 'track/add', kind: 'instrument', trackId: 't', patch: createSamplerPatch(SAMPLE.id), noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(), clips: [clip], volume: 1, voices: defaultVoiceSettings(4) })
    return { engine, clip }
  }

  it('plays a sampler track once its sample data has arrived', () => {
    const { engine, clip } = samplerSetup()
    engine.apply({ type: 'sample/add', sample: SAMPLE })
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })

    expect(peak(render(engine, 12000).left)).toBeGreaterThan(0.2)
  })

  it('is silent while the sample is missing, then sounds when it is added', () => {
    const { engine, clip } = samplerSetup()
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    expect(peak(render(engine, 6000).left)).toBe(0)

    engine.apply({ type: 'sample/add', sample: SAMPLE })
    engine.apply({ type: 'transport/stop' })
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })
    expect(peak(render(engine, 6000).left)).toBeGreaterThan(0.2)
  })

  it('switches a sampler node to another sample without rebuilding', () => {
    const { engine, clip } = samplerSetup()
    const patch = createSamplerPatch(SAMPLE.id)
    const node = patch.nodes.find((n) => n.type === 'sampler')!
    engine.apply({ type: 'track/setPatch', trackId: 't', patch })
    engine.apply({ type: 'sample/add', sample: SAMPLE })
    engine.apply({ type: 'sample/add', sample: { ...SAMPLE, id: 'b'.repeat(64), channels: [new Float32Array(24000)] } })
    engine.apply({ type: 'track/setSample', trackId: 't', nodeId: node.id, sampleId: 'b'.repeat(64) })
    engine.apply({ type: 'clip/launch', trackId: 't', clipId: clip.id })

    expect(peak(render(engine, 6000).left)).toBe(0) // the silent sample is now selected
  })

  it('previews a sample without any track and stops on request', () => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'sample/add', sample: SAMPLE })
    engine.apply({ type: 'sample/preview', sampleId: SAMPLE.id })
    expect(peak(render(engine, 4800).left)).toBeGreaterThan(0.2)

    engine.apply({ type: 'sample/stopPreview' })
    expect(peak(render(engine, 4800).left)).toBe(0)
  })

  it('reports the output peak since the last status, then resets it', () => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'sample/add', sample: SAMPLE })
    engine.apply({ type: 'sample/preview', sampleId: SAMPLE.id })
    render(engine, 4800)

    expect(engine.status().peak).toBeGreaterThan(0.2)
    expect(engine.status().peak).toBe(0)
  })

  it('ignores a preview of an unknown sample', () => {
    const engine = new Engine(SAMPLE_RATE)
    engine.apply({ type: 'sample/preview', sampleId: 'nope' })
    expect(peak(render(engine, 1000).left)).toBe(0)
  })
})

describe('Engine audition', () => {
  it('plays a short note through the track instrument even while stopped, then lets it go', () => {
    const { engine } = setup()
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 69, velocity: 1 })
    expect(engine.status().playing).toBe(false)
    expect(peak(render(engine, 4800).left)).toBeGreaterThan(0.01)

    // Held for ~0.3 s, then released: the sound dies away after that.
    render(engine, 48000 * 6)
    expect(peak(render(engine, 4800).left)).toBeLessThan(1e-3)
  })

  it('a new audition replaces the previous one instead of piling up', () => {
    const { engine } = setup()
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 60, velocity: 1 })
    render(engine, 480)
    engine.apply({ type: 'track/audition', trackId: 't', pitch: 64, velocity: 1 })
    expect(peak(render(engine, 4800).left)).toBeGreaterThan(0.01)
  })

  it('ignores an unknown track', () => {
    const { engine } = setup()
    engine.apply({ type: 'track/audition', trackId: 'nope', pitch: 60, velocity: 1 })
    expect(peak(render(engine, 1000).left)).toBe(0)
  })
})
