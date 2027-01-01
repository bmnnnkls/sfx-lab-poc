/**
 * A note's identity (I4a decision 17), numbers only: the source (a track's clips, or a live source, each numbered when a command first
 * names it), the channel, two exact numbers for where the note comes from (`origin`: a clip launch's serial, a region's number, a
 * press's number; `place`: the note's pass and its number in its clip or region, 0 for a press), and a 64-bit path (`pathHi`, `pathLo`,
 * `note-path.ts`) into which a note effect mixes a token for each child it makes. Two identities are the same note when every field is.
 * In the engine an identity is the columns of a row (`NoteEvents`); this object is what `toArray()` gives the tests and tools.
 */
export interface NoteIdentity {
  readonly source: number
  readonly channel: number
  readonly origin: number
  readonly place: number
  /** The path's two halves, as signed 32-bit integers; left out, the root's (a note no effect has made). */
  readonly pathHi?: number
  readonly pathLo?: number
}
/** The notes an everything-off ends: a source's, perhaps on one channel only. */
export interface NoteScope {
  readonly source: number
  readonly channel?: number
}

/** A musical event at an absolute beat, as `NoteEvents.toArray()` gives a row: the engine's notes always carry an identity; a legacy pure caller's may not. */
export type NoteEvent =
  | { readonly beat: number; readonly kind: 'noteOn'; readonly pitch: number; readonly velocity: number; readonly identity?: NoteIdentity }
  | { readonly beat: number; readonly kind: 'noteOff'; readonly pitch: number; readonly identity?: NoteIdentity }
  | { readonly beat: number; readonly kind: 'allOff'; readonly scope?: NoteScope }

import type { AudioClip } from '../project'

/** Start or stop of an audio clip at an absolute transport beat. `origin` is the loop base the player derives its phase from (arrangement regions start mid-pass). */
export type AudioEvent =
  | { readonly beat: number; readonly kind: 'start'; readonly clip: AudioClip; readonly origin?: number }
  | { readonly beat: number; readonly kind: 'stop' }

/**
 * A half-open beat range [from, to) in a record its owner reuses: the audio thread hands ranges on this way, since a
 * double passed to a call that isn't inlined is boxed (an allocation per call). The engine's own records are
 * `BeatSpanRecord` instances, not literals: V8 gives object literals with the same number of properties, beginning
 * with `from`, `to`, one map tree within a realm, so a two-property `{ from, to }` literal elsewhere that stores an
 * object there (`parseWire`'s wire ends in `examples/builder.ts`) makes the fields tagged, and every double then stored
 * in such a literal record is boxed. A class instance's map hangs off its constructor.
 */
export interface BeatSpan {
  from: number
  to: number
}

/** The `BeatSpan` an owner reuses, its fields doubles from the start (see `BeatSpan`). */
export class BeatSpanRecord implements BeatSpan {
  from = Number.NaN
  to = Number.NaN
}

/** What the UI needs to draw a track's launch state. */
export interface LauncherStatus {
  /** Exact owner stop boundary, retained until the next launch. */
  readonly stopBeat?: number
  readonly playingClipId: string | null
  /** Transport beat at which the playing clip's loop began, for playhead display. */
  readonly startBeat: number | null
  /** Clip id waiting for the next quantize boundary, 'stop' for a queued stop, or null. */
  readonly queued: string | 'stop' | null
}
