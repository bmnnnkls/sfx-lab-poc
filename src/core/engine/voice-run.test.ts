import { describe, expect, it } from 'vitest'
import { noteRandom } from '../dsp'
import { createDefaultFxGraph, createDefaultNoteGraph, createSamplerPatch, noteGraphFrom, type Patch, setNodeSample } from '../patch'
import { type VoiceSettings, createClip, createNote, defaultVoiceSettings } from '../project'
import { Engine } from './engine'
import type { TrackRuntime } from './track-runtime'

/*
 * What a track's run keeps for its notes (ADR-0012 rule 1, ADR-0007 rule 2): the note-on counter and the last note's pitch, put back
 * by `newRun()` and kept through a rebuild; the order of the note-ons on one frame (decision 16); and which voice settings rebuild.
 */

const RATE = 48000
const BEAT = 24000 // 120 BPM

/** The gate to the output (so a held voice sounds), the frequency into an indicator (the newest voice's). */
const patch: Patch = noteGraphFrom(
  [{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }, { id: 'show', type: 'display' }],
  ['note.gate>out.in', 'note.frequency>show.in'],
)

const runtimeOf = (engine: Engine, trackId = 'a'): TrackRuntime => (engine as unknown as { tracks: Map<string, TrackRuntime> }).tracks.get(trackId)!

const render = (engine: Engine, frames: number): void => {
  for (let done = 0; done < frames; done += 128) {
    const count = Math.min(128, frames - done)
    engine.render(new Float32Array(count), new Float32Array(count))
  }
}

/** Each sounding (not released) note's number, by its key. */
const numbers = (engine: Engine): Record<number, number> =>
  Object.fromEntries(runtimeOf(engine).effectivePatch()!.voiceNotes().filter(({ released }) => !released).map(({ pitch, number }) => [pitch, number]))

const setup = (notes = [createNote(67, 0, 1), createNote(60, 0, 1), createNote(64, 0, 1), createNote(62, 2, 1)], voices: VoiceSettings = defaultVoiceSettings(8)) => {
  const engine = new Engine(RATE)
  engine.apply({ type: 'transport/setTempo', bpm: 120 })
  engine.apply({
    type: 'track/add', kind: 'instrument', trackId: 'a', patch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(),
    clips: [{ ...createClip('notes', 4, notes), id: 'clip' }], volume: 1, voices,
  })
  return engine
}

describe('the note-on counter', () => {
  it('numbers the note-ons of one frame in the clip’s note order, not by pitch (decision 16)', () => {
    const engine = setup()
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, 128)
    expect(numbers(engine)).toEqual({ 67: 0, 60: 1, 64: 2 })
    render(engine, 2 * BEAT)
    expect(numbers(engine)).toEqual({ 62: 3 })
  })

  it('restarts with a run, and counts on through a rebuild', () => {
    const engine = setup()
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, BEAT + 128)
    engine.apply({ type: 'transport/stop' })
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, 128)
    expect(numbers(engine)).toEqual({ 67: 0, 60: 1, 64: 2 })
    // A count change rebuilds the instrument and ends its notes; the run's counter goes on.
    engine.apply({ type: 'track/setVoices', trackId: 'a', voices: defaultVoiceSettings(6) })
    render(engine, 2 * BEAT)
    expect(numbers(engine)).toEqual({ 62: 3 })
  })

  it('a bounce starts at 0 like a live run: a new engine counts from 0 whatever the old one played', () => {
    const live = setup()
    live.apply({ type: 'track/noteOn', trackId: 'a', note: { sourceId: 'keys', channel: 0, noteId: 'k' }, pitch: 50, velocity: 1 })
    render(live, 128)
    live.apply({ type: 'track/noteOff', trackId: 'a', note: { sourceId: 'keys', channel: 0, noteId: 'k' } })
    // Notes played before ▶ change nothing: the run starts at 0.
    live.apply({ type: 'scene/launch', scene: 0 })
    render(live, 128)
    const bounce = setup()
    bounce.apply({ type: 'scene/launch', scene: 0 })
    render(bounce, 128)
    expect(numbers(live)).toEqual(numbers(bounce))
  })
})

describe('a note’s random value through a run', () => {
  /** The gate keeps a voice sounding; the random value into an indicator (the newest voice's). */
  const randomPatch: Patch = noteGraphFrom(
    [{ id: 'note', type: 'note' }, { id: 'out', type: 'output' }, { id: 'show', type: 'display' }],
    ['note.gate>out.in', 'note.random>show.in'],
  )

  it('is the same for the same notes after a transport restart: the counter starts again at 0 (ADR-0012 rule 1)', () => {
    const engine = new Engine(RATE)
    engine.apply({ type: 'transport/setTempo', bpm: 120 })
    engine.apply({
      type: 'track/add', kind: 'instrument', trackId: 'a', patch: randomPatch, noteGraph: createDefaultNoteGraph(), fx: createDefaultFxGraph(),
      clips: [{ ...createClip('notes', 4, [0, 1, 2, 3].map((beat) => createNote(60 + beat, beat, 0.5))), id: 'clip' }], volume: 1, voices: defaultVoiceSettings(8),
    })
    /** Each note's value, read a block after it starts. */
    const values = (): number[] => {
      const found: number[] = []
      let at = 0
      for (let beat = 0; beat < 4; beat++) {
        render(engine, beat * BEAT + 256 - at)
        at = beat * BEAT + 256
        found.push(runtimeOf(engine).effectivePatch()!.readouts().show!)
      }
      return found
    }
    engine.apply({ type: 'scene/launch', scene: 0 })
    const first = values()
    expect(first).toEqual([0, 1, 2, 3].map((number) => Math.fround(noteRandom(number, 0))))
    engine.apply({ type: 'transport/stop' })
    engine.apply({ type: 'scene/launch', scene: 0 })
    expect(values()).toEqual(first)
  })
})

describe('the run’s last pitch', () => {
  const glide: VoiceSettings = { ...defaultVoiceSettings(8), glide: { mode: 'always', time: 1, unit: 'seconds' } }
  const shown = (engine: Engine): number => 69 + 12 * Math.log2(runtimeOf(engine).effectivePatch()!.readouts().show! / 440)

  it('a note glides from the last note through a rebuild, and the first note of a new run does not glide', () => {
    const engine = setup([createNote(60, 0, 1), createNote(72, 2, 1)], glide)
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, 128)
    expect(shown(engine)).toBeCloseTo(60, 4) // the run's first note
    render(engine, BEAT)
    engine.apply({ type: 'track/setVoices', trackId: 'a', voices: { ...glide, count: 4 } }) // a rebuild
    render(engine, BEAT + 256)
    // 72 started a few blocks ago, gliding from 60 over a second.
    expect(shown(engine)).toBeGreaterThan(60)
    expect(shown(engine)).toBeLessThan(61)
    engine.apply({ type: 'transport/stop' })
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, 128)
    expect(shown(engine)).toBeCloseTo(60, 4) // a new run: 60 does not glide from 72
  })
})

describe('track/setVoices', () => {
  it('sets a live setting on the running pool: the held notes go on and the next note follows it', () => {
    const engine = setup([createNote(60, 0, 4)])
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, 128)
    engine.apply({ type: 'track/setVoices', trackId: 'a', voices: { ...defaultVoiceSettings(8), mode: 'mono' } })
    expect(numbers(engine)).toEqual({ 60: 0 })
    // Mono from the next note: two more keys share one voice beside the held poly note.
    const key = (noteId: string) => ({ sourceId: 'keys', channel: 0, noteId })
    engine.apply({ type: 'track/noteOn', trackId: 'a', note: key('x'), pitch: 64, velocity: 1 })
    engine.apply({ type: 'track/noteOn', trackId: 'a', note: key('y'), pitch: 67, velocity: 1 })
    render(engine, 128)
    expect(numbers(engine)).toEqual({ 60: 0, 67: 2 })
  })

  it('a count change rebuilds the instrument with the sample set since (BACKLOG X19)', () => {
    const sampler = createSamplerPatch('first')
    const samplerId = sampler.nodes.find((node) => node.type === 'sampler')!.id
    const play = (sampleId: string, change?: (engine: Engine) => void): number => {
      const engine = new Engine(RATE)
      for (const [id, level] of [['first', 0.25], ['second', 0.75]] as const) {
        engine.apply({ type: 'sample/add', sample: { id, sampleRate: RATE, channels: [new Float32Array(RATE).fill(level)] } })
      }
      engine.apply({
        type: 'track/add', kind: 'instrument', trackId: 'a', patch: setNodeSample(sampler, samplerId, sampleId), noteGraph: createDefaultNoteGraph(),
        fx: createDefaultFxGraph(), clips: [], volume: 1, voices: defaultVoiceSettings(8),
      })
      change?.(engine)
      // A block first: the rebuild's cancellation of the track's notes runs at the next block's start.
      engine.render(new Float32Array(128), new Float32Array(128))
      engine.apply({ type: 'track/audition', trackId: 'a', pitch: 60, velocity: 1 })
      const left = new Float32Array(256)
      engine.render(left, new Float32Array(256))
      return left[255]!
    }
    const changed = play('first', (engine) => {
      engine.apply({ type: 'track/setSample', trackId: 'a', nodeId: samplerId, sampleId: 'second' })
      engine.apply({ type: 'track/setVoices', trackId: 'a', voices: defaultVoiceSettings(4) })
    })
    expect(changed).toBe(play('second'))
    expect(changed).not.toBe(play('first'))
  })
})
