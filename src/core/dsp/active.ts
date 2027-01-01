import { MIDI_CC_TYPE } from './nodes/midi-cc.node'
import { OUTPUT_NODE_TYPE } from './nodes/output.node'
import { GROUP_IN_TYPE, MASTER_IN_TYPE, RETURN_IN_TYPE } from './nodes/return-in.node'
import { TRACK_IN_TYPE } from './nodes/track-in.node'
import { TRACK_OUT_TYPE } from './nodes/track-out.node'
import type { NodeCategory, ParamSpec } from './types'

/*
 * The `active` switch (ADR-0008 rule 1): a parameter the registries append, last, to every definition that has a switch, and a
 * module use's shape beside its knobs. It is stored in `params.active` once it is set and never filled (absent is on), so a file,
 * a library record and a signature from before it stay as they are. The node never reads it: the compiler takes it out of the
 * node's tables and automation buffers and compiles a switch (`PlanSwitch`), which the engine reads at block edges.
 */

/** The id of the switch, in `params`, in a socket (`param:active`) and in a control target. */
export const ACTIVE_PARAM = 'active'

/** The switch's spec, documented here once for every definition and use that has it. */
export const ACTIVE_SPEC: ParamSpec = {
  id: ACTIVE_PARAM,
  label: 'Active',
  description: 'On, the part runs; off, it stops and is silent, or passes its input on where it is bypassed. A wire above 0.5 is on.',
  min: 0,
  max: 1,
  step: 1,
  default: 1,
  bindingsOnly: true,
  smoothMs: 0,
  rate: 'block',
}

/** The categories whose nodes make or process sound, modulation or notes (I4b decision 25). */
const SWITCHED_CATEGORIES: ReadonlySet<NodeCategory> = new Set(['Sources', 'Modulation', 'Analysis', 'Filters', 'Effects', 'Routing'])

/**
 * Where a graph meets what is outside it: a switch there would silence a track by a wire, or strand the notes behind an off
 * source, so none has one (I4b decision 25).
 */
const GRAPH_ENDS: ReadonlySet<string> = new Set(['note', MIDI_CC_TYPE, OUTPUT_NODE_TYPE, TRACK_IN_TYPE, TRACK_OUT_TYPE, RETURN_IN_TYPE, GROUP_IN_TYPE, MASTER_IN_TYPE])

/**
 * Whether a definition has an `active` switch (I4b decision 25), the one place that says so; everything else asks the shape. A note
 * node (one with a `role`) has one when it is an effect, not a source or the sink. A sound node has one in *Sources*, *Modulation*,
 * *Analysis*, *Filters*, *Effects* and *Routing*, but not at a graph's end; never in *Controls*, *Indicators*, *Math* or *Logic*.
 */
export const switchable = (definition: { readonly type: string; readonly category?: NodeCategory; readonly role?: string }): boolean =>
  definition.role !== undefined
    ? definition.role === 'effect'
    : definition.category !== undefined && SWITCHED_CATEGORIES.has(definition.category) && !GRAPH_ENDS.has(definition.type)

/** The definition with `ACTIVE_SPEC` appended last where it has a switch (so no other parameter's index moves); itself otherwise. */
export const withActive = <T extends { readonly type: string; readonly category?: NodeCategory; readonly role?: string; readonly params: readonly ParamSpec[] }>(definition: T): T =>
  switchable(definition) ? { ...definition, params: [...definition.params, ACTIVE_SPEC] } : definition

/**
 * The values a new node starts with: every parameter's default but `active`, which is never filled (absent is on). The one fill
 * that `createNode`, `noteGraphFrom` and the examples share.
 */
export const defaultValues = (params: readonly ParamSpec[]): Record<string, number> =>
  Object.fromEntries(params.filter((spec) => spec.id !== ACTIVE_PARAM).map((spec) => [spec.id, spec.default]))
