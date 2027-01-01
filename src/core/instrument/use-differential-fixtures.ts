import { ACTIVE_PARAM } from '../dsp'
import { type ModuleBypassPair, type ModuleDefinition, type ModulePort, type Patch, type PatchConnection, type PatchNode, type PortRef, flattenPatch, flattenScopes, noteGraphFrom } from '../patch'
import { SampleBank } from '../sample'
import { FxGraph } from './fx-graph'
import type { RunningStage } from './executor'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { type PlanStage, compileGraphPlan, compileInstrumentPlan } from './plan'
import { createNonFiniteCount } from './sanitize'

/*
 * The differential test's patches and its oracle (I4b step 4's check; REPORT-i4b-module-boundaries section 8).
 *
 * A cell is a flat graph whose node ids say which use each node is in (`u/v/p` is `p` inside the use `v` inside the use `u`), the uses'
 * own settings, and a schedule. From it:
 *
 * * **U** (`nest`): the same graph with its uses as modules, the way a project holds it; `flattenPatch(U)` is the flat graph again.
 * * **G** (`oracleOf`): the flat graph with every use gone and, in its place, a plain *Gain* (gain 1, switched by its own `active`) after
 *   each inner output on every wire that leaves the use, innermost use first, and before each sink and *Send* inside it. A use that
 *   passes a pair adds the pair's dry path: a gain switched opposite to the use (the crossfade's other half) and one switched by its
 *   `whenInactive` (the leftover), in series, from the use's input's outer sources to the readers of the paired output.
 *
 * Switching a use in U and its gains in G on the same block edge must render the same frames: a node's fade and a use's are the same raised
 * cosine from the same edge. Only the committed node switch (steps 2 and 3) plays G.
 */

export const RATE = 48000
export const BLOCK = 128
/** The switch's fade at the default 5 ms, in frames. */
export const FADE = Math.round(0.005 * RATE)
const SAMPLES = new SampleBank()

/** The 110 Hz sine at −20 dBFS, coming up over its first 1024 frames on a raised cosine (`module-scopes.test.ts`'s). */
const ONSET = 1024
export const sine = (n: number): number => Math.fround(0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET)))

export const dbfs = (value: number): number => 20 * Math.log10(value)

/** The largest second difference |x[n] − 2x[n−1] + x[n−2]| from frame `from`, in dBFS (the click measure of `module-scopes.test.ts`). */
export const secondDifference = (signal: Float32Array, from = 2): number => {
  let largest = 0
  for (let i = Math.max(2, from); i < signal.length; i++) largest = Math.max(largest, Math.abs((signal[i] as number) - 2 * (signal[i - 1] as number) + (signal[i - 2] as number)))
  return dbfs(largest)
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A cell's graph

/** A node of the flat graph: its flat id says which use it is in. */
export interface CellNode {
  readonly id: string
  readonly type: string
  readonly params?: Record<string, number>
  readonly whenInactive?: 'bypass'
  readonly trackId?: string
}

/** A use's own settings: its stored `active`, its `whenInactive`, and its declared pairs as flat ends (`node.port`), input then output. */
export interface UseSettings {
  readonly active?: number
  readonly whenInactive?: 'bypass'
  readonly bypass?: ReadonlyArray<readonly [string, string]>
}

/** A flat graph, its wires `from.port>to.port` (`@depth` after a route), and its uses' settings by flat id. */
export interface FlatGraph {
  readonly nodes: readonly CellNode[]
  readonly wires: readonly string[]
  readonly uses: Readonly<Record<string, UseSettings>>
}

interface Wire {
  readonly from: PortRef
  readonly to: PortRef
  readonly depth?: number
}

const endOf = (text: string): PortRef => ({ node: text.slice(0, text.indexOf('.')), port: text.slice(text.indexOf('.') + 1) })

const parseWire = (text: string): Wire => {
  const [body, depth] = text.split('@') as [string, string | undefined]
  const [from, to] = body.split('>') as [string, string]
  return { from: endOf(from), to: endOf(to), ...(depth === undefined ? {} : { depth: Number(depth) }) }
}

/** The use a flat id is directly in (`''` at the top), and its id inside it. */
const levelOf = (id: string): string => (id.includes('/') ? id.slice(0, id.lastIndexOf('/')) : '')
const localOf = (id: string): string => id.slice(id.lastIndexOf('/') + 1)
const inside = (level: string, id: string): boolean => level !== '' && id.startsWith(`${level}/`)
const depthOf = (level: string): number => (level === '' ? 0 : level.split('/').length)

/** Every use of a flat graph, by flat id, outermost first: each prefix of a node's id. */
export const usesOf = (graph: FlatGraph): string[] => {
  const found = new Set<string>(Object.keys(graph.uses))
  for (const node of graph.nodes) {
    let level = levelOf(node.id)
    while (level !== '') {
      found.add(level)
      level = levelOf(level)
    }
  }
  return [...found].sort((a, b) => depthOf(a) - depthOf(b) || a.localeCompare(b))
}

/** The deepest use around both `a` and `b` (`''` for none). */
const commonLevel = (a: string, b: string): string => {
  const left = a === '' ? [] : a.split('/')
  const right = b === '' ? [] : b.split('/')
  const common: string[] = []
  for (let i = 0; i < Math.min(left.length, right.length) && left[i] === right[i]; i++) common.push(left[i] as string)
  return common.join('/')
}

const plainNode = (node: CellNode, id: string): PatchNode => {
  const [made] = noteGraphFrom([{ id, type: node.type, ...(node.params === undefined ? {} : { params: node.params }), ...(node.trackId === undefined ? {} : { trackId: node.trackId }), ...(node.whenInactive === undefined ? {} : { whenInactive: node.whenInactive }) }], []).nodes
  return made as PatchNode
}

const moduleIdOf = (level: string): string => `m:${level}`
const inputPortOf = (end: PortRef): string => `i:${end.node}.${end.port}`
const outputPortOf = (end: PortRef): string => `o:${end.node}.${end.port}`

/** A project's form of a cell's graph: the patch with its uses, and their modules. */
export interface Nested {
  readonly patch: Patch
  readonly modules: readonly ModuleDefinition[]
}

/**
 * U: the flat graph with its uses as modules. Each wire that leaves a use goes out through an output port of it (one per inner end), each
 * that enters one through an input port (one per inner end), at every level it crosses; so `flattenPatch` gives the flat graph back.
 */
export const nest = (graph: FlatGraph): Nested => {
  const uses = usesOf(graph)
  const top = { nodes: [] as PatchNode[], connections: [] as PatchConnection[] }
  const parts = new Map(uses.map((use) => [use, { nodes: [] as PatchNode[], connections: [] as PatchConnection[], inputs: [] as ModulePort[], outputs: [] as ModulePort[] }]))
  const at = (level: string) => (level === '' ? top : (parts.get(level) as typeof top))
  for (const node of graph.nodes) at(levelOf(node.id)).nodes.push(plainNode(node, localOf(node.id)))
  for (const use of uses) {
    const settings = graph.uses[use] ?? {}
    at(levelOf(use)).nodes.push({
      id: localOf(use),
      type: 'module',
      moduleId: moduleIdOf(use),
      x: 0,
      y: 0,
      params: settings.active === undefined ? {} : { [ACTIVE_PARAM]: settings.active },
      ...(settings.whenInactive === undefined ? {} : { whenInactive: settings.whenInactive }),
    })
  }
  graph.wires.forEach((text, w) => {
    const wire = parseWire(text)
    const common = commonLevel(levelOf(wire.from.node), levelOf(wire.to.node))
    let from: PortRef = { node: localOf(wire.from.node), port: wire.from.port }
    for (let level = levelOf(wire.from.node); level !== common; level = levelOf(level)) {
      const part = parts.get(level)!
      const id = outputPortOf(wire.from)
      if (!part.outputs.some((port) => port.id === id)) part.outputs.push({ id, label: id, inner: from })
      from = { node: localOf(level), port: id }
    }
    let to: PortRef = { node: localOf(wire.to.node), port: wire.to.port }
    for (let level = levelOf(wire.to.node); level !== common; level = levelOf(level)) {
      const part = parts.get(level)!
      const id = inputPortOf(wire.to)
      if (!part.inputs.some((port) => port.id === id)) part.inputs.push({ id, label: id, inner: to })
      to = { node: localOf(level), port: id }
    }
    at(common).connections.push({ id: `w${w}`, from, to, ...(wire.depth === undefined ? {} : { role: 'route' as const, depth: wire.depth }) })
  })
  const modules = uses.map((use): ModuleDefinition => {
    const part = parts.get(use)!
    const declared = graph.uses[use]?.bypass
    return {
      id: moduleIdOf(use),
      name: use,
      patch: { nodes: part.nodes, connections: part.connections },
      inputs: part.inputs,
      outputs: part.outputs,
      knobs: [],
      ...(declared === undefined ? {} : { bypass: declared.map(([input, output]): ModuleBypassPair => ({ input: inputPortOf(endOf(input)), output: outputPortOf(endOf(output)) })) }),
    }
  })
  return { patch: top, modules }
}

/** The flat graph as the engine's flat patch has it: nodes by id and type, wires by their ends. For the fixtures' own check. */
export const flatShape = (patch: Patch): { nodes: string[]; wires: string[] } => ({
  nodes: patch.nodes.map((node) => `${node.id}:${node.type}`).sort(),
  wires: patch.connections.map((c) => `${c.from.node}.${c.from.port}>${c.to.node}.${c.to.port}${c.role === 'route' ? `@${c.depth}` : ''}`).sort(),
})

export const graphShape = (graph: FlatGraph): { nodes: string[]; wires: string[] } => ({
  nodes: graph.nodes.map((node) => `${node.id}:${node.type}`).sort(),
  wires: graph.wires.map((text) => {
    const wire = parseWire(text)
    return `${wire.from.node}.${wire.from.port}>${wire.to.node}.${wire.to.port}${wire.depth === undefined ? '' : `@${wire.depth}`}`
  }).sort(),
})

// ---------------------------------------------------------------------------------------------------------------------------------
// The oracle

/** Ends of the graph: what leaves it from inside a use is gated before the node (a sink, a *Send*). */
const SINKS: ReadonlySet<string> = new Set(['output', 'trackOut', 'send'])

/** G: the flat graph with explicit switched gains for each use's boundary, and which of them each use's switch moves. */
export interface Oracle {
  readonly patch: Patch
  /** Per use: the gains after its outputs and before its sinks and *Sends*, switched with it. */
  readonly gates: ReadonlyMap<string, readonly string[]>
  /** Per use: the dry path's first gain, switched opposite to it (the crossfade's other half). */
  readonly complements: ReadonlyMap<string, readonly string[]>
  /** Per use: the dry path's second gain, on while it is set to bypass (the leftover). */
  readonly leftovers: ReadonlyMap<string, readonly string[]>
}

const gateId = (kind: string, use: string, at: string): string => `${kind}~${use}~${at}`.replace(/[/.]/g, '_')

/**
 * G for `graph` (whose project form is `nested`, read for the pairs `bypassPairs` gives each use). Every use is gone: its nodes run always,
 * and its switch is the gains': each stored as the use is (`active`), the dry path's first opposite, its second by `whenInactive`.
 *
 * Gains in series multiply, so their order is the sound's choice only where two of them fade at once; a cell switches one use. But a
 * binding holds when the node it reads leaves (ADR-0008 rule 5), and a use's boundary holds its readers' bindings when any use it crosses is
 * not plainly running: so the gain of `switched`, the use the cell switches, is the last of a chain, the one its readers read.
 */
export const oracleOf = (graph: FlatGraph, nested: Nested = nest(graph), switched?: string): Oracle => {
  const uses = usesOf(graph)
  const typeOf = new Map(graph.nodes.map((node) => [node.id, node.type]))
  const activeOf = (use: string): number => graph.uses[use]?.active ?? 1
  const nodes: PatchNode[] = graph.nodes.map((node) => plainNode(node, node.id))
  const connections: PatchConnection[] = []
  const gates = new Map<string, string[]>(uses.map((use) => [use, []]))
  const complements = new Map<string, string[]>(uses.map((use) => [use, []]))
  const leftovers = new Map<string, string[]>(uses.map((use) => [use, []]))
  let wires = 0
  const connect = (from: PortRef, to: PortRef, depth?: number): void => {
    connections.push({ id: `g${wires++}`, from, to, ...(depth === undefined ? {} : { role: 'route' as const, depth }) })
  }
  const gain = (id: string, on: boolean): void => {
    nodes.push(plainNode({ id, type: 'gain', params: { gain: 1, ...(on ? {} : { [ACTIVE_PARAM]: 0 }) } }, id))
  }
  /** The uses around `id`, innermost first. */
  const around = (id: string): string[] => uses.filter((use) => inside(use, id)).sort((a, b) => depthOf(b) - depthOf(a))
  /** The uses a wire leaves, innermost first, the switched one last. */
  const leaves = (from: string, to: string): string[] => {
    const left = around(from).filter((use) => !inside(use, to))
    return [...left.filter((use) => use !== switched), ...left.filter((use) => use === switched)]
  }

  const crossing = new Map<string, string>()
  /** Each use's gains on the wires from an inner output (`use|node.port` of the output), whatever comes before them in each chain. */
  const gainsOf = new Map<string, Set<string>>()
  const sinkChains = new Map<string, string>()
  /** Each wire's source as its target reads it in G (after the gains of the uses it leaves), with where it came from. */
  const reads: Array<{ readonly origin: string; readonly source: PortRef; readonly to: PortRef }> = []
  for (const text of graph.wires) {
    const wire = parseWire(text)
    let source = wire.from
    for (const use of leaves(wire.from.node, wire.to.node)) {
      const key = `${use}|${source.node}.${source.port}`
      let id = crossing.get(key)
      if (id === undefined) {
        id = gateId('g', use, `${source.node}.${source.port}`)
        crossing.set(key, id)
        gain(id, activeOf(use) > 0.5)
        gates.get(use)!.push(id)
        connect(source, { node: id, port: 'in' })
      }
      const own = `${use}|${wire.from.node}.${wire.from.port}`
      if (!gainsOf.has(own)) gainsOf.set(own, new Set())
      gainsOf.get(own)!.add(id)
      source = { node: id, port: 'out' }
    }
    reads.push({ origin: wire.from.node, source, to: wire.to })
    const sink = SINKS.has(typeOf.get(wire.to.node) ?? '')
    const enclosing = sink ? around(wire.to.node) : []
    if (enclosing.length === 0) {
      connect(source, wire.to, wire.depth)
      continue
    }
    // A sink or a *Send* inside uses: one chain of gains before it, the innermost use's first, built once.
    const key = `${wire.to.node}.${wire.to.port}`
    let first = sinkChains.get(key)
    if (first === undefined) {
      const chain = enclosing.map((use) => gateId('s', use, key))
      enclosing.forEach((use, at) => {
        gain(chain[at] as string, activeOf(use) > 0.5)
        gates.get(use)!.push(chain[at] as string)
      })
      for (let at = 0; at + 1 < chain.length; at++) connect({ node: chain[at] as string, port: 'out' }, { node: chain[at + 1] as string, port: 'in' })
      connect({ node: chain[chain.length - 1] as string, port: 'out' }, wire.to)
      first = chain[0] as string
      sinkChains.set(key, first)
    }
    connect(source, { node: first, port: 'in' })
  }

  // The dry paths of the pairs each use passes (`bypassPairs`, through `flattenScopes`), one per inner output.
  const scopes = flattenScopes(nested.patch, nested.modules).scopes
  const done = new Set<string>()
  for (const scope of scopes) {
    for (const pair of scope.bypass) {
      const input = scope.inputs.find((port) => port.port === pair.input)?.inner
      const output = scope.outputs.find((port) => port.port === pair.output)?.inner
      if (input === undefined || output === undefined) continue
      const key = `${scope.id}|${output.node}.${output.port}`
      const processed = gainsOf.get(key)
      if (processed === undefined || done.has(key)) continue
      done.add(key)
      const readers = connections.filter((c) => processed.has(c.from.node)).map((c) => c.to)
      const sources = reads.filter((read) => read.to.node === input.node && read.to.port === input.port && !inside(scope.id, read.origin)).map((read) => read.source)
      const first = gateId('d1', scope.id, `${output.node}.${output.port}`)
      const second = gateId('d2', scope.id, `${output.node}.${output.port}`)
      gain(first, !(activeOf(scope.id) > 0.5))
      gain(second, graph.uses[scope.id]?.whenInactive === 'bypass')
      complements.get(scope.id)!.push(first)
      leftovers.get(scope.id)!.push(second)
      for (const source of sources) connect(source, { node: first, port: 'in' })
      connect({ node: first, port: 'out' }, { node: second, port: 'in' })
      for (const reader of readers) connect({ node: second, port: 'out' }, reader)
    }
  }
  return { patch: { nodes, connections }, gates, complements, leftovers }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Schedules and renders

/** What happens in a cell, before the block starting at `frame`. */
export type CellEvent =
  /** The use switched (U: its `active`, or the node `node`'s for the control family; G: the use's gains). */
  | { readonly kind: 'switch'; readonly frame: number; readonly use: string; readonly value: number; readonly node?: string }
  /**
   * A structural install changing only the use's `whenInactive`, or the node `node`'s (U: built and adopted before the block at `frame`, no
   * duck; G: the use's leftover gains set before the block that ends at `frame`, so they move from the same edge).
   */
  | { readonly kind: 'whenInactive'; readonly frame: number; readonly use: string; readonly to: 'bypass' | undefined; readonly node?: string }
  /** A value set on a node by its flat id (a control the cell's point follows), on both sides. */
  | { readonly kind: 'set'; readonly frame: number; readonly node: string; readonly param: string; readonly value: number }
  /** A structural install adding `wire` between nodes outside every use: built and its changed inputs faded down at `down`, adopted at `frame`. */
  | { readonly kind: 'install'; readonly frame: number; readonly down: number; readonly wire: string }

export interface Cell {
  readonly family: string
  readonly name: string
  readonly graph: 'fx' | 'instrument'
  readonly flat: FlatGraph
  /** The project's form where it is not `nest(flat)` (two ports on one inner output); `flattenPatch` of it must give `flat`. */
  readonly nested?: Nested
  /** The host's block length. */
  readonly frames: number
  readonly total: number
  readonly events: readonly CellEvent[]
  /** Frames U may differ from G in (a stated limit), each `[from, to)`; none for the 1e-6 grid. */
  readonly excused?: ReadonlyArray<readonly [number, number]>
  /** A stated limit: also held to the click bound. */
  readonly limit?: boolean
}

/** One side's render: the output's left channel, and what the *Sends* added to the return `ret`. */
export interface Render {
  readonly out: Float32Array
  readonly bus: Float32Array
}

/** The block edges of a cell: blocks of `frames`, split where an event happens. */
export const blocksOf = (cell: Pick<Cell, 'frames' | 'total' | 'events'>): number[] => {
  const splits = [...new Set(cell.events.flatMap((event) => (event.kind === 'install' ? [event.frame, event.down] : [event.frame])))].sort((a, b) => a - b)
  const edges = [0]
  let at = 0
  let next = 0
  while (at < cell.total) {
    while (next < splits.length && (splits[next] as number) <= at) next++
    const end = Math.min(at + cell.frames, next < splits.length ? (splits[next] as number) : Number.MAX_SAFE_INTEGER, cell.total)
    edges.push(end)
    at = end
  }
  return edges
}

/** The frame the fade of a switch set before the block at `frame` starts at: the end of that block. */
export const fadeStart = (frames: number, frame: number): number => frame + frames

/** A stage copy that runs on a side, with its plan and a name: what `renderWatched` hands its observer. */
export interface WatchedStage {
  readonly stage: RunningStage
  readonly plan: PlanStage
  readonly name: string
}

/** Called around each block of a watched render: the stages that run it (new ones after an install), the block's first frame and its end. */
export interface CellObserver {
  before(stages: readonly WatchedStage[], at: number, end: number): void
  after(stages: readonly WatchedStage[], at: number, end: number): void
}

interface Side {
  stages(): readonly WatchedStage[]
  set(node: string, param: string, value: number): void
  run(frames: number, block: number, sends: { add: (track: string, source: ReadonlyArray<Float32Array>, amount: number, n: number, offset?: number) => void }): Float32Array
  switchUse(use: string, value: number): void
  setWhenInactive(use: string, to: 'bypass' | undefined): void
  installDown(wire: string): void
  installAdopt(): void
}

const withWire = (graph: FlatGraph, wire: string): FlatGraph => ({ ...graph, wires: [...graph.wires, wire] })
const withWhenInactive = (graph: FlatGraph, use: string, to: 'bypass' | undefined): FlatGraph => {
  if (graph.nodes.some((node) => node.id === use)) {
    return { ...graph, nodes: graph.nodes.map((node) => (node.id !== use ? node : (({ whenInactive: _, ...rest }) => (to === undefined ? rest : { ...rest, whenInactive: to }))(node))) }
  }
  const { whenInactive: _, ...rest } = graph.uses[use] ?? {}
  return { ...graph, uses: { ...graph.uses, [use]: to === undefined ? rest : { ...rest, whenInactive: to } } }
}

/** The fx graph of a patch with its uses as scopes, compiled as the diff compiles it. */
const fxPlan = (nested: Nested) => {
  const scoped = flattenScopes(nested.patch, nested.modules)
  return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes }, 1, 2)
}

const instrumentPlan = (nested: Nested) => {
  const scoped = flattenScopes(nested.patch, nested.modules)
  return compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes })
}

/** A host of an fx graph: renders blocks of the sine, installs as the engine does (`module-scopes.test.ts`'s pattern). */
class FxSide implements Side {
  private graph: FxGraph
  private build: ReturnType<typeof fxGraphBuild> | null = null
  private readonly input = new Float32Array(BLOCK)

  constructor(
    private current: FlatGraph,
    private readonly planOf: (graph: FlatGraph) => ReturnType<typeof compileGraphPlan>,
    private readonly oracle: Oracle | null,
  ) {
    this.graph = new FxGraph(planOf(current), RATE, SAMPLES, 120, createNonFiniteCount())
  }

  stages(): readonly WatchedStage[] {
    return [{ stage: this.graph.running().stage, plan: this.graph.plan.stage, name: 'fx' }]
  }

  set(node: string, param: string, value: number): void {
    this.graph.setParam(node, param, value)
  }

  run(frames: number, block: number, sends: Parameters<Side['run']>[2]): Float32Array {
    for (let i = 0; i < frames; i++) this.input[i] = sine(block + i)
    return this.graph.process([this.input], frames, { sends })[0] as Float32Array
  }

  switchUse(use: string, value: number): void {
    if (this.oracle === null) return this.graph.setParam(use, ACTIVE_PARAM, value)
    for (const id of this.oracle.gates.get(use) ?? []) this.graph.setParam(id, ACTIVE_PARAM, value)
    for (const id of this.oracle.complements.get(use) ?? []) this.graph.setParam(id, ACTIVE_PARAM, 1 - value)
  }

  setWhenInactive(use: string, to: 'bypass' | undefined): void {
    if (this.oracle !== null) {
      for (const id of this.oracle.leftovers.get(use) ?? []) this.graph.setParam(id, ACTIVE_PARAM, to === 'bypass' ? 1 : 0)
      return
    }
    this.current = withWhenInactive(this.current, use, to)
    const build = fxGraphBuild(this.planOf(this.current), RATE, SAMPLES, this.graph.running()).complete()
    if (build.ducks) throw new Error('a whenInactive-only install ducked')
    const next = new FxGraph(build.plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(this.graph, build)
    build.stage.startFades()
    this.graph = next
  }

  installDown(wire: string): void {
    this.current = withWire(this.current, wire)
    this.build = fxGraphBuild(this.planOf(this.current), RATE, SAMPLES, this.graph.running()).complete()
    this.build.stage.fadeDown()
  }

  installAdopt(): void {
    const build = this.build!
    const next = new FxGraph(build.plan, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(this.graph, build)
    build.stage.startFades()
    this.graph = next
    this.build = null
  }
}

/** A host of an instrument: one note (A2, 110 Hz) from frame 0, two voices. No installs. */
class InstrumentSide implements Side {
  private readonly instrument: Instrument

  constructor(
    plan: ReturnType<typeof compileInstrumentPlan>,
    private readonly oracle: Oracle | null,
  ) {
    this.instrument = new Instrument(plan, RATE, 2, SAMPLES, 120, undefined, createNonFiniteCount())
    this.instrument.noteOn(45, 1)
  }

  stages(): readonly WatchedStage[] {
    const running = this.instrument.running()
    return [
      { stage: running.shared, plan: running.plan.shared, name: 'shared' },
      ...running.copies.flatMap((stages, slot) => stages.map((stage, lane) => ({ stage, plan: running.plan.voice, name: `voice ${slot}/${lane}` }))),
    ]
  }

  set(node: string, param: string, value: number): void {
    this.instrument.setParam(node, param, value)
  }

  run(frames: number): Float32Array {
    return this.instrument.render(frames)[0] as Float32Array
  }

  switchUse(use: string, value: number): void {
    if (this.oracle === null) return this.instrument.setParam(use, ACTIVE_PARAM, value)
    for (const id of this.oracle.gates.get(use) ?? []) this.instrument.setParam(id, ACTIVE_PARAM, value)
    for (const id of this.oracle.complements.get(use) ?? []) this.instrument.setParam(id, ACTIVE_PARAM, 1 - value)
  }

  setWhenInactive(): void {
    throw new Error('no installs on an instrument cell')
  }

  installDown(): void {
    throw new Error('no installs on an instrument cell')
  }

  installAdopt(): void {
    throw new Error('no installs on an instrument cell')
  }
}

const render = (cell: Cell, side: Side, isOracle: boolean, observer?: CellObserver): Render => {
  const out = new Float32Array(cell.total)
  const bus = new Float32Array(cell.total)
  const edges = blocksOf(cell)
  let at = 0
  const sends = {
    add: (track: string, source: ReadonlyArray<Float32Array>, amount: number, n: number, offset = 0): void => {
      if (track !== 'ret') return
      const channel = source[0] as Float32Array
      for (let i = 0; i < n; i++) bus[at + offset + i] = (bus[at + offset + i] as number) + Math.fround((channel[i] as number) * amount)
    },
  }
  for (let b = 0; b + 1 < edges.length; b++) {
    at = edges[b] as number
    const end = edges[b + 1] as number
    for (const event of cell.events) {
      // The control family switches a node in U (`node`) where G switches the use's gains.
      if (event.kind === 'switch' && event.frame === at) side.switchUse(isOracle ? event.use : (event.node ?? event.use), event.value)
      // The install takes effect from the block at `frame`: U adopts it there; G's leftover gains, set before the block ending there, are
      // read at that block's end and move from the same edge.
      if (event.kind === 'whenInactive' && (isOracle ? event.frame === end : event.frame === at)) side.setWhenInactive(isOracle ? event.use : (event.node ?? event.use), event.to)
      if (event.kind === 'set' && event.frame === at) side.set(event.node, event.param, event.value)
      if (event.kind === 'install' && event.down === at) side.installDown(event.wire)
      if (event.kind === 'install' && event.frame === at) side.installAdopt()
    }
    observer?.before(side.stages(), at, end)
    const left = side.run(end - at, at, sends)
    out.set(left.subarray(0, end - at), at)
    observer?.after(side.stages(), at, end)
  }
  return { out, bus }
}

/** The use a cell switches (its first switch's). */
const switchedOf = (cell: Cell): string | undefined => cell.events.find((event) => event.kind === 'switch')?.use

/**
 * The two renders of a cell: U (its uses switched) and G (the oracle's gains switched), and G with nothing switched (`still`: the cell's
 * switch must be heard, or a cell where neither side switches would pass).
 */
export const renderCell = (cell: Cell): { readonly u: Render; readonly g: Render; readonly still: Render; readonly oracle: Oracle; readonly nested: Nested } => {
  const nested = cell.nested ?? nest(cell.flat)
  const switched = switchedOf(cell)
  const oracle = oracleOf(cell.flat, nested, switched)
  const quiet: Cell = { ...cell, events: [] }
  if (cell.graph === 'fx') {
    const custom = cell.nested
    const planU = (graph: FlatGraph) => fxPlan(custom !== undefined && graph === cell.flat ? custom : nest(graph))
    const planG = (graph: FlatGraph) => compileGraphPlan(oracleOf(graph, custom !== undefined && graph === cell.flat ? custom : nest(graph), switched).patch, { sampleRate: RATE }, 1, 2)
    const u = render(cell, new FxSide(cell.flat, planU, null), false)
    const g = render(cell, new FxSide(cell.flat, planG, oracle), true)
    const still = render(quiet, new FxSide(cell.flat, planG, oracle), true)
    return { u, g, still, oracle, nested }
  }
  const planG = compileInstrumentPlan(oracle.patch, { sampleRate: RATE })
  const u = render(cell, new InstrumentSide(instrumentPlan(nested), null), false)
  const g = render(cell, new InstrumentSide(planG, oracle), true)
  const still = render(quiet, new InstrumentSide(planG, oracle), true)
  return { u, g, still, oracle, nested }
}

/** U alone, rendered as `renderCell` renders it, its stages handed to `observer` around each block (the dormancy differential's walks). */
export const renderWatched = (cell: Cell, observer: CellObserver): Render => {
  const nested = cell.nested ?? nest(cell.flat)
  if (cell.graph === 'fx') {
    const custom = cell.nested
    const planU = (graph: FlatGraph) => fxPlan(custom !== undefined && graph === cell.flat ? custom : nest(graph))
    return render(cell, new FxSide(cell.flat, planU, null), false, observer)
  }
  return render(cell, new InstrumentSide(instrumentPlan(nested), null), false, observer)
}

/** The largest |G − G with nothing switched| over the output and the bus: what the cell's switch does. */
export const heard = (g: Render, still: Render): number => {
  let largest = 0
  for (const [a, b] of [[g.out, still.out], [g.bus, still.bus]] as const) for (let n = 0; n < a.length; n++) largest = Math.max(largest, Math.abs((a[n] as number) - (b[n] as number)))
  return largest
}

/** The largest |U − G| over the frames compared (output and bus), and the first frame it is at. */
export const largestDifference = (cell: Cell, u: Render, g: Render): { readonly value: number; readonly at: number; readonly where: 'out' | 'bus' } => {
  let value = 0
  let at = -1
  let where: 'out' | 'bus' = 'out'
  const excused = cell.excused ?? []
  const end = cell.total
  for (const [name, a, b] of [['out', u.out, g.out], ['bus', u.bus, g.bus]] as const) {
    for (let n = 0; n < end; n++) {
      if (excused.some(([from, to]) => n >= from && n < to)) continue
      const d = Math.abs((a[n] as number) - (b[n] as number))
      if (d > value || Number.isNaN(d)) {
        value = Number.isNaN(d) ? Number.POSITIVE_INFINITY : d
        at = n
        where = name
      }
    }
  }
  return { value, at, where }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The grid

/** The reader's kinds (step 4's check): an input, a sum, a binding, a route, a switch binding, a pair's input, a sink, a *Send*. */
export const READERS = ['input', 'sum', 'binding', 'route', 'switch', 'pair', 'sink', 'send'] as const
export type Reader = (typeof READERS)[number]

/** The uses of nesting `n` (0 to 2): `u`, `u/v`, `u/v/w`; the producer `p` is in the innermost. */
const chainOf = (n: number): string[] => ['u', 'u/v', 'u/v/w'].slice(0, n + 1)

/** The ids of the extra nodes a reader puts at `level` (`''`: the top). */
const at = (level: string, id: string): string => (level === '' ? id : `${level}/${id}`)

/**
 * A reader of the point `point` of kind `kind` at `level`, its output into the top's *Track out* `o`, and the nodes and wires it needs.
 * `source` is the sine's end at the top (*Track in*). The binding kinds read the point as a value: it is the sine times 4 (`p`'s gain), or a
 * constant 0.75 for the switch binding.
 */
const readerOf = (kind: Reader, level: string, point: string, source: string, out: string): { nodes: CellNode[]; wires: string[]; uses: Record<string, UseSettings> } => {
  const r = at(level, 'r')
  switch (kind) {
    case 'input':
      return { nodes: [{ id: r, type: 'gain', params: { gain: 0.8 } }], wires: [`${point}>${r}.in`, `${r}.out>${out}`], uses: {} }
    case 'sum': {
      const x = at(level, 'x')
      return { nodes: [{ id: r, type: 'gain', params: { gain: 1 } }, { id: x, type: 'gain', params: { gain: 0.3 } }], wires: [`${source}>${x}.in`, `${x}.out>${r}.in`, `${point}>${r}.in`, `${r}.out>${out}`], uses: {} }
    }
    case 'binding':
      return { nodes: [{ id: r, type: 'gain', params: { gain: 0.5 } }], wires: [`${source}>${r}.in`, `${point}>${r}.param:gain`, `${r}.out>${out}`], uses: {} }
    case 'route':
      return { nodes: [{ id: r, type: 'gain', params: { gain: 0.5 } }], wires: [`${source}>${r}.in`, `${point}>${r}.param:gain@0.5`, `${r}.out>${out}`], uses: {} }
    case 'switch':
      return { nodes: [{ id: r, type: 'gain', params: { gain: 0.8 } }], wires: [`${source}>${r}.in`, `${point}>${r}.param:active`, `${r}.out>${out}`], uses: {} }
    case 'pair': {
      // A use of its own (a gain at 0.5 inside), stored off and bypassed: it passes the point.
      const pv = at(level, 'pv')
      return { nodes: [{ id: `${pv}/vg`, type: 'gain', params: { gain: 0.5 } }], wires: [`${point}>${pv}/vg.in`, `${pv}/vg.out>${out}`], uses: { [pv]: { active: 0, whenInactive: 'bypass' } } }
    }
    case 'sink':
      return { nodes: [{ id: at(level, 'so'), type: 'trackOut' }], wires: [`${point}>${at(level, 'so')}.in`], uses: {} }
    case 'send':
      return { nodes: [{ id: at(level, 's'), type: 'send', params: { amount: 1 }, trackId: 'ret' }], wires: [`${point}>${at(level, 's')}.in`], uses: {} }
  }
}

/**
 * An insert graph: *Track in* → the uses (nesting `n`) → the producer `p` (a gain) inside the innermost, its output read by the top's
 * *Track out* and by a reader of `kind` placed in `readerLevel` (`''` for the top). The point is the sine times 4, or 0.75 for a switch
 * binding (a control at the top into `p`).
 */
export const fxGraphOf = (kind: Reader, n: number, readerLevel: string, producer: Producer = 'gain'): FlatGraph => {
  const chain = chainOf(n)
  const p = `${chain[n]}/p`
  const value = kind === 'switch'
  const nodes: CellNode[] = [{ id: 'in', type: 'trackIn' }, { id: 'o', type: 'trackOut' }]
  const wires: string[] = []
  if (producer === 'math') {
    // A math node (no switch of its own): the sine plus 0.
    nodes.push({ id: p, type: 'add', params: { a: 0, b: 0 } })
    wires.push(`in.out>${p}.a`)
  } else if (producer === 'control') nodes.push({ id: p, type: 'control', params: { value: 0.75 } })
  else {
    nodes.push({ id: p, type: 'gain', params: { gain: value ? 1 : 4 } })
    if (value) {
      nodes.push({ id: 'k', type: 'control', params: { value: 0.75 } })
      wires.push(`k.out>${p}.in`)
    } else wires.push(`in.out>${p}.in`)
  }
  wires.push(`${p}.out>o.in`)
  const reader = readerOf(kind, readerLevel, `${p}.out`, 'in.out', 'o.in')
  return { nodes: [...nodes, ...reader.nodes], wires: [...wires, ...reader.wires], uses: reader.uses }
}

/** What writes the point: a gain (the grid's), a math node or a control (no switch of their own: membership stops them). */
export type Producer = 'gain' | 'math' | 'control'

/** Off at block 8, on at block 20 (each the block starting at or after that 128-frame time), 32 blocks of 128 frames. */
const restSchedule = (use: string, frames: number): { total: number; events: CellEvent[] } => {
  const edge = (time: number): number => Math.ceil((time * BLOCK) / frames) * frames
  return { total: 32 * BLOCK, events: [{ kind: 'switch', frame: edge(8), use, value: 0 }, { kind: 'switch', frame: edge(20), use, value: 1 }] }
}

/** The block lengths a family runs at: 128 and 37 for every cell, 1 for a subsample. */
const sizes = (withOne: boolean): number[] => (withOne ? [128, 37, 1] : [128, 37])

/**
 * A read at the block's end, the Design's stated limit: the switch of a node inside the switched use bound to the use's own point is read
 * at each block's end (`scanSwitches`), where the buffer holds the boundary's faded frames, not the producer's (no swap covers that read).
 * So the inner node can switch up to the use's fade early going off and late coming on: its last read of the faded point lands at the end
 * of the block holding the fade's last frame, at most `frames` after the fade (FADE) ends, and it then takes its own fade (FADE) from the
 * next block's edge. Each edge's excused window is therefore [the fade's start, + FADE + frames + FADE); outside it U is G within 1e-6.
 */
const blockEndWindow = (frames: number): number => FADE + frames + FADE

/** A cell of the grid as the stated limit holds it (a switch binding inside the switched use): no cut, and G outside each edge's window. */
const asBlockEndLimit = (cell: Cell): Cell => ({
  ...cell,
  family: 'limit',
  name: `a read at the block's end: ${cell.name}`,
  excused: cell.events.flatMap((event): Array<[number, number]> => {
    if (event.kind !== 'switch') return []
    const start = fadeStart(cell.frames, event.frame)
    return [[start, start + blockEndWindow(cell.frames)]]
  }),
  limit: true,
})

/** Whether a grid cell's reader is a switch binding inside the switched use, reading the use's own point at the block's end. */
const readsAtBlockEnd = (kind: Reader, side: 'outside' | 'inside'): boolean => kind === 'switch' && side === 'inside'

/** Family A: the reader's kind × inside or outside × nesting 0 to 2 × the use switched (each level in turn) × blocks, in one insert graph. */
export const readerCells = (): Cell[] => readerGrid().grid

/** Every cell of family A, those whose reader reads at the block's end apart (`blockEnd`: the stated-limit family's). */
const readerGrid = (): { grid: Cell[]; blockEnd: Cell[] } => {
  const cells: Cell[] = []
  const blockEnd: Cell[] = []
  for (const kind of READERS) {
    for (const side of ['outside', 'inside'] as const) {
      for (let n = 0; n <= 2; n++) {
        const chain = chainOf(n)
        for (let k = 0; k <= n; k++) {
          const switched = chain[k] as string
          // Outside: at the top or in any use around the switched one; inside: in the switched use or any use inside it (a reader there reads
          // the point through the uses between it and the producer, and leaves through the switched use's boundary).
          const levels = side === 'outside' ? ['', ...chain.slice(0, k)] : chain.slice(k)
          for (const readerLevel of levels) {
            const flat = fxGraphOf(kind, n, readerLevel)
            for (const frames of sizes(n === 0)) {
              const schedule = restSchedule(switched, frames)
              const cell: Cell = {
                family: 'reader',
                name: `${kind}, ${side} (in ${readerLevel === '' ? 'the top' : readerLevel}), nesting ${n}, ${switched} switched, blocks of ${frames}`,
                graph: 'fx',
                flat,
                frames,
                ...schedule,
              }
              if (readsAtBlockEnd(kind, side)) blockEnd.push(asBlockEndLimit(cell))
              else cells.push(cell)
            }
          }
        }
      }
    }
  }
  return { grid: cells, blockEnd }
}

/** The control family: the same readers of a plain node switched by its own `active` (U's switch is the node's): the oracle holds there. */
export const controlCells = (): Cell[] => {
  const cells: Cell[] = []
  for (const kind of READERS.filter((reader) => reader !== 'pair')) {
    for (const frames of [128, 37]) {
      const flat = fxGraphOf(kind, 0, '')
      // U: the producer alone in its use is switched by its own switch instead (the use stays on), which G's gains must match the same way.
      const schedule = restSchedule('u', frames)
      const events = schedule.events.map((event): CellEvent => (event.kind === 'switch' ? { ...event, node: 'u/p' } : event))
      cells.push({ family: 'control', name: `${kind}, the producer's own switch, blocks of ${frames}`, graph: 'fx', flat, frames, total: schedule.total, events })
    }
  }
  // A `whenInactive` install on the producer's own switch at each quarter of its fade, leaving and entering (committed in step 3), against
  // the same gains: the leftover's gain in series with the crossfade's other half.
  for (const frames of [128, 37]) {
    const edge = (time: number): number => Math.ceil((time * BLOCK) / frames) * frames
    for (const direction of ['leaving', 'entering'] as const) {
      for (let quarter = 0; quarter < 4; quarter++) {
        for (const whenInactive of [undefined, 'bypass'] as const) {
          const base = fxGraphOf('input', 0, '')
          const flat: FlatGraph = {
            ...base,
            nodes: base.nodes.map((node) => (node.id === 'u/p' && whenInactive !== undefined ? { ...node, whenInactive } : node)),
            uses: whenInactive === undefined ? {} : { u: { whenInactive } },
          }
          const switchAt = direction === 'leaving' ? edge(8) : edge(16)
          const lands = fadeStart(frames, switchAt) + (quarter * FADE) / 4
          const switches: CellEvent[] = [{ kind: 'switch', frame: edge(8), use: 'u', node: 'u/p', value: 0 }, ...(direction === 'entering' ? [{ kind: 'switch' as const, frame: switchAt, use: 'u', node: 'u/p', value: 1 }] : [])]
          cells.push({
            family: 'control',
            name: `whenInactive ${whenInactive ?? 'off'} → ${whenInactive === 'bypass' ? 'off' : 'bypass'} on the producer's own switch, ${direction}, quarter ${quarter}, blocks of ${frames}`,
            graph: 'fx',
            flat,
            frames,
            total: edge(28),
            events: [...switches, { kind: 'whenInactive', frame: lands, use: 'u', node: 'u/p', to: whenInactive === 'bypass' ? undefined : 'bypass' }],
          })
        }
      }
    }
  }
  return cells
}

/**
 * Family B: a reader in a later stage, outside the use. An instrument: a voice use read by a shared delay (mix 0.5, feedback 0) across the
 * voice sum; a global use (a constant from a control outside) read by a voice gain.
 */
export const stageCells = (): Cell[] => {
  const cells: Cell[] = []
  const voice = (kind: 'input' | 'sum' | 'binding' | 'route', n: number): FlatGraph => {
    const chain = chainOf(n)
    const p = `${chain[n]}/p`
    const nodes: CellNode[] = [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'pre', type: 'gain', params: { gain: 0.1 } },
      { id: p, type: 'gain', params: { gain: kind === 'binding' || kind === 'route' ? 4 : 1 } },
      { id: 'd', type: 'delay', params: { time: 0.01, mix: 0.5, feedback: 0 } },
      { id: 'o', type: 'output' },
    ]
    const wires = ['note.pitch>osc.param:pitch', 'osc.out>pre.in', `pre.out>${p}.in`, 'd.out>o.in']
    if (kind === 'input') wires.push(`${p}.out>d.in`)
    if (kind === 'sum') {
      nodes.push({ id: 'x', type: 'gain', params: { gain: 0.3 } })
      wires.push('pre.out>x.in', 'x.out>d.in', `${p}.out>d.in`)
    }
    if (kind === 'binding') wires.push('pre.out>d.in', `${p}.out>d.param:mix`)
    if (kind === 'route') wires.push('pre.out>d.in', `${p}.out>d.param:mix@0.5`)
    return { nodes, wires, uses: {} }
  }
  /** The global point: a gain inside the use on a control outside it, or (`inner`) a control inside the use, which has no switch. */
  const global = (kind: 'input' | 'sum' | 'binding' | 'route' | 'switch', n: number, inner: boolean): FlatGraph => {
    const chain = chainOf(n)
    const p = `${chain[n]}/p`
    const nodes: CellNode[] = [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      { id: 'pre', type: 'gain', params: { gain: 0.1 } },
      ...(inner ? [{ id: p, type: 'control', params: { value: 0.75 } }] : [{ id: 'k', type: 'control', params: { value: 0.75 } }, { id: p, type: 'gain', params: { gain: 1 } }]),
      { id: 'r', type: 'gain', params: { gain: kind === 'input' || kind === 'sum' ? 1 : 0.5 } },
      { id: 'o', type: 'output' },
    ]
    const wires = ['note.pitch>osc.param:pitch', 'osc.out>pre.in', ...(inner ? [] : [`k.out>${p}.in`]), 'r.out>o.in']
    if (kind === 'input') wires.push(`${p}.out>r.in`)
    if (kind === 'sum') wires.push(`${p}.out>r.in`, 'pre.out>r.in')
    if (kind === 'binding') wires.push('pre.out>r.in', `${p}.out>r.param:gain`)
    if (kind === 'route') wires.push('pre.out>r.in', `${p}.out>r.param:gain@0.5`)
    if (kind === 'switch') wires.push('pre.out>r.in', `${p}.out>r.param:active`)
    return { nodes, wires, uses: {} }
  }
  for (let n = 0; n <= 1; n++) {
    for (let k = 0; k <= n; k++) {
      const switched = chainOf(n)[k] as string
      for (const frames of sizes(n === 0)) {
        for (const kind of ['input', 'sum', 'binding', 'route'] as const) {
          cells.push({ family: 'stage', name: `voice use → shared ${kind}, nesting ${n}, ${switched} switched, blocks of ${frames}`, graph: 'instrument', flat: voice(kind, n), frames, ...restSchedule(switched, frames) })
        }
        for (const kind of ['input', 'sum', 'binding', 'route', 'switch'] as const) {
          for (const inner of [false, true]) {
            // The control moves while the use is off (0.75 to 0.3), so a binding's hold is heard: it holds 0.75, then blends to 0.3.
            const schedule = restSchedule(switched, frames)
            const control = inner ? `${chainOf(n)[n]}/p` : 'k'
            const events: CellEvent[] = [...schedule.events, { kind: 'set', frame: Math.ceil((14 * BLOCK) / frames) * frames, node: control, param: 'value', value: 0.3 }]
            cells.push({ family: 'stage', name: `global use → voice ${kind}, ${inner ? 'a control inside the use' : 'a gain inside on a control outside'}, nesting ${n}, ${switched} switched, blocks of ${frames}`, graph: 'instrument', flat: global(kind, n, inner), frames, total: schedule.total, events })
          }
        }
      }
    }
  }
  return cells
}

/**
 * Family C: bypass, where it can be built exactly (stateless inside): the use's pair crossfades to its input over the use's fade. Readers
 * outside (an input, a sum, a *Send*), nesting 0 and 1 (each level in turn); the two-ports cases.
 */
export const bypassCells = (): Cell[] => {
  const cells: Cell[] = []
  for (const kind of ['input', 'sum', 'send'] as const) {
    for (let n = 0; n <= 1; n++) {
      for (let k = 0; k <= n; k++) {
        const switched = chainOf(n)[k] as string
        const base = fxGraphOf(kind, n, levelOf(switched))
        const flat: FlatGraph = { ...base, uses: { ...base.uses, [switched]: { ...(base.uses[switched] ?? {}), whenInactive: 'bypass' } } }
        for (const frames of sizes(n === 0)) {
          cells.push({ family: 'bypass', name: `${kind}, nesting ${n}, ${switched} bypassed, blocks of ${frames}`, graph: 'fx', flat, frames, ...restSchedule(switched, frames) })
        }
      }
    }
  }
  // Two ports, a node of its own behind each: `out` paired, `tap` unpaired (silent while bypassed).
  const own: FlatGraph = {
    nodes: [{ id: 'in', type: 'trackIn' }, { id: 'o', type: 'trackOut' }, { id: 'u/p', type: 'gain', params: { gain: 0.5 } }, { id: 'u/a', type: 'gain', params: { gain: 1 } }, { id: 'u/b', type: 'gain', params: { gain: 0.8 } }, { id: 'r', type: 'gain', params: { gain: 1 } }],
    wires: ['in.out>u/p.in', 'u/p.out>u/a.in', 'u/p.out>u/b.in', 'u/a.out>o.in', 'u/b.out>r.in', 'r.out>o.in'],
    uses: { u: { whenInactive: 'bypass', bypass: [['u/p.in', 'u/a.out']] } },
  }
  // Two ports on one inner output: `out` paired, `tap` not (no pair is given: ADR-0008 rule 14), and both paired with the same input.
  const shared: FlatGraph = {
    nodes: [{ id: 'in', type: 'trackIn' }, { id: 'o', type: 'trackOut' }, { id: 'u/p', type: 'gain', params: { gain: 0.5 } }, { id: 'r', type: 'gain', params: { gain: 0.8 } }],
    wires: ['in.out>u/p.in', 'u/p.out>o.in', 'u/p.out>r.in', 'r.out>o.in'],
    uses: { u: { whenInactive: 'bypass' } },
  }
  const twoPorts = (pairs: ModuleBypassPair[]): Nested => ({
    patch: {
      nodes: [plainNode({ id: 'in', type: 'trackIn' }, 'in'), plainNode({ id: 'o', type: 'trackOut' }, 'o'), plainNode({ id: 'r', type: 'gain', params: { gain: 0.8 } }, 'r'), { id: 'u', type: 'module', moduleId: 'two', x: 0, y: 0, params: {}, whenInactive: 'bypass' }],
      connections: [
        { id: 'a', from: { node: 'in', port: 'out' }, to: { node: 'u', port: 'in' } },
        { id: 'b', from: { node: 'u', port: 'out' }, to: { node: 'o', port: 'in' } },
        { id: 'c', from: { node: 'u', port: 'tap' }, to: { node: 'r', port: 'in' } },
        { id: 'd', from: { node: 'r', port: 'out' }, to: { node: 'o', port: 'in' } },
      ],
    },
    modules: [
      {
        id: 'two',
        name: 'two',
        patch: { nodes: [plainNode({ id: 'p', type: 'gain', params: { gain: 0.5 } }, 'p')], connections: [] },
        inputs: [{ id: 'in', label: 'in', inner: { node: 'p', port: 'in' } }],
        outputs: [{ id: 'out', label: 'out', inner: { node: 'p', port: 'out' } }, { id: 'tap', label: 'tap', inner: { node: 'p', port: 'out' } }],
        knobs: [],
        bypass: pairs,
      },
    ],
  })
  for (const frames of sizes(true)) {
    cells.push({ family: 'bypass', name: `two ports, a node behind each, the unpaired one silent, blocks of ${frames}`, graph: 'fx', flat: own, frames, ...restSchedule('u', frames) })
    cells.push({ family: 'bypass', name: `two ports on one inner output, one paired (no pair given: off), blocks of ${frames}`, graph: 'fx', flat: shared, nested: twoPorts([{ input: 'in', output: 'out' }]), frames, ...restSchedule('u', frames) })
    cells.push({ family: 'bypass', name: `two ports on one inner output, both paired with the input, blocks of ${frames}`, graph: 'fx', flat: shared, nested: twoPorts([{ input: 'in', output: 'out' }, { input: 'in', output: 'tap' }]), frames, ...restSchedule('u', frames) })
  }
  return cells
}

/**
 * Family D: a structural install landing at each quarter of the use's fade, leaving (switched off) and entering (switched on): a wire added
 * elsewhere (a gain `z` given an input, ducked and swapped as the engine does), and a change of the use's `whenInactive` (off to bypass and
 * back). Nesting 0, an input reader outside, and a sink and a *Send* inside for the `whenInactive` install.
 */
export const installCells = (): Cell[] => {
  const cells: Cell[] = []
  const graphOf = (reader: 'input' | 'sink' | 'send', whenInactive: 'bypass' | undefined): FlatGraph => {
    const base = fxGraphOf(reader, 0, reader === 'input' ? '' : 'u')
    return {
      nodes: [...base.nodes, { id: 'z', type: 'gain', params: { gain: 0.5 } }],
      wires: [...base.wires, 'z.out>o.in'],
      uses: { u: whenInactive === undefined ? {} : { whenInactive } },
    }
  }
  for (const frames of [128, 37]) {
    const edge = (time: number): number => Math.ceil((time * BLOCK) / frames) * frames
    for (const direction of ['leaving', 'entering'] as const) {
      for (let quarter = 0; quarter < 4; quarter++) {
        const off = edge(8)
        const switchAt = direction === 'leaving' ? off : edge(16)
        const lands = fadeStart(frames, switchAt) + (quarter * FADE) / 4
        const switches: CellEvent[] = direction === 'leaving' ? [{ kind: 'switch', frame: off, use: 'u', value: 0 }] : [{ kind: 'switch', frame: off, use: 'u', value: 0 }, { kind: 'switch', frame: switchAt, use: 'u', value: 1 }]
        const total = edge(28)
        for (const whenInactive of [undefined, 'bypass'] as const) {
          const label = `${direction}, quarter ${quarter}, ${whenInactive ?? 'off'}, blocks of ${frames}`
          cells.push({
            family: 'install',
            name: `a wire added elsewhere, ${label}`,
            graph: 'fx',
            flat: graphOf('input', whenInactive),
            frames,
            total,
            events: [...switches, { kind: 'install', frame: lands, down: switchAt - 2 * BLOCK, wire: 'in.out>z.in' }],
          })
          for (const reader of ['input', 'sink', 'send'] as const) {
            if (reader !== 'input' && frames !== 128) continue
            cells.push({
              family: 'install',
              name: `whenInactive ${whenInactive ?? 'off'} → ${whenInactive === 'bypass' ? 'off' : 'bypass'}, ${reader}${reader === 'input' ? ' outside' : ' inside'}, ${label}`,
              graph: 'fx',
              flat: graphOf(reader, whenInactive),
              frames,
              total,
              events: [...switches, { kind: 'whenInactive', frame: lands, use: 'u', to: whenInactive === 'bypass' ? undefined : 'bypass' }],
            })
          }
        }
      }
    }
  }
  return cells
}

/**
 * Family A2: what leaves the graph from inside uses (step 4's check: a *Send* and a sink inside a use, and inside a nested one, fade and stop
 * with it). A sink (*Track out*) or a *Send* in each use of a chain of 0 to 2, any use around it switched, its input a node of its own
 * there (a gain reading the point: a buffer nothing else reads) or a node outside every use; the uses with their default pair or declared
 * without pairs. And a *Send* switched by its own `active` against a gain before it (ADR-0008 rule 4; step 2's check, built in step 4).
 */
export const exitCells = (): Cell[] => {
  const cells: Cell[] = []
  const seen = new Set<string>()
  for (const kind of ['sink', 'send'] as const) {
    for (let n = 0; n <= 2; n++) {
      const chain = chainOf(n)
      for (let j = 0; j <= n; j++) {
        const level = chain[j] as string
        // The node the exit reads: a gain `t` at the top or in any use from the outermost to the exit's own, reading the point.
        for (const feedLevel of ['', ...chain.slice(0, j + 1)]) {
          for (let k = 0; k <= j; k++) {
            const switched = chain[k] as string
            for (const heardToo of [false, true]) {
              for (const paired of [true, false]) {
                const p = `${chain[n]}/p`
                const t = at(feedLevel, 't')
                const exit = kind === 'sink' ? { id: `${level}/so`, type: 'trackOut' } : { id: `${level}/s`, type: 'send', params: { amount: 1 }, trackId: 'ret' }
                const flat: FlatGraph = {
                  nodes: [{ id: 'in', type: 'trackIn' }, { id: 'o', type: 'trackOut' }, { id: p, type: 'gain', params: { gain: 4 } }, { id: t, type: 'gain', params: { gain: 0.5 } }, exit],
                  wires: [`in.out>${p}.in`, `${p}.out>o.in`, `${p}.out>${t}.in`, `${t}.out>${exit.id}.in`, ...(heardToo ? [`${t}.out>o.in`] : [])],
                  uses: paired ? {} : Object.fromEntries(chain.map((use) => [use, { bypass: [] }])),
                }
                const key = JSON.stringify([flat, switched])
                if (seen.has(key)) continue
                seen.add(key)
                for (const frames of [128, 37]) {
                  cells.push({
                    family: 'exit',
                    name: `${kind} in ${level} reading a gain in ${feedLevel === '' ? 'the top' : feedLevel}${heardToo ? ' (also heard outside)' : ''}, nesting ${n}, ${switched} switched, ${paired ? 'paired' : 'unpaired'} uses, blocks of ${frames}`,
                    graph: 'fx',
                    flat,
                    frames,
                    ...restSchedule(switched, frames),
                  })
                }
              }
            }
          }
        }
      }
    }
  }
  // The same sinks in an instrument's voices: an *Output* inside the uses, the mix reading the voice sum after the stage.
  for (let n = 0; n <= 2; n++) {
    const chain = chainOf(n)
    for (let j = 0; j <= n; j++) {
      const level = chain[j] as string
      for (const feedLevel of ['', ...chain.slice(0, j + 1)]) {
        for (let k = 0; k <= j; k++) {
          const switched = chain[k] as string
          for (const heardToo of [false, true]) {
            for (const paired of [true, false]) {
              const p = `${chain[n]}/p`
              const t = at(feedLevel, 't')
              const flat: FlatGraph = {
                nodes: [
                  { id: 'note', type: 'note' },
                  { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
                  { id: 'pre', type: 'gain', params: { gain: 0.1 } },
                  { id: 'o', type: 'output' },
                  { id: p, type: 'gain', params: { gain: 1 } },
                  { id: t, type: 'gain', params: { gain: 0.5 } },
                  { id: `${level}/so`, type: 'output' },
                ],
                wires: ['note.pitch>osc.param:pitch', 'osc.out>pre.in', `pre.out>${p}.in`, `${p}.out>o.in`, `${p}.out>${t}.in`, `${t}.out>${level}/so.in`, ...(heardToo ? [`${t}.out>o.in`] : [])],
                uses: paired ? {} : Object.fromEntries(chain.map((use) => [use, { bypass: [] }])),
              }
              const key = JSON.stringify([flat, switched])
              if (seen.has(key)) continue
              seen.add(key)
              for (const frames of [128, 37]) {
                cells.push({
                  family: 'exit',
                  name: `an instrument's Output in ${level} reading a gain in ${feedLevel === '' ? 'the top' : feedLevel}${heardToo ? ' (also heard outside)' : ''}, nesting ${n}, ${switched} switched, ${paired ? 'paired' : 'unpaired'} uses, blocks of ${frames}`,
                  graph: 'instrument',
                  flat,
                  frames,
                  ...restSchedule(switched, frames),
                })
              }
            }
          }
        }
      }
    }
  }
  // A *Send* switched by its own `active` (U: the node's switch; G: a gain before it, the *Send* never switched).
  for (const frames of [128, 37]) {
    const flat: FlatGraph = {
      nodes: [{ id: 'in', type: 'trackIn' }, { id: 'o', type: 'trackOut' }, { id: 'a', type: 'gain', params: { gain: 1 } }, { id: 'u/s', type: 'send', params: { amount: 1 }, trackId: 'ret' }],
      wires: ['in.out>a.in', 'a.out>o.in', 'a.out>u/s.in'],
      uses: {},
    }
    const schedule = restSchedule('u', frames)
    const events = schedule.events.map((event): CellEvent => (event.kind === 'switch' ? { ...event, node: 'u/s' } : event))
    cells.push({ family: 'exit', name: `a Send switched by its own active, blocks of ${frames}`, graph: 'fx', flat, frames, total: schedule.total, events })
  }
  return cells
}

/** Family A3: a point written by a node with no switch of its own (a math node, a control), read outside or inside, nesting 0 and 1. */
export const switchlessCells = (): Cell[] => switchlessGrid().grid

/** Every cell of family A3, those whose reader reads at the block's end apart (the stated-limit family's). */
const switchlessGrid = (): { grid: Cell[]; blockEnd: Cell[] } => {
  const cells: Cell[] = []
  const blockEnd: Cell[] = []
  const kinds: Record<'math' | 'control', readonly Reader[]> = { math: ['input', 'sum', 'binding', 'route', 'sink', 'send'], control: ['input', 'binding', 'switch'] }
  for (const producer of ['math', 'control'] as const) {
    for (const kind of kinds[producer]) {
      for (let n = 0; n <= 1; n++) {
        const chain = chainOf(n)
        for (let k = 0; k <= n; k++) {
          const switched = chain[k] as string
          for (const side of ['outside', 'inside'] as const) {
            const readerLevel = side === 'outside' ? levelOf(switched) : switched
            for (const frames of [128, 37]) {
              const schedule = restSchedule(switched, frames)
              const cell: Cell = {
                family: 'switchless',
                name: `${producer} producer, ${kind}, ${side}, nesting ${n}, ${switched} switched, blocks of ${frames}`,
                graph: 'fx',
                flat: fxGraphOf(kind, n, readerLevel, producer),
                frames,
                ...schedule,
              }
              if (readsAtBlockEnd(kind, side)) blockEnd.push(asBlockEndLimit(cell))
              else cells.push(cell)
            }
          }
        }
      }
    }
  }
  return { grid: cells, blockEnd }
}

/**
 * Family E, the Design's two stated limits (held to no cut and to G outside the fade, not to 1e-6 through it):
 *
 * * a member of the use in a later stage that reads the point (a shared delay at mix 0 inside a voice use, reading the voice gain the use
 *   exposes): the voice sum carries one signal, the faded one, so the member passes the fade twice, for the fade's length; the delay keeps
 *   its input in its state, so the use takes two fades (inputs, then outputs);
 * * a read at the block's end: the switch binding of a node inside the use reading the point (a constant 1 inside, its sine path heard), and
 *   every cell of the reader and switchless grids whose reader is a switch binding inside the switched use (`blockEndWindow`).
 */
export const limitCells = (): Cell[] => {
  const cells: Cell[] = []
  const member: FlatGraph = {
    nodes: [
      { id: 'note', type: 'note' },
      { id: 'osc', type: 'oscillator', params: { waveform: 0 } },
      // The point and the member's dry copy of it add up to the 110 Hz sine at −20 dBFS.
      { id: 'pre', type: 'gain', params: { gain: 0.05 } },
      { id: 'u/p', type: 'gain', params: { gain: 1 } },
      { id: 'u/d', type: 'delay', params: { time: 0.01, mix: 0, feedback: 0 } },
      { id: 'o', type: 'output' },
    ],
    wires: ['note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>u/p.in', 'u/p.out>o.in', 'u/p.out>u/d.in', 'u/d.out>o.in'],
    uses: {},
  }
  const blockEnd: FlatGraph = {
    nodes: [
      { id: 'in', type: 'trackIn' },
      { id: 'o', type: 'trackOut' },
      { id: 'k', type: 'control', params: { value: 1 } },
      { id: 'q', type: 'gain', params: { gain: 0 } },
      { id: 'u/p', type: 'gain', params: { gain: 1 } },
      { id: 'u/x', type: 'gain', params: { gain: 1 } },
    ],
    // The point (u/p, a constant 1) is read outside by `q` (silent in the output), and inside by x's switch; x's sine is what is heard.
    wires: ['k.out>u/p.in', 'u/p.out>q.in', 'q.out>o.in', 'in.out>u/x.in', 'u/p.out>u/x.param:active', 'u/x.out>o.in'],
    uses: {},
  }
  for (const frames of [128, 37]) {
    const schedule = restSchedule('u', frames)
    const [off, on] = schedule.events.map((event) => fadeStart(frames, event.frame))
    // Two fades for the member (the delay fades its inputs too), the block the faded read lands in, and the reader's own fade.
    const window = 2 * FADE + frames + FADE
    cells.push({ family: 'limit', name: `a member in a later stage reading the point, blocks of ${frames}`, graph: 'instrument', flat: member, frames, ...schedule, excused: [[off as number, (off as number) + window], [on as number, (on as number) + window]], limit: true })
    const read = blockEndWindow(frames)
    cells.push({ family: 'limit', name: `a switch binding inside reading the point at the block's end, blocks of ${frames}`, graph: 'fx', flat: blockEnd, frames, ...schedule, excused: [[off as number, (off as number) + read], [on as number, (on as number) + read]], limit: true })
  }
  return [...cells, ...readerGrid().blockEnd, ...switchlessGrid().blockEnd]
}

/** `flattenPatch` of a cell's project form, as `flatShape` gives it: must be the cell's flat graph (the fixtures' own check). */
export const flattenedShape = (cell: Cell): ReturnType<typeof flatShape> => {
  const nested = cell.nested ?? nest(cell.flat)
  return flatShape(flattenPatch(nested.patch, nested.modules))
}
