import { type DownmixMatrix, layoutOf, downmixMatrix, paramOfPort, paramPortId, ACTIVE_PARAM, requireNodeDefinition } from '../dsp'
import { type Patch, type PatchConnection, type PortRef, type UseScope } from '../patch'
import type { PlanNode, PlanPoint, PlanScope, PlanScopePair, PlanSinkInput, PlanStage, PlanSum } from './plan'
import type { BufferTable, PlanBuffer } from './pool'
import { bufferKey } from './stages'

/*
 * Module uses in a plan (ADR-0008 rules 12 to 18, I4b decision 4, "Module uses as scopes"): each stage gets, beside its nodes, a part of
 * every use with nodes in it (`PlanScope`): the use's switch, its members, its boundary points and its bypass pairs' parts. A point is a
 * buffer the flat patch's plan has already, which the use's switch treats after its producer's turn as a node's switch treats the node's
 * own output, so the plan's nodes, buffers and order are the flat patch's; what a use adds (a pair's sum of several sources, a sink's
 * input of its own) comes after every other buffer, and no use of the shipped content adds any.
 */

/** Whether `id` is inside the use `scope` (its id and a `/` start it). */
const inside = (id: string, scope: string): boolean => id.startsWith(`${scope}/`)

/** The depth of a use's flat id (`outer/use` is 2): an inner use is deeper than the one around it. */
const depthOf = (id: string): number => id.split('/').length

/**
 * The patch a plan is ordered by (`planStages`, `topologicalOrder`): with a use's socket wires as wires from their sources to every node
 * inside the use, so the source runs (and is read) before them, and its stage is theirs as a binding's is; with no socket wire the patch
 * itself. A bypass pair adds nothing: its inner path puts its sources before the node writing its output, in its stage or an earlier one,
 * so with every use active the plan's stages, nodes, buffers and order are the flat patch's, whatever a use's `whenInactive`.
 */
export const scopeOrderPatch = (patch: Patch, scopes: readonly UseScope[]): Patch => {
  const port = paramPortId(ACTIVE_PARAM)
  const extra: PatchConnection[] = []
  for (const scope of scopes) {
    if (scope.sockets.length === 0) continue
    for (const node of patch.nodes) {
      if (!inside(node.id, scope.id)) continue
      for (const wire of scope.sockets) extra.push({ id: `${wire.id}\u0000${node.id}`, from: wire.from, to: { node: node.id, port } })
    }
  }
  return extra.length === 0 ? patch : { nodes: patch.nodes, connections: [...patch.connections, ...extra] }
}

/** A socket wire's source as `stage` reads it: one of its outputs, a global one, or (the shared stage) a `newest` target. */
const sourceOf = (wire: PatchConnection, outputs: ReadonlyMap<string, number>, sockets?: ReadonlyMap<string, number>): number | undefined => {
  const key = bufferKey(wire.from.node, wire.from.port)
  return sockets?.get(key) ?? outputs.get(key)
}

/**
 * What the engine reads for the nodes of `stage` beyond their own wires: the sources of the switches of the uses around each (its scopes'
 * socket wires), so a compare node that only switches a use is heard while a node inside it is (`markHeard`).
 */
export const scopeReads = (stage: PlanStage, scopes: readonly UseScope[], outputs: ReadonlyMap<string, number>, sockets?: ReadonlyMap<string, number>): Map<PlanNode, number[]> => {
  const extra = new Map<PlanNode, number[]>()
  for (const scope of scopes) {
    if (scope.sockets.length === 0) continue
    const buffers = scope.sockets.flatMap((wire) => {
      const source = sourceOf(wire, outputs, sockets)
      return source === undefined ? [] : [source]
    })
    if (buffers.length === 0) continue
    for (const node of stage.nodes) if (inside(node.id, scope.id)) extra.set(node, [...(extra.get(node) ?? []), ...buffers])
  }
  return extra
}

/** A node's latency (ADR-0005 `latencySamples`): its instances' longest. */
const latencyOf = (node: PlanNode): number => {
  const declare = requireNodeDefinition(node.type).latencySamples
  if (declare === undefined) return 0
  let longest = 0
  for (const setup of node.setups) longest = Math.max(longest, Math.round(declare(setup)))
  return longest
}

/**
 * A node that keeps its input in its state (a declared tail or gap, or a latency: what it holds of its input comes out later) with an
 * audio input wired: inside a use it fades its inputs, unheard, when the use switches (ADR-0008 rules 3 and 4).
 */
const keepsItsInput = (node: PlanNode): boolean => {
  const definition = requireNodeDefinition(node.type)
  if (definition.tailSeconds === undefined && definition.gapSeconds === undefined && latencyOf(node) <= 0) return false
  return node.inputs.some((buffer, p) => buffer >= 0 && definition.inputs[p]?.carries === 'audio')
}

/** How a sum takes a source of `from` channels into a target of `to` (as `compileStage`'s `downmixOf`). */
const downmixOf = (from: number, to: number): DownmixMatrix | null => (from === to || from === 1 ? null : downmixMatrix(layoutOf(from), layoutOf(to)))

/** Whether `node` reads `buffer`: at an input, through a sum, a table's binding or route, or its switch's binding. */
const readsBuffer = (node: PlanNode, buffer: number): boolean =>
  node.inputs.includes(buffer) ||
  node.sums.some((sum) => sum.sources.includes(buffer)) ||
  node.tables.some((table) => table.bindings.includes(buffer) || table.routes.some((route) => route.source === buffer)) ||
  (node.switch?.bindings.includes(buffer) ?? false)

/** A stage of the plan as the uses are compiled into it. */
export interface ScopeStage {
  readonly stage: PlanStage
  /** Its buffers by `bufferKey`, as its nodes read them: its own, the global stage's, and in the shared stage a `sum` boundary's target. */
  readonly outputs: ReadonlyMap<string, number>
  readonly region: 'graph' | 'voice'
  /** The shared stage's `newest` targets, by the voice output's key: a socket wire's source read there. */
  readonly sockets?: ReadonlyMap<string, number>
}

/** A pair's part in one stage (`compileScopes`): the buffers it passes as its stage reads them, the buffer it passes into, its latency. */
interface PairPart {
  readonly stage: number
  /** What the part is, across installs (`PlanScopePair.key`): the declared pair's ports and what it passes, by `bufferKey`. */
  readonly key: string
  readonly sources: readonly number[]
  readonly target: number
  /** `target` is the buffer the pair's inner path crosses stages on, not its output's. */
  readonly crossing: boolean
  readonly latency: number
}

/** A use's pairs laid out over the stages (`layoutPairs`): each one's parts by its output port, and the output ports refused. */
interface ScopePairs {
  readonly parts: ReadonlyMap<string, readonly PairPart[]>
  readonly refused: readonly string[]
}

/** Where a node of the plan is: its stage's index in `ScopeStage`s, and its index there. */
type Where = ReadonlyMap<string, readonly [number, number]>

/** The buffer `ref` writes in the plan (its node's output at that port), or -1. */
const outputBuffer = (stages: readonly ScopeStage[], where: Where, ref: PortRef): number => {
  const at = where.get(ref.node)
  if (at === undefined) return -1
  const node = (stages[at[0]] as ScopeStage).stage.nodes[at[1]] as PlanNode
  const port = requireNodeDefinition(node.type).outputs.findIndex((candidate) => candidate.id === ref.port)
  return port < 0 ? -1 : (node.outputs[port] as number)
}

/**
 * Each pair of `scope` laid out over the plan's stages (ADR-0008 rules 14, 16 and 17). The pair's inner path: the members on a signal wire
 * path (into an input, never a parameter socket) from the input's inner end to the node writing the output. In one stage, one part there,
 * reading the input's outer sources as that stage has them. Across stages (a voice filter into a shared delay), a part per stage the path
 * is in: the first passes the input into the buffer the path crosses on into the next stage (the first such in the plan's order, of a
 * node on the path read by a node on the path), the boundary the flat plan has there carries it over (a voice output into the shared stage
 * by its `sum`), and each next part passes what it is given on, to the output in the last. Each part delays by its share of the pair's
 * latency: the longest inner path to the buffer it passes into, less what the parts before it delayed. A crossing buffer that is also an
 * output of the use with another pairing (unpaired, or paired with another input) cannot carry the pair (rule 14's second rule, met here
 * because a module's stages depend on the graph it is used in): the pair is refused in this graph. A pair whose input's outer sources the
 * output's stage cannot read, with no inner path (which `bypassPairs` gives no pair for), is left out.
 */
const layoutPairs = (scope: UseScope, patch: Patch, stages: readonly ScopeStage[], where: Where): ScopePairs => {
  const parts = new Map<string, PairPart[]>()
  const refused: string[] = []
  const nodeOf = (id: string): PlanNode | undefined => {
    const at = where.get(id)
    return at === undefined ? undefined : ((stages[at[0]] as ScopeStage).stage.nodes[at[1]] as PlanNode)
  }
  const stageOf = (id: string): number => (where.get(id) as readonly [number, number])[0]
  // The use's signal wires: between members, into an input.
  const wires = patch.connections.filter((wire) => inside(wire.from.node, scope.id) && inside(wire.to.node, scope.id) && paramOfPort(wire.to.port) === undefined && where.has(wire.from.node) && where.has(wire.to.node))
  // The plan's order over every stage (global, voice, shared: a wire goes from an earlier node to a later one).
  const order = new Map<string, number>()
  let at = 0
  for (const each of stages) for (const node of each.stage.nodes) order.set(node.id, at++)
  for (const pair of scope.bypass) {
    const input = scope.inputs.find((candidate) => candidate.port === pair.input)
    const output = scope.outputs.find((candidate) => candidate.port === pair.output)
    if (input === undefined || output === undefined || paramOfPort(input.inner.port) !== undefined || !where.has(output.inner.node)) continue
    const target = outputBuffer(stages, where, output.inner)
    if (target < 0) continue
    const from = input.inner.node
    const to = output.inner.node
    // The inner path's nodes: reached from the input's node and reaching the output's.
    const reach = (start: string, forward: boolean): Set<string> => {
      const found = new Set([start])
      const stack = [start]
      while (stack.length > 0) {
        const node = stack.pop() as string
        for (const wire of wires) {
          const [here, next] = forward ? [wire.from.node, wire.to.node] : [wire.to.node, wire.from.node]
          if (here !== node || found.has(next)) continue
          found.add(next)
          stack.push(next)
        }
      }
      return found
    }
    const ahead = where.has(from) ? reach(from, true) : new Set<string>()
    const behind = reach(to, false)
    const path = [...ahead].filter((id) => behind.has(id)).sort((a, b) => (order.get(a) as number) - (order.get(b) as number))
    // The longest latency from the input's node to each node of the path, both counted (rule 16).
    const latency = new Map<string, number>()
    for (const id of path) {
      const own = latencyOf(nodeOf(id) as PlanNode)
      let longest = id === from ? 0 : -1
      for (const wire of wires) if (wire.to.node === id && latency.has(wire.from.node)) longest = Math.max(longest, latency.get(wire.from.node) as number)
      if (longest >= 0) latency.set(id, longest + own)
    }
    const latencyTo = (id: string): number => latency.get(id) ?? 0
    const sourceKeys = input.sources.map((source) => bufferKey(source.node, source.port))
    const keyOf = (keys: readonly string[]): string => JSON.stringify([pair.input, pair.output, keys])
    const sourcesIn = (stage: number): number[] | null => {
      const outputs = (stages[stage] as ScopeStage).outputs
      const found: number[] = []
      for (const source of input.sources) {
        const buffer = outputs.get(bufferKey(source.node, source.port))
        if (buffer === undefined) return null
        found.push(buffer)
      }
      return found.length === 0 ? null : found
    }
    const kinds = [...new Set(path.map(stageOf))].sort((a, b) => a - b)
    if (kinds.length <= 1) {
      // In one stage (or, with no inner path, the output's): read where the output is written.
      const stage = kinds.length === 1 ? (kinds[0] as number) : stageOf(to)
      const sources = sourcesIn(stage)
      if (sources !== null) parts.set(pair.output, [{ stage, key: keyOf(sourceKeys), sources, target, crossing: false, latency: latencyTo(to) }])
      continue
    }
    // Across stages: the buffer each step from one stage of the path to the next crosses on, the first in the plan's order.
    const crossings: Array<{ readonly node: string; readonly port: string; readonly key: string; readonly buffer: number; readonly read: number }> = []
    let whole = true
    for (let k = 0; k + 1 < kinds.length && whole; k++) {
      const [sa, sb] = [kinds[k] as number, kinds[k + 1] as number]
      let best: PatchConnection | null = null
      const rank = (wire: PatchConnection): number => (order.get(wire.from.node) as number) * 1024 + requireNodeDefinition((nodeOf(wire.from.node) as PlanNode).type).outputs.findIndex((port) => port.id === wire.from.port)
      for (const wire of wires) {
        if (!path.includes(wire.from.node) || !path.includes(wire.to.node) || stageOf(wire.from.node) !== sa || stageOf(wire.to.node) !== sb) continue
        if (best === null || rank(wire) < rank(best)) best = wire
      }
      const key = best === null ? '' : bufferKey(best.from.node, best.from.port)
      const buffer = (stages[sa] as ScopeStage).outputs.get(key)
      const read = (stages[sb] as ScopeStage).outputs.get(key)
      if (best === null || buffer === undefined || read === undefined) whole = false
      else crossings.push({ node: best.from.node, port: best.from.port, key, buffer, read })
    }
    const sources = sourcesIn(kinds[0] as number)
    if (!whole || sources === null) continue
    // A crossing buffer the use also exposes with another pairing cannot carry the pair.
    const pairedAlike = (port: string): boolean => scope.bypass.some((other) => other.output === port && other.input === pair.input)
    if (crossings.some((crossing) => scope.outputs.some((port) => port.inner.node === crossing.node && port.inner.port === crossing.port && !pairedAlike(port.port)))) {
      refused.push(pair.output)
      continue
    }
    const made: PairPart[] = []
    let before = 0
    kinds.forEach((stage, k) => {
      const last = k === kinds.length - 1
      const reached = last ? latencyTo(to) : latencyTo((crossings[k] as (typeof crossings)[number]).node)
      made.push({
        stage,
        key: keyOf(k === 0 ? sourceKeys : [(crossings[k - 1] as (typeof crossings)[number]).key]),
        sources: k === 0 ? sources : [(crossings[k - 1] as (typeof crossings)[number]).read],
        target: last ? target : (crossings[k] as (typeof crossings)[number]).buffer,
        crossing: !last,
        latency: Math.max(0, reached - before),
      })
      before = Math.max(before, reached)
    })
    parts.set(pair.output, made)
  }
  return { parts, refused }
}

/** A point as it is made (`PlanPoint`), its readers collected after every use's points are known. */
interface PointDraft {
  port: string
  readonly buffer: number
  readonly producer: number
  kind: PlanPoint['kind']
  paired: boolean
  readonly readers: number[]
}

/**
 * Every stage of the plan with its uses' parts (`PlanStage.scopes`, `sinkInputs`): each use with a member in a stage, its points there
 * (`PlanPoint`: the inner outputs its ports expose, the buffers its pairs cross stages on, the inputs of the sinks inside it that are theirs
 * alone), its pairs' parts there (`layoutPairs`; an input of several outer sources summed into a buffer of the output's width, added to
 * `table` in the stage's region), and each point's readers inside the use. A sink inside a use whose input is not its alone gets a buffer
 * of its own (`PlanSinkInput`). `stages` in the order they run; `boundaries` the voice buffers a `sum` or a `newest` boundary reads. A stage
 * with no use in it is returned as it is.
 */
export const compileScopes = (stages: readonly ScopeStage[], scopes: readonly UseScope[], patch: Patch, table: BufferTable, boundaries: ReadonlySet<number> = new Set()): PlanStage[] => {
  if (scopes.length === 0) return stages.map((each) => each.stage)
  const where = new Map<string, readonly [number, number]>()
  stages.forEach((each, s) => each.stage.nodes.forEach((node, n) => where.set(node.id, [s, n])))
  const ordered = [...scopes].sort((a, b) => depthOf(a.id) - depthOf(b.id))
  const layouts = new Map(ordered.map((scope) => [scope.id, layoutPairs(scope, patch, stages, where)]))
  const allNodes = stages.flatMap((each) => each.stage.nodes)
  return stages.map((each, si) => compileStageScopes(each, si, ordered, layouts, stages, where, allNodes, table, boundaries))
}

const compileStageScopes = (
  part: ScopeStage,
  si: number,
  scopes: readonly UseScope[],
  layouts: ReadonlyMap<string, ScopePairs>,
  stages: readonly ScopeStage[],
  where: Where,
  allNodes: readonly PlanNode[],
  table: BufferTable,
  boundaries: ReadonlySet<number>,
): PlanStage => {
  const stage = part.stage
  const nodes = stage.nodes
  const here = scopes.filter((scope) => nodes.some((node) => inside(node.id, scope.id)))
  if (here.length === 0) return stage
  const index = new Map(nodes.map((node, n) => [node.id, n]))
  const writerOf = (buffer: number): number => nodes.findIndex((node) => node.outputs.includes(buffer))
  const channelsOf = (buffer: number): number => (table.buffers[buffer] as PlanBuffer).channels

  // Each use's port points: the inner outputs its ports expose here, one per buffer.
  const points = here.map((scope): PointDraft[] => {
    const found: PointDraft[] = []
    for (const output of scope.outputs) {
      const producer = index.get(output.inner.node)
      if (producer === undefined) continue
      const buffer = outputBuffer(stages, where, output.inner)
      if (buffer < 0 || found.some((point) => point.buffer === buffer)) continue
      found.push({ port: output.port, buffer, producer, kind: 'port', paired: false, readers: [] })
    }
    return found
  })
  // Each use's pairs' parts here, onto a port point, or onto a crossing point made for them; a second part onto one point is the first's.
  const pairSources: Array<Array<{ readonly point: number; readonly sources: readonly number[] }>> = here.map(() => [])
  const pairs = here.map((scope, s): { pairs: PlanScopePair[]; sums: PlanSum[] } => {
    const made: PlanScopePair[] = []
    const sums: PlanSum[] = []
    const mine = points[s] as PointDraft[]
    for (const [, parts] of (layouts.get(scope.id) as ScopePairs).parts) {
      for (const each of parts) {
        if (each.stage !== si) continue
        let point = mine.findIndex((candidate) => candidate.buffer === each.target)
        if (point < 0) {
          const producer = writerOf(each.target)
          if (producer < 0 || !each.crossing) continue
          mine.push({ port: '', buffer: each.target, producer, kind: 'crossing', paired: false, readers: [] })
          point = mine.length - 1
        }
        if (made.some((pair) => pair.point === point)) continue
        ;(mine[point] as PointDraft).paired = true
        let input = each.sources[0] as number
        if (each.sources.length > 1) {
          // More than one outer source: summed into a buffer of the output's width, as a sum into an input would be.
          const channels = channelsOf(each.target)
          input = table.add(part.region, channels)
          const downmix = each.sources.map((source) => downmixOf(channelsOf(source), channels))
          sums.push(downmix.some((matrix) => matrix !== null) ? { target: input, sources: [...each.sources], downmix } : { target: input, sources: [...each.sources] })
        }
        // What it passes is also its widths: the input's (its downmix into the output) and the output's (its line's).
        made.push({ input, point, latency: each.latency, key: JSON.stringify([each.key, channelsOf(input), channelsOf(each.target)]) })
        ;(pairSources[s] as Array<{ readonly point: number; readonly sources: readonly number[] }>).push({ point, sources: each.sources })
      }
    }
    return { pairs: made, sums }
  })
  // A sink inside a use: its input faded in place where it is the sink's alone (nothing else reads it, no use exposes it, and a node inside
  // every use around the sink writes it, or the sink's own sum does); else read by the mix from a buffer of its own (`PlanSinkInput`).
  const sinkInputs: PlanSinkInput[] = []
  nodes.forEach((node, n) => {
    if (node.sink < 0) return
    const around = here.filter((scope) => inside(node.id, scope.id))
    if (around.length === 0) return
    const buffer = node.sink
    const producer = node.sums.some((sum) => sum.target === buffer) ? n : writerOf(buffer)
    const alone =
      !boundaries.has(buffer) &&
      !allNodes.some((other) => other !== node && readsBuffer(other, buffer)) &&
      !points.some((mine) => mine.some((point) => point.buffer === buffer)) &&
      producer >= 0 &&
      around.every((scope) => producer === n || inside((nodes[producer] as PlanNode).id, scope.id))
    if (!alone) {
      sinkInputs.push({ node: n, buffer: table.add(part.region, channelsOf(buffer)) })
      return
    }
    for (const scope of around) (points[here.indexOf(scope)] as PointDraft[]).push({ port: '', buffer, producer, kind: 'sink', paired: false, readers: [] })
  })
  // Each point's readers inside its use: a node reading its buffer whose innermost use with a point on that buffer is this one, and the
  // producer of a point whose pair passes it from inside.
  const levelOf = (id: string, buffer: number): number => {
    let best = -1
    here.forEach((scope, s) => {
      if (!inside(id, scope.id) || !(points[s] as PointDraft[]).some((point) => point.buffer === buffer)) return
      if (best < 0 || depthOf(scope.id) > depthOf((here[best] as UseScope).id)) best = s
    })
    return best
  }
  const addReader = (s: number, buffer: number, reader: number): void => {
    const point = (points[s] as PointDraft[]).find((candidate) => candidate.buffer === buffer && candidate.kind !== 'sink')
    if (point !== undefined && point.producer !== reader && !point.readers.includes(reader)) point.readers.push(reader)
  }
  const buffers = new Set(points.flatMap((mine) => mine.map((point) => point.buffer)))
  for (const buffer of buffers) {
    nodes.forEach((node, n) => {
      if (!readsBuffer(node, buffer)) return
      const s = levelOf(node.id, buffer)
      if (s >= 0) addReader(s, buffer, n)
    })
    here.forEach((scope, w) => {
      for (const { point, sources } of pairSources[w] as Array<{ readonly point: number; readonly sources: readonly number[] }>) {
        if (!sources.includes(buffer)) continue
        const s = levelOf(scope.id, buffer)
        if (s >= 0 && s !== w) addReader(s, buffer, ((points[w] as PointDraft[])[point] as PointDraft).producer)
      }
    })
  }

  const planScopes = here.map((scope, s): PlanScope => {
    const bindings: number[] = []
    const keys: string[] = []
    for (const wire of scope.sockets) {
      const source = sourceOf(wire, part.outputs, part.sockets)
      if (source === undefined) continue
      bindings.push(source)
      keys.push(bufferKey(wire.from.node, wire.from.port))
    }
    let parent = -1
    here.forEach((candidate, c) => {
      if (inside(scope.id, candidate.id) && (parent < 0 || depthOf(candidate.id) > depthOf((here[parent] as UseScope).id))) parent = c
    })
    const { pairs: made, sums } = pairs[s] as { pairs: PlanScopePair[]; sums: PlanSum[] }
    const refused = (layouts.get(scope.id) as ScopePairs).refused
    return {
      inputFade: allNodes.some((node) => inside(node.id, scope.id) && keepsItsInput(node)),
      id: scope.id,
      value: scope.active,
      bindings,
      wiring: JSON.stringify(keys),
      members: nodes.flatMap((node, n) => (inside(node.id, scope.id) ? [n] : [])),
      parent,
      points: (points[s] as PointDraft[]).map((point): PlanPoint => ({ port: point.port, buffer: point.buffer, producer: point.producer, kind: point.kind, paired: point.paired, readers: point.readers })),
      ...(made.length > 0 ? { bypass: { on: scope.whenInactive === 'bypass', pairs: made, sums } } : {}),
      ...(refused.length > 0 ? { refused: [...refused] } : {}),
    }
  })
  return { nodes, scopes: planScopes, ...(sinkInputs.length > 0 ? { sinkInputs } : {}) }
}
