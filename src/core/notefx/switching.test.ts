import { describe, expect, it, vi } from 'vitest'
import { type NoteEvent, NoteEvents, type NoteIdentity, noteKey } from '../session'
import { type NoteGraphSpec, type NoteUseSpec, NoteGraph } from './graph'
import { findNoteNode } from './registry'

/*
 * Switching a note effect or a note module use (ADR-0008 rule 19, I4b decision 11): a switch is a value that keeps every processor; off,
 * the processor releases what it made (a note-off at the range's start for every note it sounds, its pending notes dropped) and then
 * reads and writes nothing; bypass releases the same and passes its input on, keeping a table of what it passed, which it releases when
 * it switches back; a key held across a switch is not struck again.
 */

const id = (n: number): NoteIdentity => ({ source: 1, channel: 0, origin: n, place: 0 })
const on = (beat: number, pitch: number, n: number, velocity = 0.8): NoteEvent => ({ beat, kind: 'noteOn', pitch, velocity, identity: id(n) })
const off = (beat: number, pitch: number, n: number): NoteEvent => ({ beat, kind: 'noteOff', pitch, identity: id(n) })

interface TestNode {
  id: string
  type: string
  params?: Record<string, number>
  whenInactive?: 'bypass'
}

/** A graph spec from "a.out>b.in" wires, each node's parameters filled from its definition (`active` among them, on). */
const spec = (nodes: TestNode[], wires: string[], uses?: NoteUseSpec[]): NoteGraphSpec => ({
  nodes: nodes.map((node) => ({
    id: node.id,
    type: node.type,
    params: Object.fromEntries((findNoteNode(node.type)?.params ?? []).map((p) => [p.id, node.params?.[p.id] ?? p.default])),
    ...(node.whenInactive === undefined ? {} : { whenInactive: node.whenInactive }),
  })),
  connections: wires.map((wire) => {
    const [from, to] = wire.split('>') as [string, string]
    const [fromNode, fromPort] = from.split('.') as [string, string]
    const [toNode, toPort] = to.split('.') as [string, string]
    return { from: { node: fromNode, port: fromPort }, to: { node: toNode, port: toPort } }
  }),
  ...(uses === undefined ? {} : { uses }),
})

/** The graph driven range by range, what leaves it followed as an instrument would: the notes sounding, by identity, and every event. */
const player = (graph: NoteGraph) => {
  const sounding = new Map<string, NoteEvent>()
  const heard: NoteEvent[] = []
  /** The note-offs that left for a note not sounding (a second one, or one for a note that never left). */
  const strays: NoteEvent[] = []
  const play = (events: NoteEvent[], from: number, to: number): NoteEvent[] => {
    const out = graph.process(NoteEvents.from(events), from, to, new Map()).toArray()
    for (const event of out) {
      heard.push(event)
      if (event.kind === 'noteOn') sounding.set(noteKey(event), event)
      else if (event.kind === 'noteOff') {
        if (!sounding.delete(noteKey(event))) strays.push(event)
      } else sounding.clear()
    }
    return out
  }
  return { play, sounding, heard, strays }
}

/** The pitches sounding, sorted. */
const pitches = (sounding: Map<string, NoteEvent>): number[] => [...sounding.values()].map((event) => (event.kind === 'allOff' ? -1 : event.pitch)).sort((a, b) => a - b)
/** How many note-offs of each note left the graph, for the notes with more than one. */
const doubled = (heard: NoteEvent[]): string[] => {
  const counts = new Map<string, number>()
  for (const event of heard) if (event.kind === 'noteOff') counts.set(noteKey(event), (counts.get(noteKey(event)) ?? 0) + 1)
  return [...counts].filter(([, count]) => count > 1).map(([key]) => key)
}

/**
 * The four effects of the check, each switched in a graph with a parallel branch (`t`, an octave up) that the switch must leave alone: the
 * effect's params and its wiring to the sink. A chord is pressed at 0 and the switch comes at 1.1, while the chord is held and the effect's
 * own notes are pending.
 */
const effects: Array<[string, Record<string, number>, string[]]> = [
  // A 1/16 grid, gate 1: at 1.1 the step of 1.0 sounds, its note-off pending.
  ['arpeggiator', { rate: 2, gate: 1 }, ['e.out>o.in']],
  // 1/8 echoes: at 1.1 the second repeat (1.0) has started, its note-off pending, and the third (1.5) waits to start.
  ['echo', { time: 1, repeats: 3, decay: 1 }, ['e.out>o.in']],
  ['chord', { chord: 2 }, ['e.out>o.in']],
  // 60 inside, 64 and 67 outside, both branches to the sink.
  ['rangeSplit', { lowPitch: 0, highPitch: 62 }, ['e.inside>o.in', 'e.outside>o.in']],
]

const SWITCH = 1.1

const branched = (type: string, params: Record<string, number>, wires: string[], effect: Partial<TestNode> = {}): NoteGraphSpec =>
  spec(
    [{ id: 'c', type: 'clipNotes' }, { id: 'e', type, params: { ...params, ...effect.params }, ...(effect.whenInactive ? { whenInactive: effect.whenInactive } : {}) }, { id: 't', type: 'transpose', params: { semitones: 12 } }, { id: 'o', type: 'noteOut' }],
    ['c.out>e.in', ...wires, 'c.out>t.in', 't.out>o.in'],
  )

const CHORD = [on(0, 60, 1), on(0, 64, 2), on(0, 67, 3)]
const CHORD_UP = [72, 76, 79]
const RELEASED = [off(3, 60, 1), off(3, 64, 2), off(3, 67, 3)]

describe('a note effect switched off releases what it made, and the track\'s other notes go on', () => {
  it.each(effects)('%s, switched off while a chord is held and its own notes are pending', (type, params, wires) => {
    const graph = new NoteGraph()
    graph.sync(branched(type, params, wires))
    const { play, sounding, heard } = player(graph)
    play(CHORD, 0, SWITCH)
    expect(pitches(sounding).filter((pitch) => !CHORD_UP.includes(pitch)).length).toBeGreaterThan(0)
    expect(graph.sync(branched(type, params, wires, { params: { active: 0 } }))).toBe(false)
    const atSwitch = play([], SWITCH, 2)
    // Every note-off of the release at the range's start; the branch an octave up sounds on.
    expect(atSwitch.length).toBeGreaterThan(0)
    expect(atSwitch.every((event) => event.kind === 'noteOff' && event.beat === SWITCH)).toBe(true)
    expect(pitches(sounding)).toEqual(CHORD_UP)
    // Off, it reads nothing and writes nothing: a new press passes only the other branch.
    expect(play([on(2, 62, 4)], 2, 2.5).map((event) => (event as { pitch: number }).pitch)).toEqual([74])
    expect(pitches(sounding)).toEqual([72, 74, 76, 79])
    play([off(2.5, 60, 1), off(2.5, 62, 4)], 2.5, 3)
    play(RELEASED.slice(1), 3, 8)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
    expect(heard.some((event) => event.kind === 'allOff')).toBe(false)
  })

  it.each(effects)('%s, switched into bypass the same way: released, the held keys not struck again, new presses passed on, released when it switches back', (type, params, wires) => {
    const graph = new NoteGraph()
    graph.sync(branched(type, params, wires))
    const { play, sounding, heard } = player(graph)
    play(CHORD, 0, SWITCH)
    expect(graph.sync(branched(type, params, wires, { params: { active: 0 }, whenInactive: 'bypass' }))).toBe(false)
    const atSwitch = play([], SWITCH, 2)
    expect(atSwitch.length).toBeGreaterThan(0)
    expect(atSwitch.every((event) => event.kind === 'noteOff' && event.beat === SWITCH)).toBe(true)
    expect(pitches(sounding)).toEqual(CHORD_UP)
    // A held key released while bypassed: its note was released at the switch, so nothing more leaves for it but the other branch's.
    const releasedWhileBypassed = play([off(2, 60, 1)], 2, 2.25)
    expect(releasedWhileBypassed.map((event) => [event.kind, (event as { pitch: number }).pitch])).toEqual([['noteOff', 72]])
    // A key pressed while bypassed passes on as it is, beside the other branch (Range split has no pair: bypass is off there).
    const passes = type !== 'rangeSplit'
    play([on(2.25, 62, 4)], 2.25, 2.5)
    expect(pitches(sounding)).toEqual([...(passes ? [62] : []), 74, 76, 79])
    // Switched back on: what passed ends at the range's start; the key is not struck again through the effect.
    expect(graph.sync(branched(type, params, wires))).toBe(false)
    const back = play([], 2.5, 2.75)
    expect(back.map((event) => [event.beat, event.kind, (event as { pitch: number }).pitch])).toEqual(passes ? [[2.5, 'noteOff', 62]] : [])
    expect(pitches(sounding)).toEqual([74, 76, 79])
    play([off(2.75, 62, 4), off(2.75, 64, 2), off(2.75, 67, 3)], 2.75, 8)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
    expect(heard.some((event) => event.kind === 'allOff')).toBe(false)
  })

  it.each(effects)('%s, switched off and on again under a held key, the key then released: no stray note, nothing struck again', (type, params, wires) => {
    const graph = new NoteGraph()
    graph.sync(branched(type, params, wires))
    const { play, sounding, heard } = player(graph)
    play([on(0, 60, 1)], 0, SWITCH)
    graph.sync(branched(type, params, wires, { params: { active: 0 } }))
    play([], SWITCH, 1.5)
    graph.sync(branched(type, params, wires))
    const back = play([], 1.5, 2.5)
    expect(back.filter((event) => event.kind === 'noteOn')).toEqual([])
    expect(pitches(sounding)).toEqual([72])
    play([off(2.5, 60, 1)], 2.5, 8)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
    // On again, it plays the next press as ever.
    const next = play([on(8, 60, 2)], 8, 9)
    expect(next.filter((event) => event.kind === 'noteOn' && event.pitch !== 72).length).toBeGreaterThan(0)
  })
})

describe('a key held across a switch: its note-off never leaves twice, nor for a note that did not leave', () => {
  // One path to the sink, so no merger downstream hides a note-off the switched effect should not have sent: Range split's outside branch
  // alone, which the keys here (above 62) take.
  const single = (type: string, params: Record<string, number>, wires: string[], effect: Partial<TestNode> = {}): NoteGraphSpec =>
    spec([{ id: 'c', type: 'clipNotes' }, { id: 'e', type, params: { ...params, ...effect.params }, ...(effect.whenInactive ? { whenInactive: effect.whenInactive } : {}) }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', ...wires.slice(-1)])

  it.each(effects)('%s: off and on again under the key, then the key released', (type, params, wires) => {
    const graph = new NoteGraph()
    graph.sync(single(type, params, wires))
    const { play, sounding, strays } = player(graph)
    play([on(0, 64, 1)], 0, SWITCH)
    graph.sync(single(type, params, wires, { params: { active: 0 } }))
    play([], SWITCH, 1.5)
    graph.sync(single(type, params, wires))
    play([], 1.5, 2.5)
    play([off(2.5, 64, 1)], 2.5, 8)
    expect([...sounding.keys()]).toEqual([])
    expect(strays).toEqual([])
  })

  it.each(effects)('%s: into bypass under the key, the key released while bypassed, a key pressed and the effect back on before its release', (type, params, wires) => {
    const graph = new NoteGraph()
    graph.sync(single(type, params, wires))
    const { play, sounding, strays } = player(graph)
    play([on(0, 64, 1)], 0, SWITCH)
    graph.sync(single(type, params, wires, { params: { active: 0 }, whenInactive: 'bypass' }))
    play([], SWITCH, 2)
    expect(play([off(2, 64, 1)], 2, 2.25)).toEqual([])
    play([on(2.25, 66, 2)], 2.25, 2.5)
    graph.sync(single(type, params, wires))
    play([], 2.5, 3)
    play([off(3, 66, 2)], 3, 8)
    expect([...sounding.keys()]).toEqual([])
    expect(strays).toEqual([])
  })
})

describe('a switch is a value', () => {
  it('keeps every processor: none made again, none reset, no everything-off at the output, and its parameters kept', () => {
    const definition = findNoteNode('arpeggiator')!
    const create = vi.spyOn(definition, 'create')
    try {
      const graph = new NoteGraph()
      graph.sync(branched('arpeggiator', { rate: 2, gate: 1, pattern: 1 }, ['e.out>o.in']))
      expect(create).toHaveBeenCalledTimes(1)
      const processor = create.mock.results[0]!.value as { reset(): void }
      const reset = vi.spyOn(processor, 'reset')
      const { play, heard } = player(graph)
      play(CHORD, 0, 1)
      const switches: Record<string, number>[] = [{ active: 0 }, {}, { active: 0 }]
      for (const [at, params] of switches.entries()) {
        expect(graph.sync(branched('arpeggiator', { rate: 2, gate: 1, pattern: 1 }, ['e.out>o.in'], { params, whenInactive: 'bypass' }))).toBe(false)
        play([], 1 + at, 2 + at)
      }
      graph.sync(branched('arpeggiator', { rate: 2, gate: 1, pattern: 1 }, ['e.out>o.in']))
      // Pressed again after the switches, the pattern is still "down": its parameter was kept.
      const steps = play([on(100, 60, 7), on(100, 64, 8)], 100, 100.5).filter((event) => event.kind === 'noteOn' && event.pitch < 72)
      expect(steps.map((event) => (event as { pitch: number }).pitch)).toEqual([64, 60])
      expect(create).toHaveBeenCalledTimes(1)
      expect(reset).not.toHaveBeenCalled()
      expect(heard.some((event) => event.kind === 'allOff')).toBe(false)
    } finally {
      create.mockRestore()
    }
  })

  it('a switch set live (automation, MIDI, a helper\'s binding) is read at the start of the next range, and an absent `active` is on', () => {
    const graph = new NoteGraph()
    graph.sync(branched('chord', { chord: 2 }, ['e.out>o.in']))
    const { play, sounding } = player(graph)
    play([on(0, 60, 1)], 0, 0.37)
    graph.setParam('e', 'active', 0)
    // Mid-way through the held note, at a range's start that is no beat of the input's: the release is there.
    const out = play([], 0.37, 1)
    expect(out.map((event) => [event.beat, event.kind, (event as { pitch: number }).pitch])).toEqual([[0.37, 'noteOff', 60], [0.37, 'noteOff', 64], [0.37, 'noteOff', 67]])
    expect(pitches(sounding)).toEqual([72])
    // A spec without `active` (an undo to before it was set) switches it back on.
    const plain = branched('chord', { chord: 2 }, ['e.out>o.in'])
    graph.sync({ ...plain, nodes: plain.nodes.map((node) => (node.id === 'e' ? { ...node, params: { chord: 2 } } : node)) })
    expect(pitches(sounding)).toEqual([72])
    play([on(1, 50, 2)], 1, 2)
    expect(pitches(sounding)).toEqual([50, 54, 57, 62, 72])
  })

  it('a range cut anywhere gives the same events as one range, a switch at a cut', () => {
    const run = (cuts: number[]) => {
      const graph = new NoteGraph()
      graph.sync(branched('arpeggiator', { rate: 3, gate: 0.9 }, ['e.out>o.in']))
      const { play } = player(graph)
      const input = [on(0, 57, 1), on(0, 61, 2), off(3.5, 57, 1), off(3.5, 61, 2)]
      const events: string[] = []
      for (let i = 0; i < cuts.length - 1; i++) {
        const from = cuts[i]!, to = cuts[i + 1]!
        if (from === 2) graph.setParam('e', 'active', 0)
        for (const event of play(input.filter((e) => e.beat >= from && e.beat < to), from, to)) events.push(`${event.beat}:${event.kind}:${(event as { pitch?: number }).pitch}`)
      }
      return events
    }
    expect(run([0, 0.3, 1, 1.7, 2, 3, 4])).toEqual(run([0, 2, 4]))
  })
})

describe('the bypass table and the release lists grow and keep their writes', () => {
  // One past what a table (8 notes) and a list (16 rows) start with, so the call that adds the row also grows the storage.
  it('a bypass releasing a 9th note it passed, and a chord releasing 20 notes', () => {
    const graph = new NoteGraph()
    const chain = (params: Record<string, number>, whenInactive?: 'bypass') =>
      spec([{ id: 'c', type: 'clipNotes' }, { id: 'e', type: 'chord', params: { chord: 6, ...params }, ...(whenInactive ? { whenInactive } : {}) }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', 'e.out>o.in'])
    graph.sync(chain({ active: 0 }, 'bypass'))
    const { play, sounding } = player(graph)
    play(Array.from({ length: 9 }, (_, i) => on(0, 40 + i, i + 1)), 0, 1)
    expect(sounding.size).toBe(9)
    graph.sync(chain({}))
    const back = play([], 1, 2)
    expect(back.filter((event) => event.kind === 'noteOff')).toHaveLength(9)
    expect(sounding.size).toBe(0)
    // On: five keys of a four-note chord, 20 notes released into one list at the switch.
    play(Array.from({ length: 5 }, (_, i) => on(2, 60 + i, 20 + i)), 2, 3)
    expect(sounding.size).toBe(20)
    graph.sync(chain({ active: 0 }))
    const released = play([], 3, 4)
    expect(released.map((event) => event.beat)).toEqual(Array(20).fill(3))
    expect(sounding.size).toBe(0)
  })

  it('an echo releasing a 9th original and the repeats it started, no repeat that had not started', () => {
    const graph = new NoteGraph()
    const chain = (params: Record<string, number>) => spec([{ id: 'c', type: 'clipNotes' }, { id: 'e', type: 'echo', params: { time: 0, repeats: 8, decay: 1, ...params } }, { id: 'o', type: 'noteOut' }], ['c.out>e.in', 'e.out>o.in'])
    graph.sync(chain({}))
    const { play, sounding } = player(graph)
    play(Array.from({ length: 9 }, (_, i) => on(0, 40 + i, i + 1)), 0, 0.3)
    // At 0.3: nine originals and nine first repeats (0.25 to 0.375) sound.
    expect(sounding.size).toBe(18)
    graph.sync(chain({ active: 0 }))
    const released = play([], 0.3, 4)
    expect(released.every((event) => event.kind === 'noteOff' && event.beat === 0.3)).toBe(true)
    expect(released).toHaveLength(18)
    expect(sounding.size).toBe(0)
  })
})

describe('note modules switch as nodes do (ADR-0008 rules 13, 18 and 19)', () => {
  /**
   * A use `u` of a module of a chord into an arpeggiator (`u/ch`, `u/arp`), its input the chord's and its output the arpeggiator's, paired;
   * fed by the clip notes, to the sink, beside a branch an octave up.
   */
  const moduleGraph = (use: Partial<NoteUseSpec> = {}, inner: { ch?: Partial<TestNode>; arp?: Partial<TestNode> } = {}, extra: { nodes?: TestNode[]; wires?: string[]; uses?: NoteUseSpec[] } = {}) =>
    spec(
      [
        { id: 'c', type: 'clipNotes' },
        { id: 'u/ch', type: 'chord', params: { chord: 2, ...inner.ch?.params }, ...(inner.ch?.whenInactive ? { whenInactive: inner.ch.whenInactive } : {}) },
        { id: 'u/arp', type: 'arpeggiator', params: { rate: 2, gate: 1, ...inner.arp?.params }, ...(inner.arp?.whenInactive ? { whenInactive: inner.arp.whenInactive } : {}) },
        { id: 't', type: 'transpose', params: { semitones: 12 } },
        { id: 'o', type: 'noteOut' },
        ...(extra.nodes ?? []),
      ],
      ['c.out>u/ch.in', 'u/ch.out>u/arp.in', 'u/arp.out>o.in', 'c.out>t.in', 't.out>o.in', ...(extra.wires ?? [])],
      [{ id: 'u', active: 1, outputs: [{ inner: { node: 'u/arp', port: 'out' }, paired: [{ node: 'u/ch', port: 'in' }] }], ...use }, ...(extra.uses ?? [])],
    )

  it('off while a chord is held and the arpeggio\'s notes pending: every node inside releases and stops, the other branch goes on', () => {
    const graph = new NoteGraph()
    graph.sync(moduleGraph())
    const { play, sounding, heard } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding).some((pitch) => pitch < 72)).toBe(true)
    expect(graph.sync(moduleGraph({ active: 0 }))).toBe(false)
    const atSwitch = play([], 1, 2)
    expect(atSwitch.every((event) => event.kind === 'noteOff' && event.beat === 1)).toBe(true)
    expect(pitches(sounding)).toEqual([72])
    // Off: a press reaches only the other branch.
    play([on(2, 50, 2)], 2, 3)
    expect(pitches(sounding)).toEqual([62, 72])
    play([off(3, 60, 1), off(3, 50, 2)], 3, 6)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
  })

  it('bypassed: after the inner nodes release, the output reads its paired input\'s feed, and switching back on releases what passed', () => {
    const graph = new NoteGraph()
    graph.sync(moduleGraph())
    const { play, sounding, heard } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    graph.sync(moduleGraph({ active: 0, whenInactive: 'bypass' }))
    const atSwitch = play([], 1, 2)
    expect(atSwitch.filter((event) => event.kind === 'noteOn')).toEqual([])
    expect(pitches(sounding)).toEqual([72])
    // The held key's release passes nothing; a new press passes the module as it is (no chord, no arpeggio).
    play([off(2, 60, 1)], 2, 2.5)
    play([on(2.5, 50, 2)], 2.5, 3)
    expect(pitches(sounding)).toEqual([50, 62])
    graph.sync(moduleGraph())
    const back = play([], 3, 3.01)
    expect(back.map((event) => [event.beat, event.kind, (event as { pitch: number }).pitch])).toEqual([[3, 'noteOff', 50]])
    play([off(3.5, 50, 2)], 3.01, 6)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
  })

  it('a use with no pair set to bypass is off; an unpaired output is silent while the use is bypassed', () => {
    const graph = new NoteGraph()
    const unpaired = (use: Partial<NoteUseSpec>) => moduleGraph({ outputs: [{ inner: { node: 'u/arp', port: 'out' }, paired: [] }], ...use })
    graph.sync(unpaired({ active: 0, whenInactive: 'bypass' }))
    const { play, sounding } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([72])
  })

  it('nested: an outer bypass passes its pair whatever the inner switches say; an inner bypass passes the inner pair while the outer runs; two uses of one module switch alone', () => {
    // An outer use `w` around `u`, its input `u`'s chord's, its output `u`'s arpeggiator's.
    const outer = (w: Partial<NoteUseSpec>, u: Partial<NoteUseSpec> = {}) =>
      spec(
        [
          { id: 'c', type: 'clipNotes' },
          { id: 'w/u/ch', type: 'chord', params: { chord: 2 } },
          { id: 'w/u/arp', type: 'arpeggiator', params: { rate: 2, gate: 1 } },
          { id: 'o', type: 'noteOut' },
        ],
        ['c.out>w/u/ch.in', 'w/u/ch.out>w/u/arp.in', 'w/u/arp.out>o.in'],
        [
          { id: 'w', active: 1, outputs: [{ inner: { node: 'w/u/arp', port: 'out' }, paired: [{ node: 'w/u/ch', port: 'in' }] }], ...w },
          { id: 'w/u', active: 1, outputs: [{ inner: { node: 'w/u/arp', port: 'out' }, paired: [{ node: 'w/u/ch', port: 'in' }] }], ...u },
        ],
      )
    const passes = (graphSpec: NoteGraphSpec): number[] => {
      const graph = new NoteGraph()
      graph.sync(graphSpec)
      const { play, sounding } = player(graph)
      play([on(0, 60, 1)], 0, 0.1)
      return pitches(sounding)
    }
    // Outer bypassed: the pair passes, the inner use on, off or bypassed alike.
    for (const u of [{}, { active: 0 }, { active: 0, whenInactive: 'bypass' as const }]) expect(passes(outer({ active: 0, whenInactive: 'bypass' }, u))).toEqual([60])
    // Outer off: nothing, whatever the inner says.
    expect(passes(outer({ active: 0 }, { active: 0, whenInactive: 'bypass' }))).toEqual([])
    // Outer on, inner bypassed: the inner pair passes; inner off: nothing; both on: the arpeggio's first note, the chord's root.
    expect(passes(outer({}, { active: 0, whenInactive: 'bypass' }))).toEqual([60])
    expect(passes(outer({}, { active: 0 }))).toEqual([])
    expect(passes(outer({}))).toEqual([60])
    // An outer bypass while the inner was bypassing, then back: the inner's passed note ends when the outer takes over (it stops), the
    // outer passes the key from its next press, and nothing is doubled or left.
    const graph = new NoteGraph()
    graph.sync(outer({}, { active: 0, whenInactive: 'bypass' }))
    const { play, sounding, heard } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([60])
    graph.sync(outer({ active: 0, whenInactive: 'bypass' }, { active: 0, whenInactive: 'bypass' }))
    expect(play([], 1, 2).map((event) => event.kind)).toEqual(['noteOff'])
    play([on(2, 62, 2)], 2, 3)
    expect(pitches(sounding)).toEqual([62])
    graph.sync(outer({}))
    play([off(3, 60, 1), off(3, 62, 2)], 3, 6)
    expect([...sounding.keys()]).toEqual([])
    expect(doubled(heard)).toEqual([])
  })

  it('two uses of one module switch independently', () => {
    const graph = new NoteGraph()
    const two = (a: Partial<NoteUseSpec>, b: Partial<NoteUseSpec>) =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 'a/t', type: 'transpose', params: { semitones: 1 } }, { id: 'b/t', type: 'transpose', params: { semitones: 1 } }, { id: 'o', type: 'noteOut' }],
        ['c.out>a/t.in', 'a/t.out>o.in', 'c.out>b/t.in', 'b/t.out>o.in'],
        [
          { id: 'a', active: 1, outputs: [{ inner: { node: 'a/t', port: 'out' }, paired: [{ node: 'a/t', port: 'in' }] }], ...a },
          { id: 'b', active: 1, outputs: [{ inner: { node: 'b/t', port: 'out' }, paired: [{ node: 'b/t', port: 'in' }] }], ...b },
        ],
      )
    graph.sync(two({}, { active: 0, whenInactive: 'bypass' }))
    const { play, sounding } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([60, 61])
    // Live on its flat id, as automation and MIDI set it.
    graph.setParam('a', 'active', 0)
    play([], 1, 2)
    expect(pitches(sounding)).toEqual([60])
  })
})

describe('a note module\'s exits end what they passed (I4b step 5\'s exits rule)', () => {
  /** A use `u` and what it does: its switch, and its outputs' inner ends with their pairs. */
  const useOf = (active: number, outputs: NoteUseSpec['outputs'], whenInactive?: 'bypass'): NoteUseSpec => ({ id: 'u', active, outputs, ...(whenInactive ? { whenInactive } : {}) })

  it('a source exposed straight on an output port: off, the note it passed ends; the key\'s own note-off later is dropped, the use off or on again', () => {
    for (const back of [false, true]) {
      const graph = new NoteGraph()
      const exposed = (active: number) => spec([{ id: 'u/c', type: 'clipNotes' }, { id: 'o', type: 'noteOut' }], ['u/c.out>o.in'], [useOf(active, [{ inner: { node: 'u/c', port: 'out' }, paired: [] }])])
      graph.sync(exposed(1))
      const { play, sounding, strays } = player(graph)
      play([on(0, 60, 1)], 0, 1)
      expect(pitches(sounding)).toEqual([60])
      graph.sync(exposed(0))
      expect(play([], 1, 2).map((event) => [event.beat, event.kind])).toEqual([[1, 'noteOff']])
      // Off, a press passes nothing.
      expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
      if (back) graph.sync(exposed(1))
      // On again, the held keys are not struck again; their note-offs leave nothing.
      expect(play([off(3, 60, 1), off(3, 62, 2)], 3, 4)).toEqual([])
      expect([...sounding.keys()]).toEqual([])
      expect(strays).toEqual([])
      if (back) {
        play([on(4, 64, 3)], 4, 5)
        expect(pitches(sounding)).toEqual([64])
      }
    }
  })

  /** A whole note graph grouped into one module, no ports: its clip notes straight to its sink, and through a chord to it too. */
  const grouped = (active: number) =>
    spec(
      [{ id: 'u/c', type: 'clipNotes' }, { id: 'u/ch', type: 'chord', params: { chord: 1 } }, { id: 'u/o', type: 'noteOut' }],
      ['u/c.out>u/ch.in', 'u/ch.out>u/o.in', 'u/c.out>u/o.in'],
      [useOf(active, [])],
    )

  it('a whole note graph grouped into a module and switched off is silent: its effects release, the sink\'s exit releases the source\'s notes; on again, a held key is not struck again', () => {
    const graph = new NoteGraph()
    graph.sync(grouped(1))
    const { play, sounding, strays } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    // The key, and the chord's fifth (its root is the key's pitch again, another identity).
    expect(pitches(sounding)).toEqual([60, 60, 67])
    graph.sync(grouped(0))
    const atSwitch = play([], 1, 2)
    expect(atSwitch.every((event) => event.kind === 'noteOff' && event.beat === 1)).toBe(true)
    expect([...sounding.keys()]).toEqual([])
    expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
    graph.sync(grouped(1))
    expect(play([], 3, 4)).toEqual([])
    play([off(4, 60, 1), off(4, 62, 2)], 4, 5)
    expect(strays).toEqual([])
    play([on(5, 64, 3)], 5, 6)
    expect(pitches(sounding)).toEqual([64, 64, 71])
  })

  it('a sink inside a bypassed use gets nothing from inside; the pair passes to the output port only', () => {
    const graph = new NoteGraph()
    const layout = (active: number) =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 'u/t', type: 'transpose', params: { semitones: 12 } }, { id: 'u/c', type: 'clipNotes' }, { id: 'u/o', type: 'noteOut' }, { id: 'o', type: 'noteOut' }],
        ['c.out>u/t.in', 'u/t.out>o.in', 'u/c.out>u/o.in'],
        [useOf(active, [{ inner: { node: 'u/t', port: 'out' }, paired: [{ node: 'u/t', port: 'in' }] }], 'bypass')],
      )
    graph.sync(layout(1))
    const { play, sounding, strays } = player(graph)
    // The clip notes reach both sources: through the transpose to the outer sink, and straight to the inner one.
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([60, 72])
    graph.sync(layout(0))
    play([], 1, 2)
    expect([...sounding.keys()]).toEqual([])
    // Bypassed: a press passes the pair to the outer sink, and the inner sink's source passes nothing.
    play([on(2, 62, 2)], 2, 3)
    expect(pitches(sounding)).toEqual([62])
    graph.sync(layout(1))
    play([off(3, 60, 1), off(3, 62, 2)], 3, 4)
    expect([...sounding.keys()]).toEqual([])
    expect(strays).toEqual([])
  })

  it('a sink inside an off use delivers its members\' release, and an outer source\'s held note ends at the stop; a press while off passes nothing; back on, the held key is not struck again and the next press plays', () => {
    const graph = new NoteGraph()
    // The outer clip notes straight into the inner sink (its module input is the sink's), and through a chord inside to it.
    const layout = (active: number) =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 'u/ch', type: 'chord', params: { chord: 1 } }, { id: 'u/o', type: 'noteOut' }],
        ['c.out>u/o.in', 'c.out>u/ch.in', 'u/ch.out>u/o.in'],
        [useOf(active, [])],
      )
    graph.sync(layout(1))
    const { play, sounding, strays } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([60, 60, 67])
    graph.sync(layout(0))
    const atStop = play([], 1, 2)
    expect(atStop).toHaveLength(3)
    expect(atStop.every((event) => event.kind === 'noteOff' && event.beat === 1)).toBe(true)
    expect([...sounding.keys()]).toEqual([])
    expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
    graph.sync(layout(1))
    expect(play([], 3, 4)).toEqual([])
    play([off(4, 60, 1), off(4, 62, 2)], 4, 5)
    expect(strays).toEqual([])
    play([on(5, 64, 3)], 5, 6)
    expect(pitches(sounding)).toEqual([64, 64, 71])
  })

  it('a module whose input port\'s inner end is its Note out, fed from outside through an effect: off and bypassed, silent', () => {
    // An outer transpose into the inner sink, and a pair elsewhere (an inner transpose between two ports) so that bypass is a bypass.
    const layout = (active: number, whenInactive?: 'bypass') =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'transpose', params: { semitones: 12 } }, { id: 'u/o', type: 'noteOut' }, { id: 'u/p', type: 'transpose' }, { id: 'o', type: 'noteOut' }],
        ['c.out>t.in', 't.out>u/o.in', 'c.out>u/p.in', 'u/p.out>o.in'],
        [useOf(active, [{ inner: { node: 'u/p', port: 'out' }, paired: [{ node: 'u/p', port: 'in' }] }], whenInactive)],
      )
    for (const whenInactive of [undefined, 'bypass' as const]) {
      const graph = new NoteGraph()
      graph.sync(layout(1, whenInactive))
      const { play, sounding, strays } = player(graph)
      play([on(0, 60, 1)], 0, 1)
      // Through the outer transpose into the inner sink, and through the paired transpose (0 semitones, another identity) out.
      expect(pitches(sounding)).toEqual([60, 72])
      graph.sync(layout(0, whenInactive))
      play([], 1, 2)
      expect([...sounding.keys()]).toEqual([])
      // A press: nothing reaches the inner sink; bypassed, the pair passes it out as it is.
      play([on(2, 62, 2)], 2, 3)
      expect(pitches(sounding)).toEqual(whenInactive ? [62] : [])
      graph.sync(layout(1, whenInactive))
      play([off(3, 60, 1), off(3, 62, 2)], 3, 4)
      expect([...sounding.keys()]).toEqual([])
      expect(strays).toEqual([])
    }
  })

  it('a sink inside an off use holds back what another use\'s boundary outside it feeds it, and passes what a use inside it releases', () => {
    // `w` (a transpose, its output exposed) outside `u`, wired into `u`'s sink; and `u/v` (a chord inside `u`) into the same sink.
    const layout = (u: number) =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 'w/t', type: 'transpose', params: { semitones: 12 } }, { id: 'u/v/ch', type: 'chord', params: { chord: 1 } }, { id: 'u/o', type: 'noteOut' }],
        ['c.out>w/t.in', 'w/t.out>u/o.in', 'c.out>u/v/ch.in', 'u/v/ch.out>u/o.in'],
        [
          { id: 'w', active: 1, outputs: [{ inner: { node: 'w/t', port: 'out' }, paired: [{ node: 'w/t', port: 'in' }] }] },
          useOf(u, []),
          { id: 'u/v', active: 1, outputs: [{ inner: { node: 'u/v/ch', port: 'out' }, paired: [{ node: 'u/v/ch', port: 'in' }] }] },
        ],
      )
    const graph = new NoteGraph()
    graph.sync(layout(1))
    const { play, sounding, strays, heard } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    expect(pitches(sounding)).toEqual([60, 67, 72])
    graph.sync(layout(0))
    expect(play([], 1, 2)).toHaveLength(3)
    expect([...sounding.keys()]).toEqual([])
    expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
    graph.sync(layout(1))
    play([off(3, 60, 1), off(3, 62, 2)], 3, 4)
    expect(strays).toEqual([])
    expect(doubled(heard)).toEqual([])
  })

  it('nested: a feed from an effect in u into a sink in u/v is held back by v when v stops, and ended once when u stops', () => {
    const layout = (u: number, v: number) =>
      spec(
        [{ id: 'c', type: 'clipNotes' }, { id: 'u/t', type: 'transpose', params: { semitones: 12 } }, { id: 'u/v/o', type: 'noteOut' }],
        ['c.out>u/t.in', 'u/t.out>u/v/o.in'],
        [useOf(u, []), { id: 'u/v', active: v, outputs: [] }],
      )
    for (const [u, v] of [[1, 0], [0, 1]]) {
      const graph = new NoteGraph()
      graph.sync(layout(1, 1))
      const { play, sounding, strays, heard } = player(graph)
      play([on(0, 60, 1)], 0, 1)
      expect(pitches(sounding)).toEqual([72])
      graph.sync(layout(u!, v!))
      expect(play([], 1, 2).map((event) => [event.beat, event.kind])).toEqual([[1, 'noteOff']])
      expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
      graph.sync(layout(1, 1))
      play([off(3, 60, 1), off(3, 62, 2)], 3, 4)
      expect([...sounding.keys()]).toEqual([])
      expect(strays).toEqual([])
      expect(doubled(heard)).toEqual([])
    }
  })

  it('nested: an inner use\'s exit inside a stopped outer use follows the outer one, and the outer passes what it releases', () => {
    const graph = new NoteGraph()
    const nested = (outer: number) =>
      spec(
        [{ id: 'w/u/c', type: 'clipNotes' }, { id: 'o', type: 'noteOut' }],
        ['w/u/c.out>o.in'],
        [
          { id: 'w', active: outer, outputs: [{ inner: { node: 'w/u/c', port: 'out' }, paired: [] }] },
          { id: 'w/u', active: 1, outputs: [{ inner: { node: 'w/u/c', port: 'out' }, paired: [] }] },
        ],
      )
    graph.sync(nested(1))
    const { play, sounding, strays } = player(graph)
    play([on(0, 60, 1)], 0, 1)
    graph.sync(nested(0))
    expect(play([], 1, 2).map((event) => event.kind)).toEqual(['noteOff'])
    expect(play([on(2, 62, 2)], 2, 3)).toEqual([])
    graph.sync(nested(1))
    play([off(3, 60, 1), off(3, 62, 2)], 3, 4)
    expect([...sounding.keys()]).toEqual([])
    expect(strays).toEqual([])
  })

  it('an exit releasing a 9th note it passed, and a sink\'s exit the same (one past a table\'s 8)', () => {
    const exposed = (active: number) => spec([{ id: 'u/c', type: 'clipNotes' }, { id: 'o', type: 'noteOut' }], ['u/c.out>o.in'], [useOf(active, [{ inner: { node: 'u/c', port: 'out' }, paired: [] }])])
    const sinkInside = (active: number) => spec([{ id: 'u/c', type: 'clipNotes' }, { id: 'u/o', type: 'noteOut' }], ['u/c.out>u/o.in'], [useOf(active, [])])
    for (const layout of [exposed, sinkInside]) {
      const graph = new NoteGraph()
      graph.sync(layout(1))
      const { play, sounding } = player(graph)
      play(Array.from({ length: 9 }, (_, i) => on(0, 40 + i, i + 1)), 0, 1)
      expect(sounding.size).toBe(9)
      graph.sync(layout(0))
      expect(play([], 1, 2).filter((event) => event.kind === 'noteOff' && event.beat === 1)).toHaveLength(9)
      expect(sounding.size).toBe(0)
    }
  })

  it('a graph whose exits all pass a releasing node keeps no exit table', () => {
    const graph = new NoteGraph()
    graph.sync(grouped(1))
    const inner = graph as unknown as { nodes: Map<string, { exits: unknown; levels: { exit: boolean }[] }> }
    expect(inner.nodes.get('u/o')!.exits).not.toBeNull()
    const effectsOnly = new NoteGraph()
    effectsOnly.sync(spec([{ id: 'c', type: 'clipNotes' }, { id: 'u/t', type: 'transpose' }, { id: 'u/o', type: 'noteOut' }], ['c.out>u/t.in', 'u/t.out>u/o.in'], [useOf(1, [])]))
    expect((effectsOnly as unknown as typeof inner).nodes.get('u/o')!.exits).toBeNull()
    // An effect outside the use feeding the sink inside it: an exit there, none on the input the inner effect feeds.
    const outside = new NoteGraph()
    outside.sync(spec([{ id: 'c', type: 'clipNotes' }, { id: 't', type: 'transpose' }, { id: 'u/t', type: 'transpose' }, { id: 'u/o', type: 'noteOut' }], ['c.out>t.in', 't.out>u/o.in', 'c.out>u/t.in', 'u/t.out>u/o.in'], [useOf(1, [])]))
    const exits = (outside as unknown as { nodes: Map<string, { exits: (unknown | null)[] | null; inputKeys: string[] }> }).nodes.get('u/o')!
    expect(exits.inputKeys.map((input, at) => [input, exits.exits![at] !== null])).toEqual([['t:out', true], ['u/t:out', false]])
  })

  it('a change of a use\'s outputs or pairs is structural (the graph restarts); its switch alone is not', () => {
    const layout = (use: Partial<NoteUseSpec>) =>
      spec([{ id: 'c', type: 'clipNotes' }, { id: 'u/t', type: 'transpose' }, { id: 'o', type: 'noteOut' }], ['c.out>u/t.in', 'u/t.out>o.in'], [{ id: 'u', active: 1, outputs: [{ inner: { node: 'u/t', port: 'out' }, paired: [{ node: 'u/t', port: 'in' }] }], ...use }])
    const graph = new NoteGraph()
    graph.sync(layout({}))
    expect(graph.sync(layout({ active: 0, whenInactive: 'bypass' }))).toBe(false)
    expect(graph.sync(layout({ outputs: [{ inner: { node: 'u/t', port: 'out' }, paired: [] }] }))).toBe(true)
    expect(graph.sync(layout({ outputs: [] }))).toBe(true)
  })
})
