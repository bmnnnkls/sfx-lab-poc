import type { PowerSource } from '../instrument'

/** A part's state as the patcher draws it (ADR-0008 rule 21; I4b decision 24): one byte per node and per module use of the watched owner's graphs. */
export const POWER_RUNNING = 0
/** Switched off: by its own `active`, or inside a module use that is off (rule 13). */
export const POWER_OFF = 1
/** Bypassed: by its own `whenInactive`, or inside a module use that is bypassed (rule 18). */
export const POWER_BYPASS = 2
/** Dormant from its creation: no path to a sink, a `sideEffects` node or the switch of a heard part (rule 7, static). */
export const POWER_UNHEARD = 3
/** Dormant: nothing running listens (rule 7): every reader off, dormant, or a routing node not reading it now. */
export const POWER_UNREAD = 4
/** Dormant: nothing arrives (rule 8): its wired audio inputs silent because what writes them does not run. */
export const POWER_UNFED = 5
/** Asleep: its wired audio inputs silent with a quiet cause, its tail passed (rule 9). */
export const POWER_SLEEPING = 6
/** A voice-stage part while no voice sounds. */
export const POWER_IDLE = 7

export type PowerCode = typeof POWER_RUNNING | typeof POWER_OFF | typeof POWER_BYPASS | typeof POWER_UNHEARD | typeof POWER_UNREAD | typeof POWER_UNFED | typeof POWER_SLEEPING | typeof POWER_IDLE

/**
 * The per-node state of the watched owner's graphs (`engine/watchParams`), as the status carries it: one code per key, in the
 * order of `keys`, as the last block left them. Present whenever `EngineStatus.effective` is.
 */
export interface PowerStatus {
  /** The owner watched: a track's, a group bus's or `master`. */
  readonly owner: string
  /** One more whenever `keys` change: a change of the watched owner or of one of its graphs. */
  readonly revision: number
  /** The parts' keys (`powerNodeKey`), present only in the first report of a revision. */
  readonly keys?: readonly string[]
  /** One `PowerCode` per key. */
  readonly codes: Uint8Array
}

/**
 * What the engine keeps to build `PowerStatus` and what it reuses between reports, as `EffectiveReport` does for the effective values:
 * the keys worked out again, and the revision raised, only when the owner or one of its graphs is not the one before.
 */
export class PowerReport {
  private owner: string | null = null
  private patch: PowerSource | null = null
  private fx: PowerSource | null = null
  private keys: readonly string[] = []
  private pending = true
  /** The record `read` hands out, the same object every time: `keys` is set while they are pending and `codes` is rewritten in place. */
  private readonly status: { owner: string; revision: number; keys: readonly string[] | undefined; codes: Uint8Array } = { owner: '', revision: 0, keys: undefined, codes: new Uint8Array(0) }

  /** Forgets the graphs: the next owner watched, or this one again, reports its keys anew. */
  clear(): void {
    this.owner = null
    this.patch = null
    this.fx = null
  }

  /**
   * The report for `owner`'s graphs (the instrument's patch, if it has one, and the insert graph) as the last block left them. A
   * report between two changes of the owner or its graphs allocates nothing, whatever the number of parts. The record is reused: it
   * holds until the next call.
   */
  read(owner: string, patch: PowerSource | null, fx: PowerSource): PowerStatus {
    const status = this.status
    if (owner !== this.owner || patch !== this.patch || fx !== this.fx) this.rebuild(owner, patch, fx)
    const at = patch === null ? 0 : patch.readPower(status.codes, 0)
    fx.readPower(status.codes, at)
    status.keys = this.pending ? this.keys : undefined
    this.pending = false
    return status
  }

  private rebuild(owner: string, patch: PowerSource | null, fx: PowerSource): void {
    const keys: string[] = []
    patch?.powerKeys('patch', keys)
    fx.powerKeys('fx', keys)
    this.owner = owner
    this.patch = patch
    this.fx = fx
    this.keys = keys
    this.pending = true
    this.status.owner = owner
    this.status.revision++
    this.status.codes = new Uint8Array(keys.length)
  }
}
