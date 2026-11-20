/*
 * The builds of new plans (ADR-0010 rule 2): each owner of a graph (a track's instrument and its insert graph, a bus's, the
 * master's) has at most one pending build, which places a plan's nodes beside the running graph within a budget of work per block,
 * and is installed at a block's edge once it is ready, while the running graph plays on until then.
 */

/** One graph being built for its owner. */
export interface PendingBuild {
  /** Places nodes within `budget` units, `alone` letting a node bigger than the budget go alone (`GraphBuild.advance`); returns the units placed. */
  advance(budget: number, alone: boolean): number
  /** The units the last `advance` placed, whether it returned or threw. */
  readonly lastPlaced: number
  readonly ready: boolean
  /** Puts the built graph in its owner's place: at a block's edge, once ready. */
  install(): void
  /** Forgets the build without installing it: replaced by its owner's next one, its owner gone, or `failed` while placed in a block. */
  drop(failed?: boolean): void
}

/**
 * The work a block may place while the engine renders in the worklet (`Engine.setBuildBudget`), in units of a light node's place in
 * a stage (`NodeDefinition.buildUnits`). Fixed here, from the slice harness's measurements (`tests/harness/cpu-build-slices.ts`), so that a slice of the flagship
 * voice's build stays under 0.3 ms on the reference machine (I4a decision 3).
 */
export const BUILD_UNITS_PER_BLOCK = 48

/** What the builds did at the last block's edge, and how many wait. */
export interface BuildCounters {
  /** Builds waiting to be placed or installed. */
  readonly count: number
  readonly lastUnits: number
  readonly lastInstalls: number
  readonly failures: number
  /** Slices taken (`step` calls) since the engine was made. */
  readonly steps: number
}

/**
 * The pending builds of an engine and its budget. With no budget (the default: before the worklet has prepared, in a bounce, in the
 * tests) a build is made and installed where it starts, inside the command (I4a decision 5). With one, `step` runs at every block's
 * edge: it places at most the budget's units across the pending builds, in the order they started, and installs each one that is
 * ready, before the block renders.
 */
export class GraphBuilds implements BuildCounters {
  private budget = Number.POSITIVE_INFINITY
  private readonly pending: PendingBuild[] = []
  /** Units the last `step` placed (a counter for the tests and the harness). */
  lastUnits = 0
  /** Builds installed by the last `step`. */
  lastInstalls = 0
  /** Builds dropped because placing or installing them threw: the running graph plays on. */
  failures = 0
  steps = 0

  /** Units of work per block; null (or not a positive number) for no budget, which builds every pending build at the next `step`. */
  setBudget(units: number | null): void {
    this.budget = units !== null && units > 0 ? units : Number.POSITIVE_INFINITY
  }

  /** The builds waiting to be placed or installed. */
  get count(): number {
    return this.pending.length
  }

  /**
   * Starts `build` in place of `replaced`, its owner's pending build (null for none), which is dropped: the latest command wins.
   * With no budget the build is made and installed now.
   */
  start(build: PendingBuild, replaced: PendingBuild | null): void {
    if (replaced !== null) this.remove(replaced)
    if (this.budget === Number.POSITIVE_INFINITY) {
      // A build that throws is forgotten, so its owner keeps no pending build (and keeps no set for it), then the error goes on.
      try {
        build.advance(Number.POSITIVE_INFINITY, true)
        build.install()
      } catch (error) {
        build.drop()
        throw error
      }
      return
    }
    this.pending.push(build)
  }

  /** Drops a pending build (its owner is gone or has started another). */
  remove(build: PendingBuild): void {
    const at = this.pending.indexOf(build)
    if (at >= 0) this.pending.splice(at, 1)
    build.drop()
  }

  /**
   * At a block's edge: places up to the budget's units, the builds in the order they started (one whose next node doesn't fit
   * waits, and the next build may place a smaller one; the block's first node goes alone when it is bigger than the budget), and
   * installs each build that is ready. Allocates nothing when nothing is pending. Returns the builds installed.
   */
  step(): number {
    const pending = this.pending
    this.steps++
    this.lastUnits = 0
    this.lastInstalls = 0
    if (pending.length === 0) return 0
    let placed = 0
    let installed = 0
    for (let i = 0; i < pending.length;) {
      const left = this.budget - placed
      if (left <= 0) break
      const build = pending[i] as PendingBuild
      let advanced = false
      try {
        placed += build.advance(left, placed === 0)
        advanced = true
        if (!build.ready) {
          i++
          continue
        }
        pending.splice(i, 1)
        build.install()
        installed++
      } catch {
        // A node that throws in `create` (or a graph that can't be assembled) loses its build; the owner keeps what runs. What the
        // build placed before it threw was work done in this block.
        if (!advanced) placed += build.lastPlaced
        const at = pending.indexOf(build)
        if (at >= 0) pending.splice(at, 1)
        build.drop(true)
        this.failures++
      }
    }
    this.lastUnits = placed
    this.lastInstalls = installed
    return installed
  }
}
