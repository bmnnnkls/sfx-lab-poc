import { describe, expect, it } from 'vitest'
import { inNoteScope, noteKey, sameNote, type NoteIdentity, type NoteScope } from '../session'
import type { Voice } from './voice'
import { VoicePool } from './voice-pool'

/** The part of a voice the pool reads and drives. */
class FakeVoice {
  active = false
  released = false
  pitch = -1
  startedAt = 0
  constructor(readonly index: number, private readonly log: string[]) {}
  start(pitch: number, _velocity: number, startedAt: number): void {
    this.active = true
    this.released = false
    this.pitch = pitch
    this.startedAt = startedAt
    this.log.push(`start ${this.index}`)
  }
  release(): void {
    if (!this.active || this.released) return
    this.released = true
    this.log.push(`release ${this.index}`)
  }
}

/** The pool as it was before the scan: a `Map` of owners, `filter` and a sorted copy (transcribed from `e523abf`). */
class SortingPool {
  private clock = 0
  private readonly owners = new Map<FakeVoice, NoteIdentity>()
  constructor(readonly voices: readonly FakeVoice[]) {}
  get activeCount(): number {
    return this.voices.filter((voice) => voice.active).length
  }
  noteOn(pitch: number, velocity: number, identity?: NoteIdentity): void {
    const voice = this.allocate()
    this.owners.delete(voice)
    if (identity) this.owners.set(voice, identity)
    voice.start(pitch, velocity, this.clock++)
  }
  noteOff(pitch: number, identity?: NoteIdentity): void {
    const held = this.voices
      .filter((voice) => voice.active && !voice.released && (identity
        ? this.owners.has(voice) && noteKey({ pitch, identity: this.owners.get(voice) }) === noteKey({ pitch, identity })
        : !this.owners.has(voice) && voice.pitch === pitch))
      .sort((a, b) => a.startedAt - b.startedAt)
    held[0]?.release()
  }
  releaseAll(scope?: NoteScope): void {
    for (const voice of this.voices) if (inNoteScope(this.owners.get(voice), scope)) voice.release()
  }
  private allocate(): FakeVoice {
    const free = this.voices.find((voice) => !voice.active)
    if (free) return free
    const byAge = [...this.voices].sort((a, b) => a.startedAt - b.startedAt)
    return byAge.find((voice) => voice.released) ?? (byAge[0] as FakeVoice)
  }
}

const generator = (seed: number) => {
  let state = seed >>> 0
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}

const IDENTITIES: (NoteIdentity | undefined)[] = [
  undefined,
  { source: 'a', channel: 0, id: 'n1' },
  { source: 'a', channel: 0, id: 'n2' },
  { source: 'b', channel: 1, id: 'n1' },
  { source: 'a', channel: 0, id: 'n1', path: [0] },
  { source: 'a', channel: 0, id: 'n1', path: ['0'] },
]

describe('VoicePool', () => {
  it('starts and releases the voices the sorting pool did, over random notes, steals and releases', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const next = generator(seed)
      const count = 1 + next(6)
      const scanLog: string[] = [], sortLog: string[] = []
      const scanVoices = Array.from({ length: count }, (_, i) => new FakeVoice(i, scanLog))
      const sortVoices = Array.from({ length: count }, (_, i) => new FakeVoice(i, sortLog))
      const scan = new VoicePool(scanVoices as unknown as Voice[])
      const sort = new SortingPool(sortVoices)
      for (let step = 0; step < 300; step++) {
        const pitch = 60 + next(4)
        const identity = IDENTITIES[next(IDENTITIES.length)]
        const action = next(10)
        if (action < 5) { scan.noteOn(pitch, 1, identity); sort.noteOn(pitch, 1, identity) }
        else if (action < 9) { scan.noteOff(pitch, identity); sort.noteOff(pitch, identity) }
        else { const scope = next(2) ? { source: 'a' } : undefined; scan.releaseAll(scope); sort.releaseAll(scope) }
        // A voice that has gone quiet is free again (the instrument's render does this).
        if (next(4) === 0) { const v = next(count); scanVoices[v]!.active = scanVoices[v]!.active && !scanVoices[v]!.released; sortVoices[v]!.active = sortVoices[v]!.active && !sortVoices[v]!.released }
        expect(scan.activeCount, `seed ${seed}, step ${step}`).toBe(sort.activeCount)
      }
      expect(scanLog, `seed ${seed}`).toEqual(sortLog)
    }
  })
})

describe('sameNote', () => {
  it('agrees with comparing note keys', () => {
    const parts = [0, -0, 1, Number.NaN, Infinity, -Infinity, '1', 'null']
    const identities: NoteIdentity[] = [...IDENTITIES.filter((identity): identity is NoteIdentity => identity !== undefined)]
    for (const channel of parts) for (const step of parts) {
      identities.push({ source: 's', channel: channel as number, id: 'x', path: [step as string | number] })
    }
    identities.push({ source: 's', channel: 0, id: 'x', path: [] }, { source: 's', channel: 0, id: 'x' }, { source: 's', channel: 0, id: 'x', path: [1, 2] })
    for (const a of identities) for (const b of identities) {
      expect(sameNote(a, b), `${JSON.stringify(a)} ${JSON.stringify(b)}`).toBe(noteKey({ pitch: 0, identity: a }) === noteKey({ pitch: 0, identity: b }))
    }
  })
})
