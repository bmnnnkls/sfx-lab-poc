import { childIdentity, type NoteScope, type NoteEvent } from '../session'
import { compareEvents } from './events'
import { Merger } from './merge'
import { CLIP_NOTES_TYPE, Passthrough, TAP_AFTER_GRAPH, TRACK_NOTES_TYPE } from './nodes'
import { findNoteNode } from './registry'
import type { GraphSpan, NoteNodeDefinition, NoteProcessor } from './types'

/** The part of a patch the note graph needs; a `Patch` of note nodes satisfies it. */
export interface NoteGraphSpec {
  readonly nodes: readonly {
    readonly id: string
    readonly type: string
    readonly params: Readonly<Record<string, number>>
    readonly trackId?: string
    readonly bypassed?: boolean
  }[]
  readonly connections: readonly {
    readonly from: { readonly node: string; readonly port: string }
    readonly to: { readonly node: string; readonly port: string }
  }[]
}

/** What one track's graph produced in the current range: the notes it was fed, and what left it. */
export interface NoteTap {
  clip: NoteEvent[]
  out: NoteEvent[]
}

export type { GraphSpan } from './types'

/** What each track's graph produced in the current block, for other tracks to read. Cleared by the engine every block (a `Map` will do). */
export interface TapBoard {
  get(trackId: string): NoteTap | undefined
  set(trackId: string, tap: NoteTap): unknown
}

interface RunningNode {
  readonly id: string
  readonly definition: NoteNodeDefinition
  readonly processor: NoteProcessor
  /** One merger per input port that has several sources. */
  readonly mergers: Map<string, Merger>
  /** The parameter values set so far, by a place per id (in an array of numbers, so a set per frame allocates nothing). */
  readonly paramIndex: Map<string, number>
  readonly paramValues: number[]
  inputKeys: string[]
  outputKeys: string[]
  /** The outputs `inputKeys` name, found when the wiring is set: the node and its output's index, or null for none. */
  inputs: ({ readonly node: RunningNode; readonly index: number } | null)[]
  /** What each output produced in the current range (`EMPTY` until the node runs in it). */
  readonly results: NoteEvent[][]
  trackId: string | undefined
  tap: number
  bypassed: boolean
}

/** No events. Shared, so nothing may add to it. */
const EMPTY: NoteEvent[] = []

const key = (node: string, port: string): string => `${node}:${port}`

/** What an input reads in the current range: the output it is wired to, or nothing. */
const outputOf = (source: { readonly node: RunningNode; readonly index: number } | null): NoteEvent[] => (source ? (source.node.results[source.index] ?? EMPTY) : EMPTY)

/*
 * The per-event helpers of `processSpan` live out of it: a closure there that reads one of its locals would make it
 * allocate a context for them on every call, events or not.
 */

/** An everything-off at `beat` for each pending cancellation, ahead of `events`. */
const withCancellations = (cancellations: readonly (NoteScope | undefined)[], beat: number, events: readonly NoteEvent[]): NoteEvent[] => {
  const all: NoteEvent[] = []
  for (const scope of cancellations) all.push({ beat, kind: 'allOff', ...(scope ? { scope } : {}) })
  for (const event of events) all.push(event)
  return all
}

/** An effect's output `index` with each identity qualified by the route (node `id`, output `index`). */
const qualify = (list: readonly NoteEvent[], id: string, index: number): NoteEvent[] => {
  const out: NoteEvent[] = []
  for (const event of list) out.push(event.kind === 'allOff' || !event.identity ? event : { ...event, ...childIdentity(event.identity, JSON.stringify([id, index])) })
  return out
}

const qualifyAll = (lists: readonly NoteEvent[][], id: string): NoteEvent[][] => {
  const out: NoteEvent[][] = []
  for (let index = 0; index < lists.length; index++) out.push(qualify(lists[index] as NoteEvent[], id, index))
  return out
}

const anyEvents = (lists: readonly NoteEvent[][]): boolean => {
  for (let i = 0; i < lists.length; i++) if ((lists[i] as NoteEvent[]).length > 0) return true
  return false
}

/** Identity of the wiring, ignoring parameters and canvas positions. */
const structureOf = (spec: NoteGraphSpec): string =>
  JSON.stringify([
    spec.nodes.map((node) => [node.id, node.type, node.trackId, node.bypassed === true, node.type === TRACK_NOTES_TYPE ? node.params.tap : undefined]),
    spec.connections.map(({ from, to }) => [from.node, from.port, to.node, to.port]),
  ])

/** Ids of the tracks a graph reads notes from. */
export const noteTapSources = (spec: NoteGraphSpec): string[] => [
  ...new Set(spec.nodes.flatMap((node) => (node.type === TRACK_NOTES_TYPE && node.trackId ? [node.trackId] : []))),
]

const dependencyOrder = (spec: NoteGraphSpec, known: ReadonlySet<string>): string[] => {
  const incoming = new Map(spec.nodes.filter((node) => known.has(node.id)).map((node) => [node.id, 0]))
  const usable = spec.connections.filter((c) => incoming.has(c.from.node) && incoming.has(c.to.node))
  for (const { to } of usable) incoming.set(to.node, (incoming.get(to.node) ?? 0) + 1)
  const ready = [...incoming].filter(([, count]) => count === 0).map(([id]) => id)
  const order: string[] = []
  while (ready.length > 0) {
    const id = ready.shift() as string
    order.push(id)
    for (const { from, to } of usable) {
      if (from.node !== id) continue
      const remaining = (incoming.get(to.node) ?? 0) - 1
      incoming.set(to.node, remaining)
      if (remaining === 0) ready.push(to.node)
    }
  }
  return order // nodes on a cycle never become ready and simply do not run
}

/**
 * A track's note graph, running between the clip player and the instrument. Sources feed it notes (this track's
 * clips, or another track's), nodes transform them, and what reaches the sinks plays. An output may feed several
 * inputs (a split) and an input may have several sources (a merge, which keeps same-pitch notes from cutting each
 * other short).
 *
 * Editing the graph keeps the running state of every node that is still there, so turning a knob never restarts an
 * arpeggio. Adding, removing or rewiring nodes restarts the graph and silences the instrument first, since notes
 * that were mid-flight could otherwise be left hanging.
 */
export class NoteGraph {
  private nodes = new Map<string, RunningNode>()
  /** `setParam`'s value, for `setParamAt`. */
  private readonly scratch = new Float64Array(1)
  /** `process`'s range, for `processSpan`. */
  private readonly span: GraphSpan = { from: Number.NaN, to: Number.NaN, origin: 0 }
  /** What reached each sink in the current range: the first `sinkCount`, reused. */
  private readonly sinks: NoteEvent[][] = []
  private sinkCount = 0
  private order: string[] = []
  /** The running nodes of `order`, in that order. */
  private ordered: RunningNode[] = []
  private signature: string | null = null
  private restarted = false
  private cancellations: (NoteScope | undefined)[] = []
  private readonly final = new Merger()

  setParam(nodeId: string, paramId: string, value: number): void {
    const io = this.scratch
    io[0] = value
    this.setParamAt(nodeId, paramId, io)
  }

  /** `setParam` with the value in `io[0]`: automation sets a note parameter every frame (see `ScaleValue`). */
  setParamAt(nodeId: string, paramId: string, io: Float64Array): void {
    const node = this.nodes.get(nodeId)
    if (!node) return
    const value = io[0]!
    let place = node.paramIndex.get(paramId)
    if (place !== undefined && node.paramValues[place] === value) return
    if (place === undefined) {
      place = node.paramValues.length
      node.paramIndex.set(paramId, place)
    }
    node.paramValues[place] = value
    if (node.processor.setParamAt) node.processor.setParamAt(paramId, io)
    else node.processor.setParam(paramId, value)
  }

  sync(spec: NoteGraphSpec): boolean {
    const signature = structureOf(spec)
    const changed = this.signature !== null && signature !== this.signature
    if (signature !== this.signature) {
      if (this.signature !== null) this.restarted = true
      this.signature = signature
      this.nodes = new Map()
      for (const node of spec.nodes) {
        const definition = findNoteNode(node.type)
        if (!definition) continue
        this.nodes.set(node.id, {
          id: node.id,
          definition,
          processor: definition.create(),
          mergers: new Map(),
          paramIndex: new Map(),
          paramValues: [],
          inputKeys: spec.connections.filter(c => c.to.node === node.id && c.to.port === definition.inputs[0]?.id).map(c => key(c.from.node, c.from.port)),
          outputKeys: definition.outputs.map(p => key(node.id, p.id)),
          inputs: [],
          results: definition.outputs.map(() => EMPTY),
          trackId: undefined,
          tap: 0,
          bypassed: false,
        })
      }
      const outputs = new Map<string, { node: RunningNode; index: number }>()
      for (const node of this.nodes.values()) node.outputKeys.forEach((output, index) => outputs.set(output, { node, index }))
      for (const node of this.nodes.values()) node.inputs = node.inputKeys.map((input) => outputs.get(input) ?? null)
      this.order = dependencyOrder(spec, new Set(this.nodes.keys()))
      this.ordered = this.order.map((id) => this.nodes.get(id) as RunningNode)
      this.final.reset()
    }
    for (const node of spec.nodes) {
      const running = this.nodes.get(node.id)
      if (!running) continue
      for (const [id, value] of Object.entries(node.params)) this.setParam(node.id, id, value)
      running.trackId = node.trackId
      running.tap = node.params.tap ?? 0
      running.bypassed = node.bypassed === true
    }
    return changed
  }

  cancel(scope?: NoteScope): void { this.cancellations.push(scope) }

  /** Ids of the tracks this graph reads from, so the engine can run them first. */
  tapSources(): string[] {
    return [...this.nodes.values()].flatMap((node) => (node.definition.role === 'source' && node.trackId ? [node.trackId] : []))
  }

  /**
   * The events leaving the graph for the beat range [from, to). Allocates only for events: a range without any returns
   * shared empty lists, which nothing may add to.
   */
  process(clipEvents: NoteEvent[], from: number, to: number, board: TapBoard, beatOrigin = 0): NoteEvent[] {
    const span = this.span
    span.from = from
    span.to = to
    span.origin = beatOrigin
    return this.processSpan(clipEvents, span, board)
  }

  /** `process` over `span`'s range. */
  processSpan(clipEvents: NoteEvent[], span: GraphSpan, board: TapBoard): NoteEvent[] {
    const from = span.from, to = span.to, beatOrigin = span.origin
    // A node that hasn't run in this range has produced nothing yet (one after its reader); one on a cycle never runs.
    const ordered = this.ordered
    for (let n = 0; n < ordered.length; n++) (ordered[n] as RunningNode).results.fill(EMPTY)
    this.sinkCount = 0

    for (let n = 0; n < ordered.length; n++) {
      const node = ordered[n] as RunningNode
      const { definition, processor, results } = node

      let feed: NoteEvent[]
      if (definition.type === CLIP_NOTES_TYPE) feed = clipEvents
      else if (definition.role === 'source') {
        const tapped = node.trackId ? board.get(node.trackId) : undefined
        feed = (node.tap === TAP_AFTER_GRAPH ? tapped?.out : tapped?.clip) ?? EMPTY
      } else feed = this.gather(node)

      if (this.cancellations.length) feed = withCancellations(this.cancellations, from, feed)

      let lists: NoteEvent[][] | null = null
      let single: NoteEvent[]
      if (node.bypassed && definition.role === 'effect' && definition.inputs.length === 1 && definition.outputs.length === 1) {
        processor.reset()
        single = feed
      } else if (processor instanceof Passthrough) single = feed // what its `process` returns, without the call
      else if (processor.quietWhenEmpty && feed.length === 0) single = EMPTY
      else if (processor.processAll) {
        lists = processor.processAll(feed, from, to, beatOrigin)
        single = lists[0] ?? EMPTY
      } else if (processor.processIn) single = processor.processIn(feed, span)
      else single = processor.process(feed, from, to, beatOrigin)
      // Qualify effect output identities by graph route; identical passthrough routes still merge.
      if (definition.role === 'effect' && !node.bypassed && (lists ? anyEvents(lists) : single.length > 0)) {
        if (lists) lists = qualifyAll(lists, node.id)
        else single = qualify(single, node.id, 0)
      }
      for (let index = 0; index < results.length; index++) results[index] = (lists ? lists[index] : index === 0 ? single : undefined) ?? EMPTY
      if (definition.role === 'sink') this.sinks[this.sinkCount++] = (lists ? lists[0] : single) ?? feed
    }

    let events: NoteEvent[] = EMPTY
    if (this.sinkCount === 1) events = this.sinks[0] as NoteEvent[]
    else if (this.anySinkEvents()) {
      const all: NoteEvent[] = []
      for (let k = 0; k < this.sinkCount; k++) for (const event of this.sinks[k] as NoteEvent[]) all.push(event)
      events = this.final.process(all.sort(compareEvents))
    }
    if (this.restarted) {
      this.restarted = false
      events = [{ beat: from, kind: 'allOff' }, ...events]
    }
    if (this.cancellations.length) this.cancellations.length = 0
    return events
  }

  private anySinkEvents(): boolean {
    for (let k = 0; k < this.sinkCount; k++) if ((this.sinks[k] as NoteEvent[]).length > 0) return true
    return false
  }

  /** What arrives at a node's input: its one source as is, or several merged. */
  private gather(node: RunningNode): NoteEvent[] {
    const port = node.definition.inputs[0]
    const inputs = node.inputs
    if (!port || inputs.length === 0) return EMPTY
    if (inputs.length === 1) return outputOf(inputs[0] ?? null)
    let any = false
    for (let k = 0; k < inputs.length && !any; k++) any = outputOf(inputs[k] ?? null).length > 0
    if (!any) return EMPTY
    const all: NoteEvent[] = []
    for (let k = 0; k < inputs.length; k++) for (const event of outputOf(inputs[k] ?? null)) all.push(event)
    let merger = node.mergers.get(port.id)
    if (!merger) node.mergers.set(port.id, (merger = new Merger()))
    return merger.process(all)
  }

  /** Back to the start (transport stopped). */
  reset(): void {
    this.cancellations = []
    for (const node of this.nodes.values()) {
      node.processor.reset()
      for (const merger of node.mergers.values()) merger.reset()
    }
    this.final.reset()
    this.restarted = false
  }
}
