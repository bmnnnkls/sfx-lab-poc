import { MAX_VOICE_COPIES, clipAt, createDemoProject, createEmptyProject, createNote, regionClipRef, sessionClipRef, setNodeParam, type InstrumentTrack } from '@core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectCanRedo, selectCanUndo, useProjectStore } from './project-store'

const store = () => useProjectStore.getState()

describe('project store undo/redo', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    store().resetProject(createDemoProject())
  })
  afterEach(() => vi.useRealTimers())

  it('starts with nothing to undo', () => {
    expect(selectCanUndo(store())).toBe(false)
    expect(selectCanRedo(store())).toBe(false)
  })

  it('undoes and redoes a tempo change', () => {
    const original = store().project.tempo
    store().setTempo(150)
    expect(store().project.tempo).toBe(150)

    store().undo()
    expect(store().project.tempo).toBe(original)
    expect(selectCanRedo(store())).toBe(true)

    store().redo()
    expect(store().project.tempo).toBe(150)
  })

  it('turns a burst of slider changes into one undo step', () => {
    const track = store().project.tracks[0] as InstrumentTrack
    const filter = track.patch.nodes.find((node) => node.type === 'filter')!
    const original = filter.params.cutoff

    for (let step = 1; step <= 30; step++) {
      vi.advanceTimersByTime(16)
      store().updatePatch(track.id, (patch) => setNodeParam(patch, filter.id, 'cutoff', 100 + step * 10), `param:${filter.id}:cutoff`)
    }
    store().undo()

    const restored = (store().project.tracks[0] as InstrumentTrack).patch.nodes.find((node) => node.id === filter.id)!
    expect(restored.params.cutoff).toBe(original)
    expect(selectCanUndo(store())).toBe(false)
  })

  it('treats separate discrete edits as separate steps', () => {
    store().addTrack()
    store().addTrack()
    expect(store().project.tracks).toHaveLength(5)

    store().undo()
    expect(store().project.tracks).toHaveLength(4)
    store().undo()
    expect(store().project.tracks).toHaveLength(3)
  })

  it('makes replacing the project undoable, but not the startup load', () => {
    const original = store().project
    store().replaceProject(createEmptyProject())
    expect(store().project.name).toBe('Untitled')

    store().undo()
    expect(store().project).toBe(original)

    store().resetProject(createEmptyProject())
    expect(selectCanUndo(store())).toBe(false)
  })

  it('drops the redo stack after a new edit', () => {
    store().setTempo(100)
    store().undo()
    store().addTrack()
    expect(selectCanRedo(store())).toBe(false)
  })

  it("edits a region's own copy as one undo step, leaving its session source alone", () => {
    const bass = store().project.tracks[0] as InstrumentTrack
    const source = bass.clips[0]!
    store().addArrangementClip(bass.id, 8, source)
    const region = regionClipRef(store().project.arrangement![0]!.id)
    const before = store().history.past.length
    store().setClipNotes(region, [createNote(48, 0, 1)])
    const edited = clipAt(store().project, region)!
    expect('notes' in edited && edited.notes).toHaveLength(1)
    expect(clipAt(store().project, sessionClipRef(bass.id, source.id))).toBe(source)
    expect(store().history.past.length).toBe(before + 1)
    // The same notes again add no step.
    store().setClipNotes(region, 'notes' in edited ? edited.notes : [])
    expect(store().history.past.length).toBe(before + 1)
    store().undo()
    expect(clipAt(store().project, region)).toBe(source)
  })

  it('undoes a marker drag as one step', () => {
    const id = store().addArrangementMarker(4)!
    const before = store().history.past.length
    for (const beat of [5, 6, 7, 8]) {
      vi.advanceTimersByTime(50)
      store().moveArrangementMarker(id, beat, `arr-marker:${id}`)
    }
    expect(store().history.past.length).toBe(before + 1)
    store().undo()
    expect(store().project.arrangementMarkers![0]!.beat).toBe(4)
  })

  it("doesn't undo turning the loop on, and undoing a range keeps it on", () => {
    store().setArrangementLoop({ from: 0, to: 4 })
    const before = store().history.past.length
    store().setArrangementLoopEnabled(true)
    expect(store().history.past.length).toBe(before)
    store().setArrangementLoop({ from: 0, to: 8 })
    store().undo()
    expect(store().project.arrangementLoop).toEqual({ from: 0, to: 4, enabled: true })
  })
})

describe('project store voice settings', () => {
  beforeEach(() => store().resetProject(createDemoProject()))

  it('keeps count × lanes within the cap when the editor sets the voices (decision 6): the count is lowered', () => {
    const track = store().project.tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
    // What the Voices select sends: the track's settings with another count, here on a track whose unison holds 8 lanes.
    store().setTrackVoices(track.id, { ...track.voices, count: 32, unison: { ...track.voices.unison, lanes: 8 } })
    const after = store().project.tracks.find((candidate) => candidate.id === track.id) as InstrumentTrack
    expect(after.voices.count * after.voices.unison.lanes).toBeLessThanOrEqual(MAX_VOICE_COPIES)
    expect(after.voices).toMatchObject({ count: 16, unison: { lanes: 8 } })
    store().setTrackVoices(track.id, { ...after.voices, count: 12 })
    expect((store().project.tracks.find((candidate) => candidate.id === track.id) as InstrumentTrack).voices.count).toBe(12)
  })

  it('is no edit when the sanitizer maps what is sent back to what the track has: the same value, or a count the cap lowers to where it is', () => {
    const track = store().project.tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
    store().setTrackVoices(track.id, { ...track.voices, count: 16, unison: { ...track.voices.unison, lanes: 8 } })
    const before = store().history
    const now = (store().project.tracks.find((candidate) => candidate.id === track.id) as InstrumentTrack).voices
    store().setTrackVoices(track.id, now)
    store().setTrackVoices(track.id, { ...now, count: 32 })
    expect(store().history).toBe(before)
    expect(store().history.past).toHaveLength(before.past.length)
  })
})

describe('project store tuning', () => {
  const SCL = '! just\nfive notes\n 5\n 9/8\n 5/4\n 4/3\n 3/2\n 2/1\n'
  const track = () => store().project.tracks.find((candidate): candidate is InstrumentTrack => candidate.kind === 'instrument')!
  beforeEach(() => store().resetProject(createDemoProject()))

  it('imports a file, chooses it for the project and a track, and removing it puts both back', () => {
    const imported = store().importTuning('Five', SCL)
    if (!imported.ok) throw new Error(imported.error)
    const id = imported.value.id
    expect(store().project.tunings).toEqual([{ id, name: 'Five', scl: SCL }])
    store().setProjectTuning({ kind: 'scala', tuningId: id })
    store().setTrackTuning(track().id, { kind: 'scala', tuningId: id })
    expect(store().project.tuning).toEqual({ kind: 'scala', tuningId: id })
    expect(track().tuning).toEqual({ kind: 'scala', tuningId: id })
    store().removeTuning(id)
    expect(store().project.tunings).toBeUndefined()
    expect(store().project.tuning).toBeUndefined()
    expect(track().tuning).toBeUndefined()
  })

  it('refuses a file that is not a tuning with the message, and leaves the project and its history alone', () => {
    const before = store().project
    const refused = store().importTuning('Bad', '! bad\nfour\n x\n')
    expect(refused.ok).toBe(false)
    expect(!refused.ok && refused.error).toMatch(/line/i)
    expect(store().project).toBe(before)
  })

  it('is not an edit to choose what the project already has: 12-TET at 440 for none, or the same reference', () => {
    const before = store().history
    store().setProjectTuning(undefined)
    store().setProjectTuning({ kind: '12tet', a4: 440 })
    expect(store().history).toBe(before)
    store().setProjectTuning({ kind: '12tet', a4: 432 })
    const set = store().history
    store().setProjectTuning({ kind: '12tet', a4: 432 })
    expect(store().history).toBe(set)
  })

  it('sets the reference pitch, refuses one out of range and a file the project does not hold, and one undo takes a change back', () => {
    store().setProjectTuning({ kind: '12tet', a4: 432 })
    expect(store().project.tuning).toEqual({ kind: '12tet', a4: 432 })
    store().setProjectTuning({ kind: '12tet', a4: 500 })
    store().setProjectTuning({ kind: 'scala', tuningId: 'nothing' })
    expect(store().project.tuning).toEqual({ kind: '12tet', a4: 432 })
    store().setTrackTuning(track().id, { kind: '12tet', a4: 440 })
    expect(track().tuning).toEqual({ kind: '12tet', a4: 440 })
    store().setTrackTuning(track().id, undefined)
    expect(track().tuning).toBeUndefined()
    store().undo()
    expect(track().tuning).toEqual({ kind: '12tet', a4: 440 })
  })
})

describe('project store quality', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    store().resetProject(createDemoProject())
  })
  afterEach(() => vi.useRealTimers())

  it('sets the quality in one undo step, and choosing what the project already has is no edit', () => {
    const before = store().history
    store().setProjectQuality('normal')
    expect(store().history).toBe(before)
    store().setProjectQuality('high')
    expect(store().project.quality).toBe('high')
    const set = store().history
    store().setProjectQuality('high')
    expect(store().history).toBe(set)
    store().setProjectQuality('draft')
    expect(store().project.quality).toBe('draft')
    store().undo()
    expect(store().project.quality).toBe('high')
    store().undo()
    expect(store().project.quality).toBeUndefined()
    expect(selectCanUndo(store())).toBe(false)
    store().redo()
    expect(store().project.quality).toBe('high')
  })
})
