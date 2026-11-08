import type { ParamLatch, ParamSpecV2 } from './types'

/*
 * The parameter latch (ADR-0005 `latch`): how a set made from outside the graph (`track/setParam`, a panel press) counts
 * for a parameter that declares one. The executor and the v1 shim (`v2-as-v1.ts`) both count with these, so the rule is
 * written once; the count shows in `ParamFrame.latched` for one block and the node acts on it at the block's start, as
 * v1's `setParam` did (BACKLOG X3 is the sample-accurate form).
 */

/** The most a count holds: `ParamFrame.latched` is a `Uint16Array`, and a count only says "this many, or more". */
export const MAX_LATCHED = 0xffff

/**
 * How many latch events one set from outside makes, 0 or 1: `'rise'` when the value crosses 0.5 upwards from `previous`
 * (the value the parameter had: what was last set, or the last frame of a curve), `'set'` always, even for an equal value.
 */
export const latchEvents = (latch: ParamLatch | undefined, previous: number, value: number): 0 | 1 => {
  if (latch === 'set') return 1
  return latch === 'rise' && previous < 0.5 && value >= 0.5 ? 1 : 0
}

/**
 * What a node starts with, before its first block: a stored value counts as one set from outside, made on the default, as
 * the v1 compiler set every stored parameter with `setParam` when it built a node. `stored` is undefined when the patch
 * stores none, which sets nothing.
 */
export const initialLatchEvents = (spec: Pick<ParamSpecV2, 'latch' | 'default'>, stored: number | undefined): 0 | 1 =>
  stored === undefined || !Number.isFinite(stored) ? 0 : latchEvents(spec.latch, spec.default, stored)
