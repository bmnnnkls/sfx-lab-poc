import { inNoteScope, sameNote, type NoteIdentity, type NoteScope } from '../session'
import type { Voice } from './voice'

/** Hands notes to voices: a free voice if there is one, otherwise steal. Scans the voices; allocates nothing. */
export class VoicePool {
  private clock = 0
  /** A note started since the last render: that voice's first block is the next one (`Instrument.render` reads and clears it). */
  started = false
  /** The identity of the note each voice plays, by the voice's index; undefined for a legacy caller's note. */
  private readonly owners: (NoteIdentity | undefined)[]

  constructor(readonly voices: readonly Voice[]) {
    this.owners = voices.map(() => undefined)
  }

  get activeCount(): number {
    let count = 0
    for (let v = 0; v < this.voices.length; v++) if ((this.voices[v] as Voice).active) count++
    return count
  }

  noteOn(pitch: number, velocity: number, identity?: NoteIdentity): void {
    const index = this.allocate()
    this.owners[index] = identity
    ;(this.voices[index] as Voice).start(pitch, velocity, this.clock++)
    this.started = true
  }

  /**
   * Releases the matching identity; legacy unidentified callers release their oldest matching pitch. Of several matches,
   * the oldest (and of equal ages the first), as a stable sort by age would put first.
   */
  noteOff(pitch: number, identity?: NoteIdentity): void {
    let oldest: Voice | undefined
    for (let v = 0; v < this.voices.length; v++) {
      const voice = this.voices[v] as Voice
      if (!voice.active || voice.released) continue
      const owner = this.owners[v]
      const matches = identity ? owner !== undefined && sameNote(owner, identity) : owner === undefined && voice.pitch === pitch
      if (matches && (!oldest || voice.startedAt < oldest.startedAt)) oldest = voice
    }
    oldest?.release()
  }

  releaseAll(scope?: NoteScope): void {
    for (let v = 0; v < this.voices.length; v++) if (inNoteScope(this.owners[v], scope)) (this.voices[v] as Voice).release()
  }

  /** The index of a free voice, else of the oldest released one, else of the oldest; of equal ages, the first. */
  private allocate(): number {
    const voices = this.voices
    for (let v = 0; v < voices.length; v++) if (!(voices[v] as Voice).active) return v

    // Prefer stealing a voice that is already fading out, then the oldest held one.
    let released = -1, oldest = 0
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as Voice
      if (voice.released && (released < 0 || voice.startedAt < (voices[released] as Voice).startedAt)) released = v
      if (voice.startedAt < (voices[oldest] as Voice).startedAt) oldest = v
    }
    return released >= 0 ? released : oldest
  }
}
