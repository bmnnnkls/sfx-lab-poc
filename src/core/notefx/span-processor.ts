import type { NoteEvents } from '../session'
import type { GraphSpan, NoteProcessor } from './types'

/** A note processor's `process` for tests and tools: the range put in a span of its own, handed to `processIn` as the graph hands one. */
export abstract class SpanProcessor implements NoteProcessor {
  private readonly ownSpan: GraphSpan = { from: Number.NaN, to: Number.NaN, origin: 0 }

  abstract setParam(id: string, value: number): void
  abstract processIn(input: NoteEvents, span: GraphSpan): NoteEvents
  abstract reset(): void
  abstract release(into: readonly NoteEvents[], span: GraphSpan): void

  process(input: NoteEvents, from: number, to: number, beatOrigin = 0): NoteEvents {
    const span = this.ownSpan
    span.from = from
    span.to = to
    span.origin = beatOrigin
    return this.processIn(input, span)
  }
}
