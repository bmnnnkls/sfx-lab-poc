import { describe, expect, it } from 'vitest'
import { createDefaultFxGraph, createDefaultNoteGraph, noteGraphFrom, type Patch } from '../patch'
import { createClip, createNote, defaultVoiceSettings } from '../project'
import { Engine } from './engine'
import type { LiveNoteAddress } from './live-notes'

/*
 * A scoped cancel releases its source's notes and no others (I4a step 6): a note's source is a number (I4a decision 17), each track's
 * clips one and each live source one, and an everything-off with a scope ends only the notes whose identity has that source (and
 * channel). Each held voice of the gate patch adds one to the level, so the level counts the notes that sound.
 */

const RATE = 48000
const BEAT = 24000
const gatePatch: Patch = {
  nodes: [
    { id: 'note', type: 'note', x: 0, y: 0, params: {} },
    { id: 'out', type: 'output', x: 0, y: 0, params: {} },
  ],
  connections: [{ id: 'wire', from: { node: 'note', port: 'gate' }, to: { node: 'out', port: 'in' } }],
}
const chain = (...effects: [string, Record<string, number>?][]): Patch => {
  const nodes = [{ id: 'c', type: 'clipNotes' }, ...effects.map(([type, params], i) => ({ id: `e${i}`, type, params })), { id: 'o', type: 'noteOut' }]
  return noteGraphFrom(nodes, nodes.slice(1).map((node, i) => `${nodes[i]!.id}.out>${node.id}.in`))
}
const address = (noteId: string, sourceId = 'keys', channel = 0): LiveNoteAddress => ({ noteId, sourceId, channel })

const engineWith = () => {
  const engine = new Engine(RATE)
  const add = (trackId: string, noteGraph: Patch, clips = [createClip('held', 8, [createNote(60, 0, 8, 1)])]) =>
    engine.apply({ type: 'track/add', kind: 'instrument', trackId, patch: gatePatch, noteGraph, voices: defaultVoiceSettings(8), fx: createDefaultFxGraph(), clips, volume: 0.1 })
  return { engine, add }
}
const render = (engine: Engine, frames: number, chunk = 157): Float32Array => {
  const out = new Float32Array(frames)
  for (let offset = 0; offset < frames; offset += chunk) {
    const size = Math.min(chunk, frames - offset)
    const left = new Float32Array(size)
    engine.render(left, new Float32Array(size))
    out.set(left, offset)
  }
  return out
}
/** How many notes sound at the end of the next block. */
const voices = (engine: Engine): number => Math.round(Math.atanh(render(engine, 128, 128)[127]!) / 0.1)
const on = (engine: Engine, note: LiveNoteAddress, pitch = 60, trackId = 'a') => engine.apply({ type: 'track/noteOn', trackId, note, pitch, velocity: 1 })
const release = (engine: Engine, sourceId: string, channel?: number) => engine.apply({ type: 'notes/releaseSource', sourceId, ...(channel === undefined ? {} : { channel }) })

describe('a scoped cancel', () => {
  it('releases its source’s notes on its channel, or on every channel, and no other source’s, a clip’s or another channel’s', () => {
    const { engine, add } = engineWith()
    add('a', createDefaultNoteGraph())
    engine.apply({ type: 'scene/launch', scene: 0 })
    // The same pitch everywhere, and the same note id on two sources and two channels: only the numbers tell them apart.
    on(engine, address('n'))
    on(engine, address('n', 'keys', 1))
    on(engine, address('n', 'pads'))
    on(engine, address('m', 'pads', 2))
    expect(voices(engine)).toBe(5)
    release(engine, 'keys', 0)
    expect(voices(engine)).toBe(4)
    release(engine, 'pads')
    expect(voices(engine)).toBe(2)
    release(engine, 'keys')
    expect(voices(engine)).toBe(1) // the clip's note
    release(engine, 'nobody')
    expect(voices(engine)).toBe(1)
  })

  it('drops its source’s notes still to come in a note effect, and leaves another source’s to play', () => {
    const { engine, add } = engineWith()
    add('a', chain(['echo', { time: 3, repeats: 2, decay: 1 }]), [])
    on(engine, address('a')); on(engine, address('b', 'pads'), 64)
    expect(voices(engine)).toBe(2)
    engine.apply({ type: 'track/noteOff', trackId: 'a', note: address('a') })
    engine.apply({ type: 'track/noteOff', trackId: 'a', note: address('b', 'pads') })
    release(engine, 'keys')
    // The echo's repeats (one and two beats on, each half a beat long): only the pads' are heard.
    render(engine, BEAT)
    expect(voices(engine)).toBe(1)
    render(engine, BEAT)
    expect(voices(engine)).toBe(1)
    release(engine, 'pads')
    expect(voices(engine)).toBe(0)
    expect(Math.max(...render(engine, BEAT * 3).map(Math.abs))).toBe(0)
  })

  it('a launch’s everything-off ends its track’s notes where another track takes them, and not that track’s own', () => {
    const { engine, add } = engineWith()
    add('a', createDefaultNoteGraph(), [createClip('held', 8, [createNote(60, 0, 8, 1)]), createClip('empty', 4, [])])
    add('b', noteGraphFrom([{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'trackNotes', trackId: 'a', params: { tap: 1 } }, { id: 'o', type: 'noteOut' }], ['c.out>o.in', 't.out>o.in']), [createClip('own', 8, [createNote(64, 0, 6, 1)])])
    engine.apply({ type: 'scene/launch', scene: 0 })
    render(engine, BEAT)
    // b plays a's note and its own: 2 on b, 1 on a (each track's strip sums into the mix, 3 in all).
    expect(voices(engine)).toBe(3)
    // a launches its empty clip at the next bar (beat 4): its everything-off, scoped to a's clips, reaches b through the tap.
    const clips = (engine as unknown as { tracks: Map<string, { clips: readonly ({ id: string } | null)[] }> }).tracks.get('a')!.clips
    engine.apply({ type: 'clip/launch', trackId: 'a', clipId: clips[1]!.id })
    render(engine, BEAT * 2)
    expect(voices(engine)).toBe(3)
    render(engine, BEAT * 2)
    expect(voices(engine)).toBe(1) // b's own note goes on to beat 6
    render(engine, BEAT * 2)
    expect(voices(engine)).toBe(0)
  })
})
