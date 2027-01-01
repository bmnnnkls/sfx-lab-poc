import { Automation, type KeptAutomation } from './automation'
import type { RunningStage } from './executor'
import type { PlanStage } from './plan'
import type { BufferPool, PlanBuffer } from './pool'

/** One part of a build, made in steps: a stage's nodes one at a time, a voice's assembly, the automation over the instances. */
export interface BuildPart {
  /** Units of the whole part. */
  readonly units: number
  readonly done: boolean
  /** Units of the next step. */
  readonly nextUnits: number
  step(): void
}

/**
 * Instances of a node per unit of work where the work grows with the instances and not with what each one makes: wiring a node's
 * automation over its copies. Measured by the slice harness (`tests/harness/cpu-build-slices.ts`, `build/install/...`).
 */
export const INSTANCES_PER_UNIT = 32

/** A part of one step, `fn`, of `units`. */
export class CallPart implements BuildPart {
  done = false

  constructor(
    readonly units: number,
    private readonly fn: () => void,
  ) {}

  get nextUnits(): number {
    return this.units
  }

  step(): void {
    this.fn()
    this.done = true
  }
}

/**
 * A stage whose nodes' automation a build wires: its plan, its copies (one outside a voice stage), and its running stages once made;
 * with `keep`, built over a running graph's (an install by identity), whose ramps its kept nodes carry on.
 */
export interface AutomatedStage {
  readonly plan: PlanStage
  readonly copies: number
  readonly running: () => readonly RunningStage[]
  readonly keep?: KeptAutomation | null
  /** The stage runs the whole block when its instrument splits the others at its own events (the shared stage; I4a decision 13). */
  readonly whole?: boolean
}

/**
 * A graph's automation (`Automation`) wired over its instances, a few nodes a step: the nodes in order, each step as many as make up
 * `INSTANCES_PER_UNIT` instances (one unit), or one node of more copies alone (a unit per `INSTANCES_PER_UNIT` of them). The same
 * targets, made in the same order, as `new Automation(stages, …)` makes at once. `seal` it after its last step.
 */
export class AutomationPart implements BuildPart {
  /** Each step's stage, first and last node (exclusive), and units. */
  private readonly chunks: ReadonlyArray<{ readonly stage: number; readonly from: number; readonly to: number; readonly units: number }>
  private chunk = 0
  /** Stages whose running instances are added (`Automation.addStages`), in order. */
  private added = 0
  readonly units: number

  constructor(
    readonly automation: Automation,
    private readonly stages: readonly AutomatedStage[],
    private readonly buffers: readonly PlanBuffer[],
    private readonly pool: BufferPool,
  ) {
    const chunks: Array<{ stage: number; from: number; to: number; units: number }> = []
    stages.forEach(({ plan, copies }, stage) => {
      let from = 0
      while (from < plan.nodes.length) {
        let to = from + 1
        if (copies < INSTANCES_PER_UNIT) while (to < plan.nodes.length && (to - from + 1) * copies <= INSTANCES_PER_UNIT) to++
        chunks.push({ stage, from, to, units: Math.max(1, Math.ceil(((to - from) * copies) / INSTANCES_PER_UNIT)) })
        from = to
      }
    })
    this.chunks = chunks
    this.units = chunks.reduce((sum, chunk) => sum + chunk.units, 0)
  }

  get done(): boolean {
    return this.chunk >= this.chunks.length
  }

  get nextUnits(): number {
    return (this.chunks[this.chunk] as { units: number }).units
  }

  step(): void {
    const { stage, from, to } = this.chunks[this.chunk++] as { stage: number; from: number; to: number }
    this.addStagesTo(stage)
    const { plan, running, keep, whole } = this.stages[stage] as AutomatedStage
    const instances = running()
    for (let index = from; index < to; index++) this.automation.addNode(plan.nodes[index]!, index, instances, this.buffers, this.pool, keep ?? null, whole === true)
    // The stage's uses after its last node (`Automation.addScopes`).
    if (to === plan.nodes.length) this.automation.addScopes(instances)
  }

  /** Every stage's running instances added, the empty ones too, and the automation's lists made: after the last step. */
  seal(): void {
    this.addStagesTo(this.stages.length - 1)
    this.automation.seal()
  }

  private addStagesTo(stage: number): void {
    while (this.added <= stage) this.automation.addStages((this.stages[this.added++] as AutomatedStage).running())
  }
}

/** What a graph takes from outside: an instrument, an insert graph, and their builds before they are installed. */
export interface SetTarget {
  setParamAt(nodeId: string, paramId: string, values: Float64Array): void
  setRouteDepthAt(wireId: string, values: Float64Array): void
  setSample(nodeId: string, sampleId: string | null): void
}

/** The sets an owner keeps while its build is pending (`KeptSets`), which the build plays onto what it has made, one a step. */
export interface SetSource {
  readonly count: number
  /** Plays the earliest kept set onto `target` and forgets it. */
  playNext(target: SetTarget): void
}

/**
 * Copies of a node per unit of a set played onto a new graph: a set jumps every instance of its node at once (ADR-0004 "Rates and
 * smoothing" rule 4), so a voice node's set costs with the copies. Measured by the slice harness (`build/replay/...`).
 */
export const SET_COPIES_PER_UNIT = 64

/** The units of one set played onto a graph whose nodes have at most `copies` instances. */
export const setUnits = (copies: number): number => 1 + Math.floor(copies / SET_COPIES_PER_UNIT)

/**
 * The sets made during the build, played onto what it has made a set a step, after its automation is wired: before the graph's first
 * block, where a set jumps, as it would at the install. It plays as many as were kept when the build reached it, so sets streaming
 * faster than it plays them can't put the install off; those kept after are played at the install, which counts them
 * (`InstallPart`; kept sets are coalesced, so they are at most the plan's targets).
 */
class ReplayPart implements BuildPart {
  source: SetSource | null = null
  readonly units = 0
  /** Sets left to play of those kept when the build reached the part; −1 before. */
  private left = -1

  constructor(
    private readonly target: SetTarget,
    readonly perSet: number,
  ) {}

  get done(): boolean {
    const source = this.source
    if (source === null) return true
    if (this.left < 0) this.left = source.count
    return this.left === 0 || source.count === 0
  }

  get nextUnits(): number {
    return this.perSet
  }

  step(): void {
    ;(this.source as SetSource).playNext(this.target)
    this.left--
  }
}

/**
 * The work of the install itself, counted as the build's last step so the block that installs it pays for it within the budget:
 * putting the graph in its owner's place (an instrument's voice pool) and playing the sets kept since the build played them.
 */
class InstallPart implements BuildPart {
  done = false

  constructor(
    private readonly base: number,
    private readonly extra: () => number,
  ) {}

  get units(): number {
    return this.base
  }

  get nextUnits(): number {
    return this.base + this.extra()
  }

  step(): void {
    this.done = true
  }
}

/**
 * A plan being instantiated beside the running graph (ADR-0010 rule 2): its own buffer pool (one `ArrayBuffer`, ADR-0005), its parts
 * (the stages, made node by node, the voices, the automation over every instance, the views) and a cursor over them. `advance` takes
 * steps in order within a budget of work, in units (a light node's place in a stage is one; `nodeUnits`), so a build can be spread
 * over render quanta; with no budget (`Infinity`) it takes them all. The graph it builds (`Instrument`, `FxGraph`) is made from it once
 * it is `ready`, by an install whose own work (`install` units) is its step; before it, the sets its owner kept meanwhile are
 * played onto what it has made (`replayFrom`). The install waits at its `gate` (`reached`: every other part made) while the gate says
 * no: its owner holds it there until the inputs it changes of kept nodes that keep their input in their state have faded down, and,
 * when it ducks, until its output has faded too (ADR-0010 rule 3, I4a decision 8). Work its install waits for that can come back while
 * it waits (`before`: an instrument's voices that start to sound) is taken first.
 *
 * Parts after the install (`rest`: an instrument's other voices, built in the background, ADR-0010 rule 2 and I4a decision 11) are
 * taken by the `advance` calls after it, within the same budget, into the graph that runs: the call that takes the install stops there,
 * so its owner installs before any of them. The build is `finished` when they are made too.
 */
export class GraphBuild {
  private readonly parts: readonly BuildPart[]
  private readonly installPart: BuildPart
  /**
   * Asked when the install is the next step, and at every `advance` after while it says no; null lets the install through at once.
   * Asking it places nothing.
   */
  gate: (() => boolean) | null = null
  /** The part being made: its index in `parts`. */
  private part = 0
  /** Units of the whole build, the sets kept during it left out (`replayFrom`). */
  readonly total: number
  /** Units placed so far. */
  placed = 0
  private readonly replay: ReplayPart

  constructor(
    /** The build's buffers: every stage's views are into it. */
    readonly pool: BufferPool,
    parts: readonly BuildPart[],
    /** The units of the install's own work. */
    install: number,
    /** What the sets kept during the build are played onto (the build's own automation and stages), and the units of one. */
    target: SetTarget,
    perSet: number,
    /** The parts made after the install, into the graph that runs. */
    rest: readonly BuildPart[] = [],
    /** Work the install waits for that can come back after its part was made (`before`). */
    before: BuildPart | null = null,
  ) {
    this.replay = new ReplayPart(target, perSet)
    this.installPart = new InstallPart(install, () => (this.replay.source?.count ?? 0) * perSet)
    this.parts = [...parts, this.replay, this.installPart, ...rest]
    this.total = this.parts.reduce((sum, part) => sum + part.units, 0)
    this.setTarget = target
    this.before = before
  }

  /** Work the install waits for that can come back while it waits: taken at the install, before its gate is asked. */
  private readonly before: BuildPart | null

  /** Its owner has installed it (`Instrument`, `PendingGraph`): it is no longer `ready`, and what is left goes into the graph that runs. */
  installed = false

  /** What the sets kept during the build go to, those played at the install among them: the build's graph, which knows what it keeps. */
  readonly setTarget: SetTarget

  /** Its install is waiting at its gate, which said no the last time (a duck, or a kept node's input, fading): every other part is made. */
  waiting = false

  /** The sets its owner keeps while the build is pending: played onto what the build makes, a set a step, before the install. */
  replayFrom(source: SetSource): void {
    this.replay.source = source
  }

  /** Every part up to the install is made, and the install's own step taken: its owner installs it now (until then, `installed`). */
  get ready(): boolean {
    return this.installPart.done && !this.installed
  }

  /** Every part is made, those after the install too. */
  get finished(): boolean {
    return this.part >= this.parts.length
  }

  /**
   * Takes steps in order while their units fit in `budget`, and returns the units placed. A step that doesn't fit waits for the next
   * call, unless the call has placed nothing yet and `alone` is set: a single step (one node's `create`) is the smallest slice. The
   * build is `ready` in the call that takes the install's step, which stops there; the parts after it are taken by the next calls. A
   * step that throws leaves what was placed before it counted (`placed`).
   */
  advance(budget: number, alone = true): number {
    let placed = 0
    const parts = this.parts
    try {
      while (this.part < parts.length) {
        const part = parts[this.part] as BuildPart
        if (part.done) {
          this.part++
          continue
        }
        if (part === this.installPart) {
          // What the install waits for that came back (an instrument's voice that started to sound) is made first.
          const before = this.before
          if (before !== null && !before.done) {
            const units = before.nextUnits
            if (placed + units > budget && !(alone && placed === 0)) break
            before.step()
            placed += units
            continue
          }
          // The install waits while its gate says no (a duck or an input still fading), whatever the budget.
          if (this.gate !== null) {
            if (!this.gate()) {
              this.waiting = true
              break
            }
            this.waiting = false
          }
        }
        const units = part.nextUnits
        if (placed + units > budget && !(alone && placed === 0)) break
        part.step()
        placed += units
        // Its owner installs it before anything after it is made.
        if (part === this.installPart) break
      }
    } finally {
      this.placed += placed
      this.lastPlaced = placed
    }
    return placed
  }

  /** The units the last `advance` placed, whether it returned or threw. */
  lastPlaced = 0

  /** Takes every step left up to the install: the build at once, ready. Returns the build. */
  complete(): this {
    this.advance(Number.POSITIVE_INFINITY)
    return this
  }

  /** Takes every step left, those after the install too (before it is made, what they make is taken by the install). Returns the build. */
  finish(): this {
    while (!this.finished) this.advance(Number.POSITIVE_INFINITY)
    return this
  }
}

/** A new, open automation for a build's parts to wire (`AutomationPart`). */
export const openAutomation = (): Automation => new Automation([], [], undefined, true)
