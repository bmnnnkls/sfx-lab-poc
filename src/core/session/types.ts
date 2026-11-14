/** Runtime ownership. Source is namespaced by the engine; id distinguishes repeated notes. */
export interface NoteIdentity {
  readonly source: string
  readonly channel: number
  readonly id: string
  /** Route/generated-event tokens; kept flat to avoid repeatedly escaping nested IDs. */
  readonly path?: readonly (string | number)[]
}
export interface NoteScope {
  readonly source: string
  readonly channel?: number
}

/** Runtime musical event at an absolute beat. Engine streams always carry identity; legacy pure callers may omit it. */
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
