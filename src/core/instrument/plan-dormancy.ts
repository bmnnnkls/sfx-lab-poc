import { requireNodeDefinition } from '../dsp'
import type { PlanBoundary, PlanNode, PlanScope, PlanStage } from './plan'

/*
 * Dormancy in a plan (ADR-0008 rules 7, 8 and 10, ADR-0010 rule 1's static part, I4b "Dormancy"): per stage, compiled on the main thread
 * with the plan, in compact typed arrays, what the worklet's walk (`dormancy.ts`) reads to tell which nodes need not run.
 *
 * * **Static** (decision 18): a node that is not `heard` (no path to a sink, a `sideEffects` node or a switch of a heard part,
 *   `markHeard`) is dormant from its creation on (`NODE_UNHEARD`), in every stage, the global one included.
 * * **Readers**, per node: who reads any of its outputs and how (`READ_*`): a node at an input (a pair's input, which a bypassed reader
 *   still reads, apart: `READ_PAIR`), through a sum, a table's binding or route (`READ_RUN`); the engine, for a node's switch
 *   (`READ_SWITCH`: it reads it while the scopes around that node run, whatever the node's own state) and for a use's (`READ_USE_SWITCH`);
 *   a use's pair passing from its outer sources (`READ_USE_PAIR`, `READ_LATENT` where its line is fed whatever the use does). In an
 *   instrument's voice stage the readers across the voice→shared boundaries are there too, in the shared stage's numbering
 *   (`READ_ACROSS`): a voice node read only by a shared node that is not running is dormant in every copy. A use's boundary points are
 *   read where their producer's output is (a point is that buffer), so a point's readers are its producer's.
 * * **Feeders**, per node that may go forward dormant (`NODE_FORWARD`: a switch, not a `generator`, not `sideEffects`, an audio input
 *   wired, no output the plan reads that carries a value), the producers of what each wired input that `carries: 'audio'` reads (decision 17: a wire into a parameter, a gate, a trigger or
 *   a pitch does not count): a node of this stage, a node of the instrument's global stage (`-1 - index`), or `FEED_OUTSIDE` (what crosses a
 *   voice→shared boundary, or a global use's boundary: always taken as carrying); each with the reader's input port and the feeder's
 *   output (a routing node's live ports, step 8), whether that output is a bypass pair's (`FEED_PAIRED`), and the uses the reader crosses
 *   to read it (`crossStart`, outermost first, each with whether its point there is paired).
 *
 * A reader is a node of its stage (`0` to `nodes - 1`) or a use of its stage's scopes (`nodes + s`).
 */

/** `PlanDormancy.flags`: not heard (dormant from its creation); `sideEffects` (never dormant); it may go forward dormant. */
export const NODE_UNHEARD = 1
export const NODE_SIDE = 2
export const NODE_FORWARD = 4

/** `PlanDormancy.how`: the kind of read (the low bits), then whether the reader is in the shared stage and whether a use's line is fed. */
export const READ_RUN = 0
export const READ_PAIR = 1
export const READ_SWITCH = 2
export const READ_USE_SWITCH = 3
export const READ_USE_PAIR = 4
export const READ_KIND = 7
export const READ_LATENT = 8
export const READ_ACROSS = 16

/** `PlanDormancy.feeder` for what always carries; `feedHow`'s paired output. */
export const FEED_OUTSIDE = -0x40000000
export const FEED_PAIRED = 1

/**
 * `PlanDormancy.outside`: what a stage's walk reads of another stage of its instrument: a shared node reads one of its outputs across the
 * voice→shared boundary (`READ_ACROSS`), or a node of the global stage feeds one of its audio inputs. Without either, nothing that happens
 * in those stages changes what runs in this one, and their walks and switches cause it no walk.
 */
export const OUTSIDE_SHARED = 1
export const OUTSIDE_GLOBAL = 2

/** What the walk may do in a plan: walk (every rule), static only (the unheard nodes), or nothing (a note graph's helpers, whose outputs the note graph reads). */
export type DormancyMode = 'walk' | 'static' | 'off'

export interface PlanDormancy {
  /** Per node, `NODE_*` bits. */
  readonly flags: Uint8Array
  /** The walks run in this stage (the global stage, or a plan compiled with `static`: only the unheard nodes are skipped). */
  readonly walks: boolean
  /** Per node `n`, its readers at `[readStart[n], readStart[n + 1])`: who (`reader`) and how (`how`). */
  readonly readStart: Int32Array
  readonly reader: Int32Array
  readonly how: Uint8Array
  /** Per node `n`, its audio feeders at `[feedStart[n], feedStart[n + 1])` (none unless `NODE_FORWARD`). */
  readonly feedStart: Int32Array
  readonly feeder: Int32Array
  readonly feedHow: Uint8Array
  /** The reader's input port, and the feeder's output port (−1 outside): what a routing node's live ports mask (step 8). */
  readonly feedPort: Int16Array
  readonly feedOutput: Int16Array
  /** Per feed `e`, the uses the reader crosses to read it, outermost first, at `[crossStart[e], crossStart[e + 1])`. */
  readonly crossStart: Int32Array
  readonly cross: Int32Array
  readonly crossPaired: Uint8Array
  /** Per use of the stage's scopes, the use around it (`PlanScope.parent`), −1 for none. */
  readonly useParent: Int32Array
  /** `OUTSIDE_*`: what its walk reads of another stage. */
  readonly outside: number
}

let dormancyDefault: DormancyMode = 'walk'

/**
 * Dormancy for every plan compiled without `PlanSettings.dormancy`: walked, unless a test or the harness turns the walks off to render
 * the same content both ways (the engine builds its graphs without settings of its own).
 */
export const setDormancyDefault = (mode: DormancyMode): void => {
  dormancyDefault = mode
}

/** The mode a plan is compiled with: its settings', else the process's default. */
export const dormancyModeOf = (mode: DormancyMode | undefined): DormancyMode => mode ?? dormancyDefault

/** One read of a buffer by a reader of a stage: the buffer, the reader (a node, or `nodes + s` for a use) and how. */
interface Read {
  readonly buffer: number
  readonly reader: number
  readonly how: number
}

/** Every buffer a stage's nodes and uses read, and how (see the header). */
const readsOf = (stage: PlanStage): Read[] => {
  const found: Read[] = []
  const nodes = stage.nodes
  nodes.forEach((node, r) => {
    const pairs = new Set((node.switch?.bypass?.pairs ?? []).map((pair) => pair.input))
    const targets = new Set(node.sums.map((sum) => sum.target))
    for (const buffer of node.inputs) if (buffer >= 0 && !targets.has(buffer)) found.push({ buffer, reader: r, how: pairs.has(buffer) ? READ_PAIR : READ_RUN })
    for (const sum of node.sums) {
      // A sum into an input that is a pair's input is read while the node passes its pairs; any other (a socket's downmix) while it runs.
      const how = node.inputs.includes(sum.target) && pairs.has(sum.target) ? READ_PAIR : READ_RUN
      for (const source of sum.sources) found.push({ buffer: source, reader: r, how })
    }
    for (const table of node.tables) {
      for (const buffer of table.bindings) found.push({ buffer, reader: r, how: READ_RUN })
      for (const route of table.routes) found.push({ buffer: route.source, reader: r, how: READ_RUN })
    }
    for (const buffer of node.switch?.bindings ?? []) found.push({ buffer, reader: r, how: READ_SWITCH })
  })
  stage.scopes?.forEach((scope, s) => {
    const reader = nodes.length + s
    // A use's switch is read for its members: none heard here, nothing of this part reads it.
    if (scope.members.some((member) => (nodes[member] as PlanNode).heard)) for (const buffer of scope.bindings) found.push({ buffer, reader, how: READ_USE_SWITCH })
    for (const pair of scope.bypass?.pairs ?? []) {
      const sum = scope.bypass?.sums.find((candidate) => candidate.target === pair.input)
      const how = READ_USE_PAIR | (pair.latency > 0 ? READ_LATENT : 0)
      for (const buffer of sum === undefined ? [pair.input] : sum.sources) found.push({ buffer, reader, how })
    }
  })
  return found
}

/** Each buffer's producer in a stage, by its index. */
const producersOf = (stage: PlanStage): Map<number, number> => {
  const found = new Map<number, number>()
  stage.nodes.forEach((node, n) => {
    for (const buffer of node.outputs) found.set(buffer, n)
  })
  return found
}

/** A list per node, laid out one after the other: each node's start, then the entries (`CSR`). */
const startsOf = (lists: ReadonlyArray<readonly unknown[]>): Int32Array => {
  const starts = new Int32Array(lists.length + 1)
  for (let n = 0; n < lists.length; n++) starts[n + 1] = (starts[n] as number) + (lists[n] as readonly unknown[]).length
  return starts
}

/** Whether `id` is inside the use `scope`. */
const inside = (id: string, scope: string): boolean => id.startsWith(`${scope}/`)

/** What a stage of an instrument or a graph is compiled with: its mode, and, for a voice stage, the shared stage and the boundaries; the global stage's producers. */
export interface DormancyContext {
  readonly mode: DormancyMode
  /** No walk in this stage (an instrument's global stage, decision 5): the unheard nodes only. */
  readonly staticOnly?: boolean
  /** The instrument's global stage, whose nodes this stage reads. */
  readonly global?: PlanStage
  /** For an instrument's voice stage: its shared stage and the boundaries into it. */
  readonly shared?: PlanStage
  readonly boundaries?: readonly PlanBoundary[]
  /** The walk may find something to do here: a switch or a use in this stage, or in a stage it reads or is read by. */
  readonly changes: boolean
}

/**
 * A stage's dormancy (`PlanDormancy`): undefined when nothing is ever dormant in it (no unheard node, and no walk, or no switch or use
 * that could change what runs), so it costs nothing.
 */
export const compileDormancy = (stage: PlanStage, context: DormancyContext): PlanDormancy | undefined => {
  if (context.mode === 'off') return undefined
  const nodes = stage.nodes
  const definitions = nodes.map((node) => requireNodeDefinition(node.type))
  // What the plan reads: in this stage (an input, a sum, a binding, a route, a switch, a use's socket or pair), or across a voice→shared
  // boundary.
  const reads = readsOf(stage)
  const read = new Set(reads.map((each) => each.buffer))
  for (const boundary of context.boundaries ?? []) if (boundary.source >= 0) read.add(boundary.source)
  const flags = Uint8Array.from(nodes, (node, n) => {
    const definition = definitions[n] as ReturnType<typeof requireNodeDefinition>
    let bits = node.heard ? 0 : NODE_UNHEARD
    if (definition.sideEffects === true) bits |= NODE_SIDE
    const audio = node.inputs.some((buffer, p) => buffer >= 0 && definition.inputs[p]?.carries === 'audio')
    // A node with an output the plan reads that carries a value, not audio, does not go forward dormant: what that output gives at rest
    // need not be 0 (a level meter's floor, a pitch detector's last pitch, a compressor's gain reduction), and a cleared one would move
    // its readers (ADR-0008 rule 8). An analysis node read at all is such a node; a compressor whose `gr` nothing reads is not.
    const valued = node.outputs.some((buffer, o) => read.has(buffer) && definition.outputs[o]?.carries !== 'audio')
    if (node.switch !== undefined && definition.generator !== true && definition.sideEffects !== true && audio && !valued) bits |= NODE_FORWARD
    return bits
  })
  const walks = context.mode === 'walk' && context.staticOnly !== true && context.changes
  if (!walks && !flags.some((bits) => (bits & NODE_UNHEARD) !== 0)) return undefined
  const useParent = Int32Array.from(stage.scopes ?? [], (scope) => scope.parent)
  if (!walks) {
    const none = new Int32Array(nodes.length + 1)
    return { flags, walks, readStart: none, reader: new Int32Array(0), how: new Uint8Array(0), feedStart: none, feeder: new Int32Array(0), feedHow: new Uint8Array(0), feedPort: new Int16Array(0), feedOutput: new Int16Array(0), crossStart: new Int32Array(1), cross: new Int32Array(0), crossPaired: new Uint8Array(0), useParent, outside: 0 }
  }

  // The readers: this stage's, then (a voice stage) the shared stage's of the boundaries' targets, by the voice output they carry.
  const producers = producersOf(stage)
  const readers = nodes.map((): Array<{ readonly reader: number; readonly how: number }> => [])
  const add = (producer: number | undefined, reader: number, how: number): void => {
    if (producer === undefined) return
    const list = readers[producer] as Array<{ readonly reader: number; readonly how: number }>
    if (!list.some((entry) => entry.reader === reader && entry.how === how)) list.push({ reader, how })
  }
  for (const each of reads) add(producers.get(each.buffer), each.reader, each.how)
  const shared = context.shared
  if (shared !== undefined) {
    const sourceOf = new Map<number, number>()
    for (const boundary of context.boundaries ?? []) if (boundary.source >= 0) sourceOf.set(boundary.target, boundary.source)
    for (const read of readsOf(shared)) {
      const source = sourceOf.get(read.buffer)
      if (source !== undefined) add(producers.get(source), read.reader, read.how | READ_ACROSS)
    }
  }

  // The feeders of each node that may go forward dormant: the producers of what its wired audio inputs read.
  const globalProducers = context.global === undefined ? null : producersOf(context.global)
  const globalPoints = new Set((context.global?.scopes ?? []).flatMap((scope) => scope.points.filter((point) => point.kind === 'port').map((point) => point.buffer)))
  type Feed = { feeder: number; how: number; port: number; output: number; cross: Array<{ readonly use: number; readonly paired: boolean }> }
  const feeds = nodes.map((node, n): Feed[] => {
    if (((flags[n] as number) & NODE_FORWARD) === 0) return []
    const definition = definitions[n] as ReturnType<typeof requireNodeDefinition>
    const found: Feed[] = []
    node.inputs.forEach((buffer, port) => {
      if (buffer < 0 || definition.inputs[port]?.carries !== 'audio') return
      const sum = node.sums.find((candidate) => candidate.target === buffer)
      for (const source of sum === undefined ? [buffer] : sum.sources) {
        const at = producers.get(source)
        if (at !== undefined) {
          const producer = nodes[at] as PlanNode
          const output = producer.outputs.indexOf(source)
          const paired = producer.switch?.bypass?.pairs.some((pair) => pair.output === source) === true
          found.push({ feeder: at, how: paired ? FEED_PAIRED : 0, port, output, cross: crossedOf(stage.scopes, source, node.id) })
          continue
        }
        const global = globalProducers?.get(source)
        if (global !== undefined && !globalPoints.has(source)) {
          const producer = (context.global as PlanStage).nodes[global] as PlanNode
          const paired = producer.switch?.bypass?.pairs.some((pair) => pair.output === source) === true
          found.push({ feeder: -1 - global, how: paired ? FEED_PAIRED : 0, port, output: producer.outputs.indexOf(source), cross: [] })
          continue
        }
        found.push({ feeder: FEED_OUTSIDE, how: 0, port, output: -1, cross: [] })
      }
    })
    return found
  })
  const flatFeeds = feeds.flat()
  const outside = (readers.some((list) => list.some((entry) => (entry.how & READ_ACROSS) !== 0)) ? OUTSIDE_SHARED : 0) | (flatFeeds.some((feed) => feed.feeder < 0 && feed.feeder !== FEED_OUTSIDE) ? OUTSIDE_GLOBAL : 0)
  return {
    flags,
    walks,
    readStart: startsOf(readers),
    reader: Int32Array.from(readers.flat(), (entry) => entry.reader),
    how: Uint8Array.from(readers.flat(), (entry) => entry.how),
    feedStart: startsOf(feeds),
    feeder: Int32Array.from(flatFeeds, (feed) => feed.feeder),
    feedHow: Uint8Array.from(flatFeeds, (feed) => feed.how),
    feedPort: Int16Array.from(flatFeeds, (feed) => feed.port),
    feedOutput: Int16Array.from(flatFeeds, (feed) => feed.output),
    crossStart: startsOf(flatFeeds.map((feed) => feed.cross)),
    cross: Int32Array.from(flatFeeds.flatMap((feed) => feed.cross), (entry) => entry.use),
    crossPaired: Uint8Array.from(flatFeeds.flatMap((feed) => feed.cross), (entry) => (entry.paired ? 1 : 0)),
    useParent,
    outside,
  }
}

/**
 * The uses a reader `reader` (a node's id) crosses to read `buffer` of its stage: those with a port point on it that it is outside of,
 * outermost first, each with whether that point is paired (a bypassed use passes its pair there).
 */
const crossedOf = (scopes: readonly PlanScope[] | undefined, buffer: number, reader: string): Array<{ readonly use: number; readonly paired: boolean }> => {
  if (scopes === undefined) return []
  const found: Array<{ readonly use: number; readonly paired: boolean; readonly depth: number }> = []
  scopes.forEach((scope, s) => {
    if (inside(reader, scope.id)) return
    for (const point of scope.points) if (point.buffer === buffer && point.kind === 'port') found.push({ use: s, paired: point.paired, depth: scope.id.split('/').length })
  })
  return found.sort((a, b) => a.depth - b.depth).map(({ use, paired }) => ({ use, paired }))
}

/** A stage has a switch or a use: something in it can change what runs. */
export const switchesIn = (stage: PlanStage): boolean => (stage.scopes !== undefined && stage.scopes.length > 0) || stage.nodes.some((node) => node.switch !== undefined)
