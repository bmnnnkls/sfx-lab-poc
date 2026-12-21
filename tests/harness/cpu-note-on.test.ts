import { describe, expect, it, vi } from 'vitest'
import { NoteOnRun, noteOnCases, noteOnUseCases } from './cpu-note-on'

/*
 * The note-on harness's cases do what their rows say: the switched-off oscillators of the four-oscillator voices never run, and the
 * voice plays from its first frame what the one-oscillator voice plays; every cycle starts a voice from silence. The timing itself runs
 * only under `npm run measure`.
 */

describe('the note-on cases', () => {
  it('run only the oscillators that are on, from the voice\'s first frame, and sound as the one-oscillator voice does', () => {
    const [one, all, stored, velocity] = noteOnCases().map((noteOnCase) => new NoteOnRun(noteOnCase)) as [NoteOnRun, NoteOnRun, NoteOnRun, NoteOnRun]
    const spies = (run: NoteOnRun, ids: readonly string[]) =>
      run.instrument
        .running()
        .copies.flat()
        .flatMap((stage) => ids.flatMap((id) => stage.byId.get(id)!.runs))
        .map((instance) => vi.spyOn(instance, 'process'))
    const off = ['osc1', 'osc2', 'osc3']
    const storedSpies = spies(stored, off)
    const velocitySpies = spies(velocity, off)
    const allSpies = spies(all, off)
    const firstBlocks = [one, stored, velocity].map((run) => {
      run.instrument.noteOn(60, 0.4)
      return Array.from(run.instrument.render(128)[0]!)
    })
    expect(firstBlocks[1]).toEqual(firstBlocks[0])
    expect(firstBlocks[2]).toEqual(firstBlocks[0])
    for (const run of [one, stored, velocity]) run.instrument.noteOff(60)
    for (const run of [one, all, stored, velocity]) for (let n = 0; n < 3; n++) run.cycle()
    const calls = (list: ReturnType<typeof spies>) => list.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
    expect(calls(storedSpies)).toBe(0)
    expect(calls(velocitySpies)).toBe(0)
    expect(calls(allSpies)).toBeGreaterThan(0)
    expect(one.instrument.activeVoiceCount).toBe(0)
  })

  it('the module cases: the uses switched off never run inside, and the voice plays what the one-use voice plays from its first frame', () => {
    const [one, all, stored, velocity] = noteOnUseCases().map((noteOnCase) => new NoteOnRun(noteOnCase)) as [NoteOnRun, NoteOnRun, NoteOnRun, NoteOnRun]
    const spies = (run: NoteOnRun, ids: readonly string[]) =>
      run.instrument
        .running()
        .copies.flat()
        .flatMap((stage) => ids.flatMap((id) => stage.byId.get(id)!.runs))
        .map((instance) => vi.spyOn(instance, 'process'))
    const off = ['layer1/osc', 'layer2/osc', 'layer3/osc']
    const storedSpies = spies(stored, off)
    const velocitySpies = spies(velocity, off)
    const allSpies = spies(all, off)
    const firstBlocks = [one, stored, velocity].map((run) => {
      run.instrument.noteOn(60, 0.4)
      return Array.from(run.instrument.render(128)[0]!)
    })
    expect(firstBlocks[0]!.some((value) => value !== 0)).toBe(true)
    expect(firstBlocks[1]).toEqual(firstBlocks[0])
    expect(firstBlocks[2]).toEqual(firstBlocks[0])
    for (const run of [one, stored, velocity]) run.instrument.noteOff(60)
    for (const run of [one, all, stored, velocity]) for (let n = 0; n < 3; n++) run.cycle()
    const calls = (list: ReturnType<typeof spies>) => list.reduce((sum, spy) => sum + spy.mock.calls.length, 0)
    expect(calls(storedSpies)).toBe(0)
    expect(calls(velocitySpies)).toBe(0)
    expect(calls(allSpies)).toBeGreaterThan(0)
  })
})
