import { describe, expect, it } from 'vitest'
import { ALL_OFF, BY_BEAT, BY_FRAME, BY_TIME, NOTE_OFF, NOTE_ON, NoteEvents } from './note-events'
import { ROOT_PATH_HI, ROOT_PATH_LO } from './note-path'
import type { NoteEvent } from './types'

/** A small seeded generator, so a failure names its case. */
const generator = (seed: number) => {
  let state = seed >>> 0
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}

const KIND_ORDER = { allOff: 0, noteOff: 1, noteOn: 2 } as const

describe('NoteEvents', () => {
  it('sorts as a stable Array.prototype.sort with the comparisons the arrays had does, by time, by frame and by beat', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = generator(seed)
      // Few beats, kinds and frames, so equal keys are common; past the insertion sort's 32 rows often, and past the list's capacity.
      const size = seed % 10 === 0 ? 100 + next(300) : next(60)
      const rows = Array.from({ length: size }, (_, id) => ({ id, beat: next(6) / 2, kind: next(3), frame: next(5) }))
      for (const by of [BY_TIME, BY_FRAME, BY_BEAT]) {
        const list = new NoteEvents(4)
        for (const entry of rows) {
          const row = list.add(entry.kind)
          list.beat[row] = entry.beat
          list.frame[row] = entry.frame
          list.pitch[row] = entry.id
        }
        list.sort(by)
        const expected = [...rows]
          .sort((a, b) => (by === BY_FRAME ? a.frame - b.frame : by === BY_BEAT ? a.beat - b.beat : a.beat - b.beat || a.kind - b.kind))
          .map(({ id }) => id)
        expect(Array.from(list.pitch.subarray(0, list.count)), `seed ${seed}, by ${by}`).toEqual(expected)
        // Every column moved with its row.
        for (let row = 0; row < list.count; row++) {
          const entry = rows[list.pitch[row]!]!
          expect([list.beat[row], list.kind[row], list.frame[row]]).toEqual([entry.beat, entry.kind, entry.frame])
        }
      }
    }
  })

  it('orders a time sort as the arrays did: everything off, then note-offs, then note-ons at one beat', () => {
    const list = NoteEvents.from([
      { beat: 1, kind: 'noteOn', pitch: 60, velocity: 1 },
      { beat: 1, kind: 'noteOff', pitch: 61 },
      { beat: 0.5, kind: 'noteOn', pitch: 62, velocity: 1 },
      { beat: 1, kind: 'allOff' },
    ])
    list.sort(BY_TIME)
    expect(list.toArray().map((event) => [event.beat, KIND_ORDER[event.kind]])).toEqual([[0.5, 2], [1, 0], [1, 1], [1, 2]])
  })

  it('grows past its rows without dropping one, and gives back the events it was given', () => {
    const events: NoteEvent[] = []
    for (let i = 0; i < 100; i++) {
      events.push(
        i % 3 === 0
          ? { beat: i, kind: 'noteOn', pitch: i % 128, velocity: 0.5, identity: { source: 2, channel: i % 16, origin: i * 2 ** 30, place: i, pathHi: -i - 1, pathLo: i * 7 } }
          : i % 3 === 1
            ? { beat: i, kind: 'noteOff', pitch: i % 128 }
            : { beat: i, kind: 'allOff', ...(i % 2 ? { scope: { source: 3, channel: 4 } } : i % 4 ? { scope: { source: 5 } } : {}) },
      )
    }
    const list = new NoteEvents(2)
    for (const event of events) list.push(event)
    expect(list.count).toBe(100)
    expect(list.capacity).toBeGreaterThanOrEqual(100)
    expect(list.toArray()).toEqual(events)
    expect(NoteEvents.from(events).toArray()).toEqual(events)
  })

  it('copies, appends and moves whole rows, and a new row starts empty', () => {
    const from = NoteEvents.from([{ beat: 2, kind: 'noteOn', pitch: 64, velocity: 0.25, identity: { source: 1, channel: 2, origin: 3, place: 4 } }])
    const to = new NoteEvents(1)
    to.add(ALL_OFF)
    to.copy(from, 0)
    to.append(from)
    expect(to.toArray()).toEqual([{ beat: 0, kind: 'allOff' }, from.eventAt(0), from.eventAt(0)])
    expect(from.identityAt(0)).toEqual({ source: 1, channel: 2, origin: 3, place: 4, pathHi: ROOT_PATH_HI, pathLo: ROOT_PATH_LO })
    to.move(0, 1)
    expect(to.eventAt(0)).toEqual(from.eventAt(0))
    to.clear()
    const row = to.add(NOTE_OFF)
    expect(to.eventAt(row)).toEqual({ beat: 0, kind: 'noteOff', pitch: 0 })
    to.copyIdentity(row, from, 0)
    expect(to.eventAt(row)).toEqual({ beat: 0, kind: 'noteOff', pitch: 0, identity: from.identityAt(0) })
    expect(to.add(NOTE_ON)).toBe(1)
  })
})
