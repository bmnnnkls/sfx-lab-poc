import type { GraphBuild } from '../instrument'
import type { PendingBuild } from './graph-builds'

/**
 * An owner's build of one graph (`GraphBuild`) for `GraphBuilds`: what installs it, what forgets it when it is dropped (before its
 * install, or after it while its parts after the install are made: `GraphBuild.installed` tells), and what is told when it is finished.
 */
export class PendingGraph implements PendingBuild {
  constructor(
    readonly build: GraphBuild,
    private readonly installer: () => void,
    /** `failed`: the build threw while it was placed or installed. */
    private readonly dropper: (failed: boolean) => void,
    /** Every part made, those after the install too (an instrument's other voices, ADR-0010 rule 2). */
    private readonly finisher?: () => void,
  ) {}

  advance(budget: number, alone: boolean): number {
    return this.build.advance(budget, alone)
  }

  get lastPlaced(): number {
    return this.build.lastPlaced
  }

  get ready(): boolean {
    return this.build.ready
  }

  get waiting(): boolean {
    return this.build.waiting
  }

  get finished(): boolean {
    return this.build.finished
  }

  get installed(): boolean {
    return this.build.installed
  }

  install(): void {
    this.installer()
    this.build.installed = true
  }

  finish(): void {
    this.finisher?.()
  }

  drop(failed = false): void {
    this.dropper(failed)
  }
}
