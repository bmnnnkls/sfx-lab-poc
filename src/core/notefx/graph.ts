import { ALL_OFF, BY_TIME, CHANNEL_SCOPE, NO_NOTES, NoteEvents, type NoteScope, SOURCE_SCOPE, mixRoute } from '../session'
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

/** What one track's graph produced in the current range: the notes it was fed, and what left it (lists valid for that range). */
export interface NoteTap {
  clip: NoteEvents
  out: NoteEvents
}

export type { GraphSpan } from './types'

/** What each track's graph produced in the current block, for other tracks to read. Cleared by the engine every block (a `Map` will do). */
export interface TapBoard {
  get(trackId: string): NoteTap | undefined
  set(trackId: string, tap: NoteTap): unknown
}

interface RunningNode {
  readonly id: string
  /** Its place among the graph's nodes: the number its route mixes into the paths of the notes leaving it (I4a decision 17). */
  readonly number: number
  readonly definition: NoteNodeDefinition
  readonly processor: NoteProcessor
  /** The merger of its input when several sources feed it, and the list it joins their notes in: made with the wiring, null for one source. */
  merger: Merger | null
  gathered: NoteEvents | null
  /**
   * Its input with the pending cancellations' everything-offs in front (`withCancellations`): made with the node (`sync`, command time),
   * since a cancellation can come from inside a render too (a loop jump's, `Engine.seekArrangement`).
   */
  readonly cancelled: NoteEvents
  /**
   * Per output, a copy of what the processor handed on as it came, to qualify without touching its input (`qualify`): made the first time an
   * effect does (none of the shipped ones does; a bypassed effect is not qualified).
   */
  readonly qualified: (NoteEvents | null)[]
  /** The parameter values set so far, by a place per id (in an array of numbers, so a set per frame allocates nothing). */
  readonly paramIndex: Map<string, number>
  readonly paramValues: number[]
  inputKeys: string[]
  outputKeys: string[]
  /** The outputs `inputKeys` name, found when the wiring is set: the node and its output's index, or null for none. */
  inputs: ({ readonly node: RunningNode; readonly index: number } | null)[]
  /** What each output produced in the current range (`EMPTY` until the node runs in it). */
  readonly results: NoteEvents[]
  trackId: string | undefined
  tap: number
  bypassed: boolean
}

/** No events. Shared, so nothing may add to it. */
const EMPTY = NO_NOTES

const key = (node: string, port: string): string => `${node}:${port}`

/** What an input reads in the current range: the output it is wired to, or nothing. */
const outputOf = (source: { readonly node: RunningNode; readonly index: number } | null): NoteEvents => (source ? (source.node.results[source.index] ?? EMPTY) : EMPTY)

/*
 * The per-event helpers of `processSpan` live out of it: a closure there that reads one of its locals would make it
 * allocate a context for them on every call, events or not.
 */

/** `into` filled with an everything-off at `span.from` for each pending cancellation (`cancellations`' rows), then `events`. */
const withCancellations = (into: NoteEvents, cancellations: NoteEvents, span: GraphSpan, events: NoteEvents): NoteEvents => {
  into.clear()
  for (let row = 0; row < cancellations.count; row++) {
    // The index first: `copy` may grow the list, and `into.beat` read before it would be the old array.
    const copied = into.copy(cancellations, row)
    into.beat[copied] = span.from
  }
  into.append(events)
  return into
}

/**
 * An effect's output `index` with each identity qualified by the route (the node's number, the output's index) mixed into its path:
 * in place in the effect's own list, or in `copy` when the effect handed on its input as it came (`feed`, which other nodes may read).
 */
const qualify = (list: NoteEvents, feed: NoteEvents, node: RunningNode, index: number): NoteEvents => {
  let out = list
  if (list === feed) {
    const copy = node.qualified[index] ?? (node.qualified[index] = new NoteEvents(list.count))
    copy.clear()
    copy.append(list)
    out = copy
  }
  for (let row = 0; row < out.count; row++) if (out.kind[row] !== ALL_OFF && out.identified[row] === 1) mixRoute(out, row, node.number, index)
  return out
}

const anyEvents = (lists: readonly NoteEvents[]): boolean => {
  for (let i = 0; i < lists.length; i++) if ((lists[i] as NoteEvents).count > 0) return true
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
  private sinks: NoteEvents[] = []
  private sinkCount = 0
  private order: string[] = []
  /** The running nodes of `order`, in that order. */
  private ordered: RunningNode[] = []
  private signature: string | null = null
  private restarted = false
  /** The cancellations not yet run, as everything-off rows (their scopes; the beat is the next range's start). */
  private readonly cancellations = new NoteEvents(4)
  /** The merger of the sinks and the list it joins their notes in, made with a wiring of several sinks. */
  private final: Merger | null = null
  private joined: NoteEvents | null = null
  /** The output with a restart's everything-off in front, made at the first restart (a structural edit, command time). */
  private restart: NoteEvents | null = null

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
      spec.nodes.forEach((node, number) => {
        const definition = findNoteNode(node.type)
        if (!definition) return
        this.nodes.set(node.id, {
          id: node.id,
          number,
          definition,
          processor: definition.create(),
          merger: null,
          gathered: null,
          cancelled: new NoteEvents(4),
          qualified: definition.outputs.map(() => null),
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
      })
      const outputs = new Map<string, { node: RunningNode; index: number }>()
      for (const node of this.nodes.values()) node.outputKeys.forEach((output, index) => outputs.set(output, { node, index }))
      for (const node of this.nodes.values()) {
        node.inputs = node.inputKeys.map((input) => outputs.get(input) ?? null)
        if (node.definition.inputs[0] && node.inputs.length > 1) {
          node.merger = new Merger()
          node.gathered = new NoteEvents(16)
        }
      }
      this.order = dependencyOrder(spec, new Set(this.nodes.keys()))
      this.ordered = this.order.map((id) => this.nodes.get(id) as RunningNode)
      this.sinks = this.ordered.filter((node) => node.definition.role === 'sink').map(() => EMPTY)
      if (this.sinks.length > 1) {
        this.final ??= new Merger()
        this.joined ??= new NoteEvents(16)
      }
      this.final?.reset()
    }
    if (this.restarted) this.restart ??= new NoteEvents(16)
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

  /**
   * Ends the notes in `scope` (all without one) at the start of the next range, in every node. A command, or a loop jump inside a render:
   * it allocates only when more cancellations wait than ever before (the list doubles).
   */
  cancel(scope?: NoteScope): void {
    const list = this.cancellations
    const row = list.add(ALL_OFF)
    if (scope) {
      list.identified[row] = scope.channel === undefined ? SOURCE_SCOPE : CHANNEL_SCOPE
      list.source[row] = scope.source
      list.channel[row] = scope.channel ?? 0
    }
  }

  /** Ids of the tracks this graph reads from, so the engine can run them first. */
  tapSources(): string[] {
    return [...this.nodes.values()].flatMap((node) => (node.definition.role === 'source' && node.trackId ? [node.trackId] : []))
  }

  /** `processSpan` over [from, to), for tests and tools. */
  process(clipEvents: NoteEvents, from: number, to: number, board: TapBoard, beatOrigin = 0): NoteEvents {
    const span = this.span
    span.from = from
    span.to = to
    span.origin = beatOrigin
    return this.processSpan(clipEvents, span, board)
  }

  /**
   * The events leaving the graph for `span`'s range [from, to): a list one of its nodes owns, or `clipEvents` itself when the notes
   * pass through untouched, valid until the next call. Allocates nothing once its lists have grown to the most a range has needed.
   */
  processSpan(clipEvents: NoteEvents, span: GraphSpan, board: TapBoard): NoteEvents {
    // A node that hasn't run in this range has produced nothing yet (one after its reader); one on a cycle never runs.
    const ordered = this.ordered
    for (let n = 0; n < ordered.length; n++) (ordered[n] as RunningNode).results.fill(EMPTY)
    this.sinkCount = 0
    const cancelling = this.cancellations.count > 0

    for (let n = 0; n < ordered.length; n++) {
      const node = ordered[n] as RunningNode
      const { definition, processor, results } = node

      let feed: NoteEvents
      if (definition.type === CLIP_NOTES_TYPE) feed = clipEvents
      else if (definition.role === 'source') {
        const tapped = node.trackId ? board.get(node.trackId) : undefined
        feed = (node.tap === TAP_AFTER_GRAPH ? tapped?.out : tapped?.clip) ?? EMPTY
      } else feed = this.gather(node)

      if (cancelling) feed = withCancellations(node.cancelled, this.cancellations, span, feed)

      let lists: readonly NoteEvents[] | null = null
      let single: NoteEvents
      if (node.bypassed && definition.role === 'effect' && definition.inputs.length === 1 && definition.outputs.length === 1) {
        processor.reset()
        single = feed
      } else if (processor instanceof Passthrough) single = feed // what its `process` returns, without the call
      else if (processor.quietWhenEmpty && feed.count === 0) single = EMPTY
      else if (processor.processAll) {
        lists = processor.processAll(feed, span)
        single = lists[0] ?? EMPTY
      } else single = processor.processIn(feed, span)
      // Qualify effect output identities by graph route; identical passthrough routes still merge.
      if (definition.role === 'effect' && !node.bypassed && (lists ? anyEvents(lists) : single.count > 0)) {
        if (lists) {
          for (let index = 0; index < results.length; index++) {
            const list = lists[index]
            results[index] = list === undefined ? EMPTY : list.count > 0 ? qualify(list, feed, node, index) : list
          }
          single = results[0] ?? EMPTY
        } else {
          single = qualify(single, feed, node, 0)
          if (results.length > 0) results[0] = single
        }
      } else for (let index = 0; index < results.length; index++) results[index] = (lists ? lists[index] : index === 0 ? single : undefined) ?? EMPTY
      if (definition.role === 'sink') this.sinks[this.sinkCount++] = (lists ? lists[0] : single) ?? feed
    }

    let events: NoteEvents = EMPTY
    if (this.sinkCount === 1) events = this.sinks[0] as NoteEvents
    else if (this.anySinkEvents()) {
      const joined = this.joined as NoteEvents
      joined.clear()
      for (let k = 0; k < this.sinkCount; k++) joined.append(this.sinks[k] as NoteEvents)
      joined.sort(BY_TIME)
      events = (this.final as Merger).process(joined)
    }
    if (this.restarted) {
      this.restarted = false
      const restart = this.restart as NoteEvents
      restart.clear()
      const off = restart.add(ALL_OFF)
      restart.beat[off] = span.from
      restart.append(events)
      events = restart
    }
    if (cancelling) this.cancellations.clear()
    return events
  }

  private anySinkEvents(): boolean {
    for (let k = 0; k < this.sinkCount; k++) if ((this.sinks[k] as NoteEvents).count > 0) return true
    return false
  }

  /** What arrives at a node's input: its one source as is, or several merged. */
  private gather(node: RunningNode): NoteEvents {
    const port = node.definition.inputs[0]
    const inputs = node.inputs
    if (!port || inputs.length === 0) return EMPTY
    if (inputs.length === 1) return outputOf(inputs[0] ?? null)
    let any = false
    for (let k = 0; k < inputs.length && !any; k++) any = outputOf(inputs[k] ?? null).count > 0
    if (!any) return EMPTY
    const all = node.gathered as NoteEvents
    all.clear()
    for (let k = 0; k < inputs.length; k++) all.append(outputOf(inputs[k] ?? null))
    return (node.merger as Merger).process(all)
  }

  /** Back to the start (transport stopped). */
  reset(): void {
    this.cancellations.clear()
    for (const node of this.nodes.values()) {
      node.processor.reset()
      node.merger?.reset()
    }
    this.final?.reset()
    this.restarted = false
  }
}
