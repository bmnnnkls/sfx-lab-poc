import type { ParamSpec } from '../dsp'
import { ParamStore } from './param-store'
import { NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, NoteTable, mixInterval } from '../session'
import { SpanProcessor } from './span-processor'
import type { GraphSpan } from './types'

/** The most notes one note-on maps to (the largest chord has four). */
export const MAX_MAPPED = 8

/**
 * Base for effects that rewrite each note on its own (transpose, scale lock, chord, velocity). It remembers what each note turned into
 * when it started (a typed table: how many notes, then their pitches), so the matching note-off ends exactly those notes even if a
 * parameter was turned while the note was held. Each child takes the parent's identity with the interval's index mixed into its path.
 */
export abstract class MappingProcessor extends SpanProcessor {
  readonly quietWhenEmpty = true
  protected readonly params: ParamStore
  private readonly sounding = new NoteTable(1 + MAX_MAPPED)
  private readonly out = new NoteEvents(16)
  /** What `map` writes: the pitches and velocities one note-on turns into, the first `mapped`. */
  protected readonly pitches = new Float64Array(MAX_MAPPED)
  protected readonly velocities = new Float64Array(MAX_MAPPED)

  constructor(specs: readonly ParamSpec[]) {
    super()
    this.params = new ParamStore(specs)
  }

  setParam(id: string, value: number): void {
    this.params.set(id, value)
  }

  setParamAt(id: string, io: Float64Array): void {
    this.params.setAt(id, io)
  }

  /**
   * The notes that replace the note-on at row `row` of `input` (its pitch and velocity there), written into `pitches` and
   * `velocities`; returns how many. Reads them from the row, so no double crosses the call.
   */
  protected abstract map(input: NoteEvents, row: number): number

  processIn(input: NoteEvents, _span: GraphSpan): NoteEvents {
    if (!input.count) return NO_NOTES
    const out = this.out
    out.clear()
    const sounding = this.sounding
    const width = 1 + MAX_MAPPED
    const pitches = this.pitches, velocities = this.velocities
    for (let row = 0; row < input.count; row++) {
      const kind = input.kind[row] as number
      if (kind === NOTE_ON) {
        const mapped = this.map(input, row)
        const entry = sounding.set(input, row)
        let kept = 0
        for (let k = 0; k < mapped; k++) {
          const pitch = pitches[k] as number
          if (!(pitch >= 0 && pitch <= 127)) continue
          sounding.values[entry * width + 1 + kept] = pitch
          const child = out.add(NOTE_ON)
          out.beat[child] = input.beat[row] as number
          out.pitch[child] = pitch
          out.velocity[child] = velocities[k] as number
          this.childOf(out, child, input, row, kept)
          kept++
        }
        sounding.values[entry * width] = kept
      } else if (kind === NOTE_OFF) {
        const entry = sounding.find(input, row)
        if (entry >= 0) {
          const kept = sounding.values[entry * width] as number
          for (let k = 0; k < kept; k++) {
            const child = out.add(NOTE_OFF)
            out.beat[child] = input.beat[row] as number
            out.pitch[child] = sounding.values[entry * width + 1 + k] as number
            this.childOf(out, child, input, row, k)
          }
          sounding.remove(entry)
        } else if (input.identified[row] === 0) {
          // An unknown note without an identity is left as it is: harmless.
          const child = out.add(NOTE_OFF)
          out.beat[child] = input.beat[row] as number
          out.pitch[child] = input.pitch[row] as number
        }
      } else {
        for (let i = sounding.count - 1; i >= 0; i--) if (sounding.inScopeOf(i, input, row)) sounding.remove(i)
        out.copy(input, row)
      }
    }
    return out
  }

  /** Row `child` of `out` takes the identity of row `row` of `input`, with the interval's index `index` mixed into its path (none without one). */
  private childOf(out: NoteEvents, child: number, input: NoteEvents, row: number, index: number): void {
    if (input.identified[row] !== 1) return
    out.copyIdentity(child, input, row)
    mixInterval(out, child, index)
  }

  reset(): void {
    this.sounding.clear()
  }

  /** A note-off at the span's start for every note each sounding note turned into, with its child's identity (`NoteProcessor.release`). */
  release(into: readonly NoteEvents[], span: GraphSpan): void {
    const out = into[0] as NoteEvents
    const from = span.from
    const sounding = this.sounding
    const width = 1 + MAX_MAPPED
    for (let entry = 0; entry < sounding.count; entry++) {
      const kept = sounding.values[entry * width] as number
      for (let k = 0; k < kept; k++) {
        const child = out.add(NOTE_OFF)
        out.beat[child] = from
        out.pitch[child] = sounding.values[entry * width + 1 + k] as number
        if (sounding.identified[entry] === 1) {
          sounding.identityInto(entry, out, child)
          mixInterval(out, child, k)
        }
      }
    }
    sounding.clear()
  }
}
