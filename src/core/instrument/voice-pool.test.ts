import { describe, expect, it } from 'vitest'
import { NoteEvents, NoteTable, ROOT_PATH_HI, ROOT_PATH_LO, inNoteScope, noteKey, sameNote, sameRow, type NoteIdentity, type NoteScope } from '../session'
import { GLIDE_NOW, GLIDE_TARGET, createGlide } from './glide'
import { NOTE_STACK_SIZE } from './note-stack'
import { type PoolSettings, type PoolVoice, VoicePool } from './voice-pool'
import { VoiceRun } from './voice-run'

/** The part of a voice the pool reads and drives; each call logged, the level a released voice measures set by the test. */
class FakeVoice implements PoolVoice {
  active = false
  released = false
  fading = false
  pitch = -1
  startedAt = 0
  number = -1
  rendered = false
  velocity = 0
  readonly glide = createGlide()
  readonly level = new Float64Array(1)
  /** What `measurePeak` reports. */
  peak = 0
  constructor(readonly index: number, private readonly log: string[]) {}
  start(pitch: number, velocities: Float64Array, at: number, startedAt: number, number: number): void {
    const velocity = velocities[at]!
    this.active = true
    this.released = false
    this.pitch = pitch
    this.startedAt = startedAt
    this.number = number
    this.rendered = false
    this.velocity = velocity
    this.log.push(`start ${this.index} ${pitch} ${this.velocity}`)
  }
  legato(pitch: number): void {
    this.pitch = pitch
    this.log.push(`legato ${this.index} ${pitch}`)
  }
  release(): void {
    if (!this.active || this.released) return
    this.released = true
    this.log.push(`release ${this.index}`)
  }
  fadeOut(): void {
    this.release()
    this.fading = true
    this.log.push(`fade ${this.index}`)
  }
  reset(): void {
    this.active = false
    this.released = false
    this.fading = false
    this.rendered = false
    this.log.push(`reset ${this.index}`)
  }
  measurePeak(): void {
    this.level[0] = this.peak
  }
}

/**
 * ADR-0007 rule 4's pool written plainly, with `filter`, `sort` and a `Map` of owners, to hold the scan to: a free voice that is not a
 * spare, else the quietest released voice (of equal peaks the oldest), else the oldest held one but the lowest and the highest when
 * more than two are held (of equal keys the newest kept); the victim fades into the first free spare, or, never rendered or with no
 * spare free, is reset and restarted in place.
 */
class SortingPool {
  private clock = 0
  private readonly owners = new Map<FakeVoice, NoteIdentity>()
  readonly spares = new Set<number>()
  constructor(readonly voices: readonly FakeVoice[], spares: number) {
    for (let s = 0; s < spares; s++) this.spares.add(voices.length - 1 - s)
  }
  get activeCount(): number {
    return this.voices.filter((voice) => voice.active).length
  }
  noteOn(pitch: number, velocity: number, identity?: NoteIdentity): void {
    const voice = this.allocate()
    this.owners.delete(voice)
    if (identity) this.owners.set(voice, identity)
    voice.start(pitch, Float64Array.of(velocity), 0, this.clock++, 0)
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
  fadeEnded(index: number): void {
    this.voices[index]!.reset()
    this.spares.add(index)
  }
  private allocate(): FakeVoice {
    const free = this.voices.find((voice) => !voice.active && !this.spares.has(voice.index))
    if (free) return free
    const released = this.voices.filter((voice) => voice.active && voice.released && !voice.fading)
      .sort((a, b) => a.peak - b.peak || a.startedAt - b.startedAt)
    const held = this.voices.filter((voice) => voice.active && !voice.released && !voice.fading)
    const lowest = [...held].sort((a, b) => a.pitch - b.pitch || b.startedAt - a.startedAt)[0]
    const highest = [...held].sort((a, b) => b.pitch - a.pitch || b.startedAt - a.startedAt)[0]
    const candidates = held.length > 2 ? held.filter((voice) => voice !== lowest && voice !== highest) : held
    const victim = released[0] ?? [...candidates].sort((a, b) => a.startedAt - b.startedAt)[0]!
    this.owners.delete(victim)
    const spare = [...this.spares].sort((a, b) => a - b)[0]
    if (!victim.rendered || spare === undefined) {
      victim.reset()
      return victim
    }
    victim.fadeOut()
    this.spares.delete(spare)
    return this.voices[spare]!
  }
}

const generator = (seed: number) => {
  let state = seed >>> 0
  return (below: number): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}

/** Sources 1 ('a') and 2 ('b'), as the engine numbers them (I4a decision 17); the last two differ from the second only in their path. */
const IDENTITIES: (NoteIdentity | undefined)[] = [
  undefined,
  { source: 1, channel: 0, origin: 1, place: 0 },
  { source: 1, channel: 0, origin: 2, place: 0 },
  { source: 2, channel: 1, origin: 1, place: 0 },
  { source: 1, channel: 0, origin: 1, place: 0, pathHi: 5, pathLo: 9 },
  { source: 1, channel: 0, origin: 1, place: 0, pathHi: 5, pathLo: 10 },
]

const settings = (mode: PoolSettings['mode'], priority: PoolSettings['priority'] = 'last', glide: Partial<PoolSettings['glide']> = {}): PoolSettings => ({
  mode,
  priority,
  glide: { mode: 'off', time: 0.1, unit: 'seconds', ...glide },
})

describe('VoicePool', () => {
  it('starts, releases, fades and resets the voices the sorting pool does, over random notes, steals, renders and releases', () => {
    let steals = 0
    let fades = 0
    for (let seed = 1; seed <= 300; seed++) {
      const next = generator(seed)
      const count = 1 + next(6)
      const spares = next(3)
      const scanLog: string[] = [], sortLog: string[] = []
      const scanVoices = Array.from({ length: count + spares }, (_, i) => new FakeVoice(i, scanLog))
      const sortVoices = Array.from({ length: count + spares }, (_, i) => new FakeVoice(i, sortLog))
      const scan = new VoicePool(scanVoices, { spares })
      const sort = new SortingPool(sortVoices, spares)
      for (let step = 0; step < 300; step++) {
        const pitch = 60 + next(4)
        const identity = IDENTITIES[next(IDENTITIES.length)]
        const action = next(10)
        const before = scanVoices.filter((voice) => voice.fading).length
        if (action < 5) {
          if (!sortVoices.some((voice) => !voice.active && !sort.spares.has(voice.index))) steals++
          scan.noteOn(pitch, 1, identity)
          sort.noteOn(pitch, 1, identity)
        } else if (action < 9) {
          scan.noteOff(pitch, identity)
          sort.noteOff(pitch, identity)
        } else {
          const scope = next(2) ? { source: 1 } : undefined
          scan.releaseAll(scope)
          sort.releaseAll(scope)
        }
        if (scanVoices.filter((voice) => voice.fading).length > before) fades++
        // A render: some voices render a frame (their level a few steps apart, ties included), a fade may end, a released voice may fall
        // silent and be freed (the instrument's render does all of this).
        for (let v = 0; v < count + spares; v++) {
          const [a, b] = [scanVoices[v]!, sortVoices[v]!]
          if (next(3) === 0 && a.active) { a.rendered = true; b.rendered = true }
          const peak = next(4) / 4
          a.peak = peak
          b.peak = peak
          if (a.fading && next(3) === 0) { scan.fadeEnded(v); sort.fadeEnded(v) }
          else if (!a.fading && a.released && next(4) === 0) { a.active = false; b.active = false }
        }
        expect(scan.activeCount, `seed ${seed}, step ${step}`).toBe(sort.activeCount)
        expect(scan.newest(), `seed ${seed}, step ${step}`).toBe(newestOf(sortVoices))
      }
      expect(scanLog, `seed ${seed}`).toEqual(sortLog)
    }
    // The random walk reached every path.
    expect(steals).toBeGreaterThan(1000)
    expect(fades).toBeGreaterThan(500)
  })

  it('starts a note in the first free voice that is not a spare, as without spares, so a render without a steal allocates as before', () => {
    const log: string[] = []
    const voices = Array.from({ length: 5 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    for (const pitch of [60, 64, 67]) pool.noteOn(pitch, 1)
    voices[1]!.released = true
    voices[1]!.active = false
    pool.noteOn(72, 1)
    expect(log).toEqual(['start 0 60 1', 'start 1 64 1', 'start 2 67 1', 'start 1 72 1'])
  })

  it('with no voice to steal (only spares built), takes a free built spare, held back no more; with none built, plays nothing; never throws', () => {
    const log: string[] = []
    const voices = Array.from({ length: 4 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    // Built: the spare in slot 2 alone, as an instrument whose voices are still built can be (ADR-0010 rule 2).
    pool.built.set([0, 0, 1, 0])
    pool.noteOn(60, 1)
    expect(log).toEqual(['start 2 60 1'])
    expect(pool.isSpare(2)).toBe(false)
    // That one sounds and is built: the next note steals it, and with no built spare it is cut in place (ADR-0007 rule 4).
    voices[2]!.rendered = true
    pool.noteOn(64, 1)
    expect(log).toEqual(['start 2 60 1', 'reset 2', 'start 2 64 1'])
    // Nothing built: no note plays, in poly or in mono.
    const none = new VoicePool(Array.from({ length: 3 }, (_, i) => new FakeVoice(i, log)), { spares: 2 })
    none.built.fill(0)
    log.length = 0
    expect(() => none.noteOn(60, 1)).not.toThrow()
    none.configure({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0, unit: 'seconds' } })
    expect(() => none.noteOn(62, 1)).not.toThrow()
    expect(log).toEqual([])
    // Built later, the held mono note's next change sounds.
    none.built[0] = 1
    none.noteOn(64, 1)
    expect(log).toEqual(['start 0 64 1'])
  })

  it('takes a quieter released voice before an older one, then the oldest held one, keeping the lowest and the highest held notes', () => {
    const log: string[] = []
    const voices = Array.from({ length: 6 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    for (const pitch of [64, 72, 60, 67]) pool.noteOn(pitch, 1)
    for (const voice of voices) voice.rendered = voice.active
    pool.noteOff(64)
    pool.noteOff(72)
    voices[0]!.peak = 0.5
    voices[1]!.peak = 0.1
    log.length = 0
    pool.noteOn(50, 1) // the quieter released voice, 72's in slot 1, not the older 64
    expect(log).toEqual(['fade 1', 'start 4 50 1'])
    voices[4]!.rendered = true
    log.length = 0
    pool.noteOn(52, 1) // the other released voice
    expect(log).toEqual(['fade 0', 'start 5 52 1'])
    pool.fadeEnded(1)
    pool.fadeEnded(0)
    voices[5]!.rendered = true
    log.length = 0
    // Held: 60 (slot 2, the oldest), 67 (3), 50 (4, the lowest), 52 (5). The oldest of those not the lowest or the highest (67).
    pool.noteOn(55, 1)
    expect(log).toEqual(['release 2', 'fade 2', 'start 0 55 1'])
  })

  it('with two held notes or fewer protects none', () => {
    const log: string[] = []
    const voices = Array.from({ length: 4 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    pool.noteOn(60, 1)
    pool.noteOn(72, 1)
    for (const voice of voices) voice.rendered = voice.active
    log.length = 0
    pool.noteOn(66, 1)
    expect(log).toEqual(['release 0', 'fade 0', 'start 2 66 1'])
  })

  it('cuts a victim that never rendered, without a spare, and cuts when both spares are fading; a fading voice is never stolen again nor the newest', () => {
    const log: string[] = []
    const voices = Array.from({ length: 3 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    pool.noteOn(60, 1)
    pool.noteOn(62, 1) // 60 never rendered: cut in place
    expect(log).toEqual(['start 0 60 1', 'reset 0', 'start 0 62 1'])
    voices[0]!.rendered = true
    log.length = 0
    pool.noteOn(64, 1)
    expect(log).toEqual(['release 0', 'fade 0', 'start 1 64 1'])
    expect(pool.newest()).toBe(1)
    voices[1]!.rendered = true
    log.length = 0
    pool.noteOn(65, 1)
    expect(log).toEqual(['release 1', 'fade 1', 'start 2 65 1'])
    voices[2]!.rendered = true
    log.length = 0
    pool.noteOn(67, 1) // both spares fading: cut
    expect(log).toEqual(['reset 2', 'start 2 67 1'])
    expect(pool.activeCount).toBe(3)
    expect(pool.newest()).toBe(2)
    pool.fadeEnded(0)
    voices[2]!.rendered = true
    log.length = 0
    pool.noteOn(69, 1) // a spare again: 0, the first one free
    expect(log).toEqual(['release 2', 'fade 2', 'start 0 69 1'])
  })

  it('knows the spares a pool of any size will hold after adopting it now (`sparesAfterAdopt`), as `adopt` lays them out, over random notes and steals', () => {
    const rand = generator(7)
    let laidOut = 0
    for (let trial = 0; trial < 400; trial++) {
      const length = 3 + rand(8)
      const log: string[] = []
      const voices = Array.from({ length }, (_, i) => new FakeVoice(i, log))
      const running = new VoicePool(voices, { spares: 2 })
      for (let step = rand(30); step > 0; step--) {
        const op = rand(5)
        if (op <= 1) running.noteOn(40 + rand(30), 1)
        else if (op === 2) running.noteOff(40 + rand(30))
        else if (op === 3) for (const voice of voices) voice.rendered = voice.active
        else {
          const fading = voices.findIndex((voice) => voice.active && voice.fading)
          if (fading >= 0) running.fadeEnded(fading)
        }
      }
      // A pool of the same size, one smaller or larger (a change of the count): its voices take the running ones' state, as
      // `Instrument.adopt` hands it over, and a running voice past its last slot has faded out before (`retire`).
      const size = Math.max(3, length + rand(7) - 3)
      for (let v = size; v < length; v++) voices[v]!.reset()
      const predicted = new Uint8Array(size)
      running.sparesAfterAdopt(predicted)
      const next = Array.from({ length: size }, (_, i) => {
        const voice = new FakeVoice(i, log)
        const from = voices[i]
        if (from) Object.assign(voice, { active: from.active, released: from.released, fading: from.fading, pitch: from.pitch, startedAt: from.startedAt, rendered: from.rendered })
        return voice
      })
      const pool = new VoicePool(next, { spares: 2 })
      pool.adopt(running)
      expect(Array.from({ length: size }, (_, v) => (pool.isSpare(v) ? 1 : 0)), `trial ${trial}`).toEqual([...predicted])
      if ([...predicted].some((spare, v) => spare !== (v < length && running.isSpare(v) ? 1 : 0))) laidOut++
    }
    // Laid out again, not only copied, in many of them.
    expect(laidOut).toBeGreaterThan(40)
  })

  it('numbers each note by the run’s counter in the order the notes come, restarted with the run, while startedAt counts on', () => {
    const voices = Array.from({ length: 6 }, (_, i) => new FakeVoice(i, []))
    const run = new VoiceRun()
    const pool = new VoicePool(voices, { spares: 2, run })
    for (const pitch of [67, 60, 64]) pool.noteOn(pitch, 1)
    expect(voices.slice(0, 3).map(({ pitch, number, startedAt }) => [pitch, number, startedAt])).toEqual([[67, 0, 0], [60, 1, 1], [64, 2, 2]])
    expect(run.notes).toBe(3)
    run.restart()
    pool.noteOn(62, 1)
    expect([voices[3]!.number, voices[3]!.startedAt]).toEqual([0, 3])
    // A new pool on the same run (a rebuild) counts on.
    const rebuilt = Array.from({ length: 6 }, (_, i) => new FakeVoice(i, []))
    new VoicePool(rebuilt, { spares: 2, run }).noteOn(65, 1)
    expect(rebuilt[0]!.number).toBe(1)
  })
})

describe('sameNote', () => {
  it('agrees with comparing note keys', () => {
    // Every field an identity has, each over values that are equal and not (−0 and 0, an origin past 2³²), and a path left out against the root's.
    const parts = [0, -0, 1, 2 ** 40]
    const identities: NoteIdentity[] = [...IDENTITIES.filter((identity): identity is NoteIdentity => identity !== undefined)]
    for (const channel of parts) for (const step of parts) {
      identities.push({ source: 3, channel, origin: step, place: 0 }, { source: 3, channel: 0, origin: 1, place: step, pathHi: channel, pathLo: step })
    }
    identities.push({ source: 3, channel: 0, origin: 1, place: 0, pathHi: ROOT_PATH_HI, pathLo: ROOT_PATH_LO }, { source: 3, channel: 0, origin: 1, place: 0 }, { source: 3, channel: 0, origin: 1, place: 0, pathHi: 1, pathLo: 2 })
    for (const a of identities) for (const b of identities) {
      expect(sameNote(a, b), `${JSON.stringify(a)} ${JSON.stringify(b)}`).toBe(noteKey({ pitch: 0, identity: a }) === noteKey({ pitch: 0, identity: b }))
    }
  })
})

describe('identities on rows', () => {
  it('a row comparison and a table lookup agree with sameNote over values the columns hold', () => {
    // Source, channel and path halves are 32-bit integers in their columns, origin and place doubles: values each holds as it is.
    const small = [0, 1, -5]
    const wide = [0, -0, 1, 2 ** 40]
    const identities: NoteIdentity[] = []
    for (const source of [1, 2]) for (const channel of small) for (const origin of wide) identities.push({ source, channel, origin, place: 3 })
    for (const place of wide) for (const pathHi of small) for (const pathLo of small) identities.push({ source: 1, channel: 0, origin: 1, place, pathHi, pathLo })
    identities.push({ source: 1, channel: 0, origin: 1, place: 0 }, { source: 1, channel: 0, origin: 1, place: 0, pathHi: ROOT_PATH_HI, pathLo: ROOT_PATH_LO })
    const rows = NoteEvents.from(identities.map((identity) => ({ beat: 0, kind: 'noteOn' as const, pitch: 60, velocity: 1, identity })))
    for (let a = 0; a < identities.length; a++) {
      const table = new NoteTable(0, 1)
      table.add(rows, a)
      for (let b = 0; b < identities.length; b++) {
        const same = sameNote(identities[a]!, identities[b]!)
        expect(sameRow(rows, a, rows, b), `${JSON.stringify(identities[a])} ${JSON.stringify(identities[b])}`).toBe(same)
        expect(table.find(rows, b) === 0, `${JSON.stringify(identities[a])} ${JSON.stringify(identities[b])}`).toBe(same)
      }
    }
  })
})

/** The newest active voice that is not fading, as the pool reads it. */
const newestOf = (voices: readonly FakeVoice[]): number => {
  let newest = -1
  voices.forEach((voice, v) => {
    if (voice.active && !voice.fading && (newest < 0 || voice.startedAt > voices[newest]!.startedAt)) newest = v
  })
  return newest
}

/**
 * Mono and legato written plainly: the held notes in a list, oldest first, the oldest dropped past 64; the priority's pick by a
 * sort (the newest, or the lowest or the highest key, of equal keys the newest); a change of pick starts the voice again (mono, or
 * legato with no key held as the note came) or changes its key (legato); the last held note's end releases it.
 */
class SortingStack {
  private held: Array<{ key: number; velocity: number; identity?: NoteIdentity; order: number }> = []
  private order = 0
  private sounding: (typeof this.held)[number] | undefined
  released = true
  constructor(private readonly mode: 'mono' | 'legato', private readonly priority: 'last' | 'low' | 'high', private readonly log: string[]) {}
  private pick() {
    if (this.priority === 'last') return this.held[this.held.length - 1]
    const sign = this.priority === 'low' ? 1 : -1
    return [...this.held].sort((a, b) => sign * (a.key - b.key) || b.order - a.order)[0]
  }
  private go(keyHeld: boolean): void {
    const pick = this.pick()
    if (pick === this.sounding) return
    this.sounding = pick
    if (!pick) {
      if (!this.released) this.log.push('release 0')
      this.released = true
      return
    }
    if (this.mode === 'legato' && keyHeld && !this.released) this.log.push(`legato 0 ${pick.key}`)
    else this.log.push(`start 0 ${pick.key} ${pick.velocity}`)
    this.released = false
  }
  noteOn(key: number, velocity: number, identity?: NoteIdentity): void {
    const keyHeld = this.held.length > 0
    this.held.push({ key, velocity, ...(identity ? { identity } : {}), order: this.order++ })
    if (this.held.length > NOTE_STACK_SIZE) this.held.shift()
    this.go(keyHeld)
  }
  noteOff(key: number, identity?: NoteIdentity): void {
    const index = this.held.findIndex((entry) => (identity ? entry.identity !== undefined && sameNote(entry.identity, identity) : entry.identity === undefined && entry.key === key))
    if (index < 0) return
    this.held.splice(index, 1)
    this.go(true)
  }
  releaseAll(scope?: NoteScope): void {
    this.held = this.held.filter((entry) => !inNoteScope(entry.identity, scope))
    this.go(true)
  }
}

describe('mono and legato', () => {
  for (const mode of ['mono', 'legato'] as const) {
    for (const priority of ['last', 'low', 'high'] as const) {
      it(`${mode}, ${priority} priority: the voice plays what the sorting stack picks over random notes, note-offs and scoped releases`, () => {
        for (let seed = 1; seed <= 60; seed++) {
          const next = generator(seed * 7 + priority.length)
          const scanLog: string[] = [], sortLog: string[] = []
          const voices = Array.from({ length: 4 }, (_, i) => new FakeVoice(i, scanLog))
          const pool = new VoicePool(voices, { spares: 2 })
          pool.configure(settings(mode, priority))
          const model = new SortingStack(mode, priority, sortLog)
          // Many identities, so the stack holds many entries at once (up to about 48: never full; the overflow has a test of its own).
          const identities = [undefined, ...Array.from({ length: 90 }, (_, i): NoteIdentity => ({ source: i % 3 ? 1 : 2, channel: 0, origin: i, place: 0 }))]
          for (let step = 0; step < 400; step++) {
            const key = 48 + next(24)
            const identity = identities[next(next(5) === 0 ? identities.length : 6)]
            const velocity = (1 + next(8)) / 8
            const action = next(20)
            if (action < 11) {
              pool.noteOn(key, velocity, identity)
              model.noteOn(key, velocity, identity)
            } else if (action < 19) {
              pool.noteOff(key, identity)
              model.noteOff(key, identity)
            } else {
              const scope = next(2) ? { source: 1 } : undefined
              pool.releaseAll(scope)
              model.releaseAll(scope)
            }
            expect(scanLog, `seed ${seed}, step ${step}`).toEqual(sortLog)
          }
          // One voice, whatever the count says.
          expect(voices.slice(1).every((voice) => !voice.active)).toBe(true)
        }
      })
    }
  }

  it('mono starts the voice again on every change of note, and a returned-to note sounds at its own velocity; legato changes only the key', () => {
    for (const mode of ['mono', 'legato'] as const) {
      const log: string[] = []
      const voices = Array.from({ length: 3 }, (_, i) => new FakeVoice(i, log))
      const pool = new VoicePool(voices, { spares: 2 })
      pool.configure(settings(mode))
      pool.noteOn(60, 0.5)
      pool.noteOn(64, 1)
      pool.noteOff(64)
      pool.noteOff(60)
      expect(log).toEqual(mode === 'mono'
        ? ['start 0 60 0.5', 'start 0 64 1', 'start 0 60 0.5', 'release 0']
        : ['start 0 60 0.5', 'legato 0 64', 'legato 0 60', 'release 0'])
    }
  })

  it('a full stack drops its oldest note: the 65th note-on pushes it out, its note-off finds nothing, and the priority picks among the rest', () => {
    for (const mode of ['mono', 'legato'] as const) {
      for (const priority of ['last', 'low', 'high'] as const) {
        const log: string[] = []
        const voices = Array.from({ length: 3 }, (_, i) => new FakeVoice(i, log))
        const pool = new VoicePool(voices, { spares: 2 })
        pool.configure(settings(mode, priority))
        const identity = (i: number): NoteIdentity => ({ source: 1, channel: 0, origin: i, place: 0 })
        // The first note is the lowest key under low priority and the highest under high, so it sounds until it is dropped; the
        // others are 64 distinct keys from 40 to 103.
        const first = priority === 'high' ? 120 : 20
        const keyOf = (i: number): number => (i === 0 ? first : 40 + ((i * 37) % 64))
        for (let i = 0; i < NOTE_STACK_SIZE; i++) pool.noteOn(keyOf(i), 1, identity(i))
        const full = priority === 'last' ? keyOf(NOTE_STACK_SIZE - 1) : first
        expect(voices[0]!.pitch, `${mode}, ${priority}: 64 held`).toBe(full)
        pool.noteOn(keyOf(NOTE_STACK_SIZE), 1, identity(NOTE_STACK_SIZE)) // the 65th: the oldest, n0, is dropped
        const picked = priority === 'last' ? keyOf(NOTE_STACK_SIZE) : priority === 'low' ? 40 : 103
        expect(voices[0]!.pitch, `${mode}, ${priority}: after the 65th`).toBe(picked)
        log.length = 0
        pool.noteOff(first, identity(0)) // dropped: nothing to end
        expect(log, `${mode}, ${priority}: the dropped note's note-off`).toEqual([])
        expect(voices[0]!.pitch).toBe(picked)
        // The 64 notes still held end one by one; the last note-off releases the voice.
        for (let i = 1; i <= NOTE_STACK_SIZE; i++) pool.noteOff(keyOf(i), identity(i))
        expect(log[log.length - 1], `${mode}, ${priority}: the last note-off releases`).toBe('release 0')
        expect(voices.slice(1).every((voice) => !voice.active)).toBe(true)
      }
    }
  })

  it('a mode change to poly hands the sounding note over: its note-off releases it, and a mono voice outside the stack is left alone', () => {
    const log: string[] = []
    const voices = Array.from({ length: 4 }, (_, i) => new FakeVoice(i, log))
    const pool = new VoicePool(voices, { spares: 2 })
    const a: NoteIdentity = { source: 1, channel: 0, origin: 1, place: 0 }
    pool.noteOn(48, 1, a) // a poly note, kept through the change
    pool.configure(settings('mono'))
    pool.noteOn(60, 1, { source: 1, channel: 0, origin: 2, place: 0 })
    pool.noteOn(62, 1, { source: 1, channel: 0, origin: 3, place: 0 })
    pool.noteOff(48, a)
    pool.configure(settings('poly'))
    pool.noteOff(62, { source: 1, channel: 0, origin: 3, place: 0 })
    pool.noteOff(60, { source: 1, channel: 0, origin: 2, place: 0 }) // forgotten with the stack: nothing
    expect(log).toEqual(['start 0 48 1', 'start 1 60 1', 'start 1 62 1', 'release 0', 'release 1'])
  })
})

describe('glide', () => {
  const glided = (glide: Partial<PoolSettings['glide']>, mode: PoolSettings['mode'] = 'poly') => {
    const voices = Array.from({ length: 4 }, (_, i) => new FakeVoice(i, []))
    const run = new VoiceRun()
    const pool = new VoicePool(voices, { spares: 0, run, sampleRate: 1000 })
    pool.configure(settings(mode, 'last', glide))
    return { voices, run, pool }
  }

  it('the run’s first note does not glide; the next glides from where the last started note is now, at the rate its time or unit says', () => {
    const { voices, run, pool } = glided({ mode: 'always', time: 0.5 })
    pool.noteOn(60, 1)
    expect(Array.from(voices[0]!.glide)).toEqual([60, 60, 0])
    pool.noteOn(72, 1)
    expect(Array.from(voices[1]!.glide)).toEqual([60, 72, 12 / 500])
    run.advance(250)
    pool.noteOn(48, 1) // from where 72's glide is now, half-way
    expect(voices[2]!.glide[GLIDE_NOW]).toBeCloseTo(66, 12)
    expect(voices[2]!.glide[2]).toBeCloseTo(18 / 500, 15)
    const octave = glided({ mode: 'always', time: 0.5, unit: 'perOctave' })
    octave.pool.noteOn(60, 1)
    octave.pool.noteOn(84, 1)
    expect(octave.voices[1]!.glide[2]).toBe(12 / 500)
    run.restart()
    pool.noteOn(50, 1) // a new run: no glide
    expect(voices[3]!.glide[GLIDE_NOW]).toBe(50)
  })

  it('legato glides only while a key is held as the new note starts, in poly and in legato', () => {
    for (const mode of ['poly', 'legato'] as const) {
      const { voices, pool } = glided({ mode: 'legato', time: 0.5 }, mode)
      pool.noteOn(60, 1)
      pool.noteOn(64, 1)
      const second = mode === 'poly' ? voices[1]! : voices[0]!
      expect(second.glide[GLIDE_NOW]).toBe(60)
      expect(second.glide[GLIDE_TARGET]).toBe(64)
      pool.releaseAll()
      pool.noteOn(67, 1) // nothing held
      const third = mode === 'poly' ? voices[2]! : voices[0]!
      expect(third.glide[GLIDE_NOW]).toBe(67)
    }
  })
})
