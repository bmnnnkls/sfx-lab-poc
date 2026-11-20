import type { GraphBuild } from '../instrument'
import type { PendingBuild } from './graph-builds'

/** An owner's build of one graph (`GraphBuild`) for `GraphBuilds`: what installs it, and what forgets it when it is dropped. */
export class PendingGraph implements PendingBuild {
  constructor(
    readonly build: GraphBuild,
    private readonly installer: () => void,
    /** `failed`: the build threw while it was placed or installed. */
    private readonly dropper: (failed: boolean) => void,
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

  install(): void {
    this.installer()
  }

  drop(failed = false): void {
    this.dropper(failed)
  }
}
