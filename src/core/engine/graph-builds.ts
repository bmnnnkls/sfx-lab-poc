/*
 * The builds of new plans (ADR-0010 rule 2): each owner of a graph (a track's instrument and its insert graph, a bus's, the
 * master's) has at most one pending build, which places a plan's nodes beside the running graph within a budget of work per block,
 * and is installed at a block's edge once it is ready, while the running graph plays on until then. An install waits, ready, until
 * its owner's output has faded when it ducks, and until the inputs it changes of kept nodes that keep their input in their state have
 * faded down, ducked or not (ADR-0010 rule 3): at a later edge, budget or not. A build with parts after its install (an instrument's
 * other voices, I4a decision 11) stays in the list after it, its parts placed within the same budget, until it is finished.
 */

/** One graph being built for its owner. */
export interface PendingBuild {
  /** Places nodes within `budget` units, `alone` letting a node bigger than the budget go alone (`GraphBuild.advance`); returns the units placed. */
  advance(budget: number, alone: boolean): number
  /** The units the last `advance` placed, whether it returned or threw. */
  readonly lastPlaced: number
  /** Installed by the next `advance`: every part made, its gate (if any) open. */
  readonly ready: boolean
  /** Every part made but the install, which waits for its owner's duck or its inputs' fades down (ADR-0010 rule 3). Absent: never waits. */
  readonly waiting?: boolean
  /** Every part made, those after the install too (an instrument's other voices). Absent: the install finishes the build. */
  readonly finished?: boolean
  /** Installed, with parts left after the install (`finished` false): those take what the builds not installed leave of a block's budget. */
  readonly installed?: boolean
  /** Puts the built graph in its owner's place: at a block's edge, once ready. */
  install(): void
  /** Told when the build leaves the list finished after its install. */
  finish?(): void
  /** Forgets the build without installing it: replaced by its owner's next one, its owner gone, or `failed` while placed in a block. */
  drop(failed?: boolean): void
}

/** The build's install waits for its owner's duck (read through a call: `advance` changes it). */
const isWaiting = (build: PendingBuild): boolean => build.waiting === true

/** The build is installed and makes its parts after the install (read through a call). */
const isAfter = (build: PendingBuild): boolean => build.installed === true


/**
 * The work a block may place while the engine renders in the worklet (`Engine.setBuildBudget`), in units of a light node's place in
 * a stage (`NodeDefinition.buildUnits`). Fixed here, from the slice harness's measurements (`tests/harness/cpu-build-slices.ts`), so that a slice of the flagship
 * voice's build has a p99 of 0.3 ms on the reference machine (I4a decision 3); it reads about 0.19. On the shipped content the p99 is
 * about 0.6 ms, accepted for now (BACKLOG X31).
 */
export const BUILD_UNITS_PER_BLOCK = 48

/** What the builds did at the last block's edge, and how many wait. */
export interface BuildCounters {
  /** Builds waiting to be placed or installed. */
  readonly count: number
  readonly lastUnits: number
  readonly lastInstalls: number
  /** Builds whose install began at the last block's edge: installed there, or their owner's output starting to duck before it. */
  readonly lastInstallsBegun: number
  readonly failures: number
  /** Installs that couldn't be matched by identity and replaced their graph whole, ending its notes (ADR-0010 rule 3's fallback). */
  readonly fallbacks: number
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
  lastInstallsBegun = 0
  /** Builds dropped because placing or installing them threw: the running graph plays on. */
  failures = 0
  fallbacks = 0
  steps = 0

  /** An owner installed a build as a whole replacement where it meant to install by identity (counted for the status). */
  fallback(): void {
    this.fallbacks++
  }

  /** Units of work per block; null (or not a positive number) for no budget, which builds every pending build at the next `step`. */
  setBudget(units: number | null): void {
    this.budget = units !== null && units > 0 ? units : Number.POSITIVE_INFINITY
  }

  /** The builds waiting to be placed or installed. */
  get count(): number {
    return this.pending.length
  }

  /**
   * Starts `build` in place of `replaced`, its owner's pending build (null for none; or the build of its running graph's parts after
   * the install), which is dropped: the latest command wins. With no budget the build is made now, and installed now (and finished,
   * the parts after the install too) unless its install waits for a duck or a fade down: then at a later block's edge.
   */
  start(build: PendingBuild, replaced: PendingBuild | null): void {
    if (replaced !== null) this.remove(replaced)
    if (this.budget === Number.POSITIVE_INFINITY) {
      // A build that throws is forgotten, so its owner keeps no pending build (and keeps no set for it), then the error goes on.
      try {
        build.advance(Number.POSITIVE_INFINITY, true)
        if (build.ready) {
          build.install()
          build.advance(Number.POSITIVE_INFINITY, true)
          build.finish?.()
          return
        }
        if (isWaiting(build)) this.begunInCommands++
      } catch (error) {
        build.drop()
        throw error
      }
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
   * At a block's edge: first installs each build whose install waited for its owner's duck and may now go, its units counted even past
   * the budget; then places up to the budget's units, the builds in the order they started (one whose next node doesn't fit waits, and
   * the next build may place a smaller one; the block's first node goes alone when it is bigger than the budget), and installs each
   * build that is ready; then, with what is left, the parts after the installs (an instrument's other voices). Allocates nothing when
   * nothing is pending. Returns the builds installed.
   */
  step(): number {
    const pending = this.pending
    this.steps++
    this.lastUnits = 0
    this.lastInstalls = 0
    this.lastInstallsBegun = this.begunInCommands
    this.begunInCommands = 0
    if (pending.length === 0) return 0
    this.placed = 0
    this.installed = 0
    // First the installs that wait for a duck (ADR-0010 rule 3): once their owner's output is silent they happen at this edge, whatever
    // the other builds want of the budget, and even past it (an install is one step), so a dip lasts 10 ms and at most a block more.
    // Their parts after the install wait for the slices below, so the installs that go together share one block's budget.
    for (let i = 0; i < pending.length;) if (!isWaiting(pending[i] as PendingBuild) || !this.take(i, true, false)) i++
    // Then the slices, the builds in the order they started; the parts after an install last, with what the others leave (an instrument's
    // other voices do not hold back another graph's install, a new track's insert graph among them).
    for (let i = 0; i < pending.length;) {
      if (this.budget - this.placed <= 0) break
      const build = pending[i] as PendingBuild
      if (isWaiting(build) || isAfter(build) || !this.take(i, this.placed === 0, false)) i++
    }
    for (let i = 0; i < pending.length;) {
      if (this.budget - this.placed <= 0) break
      if (!isAfter(pending[i] as PendingBuild) || !this.take(i, this.placed === 0)) i++
    }
    this.lastUnits = this.placed
    this.lastInstalls = this.installed
    return this.installed
  }

  /** Units placed and builds installed by the `step` under way. */
  private placed = 0
  private installed = 0
  /** Installs that began to wait (a duck, a fade down) inside a command (no budget), counted in the next `step`'s `lastInstallsBegun`. */
  private begunInCommands = 0

  /**
   * Advances pending build `i` within what is left of the budget (`alone`: its next step may go though it is bigger), and installs it
   * when it is ready, then, with `rest`, places its parts after the install in what is left; or drops it when it throws. Returns
   * whether it left the list: finished, or dropped.
   */
  private take(i: number, alone: boolean, rest = true): boolean {
    const pending = this.pending
    const build = pending[i] as PendingBuild
    let advanced = true
    const waited = isWaiting(build)
    try {
      advanced = false
      this.placed += build.advance(this.budget - this.placed, alone)
      advanced = true
      if (!waited && (isWaiting(build) || build.ready)) this.lastInstallsBegun++
      if (build.ready) {
        build.install()
        this.installed++
        // Its parts after the install (an instrument's other voices), in what is left of the budget with `rest`; without, none (a build
        // with no such parts is finished by this call, which places nothing).
        advanced = false
        this.placed += build.advance(rest ? this.budget - this.placed : 0, false)
        advanced = true
        if (build.finished === false) return false
      } else if (build.finished !== true) {
        // Not installed yet, or installed with parts left: it stays.
        return false
      }
      pending.splice(pending.indexOf(build), 1)
      build.finish?.()
      return true
    } catch {
      // A node that throws in `create` (or a graph that can't be assembled) loses its build; the owner keeps what runs. What the
      // build placed before it threw was work done in this block.
      if (!advanced) this.placed += build.lastPlaced
      const at = pending.indexOf(build)
      if (at >= 0) pending.splice(at, 1)
      build.drop(true)
      this.failures++
      return true
    }
  }
}
