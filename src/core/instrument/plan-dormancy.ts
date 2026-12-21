import { type NodeDefinition, requireNodeDefinition } from '../dsp'
import type { PlanBoundary, PlanNode, PlanStage } from './plan'

/*
 * Dormancy in a plan (ADR-0008 rules 7 to 10, ADR-0010 rule 1's static part, I4b "Dormancy" and "Sleep"): per stage, compiled on the main
 * thread with the plan, in compact typed arrays, what the worklet reads to tell which nodes need not run (`dormancy.ts`'s walk, and the
 * silence rule in `silence.ts`).
 *
 * * **Static** (decision 18): a node that is not `heard` (no path to a sink, a `sideEffects` node or a switch of a heard part,
 *   `markHeard`) is dormant from its creation on (`NODE_UNHEARD`), in every stage, the global one included.
 * * **Readers**, per node: who reads any of its outputs and how (`READ_*`): a node at an input (a pair's input, which a bypassed reader
 *   still reads, apart: `READ_PAIR`), through a sum, a table's binding or route (`READ_RUN`); the engine, for a node's switch
 *   (`READ_SWITCH`: it reads it while the scopes around that node run, whatever the node's own state) and for a use's (`READ_USE_SWITCH`);
 *   a use's pair passing from its outer sources (`READ_USE_PAIR`, `READ_LATENT` where its line is fed whatever the use does). A reader
 *   that silence has stopped still reads all of it (rule 7). In an instrument's voice stage the readers across the voice→shared boundaries are there too, in the shared
 *   stage's numbering (`READ_ACROSS`): a voice node read only by a shared node that is not running is dormant in every copy. A use's
 *   boundary points are read where their producer's output is (a point is that buffer), so a point's readers are its producer's.
 * * **Who may stop when nothing arrives** (`NODE_FORWARD`, rules 8 and 9, decision 17): a node with a switch, not a `generator`, not
 *   `sideEffects`, not a routing node (it must read its choice to wake what it chooses; silence passes through it instead), with an
 *   input that `carries: 'audio'` wired, and no output the plan reads that carries a value. What arrives is not
 *   in the plan: it is the silent state of the buffers its audio inputs read, which the running stage reads block by block
 *   (`silence.ts`). Stopped so, it still reads what it reads, so its stop and its wake need no walk.
 *
 * A reader is a node of its stage (`0` to `nodes - 1`) or a use of its stage's scopes (`nodes + s`). Each read says at which input port of
 * the reader it is (`port`, −1 for a read at a parameter or a switch): a routing node reads an input only while its live ports have it
 * (ADR-0008 rule 11, `DspNode.live`), so the walk drops a read at an input its reader does not read now.
 */

/** `PlanDormancy.flags`: not heard (dormant from its creation); `sideEffects` (never dormant); it may stop when nothing arrives at its audio inputs (rules 8 and 9). */
export const NODE_UNHEARD = 1
export const NODE_SIDE = 2
export const NODE_FORWARD = 4

/** `PlanDormancy.how`: the kind of read (the low bits), then whether a use's line is fed and whether the reader is in the shared stage. */
export const READ_RUN = 0
export const READ_PAIR = 1
export const READ_SWITCH = 2
export const READ_USE_SWITCH = 3
export const READ_USE_PAIR = 4
export const READ_KIND = 7
export const READ_LATENT = 8
export const READ_ACROSS = 16

/**
 * `PlanDormancy.outside`: what a stage's walk reads of another stage of its instrument: a shared node reads one of its outputs across the
 * voice→shared boundary (`READ_ACROSS`). Without it, nothing that happens in the shared stage changes what the walk finds in this one,
 * and that stage's walks cause it none.
 */
export const OUTSIDE_SHARED = 1

/**
 * What may keep a node from its turn in a plan: `walk`, every rule (the backward walk, the entry scans and the stop by silence);
 * `static`, the unheard nodes only; `off`, nothing (a note graph's helpers, whose outputs the note graph reads).
 */
export type DormancyMode = 'walk' | 'static' | 'off'

export interface PlanDormancy {
  /** Per node, `NODE_*` bits. */
  readonly flags: Uint8Array
  /** The walks run in this stage (the global stage, or a plan compiled with `static`: only the unheard nodes are skipped). */
  readonly walks: boolean
  /** Per node `n`, its readers at `[readStart[n], readStart[n + 1])`: who (`reader`), how (`how`) and at which input port (`port`, −1 for none). */
  readonly readStart: Int32Array
  readonly reader: Int32Array
  readonly how: Uint8Array
  readonly port: Int8Array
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

/** One read of a buffer by a reader of a stage: the buffer, the reader (a node, or `nodes + s` for a use), how, and the input port (−1 for none). */
interface Read {
  readonly buffer: number
  readonly reader: number
  readonly how: number
  readonly port: number
}

/** Every buffer a stage's nodes and uses read, and how (see the header). */
export const readsOf = (stage: PlanStage): Read[] => {
  const found: Read[] = []
  const nodes = stage.nodes
  nodes.forEach((node, r) => {
    const pairs = new Set((node.switch?.bypass?.pairs ?? []).map((pair) => pair.input))
    const targets = new Set(node.sums.map((sum) => sum.target))
    node.inputs.forEach((buffer, port) => {
      if (buffer >= 0 && !targets.has(buffer)) found.push({ buffer, reader: r, how: pairs.has(buffer) ? READ_PAIR : READ_RUN, port })
    })
    for (const sum of node.sums) {
      // A sum into an input that is a pair's input is read while the node passes its pairs; any other (a socket's downmix) while it runs.
      const port = node.inputs.indexOf(sum.target)
      const how = port >= 0 && pairs.has(sum.target) ? READ_PAIR : READ_RUN
      for (const source of sum.sources) found.push({ buffer: source, reader: r, how, port })
    }
    for (const table of node.tables) {
      for (const buffer of table.bindings) found.push({ buffer, reader: r, how: READ_RUN, port: -1 })
      for (const route of table.routes) found.push({ buffer: route.source, reader: r, how: READ_RUN, port: -1 })
    }
    for (const buffer of node.switch?.bindings ?? []) found.push({ buffer, reader: r, how: READ_SWITCH, port: -1 })
  })
  stage.scopes?.forEach((scope, s) => {
    const reader = nodes.length + s
    // A use's switch is read for its members: none heard here, nothing of this part reads it.
    if (scope.members.some((member) => (nodes[member] as PlanNode).heard)) for (const buffer of scope.bindings) found.push({ buffer, reader, how: READ_USE_SWITCH, port: -1 })
    for (const pair of scope.bypass?.pairs ?? []) {
      const sum = scope.bypass?.sums.find((candidate) => candidate.target === pair.input)
      const how = READ_USE_PAIR | (pair.latency > 0 ? READ_LATENT : 0)
      for (const buffer of sum === undefined ? [pair.input] : sum.sources) found.push({ buffer, reader, how, port: -1 })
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
 * Whether a plan node may stop when nothing arrives (`NODE_FORWARD`), whatever reads its outputs: a switch, a wired input that carries
 * audio, not a `generator`, not `sideEffects`, not a routing node (stopped, it could not wake what it chooses, ADR-0008 rule 11: silence
 * passes it). The check before such a stop reads every output of the node, read by another or not (`silence.ts`'s `quietOutputs`).
 */
export const listensForSilence = (node: Pick<PlanNode, 'inputs' | 'switch'>, definition: NodeDefinition): boolean =>
  node.switch !== undefined && definition.generator !== true && definition.sideEffects !== true && definition.routing !== true && node.inputs.some((buffer, p) => buffer >= 0 && definition.inputs[p]?.carries === 'audio')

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
    // A node with an output the plan reads that carries a value, not audio, does not stop when nothing arrives: what that output gives at
    // rest need not be 0 (a level meter's floor, a pitch detector's last pitch, a compressor's gain reduction), and a cleared one would move
    // its readers (ADR-0008 rule 8). An analysis node read at all is such a node; a compressor whose `gr` nothing reads is not.
    const valued = node.outputs.some((buffer, o) => read.has(buffer) && definition.outputs[o]?.carries !== 'audio')
    if (listensForSilence(node, definition) && !valued) bits |= NODE_FORWARD
    return bits
  })
  const walks = context.mode === 'walk' && context.staticOnly !== true && context.changes
  if (!walks && !flags.some((bits) => (bits & NODE_UNHEARD) !== 0)) return undefined
  const useParent = Int32Array.from(stage.scopes ?? [], (scope) => scope.parent)
  if (!walks) return { flags, walks, readStart: new Int32Array(nodes.length + 1), reader: new Int32Array(0), how: new Uint8Array(0), port: new Int8Array(0), useParent, outside: 0 }

  // The readers: this stage's, then (a voice stage) the shared stage's of the boundaries' targets, by the voice output they carry.
  const producers = producersOf(stage)
  const readers = nodes.map((): Array<{ readonly reader: number; readonly how: number; readonly port: number }> => [])
  const add = (producer: number | undefined, reader: number, how: number, port: number): void => {
    if (producer === undefined) return
    const list = readers[producer] as Array<{ readonly reader: number; readonly how: number; readonly port: number }>
    if (!list.some((entry) => entry.reader === reader && entry.how === how && entry.port === port)) list.push({ reader, how, port })
  }
  for (const each of reads) add(producers.get(each.buffer), each.reader, each.how, each.port)
  const shared = context.shared
  if (shared !== undefined) {
    const sourceOf = new Map<number, number>()
    for (const boundary of context.boundaries ?? []) if (boundary.source >= 0) sourceOf.set(boundary.target, boundary.source)
    for (const read of readsOf(shared)) {
      const source = sourceOf.get(read.buffer)
      if (source !== undefined) add(producers.get(source), read.reader, read.how | READ_ACROSS, read.port)
    }
  }
  return {
    flags,
    walks,
    readStart: startsOf(readers),
    reader: Int32Array.from(readers.flat(), (entry) => entry.reader),
    how: Uint8Array.from(readers.flat(), (entry) => entry.how),
    port: Int8Array.from(readers.flat(), (entry) => entry.port),
    useParent,
    outside: readers.some((list) => list.some((entry) => (entry.how & READ_ACROSS) !== 0)) ? OUTSIDE_SHARED : 0,
  }
}

/** A stage has a switch or a use: something in it can change what runs. */
export const switchesIn = (stage: PlanStage): boolean => (stage.scopes !== undefined && stage.scopes.length > 0) || stage.nodes.some((node) => node.switch !== undefined)
