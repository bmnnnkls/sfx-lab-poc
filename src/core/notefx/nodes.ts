import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { ALL_OFF, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, NoteTable } from '../session'
import { SpanProcessor } from './span-processor'
import { type GraphSpan, NOTE_IN, NOTE_OUT, type NoteNodeDefinition } from './types'

/** Hands its input on unchanged (the same list). Sources and sinks do their real work in the graph, which feeds them. */
export class Passthrough extends SpanProcessor {
  setParam(): void {}
  processIn(input: NoteEvents): NoteEvents {
    return input
  }
  reset(): void {}
  /** Holds nothing: a source and the sink have no switch (ADR-0008 rule 19). */
  release(): void {}
}

export const CLIP_NOTES_TYPE = 'clipNotes'
export const TRACK_NOTES_TYPE = 'trackNotes'
export const NOTE_OUT_TYPE = 'noteOut'
export const RANGE_SPLIT_TYPE = 'rangeSplit'

const TAPS = ['clip notes', 'after its graph'] as const

/** Where a Track notes node takes the notes from. */
export const TAP_AFTER_GRAPH = 1

const TRACK_PARAMS: readonly ParamSpec[] = [
  { id: 'tap', label: 'Take', min: 0, max: TAPS.length - 1, default: 0, step: 1, options: TAPS },
]

export const clipNotesNode: NoteNodeDefinition = {
  type: CLIP_NOTES_TYPE,
  label: 'Clip notes',
  role: 'source',
  inputs: [],
  outputs: NOTE_OUT,
  params: [],
  create: () => new Passthrough(),
}

export const trackNotesNode: NoteNodeDefinition = {
  type: TRACK_NOTES_TYPE,
  label: 'Track notes',
  role: 'source',
  inputs: [],
  outputs: NOTE_OUT,
  params: TRACK_PARAMS,
  usesTrack: true,
  create: () => new Passthrough(),
}

export const noteOutNode: NoteNodeDefinition = {
  type: NOTE_OUT_TYPE,
  label: 'To instrument',
  role: 'sink',
  inputs: NOTE_IN,
  outputs: [],
  params: [],
  create: () => new Passthrough(),
}

// ---- Range split

const SPLIT_PARAMS: readonly ParamSpec[] = [
  { id: 'lowPitch', label: 'Lowest', min: 0, max: 127, default: 60, step: 1, format: 'midiNote' },
  { id: 'highPitch', label: 'Highest', min: 0, max: 127, default: 127, step: 1, format: 'midiNote' },
  { id: 'minVelocity', label: 'Min velocity', min: 0, max: 1, default: 0, step: 0.01 },
  { id: 'maxVelocity', label: 'Max velocity', min: 0, max: 1, default: 1, step: 0.01 },
]
const LOW_PITCH = SPLIT_PARAMS.findIndex((param) => param.id === 'lowPitch')
const HIGH_PITCH = SPLIT_PARAMS.findIndex((param) => param.id === 'highPitch')
const MIN_VELOCITY = SPLIT_PARAMS.findIndex((param) => param.id === 'minVelocity')
const MAX_VELOCITY = SPLIT_PARAMS.findIndex((param) => param.id === 'maxVelocity')

/** Both branches empty. Shared, so nothing may add to them. */
const NOTHING_SPLIT: readonly NoteEvents[] = [NO_NOTES, NO_NOTES]

/** The branch a note went to, in the table's numbers. */
const BRANCH = 0

/**
 * Sends each note to `inside` when its pitch and velocity are in range, otherwise to `outside`. A note-off goes
 * where its note-on went, so a note is never started on one branch and ended on the other.
 * The branch each sounding note took is in a typed table; the branches are lists the split fills again every call.
 */
class RangeSplit extends SpanProcessor {
  readonly quietWhenEmpty = true
  private readonly params = new ParamStore(SPLIT_PARAMS)
  private readonly routed = new NoteTable(1)
  private readonly inside = new NoteEvents(16)
  private readonly outside = new NoteEvents(16)
  private readonly branches: readonly NoteEvents[] = [this.inside, this.outside]

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  processIn(input: NoteEvents, span: GraphSpan): NoteEvents {
    return this.processAll(input, span)[0] as NoteEvents
  }

  processAll(input: NoteEvents, _span?: GraphSpan): readonly NoteEvents[] {
    if (input.count === 0) return NOTHING_SPLIT
    const inside = this.inside, outside = this.outside
    inside.clear()
    outside.clear()
    const values = this.params.values
    const low = values[LOW_PITCH] as number
    const high = values[HIGH_PITCH] as number
    const minVelocity = values[MIN_VELOCITY] as number
    const maxVelocity = values[MAX_VELOCITY] as number
    const routed = this.routed

    for (let row = 0; row < input.count; row++) {
      const kind = input.kind[row] as number
      if (kind === NOTE_ON) {
        const pitch = input.pitch[row] as number, velocity = input.velocity[row] as number
        const isInside = pitch >= low && pitch <= high && velocity >= minVelocity && velocity <= maxVelocity
        // The index first: `set` may grow the table, and `routed.values` read before it would be the old array.
        const entry = routed.set(input, row)
        routed.values[entry + BRANCH] = isInside ? 0 : 1
        ;(isInside ? inside : outside).copy(input, row)
      } else if (kind !== ALL_OFF) {
        const found = routed.find(input, row)
        // A note it never routed: one without an identity goes outside, as it always did; one with an identity it does not know (a key
        // held across a switch, which it released then) is dropped, so its note-off is never sent twice.
        if (found < 0 && input.identified[row] === 1) continue
        const branch = found >= 0 ? (routed.values[found + BRANCH] as number) : 1
        if (found >= 0) routed.remove(found)
        ;(branch === 0 ? inside : outside).copy(input, row)
      } else {
        for (let i = routed.count - 1; i >= 0; i--) if (routed.inScopeOf(i, input, row)) routed.remove(i)
        inside.copy(input, row)
        outside.copy(input, row)
      }
    }
    return this.branches
  }

  reset(): void {
    this.routed.clear()
  }

  /** A note-off at the span's start for every note it routed, on the branch it went to (`NoteProcessor.release`). */
  release(into: readonly NoteEvents[], span: GraphSpan): void {
    const from = span.from
    const routed = this.routed
    for (let i = 0; i < routed.count; i++) {
      const out = into[routed.values[i + BRANCH] === 0 ? 0 : 1] as NoteEvents
      const row = out.add(NOTE_OFF)
      out.beat[row] = from
      out.pitch[row] = routed.pitch[i] as number
      routed.identityInto(i, out, row)
    }
    routed.clear()
  }
}

export const rangeSplitNode: NoteNodeDefinition = {
  type: RANGE_SPLIT_TYPE,
  label: 'Range split',
  role: 'effect',
  inputs: NOTE_IN,
  outputs: [
    { id: 'inside', label: 'In range', kind: 'notes' },
    { id: 'outside', label: 'Outside', kind: 'notes' },
  ],
  params: SPLIT_PARAMS,
  create: () => new RangeSplit(),
}
