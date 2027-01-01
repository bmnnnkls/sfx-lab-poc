import { CHANNEL_SCOPE, NOTE_OFF, NOTE_ON, NoteEvents, type NoteScope, ROOT_PATH_HI, ROOT_PATH_LO, inScope, scopeKind } from '../session'
import type { NoteSources } from './note-sources'

/** Adapter-provided id is unique per press, including repeated presses of the same pitch. */
export interface LiveNoteAddress {
  readonly sourceId: string
  /** Zero-based channel, 0..15. */
  readonly channel: number
  readonly noteId: string
}

/**
 * Transient input state. Commands take effect at the next render boundary, without a wall clock. A press is numbered when its command
 * arrives (the `origin` of its identity, I4a decision 17: its source's number, its channel, its press's number, counted for the whole
 * engine as its source is, `NoteSources.press`), and waits in `pending`
 * as a row at beat 0 until the track takes it into a block's list (`taken`). The held keys and the pedals down are typed columns; a
 * press, a release or a pedal of a source already numbered allocates nothing once the columns have grown to the most held at once.
 */
export class LiveNotes {
  /**
   * The notes waiting for the next range: the track copies them into its list at the range's start, then calls `taken`. Made at the first
   * press (command time); the columns below start empty and grow at the first press and pedal too.
   */
  private waiting: NoteEvents | null = null
  /** The keys held (and the notes the pedal holds after their key is up), in the order pressed: the first `heldCount`. */
  private heldCount = 0
  private heldSource = new Int32Array(0)
  private heldChannel = new Int32Array(0)
  private heldPress = new Float64Array(0)
  private heldPitch = new Float64Array(0)
  private heldDown = new Uint8Array(0)
  private heldIds: string[] = []
  /** The pedals down, each a source and a channel: the first `pedalCount`. */
  private pedalCount = 0
  private pedalSource = new Int32Array(0)
  private pedalChannel = new Int32Array(0)

  constructor(private readonly sources: NoteSources) {}

  noteOn(address: LiveNoteAddress, pitch: number, velocity: number): void {
    if (!address.sourceId || !address.noteId || !Number.isInteger(address.channel) || address.channel < 0 || address.channel > 15 ||
        !Number.isInteger(pitch) || pitch < 0 || pitch > 127 || !Number.isFinite(velocity) || velocity <= 0 || velocity > 1) return
    const source = this.sources.live(address.sourceId)
    if (this.find(source, address.channel, address.noteId) >= 0) return
    if (this.heldCount === this.heldSource.length) this.growHeld()
    const index = this.heldCount++
    const press = this.sources.press()
    this.heldSource[index] = source
    this.heldChannel[index] = address.channel
    this.heldPress[index] = press
    this.heldPitch[index] = pitch
    this.heldDown[index] = 1
    this.heldIds[index] = address.noteId
    const pending = (this.waiting ??= new NoteEvents(8))
    const row = pending.add(NOTE_ON)
    pending.pitch[row] = pitch
    pending.velocity[row] = velocity
    this.identify(row, index)
  }

  noteOff(address: LiveNoteAddress): void {
    const source = this.sources.live(address.sourceId)
    const index = this.find(source, address.channel, address.noteId)
    if (index < 0 || this.heldDown[index] === 0) return
    this.heldDown[index] = 0
    if (this.pedal(source, address.channel) < 0) this.release(index)
  }

  sustain(sourceId: string, channel: number, down: boolean): void {
    if (!sourceId || !Number.isInteger(channel) || channel < 0 || channel > 15) return
    const source = this.sources.live(sourceId)
    const pedal = this.pedal(source, channel)
    if (down) {
      if (pedal >= 0) return
      if (this.pedalCount === this.pedalSource.length) this.growPedals()
      this.pedalSource[this.pedalCount] = source
      this.pedalChannel[this.pedalCount] = channel
      this.pedalCount++
      return
    }
    if (pedal >= 0) this.removePedal(pedal)
    for (let i = 0; i < this.heldCount;) {
      if (this.heldDown[i] === 0 && inScope(1, this.heldSource[i] as number, this.heldChannel[i] as number, CHANNEL_SCOPE, source, channel)) this.release(i)
      else i++
    }
  }

  /** Lets held note `index` go: a press still waiting is dropped with it (no duration: no hanging note), else a note-off waits. */
  private release(index: number): void {
    const pending = this.pending
    let queued = -1
    for (let row = 0; row < pending.count && queued < 0; row++) {
      if (pending.kind[row] === NOTE_ON && pending.source[row] === this.heldSource[index] && pending.channel[row] === this.heldChannel[index] && pending.origin[row] === this.heldPress[index]) queued = row
    }
    if (queued >= 0) {
      for (let row = queued + 1; row < pending.count; row++) pending.move(row - 1, row)
      pending.count--
    } else {
      const row = pending.add(NOTE_OFF)
      pending.pitch[row] = this.heldPitch[index] as number
      this.identify(row, index)
    }
    this.removeHeld(index)
  }

  /** Ends the notes in `scope` (every one without), forgets their presses and lets their pedals up. */
  clear(scope?: NoteScope): void {
    const kind = scopeKind(scope), source = scope?.source ?? 0, channel = scope?.channel ?? 0
    for (let i = 0; i < this.heldCount;) {
      if (inScope(1, this.heldSource[i] as number, this.heldChannel[i] as number, kind, source, channel)) this.removeHeld(i)
      else i++
    }
    const pending = this.waiting
    if (pending !== null) {
      let kept = 0
      for (let row = 0; row < pending.count; row++) {
        if (inScope(pending.identified[row] as number, pending.source[row] as number, pending.channel[row] as number, kind, source, channel)) continue
        if (kept !== row) pending.move(kept, row)
        kept++
      }
      pending.count = kept
    }
    if (!scope) this.pedalCount = 0
    else for (let p = this.pedalCount - 1; p >= 0; p--) {
      if (this.pedalSource[p] === scope.source && (scope.channel === undefined || this.pedalChannel[p] === scope.channel)) this.removePedal(p)
    }
  }

  /** Nothing is waiting for the next range. */
  get idle(): boolean {
    return this.waiting === null || this.waiting.count === 0
  }

  /** The notes waiting for the next range (read when not `idle`). */
  get pending(): NoteEvents {
    return this.waiting ??= new NoteEvents(8)
  }

  /** The waiting notes have been taken into a range's list. */
  taken(): void {
    this.waiting?.clear()
  }

  /** Row `row` of `pending` takes held note `index`'s identity. */
  private identify(row: number, index: number): void {
    const pending = this.pending
    pending.identified[row] = 1
    pending.source[row] = this.heldSource[index] as number
    pending.channel[row] = this.heldChannel[index] as number
    pending.origin[row] = this.heldPress[index] as number
    pending.place[row] = 0
    pending.pathHi[row] = ROOT_PATH_HI
    pending.pathLo[row] = ROOT_PATH_LO
  }

  private find(source: number, channel: number, noteId: string): number {
    for (let i = 0; i < this.heldCount; i++) if (this.heldSource[i] === source && this.heldChannel[i] === channel && this.heldIds[i] === noteId) return i
    return -1
  }

  private pedal(source: number, channel: number): number {
    for (let p = 0; p < this.pedalCount; p++) if (this.pedalSource[p] === source && this.pedalChannel[p] === channel) return p
    return -1
  }

  private removeHeld(index: number): void {
    for (let i = index + 1; i < this.heldCount; i++) {
      this.heldSource[i - 1] = this.heldSource[i] as number
      this.heldChannel[i - 1] = this.heldChannel[i] as number
      this.heldPress[i - 1] = this.heldPress[i] as number
      this.heldPitch[i - 1] = this.heldPitch[i] as number
      this.heldDown[i - 1] = this.heldDown[i] as number
      this.heldIds[i - 1] = this.heldIds[i] as string
    }
    this.heldCount--
    this.heldIds[this.heldCount] = ''
  }

  private removePedal(index: number): void {
    for (let p = index + 1; p < this.pedalCount; p++) {
      this.pedalSource[p - 1] = this.pedalSource[p] as number
      this.pedalChannel[p - 1] = this.pedalChannel[p] as number
    }
    this.pedalCount--
  }

  private growHeld(): void {
    const size = Math.max(8, this.heldSource.length * 2)
    const grow32 = (from: Int32Array) => { const to = new Int32Array(size); to.set(from); return to }
    const grow64 = (from: Float64Array) => { const to = new Float64Array(size); to.set(from); return to }
    this.heldSource = grow32(this.heldSource)
    this.heldChannel = grow32(this.heldChannel)
    this.heldPress = grow64(this.heldPress)
    this.heldPitch = grow64(this.heldPitch)
    const down = new Uint8Array(size)
    down.set(this.heldDown)
    this.heldDown = down
    const ids = new Array<string>(size).fill('')
    for (let i = 0; i < this.heldCount; i++) ids[i] = this.heldIds[i] as string
    this.heldIds = ids
  }

  private growPedals(): void {
    const size = Math.max(4, this.pedalSource.length * 2)
    const source = new Int32Array(size), channel = new Int32Array(size)
    source.set(this.pedalSource)
    channel.set(this.pedalChannel)
    this.pedalSource = source
    this.pedalChannel = channel
  }
}
