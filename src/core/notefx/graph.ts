import { ACTIVE_PARAM } from '../dsp'
import { ALL_OFF, BY_TIME, CHANNEL_SCOPE, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, type NoteScope, NoteTable, SOURCE_SCOPE, mixRoute } from '../session'
import { Merger } from './merge'
import { CLIP_NOTES_TYPE, Passthrough, TAP_AFTER_GRAPH, TRACK_NOTES_TYPE } from './nodes'
import { findNoteNode } from './registry'
import type { GraphSpan, NoteNodeDefinition, NoteProcessor } from './types'

/** A port of a node of the note graph. */
export interface NotePortRef {
  readonly node: string
  readonly port: string
}

/**
 * A module use as the note graph plays it (ADR-0008 rules 12 to 19, I4b "Note effects and note modules"): a scope over the nodes whose id
 * starts with its own and a `/`, at any depth. Its switch is a value like a node's; the layout (its outputs and their pairs) is structure.
 */
export interface NoteUseSpec {
  /** Its flat id (`outer/use`), the prefix of its members' ids. */
  readonly id: string
  /** Its `active`, with what its socket's binding gives baked in: on above 0.5. */
  readonly active: number
  readonly whenInactive?: 'bypass'
  /**
   * Each output's inner end (a member's output, what the use's readers outside read) and the inner ends of the inputs paired with it (the
   * pairs `bypassPairs` gives; none for an unpaired output, which is silent while the use is bypassed).
   */
  readonly outputs: readonly { readonly inner: NotePortRef; readonly paired: readonly NotePortRef[] }[]
}

/** The part of a patch the note graph needs; a `Patch` of note nodes satisfies it. */
export interface NoteGraphSpec {
  readonly nodes: readonly {
    readonly id: string
    readonly type: string
    /** Its values, an effect's `active` among them (on above 0.5, and when absent). */
    readonly params: Readonly<Record<string, number>>
    readonly trackId?: string
    /** What an effect does while it is switched off: bypass passes its input on where it has a pair (one notes input, one output). */
    readonly whenInactive?: 'bypass'
  }[]
  readonly connections: readonly {
    readonly from: NotePortRef
    readonly to: NotePortRef
  }[]
  /** Its module uses, outermost first (`engineNoteGraph`); none for a graph without one. */
  readonly uses?: readonly NoteUseSpec[]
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
   * effect does (none of the shipped ones does; a bypassed effect is not qualified: it passes its input on as a wire does).
   */
  readonly qualified: (NoteEvents | null)[]
  /** The parameter values set so far, by a place per id (in an array of numbers, so a set per frame allocates nothing). */
  readonly paramIndex: Map<string, number>
  readonly paramValues: number[]
  inputKeys: string[]
  outputKeys: string[]
  /** The outputs `inputKeys` name, found when the wiring is set (as this node reads them: through the uses it is outside of), or null for none. */
  inputs: (Source | null)[]
  /** What each output produced in the current range (`EMPTY` until the node runs in it). */
  readonly results: NoteEvents[]
  trackId: string | undefined
  tap: number
  /** It has a switch: an effect, whose definition has `active` (ADR-0008 rule 1; the sources and the sink have none). */
  readonly switchable: boolean
  /** It has a bypass pair: an effect with one notes input and one notes output (I4b decision 7). */
  readonly pairable: boolean
  /** The use it is directly inside, null for none. */
  use: NoteUse | null
  /** Its own switch: 1 on (its `active` above 0.5, or none stored), 0 off; and 1 when off means bypass (its `whenInactive`, with a pair). */
  wanted: number
  bypass: number
  /** What it did in the last range and does in this one (`RUN`, `OFF`, `BYPASS`): its own switch and the uses around it (`switchStates`). */
  state: number
  next: number
  /**
   * With a switch: per output, what it hands on in a range it switches in or is not running (`switchedTurn`), and what its processor
   * releases into; and the notes it passed on while bypassed. Made with the node (command time). Null for a node without a switch.
   */
  readonly switched: NoteEvents[] | null
  readonly releases: NoteEvents[] | null
  readonly passed: NoteTable | null
  /** The use boundaries on its outputs, each output's innermost first: run right after its turn (`boundaries`). */
  levels: PointLevel[]
  /**
   * A sink inside a use: per input, the exit that input needs (`SinkExit`), or null for one whose notes an effect or a boundary inside
   * every use around the sink releases; null for a node without any (every other node, and nearly every sink).
   */
  exits: (SinkExit | null)[] | null
}

/**
 * A sink's input whose feed a use around the sink holds back (`sinkExits`; I4b step 5's exits rule): no effect inside the use releases those
 * notes, so the input keeps a table of what it passed while `use` (the innermost use that holds it back) ran, releases it where the use
 * stops (off or bypass), and passes nothing of that feed while the use is not running.
 */
interface SinkExit {
  readonly use: NoteUse
  readonly passed: NoteTable
  readonly own: NoteEvents
}

/** An output as a reader reads it: the node's own, or what a use's boundary on it leaves (`level`), for a reader outside that use. */
interface Source {
  readonly node: RunningNode
  readonly index: number
  readonly level: PointLevel | null
}

/** What a part does in a range: runs, is off (reads nothing, writes nothing), or passes its input on. */
const RUN = 0
const OFF = 1
const BYPASS = 2

/** A module use of the graph (`NoteUseSpec`), its switch's state as a node's. */
interface NoteUse {
  readonly id: string
  /** Its id and a `/`: what its members' ids start with. */
  readonly prefix: string
  /** The use directly around it, null for none. */
  outer: NoteUse | null
  /** Its own switch, and bypass when off (with at least one pair: a use with none is off), as a node's. */
  wanted: number
  bypass: number
  readonly paired: boolean
  state: number
  next: number
}

/**
 * A use's boundary on one inner output (a point, ADR-0008 rule 17): what the readers outside the use read of it in a range (`current`).
 * While the use runs that is what the level inside it left (the producer's output, or an inner use's boundary on it); while it is not,
 * the release rows of its members (they stop), then nothing, or, bypassed, its paired inputs' notes passed on, with a table of what it
 * passed (as a node's).
 */
interface PointLevel {
  readonly use: NoteUse
  readonly producer: RunningNode
  readonly index: number
  /** The boundary of a use inside it on the same output, which runs first; null: the producer's own output. */
  readonly below: PointLevel | null
  /**
   * It is an exit for a source (the producer is a source and no inner use's boundary is below it: I4b step 5's exits rule): no member
   * releases what it carries, so its table (`passed`) holds what went out through it while the use ran too, released when the use stops.
   */
  readonly exit: boolean
  /** Its paired inputs' sources from outside the use, as the inputs' nodes read them; set once every level is made. */
  feeds: Source[]
  merger: Merger | null
  gathered: NoteEvents | null
  readonly own: NoteEvents
  readonly passed: NoteTable
  current: NoteEvents
}

/** No events. Shared, so nothing may add to it. */
const EMPTY = NO_NOTES

const key = (node: string, port: string): string => `${node}:${port}`

const NO_USES: readonly NoteUseSpec[] = []

/** A spec's module uses, none for a graph without one. */
const usesOf = (spec: NoteGraphSpec): readonly NoteUseSpec[] => spec.uses ?? NO_USES

/** What an input reads in the current range: the output it is wired to (or a use's boundary on it), or nothing. */
const outputOf = (source: Source | null): NoteEvents => (source ? (source.level !== null ? source.level.current : (source.node.results[source.index] ?? EMPTY)) : EMPTY)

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
 * An effect's output `index` with each identity qualified by the route (the graph's number `owner`, the node's number, the output's index)
 * mixed into its path: in place in the effect's own list, or in `copy` when the effect handed on its input as it came (`feed`, which other
 * nodes may read).
 */
const qualify = (list: NoteEvents, feed: NoteEvents, node: RunningNode, index: number, owner: number): NoteEvents => {
  let out = list
  if (list === feed) {
    const copy = node.qualified[index] ?? (node.qualified[index] = new NoteEvents(list.count))
    copy.clear()
    copy.append(list)
    out = copy
  }
  for (let row = 0; row < out.count; row++) if (out.kind[row] !== ALL_OFF && out.identified[row] === 1) mixRoute(out, row, owner, node.number, index)
  return out
}

const anyEvents = (lists: readonly NoteEvents[]): boolean => {
  for (let i = 0; i < lists.length; i++) if ((lists[i] as NoteEvents).count > 0) return true
  return false
}

/** A note-off at `span.from` into `out` for every note of `passed` (the notes a bypass passed on), with the identity it passed with; the table emptied. */
const releasePassed = (passed: NoteTable, out: NoteEvents, span: GraphSpan): void => {
  const from = span.from
  for (let i = 0; i < passed.count; i++) {
    const row = out.add(NOTE_OFF)
    out.beat[row] = from
    out.pitch[row] = passed.pitch[i] as number
    passed.identityInto(i, out, row)
  }
  passed.clear()
}

/**
 * `feed` passed on into `out` by a bypass, its table `passed` kept: a note-on passes and is kept; a note-off passes when its note did (or
 * when it has no identity, as a note effect passes one it does not know), else it is dropped (a key held across the switch, whose note
 * the switch released); an everything-off passes and empties its scope.
 */
const passOn = (feed: NoteEvents, passed: NoteTable, out: NoteEvents): void => {
  for (let row = 0; row < feed.count; row++) {
    const kind = feed.kind[row] as number
    if (kind === NOTE_ON) passed.set(feed, row)
    else if (kind === NOTE_OFF) {
      const found = passed.find(feed, row)
      if (found >= 0) passed.remove(found)
      else if (feed.identified[row] === 1) continue
    } else for (let i = passed.count - 1; i >= 0; i--) if (passed.inScopeOf(i, feed, row)) passed.remove(i)
    out.copy(feed, row)
  }
}

/**
 * What a sink's input `feed` gives through its exit in the current range: as it is without one; at an exit, the notes it passed while its
 * use ran end where the use stops, and the feed passes (its table kept, as a bypass's: `passOn`) only while the use runs. Its own list.
 */
const atExit = (feed: NoteEvents, exit: SinkExit | null, span: GraphSpan): NoteEvents => {
  if (exit === null) return feed
  const use = exit.use
  const own = exit.own
  own.clear()
  if (use.state === RUN && use.next !== RUN) releasePassed(exit.passed, own, span)
  if (use.next === RUN) passOn(feed, exit.passed, own)
  return own
}

/**
 * The exits a sink inside a use needs (`SinkExit`), per input: nothing leaves a use that is not running but what its effects release as
 * they stop (ADR-0008 rule 19), so a use around the sink holds an input's feed back unless a note effect inside it produces the feed, or a
 * boundary of a use inside it (both release what they sent when the use stops). An input gets an exit for the innermost use around the sink
 * that holds its feed back: a source's feed, wherever the source is, and the feed of a node or a boundary outside that use. The uses around
 * it fold innermost first (an outer one not running stops the inner ones), so that use running means every use around the sink that holds
 * the feed back runs; when an outer one stops, the exit ends what it passed and drops what the effect releases in the same range, so each
 * note ends once. Null per input that needs none, and for a sink that needs none.
 */
const sinkExits = (sink: RunningNode): (SinkExit | null)[] | null => {
  const exits = sink.inputs.map((source): SinkExit | null => {
    if (source === null) return null
    for (let use = sink.use; use !== null; use = use.outer) {
      const releases = source.level !== null ? source.level.use.id.startsWith(use.prefix) : source.node.switchable && source.node.id.startsWith(use.prefix)
      if (!releases) return { use, passed: new NoteTable(0), own: new NoteEvents(16) }
    }
    return null
  })
  return exits.some((exit) => exit !== null) ? exits : null
}

/**
 * Identity of the wiring, ignoring parameters and canvas positions: a switch (`active`, `whenInactive`, a node's or a use's) is a value
 * (ADR-0008 rule 19), and a use's layout (its outputs and their pairs) is structure.
 */
const structureOf = (spec: NoteGraphSpec): string =>
  JSON.stringify([
    spec.nodes.map((node) => [node.id, node.type, node.trackId, node.type === TRACK_NOTES_TYPE ? node.params.tap : undefined]),
    spec.connections.map(({ from, to }) => [from.node, from.port, to.node, to.port]),
    ...(spec.uses === undefined || spec.uses.length === 0
      ? []
      : [spec.uses.map((use) => [use.id, use.outputs.map((output) => [output.inner.node, output.inner.port, output.paired.map((input) => [input.node, input.port])])])]),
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
 *
 * Switching an effect or a module use off or into bypass is a value too (ADR-0008 rule 19): it keeps every processor and ends only what
 * the switched part made. A switch is read at the start of each range, and a part that switches in it releases there (`switchedTurn`).
 */
export class NoteGraph {
  /**
   * The graph's number, which every route out of its effects mixes into a note's path (`mixRoute`), so that two effects at the same place
   * in two graphs (the same node number, and in a duplicated track the same node id) give one note two identities: one note through both
   * and joined again in a third track's graph is two notes there, not one the merger keeps once. A track's graph is numbered with its
   * clips' source (`NoteSources.clip`), unique in the engine and kept for the track's life, so a graph edit, which keeps this object,
   * keeps the paths of the notes it holds and their note-offs match. 0, the default, is no source's number (they start at 1): a graph
   * that runs alone (the heard-notes preview, a test) cannot meet another's notes.
   */
  readonly owner: number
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
  /** Every running node, a node on a cycle among them (`reset` walks them). */
  private all: RunningNode[] = []
  private signature: string | null = null
  private restarted = false
  /** The cancellations not yet run, as everything-off rows (their scopes; the beat is the next range's start). */
  private readonly cancellations = new NoteEvents(4)
  /** The merger of the sinks and the list it joins their notes in, made with a wiring of several sinks. */
  private final: Merger | null = null
  private joined: NoteEvents | null = null
  /** The output with a restart's everything-off in front, made at the first restart (a structural edit, command time). */
  private restart: NoteEvents | null = null
  /** The module uses by flat id, and outermost first. */
  private uses = new Map<string, NoteUse>()
  private useOrder: NoteUse[] = []
  /** Every use boundary of the wiring. */
  private levels: PointLevel[] = []
  /** A switch was set since the states were last worked out (`switchStates`), and a use's state moves in the current range. */
  private dirty = false
  private usesMoving = false

  constructor(owner = 0) {
    this.owner = owner
  }

  setParam(nodeId: string, paramId: string, value: number): void {
    const io = this.scratch
    io[0] = value
    this.setParamAt(nodeId, paramId, io)
  }

  /** `setParam` with the value in `io[0]`: automation sets a note parameter every frame (see `ScaleValue`). */
  setParamAt(nodeId: string, paramId: string, io: Float64Array): void {
    const node = this.nodes.get(nodeId)
    if (!node) {
      // A use's switch, on its flat id (ADR-0008 rule 12): a value the graph reads at the next range's start.
      const use = paramId === ACTIVE_PARAM ? this.uses.get(nodeId) : undefined
      if (use !== undefined) {
        const wanted = io[0]! > 0.5 ? 1 : 0
        if (wanted !== use.wanted) {
          use.wanted = wanted
          this.dirty = true
        }
      }
      return
    }
    if (paramId === ACTIVE_PARAM && node.switchable) {
      // The switch is the graph's, not the processor's: read at the next range's start (`switchStates`).
      const wanted = io[0]! > 0.5 ? 1 : 0
      if (wanted !== node.wanted) {
        node.wanted = wanted
        this.dirty = true
      }
      return
    }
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
    const rebuilt = signature !== this.signature
    if (rebuilt) {
      if (this.signature !== null) this.restarted = true
      this.signature = signature
      this.nodes = new Map()
      spec.nodes.forEach((node, number) => {
        const definition = findNoteNode(node.type)
        if (!definition) return
        const switchable = definition.params.some((param) => param.id === ACTIVE_PARAM)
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
          switchable,
          pairable: definition.role === 'effect' && definition.inputs.length === 1 && definition.outputs.length === 1,
          use: null,
          wanted: 1,
          bypass: 0,
          state: RUN,
          next: RUN,
          switched: switchable ? definition.outputs.map(() => new NoteEvents(16)) : null,
          releases: switchable ? definition.outputs.map(() => new NoteEvents(16)) : null,
          passed: switchable ? new NoteTable(0) : null,
          levels: [],
          exits: null,
        })
      })
      const outputs = new Map<string, { node: RunningNode; index: number }>()
      for (const node of this.nodes.values()) node.outputKeys.forEach((output, index) => outputs.set(output, { node, index }))
      const chains = this.layUses(spec, outputs)
      /** The output `key` as `reader` reads it: through the boundaries of the uses on it that `reader` is not inside of. */
      const sourceFor = (reader: string, key: string): Source | null => {
        const output = outputs.get(key)
        if (output === undefined) return null
        let level: PointLevel | null = null
        for (const candidate of chains.get(key) ?? []) {
          if (reader.startsWith(candidate.use.prefix)) break
          level = candidate
        }
        return { node: output.node, index: output.index, level }
      }
      for (const node of this.nodes.values()) {
        node.inputs = node.inputKeys.map((input) => sourceFor(node.id, input))
        if (node.definition.inputs[0] && node.inputs.length > 1) {
          node.merger = new Merger()
          node.gathered = new NoteEvents(16)
        }
        if (node.definition.role === 'sink' && node.use !== null) node.exits = sinkExits(node)
      }
      // A boundary's feed: its paired inputs' sources from outside the use, as each input's node reads them.
      for (const use of spec.uses ?? []) {
        const prefix = `${use.id}/`
        for (const output of use.outputs) {
          const level = (chains.get(key(output.inner.node, output.inner.port)) ?? []).find((candidate) => candidate.use.id === use.id)
          if (level === undefined) continue
          for (const input of output.paired) {
            for (const wire of spec.connections) {
              if (wire.to.node !== input.node || wire.to.port !== input.port || wire.from.node.startsWith(prefix) || !this.nodes.has(input.node)) continue
              const source = sourceFor(input.node, key(wire.from.node, wire.from.port))
              if (source !== null) level.feeds.push(source)
            }
          }
          if (level.feeds.length > 1 && level.merger === null) {
            level.merger = new Merger()
            level.gathered = new NoteEvents(16)
          }
        }
      }
      this.all = [...this.nodes.values()]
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
      if (running.switchable) {
        // Absent is on (ADR-0008 rule 1): a switch no longer stored (an undo, a recall) is on again.
        if (node.params[ACTIVE_PARAM] === undefined) this.setParam(node.id, ACTIVE_PARAM, 1)
        const bypass = node.whenInactive === 'bypass' && running.pairable ? 1 : 0
        if (bypass !== running.bypass) {
          running.bypass = bypass
          this.dirty = true
        }
      }
    }
    for (const given of usesOf(spec)) {
      const use = this.uses.get(given.id)
      if (use === undefined) continue
      const wanted = given.active > 0.5 ? 1 : 0
      const bypass = given.whenInactive === 'bypass' && use.paired ? 1 : 0
      if (wanted !== use.wanted || bypass !== use.bypass) {
        use.wanted = wanted
        use.bypass = bypass
        this.dirty = true
      }
    }
    // A graph made now starts in the states its switches give, with nothing to release; one kept switches at the next range's start.
    if (rebuilt) this.settle()
    return changed
  }

  /**
   * The module uses of `spec` (`this.uses`, outermost first) and their boundaries (`this.levels`): for each output an inner end of a use
   * exposes, the boundaries of the uses on it, innermost first, by the output's key. Each node learns the use it is directly inside.
   */
  private layUses(spec: NoteGraphSpec, outputs: ReadonlyMap<string, { node: RunningNode; index: number }>): Map<string, PointLevel[]> {
    this.uses = new Map()
    this.levels = []
    const chains = new Map<string, PointLevel[]>()
    const specs = [...usesOf(spec)].sort((a, b) => a.id.length - b.id.length)
    for (const use of specs) {
      if (this.uses.has(use.id)) continue
      this.uses.set(use.id, { id: use.id, prefix: `${use.id}/`, outer: null, wanted: 1, bypass: 0, paired: use.outputs.some((output) => output.paired.length > 0), state: RUN, next: RUN })
    }
    this.useOrder = [...this.uses.values()]
    /** The use `id` is directly inside: the longest whose prefix it starts with. */
    const around = (id: string): NoteUse | null => {
      let found: NoteUse | null = null
      for (const use of this.useOrder) if (use.id !== id && id.startsWith(use.prefix) && (found === null || use.id.length > found.id.length)) found = use
      return found
    }
    for (const use of this.useOrder) use.outer = around(use.id)
    for (const node of this.nodes.values()) node.use = around(node.id)
    // Innermost first on each output: the uses on one inner output are nested (each port's inner end is inside its use).
    for (const use of [...this.useOrder].reverse()) {
      const given = specs.find((candidate) => candidate.id === use.id) as NoteUseSpec
      for (const output of given.outputs) {
        const at = key(output.inner.node, output.inner.port)
        const producer = outputs.get(at)
        if (producer === undefined || !output.inner.node.startsWith(use.prefix)) continue
        const chain = chains.get(at) ?? []
        if (chain.some((level) => level.use === use)) continue
        const level: PointLevel = {
          use,
          producer: producer.node,
          index: producer.index,
          below: chain[chain.length - 1] ?? null,
          exit: chain.length === 0 && !producer.node.switchable,
          feeds: [],
          merger: null,
          gathered: null,
          own: new NoteEvents(16),
          passed: new NoteTable(0),
          current: EMPTY,
        }
        chain.push(level)
        chains.set(at, chain)
        producer.node.levels.push(level)
        this.levels.push(level)
      }
    }
    return chains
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
    const levels = this.levels
    for (let l = 0; l < levels.length; l++) (levels[l] as PointLevel).current = EMPTY
    this.sinkCount = 0
    const cancelling = this.cancellations.count > 0
    // The switches as they stand at the range's start: a part that switches here releases at `span.from`.
    if (this.dirty) this.switchStates()

    for (let n = 0; n < ordered.length; n++) {
      const node = ordered[n] as RunningNode
      const { definition, processor, results } = node

      let feed: NoteEvents
      if (definition.type === CLIP_NOTES_TYPE) feed = clipEvents
      else if (definition.role === 'source') {
        const tapped = node.trackId ? board.get(node.trackId) : undefined
        feed = (node.tap === TAP_AFTER_GRAPH ? tapped?.out : tapped?.clip) ?? EMPTY
      } else feed = node.exits === null ? this.gather(node) : this.gatherAtExits(node, span)

      if (cancelling) feed = withCancellations(node.cancelled, this.cancellations, span, feed)

      if (node.state !== RUN || node.next !== RUN) this.switchedTurn(node, feed, span)
      else {
        let lists: readonly NoteEvents[] | null = null
        let single: NoteEvents
        if (processor instanceof Passthrough) single = feed // what its `process` returns, without the call
        else if (processor.quietWhenEmpty && feed.count === 0) single = EMPTY
        else if (processor.processAll) {
          lists = processor.processAll(feed, span)
          single = lists[0] ?? EMPTY
        } else single = processor.processIn(feed, span)
        // Qualify effect output identities by graph route; identical passthrough routes still merge.
        if (definition.role === 'effect' && (lists ? anyEvents(lists) : single.count > 0)) {
          if (lists) {
            for (let index = 0; index < results.length; index++) {
              const list = lists[index]
              results[index] = list === undefined ? EMPTY : list.count > 0 ? qualify(list, feed, node, index, this.owner) : list
            }
            single = results[0] ?? EMPTY
          } else {
            single = qualify(single, feed, node, 0, this.owner)
            if (results.length > 0) results[0] = single
          }
        } else for (let index = 0; index < results.length; index++) results[index] = (lists ? lists[index] : index === 0 ? single : undefined) ?? EMPTY
        if (definition.role === 'sink') this.sinks[this.sinkCount++] = (lists ? lists[0] : single) ?? feed
      }
      if (node.levels.length > 0) this.boundaries(node, span)
    }
    if (this.usesMoving) {
      this.usesMoving = false
      const order = this.useOrder
      for (let u = 0; u < order.length; u++) {
        const use = order[u] as NoteUse
        use.state = use.next
      }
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

  /**
   * The states of the uses and the nodes for the current range (`next`), from their switches (ADR-0008 rules 13, 18 and 19): a use runs
   * when it is on and the use around it runs, is bypassed when off with `bypass` and a pair, and is off otherwise, an outer one's not
   * running included; a node with a switch the same inside the use it is in; a node without one (a source, the sink) always runs.
   */
  private switchStates(): void {
    this.dirty = false
    let moving = false
    const order = this.useOrder
    for (let u = 0; u < order.length; u++) {
      const use = order[u] as NoteUse
      const outer = use.outer
      use.next = outer !== null && outer.next !== RUN ? OFF : use.wanted === 1 ? RUN : use.bypass === 1 ? BYPASS : OFF
      if (use.next !== use.state) moving = true
    }
    this.usesMoving = moving
    const ordered = this.ordered
    for (let n = 0; n < ordered.length; n++) {
      const node = ordered[n] as RunningNode
      const use = node.use
      node.next = !node.switchable ? RUN : use !== null && use.next !== RUN ? OFF : node.wanted === 1 ? RUN : node.bypass === 1 ? BYPASS : OFF
    }
  }

  /** The states worked out and taken as they are, with nothing to release: a graph made by `sync`. */
  private settle(): void {
    this.switchStates()
    this.usesMoving = false
    for (const use of this.useOrder) use.state = use.next
    for (const node of this.nodes.values()) node.state = node.next
  }

  /**
   * The turn of a node that switches in this range or is not running (ADR-0008 rule 19, I4b decision 11). Leaving its run, its processor
   * releases what it made (a note-off at `span.from` for each note it sounds, qualified by the route as its notes were); leaving bypass,
   * the notes it passed on end there, with the identities they passed with. Then it runs as ever, or passes its input on (unqualified, as a
   * wire, its table kept: `passOn`), or reads nothing and writes nothing. The processor is kept: no `reset`, no everything-off.
   */
  private switchedTurn(node: RunningNode, feed: NoteEvents, span: GraphSpan): void {
    const results = node.results
    const outs = node.switched as NoteEvents[]
    for (let k = 0; k < outs.length; k++) (outs[k] as NoteEvents).clear()
    const state = node.state, next = node.next
    if (state === RUN) {
      const releases = node.releases as NoteEvents[]
      for (let k = 0; k < releases.length; k++) (releases[k] as NoteEvents).clear()
      node.processor.release(releases, span)
      for (let k = 0; k < releases.length; k++) {
        const released = releases[k] as NoteEvents
        if (released.count > 0) (outs[k] as NoteEvents).append(qualify(released, EMPTY, node, k, this.owner))
      }
    }
    if (state === BYPASS && next !== BYPASS) releasePassed(node.passed as NoteTable, outs[0] as NoteEvents, span)
    if (next === RUN) {
      this.processorTurn(node, feed, span)
      for (let k = 0; k < outs.length; k++) (outs[k] as NoteEvents).append(results[k] ?? EMPTY)
    } else if (next === BYPASS) passOn(feed, node.passed as NoteTable, outs[0] as NoteEvents)
    for (let k = 0; k < outs.length; k++) {
      const out = outs[k] as NoteEvents
      out.sort(BY_TIME)
      results[k] = out
    }
    node.state = next
  }

  /** The processor's turn over `feed`, its outputs qualified into `results`: the running turn, for a node that comes back on (`switchedTurn`). */
  private processorTurn(node: RunningNode, feed: NoteEvents, span: GraphSpan): void {
    const { processor, results } = node
    let lists: readonly NoteEvents[] | null = null
    let single: NoteEvents
    if (processor.quietWhenEmpty && feed.count === 0) single = EMPTY
    else if (processor.processAll) {
      lists = processor.processAll(feed, span)
      single = lists[0] ?? EMPTY
    } else single = processor.processIn(feed, span)
    if (lists ? anyEvents(lists) : single.count > 0) {
      for (let index = 0; index < results.length; index++) {
        const list = lists ? lists[index] : index === 0 ? single : undefined
        results[index] = list === undefined ? EMPTY : list.count > 0 ? qualify(list, feed, node, index, this.owner) : list
      }
    } else for (let index = 0; index < results.length; index++) results[index] = (lists ? lists[index] : index === 0 ? single : undefined) ?? EMPTY
  }

  /**
   * The use boundaries on `node`'s outputs, after its turn, innermost first (ADR-0008 rules 17 to 19): what the readers outside each use
   * read. Running, the level inside it as it is. Not running: leaving bypass, the notes it passed end at `span.from`; then what the level
   * inside it left, which is what its members released as they stopped and an inner use's release (a member writes nothing else);
   * bypassed, its paired inputs' notes passed on with its table (`passOn`), and an unpaired output silent. Nothing else leaves a use that is
   * not running (I4b step 5's exits rule): a boundary on a source's output (`exit`; a source has no switch and nothing to release) keeps what
   * it passed while the use ran in its table, releases it where the use stops, and passes nothing of the source until it runs again.
   */
  private boundaries(node: RunningNode, span: GraphSpan): void {
    const levels = node.levels
    for (let l = 0; l < levels.length; l++) {
      const level = levels[l] as PointLevel
      const use = level.use
      const below = level.below
      const exit = level.exit
      const input = below !== null ? below.current : (node.results[level.index] ?? EMPTY)
      if (use.state === RUN && use.next === RUN && !exit) {
        level.current = input
        continue
      }
      const own = level.own
      own.clear()
      // What went out through it ends where it stops passing it: an exit's table holds what it passed running and bypassed, another
      // boundary's only what it passed bypassed (its members release the rest).
      if (exit ? use.state !== use.next : use.state === BYPASS && use.next !== BYPASS) releasePassed(level.passed, own, span)
      if (exit) {
        if (use.next === RUN) passOn(input, level.passed, own)
      } else if (use.next === RUN || below !== null || node.switchable) own.append(input)
      if (use.next === BYPASS && level.feeds.length > 0) passOn(this.feedOf(level), level.passed, own)
      own.sort(BY_TIME)
      level.current = own
    }
  }

  /**
   * A sink's input with its exits (`SinkExit`): each input read as it is, or, at an exit, what the exit lets through (`atExit`); several
   * merged as `gather` merges them.
   */
  private gatherAtExits(node: RunningNode, span: GraphSpan): NoteEvents {
    const inputs = node.inputs
    const exits = node.exits as (SinkExit | null)[]
    if (inputs.length === 0) return EMPTY
    if (inputs.length === 1) return atExit(outputOf(inputs[0] ?? null), exits[0] ?? null, span)
    let any = false
    for (let k = 0; k < inputs.length; k++) if (atExit(outputOf(inputs[k] ?? null), exits[k] ?? null, span).count > 0) any = true
    if (!any) return EMPTY
    const all = node.gathered as NoteEvents
    all.clear()
    for (let k = 0; k < inputs.length; k++) {
      const exit = exits[k] ?? null
      all.append(exit === null ? outputOf(inputs[k] ?? null) : exit.own)
    }
    return (node.merger as Merger).process(all)
  }

  /** What a boundary's paired inputs are fed in the current range: one source as is, several merged. */
  private feedOf(level: PointLevel): NoteEvents {
    const feeds = level.feeds
    if (feeds.length === 1) return outputOf(feeds[0] ?? null)
    let any = false
    for (let k = 0; k < feeds.length && !any; k++) any = outputOf(feeds[k] ?? null).count > 0
    if (!any) return EMPTY
    const all = level.gathered as NoteEvents
    all.clear()
    for (let k = 0; k < feeds.length; k++) all.append(outputOf(feeds[k] ?? null))
    return (level.merger as Merger).process(all)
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
    // Indexed loops over arrays the wiring made: a `Map` iterator or an `?? []` here would allocate at every transport stop.
    const all = this.all
    for (let n = 0; n < all.length; n++) {
      const node = all[n] as RunningNode
      node.processor.reset()
      node.merger?.reset()
      node.passed?.clear()
      const exits = node.exits
      if (exits !== null) {
        for (let k = 0; k < exits.length; k++) exits[k]?.passed.clear()
      }
    }
    const levels = this.levels
    for (let l = 0; l < levels.length; l++) {
      const level = levels[l] as PointLevel
      level.passed.clear()
      level.merger?.reset()
    }
    this.final?.reset()
    this.restarted = false
  }
}
