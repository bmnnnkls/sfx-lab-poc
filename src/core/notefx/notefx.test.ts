import { describe, expect, it } from 'vitest'
import { type NoteEvent, NoteEvents } from '../session'
import { findNoteNode } from './registry'

/**
 * A processor driven on lists (I4a decision 16): each call's events are put in a list, and the list it returns is read back as objects
 * at once (it fills it again at its next call). The cases below are written with objects, as they were.
 */
interface Driven {
  setParam(id: string, value: number): void
  process(events: NoteEvent[], from: number, to: number, beatOrigin?: number): NoteEvent[]
}

const on = (beat: number, pitch: number, velocity = 0.8): NoteEvent => ({ beat, kind: 'noteOn', pitch, velocity })
const off = (beat: number, pitch: number): NoteEvent => ({ beat, kind: 'noteOff', pitch })
const allOff = (beat: number): NoteEvent => ({ beat, kind: 'allOff' })

const make = (type: string, params: Record<string, number> = {}): Driven => {
  const processor = findNoteNode(type)!.create()
  for (const [id, value] of Object.entries(params)) processor.setParam(id, value)
  return {
    setParam: (id, value) => processor.setParam(id, value),
    process: (events, from, to, beatOrigin) => processor.process(NoteEvents.from(events), from, to, beatOrigin).toArray(),
  }
}
const ons = (events: NoteEvent[]) => events.filter((event) => event.kind === 'noteOn') as Extract<NoteEvent, { kind: 'noteOn' }>[]
const summary = (events: NoteEvent[]) => events.map((e) => `${e.beat}:${e.kind === 'allOff' ? 'X' : (e.kind === 'noteOn' ? '+' : '-') + e.pitch}`)


describe('transpose', () => {
  it('moves notes and their note-offs together', () => {
    const transpose = make('transpose', { semitones: 5 })
    expect(summary(transpose.process([on(0, 60), off(1, 60)], 0, 4))).toEqual(['0:+65', '1:-65'])
  })

  it('ends the note that was started even if the knob moved while it was held', () => {
    const transpose = make('transpose', { semitones: 5 })
    transpose.process([on(0, 60)], 0, 1)
    transpose.setParam('semitones', -12)
    expect(summary(transpose.process([off(1, 60)], 1, 2))).toEqual(['1:-65'])
  })

  it('drops notes that would leave the MIDI range', () => {
    expect(make('transpose', { semitones: 24 }).process([on(0, 120)], 0, 1)).toEqual([])
  })

  it('passes "all off" through and forgets what was sounding', () => {
    const transpose = make('transpose', { semitones: 7 })
    transpose.process([on(0, 60)], 0, 1)
    expect(transpose.process([allOff(1)], 1, 2)).toEqual([allOff(1)])
    expect(summary(transpose.process([off(2, 60)], 2, 3))).toEqual(['2:-60']) // unknown: left as is, harmless
  })
})

describe('scale lock', () => {
  const lock = (params: Record<string, number>) => make('scaleLock', params)
  const snapped = (p: Driven, pitch: number) => ons(p.process([on(0, pitch)], 0, 1))[0]!.pitch

  it('moves notes that are not in the scale to the nearest one that is', () => {
    const cMinor = lock({ root: 0, scale: 1 })
    expect(snapped(cMinor, 64)).toBe(63) // E -> Eb
    expect(snapped(cMinor, 69)).toBe(68) // A -> Ab
    expect(snapped(cMinor, 60)).toBe(60) // C stays
    expect(snapped(cMinor, 70)).toBe(70) // Bb stays
  })

  it('a tie goes down', () => {
    expect(snapped(lock({ root: 0, scale: 0 }), 61)).toBe(60) // C# between C and D in C major
  })

  it('follows the root', () => {
    const dMajor = lock({ root: 2, scale: 0 })
    expect(snapped(dMajor, 60)).toBe(59) // C is not in D major (C#); tie between B and C#: down
    expect(snapped(dMajor, 66)).toBe(66) // F# is
  })
})

describe('chord and velocity', () => {
  it('a chord plays every note and releases every note', () => {
    const chord = make('chord', { chord: 2 }) // major
    const out = chord.process([on(0, 60), off(2, 60)], 0, 4)
    expect(summary(out)).toEqual(['0:+60', '0:+64', '0:+67', '2:-60', '2:-64', '2:-67'])
  })

  it('velocity scales and offsets, and stays in range', () => {
    const velocity = make('velocity', { scale: 0.5, offset: 0.1 })
    expect(ons(velocity.process([on(0, 60, 0.8)], 0, 1))[0]!.velocity).toBeCloseTo(0.5)
    const loud = make('velocity', { scale: 2, offset: 0.5 })
    expect(ons(loud.process([on(0, 60, 0.9)], 0, 1))[0]!.velocity).toBe(1)
    const quiet = make('velocity', { scale: 0, offset: -1 })
    expect(ons(quiet.process([on(0, 60, 0.9)], 0, 1))[0]!.velocity).toBeGreaterThan(0)
  })
})

describe('arpeggiator', () => {
  const chord = [on(0, 60), on(0, 64), on(0, 67)]
  const arp = (params: Record<string, number> = {}) => make('arpeggiator', { rate: 1, gate: 0.5, ...params })
  const pitches = (events: NoteEvent[]) => ons(events).map((e) => e.pitch)
  const beats = (events: NoteEvent[]) => ons(events).map((e) => e.beat)

  it('steps through a held chord on the grid, lowest note first', () => {
    const out = arp().process(chord, 0, 2)
    expect(pitches(out)).toEqual([60, 64, 67, 60])
    expect(beats(out)).toEqual([0, 0.5, 1, 1.5])
  })

  it('each note lasts the gate fraction of a step', () => {
    const out = arp({ gate: 0.5 }).process(chord, 0, 1)
    expect(summary(out)).toEqual(['0:+60', '0.25:-60', '0.5:+64', '0.75:-64'])
  })

  it('down, up-down and as-played orders', () => {
    expect(pitches(arp({ pattern: 1 }).process(chord, 0, 2))).toEqual([67, 64, 60, 67])
    expect(pitches(arp({ pattern: 2 }).process(chord, 0, 3))).toEqual([60, 64, 67, 64, 60, 64])
    const played = arp({ pattern: 3 }).process([on(0, 67), on(0, 60), on(0, 64)], 0, 1.5)
    expect(pitches(played)).toEqual([67, 60, 64])
  })

  it('octaves extend the sequence upwards', () => {
    expect(pitches(arp({ octaves: 2 }).process(chord, 0, 3.5))).toEqual([60, 64, 67, 72, 76, 79, 60])
  })

  it('starts on the next grid line when the chord begins between steps', () => {
    const out = arp().process([on(0.3, 60)], 0, 2)
    expect(beats(out)).toEqual([0.5, 1, 1.5])
  })

  it('a chord that starts on a step is heard on that step, with every note in it', () => {
    const out = arp({ pattern: 2 }).process([on(1, 60), on(1, 64)], 0, 2)
    expect(pitches(out)).toEqual([60, 64])
    expect(beats(out)).toEqual([1, 1.5])
  })

  it('stops stepping when the chord is released, but the last note still ends on time', () => {
    const p = arp({ gate: 0.5 })
    const first = p.process([...chord], 0, 1.2)
    const second = p.process([off(1.2, 60), off(1.2, 64), off(1.2, 67)], 1.2, 3)
    expect(ons(second)).toEqual([])
    expect(summary(first).concat(summary(second)).filter((e) => e.includes('-'))).toContain('1.25:-67')
  })

  it('gives the same notes whether processed in one call or many', () => {
    const whole = arp({ pattern: 2 }).process(chord, 0, 4)
    const p = arp({ pattern: 2 })
    const parts = [0, 0.7, 1.3, 2, 2.6, 4].slice(0, -1).flatMap((from, i) => {
      const to = [0, 0.7, 1.3, 2, 2.6, 4][i + 1]!
      return p.process(i === 0 ? chord : [], from, to)
    })
    expect(summary(parts)).toEqual(summary(whole))
  })

  it('"all off" silences the arpeggio at once and cancels pending note-offs', () => {
    const p = arp({ gate: 1 })
    p.process(chord, 0, 0.7)
    const out = p.process([allOff(0.7)], 0.7, 2)
    expect(summary(out)).toEqual(['0.7:X'])
  })

  it('a new rate re-aligns to the new grid', () => {
    const p = arp({ rate: 1 })
    p.process(chord, 0, 0.5)
    p.setParam('rate', 2) // 1/16
    expect(beats(p.process([], 0.5, 1))).toEqual([0.5, 0.75])
  })

  it('random order is reproducible and only uses held notes', () => {
    const run = () => pitches(arp({ pattern: 4, rate: 3 }).process(chord, 0, 4))
    expect(run()).toEqual(run())
    expect(run().every((pitch) => [60, 64, 67].includes(pitch))).toBe(true)
    expect(new Set(run()).size).toBeGreaterThan(1)
  })

  it('a new chord starts the pattern over', () => {
    const p = arp()
    p.process(chord, 0, 1.2)
    p.process([off(1.4, 60), off(1.4, 64), off(1.4, 67)], 1.2, 1.5)
    expect(pitches(p.process([on(2, 62), on(2, 65)], 1.5, 3))).toEqual([62, 65])
  })
})

describe('echo', () => {
  it('follows each note with quieter repeats on the grid', () => {
    const echo = make('echo', { time: 1, repeats: 3, decay: 0.5 })
    const out = echo.process([on(0, 60, 0.8)], 0, 4)
    expect(ons(out).map((e) => [e.beat, e.velocity])).toEqual([
      [0, 0.8],
      [0.5, 0.4],
      [1, 0.2],
      [1.5, 0.1],
    ])
  })

  it('repeats that fall in a later range come out then', () => {
    const echo = make('echo', { time: 1, repeats: 2, decay: 0.5 })
    expect(ons(echo.process([on(0, 60)], 0, 0.6)).map((e) => e.beat)).toEqual([0, 0.5])
    expect(ons(echo.process([], 0.6, 2)).map((e) => e.beat)).toEqual([1])
  })

  it('"all off" cancels repeats still to come', () => {
    const echo = make('echo', { time: 1, repeats: 4, decay: 0.9 })
    echo.process([on(0, 60)], 0, 0.1)
    const out = echo.process([allOff(0.2)], 0.1, 5)
    expect(out).toEqual([allOff(0.2)])
  })
})

