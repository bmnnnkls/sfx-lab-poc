import { NOTE_OFF, NOTE_ON, NoteEvents, type NoteIdentity, type NoteScope, inScope, scopeKind, wholePitch, writeIdentity } from '../session'
import { GLIDE_NOW, GLIDE_RATE, GLIDE_TARGET } from './glide'
import { NoteStack, PRIORITY_HIGH, PRIORITY_LAST, PRIORITY_LOW } from './note-stack'
import { isMapped } from '../tuning'
import { createTuneTable, tuneInto } from './tune-table'
import { RUN_HAS_LAST, VoiceRun } from './voice-run'

/**
 * The voices held back for a stolen voice's fade (ADR-0007 rule 4): the pool has the instrument's count and these. Four, so a chord of up
 * to four notes on a full pool fades every voice it steals (I5 step 13: with two, a chord's third and fourth steals were cut at full level).
 */
export const SPARE_VOICES = 4

/** How the pool plays its notes: `VoiceSettings` without the count and the unison, which rebuild the instrument (decision 8). */
export interface PoolSettings {
  readonly mode: 'poly' | 'mono' | 'legato'
  readonly priority: 'last' | 'low' | 'high'
  readonly glide: { readonly mode: 'off' | 'always' | 'legato'; readonly time: number; readonly unit: 'seconds' | 'perOctave' }
}

const POLY = 0
const MONO = 1
const LEGATO = 2
const GLIDE_OFF = 0
const GLIDE_ALWAYS = 1
const GLIDE_LEGATO = 2

/** What the pool reads and drives of a voice: `Voice` is one, and the pool's tests drive a fake. */
export interface PoolVoice {
  active: boolean
  released: boolean
  readonly fading: boolean
  readonly pitch: number
  startedAt: number
  readonly rendered: boolean
  readonly glide: Float64Array
  readonly level: Float64Array
  /** Starts a note at `pitch` with the velocity `velocities[at]` (read there, so no double crosses the call). */
  start(pitch: number, velocities: Float64Array, at: number, startedAt: number, number: number): void
  legato(pitch: number): void
  release(): void
  fadeOut(): void
  reset(): void
  measurePeak(): void
}

export interface PoolOptions {
  /** Voices of `voices` held back as spares, the last ones at first (`SPARE_VOICES` in an instrument; none by default). */
  readonly spares?: number
  /** The track's run (`VoiceRun`): the note-on counter and the last note's glide. Its own when not given. */
  readonly run?: VoiceRun
  /** For the glide's rate per frame. */
  readonly sampleRate?: number
  /** The instrument's tuning, the pitch each key plays (`tune-table.ts`), read at every note-on. Each key itself when not given. */
  readonly tune?: Float64Array
}

/**
 * Hands notes to voices (ADR-0007 rules 1, 2 and 4). Scans its voices and moves a stack of held notes in place; allocates nothing.
 *
 * * **Poly**: a note takes the first free voice that is not a spare. With none free it steals, in order, a released voice, the
 *   quietest first, else the oldest held one, leaving out the lowest and the highest held notes when more than two are held. The
 *   stolen voice fades out (`Voice.fadeOut`) while the note starts in a spare, which it takes the place of when its fade ends and it
 *   is reset (`fadeEnded`). With every spare fading, or a victim that has not rendered a frame since its note started (a chord on too
 *   few voices: that note never sounded), the victim is cut: reset and restarted in place.
 * * **Built voices only** (ADR-0010 rule 2): a voice not built yet (`built` 0: an instrument's voices are built in the background,
 *   after its install) is never handed out, as a free voice or as a spare: a note that finds no built voice free steals among the
 *   built ones, and until the spares are built a steal cuts. The spares and the fading voices are `SPARE_VOICES` together:
 *   `layoutSpares` keeps them so when the pool is laid out again (`adopt`).
 * * **Mono and legato** play one voice and a stack of held notes; the priority picks which sounds. Mono starts the voice again on
 *   every change of note (the gate dips, the ramps start afresh), legato changes only the key while a key is held. No fade, no reset.
 * * **Glide** slews from where the run's last started note is now (`VoiceRun`) to the new key; the run's first note does not glide.
 */
export class VoicePool<V extends PoolVoice = PoolVoice> {
  /** Counts note starts for good (each voice's `startedAt`): the steal order and `newest()` must not see a restart. */
  private clock = 0
  /** A note started since the last render: that voice's first block is the next one (`Instrument.render` reads and clears it). */
  started = false
  /**
   * The identity of the note each voice plays, by the voice's index, as numbers (I4a decision 17): 1 in `owned` and the identity in the
   * columns; 0 for a legacy caller's note, a fading voice and the mono voice.
   */
  private readonly owned: Uint8Array
  private readonly ownerSource: Int32Array
  private readonly ownerChannel: Int32Array
  private readonly ownerOrigin: Float64Array
  private readonly ownerPlace: Float64Array
  private readonly ownerPathHi: Int32Array
  private readonly ownerPathLo: Int32Array
  /** A note handed in as values (`noteOn`, `noteOff`: the tests' and the audition's), as a row. */
  private readonly single = new NoteEvents(1)
  /** 1 for a voice held back as a spare. */
  private readonly spare: Uint8Array
  /**
   * 1 for a voice the pool may hand out: built (`Instrument.place`), and, while an install that lays the pool out again waits, built in
   * its build too (`Instrument.restrict`). All 1 for a pool made whole.
   */
  readonly built: Uint8Array
  private readonly run: VoiceRun
  private readonly sampleRate: number
  /** The pitch each key plays: a note glides to and sounds at its key's entry (ADR-0007 rule 2: glide slews the tuned pitch). */
  private readonly tune: Float64Array
  private mode = POLY
  private priority = PRIORITY_LAST
  private glideMode = GLIDE_OFF
  private perOctave = false
  /** The glide's time in seconds. */
  private readonly glideTime = new Float64Array(1)
  private stack = new NoteStack()
  /** The voice mono and legato play, -1 until their first note. */
  private monoVoice = -1

  constructor(readonly voices: readonly V[], options: PoolOptions = {}) {
    const count = voices.length
    this.owned = new Uint8Array(count)
    this.ownerSource = new Int32Array(count)
    this.ownerChannel = new Int32Array(count)
    this.ownerOrigin = new Float64Array(count)
    this.ownerPlace = new Float64Array(count)
    this.ownerPathHi = new Int32Array(count)
    this.ownerPathLo = new Int32Array(count)
    this.spare = new Uint8Array(voices.length)
    this.built = new Uint8Array(voices.length).fill(1)
    const spares = Math.min(Math.max(0, options.spares ?? 0), voices.length - 1)
    this.spares = spares
    for (let s = 0; s < spares; s++) this.spare[voices.length - 1 - s] = 1
    this.run = options.run ?? new VoiceRun()
    this.sampleRate = options.sampleRate ?? 48000
    this.tune = options.tune ?? createTuneTable()
  }

  /**
   * Mode, priority and glide, from the next note on (decision 8: they are values, not a rebuild). A mono note sounding when the
   * mode turns to poly goes on as a poly note, its note-off releasing it; the other held notes of the stack are forgotten.
   */
  configure(settings: PoolSettings): void {
    const mode = settings.mode === 'mono' ? MONO : settings.mode === 'legato' ? LEGATO : POLY
    if (mode === POLY && this.mode !== POLY) {
      const stack = this.stack
      if (this.monoVoice >= 0 && stack.sounding >= 0) this.ownFromStack(this.monoVoice, stack.sounding)
      stack.clear()
      this.monoVoice = -1
    }
    this.mode = mode
    this.priority = settings.priority === 'low' ? PRIORITY_LOW : settings.priority === 'high' ? PRIORITY_HIGH : PRIORITY_LAST
    this.glideMode = settings.glide.mode === 'always' ? GLIDE_ALWAYS : settings.glide.mode === 'legato' ? GLIDE_LEGATO : GLIDE_OFF
    this.perOctave = settings.glide.unit === 'perOctave'
    const time = settings.glide.time
    this.glideTime[0] = Number.isFinite(time) && time > 0 ? time : 0
  }

  /** The spares the pool keeps (`SPARE_VOICES` in an instrument): spare and fading voices together, `layoutSpares`. */
  private readonly spares: number

  /**
   * At an install by identity (ADR-0010 rule 3), the running instrument's pool, over voices in the same slots (whose own state the
   * voices have taken, `Voice.adopt`): its voices' owners, its spares, its clock, its settings, its held notes and its mono voice go on
   * here. A pool of another size (a change of the count, ADR-0010 rule 2) takes the slots both have; the running voices past its last
   * slot have faded out before (`retire`), and the spares are laid out again (`layoutSpares`).
   */
  adopt(running: VoicePool<V>): void {
    this.clock = running.clock
    this.started = running.started
    const length = this.owned.length
    const both = Math.min(length, running.owned.length)
    for (let v = 0; v < length; v++) {
      if (v < both) {
        this.owned[v] = running.owned[v] as number
        this.ownerSource[v] = running.ownerSource[v] as number
        this.ownerChannel[v] = running.ownerChannel[v] as number
        this.ownerOrigin[v] = running.ownerOrigin[v] as number
        this.ownerPlace[v] = running.ownerPlace[v] as number
        this.ownerPathHi[v] = running.ownerPathHi[v] as number
        this.ownerPathLo[v] = running.ownerPathLo[v] as number
      } else this.owned[v] = 0
      this.spare[v] = v < both ? (running.spare[v] as number) : 0
    }
    this.mode = running.mode
    this.priority = running.priority
    this.glideMode = running.glideMode
    this.perOctave = running.perOctave
    this.glideTime.set(running.glideTime)
    this.stack = running.stack
    this.monoVoice = running.monoVoice < both ? running.monoVoice : -1
    if (length !== running.owned.length) this.layoutSpares()
  }

  /**
   * The spares and the fading voices made `spares` together again, as a pool keeps them (ADR-0007 rule 4: a steal takes a spare and
   * fades its victim, which becomes a spare when its fade ends), after the pool was laid out for another count or an install's wait
   * was called off: spares taken back, the lowest first, or given to free voices, the highest first, as a new pool's are the last; and
   * with no voice free, the voices above the count fade out over 3 ms, as stolen voices do (I4a decision 12), by the steal's order.
   * Runs at an install, not per note.
   */
  layoutSpares(): void {
    let held = arrangeSpares(this.spare, this.spares, this.voices)
    while (held < this.spares) {
      const victim = this.victim()
      if (victim < 0) break
      this.letGo(victim)
      held++
    }
  }

  /**
   * The voices a pool of `into.length` voices would hold back as spares if it adopted this one now (`adopt`, and `layoutSpares` for
   * another size), 1 for a spare, into `into`: what an instrument's build reads to know which slots a note will take after its install
   * (I4a decision 11). The voices past this pool's last slot are free; those past the other's have faded out before an install
   * (`retire`). A voice that `layoutSpares` would let go fades and becomes a spare only when its fade ends, so it is not one here.
   */
  sparesAfterAdopt(into: Uint8Array): void {
    const both = Math.min(into.length, this.voices.length)
    for (let v = 0; v < into.length; v++) into[v] = v < both ? (this.spare[v] as number) : 0
    if (into.length !== this.voices.length) arrangeSpares(into, this.spares, this.voices)
  }

  /**
   * Before an install that leaves the pool `from` voices (a change of the count, ADR-0010 rule 2): every voice from slot `from` on
   * lets its note go, as a stolen voice does (I4a decision 12): it fades out over 3 ms, or is cut when it has not rendered a frame. Their
   * slots are not handed out again (`built`, set by the instrument). A fading one fades on.
   */
  retire(from: number): void {
    const voices = this.voices
    for (let v = from; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (voice.active && !voice.fading) this.letGo(v)
    }
  }

  /** A voice from slot `from` on still sounds: its fade (`retire`) is not over. */
  retiring(from: number): boolean {
    const voices = this.voices
    for (let v = from; v < voices.length; v++) if ((voices[v] as PoolVoice).active) return true
    return false
  }

  /** The voice in `index` lets its note go as a stolen voice does: its identity given up, faded out over 3 ms, or cut when it never rendered. */
  private letGo(index: number): void {
    const voice = this.voices[index] as PoolVoice
    this.owned[index] = 0
    if (this.monoVoice === index) this.monoVoice = -1
    if (voice.rendered) voice.fadeOut()
    else voice.reset()
  }

  /** The voice in `index` is held back as a spare. */
  isSpare(index: number): boolean {
    return this.spare[index] === 1
  }

  get activeCount(): number {
    let count = 0
    for (let v = 0; v < this.voices.length; v++) if ((this.voices[v] as PoolVoice).active) count++
    return count
  }

  /**
   * The index of the newest sounding voice, -1 while none sounds: of the active voices (a releasing one counts until its audio
   * falls silent and it is freed; its outputs into shared parameters don't keep it alive, unless it has no audio path at all and
   * they still move, `Voice`), the one whose note started last, the largest `startedAt`; never a fading one. The note that steals
   * is the newest from its first frame. `startedAt` counts note-ons, and an instrument splits its block at its own note events, so
   * the newest voice changes at the note's frame. What a `newest` boundary reads (ADR-0004 "Voices and visibility") and what the
   * voices' indicators show.
   */
  newest(): number {
    const voices = this.voices
    let newest = -1
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (voice.active && !voice.fading && (newest < 0 || voice.startedAt > (voices[newest] as PoolVoice).startedAt)) newest = v
    }
    return newest
  }

  /** A note given as values (tests, the audition): `noteOnAt` on a row of its own. */
  noteOn(pitch: number, velocity: number, identity?: NoteIdentity): void {
    this.noteOnAt(this.singleRow(NOTE_ON, pitch, velocity, identity), 0)
  }

  /** A note-off given as values (tests, the audition): `noteOffAt` on a row of its own. */
  noteOff(pitch: number, identity?: NoteIdentity): void {
    this.noteOffAt(this.singleRow(NOTE_OFF, pitch, 0, identity), 0)
  }

  /** The note-on at row `row` of `list`: its pitch, its velocity and its identity are read there. */
  noteOnAt(list: NoteEvents, row: number): void {
    // The note's number: the run's counter, in the order the notes arrive (ADR-0012 rule 1, decision 16). Taken before the tuning is
    // asked, so a change of tuning renumbers nothing (it changes only what a key sounds like, ADR-0003) and `Note.random` and the seeds hold.
    const number = this.run.notes++
    const pitch = list.pitch[row] as number
    // A key the tuning leaves out plays nothing: no voice and no place in a mono stack. Its note-off finds nothing.
    if (!isMapped(this.tune, pitch)) return
    if (this.mode === POLY) {
      const keyHeld = this.anyHeld()
      const index = this.allocate()
      // No voice to play it in (while an instrument's voices are built): the note is not played.
      if (index < 0) return
      this.own(index, list, row)
      // The velocity read from the row where it is used: a double passed to a call that isn't inlined is boxed.
      this.startVoice(index, pitch, list.velocity, row, number, keyHeld)
      return
    }
    const stack = this.stack
    const keyHeld = stack.size > 0
    stack.push(list, row, number)
    const pick = stack.pick(this.priority)
    if (pick !== stack.sounding) this.sound(pick, keyHeld)
  }

  /**
   * Releases the note-off's identity (row `row` of `list`); legacy unidentified callers release their oldest matching pitch. Of several
   * matches, the oldest (and of equal ages the first), as a stable sort by age would put first. In mono and legato a held note leaves the
   * stack, and the voice goes to the note the priority picks next, or is released when none is held.
   */
  noteOffAt(list: NoteEvents, row: number): void {
    if (this.mode !== POLY) {
      const index = this.stack.find(list, row)
      if (index >= 0) {
        const sounding = index === this.stack.sounding
        this.stack.remove(index)
        if (sounding) this.afterSounding()
        return
      }
    }
    let oldest = -1
    const voices = this.voices
    const identified = list.identified[row] === 1
    const pitch = list.pitch[row] as number
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (!voice.active || voice.released || v === this.monoVoice) continue
      const matches = identified ? this.owns(v, list, row) : this.owned[v] === 0 && voice.pitch === pitch
      if (matches && (oldest < 0 || voice.startedAt < (voices[oldest] as PoolVoice).startedAt)) oldest = v
    }
    if (oldest >= 0) (voices[oldest] as PoolVoice).release()
  }

  /** Releases the notes in `scope` (every note without one). */
  releaseAll(scope?: NoteScope): void {
    this.releaseIn(scopeKind(scope), scope?.source ?? 0, scope?.channel ?? 0)
  }

  /** `releaseAll` with the scope as numbers (`inScope`'s kind, source and channel). */
  releaseIn(scope: number, source: number, channel: number): void {
    if (this.mode !== POLY && this.stack.removeScope(scope, source, channel)) this.afterSounding()
    // The mono voice has no owner: only an unscoped call reaches it here, and its stack is empty by then.
    for (let v = 0; v < this.voices.length; v++) {
      if (inScope(this.owned[v] as number, this.ownerSource[v] as number, this.ownerChannel[v] as number, scope, source, channel)) (this.voices[v] as PoolVoice).release()
    }
  }

  /** The pool's own row holding a note given as values; a pitch that is not a whole number is refused (`wholePitch`). */
  private singleRow(kind: number, pitch: number, velocity: number, identity?: NoteIdentity): NoteEvents {
    wholePitch(pitch)
    const single = this.single
    single.clear()
    const row = single.add(kind)
    single.pitch[row] = pitch
    single.velocity[row] = velocity
    if (identity) writeIdentity(single, row, identity)
    return single
  }

  /** Voice `index` plays the note of row `row` of `list` (its identity, or none). */
  private own(index: number, list: NoteEvents, row: number): void {
    const identified = list.identified[row] === 1 ? 1 : 0
    this.owned[index] = identified
    if (identified === 0) return
    this.ownerSource[index] = list.source[row] as number
    this.ownerChannel[index] = list.channel[row] as number
    this.ownerOrigin[index] = list.origin[row] as number
    this.ownerPlace[index] = list.place[row] as number
    this.ownerPathHi[index] = list.pathHi[row] as number
    this.ownerPathLo[index] = list.pathLo[row] as number
  }

  /** Voice `index` plays the mono stack's entry `entry`'s note (its identity, or none). */
  private ownFromStack(index: number, entry: number): void {
    const stack = this.stack
    this.owned[index] = stack.identified[entry] as number
    this.ownerSource[index] = stack.source[entry] as number
    this.ownerChannel[index] = stack.channel[entry] as number
    this.ownerOrigin[index] = stack.origin[entry] as number
    this.ownerPlace[index] = stack.place[entry] as number
    this.ownerPathHi[index] = stack.pathHi[entry] as number
    this.ownerPathLo[index] = stack.pathLo[entry] as number
  }

  /** Whether voice `index` plays the identified note of row `row` of `list`. */
  private owns(index: number, list: NoteEvents, row: number): boolean {
    return (
      this.owned[index] === 1 &&
      this.ownerSource[index] === list.source[row] &&
      this.ownerChannel[index] === list.channel[row] &&
      this.ownerOrigin[index] === list.origin[row] &&
      this.ownerPlace[index] === list.place[row] &&
      this.ownerPathHi[index] === list.pathHi[row] &&
      this.ownerPathLo[index] === list.pathLo[row]
    )
  }

  /** A fading voice has played its fade (`Instrument.render`): it is reset and becomes a spare, in place of the one its stealer took. */
  fadeEnded(index: number): void {
    ;(this.voices[index] as PoolVoice).reset()
    this.spare[index] = 1
  }

  /** The note that sounded left the stack: the voice goes to the note the priority picks now, or is released. */
  private afterSounding(): void {
    const stack = this.stack
    if (stack.size > 0) this.sound(stack.pick(this.priority), true)
    else if (this.monoVoice >= 0) (this.voices[this.monoVoice] as PoolVoice).release()
  }

  /**
   * Mono and legato: the voice plays the stack's entry `index`. `keyHeld` says whether a key was held as this note came: legato
   * then changes the key alone, and a legato glide glides. A first note, or one after the voice has ended, takes a voice as poly does.
   */
  private sound(index: number, keyHeld: boolean): void {
    const stack = this.stack
    stack.sounding = index
    const pitch = stack.keys[index] as number
    const mono = this.monoVoice
    const voice = mono >= 0 ? (this.voices[mono] as PoolVoice) : undefined
    if (voice === undefined || !voice.active || voice.fading) {
      const fresh = this.allocate()
      this.monoVoice = fresh
      if (fresh < 0) {
        // No voice to play it in (while an instrument's voices are built): it stays held in the stack, silent.
        stack.sounding = -1
        return
      }
      this.owned[fresh] = 0
      this.startVoice(fresh, pitch, stack.velocities, index, stack.numbers[index] as number, keyHeld)
      return
    }
    if (this.mode === LEGATO && keyHeld && !voice.released) {
      this.glideInto(voice.glide, pitch, true)
      voice.legato(pitch)
      return
    }
    this.startVoice(mono, pitch, stack.velocities, index, stack.numbers[index] as number, keyHeld)
  }

  /** Starts voice `index` at `pitch` with the velocity `velocities[at]`. */
  private startVoice(index: number, pitch: number, velocities: Float64Array, at: number, number: number, keyHeld: boolean): void {
    const voice = this.voices[index] as PoolVoice
    this.glideInto(voice.glide, pitch, keyHeld)
    voice.start(pitch, velocities, at, this.clock++, number)
    this.started = true
  }

  /**
   * The glide of a note going to `key` (ADR-0007 rule 2), written into its voice's `glide`, and made the run's last note: to the
   * key's tuned pitch (`tune`), from where the run's last started note is now, at a constant rate (by `time` the distance over the
   * time, by `perOctave` 12 semitones over it); not for the run's first note, a glide that is off, a zero time, or a legato glide
   * with no key held.
   */
  private glideInto(glide: Float64Array, key: number, keyHeld: boolean): void {
    const last = this.run.last
    const glides = this.glideMode === GLIDE_ALWAYS || (this.glideMode === GLIDE_LEGATO && keyHeld)
    tuneInto(this.tune, key, glide, GLIDE_TARGET)
    // Without a glide nothing fractional is read: a double read from a typed array is boxed where this runs unoptimised (a note-on
    // is rare enough in most scenes), and a key, or its pitch in the untuned table, is a small integer.
    const pitch = glide[GLIDE_TARGET] as number
    if (glides && last[RUN_HAS_LAST] === 1 && (this.glideTime[0] as number) > 0) {
      const from = last[GLIDE_NOW] as number
      const distance = pitch > from ? pitch - from : from - pitch
      const rate = (this.perOctave ? 12 : distance) / ((this.glideTime[0] as number) * this.sampleRate)
      glide[GLIDE_NOW] = from
      glide[GLIDE_RATE] = rate
      last[GLIDE_NOW] = from
      last[GLIDE_RATE] = rate
    } else {
      glide[GLIDE_NOW] = pitch
      glide[GLIDE_RATE] = 0
      last[GLIDE_NOW] = pitch
      last[GLIDE_RATE] = 0
    }
    last[GLIDE_TARGET] = pitch
    last[RUN_HAS_LAST] = 1
  }

  /** A key is held on a poly voice now (not released, not fading): a legato glide glides. */
  private anyHeld(): boolean {
    const voices = this.voices
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (voice.active && !voice.released && !voice.fading) return true
    }
    return false
  }

  /**
   * The voice a new note starts in: the first free built one that is not a spare, else what a steal frees (`steal`). With no voice to
   * steal (the built voices all spares or fading, as can happen while an instrument's voices are built, ADR-0010 rule 2), a free built
   * spare, held back no more (the spares are laid out again as voices are built, `layoutSpares`); with none, -1: the note is not played.
   */
  private allocate(): number {
    const voices = this.voices
    const spare = this.spare
    const built = this.built
    for (let v = 0; v < voices.length; v++) if (!(voices[v] as PoolVoice).active && spare[v] === 0 && built[v] === 1) return v
    const victim = this.victim()
    if (victim >= 0) return this.steal(victim)
    for (let v = 0; v < voices.length; v++) {
      if ((voices[v] as PoolVoice).active || spare[v] === 0 || built[v] === 0) continue
      spare[v] = 0
      return v
    }
    return -1
  }

  /**
   * ADR-0007 rule 4's order: a released voice, the quietest first (`Voice.measurePeak`: the peak of its note's last block or more,
   * held or released, the window spanning the release; of equal peaks the oldest, then the first); otherwise the oldest held voice,
   * leaving out the lowest and the highest held notes when more than two are held (of equal keys the newest is the one kept). A fading
   * voice is never stolen again.
   */
  private victim(): number {
    const voices = this.voices
    let quietest = -1
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (!voice.active || !voice.released || voice.fading) continue
      voice.measurePeak()
      if (quietest < 0) {
        quietest = v
        continue
      }
      const best = voices[quietest] as PoolVoice
      const level = voice.level[0] as number
      const bestLevel = best.level[0] as number
      if (level < bestLevel || (level === bestLevel && voice.startedAt < best.startedAt)) quietest = v
    }
    if (quietest >= 0) return quietest

    let held = 0
    let lowest = -1
    let highest = -1
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (!voice.active || voice.released || voice.fading) continue
      held++
      if (lowest < 0) {
        lowest = v
        highest = v
        continue
      }
      const low = voices[lowest] as PoolVoice
      const high = voices[highest] as PoolVoice
      if (voice.pitch < low.pitch || (voice.pitch === low.pitch && voice.startedAt > low.startedAt)) lowest = v
      if (voice.pitch > high.pitch || (voice.pitch === high.pitch && voice.startedAt > high.startedAt)) highest = v
    }
    let oldest = -1
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as PoolVoice
      if (!voice.active || voice.released || voice.fading) continue
      if (held > 2 && (v === lowest || v === highest)) continue
      if (oldest < 0 || voice.startedAt < (voices[oldest] as PoolVoice).startedAt) oldest = v
    }
    return oldest
  }

  /**
   * Steals `victim` for a new note and returns where the note starts: in a spare while the victim fades out, or in the victim's own
   * place, reset, when it never rendered a frame of its note or no spare is free. The victim's identity is given up either way.
   */
  private steal(victim: number): number {
    const voice = this.voices[victim] as PoolVoice
    this.owned[victim] = 0
    if (this.monoVoice === victim) this.monoVoice = -1
    const spare = voice.rendered ? this.freeSpare() : -1
    if (spare < 0) {
      voice.reset()
      return victim
    }
    voice.fadeOut()
    this.spare[spare] = 0
    return spare
  }

  /** A spare that is built: none until the spares are (a steal then cuts). */
  private freeSpare(): number {
    const spare = this.spare
    const built = this.built
    for (let v = 0; v < spare.length; v++) if (spare[v] === 1 && built[v] === 1) return v
    return -1
  }
}

/**
 * The spares in `spare` (1 for a spare, one per voice of a pool) made `spares` together with the fading voices of `voices` again, as
 * `layoutSpares` keeps them: spares taken back, the lowest first, or given to free voices, the highest first. A slot past `voices` is a
 * free voice. Returns the spares and fading voices held then, fewer than `spares` when no voice was free to give.
 */
const arrangeSpares = (spare: Uint8Array, spares: number, voices: readonly PoolVoice[]): number => {
  const length = spare.length
  let held = 0
  for (let v = 0; v < length; v++) {
    const voice = v < voices.length ? (voices[v] as PoolVoice) : null
    held += spare[v] === 1 || (voice !== null && voice.active && voice.fading) ? 1 : 0
  }
  for (let v = 0; v < length && held > spares; v++) {
    if (spare[v] !== 1) continue
    spare[v] = 0
    held--
  }
  for (let v = length - 1; v >= 0 && held < spares; v--) {
    const voice = v < voices.length ? (voices[v] as PoolVoice) : null
    if ((voice !== null && voice.active) || spare[v] === 1) continue
    spare[v] = 1
    held++
  }
  return held
}
