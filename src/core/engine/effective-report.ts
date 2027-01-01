import type { EffectiveSource } from '../instrument'

/**
 * The effective values of the watched owner's graphs (`engine/watchParams`; ADR-0004 "Voices and visibility"), as the status
 * carries them: one float per parameter that has a binding or a route, in the order of `keys`, as the last block left them.
 */
export interface EffectiveStatus {
  /** The owner watched: a track's, a group bus's or `master`. */
  readonly owner: string
  /**
   * One more at every change of the watched owner or of one of its graphs (a patch edit that rebuilds it, a new voice count),
   * which is when `keys` change. A reader keeps the keys of the revision it has.
   */
  readonly revision: number
  /** The parameters' keys (`effectiveParamKey`), present only in the first report of a revision: they are sent once. */
  readonly keys?: readonly string[]
  /** One value per key; NaN for a voice parameter while no voice sounds. */
  readonly values: Float32Array
}

/** What the engine keeps to build `EffectiveStatus` and what it reuses between reports. */
export class EffectiveReport {
  private owner: string | null = null
  private patch: EffectiveSource | null = null
  private fx: EffectiveSource | null = null
  private keys: readonly string[] = []
  private pending = true
  /** The record `read` hands out, the same object every time: `keys` is set while they are pending and `values` is rewritten in place. */
  private readonly status: { owner: string; revision: number; keys: readonly string[] | undefined; values: Float32Array } = { owner: '', revision: 0, keys: undefined, values: new Float32Array(0) }

  /** Forgets the graphs: the next owner watched, or this one again, reports its keys anew. */
  clear(): void {
    this.owner = null
    this.patch = null
    this.fx = null
  }

  /**
   * The report for `owner`'s graphs (the instrument's patch, if it has one, and the insert graph) as the last block left them.
   * The keys are worked out again, and the revision goes up, only when the owner or one of the graphs is not the one before; a
   * report in between allocates nothing, whatever the number of parameters. The record is reused: it holds until the next call.
   */
  read(owner: string, patch: EffectiveSource | null, fx: EffectiveSource): EffectiveStatus {
    const status = this.status
    if (owner !== this.owner || patch !== this.patch || fx !== this.fx) this.rebuild(owner, patch, fx)
    let at = patch === null ? 0 : patch.readEffective(status.values, 0)
    at = fx.readEffective(status.values, at)
    status.keys = this.pending ? this.keys : undefined
    this.pending = false
    return status
  }

  private rebuild(owner: string, patch: EffectiveSource | null, fx: EffectiveSource): void {
    const keys: string[] = []
    patch?.effectiveKeys('patch', keys)
    fx.effectiveKeys('fx', keys)
    this.owner = owner
    this.patch = patch
    this.fx = fx
    this.keys = keys
    this.pending = true
    this.status.owner = owner
    this.status.revision++
    this.status.values = new Float32Array(keys.length)
  }
}
