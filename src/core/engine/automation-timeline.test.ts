import { expect, it, vi } from 'vitest'
import { noteGraphFrom } from '../patch'
import { createClip, createEmptyProject, createNote, type InstrumentTrack } from '../project'
import { diffProject } from '../sync'
import { type NoteEvent, NoteEvents, ROOT_PATH_HI, ROOT_PATH_LO, mixEcho, mixInterval, mixRoute } from '../session'
import { Engine } from './engine'
import type { NoteSources } from './note-sources'

interface Runtime { apply(events: NoteEvents, row: number): void }

/** Every note `runtime` runs, as an object taken when it runs (its list is reused). */
const capture = (runtime: Runtime): NoteEvent[] => {
  const notes: NoteEvent[] = []
  const apply = runtime.apply.bind(runtime)
  vi.spyOn(runtime, 'apply').mockImplementation((events, row) => {
    notes.push(events.eventAt(row))
    apply(events, row)
  })
  return notes
}

/** A path from the root's through `steps` (each mixes a token into a row's path, `note-path.ts`), as its two halves. */
const pathOf = (...steps: ((list: NoteEvents, row: number) => void)[]): { pathHi: number; pathLo: number } => {
  const list = new NoteEvents(1)
  const row = list.add(0)
  list.pathHi[row] = ROOT_PATH_HI
  list.pathLo[row] = ROOT_PATH_LO
  for (const step of steps) step(list, row)
  return { pathHi: list.pathHi[row]!, pathLo: list.pathLo[row]! }
}

for (const rate of [44100, 48000, 96000]) for (const chunk of [1, 97, 128, 173, 32768]) {
  it(`retains expected transformations, echo children and transitive ownership at ${rate}/${chunk}`, () => {
    const p = createEmptyProject(), t = p.tracks[0] as InstrumentTrack
    const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: 'a' }, domain: 'notes' as const, path: [], nodeId: 'tr', nodeType: 'transpose', paramId: 'semitones' }
    const graph = noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'tr', type: 'transpose' }, { id: 'echo', type: 'echo', params: { time: 0, repeats: 1, decay: .5 } }, { id: 'out', type: 'noteOut' }], ['in.out>tr.in', 'tr.out>echo.in', 'echo.out>out.in'])
    const clip = { ...createClip('C', 4, [{ ...createNote(60, 0, .125, 1), id: 'first' }, { ...createNote(60, 1, .125, 1), id: 'second' }]), id: 'clip', automation: [{ id: 'lane', enabled: true, target, points: [{ id: 'a', beat: 0, value: .5, interpolation: 'hold' as const }, { id: 'b', beat: 1, value: .75, interpolation: 'hold' as const }] }] }
    const reader = (source: string, transpose: boolean) => noteGraphFrom([
      { id: 'tap', type: 'trackNotes', trackId: source, params: { tap: 1 } }, ...(transpose ? [{ id: 'up', type: 'transpose', params: { semitones: 7 } }] : []), { id: 'out', type: 'noteOut' },
    ], transpose ? ['tap.out>up.in', 'up.out>out.in'] : ['tap.out>out.in'])
    const patch = noteGraphFrom([{ id: 'n', type: 'note' }, { id: 'out', type: 'output' }], ['n.gate>out.in'])
    // Reverse configuration order to require the dependency sort; empty-reader clips cannot generate input.
    const project = { ...p, tracks: [{ ...t, id: 'c', patch, noteGraph: reader('b', false), clips: [] }, { ...t, id: 'b', patch, noteGraph: reader('a', true), clips: [] }, { ...t, id: 'a', patch, noteGraph: graph, clips: [clip] }] }
    const e = new Engine(rate); diffProject(null, project).forEach(c => e.apply(c))
    const { tracks, sources } = e as unknown as { tracks: Map<string, Runtime>; sources: NoteSources }
    const captures = Object.fromEntries([...tracks].map(([id, runtime]) => [id, capture(runtime)]))
    e.apply({ type: 'scene/launch', scene: 0 })
    const frames = Math.ceil(rate * .8)
    for (let i = 0; i < frames; i += chunk) { const n = Math.min(chunk, frames - i); e.render(new Float32Array(n), new Float32Array(n)) }
    for (const id of ['a', 'b', 'c']) {
      const events = captures[id]!.filter((e): e is Extract<NoteEvent, { kind: 'noteOn' | 'noteOff' }> => e.kind !== 'allOff')
      expect(events.map(e => [e.kind, e.pitch])).toEqual([
        ['noteOn', id === 'a' ? 60 : 67], ['noteOff', id === 'a' ? 60 : 67],
        ['noteOn', id === 'a' ? 60 : 67], ['noteOff', id === 'a' ? 60 : 67],
        ['noteOn', id === 'a' ? 72 : 79], ['noteOff', id === 'a' ? 72 : 79],
        ['noteOn', id === 'a' ? 72 : 79], ['noteOff', id === 'a' ? 72 : 79],
      ])
      const expectedBeats = [0, .125, .25, .375, 1, 1.125, 1.25, 1.375]
      events.forEach((event, i) => expect(Math.abs(event.beat - expectedBeats[i]!) * rate / 2).toBeLessThan(1e-6))
      for (let index = 0; index < events.length; index += 2) {
        const on = events[index]!, off = events[index + 1]!
        expect(on.identity).toEqual(off.identity)
        // Track a's clips' source, the first launch (serial 1), pass 0 and the note's number (first 0, second 1): I4a decision 17.
        expect(on.identity).toMatchObject({ source: sources.clip('a'), channel: 0, origin: 1, place: index < 4 ? 0 : 1 })
        // The path: a's transpose's child 0 out through it (its node 1), an echo's repeat 1 of the note at its beat (the original's,
        // two events before) for a child, out through a's echo (node 2), and b's transpose's child 0 out through it (node 1) for b and
        // c, which takes b's. Each route names its graph by its track's number.
        const parentBeat = events[index - (index % 4)]!.beat
        const path = pathOf(
          (list, row) => mixInterval(list, row, 0),
          (list, row) => mixRoute(list, row, sources.clip('a'), 1, 0),
          ...(index % 4 === 2 ? [(list: NoteEvents, row: number) => mixEcho(list, row, 1, Float64Array.of(parentBeat), 0)] : []),
          (list, row) => mixRoute(list, row, sources.clip('a'), 2, 0),
          ...(id !== 'a' ? [(list: NoteEvents, row: number) => mixInterval(list, row, 0), (list: NoteEvents, row: number) => mixRoute(list, row, sources.clip('b'), 1, 0)] : []),
        )
        expect(on.identity, `${id} ${index}`).toMatchObject(path)
        if (index % 4 === 2) expect(Math.abs(parentBeat - (index < 4 ? 0 : 1))).toBeLessThan(1e-12)
      }
    }
  })
}

for (const rate of [44100, 48000, 96000]) for (const chunk of [1, 97, 128, 173]) it(`orders a same-frame automation step before an arp-generated note (${rate}/${chunk})`, () => {
  const p = createEmptyProject(), t = p.tracks[0] as InstrumentTrack
  const target = { kind: 'graph' as const, owner: { kind: 'track' as const, trackId: 'a' }, domain: 'notes' as const, path: [], nodeId: 'tr', nodeType: 'transpose', paramId: 'semitones' }
  const graph = noteGraphFrom([{ id: 'in', type: 'clipNotes' }, { id: 'arp', type: 'arpeggiator', params: { rate: 1, gate: .5 } }, { id: 'tr', type: 'transpose' }, { id: 'out', type: 'noteOut' }], ['in.out>arp.in', 'arp.out>tr.in', 'tr.out>out.in'])
  const clip = { ...createClip('C', 4, [createNote(60, 0, 3, 1)]), automation: [{ id: 'lane', enabled: true, target, points: [{ id: 'a', beat: 0, value: .5, interpolation: 'hold' as const }, { id: 'b', beat: 1, value: .75, interpolation: 'hold' as const }] }] }
  const e = new Engine(rate); diffProject(null, { ...p, tracks: [{ ...t, id: 'a', noteGraph: graph, clips: [clip] }] }).forEach(c => e.apply(c))
  const runtime = (e as unknown as { tracks: Map<string, Runtime> }).tracks.get('a')!
  const notes = capture(runtime)
  e.apply({ type: 'scene/launch', scene: 0 })
  const frames = Math.ceil(rate * .6)
  for (let i = 0; i < frames; i += chunk) { const n = Math.min(chunk, frames - i); e.render(new Float32Array(n), new Float32Array(n)) }
  const event = notes.find(e => e.kind === 'noteOn' && Math.abs(e.beat - 1) < 1e-8)
  expect(event).toMatchObject({ kind: 'noteOn', pitch: 72 })
})
