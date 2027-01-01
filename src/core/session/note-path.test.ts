import { describe, expect, it } from 'vitest'
import { NoteEvents } from './note-events'
import { ROOT_PATH_HI, ROOT_PATH_LO, mixArp, mixEcho, mixInterval, mixRoute } from './note-path'

/** A small seeded generator, so a failure names its case. */
const generator = (seed: number) => {
  let state = seed >>> 0
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}

type Token = (list: NoteEvents, row: number) => void

/**
 * The tokens the note effects mix in: routes out of 64 nodes' two outputs in four graphs (the heard-notes preview's 0 and three tracks'),
 * 8 intervals, arpeggio steps and echo repeats on grids.
 */
const tokens = (): { name: string; mix: Token }[] => {
  const all: { name: string; mix: Token }[] = []
  for (const graph of [0, 1, 2, 37]) {
    for (let node = 0; node < 64; node++) for (let output = 0; output < 2; output++) all.push({ name: `route ${graph} ${node} ${output}`, mix: (list, row) => mixRoute(list, row, graph, node, output) })
  }
  for (let index = 0; index < 8; index++) all.push({ name: `interval ${index}`, mix: (list, row) => mixInterval(list, row, index) })
  const beats = new Float64Array(1)
  for (let step = 0; step < 512; step++) {
    const beat = step * 0.125 + (step % 7 === 0 ? 1e-9 : 0)
    all.push({ name: `arp ${beat}`, mix: (list, row) => { beats[0] = beat; mixArp(list, row, beats, 0) } })
    for (let repeat = 1; repeat <= 8; repeat += 3) all.push({ name: `echo ${repeat} ${beat}`, mix: (list, row) => { beats[0] = beat; mixEcho(list, row, repeat, beats, 0) } })
  }
  return all
}

const scratch = new NoteEvents(1)
scratch.add(0)

const childOf = (hi: number, lo: number, mix: Token): [number, number] => {
  const list = scratch
  const row = 0
  list.pathHi[row] = hi
  list.pathLo[row] = lo
  mix(list, row)
  return [list.pathHi[row]!, list.pathLo[row]!]
}

describe('note paths', () => {
  it('give a child a path that differs from its parent\'s and from every sibling\'s, over parents at several depths', () => {
    const all = tokens()
    const next = generator(7)
    const parents: [number, number][] = [[ROOT_PATH_HI, ROOT_PATH_LO]]
    // Parents a few tokens deep, as a chain of effects makes them.
    for (let i = 0; i < 40; i++) {
      let [hi, lo] = parents[next(parents.length)]!
      ;[hi, lo] = childOf(hi, lo, all[next(all.length)]!.mix)
      parents.push([hi, lo])
    }
    for (const [hi, lo] of parents) {
      const seen = new Map<string, string>()
      for (const { name, mix } of all) {
        const child = childOf(hi, lo, mix)
        // Exact in each half: one parent's children differ in both.
        expect(child[0] === hi && child[1] === lo, `${name} keeps its parent's path`).toBe(false)
        const key = child.join(',')
        expect(seen.get(key), `${name} shares a path with a sibling`).toBeUndefined()
        seen.set(key, name)
      }
      expect(new Set([...seen.keys()].map((key) => key.split(',')[0])).size).toBe(all.length)
      expect(new Set([...seen.keys()].map((key) => key.split(',')[1])).size).toBe(all.length)
    }
  })

  it('are worked out from numbers only, the same in every run (ADR-0012): a pinned value', () => {
    expect(childOf(ROOT_PATH_HI, ROOT_PATH_LO, (list, row) => mixRoute(list, row, 1, 1, 0))).toEqual(childOf(ROOT_PATH_HI, ROOT_PATH_LO, (list, row) => mixRoute(list, row, 1, 1, 0)))
    const beats = Float64Array.of(-0)
    const zero = Float64Array.of(0)
    // −0 is the beat 0, as the beat's text always read.
    expect(childOf(ROOT_PATH_HI, ROOT_PATH_LO, (list, row) => mixArp(list, row, beats, 0))).toEqual(childOf(ROOT_PATH_HI, ROOT_PATH_LO, (list, row) => mixArp(list, row, zero, 0)))
    expect(childOf(ROOT_PATH_HI, ROOT_PATH_LO, (list, row) => mixRoute(list, row, 1, 1, 0))).toEqual([-1938078035, 1637146271])
  })
})
