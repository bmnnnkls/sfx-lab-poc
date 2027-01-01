import { type NodeDefinition, type NodeSetup, requireNodeDefinition } from '../dsp'
import type { PlanBoundary, PlanNode, PlanScope, PlanStage } from './plan'

/*
 * How a new plan is installed over the running one by node identity (ADR-0010 rules 3 and 4; the I4a plan's "Installing by
 * identity"). Each node of the new plan is matched with the running plan's node of the same flat id in the same stage: it is
 * **kept** when the type and every setup are the same (structural values, channels, layout, quality, sample rate), compared value
 * by value, and its instances move into the new graph with their state; otherwise it is new or rebuilt, and made from the plan. A
 * kept node whose wiring differs (`PlanNode.wiring`) is **rewired**: its instances move, and only its tables whose wiring changed
 * start afresh. A kept node set to play another sample, track or tuning (`sampleId`, `trackId`, `tuningId`) keeps its instances and
 * state too (they are set to it at the install), but what it puts out changes (`playsOther`). The install ducks (I4a decision 9) when
 * a node it adds, rebuilds, removes, rewires or sets to play another sample, track or tuning is heard (`PlanNode.heard`) in either
 * plan. Plans whose ids can't be matched one to one (an id twice in one plan) are not matched at all: the build is a whole
 * replacement, the fallback. What goes on unchanged through the install, against which a kept node's changed inputs are told, is
 * worked out over the matched plan in the order it runs (`steadyBuffers`).
 */

/** One stage of a new plan matched with the running plan's stage of the same kind. */
export interface StageMatch {
  /** The running plan's stage. */
  readonly running: PlanStage
  /** Per node of the new stage, the index of the running stage's node whose instances it keeps; -1 for a new or rebuilt node. */
  readonly from: Int32Array
  /** Per node, 1 for a kept node whose wiring differs. */
  readonly rewired: Uint8Array
  /**
   * Per node, per table: the running node's table it carries on (the same parameter, the same wiring), or -1 for one that starts
   * afresh; null for a node that is not kept.
   */
  readonly tables: ReadonlyArray<Int16Array | null>
}

/** A new plan's stages matched with the running plan's, in the same order. */
export interface PlanMatch {
  readonly stages: readonly StageMatch[]
  /** The ids of the kept nodes, rewired or not. */
  readonly kept: ReadonlySet<string>
  /**
   * A node the install adds, rebuilds, removes, rewires or sets to play another sample, track or tuning is heard in either plan: the
   * install ducks (I4a decision 9).
   */
  readonly ducks: boolean
}

const sameStructural = (a: Float64Array, b: Float64Array): boolean => {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number
    const y = b[i] as number
    if (x !== y && !(x !== x && y !== y)) return false
  }
  return true
}

/** Two nodes' setups are the same, value by value: what their instances were created with (ADR-0010 rule 4). */
export const sameSetups = (a: readonly NodeSetup[], b: readonly NodeSetup[]): boolean =>
  a.length === b.length &&
  a.every((setup, index) => {
    const other = b[index] as NodeSetup
    return (
      setup.sampleRate === other.sampleRate &&
      setup.channels === other.channels &&
      setup.layout === other.layout &&
      setup.channel === other.channel &&
      setup.quality === other.quality &&
      setup.voiceSalt === other.voiceSalt &&
      setup.lane === other.lane &&
      sameStructural(setup.structural, other.structural)
    )
  })

const sameWiring = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((entry, index) => entry === b[index])

/**
 * A kept node plays another sample, another track's audio or another tuning in the new plan than the running node plays now
 * (`sampleId`, `trackId`, `tuningId`; the running side as it plays, `playingNow`, since a sample can be set without a plan): its
 * instances and state go on, but what it puts out changes at the install, as a rewired node's does (a comb pitched through a tuning
 * steps when the tuning changes). A live `track/setSample` and an edit of a tuning file's data are not installs, and not this rule.
 */
export const playsOther = (running: PlanNode, next: PlanNode): boolean =>
  running.sampleId !== next.sampleId || running.trackId !== next.trackId || running.tuningId !== next.tuningId

/** Every id of a plan's stages once: false when an id is there twice. */
const uniqueIds = (stages: readonly PlanStage[]): boolean => {
  const seen = new Set<string>()
  for (const stage of stages) {
    for (const node of stage.nodes) {
      if (seen.has(node.id)) return false
      seen.add(node.id)
    }
  }
  return true
}

/** Each table of a kept node: the running node's table of the same parameter, when its wiring entry is the same; else -1. */
const carriedTables = (next: PlanNode, running: PlanNode): Int16Array =>
  Int16Array.from(next.tables, (table, t) => {
    const at = running.tables.findIndex((candidate) => candidate.param === table.param)
    if (at < 0) return -1
    return next.wiring[next.inputs.length + t] === running.wiring[running.inputs.length + at] ? at : -1
  })

/** The node stays off by the plan's values: its switch has no binding and stores off (ADR-0008 rule 1). */
const offInPlan = (node: PlanNode): boolean => node.switch !== undefined && node.switch.bindings.length === 0 && node.switch.value <= 0.5

/**
 * Node `index` of `stage` is inside a use that stays off by the plan's values (ADR-0008 rule 13): nothing of it is heard. A use bypassed so
 * is heard by what it passes: only while its pairs' parts (what each passes, its latency) are the same in `other`, the other plan's stage,
 * as a node's change ducks only when what it passes changes (`samePass`).
 */
const insideOffInPlan = (stage: PlanStage, index: number, other: PlanStage): boolean =>
  stage.scopes?.some((scope) => scope.bindings.length === 0 && scope.value <= 0.5 && scope.members.includes(index) && (scope.bypass?.on !== true || sameParts(scope, other.scopes?.find((candidate) => candidate.id === scope.id)))) === true

/** A use passes the same in both plans' stages: bypassed in both, its pairs' parts the same (`PlanScopePair.key`, latency). */
const sameParts = (a: PlanScope, b: PlanScope | undefined): boolean => {
  const parts = (scope: PlanScope | undefined): string => JSON.stringify(scope?.bypass?.on === true ? scope.bypass.pairs.map((pair) => [pair.key, pair.latency]) : null)
  return b !== undefined && parts(a) === parts(b)
}

/** The node, inactive, passes its bypass pairs (ADR-0008 rule 2): only they are heard of it. */
const passes = (node: PlanNode | undefined): boolean => node?.switch?.bypass?.on === true

/**
 * An inactive node that passes its pairs in either plan passes the same in both: bypassed in both, with the same pairs, each pair's
 * input wired as before. A wire into one of its parameters is not heard: it does not run (I4b "Installs and switches": an inactive
 * changed node does not duck). A structural change rebuilds the node: a rebuilt node whose running one passed ducks as a removed one does
 * (`matchPlans`), and a new one that passes has no running node here, so it ducks. It is called for every changed node, kept or rebuilt,
 * and decides only for a kept one: for a rebuilt node whose running node passed, a true here keeps it from ducking as a changed node, and
 * it ducks anyway as a removed one (the running node nothing keeps); a rebuilt node that passes only in the new plan reads false, so it
 * ducks. A kept node's type and latency (a function of its setup) are unchanged: neither is compared, and nor are its pairs' widths (a
 * port's count follows the node's setup), so a kept node that passes the same keeps every line (`StageBuild.bypassOf`: by its ports and
 * its input's wiring). A change of what reaches a pair's input is heard at its source, which ducks on its own.
 */
const samePass = (running: PlanNode | undefined, next: PlanNode): boolean => {
  if (!passes(running) && !passes(next)) return true
  const a = running?.switch?.bypass
  const b = next.switch?.bypass
  if (running === undefined || a === undefined || b === undefined || a.on !== b.on || a.pairs.length !== b.pairs.length) return false
  const definition = requireNodeDefinition(next.type)
  for (const pair of definition.bypass ?? []) {
    const port = definition.inputs.findIndex((candidate) => candidate.id === pair.input)
    if (port >= 0 && running.wiring[port] !== next.wiring[port]) return false
  }
  return true
}

/**
 * Matches `next`'s stages with `running`'s, stage by stage in the same order (an instrument's global, shared and voice stages, an
 * insert graph's one): null when either plan holds an id twice, so no one-to-one match exists. `offNow` says which running nodes are
 * switched off and stay off by their values (by stage and index; none without it): a changed node that is off in the running graph and
 * in the new plan's values is not heard, so it does not duck (I4b "Installs and switches"); a new one counts as off before, a removed one
 * as off after.
 */
export const matchPlans = (
  running: readonly PlanStage[],
  next: readonly PlanStage[],
  offNow: ((stage: number, index: number) => boolean) | null = null,
  /** Which running nodes are inside a use switched off that stays off by its value (`gatedOff`): their changes are not heard either. */
  insideOffNow: ((stage: number, index: number) => boolean) | null = null,
): PlanMatch | null => {
  if (running.length !== next.length || !uniqueIds(running) || !uniqueIds(next)) return null
  const kept = new Set<string>()
  let ducks = false
  const stages = next.map((stage, s): StageMatch => {
    const before = running[s] as PlanStage
    const byId = new Map(before.nodes.map((node, index) => [node.id, index]))
    const keeps = new Uint8Array(before.nodes.length)
    const from = new Int32Array(stage.nodes.length).fill(-1)
    const rewired = new Uint8Array(stage.nodes.length)
    const offBefore = (index: number): boolean => offNow !== null && offNow(s, index)
    const insideBefore = (index: number): boolean => insideOffNow !== null && insideOffNow(s, index)
    const tables = stage.nodes.map((node, index): Int16Array | null => {
      const at = byId.get(node.id)
      const old = at === undefined ? undefined : before.nodes[at]
      // Changed, and heard in one of the plans while switched on in it, or while it passes its pairs and they change (`samePass`); inside
      // a use off in both, never heard.
      const heardChange = (): boolean =>
        (node.heard || (old?.heard ?? false)) &&
        !(offInPlan(node) && (at === undefined || offBefore(at)) && samePass(old, node)) &&
        !(insideOffInPlan(stage, index, before) && (at === undefined || insideBefore(at)))
      if (old === undefined || at === undefined || old.type !== node.type || !sameSetups(old.setups, node.setups)) {
        // New, or rebuilt in place of the running node of its id.
        if (heardChange()) ducks = true
        return null
      }
      from[index] = at
      keeps[at] = 1
      kept.add(node.id)
      if (!sameWiring(old.wiring, node.wiring)) {
        rewired[index] = 1
        if (heardChange()) ducks = true
      }
      if (playsOther(old, node) && heardChange()) ducks = true
      return carriedTables(node, old)
    })
    // Removed, or rebuilt: the running nodes nothing keeps.
    before.nodes.forEach((node, index) => {
      if (keeps[index] === 0 && node.heard && !(offBefore(index) && !passes(node)) && !(insideBefore(index) && insideOffInPlan(before, index, stage))) ducks = true
    })
    return { running: before, from, rewired, tables }
  })
  return { stages, kept, ducks }
}

/** A stage of a new plan and its match, in the order the graph runs its stages (`steadyBuffers`). */
export interface MatchedStage {
  readonly plan: PlanStage
  readonly match: StageMatch
}

/** What a node reads at `buffer`: the sources of the sum it writes there, or the buffer itself. */
export const readsAt = (node: PlanNode, buffer: number): readonly number[] => node.sums.find((sum) => sum.target === buffer)?.sources ?? [buffer]

/**
 * The node keeps its input in its state (ADR-0010 rule 3): its definition declares a tail or a gap (a delay line, a reverb, a filter, a
 * comb, an EQ), so it fades its changed audio inputs around an install.
 */
export const keepsInput = (definition: NodeDefinition): boolean => definition.tailSeconds !== undefined || definition.gapSeconds !== undefined

/**
 * A kept node's output goes on through the install without a step, given the buffers found `steady` so far: it plays the same sample,
 * track and tuning (`playsOther`), its wiring is unchanged but on the audio inputs it fades, and it reads only steady buffers there and
 * in its tables. An input it fades (a node that keeps its input in its state, an audio input wired in either plan) may change: it goes
 * down to 0 before the install and up from the new source after it, if any, so the node's output is continuous through the install and
 * what it feeds sees no step.
 */
const goesOn = (node: PlanNode, running: PlanNode, steady: ReadonlySet<number>): boolean => {
  if (node.wiring.length !== running.wiring.length || playsOther(running, node)) return false
  const definition = requireNodeDefinition(node.type)
  const fades = keepsInput(definition)
  const read = (buffer: number): boolean => readsAt(node, buffer).every((source) => steady.has(source))
  for (let p = 0; p < node.inputs.length; p++) {
    const buffer = node.inputs[p] as number
    if (fades && (buffer >= 0 || (running.inputs[p] as number) >= 0) && definition.inputs[p]?.carries === 'audio') continue
    if (node.wiring[p] !== running.wiring[p] || (buffer >= 0 && !read(buffer))) return false
  }
  for (let w = node.inputs.length; w < node.wiring.length; w++) if (node.wiring[w] !== running.wiring[w]) return false
  return node.tables.every((table) => table.bindings.every(read) && table.routes.every((route) => read(route.source)))
}

/**
 * The buffers whose signal goes on through an install (ADR-0010 rule 3: what is unchanged), over a new plan's stages in the order they
 * run and its voice→shared boundaries: the outputs of each kept node that goes on (`goesOn`: wired as before, reading only such
 * buffers, through its inputs, its sums and its tables' bindings and routes), and a boundary's target whose voice output is one. So a
 * change reaches every node downstream of it, through any number of kept nodes and across stages, up to a node that fades it. Worked
 * out from every kept node's outputs down, taking out what reads a changed buffer, until nothing more is taken out: a buffer read before
 * it is written (a feedback path) stays steady unless a change reaches it round the loop.
 */
export const steadyBuffers = (stages: readonly MatchedStage[], boundaries: readonly PlanBoundary[] = []): Set<number> => {
  const steady = new Set<number>()
  const going = stages.map(({ plan, match }) =>
    plan.nodes.map((node, index) => {
      const kept = (match.from[index] as number) >= 0
      if (kept) for (const buffer of node.outputs) steady.add(buffer)
      return kept
    }),
  )
  for (const { source, target } of boundaries) if (source >= 0) steady.add(target)
  for (let taken = true; taken; ) {
    taken = false
    stages.forEach(({ plan, match }, s) => {
      const goes = going[s] as boolean[]
      plan.nodes.forEach((node, index) => {
        if (!goes[index] || goesOn(node, match.running.nodes[match.from[index] as number] as PlanNode, steady)) return
        goes[index] = false
        for (const buffer of node.outputs) steady.delete(buffer)
        taken = true
      })
    })
    for (const { source, target } of boundaries) {
      if (steady.has(target) && !steady.has(source)) {
        steady.delete(target)
        taken = true
      }
    }
  }
  return steady
}

/** A node of the plan is heard: a whole replacement of a graph that plays ducks when one is, in the new plan or the running one. */
export const anyHeard = (stages: readonly PlanStage[]): boolean => stages.some((stage) => stage.nodes.some((node) => node.heard))
