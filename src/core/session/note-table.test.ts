import { describe, expect, it } from 'vitest'
import { CHANNEL_SCOPE, NO_SCOPE, NoteEvents, SOURCE_SCOPE } from './note-events'
import { NoteTable } from './note-table'

const notes = NoteEvents.from([
  { beat: 0, kind: 'noteOn', pitch: 60, velocity: 1, identity: { source: 1, channel: 0, origin: 1, place: 0 } },
  { beat: 0, kind: 'noteOn', pitch: 60, velocity: 1, identity: { source: 1, channel: 0, origin: 1, place: 0, pathHi: 3, pathLo: 4 } },
  { beat: 0, kind: 'noteOn', pitch: 60, velocity: 1, identity: { source: 2, channel: 1, origin: 1, place: 0 } },
  { beat: 0, kind: 'noteOn', pitch: 60, velocity: 1 },
  { beat: 0, kind: 'noteOn', pitch: 62, velocity: 1 },
])

describe('NoteTable', () => {
  it('finds a note by its identity, every field compared, or by its pitch when it has none, and never one by the other', () => {
    const table = new NoteTable(1, 1)
    for (let row = 0; row < notes.count; row++) {
      const entry = table.add(notes, row)
      table.values[entry] = row
    }
    expect(table.count).toBe(5)
    for (let row = 0; row < notes.count; row++) expect(table.find(notes, row)).toBe(row)
    const other = NoteEvents.from([{ beat: 0, kind: 'noteOff', pitch: 61, identity: { source: 1, channel: 0, origin: 1, place: 0 } }, { beat: 0, kind: 'noteOff', pitch: 64 }])
    // The identity decides, whatever the pitch; a note without one is its pitch.
    expect(table.find(other, 0)).toBe(0)
    expect(table.find(other, 1)).toBe(-1)
  })

  it('keeps the order notes were added in: a set of a note there keeps its place, a removal closes the gap', () => {
    const table = new NoteTable(1)
    for (const row of [2, 0, 4]) {
      const entry = table.set(notes, row)
      table.values[entry] = row
    }
    expect(table.set(notes, 0)).toBe(1)
    table.remove(0)
    expect([table.find(notes, 0), table.find(notes, 4), table.find(notes, 2)]).toEqual([0, 1, -1])
    expect(Array.from(table.values.subarray(0, table.count))).toEqual([0, 4])
  })

  it('a scope takes an identified note of its source (and channel), and no scope takes every note', () => {
    const table = new NoteTable(0)
    for (let row = 0; row < notes.count; row++) table.add(notes, row)
    const scopes = NoteEvents.from([{ beat: 0, kind: 'allOff' }, { beat: 0, kind: 'allOff', scope: { source: 1 } }, { beat: 0, kind: 'allOff', scope: { source: 2, channel: 0 } }, { beat: 0, kind: 'allOff', scope: { source: 2, channel: 1 } }])
    expect([scopes.identified[0], scopes.identified[1], scopes.identified[2]]).toEqual([NO_SCOPE, SOURCE_SCOPE, CHANNEL_SCOPE])
    const taken = (scope: number) => Array.from({ length: table.count }, (_, i) => table.inScopeOf(i, scopes, scope))
    expect(taken(0)).toEqual([true, true, true, true, true])
    expect(taken(1)).toEqual([true, true, false, false, false])
    expect(taken(2)).toEqual([false, false, false, false, false])
    expect(taken(3)).toEqual([false, false, true, false, false])
  })
})
