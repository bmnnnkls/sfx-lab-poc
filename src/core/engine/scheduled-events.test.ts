import { describe, expect, it } from 'vitest'
import { type AudioEvent, NoteEvents } from '../session'
import { NoteTaps } from './note-taps'
import { INSERTION_SORT_LIMIT, type ScheduledEvent, ScheduledEvents, type ScheduledPayload, type ScheduledTarget } from './scheduled-events'

/** A small seeded generator, so a failure names its case. */
const generator = (seed: number) => {
  let state = seed >>> 0
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}

const target: ScheduledTarget = { runEvent: () => {} }
/** An audio track's stop at beat `id`: what the engine's list carries (an instrument track's notes are rows of its own list). */
const note = (id: number): AudioEvent => ({ beat: id, kind: 'stop' })

/** Fills a list as the engine does: add, then place each record at a frame and with an order. */
const fill = (events: ScheduledEvents, placed: readonly (readonly [number, number])[]): void => {
  events.clear()
  placed.forEach(([frame, order], id) => {
    events.add(target, note(id))
    const entry = events.at(events.count - 1)
    entry.frame = frame
    entry.order = order
  })
}

const ids = (events: ScheduledEvents): number[] => Array.from({ length: events.count }, (_, i) => events.at(i).beat)

describe('ScheduledEvents', () => {
  it('sorts as a stable Array.prototype.sort with the engine comparisons does', () => {
    const events = new ScheduledEvents()
    for (let seed = 1; seed <= 300; seed++) {
      const next = generator(seed)
      // Few frames and orders, so equal keys are common; up to past the initial capacity.
      // Up to past the insertion sort's limit too (its fallback must give the same order); a few large cases.
      const size = seed % 20 === 0 ? INSERTION_SORT_LIMIT + next(2000) : next(400)
      const placed = Array.from({ length: size }, () => [next(8), next(4)] as const)
      for (const byOrder of [false, true]) {
        fill(events, placed)
        events.sort(byOrder)
        const expected = placed
          .map(([frame, order], id) => ({ frame, order, id }))
          .sort((a, b) => a.frame - b.frame || (byOrder ? a.order - b.order : 0))
          .map(({ id }) => id)
        expect(ids(events), `seed ${seed}, byOrder ${byOrder}`).toEqual(expected)
      }
    }
  })

  it('grows past its records without dropping one, and keeps them in the order added', () => {
    const events = new ScheduledEvents()
    const placed = Array.from({ length: 1000 }, () => [0, 0] as const)
    fill(events, placed)
    expect(events.count).toBe(1000)
    events.sort(true)
    expect(ids(events)).toEqual(placed.map((_, id) => id))
  })

  it('reuses its records and lets go of their events when cleared', () => {
    const events = new ScheduledEvents()
    events.add(target, note(1))
    const first: ScheduledEvent = events.at(0)
    events.clear()
    expect(events.count).toBe(0)
    expect(first.event).toBeNull()
    expect(first.target).toBeNull()
    events.add(target, note(2))
    expect(events.at(0)).toBe(first)
    expect(first.beat).toBe(2)
  })

  it('runs an event on the track that scheduled it', () => {
    const ran: ScheduledPayload[] = []
    const track: ScheduledTarget = { runEvent: (event) => ran.push(event) }
    const events = new ScheduledEvents()
    const event = note(5)
    events.add(track, event)
    ScheduledEvents.run(events.at(0))
    expect(ran).toEqual([event])
  })
})

describe('NoteTaps', () => {
  it('reads a tap only in the pass it was written in, as a map cleared every pass would', () => {
    const taps = new NoteTaps()
    const tap = { clip: NoteEvents.from([{ beat: 1, kind: 'noteOn', pitch: 1, velocity: 1 }]), out: NoteEvents.from([{ beat: 2, kind: 'noteOn', pitch: 2, velocity: 1 }]) }
    expect(taps.get('a')).toBeUndefined()
    taps.set('a', tap)
    expect(taps.get('a')).toBe(tap)
    taps.clear()
    expect(taps.get('a')).toBeUndefined()
    const later = { clip: new NoteEvents(), out: new NoteEvents() }
    taps.set('a', later)
    expect(taps.get('a')).toBe(later)
    taps.delete('a')
    expect(taps.get('a')).toBeUndefined()
  })
})
