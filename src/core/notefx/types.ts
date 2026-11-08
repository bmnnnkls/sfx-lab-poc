import type { NodeCategory, ParamSpec } from '../dsp'
import type { NoteEvent } from '../session'

/**
 * The running side of one note node: turns the note events of a beat range [from, to) into the events that
 * come out of it. Ranges are contiguous across calls, so a node may keep state (held notes, notes that must end
 * later) and may emit events that fall in a later range from a later call.
 * `beatOrigin` anchors grid-based generators to transport beat zero on the continuous render clock.
 * Input and output are sorted by time, note-offs before note-ons at the same beat.
 */
/** The range a graph runs over, in a record its owner reuses (see `BeatSpan`): [from, to), and the transport's beat 0 on the render clock. */
export interface GraphSpan {
  from: number
  to: number
  origin: number
}

export interface NoteProcessor {
  setParam(id: string, value: number): void
  /** `setParam` with the value in `io[0]`, for automation's sets every frame (a double passed to a call is boxed). */
  setParamAt?(id: string, io: Float64Array): void
  process(input: readonly NoteEvent[], from: number, to: number, beatOrigin?: number): NoteEvent[]
  /** `process` over `span` (`origin` is `beatOrigin`): a processor the clock drives runs every range, events or not, and a double passed to a call is boxed. */
  processIn?(input: readonly NoteEvent[], span: GraphSpan): NoteEvent[]
  /** For nodes with several outputs: one event list per output, in the order of the definition's `outputs`. */
  processAll?(input: readonly NoteEvent[], from: number, to: number, beatOrigin?: number): NoteEvent[][]
  /** Forget everything (transport stopped, graph rebuilt). The caller silences the instrument itself. */
  reset(): void
  /**
   * Given no events, it returns none on every output and changes nothing, whatever the range: the graph then skips the
   * call (a stateless effect; not one that plays or releases notes by the clock).
   */
  readonly quietWhenEmpty?: boolean
}

/** What a node of the note graph does at its place in the graph. */
export type NoteNodeRole =
  /** Notes enter the graph here (the track's own clips, or another track). Ignores any input. */
  | 'source'
  /** Notes leave the graph here, for the instrument. */
  | 'sink'
  | 'effect'

/** A port of a note node: it carries notes, whatever else the patcher draws on it. */
export interface NotePortSpec {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  readonly kind: 'notes'
}

export interface NoteNodeDefinition {
  readonly type: string
  readonly label: string
  /** One plain sentence: what the node does. Shown in the picker and the tooltip. */
  readonly description?: string
  readonly category?: NodeCategory
  readonly keywords?: readonly string[]
  readonly role: NoteNodeRole
  readonly inputs: readonly NotePortSpec[]
  readonly outputs: readonly NotePortSpec[]
  readonly params: readonly ParamSpec[]
  /** The node reads notes from another track; the patcher shows a track picker and stores `trackId`. */
  readonly usesTrack?: boolean
  create(): NoteProcessor
}

export const NOTE_IN: readonly NotePortSpec[] = [{ id: 'in', label: 'In', kind: 'notes' }]
export const NOTE_OUT: readonly NotePortSpec[] = [{ id: 'out', label: 'Out', kind: 'notes' }]
