import { ACTIVE_SPEC, MAX_BLOCK_FRAMES, type ScaleTable, controlScaleAt, requireNodeDefinition, scaleCurve, scaleTable } from '../dsp'
import { type RunningNode, type RunningStage, copyBoundStored, setBoundStored, setNodeParam } from './executor'
import type { StageMatch } from './install-match'
import type { RunningTable } from './param-table'
import type { PlanNode, PlanStage } from './plan'
import type { BufferPool, PlanBuffer } from './pool'
import { LinearRamp, RAMP_HELD, RAMP_TO, smoothingFrames } from './smoothing'
import { EVENTS, RESTLESS, curveEnds } from './switch'

/*
 * What a graph's parameters take from outside the graph, for every voice at once: automation curves (ADR-0005: automation
 * writes parameter buffers), values set from outside (`setParam`: a command, an override, a lane handing its value back) and
 * route depths set by command (`setRouteDepth`).
 *
 * A set from outside is smoothed (ADR-0004 "Rates and smoothing" rule 4, the plan's "Smoothing"): it starts a ramp
 * (`smoothing.ts`) from where the stored value is to the new one, over the parameter's `smoothMs` (`PlanNode.smoothMs`,
 * `PlanTable.smoothMs`), linear on the knob's scale, counted in frames across blocks. `run` writes each ramp once per block, before the graph's stages run,
 * and hands it to every instance of the node, a voice that is not sounding included, so a voice that starts mid-ramp reads it
 * too:
 *
 * - an unwired parameter's ramp goes into its graph-region buffer, the one a curve uses, as its `ParamFrame` buffer, with
 *   `values[p]` where the last block ended (as a block ramp's start);
 * - a routed parameter's (routes, no binding) ramp is its table's base frame by frame (`RunningTable.ramp`), as a curve is, at
 *   block rate as at audio rate, so the routes keep adding to a base that moves;
 * - a route's depth ramps in the table: at block rate the depth at the block's last frame, read like a source's last frame; at
 *   audio rate the depth at every frame (`RunningTable.depthLanes`), so the route's contribution ramps at both rates.
 *
 * A set during a ramp starts a new one from where it is; a set to the value a ramp already goes to changes nothing. A parameter
 * that jumps (`smoothMs` 0: options, booleans, stepped counts, switches, latched parameters, whose latch counts as before; and a
 * control's `value` while its own `step` is above 0, ADR-0005) takes the value at once, as does any set before the graph's first
 * block (nothing is smoothed when a graph is built). A block with a curve on the parameter ends its ramp: the curve is the value
 * while it plays, and afterwards the value is the curve's last frame, as before, which is where the next ramp starts. So a set
 * under a curve that plays on only stores, and a lane handing its value back on a stop ramps from where the curve left it. A
 * lane that stops inside a planning horizon hands its value back there (`handBackAt`): the engine writes the ramp's frames into
 * the curve after the lane's last one (`peekAt`), and the ramp runs on in the blocks after; a ramp still running when a curve
 * takes over runs on in the frames before the lane's first one (`peekAt`), so where a render is split never matters. A bound
 * parameter takes no set (ADR-0004 "The value of a parameter" rule 1). Signals, curves and expression are never smoothed
 * (rule 5).
 *
 * Lookups are by id through nested maps; nothing here allocates once built.
 *
 * Built over a running graph's automation for an install by identity (`addNode`'s `keep`, ADR-0010 rule 3), the parameters of a
 * kept node that keep their kind (plain in both plans, or routed with the table carried on) share the running one's ramp, so a ramp
 * in flight carries on, and so do the depths of the routes of a carried table. Until the install (`adopt`) such a target takes no
 * set: the running graph took it, and shares its state. `adopt` lists the ramps the running automation was following, takes a
 * parameter whose table went away from where it is to its stored value, and sets each value the new plan stores differently from
 * the running plan, with its ramp (I4a decision 10), unless it was set since the build started.
 */

/** The running graph's automation and the match, for the nodes of a stage built over a running one (`addNode`). */
export interface KeptAutomation {
  readonly previous: Automation
  readonly match: StageMatch
}

/** A parameter's curves and sets: the buffer and ramp shared by every instance of its node (one per voice in a voice stage). */
class ParamTarget {
  /** In the list of ramps `run` writes. */
  listed = false
  /** A curve was handed over for the block being rendered (until `clear`). */
  active = false
  /** That curve, as the engine gave it (doubles). */
  curve: Float64Array | null = null
  /** Frames of the coming blocks whose curves carry this ramp (a lane handed its value back inside them): skipped, not ended. */
  carry = 0
  /** The block being rendered was one of those. */
  carried = false
  /** Its ramp is a running graph's, until the install (`Automation.adopt`): it takes no set before. */
  shared = false
  /** The target of the graph being built that carries this one's ramp on (a kept node's), for the install. */
  next: ParamTarget | null = null
  /** The new plan stores another value than the running one: it is set at the install, unless something sets it before. */
  planned = false
  /**
   * A switch's (ADR-0008 rule 1): no buffer of the node's holds its curve; the curve's first and last frames go into the switch's state
   * (`curveEnds`), which reads them, and a set jumps (`smoothMs` 0).
   */
  switch = false
  /**
   * A node of an instrument's shared stage: its curve and ramp run the whole block even when the instrument splits its global and voice
   * stages at its own events (`runSegment`, I4a decision 13); false for those stages' nodes and for an insert graph's, which run whole.
   */
  whole = false
  /**
   * A routed parameter's curve frames for one segment of a split block (`runSegment`), read from index 0 as the table reads a curve;
   * empty for a plain parameter (its segment goes into `buffer`) and for a node that runs the whole block.
   */
  part: Float64Array = NO_LANE

  constructor(
    readonly param: number,
    /** The graph-region float32 buffer every instance reads, a curve's or a ramp's; empty for a routed parameter. */
    readonly buffer: Float32Array,
    /** An unwired parameter: its curve or ramp is handed over as its buffer. A routed one's goes to its table. */
    readonly copies: boolean,
    /** Every instance of its node: one per copy of a voice stage, and a copy built later joins (`Automation.joinStage`). */
    readonly nodes: RunningNode[],
    /** A routed parameter's table in each instance; empty otherwise. */
    readonly tables: RunningTable[],
    /** A routed parameter's ramp, frame by frame, handed to every table as the base; empty otherwise. */
    readonly lane: Float64Array,
    readonly ramp: LinearRamp,
    /** The parameter naming a control's own step (`ParamSpec.range.step`), -1 for none: above 0, a set of the value jumps (ADR-0005). */
    readonly stepParam: number,
    /**
     * A control's value (`ParamSpec.range`): the parameters holding its own min, max and curve, whose mapping `scale` is refilled
     * with when a ramp starts (the knob being turned is the instance's); null for any other parameter.
     */
    readonly range: Int32Array | null,
    /** The table the ramp reads: the spec's, or a control's own (refilled). */
    readonly scale: ScaleTable,
  ) {}
}

/**
 * The knob's mapping of a parameter (`param-scale.ts`), which a ramp is linear on, the index of its control's own step parameter,
 * and for a control's value the indices of its own min, max and curve (`ParamSpec.range`; `liveSpec`).
 */
const knobOf = (type: string, param: number): { readonly scale: ScaleTable; readonly step: number; readonly range: Int32Array | null } => {
  const params = requireNodeDefinition(type).params
  const spec = params[param]!
  const indexOf = (id: string | undefined): number => (id === undefined ? -1 : params.findIndex((candidate) => candidate.id === id))
  const range = spec.range === undefined ? [-1, -1, -1] : [indexOf(spec.range.min), indexOf(spec.range.max), indexOf(spec.range.curve)]
  return {
    scale: scaleTable(scaleCurve(spec), spec.min, spec.max, 0),
    step: indexOf(spec.range?.step),
    range: range.every((index) => index >= 0) ? Int32Array.from(range) : null,
  }
}

/** A route's depth: its place in each instance's table, and its ramp. */
class RouteTarget {
  listed = false
  /** The tables read `lane` (`RunningTable.depthLanes`). */
  laned = false
  /** As `ParamTarget`'s: a running graph's ramp until the install, the target that carries it on, a depth set at the install. */
  shared = false
  next: RouteTarget | null = null
  planned = false
  /** In an instrument's shared stage (`ParamTarget.whole`). */
  whole = false

  constructor(
    readonly tables: RunningTable[],
    readonly index: number,
    /** On an audio-rate parameter the depth ramps frame by frame (`lane`); at block rate only its value at the block's end is read. */
    readonly audio: boolean,
    readonly lane: Float64Array,
    readonly ramp: LinearRamp,
  ) {}
}

/** Adds `item` to `list` unless it was just added: the targets of one node share their lists, each grown once per copy that joins. */
const growOnce = <T>(list: T[], item: T): void => {
  if (list[list.length - 1] !== item) list.push(item)
}

/** A use's `active` on its knob: linear 0 to 1 (it jumps: `smoothMs` 0). */
const SCOPE_SCALE = scaleTable(scaleCurve(ACTIVE_SPEC), ACTIVE_SPEC.min, ACTIVE_SPEC.max, 0)

/** The buffer of a target that copies nothing, and the lane of one that has none. */
const NO_BUFFER = new Float32Array(0)
const NO_LANE = new Float64Array(0)

/** Which targets `Automation.runTargets` moves: every one, a split instrument's global and voice stages', or its shared stage's. */
const EVERY_TARGET = 0
const SPLIT_TARGETS = 1
const WHOLE_TARGETS = 2

/** Whether a run of `which` moves a target that is `whole` or not. */
const takes = (which: number, whole: boolean): boolean => which === EVERY_TARGET || (which === WHOLE_TARGETS) === whole

/**
 * The curves, sets and depths of a graph. `set` copies a curve into its parameter's buffer and hands it to the node until
 * `clear`; a bound parameter takes none (ADR-0004 "The value of a parameter" rule 1), and a routed one hands its curve to its
 * table. `setParam` and `setRouteDepth` start ramps, which `run` writes once per block.
 */
export class Automation {
  private readonly targets = new Map<string, Map<string, ParamTarget>>()
  private active: ParamTarget[] = []
  private activeCount = 0
  private readonly routes = new Map<string, RouteTarget>()
  /** The ramps being followed, the first `rampCount`; room for every target, so a set never grows the list. */
  private ramps: ParamTarget[] = []
  private rampCount = 0
  private depthRamps: RouteTarget[] = []
  private depthRampCount = 0
  /** Every running stage, for a parameter with no target (a structural or a bound one, an unknown id). */
  private readonly stages: RunningStage[] = []
  /** The value of a set, handed on in an element (a double passed to a call is boxed). */
  private readonly io = new Float64Array(1)
  /** The parameters of each node a binding moves, which take no set (ADR-0004 "The value of a parameter" rule 1). */
  private readonly bound = new Map<string, Set<string>>()
  /** A node with a bound parameter (or a bound switch): its first copy, whose stored values a copy built later takes (`joinStage`). */
  private readonly boundFirst = new Map<string, RunningNode>()
  /** The graph has rendered a block: from now on a set ramps. */
  private started = false
  /** Built over a running graph's automation, not installed yet: a shared target takes no set (`adopt`). */
  private sharing = false
  /** The kept nodes, whose values may be the running graph's: a set with no target of its own leaves them alone while `sharing`. */
  private readonly kept = new Set<string>()
  /** The plain parameters of kept nodes that had a table in the running plan: at the install they go to their stored value. */
  private readonly restarts: ParamTarget[] = []
  /** The running automation's targets whose ramps this one's carry on (`next`): let go if this build is dropped (`detach`). */
  private readonly sharedFrom: ParamTarget[] = []
  private readonly sharedRoutesFrom: RouteTarget[] = []
  /** The values (`diffValues`) and depths the new plan stores differently from the running one, set at the install. */
  private readonly diffs: ParamTarget[] = []
  private readonly diffValues: number[] = []
  private readonly depthDiffs: RouteTarget[] = []
  private readonly depthValues: number[] = []

  /**
   * `stages` pairs each stage's plan with its running instances (one per voice for a voice stage). Without `open` it is made whole
   * here; with it, it is empty, and a build adds the stages and their nodes in the same order (`addStages`, `addNode`), then `seal`s it.
   */
  constructor(stages: ReadonlyArray<readonly [PlanStage, readonly RunningStage[]]>, buffers: readonly PlanBuffer[], pool?: BufferPool, open = false) {
    for (const [plan, running] of stages) {
      this.addStages(running)
      for (let index = 0; index < plan.nodes.length; index++) this.addNode(plan.nodes[index] as PlanNode, index, running, buffers, pool as BufferPool)
      this.addScopes(running)
    }
    if (!open) this.seal()
  }

  /**
   * The switches of the module uses with nodes in a stage (`RunningStage.scopes`), in every instance of it (`running`): one target per use,
   * by its flat id, whose instances are its stand-ins in every stage it has a part in (ADR-0008 rule 12: a set, a curve and MIDI reach a
   * use as they reach a node's switch). A bound one takes no set (its stored value kept, as a bound switch's is) and no curve.
   */
  addScopes(running: readonly RunningStage[]): void {
    const scopes = running[0]?.scopes
    if (scopes === null || scopes === undefined) return
    const rate = running[0]?.context.sampleRate ?? 0
    for (let s = 0; s < scopes.nodes.length; s++) {
      const first = scopes.nodes[s] as RunningNode
      const instances = running.map((stage) => (stage.scopes as NonNullable<RunningStage['scopes']>).nodes[s] as RunningNode)
      if ((first.switch?.sources.length ?? 0) > 0) {
        const bound = this.bound.get(first.id) ?? new Set<string>()
        bound.add(ACTIVE_SPEC.id)
        this.bound.set(first.id, bound)
        if (!this.boundFirst.has(first.id)) this.boundFirst.set(first.id, first)
        continue
      }
      const byParam = this.targets.get(first.id) ?? new Map<string, ParamTarget>()
      const known = byParam.get(ACTIVE_SPEC.id)
      if (known !== undefined) {
        for (const instance of instances) known.nodes.push(instance)
        continue
      }
      const scale = SCOPE_SCALE
      const target = new ParamTarget(0, NO_BUFFER, true, instances, [], NO_LANE, new LinearRamp(smoothingFrames(0, rate), first.values, 0, scale), -1, null, scale)
      target.switch = true
      byParam.set(ACTIVE_SPEC.id, target)
      this.targets.set(first.id, byParam)
    }
  }

  /** The running instances of a stage, before its nodes. */
  addStages(running: readonly RunningStage[]): void {
    this.stages.push(...running)
  }

  /**
   * The targets of node `index` of a stage, `node` its plan, in every instance of the stage (`running`). With `keep`, the stage is
   * built over a running one: a node the match keeps shares the running automation's ramps where its parameters keep their kind.
   * `whole`: the stage runs the whole block when its instrument splits the others at its own events (the shared stage; I4a decision 13).
   * A routed parameter of a stage that splits gets a segment's frames of its own (`ParamTarget.part`), made here, never in a block.
   */
  addNode(node: PlanNode, index: number, running: readonly RunningStage[], buffers: readonly PlanBuffer[], pool: BufferPool, keep: KeptAutomation | null = null, whole = false): void {
    const rate = running[0]?.context.sampleRate ?? 0
    const instances = running.map((stage) => stage.nodes[index] as RunningNode)
    const first = instances[0]
    if (!first) return
    const add = (param: number, target: ParamTarget) => {
      target.whole = whole
      if (!whole && !target.copies) target.part = new Float64Array(MAX_BLOCK_FRAMES)
      const byParam = this.targets.get(node.id) ?? new Map<string, ParamTarget>()
      byParam.set(first.paramIds[param] as string, target)
      this.targets.set(node.id, byParam)
    }
    // The running plan's node this one keeps, its automation's targets, and which of its tables carry on.
    const at = keep === null ? -1 : (keep.match.from[index] as number)
    const was = at < 0 ? null : ((keep as KeptAutomation).match.running.nodes[at] as PlanNode)
    const before = was === null ? undefined : (keep as KeptAutomation).previous.targets.get(node.id)
    const carried = was === null ? null : ((keep as KeptAutomation).match.tables[index] as Int16Array)
    if (was !== null) {
      this.sharing = true
      this.kept.add(node.id)
    }
    if ((node.switch !== undefined && node.switch.bindings.length > 0) || node.tables.some((table) => table.bindings.length > 0)) this.boundFirst.set(node.id, first)
    node.automation.forEach((slot, param) => {
      if (slot < 0) return
      const knob = knobOf(node.type, param)
      const old = before?.get(first.paramIds[param] as string)
      if (old !== undefined && old.copies) {
        const target = new ParamTarget(param, pool.channel(buffers[slot] as PlanBuffer, 0), true, instances, [], NO_LANE, old.ramp, knob.step, knob.range, old.scale)
        this.share(target, old, node.values[param] as number, (was as PlanNode).values[param] as number)
        add(param, target)
        return
      }
      const ramp = new LinearRamp(smoothingFrames(node.smoothMs[param] as number, rate), first.values, param, knob.scale)
      const target = new ParamTarget(param, pool.channel(buffers[slot] as PlanBuffer, 0), true, instances, [], NO_LANE, ramp, knob.step, knob.range, knob.scale)
      // A parameter of a kept node that a wire moved before and none does now: it goes to its stored value at the install.
      if (was !== null) this.restarts.push(target)
      add(param, target)
    })
    // A switch (ADR-0008 rule 1) has no automation buffer, here or in the plan: an unbound one gets a target that holds none, so a curve
    // reaches it (its first and last frames into the switch's state, read at the block's end and in a first block: `switch.ts`), a set
    // jumps (`smoothMs` 0) in every copy, and a kept node's switch is shared and set at the install as any value is. A bound one takes no
    // set and no curve, as a bound parameter does.
    const switched = node.switch
    if (switched !== undefined && switched.bindings.length > 0) {
      const bound = this.bound.get(node.id) ?? new Set<string>()
      bound.add(first.paramIds[switched.param] as string)
      this.bound.set(node.id, bound)
    } else if (switched !== undefined) {
      const param = switched.param
      const knob = knobOf(node.type, param)
      const old = before?.get(first.paramIds[param] as string)
      if (old !== undefined && old.copies) {
        const target = new ParamTarget(param, NO_BUFFER, true, instances, [], NO_LANE, old.ramp, knob.step, knob.range, old.scale)
        target.switch = true
        this.share(target, old, node.values[param] as number, (was as PlanNode).values[param] as number)
        add(param, target)
      } else {
        const ramp = new LinearRamp(smoothingFrames(node.smoothMs[param] as number, rate), first.values, param, knob.scale)
        const target = new ParamTarget(param, NO_BUFFER, true, instances, [], NO_LANE, ramp, knob.step, knob.range, knob.scale)
        target.switch = true
        // A kept node's switch that a wire moved before and none does now goes to its stored value at the install.
        if (was !== null) this.restarts.push(target)
        add(param, target)
      }
    }
    node.tables.forEach((table, t) => {
      const tables = instances.map((instance) => instance.tables[t] as RunningTable)
      const frames = smoothingFrames(table.smoothMs, rate)
      if (table.bindings.length > 0) {
        const bound = this.bound.get(node.id) ?? new Set<string>()
        bound.add(first.paramIds[table.param] as string)
        this.bound.set(node.id, bound)
      }
      const from = carried === null ? -1 : (carried[t] as number)
      if (table.curve) {
        const old = from < 0 ? undefined : before?.get(first.paramIds[table.param] as string)
        const step = knobOf(node.type, table.param).step
        if (old !== undefined && !old.copies) {
          const target = new ParamTarget(table.param, NO_BUFFER, false, instances, tables, old.lane, old.ramp, step, null, old.scale)
          this.share(target, old, node.values[table.param] as number, (was as PlanNode).values[table.param] as number)
          add(table.param, target)
        } else {
          const lane = frames > 0 ? new Float64Array(MAX_BLOCK_FRAMES) : NO_LANE
          const scale = (tables[0] as RunningTable).scale
          const ramp = new LinearRamp(frames, first.values, table.param, scale)
          add(table.param, new ParamTarget(table.param, NO_BUFFER, false, instances, tables, lane, ramp, step, null, scale))
        }
      }
      const audio = table.rate === 'audio' && !table.whole
      table.routes.forEach((route, r) => {
        const old = from < 0 ? undefined : (keep as KeptAutomation).previous.routes.get(route.id)
        if (old !== undefined) {
          const target = new RouteTarget(tables, r, audio, old.lane, old.ramp)
          target.whole = whole
          target.shared = true
          old.next = target
          this.sharedRoutesFrom.push(old)
          const depth = ((was as PlanNode).tables[from] as (typeof node.tables)[number]).routes[r]?.depth
          if (depth !== route.depth) {
            target.planned = true
            this.depthDiffs.push(target)
            this.depthValues.push(route.depth)
          }
          this.routes.set(route.id, target)
          return
        }
        const lane = audio && frames > 0 ? new Float64Array(MAX_BLOCK_FRAMES) : NO_LANE
        const target = new RouteTarget(tables, r, audio, lane, new LinearRamp(frames, (tables[0] as RunningTable).depths, r))
        target.whole = whole
        this.routes.set(route.id, target)
      })
    })
  }

  /**
   * Each node's targets as a list (`targets`' values), made at the first copy that joins, so no copy walks an iterator: a node's targets
   * are all made when its automation is wired (`addNode`), before any copy joins.
   */
  private readonly lists = new Map<string, ParamTarget[]>()

  private listOf(nodeId: string, byParam: Map<string, ParamTarget>): ParamTarget[] {
    let list = this.lists.get(nodeId)
    if (list === undefined) {
      list = [...byParam.values()]
      this.lists.set(nodeId, list)
    }
    return list
  }

  /**
   * A copy of a stage made after its nodes' targets were (a build wires the voice stage's automation over its first voice's lanes and
   * builds the other voices after, some after the install: ADR-0010 rule 2): its nodes join their targets, and the stage the list of
   * stages. A joining node takes the node's running state from the first copy (I4a decision 10: "a new copy of a kept node takes the
   * node's running values from copy 0"): each target's value and buffer, its curve, a routed parameter's base and ramp, and each
   * route's depth and depth lane; but a node `skip` marks (a kept node joined before the install, whose values are the running copy's
   * and play on there) keeps its own. A node's targets share their lists (its instances, a table's copies): each is grown once (`growOnce`).
   * Allocates only as the lists grow: at a build's step, never in a block.
   */
  joinStage(stage: RunningStage, skip: Uint8Array | null): void {
    this.stages.push(stage)
    // A use's stand-ins join its target (`addScopes`), taking its value as a node's does; a bound one its stored value.
    const scopes = stage.scopes
    if (scopes !== null) {
      for (let s = 0; s < scopes.nodes.length; s++) {
        const node = scopes.nodes[s] as RunningNode
        const sync = skip === null
        const boundFirst = this.boundFirst.get(node.id)
        if (sync && boundFirst !== undefined && boundFirst !== node) copyBoundStored(node, boundFirst)
        const target = this.targets.get(node.id)?.get(ACTIVE_SPEC.id)
        if (target === undefined) continue
        const first = target.nodes[0] as RunningNode
        growOnce(target.nodes, node)
        if (sync && first !== node) {
          node.values[0] = first.values[0] as number
          if (node.curves[0] !== first.curves[0]) {
            node.curveCount += (first.curves[0] === null ? 0 : 1) - (node.curves[0] === null ? 0 : 1)
            node.curves[0] = first.curves[0] ?? null
          }
        }
      }
    }
    const nodes = stage.nodes
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n] as RunningNode
      const sync = skip === null || skip[n] !== 1
      // A bound parameter's stored value (ADR-0008 rule 5) from the first copy, as an unbound parameter's value below.
      const boundFirst = this.boundFirst.get(node.id)
      if (sync && boundFirst !== undefined && boundFirst !== node) copyBoundStored(node, boundFirst)
      const byParam = this.targets.get(node.id)
      if (byParam !== undefined) {
        const list = this.listOf(node.id, byParam)
        for (let t = 0; t < list.length; t++) {
          const target = list[t] as ParamTarget
          const first = target.nodes[0] as RunningNode
          const param = target.param
          growOnce(target.nodes, node)
          if (!target.copies) {
            const table = node.tables[node.tableOf[param] as number] as RunningTable
            const firstTable = target.tables[0] as RunningTable
            growOnce(target.tables, table)
            if (sync) {
              table.setBaseAt(firstTable.state, 0)
              table.ramp = firstTable.ramp
            }
          } else if (sync) {
            node.values[param] = first.values[param] as number
            node.buffers[param] = first.buffers[param] ?? null
          }
          if (sync && node.curves[param] !== first.curves[param]) {
            node.curveCount += (first.curves[param] === null ? 0 : 1) - (node.curves[param] === null ? 0 : 1)
            node.curves[param] = first.curves[param] ?? null
          }
        }
      }
      const tables = node.tables
      for (let k = 0; k < tables.length; k++) {
        const table = tables[k] as RunningTable
        for (let r = 0; r < table.ids.length; r++) {
          const target = this.routes.get(table.ids[r] as string)
          if (target === undefined) continue
          const firstTable = target.tables[0] as RunningTable
          growOnce(target.tables, table)
          if (!sync) continue
          table.depths[r] = firstTable.depths[r] as number
          table.depthLanes[r] = target.laned ? target.lane : null
        }
        if (sync) {
          let ramping = 0
          for (let r = 0; r < table.depthLanes.length; r++) if (table.depthLanes[r] !== null) ramping++
          table.rampingDepths = ramping
        }
      }
    }
  }

  /** `target` carries `old`'s ramp on; the value the new plan stores (`stored`) is set at the install when the running plan's (`was`) differs. */
  private share(target: ParamTarget, old: ParamTarget, stored: number, was: number): void {
    target.shared = true
    old.next = target
    this.sharedFrom.push(old)
    if (stored === was || (stored !== stored && was !== was)) return
    target.planned = true
    this.diffs.push(target)
    this.diffValues.push(stored)
  }

  /**
   * The build this automation belongs to is dropped (replaced by another, or its owner gone): the running automation's targets forget
   * it, so a later install never follows a ramp into its nodes.
   */
  detach(): void {
    for (const old of this.sharedFrom) if (old.next !== null && old.next.shared && this.owns(old.next)) old.next = null
    for (const old of this.sharedRoutesFrom) if (old.next !== null && this.routes.get((old.next.tables[0] as RunningTable).ids[old.next.index] as string) === old.next) old.next = null
  }

  private owns(target: ParamTarget): boolean {
    const node = target.nodes[0] as RunningNode
    return this.targets.get(node.id)?.get(node.paramIds[target.param] as string) === target
  }

  /**
   * The install by identity (ADR-0010 rule 3), once the running graph has played its last block and every stage is adopted
   * (`StageBuild.adopt`): every copy of a kept node takes the running node's values (one a new voice or lane adds has none of its
   * own); a plain parameter of a kept node whose table went away takes its stored value (or a set made since the
   * build started) at once, there at the bottom of the dip, where the output is silent: a ramp from where the table left it would be
   * heard after the dip, a sweep; then sets ramp from now on if they did in `previous`; the ramps `previous` was following, and its
   * routes' depth ramps, are followed here; and each value and depth the new plan stores differently from the running one is set,
   * ramped (I4a decision 10), unless it was set since the build started (the running graph took that set, and it carries on).
   */
  adopt(previous: Automation): void {
    this.sharing = false
    const io = this.io
    // A kept node's copies the running graph had none of (a voice or a lane a change of the count or the lanes adds, ADR-0010 rule 2)
    // take the running node's values, which the sets made during the build went to (I4a decision 10). The kept copies' are those values
    // already: for them this writes what is there.
    for (let k = 0; k < this.sharedFrom.length; k++) {
      const old = this.sharedFrom[k] as ParamTarget
      const next = old.next
      if (next === null || !this.owns(next)) continue
      const param = next.param
      if (next.copies) {
        io[0] = (old.nodes[0] as RunningNode).values[param] as number
        for (let n = 0; n < next.nodes.length; n++) (next.nodes[n] as RunningNode).values[param] = io[0] as number
      } else {
        const from = (old.tables[0] as RunningTable).state
        for (let t = 0; t < next.tables.length; t++) (next.tables[t] as RunningTable).setBaseAt(from, 0)
      }
    }
    for (let k = 0; k < this.sharedRoutesFrom.length; k++) {
      const old = this.sharedRoutesFrom[k] as RouteTarget
      const next = old.next
      if (next === null || this.routes.get((next.tables[0] as RunningTable).ids[next.index] as string) !== next) continue
      io[0] = (old.tables[0] as RunningTable).depths[old.index] as number
      for (let t = 0; t < next.tables.length; t++) (next.tables[t] as RunningTable).depths[next.index] = io[0] as number
    }
    for (let k = 0; k < this.restarts.length; k++) {
      const target = this.restarts[k] as ParamTarget
      const node = target.nodes[0] as RunningNode
      io[0] = target.ramp.state[RAMP_TO] as number
      // Before `started`: a jump in every copy, each from its own table's last value, as `setParam` takes one, latches counted.
      this.setParamAt(node.id, node.paramIds[target.param] as string, io)
    }
    this.started = previous.started
    for (let r = 0; r < previous.rampCount; r++) {
      const old = previous.ramps[r] as ParamTarget
      const next = old.next
      if (next === null) continue
      next.carry = old.carry
      next.carried = old.carried
      if (!next.listed) {
        next.listed = true
        this.ramps[this.rampCount++] = next
      }
    }
    for (let r = 0; r < previous.depthRampCount; r++) {
      const old = previous.depthRamps[r] as RouteTarget
      const next = old.next
      if (next === null || next.listed) continue
      if (old.laned) {
        next.laned = true
        const tables = next.tables
        for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).rampingDepths++
      }
      next.listed = true
      this.depthRamps[this.depthRampCount++] = next
    }
    const diffs = this.diffs
    for (let k = 0; k < diffs.length; k++) {
      const target = diffs[k] as ParamTarget
      if (!target.planned) continue
      const node = target.nodes[0] as RunningNode
      io[0] = this.diffValues[k] as number
      this.setParamAt(node.id, node.paramIds[target.param] as string, io)
    }
    const depthDiffs = this.depthDiffs
    for (let k = 0; k < depthDiffs.length; k++) {
      const target = depthDiffs[k] as RouteTarget
      if (!target.planned) continue
      io[0] = this.depthValues[k] as number
      this.setRouteDepthAt((target.tables[0] as RunningTable).ids[target.index] as string, io)
    }
  }

  /** Room for every target at once, so neither `set` nor `setParam` grows a list: once every node is added. */
  seal(): void {
    const count = [...this.targets.values()].reduce((sum, byParam) => sum + byParam.size, 0)
    this.active = new Array<ParamTarget>(count)
    this.ramps = new Array<ParamTarget>(count)
    this.depthRamps = new Array<RouteTarget>(this.routes.size)
  }

  set(nodeId: string, paramId: string, values: Float64Array): void {
    const target = this.targets.get(nodeId)?.get(paramId)
    if (!target) return
    const { buffer, param, nodes, copies } = target
    const count = Math.min(values.length, buffer.length)
    for (let i = 0; i < count; i++) buffer[i] = values[i] as number
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n] as RunningNode
      if (node.curves[param] === null) node.curveCount++
      node.curves[param] = values
      if (copies && !target.switch) node.buffers[param] = buffer
      // A curve on a switch is read at the block's end (`switch.ts`).
      const switched = node.switch
      if (switched !== null && switched.param === param) {
        switched.events[EVENTS] = (switched.events[EVENTS] as number) + 1
        switched.events[RESTLESS] = 1
      }
    }
    target.curve = values
    if (!target.active) {
      target.active = true
      this.active[this.activeCount++] = target
    }
  }

  clear(): void {
    for (let t = 0; t < this.activeCount; t++) {
      const target = this.active[t] as ParamTarget
      const { param, nodes, copies } = target
      for (let n = 0; n < nodes.length; n++) {
        const node = nodes[n] as RunningNode
        if (node.curves[param] !== null) node.curveCount--
        node.curves[param] = null
        if (copies) node.buffers[param] = null
      }
      target.active = false
      target.curve = null
    }
    this.activeCount = 0
  }

  /**
   * A value set from outside (a command, an override, a lane handing its value back), for every instance of the node: a ramp
   * from where the value is, over the parameter's `smoothMs`, from the next block on; at once for a parameter that jumps and
   * before the graph's first block. A block with a curve on the parameter ends the ramp (the curve is the value). A bound
   * parameter takes none, and a value that is not a finite number is ignored.
   */
  setParam(nodeId: string, paramId: string, value: number): void {
    const io = this.io
    io[0] = value
    this.setParamAt(nodeId, paramId, io)
  }

  /** `setParam` with the value in `values[0]`: the engine's commands hand it on in place (a double passed to a call is boxed). */
  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    const value = values[0] as number
    if (value - value !== 0) return
    const io = this.io
    io[0] = value
    const target = this.targets.get(nodeId)?.get(paramId)
    if (target === undefined) {
      if (this.bound.get(nodeId)?.has(paramId) === true) {
        // Bound, it takes no set (ADR-0004), but its stored value is what a binding from a part that has not run reads (ADR-0008 rule
        // 5): kept current in every stage that has the node, so the live engine reads what a new build would.
        const stages = this.stages
        for (let s = 0; s < stages.length; s++) {
          const node = (stages[s] as RunningStage).byId.get(nodeId)
          const param = node?.params.get(paramId)
          if (node !== undefined && param !== undefined) setBoundStored(node, param, io, 0)
        }
        return
      }
      // A kept node's values may be the running graph's until the install, which took the set.
      if (this.sharing && this.kept.has(nodeId)) return
      // A parameter with no ramp of its own (a structural one): at once, in every stage that has the node.
      const stages = this.stages
      for (let s = 0; s < stages.length; s++) {
        const node = (stages[s] as RunningStage).byId.get(nodeId)
        const param = node?.params.get(paramId)
        if (node !== undefined && param !== undefined) setNodeParam(node, param, io, 0)
      }
      return
    }
    // A kept parameter before the install: the running graph took the set, and its state is this one's. The plan's value is older.
    if (target.shared && this.sharing) {
      target.planned = false
      return
    }
    const ramp = target.ramp
    if (ramp.total === 0 || !this.started || this.stepped(target)) {
      // A jump: as `setStageParam`, latches counted. A ramp still listed ends in the next `run`.
      const nodes = target.nodes
      for (let n = 0; n < nodes.length; n++) setNodeParam(nodes[n] as RunningNode, target.param, io, 0)
      ramp.hold(io, 0)
      target.carry = 0
      return
    }
    if (value !== ramp.state[RAMP_TO]) this.mapControl(target)
    ramp.set(io, 0, true)
    target.carry = 0
    // A routed parameter's stored value is its table's base once the ramp is over; while it runs the ramp is the base.
    const tables = target.tables
    for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).setBaseAt(io, 0)
    this.list(target)
  }

  /** A control's value while its own step is above 0: a count, which jumps (ADR-0005 `smoothMs`). */
  private stepped(target: ParamTarget): boolean {
    const step = target.stepParam
    return step >= 0 && ((target.nodes[0] as RunningNode).values[step] as number) > 0
  }

  /** A control's value takes the instance's own range and curve as its knob for the ramp that starts now (a running one keeps its own). */
  private mapControl(target: ParamTarget): void {
    const range = target.range
    if (range !== null) controlScaleAt(target.scale, (target.nodes[0] as RunningNode).values, range[0] as number, range[1] as number, range[2] as number)
  }

  private list(target: ParamTarget): void {
    if (target.ramp.active && !target.listed) {
      target.listed = true
      this.ramps[this.rampCount++] = target
    }
  }

  /**
   * A lane that stops inside the planning horizon of the coming block hands its value back (ADR-0004 "Rates and smoothing" rule
   * 4): `values[0]` is where it left the value, `values[1]` the value handed back, `values[2]` the frame of that horizon (from its
   * start, which is the coming block's) the ramp starts after; `carry` the frames from that start whose curves carry the ramp
   * (`peekAt` gives them): up to the next frame a lane writes on the parameter in the horizon, or its end. Past a lane's frame the
   * ramp is over and the value follows the curve, as under any curve; with no lane after it, the ramp runs on in the blocks after.
   * At once for a parameter that jumps, and before the graph's first block unless the lane wrote frames of it first; nothing for one with no ramp of its own (a bound one, an unknown id): its curve takes the
   * value at once. Values that are not finite numbers are ignored.
   */
  handBackAt(nodeId: string, paramId: string, values: Float64Array, carry: number): void {
    const target = this.targets.get(nodeId)?.get(paramId)
    const from = values[0] as number
    const value = values[1] as number
    if (target === undefined || value - value !== 0 || from - from !== 0) return
    const ramp = target.ramp
    this.mapControl(target)
    // After a frame of the lane's in the coming block the parameter has a value to ramp from, in the graph's first block too: the engine
    // plans a whole block before it mixes it (I4a decision 13).
    ramp.handBack(values, ramp.total > 0 && (this.started || (values[2] as number) > 0) && !this.stepped(target))
    const tables = target.tables
    for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).setBaseAt(values, 1)
    target.carry = ramp.active ? carry : 0
    this.list(target)
  }

  /**
   * The frames a parameter's ramp plays `ahead` frames into the coming block, into `into[at, at + count)`, without moving it on;
   * false, writing nothing, when no ramp runs.
   */
  peekAt(nodeId: string, paramId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    const target = this.targets.get(nodeId)?.get(paramId)
    if (target === undefined || !target.ramp.active) return false
    target.ramp.peek64(into, at, ahead, count)
    return true
  }

  /**
   * A route's depth set by command (`track/setRouteDepth`, I2 decision 9), by its wire's id, for every instance: the route's
   * contribution ramps to it over its parameter's `smoothMs`, at block rate as at audio rate (ADR-0004 "Rates and smoothing"
   * rule 4); at once before the graph's first block, and on a parameter that jumps. Clamped to −1..1; a value that is not a
   * finite number is ignored, as is an unknown wire.
   */
  setRouteDepth(wireId: string, depth: number): void {
    const io = this.io
    io[0] = depth
    this.setRouteDepthAt(wireId, io)
  }

  /** `setRouteDepth` with the depth in `values[0]`. */
  setRouteDepthAt(wireId: string, values: Float64Array): void {
    const target = this.routes.get(wireId)
    const depth = values[0] as number
    if (!target || depth - depth !== 0) return
    if (target.shared && this.sharing) {
      target.planned = false
      return
    }
    const io = this.io
    io[0] = depth < -1 ? -1 : depth > 1 ? 1 : depth
    const ramp = target.ramp
    if (ramp.total === 0 || !this.started) {
      const tables = target.tables
      for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).depths[target.index] = io[0] as number
      ramp.hold(io, 0)
      return
    }
    ramp.set(io, 0, true)
    if (ramp.active && !target.listed) {
      target.listed = true
      this.depthRamps[this.depthRampCount++] = target
    }
  }

  /**
   * Before the graph's stages run a block of `frames`: the value under each curve follows it (where a later ramp starts), and
   * every ramp writes its frames for the block and hands them to every instance. Allocates nothing.
   */
  run(frames: number): void {
    this.runTargets(frames, 0, EVERY_TARGET)
  }

  /**
   * An instrument that splits a block at its own events (I4a decision 13): before its global and voice stages render the segment of
   * `frames` frames from `offset`, those stages' targets run as `run` runs a block of that length, each curve read from `offset` (a
   * plain parameter's into its buffer, a routed one's into its `part`), as a render of that segment alone would. The shared stage's
   * run the whole block (`runWhole`). Allocates nothing.
   */
  runSegment(offset: number, frames: number): void {
    for (let t = 0; t < this.activeCount; t++) {
      const target = this.active[t] as ParamTarget
      const curve = target.curve
      if (curve === null || target.whole || target.switch) continue
      const { param, nodes } = target
      if (target.copies) {
        const buffer = target.buffer
        for (let i = 0; i < frames; i++) buffer[i] = curve[offset + i] as number
        continue
      }
      const part = target.part
      for (let i = 0; i < frames; i++) part[i] = curve[offset + i] as number
      for (let n = 0; n < nodes.length; n++) (nodes[n] as RunningNode).curves[param] = part
    }
    this.runTargets(frames, offset, SPLIT_TARGETS)
  }

  /** The shared stage's targets for the whole block of a split instrument (`runSegment`). */
  runWhole(frames: number): void {
    this.runTargets(frames, 0, WHOLE_TARGETS)
  }

  /** `run` over the targets `which` names, each curve's frames read from `offset`. */
  private runTargets(frames: number, offset: number, which: number): void {
    this.started = true
    const io = this.io
    for (let t = 0; t < this.activeCount; t++) {
      const target = this.active[t] as ParamTarget
      const curve = target.curve
      if (curve === null || !takes(which, target.whole)) continue
      if (target.switch) {
        // A switch's curve: its frames of this block (or segment) into the switch's state, where it is read.
        const nodes = target.nodes
        for (let n = 0; n < nodes.length; n++) curveEnds(nodes[n] as RunningNode, curve, offset, frames)
        continue
      }
      if (target.carry >= frames) {
        // The curve carries the ramp's frames (a lane handed its value back in this horizon): the ramp moves on under it.
        target.ramp.skip(frames)
        target.carry -= frames
        target.carried = true
        continue
      }
      // A lane writes on the parameter inside this block (or none carries it): the ramp is over, the value follows the curve.
      target.carry = 0
      // The curve's last finite frame, as the node is left holding it (float32): a ramp under the curve is over.
      for (let i = frames - 1; i >= 0; i--) {
        const last = curve[offset + i] as number
        if (last - last === 0) {
          io[0] = Math.fround(last)
          target.ramp.hold(io, 0)
          break
        }
      }
    }
    const ramps = this.ramps
    for (let r = 0; r < this.rampCount; ) {
      const target = ramps[r] as ParamTarget
      if (!takes(which, target.whole) || this.follow(target, frames)) r++
      else {
        target.listed = false
        ramps[r] = ramps[--this.rampCount] as ParamTarget
      }
    }
    const depths = this.depthRamps
    for (let r = 0; r < this.depthRampCount; ) {
      const target = depths[r] as RouteTarget
      if (!takes(which, target.whole) || this.followDepth(target, frames)) r++
      else {
        target.listed = false
        depths[r] = depths[--this.depthRampCount] as RouteTarget
      }
    }
  }

  /** One block of a parameter's ramp, handed to every instance; false once it is over, with the value left at its end. */
  private follow(target: ParamTarget, frames: number): boolean {
    const ramp = target.ramp
    const param = target.param
    const tables = target.tables
    if (target.active) {
      if (target.carried) {
        target.carried = false
        return ramp.active
      }
      // A curve took the parameter over: its buffer is the curve's now.
      target.carry = 0
      for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).ramp = null
      return false
    }
    target.carry = 0
    const nodes = target.nodes
    const start = ramp.state[RAMP_HELD] as number
    if (!target.copies) {
      if (ramp.active && ramp.fill64(target.lane, frames)) {
        for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).ramp = target.lane
        return true
      }
      // Over: the base is the stored value itself, not the ramp's float32 last frame.
      for (let t = 0; t < tables.length; t++) {
        const table = tables[t] as RunningTable
        table.ramp = null
        table.setBaseAt(ramp.state, RAMP_TO)
      }
      return false
    }
    if (ramp.active && ramp.fill32(target.buffer, frames)) {
      const buffer = target.buffer
      for (let n = 0; n < nodes.length; n++) {
        const node = nodes[n] as RunningNode
        node.values[param] = start
        node.buffers[param] = buffer
      }
      return true
    }
    const end = ramp.state[RAMP_TO] as number
    for (let n = 0; n < nodes.length; n++) {
      const node = nodes[n] as RunningNode
      node.values[param] = end
      node.buffers[param] = null
    }
    return false
  }

  /** One block of a route depth's ramp; false once it is over, with the depth at its end. */
  private followDepth(target: RouteTarget, frames: number): boolean {
    const ramp = target.ramp
    const tables = target.tables
    const index = target.index
    const wrote = ramp.active && (target.audio ? ramp.fill64(target.lane, frames) : ramp.skip(frames))
    if (wrote) {
      // The depth at the block's last frame: what a block-rate parameter reads, and where an audio-rate one ends.
      const end = ramp.state[RAMP_HELD] as number
      for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).depths[index] = end
      if (target.audio && !target.laned) {
        target.laned = true
        for (let t = 0; t < tables.length; t++) {
          const table = tables[t] as RunningTable
          table.depthLanes[index] = target.lane
          table.rampingDepths++
        }
      }
      return true
    }
    const end = ramp.state[RAMP_TO] as number
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t] as RunningTable
      table.depths[index] = end
      if (target.laned) {
        table.depthLanes[index] = null
        table.rampingDepths--
      }
    }
    target.laned = false
    return false
  }
}
