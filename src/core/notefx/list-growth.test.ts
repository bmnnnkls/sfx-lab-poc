import { describe, expect, it } from 'vitest'
import { NoteEvents, type NoteEvent, type NoteIdentity } from '../session'
import { NoteGraph } from './graph'
import { Merger } from './merge'
import { findNoteNode } from './registry'

/*
 * A list or a table that grows inside a call keeps every write (I4a step 6's review): each case fills one past what the list or table
 * starts with (a table 8 notes, a list 16 rows), so the call that adds the row also grows the storage, and a write through the columns
 * read before that call would land in the old arrays.
 */

const id = (n: number): NoteIdentity => ({ source: 1, channel: 0, origin: n, place: 0 })
const ons = (count: number, pitch: number, velocity = 1): NoteEvent[] => Array.from({ length: count }, (_, i) => ({ beat: 0, kind: 'noteOn', pitch: pitch + i, velocity, identity: id(i) }))
const offs = (count: number, pitch: number, beat = 1): NoteEvent[] => Array.from({ length: count }, (_, i) => ({ beat, kind: 'noteOff', pitch: pitch + i, identity: id(i) }))

describe('lists and tables that grow keep their writes', () => {
  it('a merger holding a 9th identified note releases it', () => {
    const merger = new Merger()
    merger.process(NoteEvents.from(ons(9, 60)))
    const out = merger.process(NoteEvents.from(offs(9, 60))).toArray()
    expect(out.map((event) => ('pitch' in event ? event.pitch : -1))).toEqual(Array.from({ length: 9 }, (_, i) => 60 + i))
  })

  it('a range split sends a 9th note’s note-off where its note-on went', () => {
    const split = findNoteNode('rangeSplit')!.create()
    split.setParam('lowPitch', 0)
    split.setParam('highPitch', 60)
    const span = { from: 0, to: 4, origin: 0 }
    expect(split.processAll!(NoteEvents.from(ons(9, 70)), span)[1]!.count).toBe(9)
    const second = split.processAll!(NoteEvents.from(offs(9, 70)), span)
    expect([second[0]!.count, second[1]!.count]).toEqual([0, 9])
  })

  it('an arpeggiator holding a 9-note chord plays every note at its velocity', () => {
    const arp = findNoteNode('arpeggiator')!.create()
    arp.setParam('pattern', 3) // as played
    arp.setParam('rate', 0) // quarters
    const out = arp.process(NoteEvents.from(ons(9, 60, 0.8)), 0, 9.5).toArray()
    expect(out.filter((event) => event.kind === 'noteOn').map((event) => (event as { velocity: number }).velocity)).toEqual(Array(10).fill(0.8))
  })

  it('a graph with 17 cancellations ends each at the range’s start', () => {
    const graph = new NoteGraph()
    graph.sync({ nodes: [{ id: 'c', type: 'clipNotes', params: {} }, { id: 'o', type: 'noteOut', params: {} }], connections: [{ from: { node: 'c', port: 'out' }, to: { node: 'o', port: 'in' } }] })
    for (let i = 0; i < 17; i++) graph.cancel({ source: i + 1 })
    const out = graph.process(new NoteEvents(), 2.5, 3, new Map()).toArray()
    // Every node puts the cancellations in front of what it is fed, the source and the sink here: 17 each.
    expect(out).toHaveLength(34)
    expect(out.map((event) => event.beat)).toEqual(Array(34).fill(2.5))
  })

  it('every node of a graph has its list for cancellations from its wiring on, before any cancellation (none is made in a render)', () => {
    const graph = new NoteGraph()
    graph.sync({
      nodes: [{ id: 'c', type: 'clipNotes', params: {} }, { id: 'e', type: 'echo', params: {} }, { id: 'o', type: 'noteOut', params: {} }],
      connections: [{ from: { node: 'c', port: 'out' }, to: { node: 'e', port: 'in' } }, { from: { node: 'e', port: 'out' }, to: { node: 'o', port: 'in' } }],
    })
    const lists = () => (graph as unknown as { ordered: { cancelled: unknown }[] }).ordered.map((node) => node.cancelled)
    const before = lists()
    expect(before).toHaveLength(3)
    expect(before.every((list) => list instanceof NoteEvents)).toBe(true)
    graph.cancel({ source: 1 })
    graph.process(new NoteEvents(), 0, 1, new Map())
    lists().forEach((list, i) => expect(list).toBe(before[i]))
  })
})
