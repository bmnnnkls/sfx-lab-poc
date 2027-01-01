import type { SetSource, SetTarget } from '../instrument'

const PARAM = 0
const DEPTH = 1
const SAMPLE = 2

/** The last set kept of one target: a parameter's value, a route's depth (`id` the wire's), or a sample (`sampleId`). */
interface KeptSet {
  readonly kind: number
  readonly nodeId: string
  readonly id: string
  readonly value: number
  readonly sampleId: string | null
}

/**
 * The sets made while a build of a graph is pending (I4a decision 6): each goes to the running graph at once, and the last one of
 * each target (a parameter, a route's depth, a node's sample) is kept here, to be played onto the new graph before its first block,
 * where a set jumps (ADR-0004 "Rates and smoothing" rule 4): by the build, a set a step (`GraphBuild.replayFrom`), and what is kept
 * after that at the install. So a knob turned during a build is heard on the old graph at once and on the new one from its first
 * block, and however many sets stream during a build, one per target is played, in the order of their last sets; a target set again
 * after it was played is played again. A set made before the build started is in its plan already. Keeping a set allocates: only while
 * a build is pending.
 */
export class KeptSets implements SetSource {
  private readonly sets = new Map<string, KeptSet>()
  private readonly io = new Float64Array(1)

  /** Targets kept. */
  get count(): number {
    return this.sets.size
  }

  /** A parameter's value set from outside, in `values[index]` (a lane handing its value back keeps the value it hands back). */
  param(nodeId: string, paramId: string, values: Float64Array, index = 0): void {
    this.keep(`p\u0000${nodeId}\u0000${paramId}`, { kind: PARAM, nodeId, id: paramId, value: values[index] as number, sampleId: null })
  }

  /** A route's depth, by its wire's id, in `values[0]`. */
  depth(wireId: string, values: Float64Array): void {
    this.keep(`d\u0000${wireId}`, { kind: DEPTH, nodeId: '', id: wireId, value: values[0] as number, sampleId: null })
  }

  sample(nodeId: string, sampleId: string | null): void {
    this.keep(`s\u0000${nodeId}`, { kind: SAMPLE, nodeId, id: '', value: 0, sampleId })
  }

  /** Forgets them (a new build, whose plan holds them, or the install that played them). */
  clear(): void {
    if (this.sets.size > 0) this.sets.clear()
  }

  /** Plays the last set of every target onto `target`, in the order of those last sets. */
  playOnto(target: SetTarget): void {
    for (const set of this.sets.values()) this.play(set, target)
  }

  private play(set: KeptSet, target: SetTarget): void {
    if (set.kind === SAMPLE) {
      target.setSample(set.nodeId, set.sampleId)
      return
    }
    const io = this.io
    io[0] = set.value
    if (set.kind === PARAM) target.setParamAt(set.nodeId, set.id, io)
    else target.setRouteDepthAt(set.id, io)
  }

  /** Plays the earliest kept set onto `target` and forgets it. */
  playNext(target: SetTarget): void {
    const first = this.sets.entries().next()
    if (first.done === true) return
    const [key, set] = first.value
    this.sets.delete(key)
    this.play(set, target)
  }

  /** The latest set of a target, moved to the end. */
  private keep(key: string, set: KeptSet): void {
    this.sets.delete(key)
    this.sets.set(key, set)
  }
}
