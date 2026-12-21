import type { RunningNode, RunningStage } from './executor'
import { NODE_SIDE, NODE_UNHEARD, OUTSIDE_SHARED, type PlanDormancy, READ_ACROSS, READ_KIND, READ_LATENT, READ_PAIR, READ_SWITCH, READ_USE_SWITCH } from './plan-dormancy'
import { CLOCK_FRAMES } from './silence'
import { portRead, routesAtRest } from './routing'
import { REASONS, REASON_ASLEEP, REASON_DORMANT, REASON_GATED, REASON_UNHEARD, hasReason, markSilenced, setDormant, setReason, settle, settleAll } from './suspend'
import {
  ENTERING,
  FRESH,
  HOLD_EVENTS,
  LEAVING,
  OFF,
  RESTLESS,
  RUNNING,
  type RunningSwitch,
  SILENT_QUIET,
  SWITCH_STATE,
  WALK,
  WALK_FIRST,
  heldPhase,
  hushOf,
  pairsRead,
  passing,
  settleStage,
  switchesAtRest,
} from './switch'

/*
 * Dormancy at runtime (ADR-0008 rules 7 and 10, I4b decisions 5, 6 and 18, "Dormancy"): which nodes of a stage copy (the voice stage's
 * per voice and lane) need not run because nothing running listens, worked out by a walk over the plan's reader lists
 * (`plan-dormancy.ts`). What it finds is one reason among others in the node's byte (`suspend.ts`: `REASON_DORMANT`, beside a use that is
 * off, a plan that does not hear the node and silence), and a dormant node is stopped and woken by the one stop and the one wake every
 * reason shares. "Nothing arrives" (rules 8 and 9) is not the walk's: a node reads it itself, block by block, of the buffers its audio
 * inputs read (`silence.ts`), and stops and wakes as the stage's order reaches it.
 *
 * **What is dormant.** A node not `heard` has its reason from its creation on, in every stage (`REASON_UNHEARD`). In a stage that walks (an
 * instrument's voice and shared stages, an insert graph; never the global stage, decision 5) a node that would run, or would pass its
 * pairs or feed its line while off, is dormant when it is not `sideEffects` and nothing reads it now: every reader is off, dormant, not
 * heard or inside an off use, or bypassed and reading it at no pair's input (an off node whose line is fed reads its pairs' inputs too,
 * I4b step 3), a routing node reading it at an input its ports leave out (ADR-0008 rule 11, `routing.ts`: its mask, as its last turn
 * reported it), the engine reading it only for a switch whose scopes are off, a use's pair only while it passes; across the voice→shared
 * boundary by the shared stage's readers. A reader that silence has stopped is not running, but reads as one that runs, everything it
 * reads (the owner's call on 2026-11-29): at its audio inputs it listens for its wake (an entry of the graph taken away for its sake would
 * be dormant when the sound came back, and nothing would wake it), and the LFO on its cutoff or the envelope on its `cv` runs on, so it
 * is running in the block the reader wakes in. A stop or a wake by silence therefore changes nothing the walk finds. A node fading by its own
 * switch, or made new by the install the walk runs at, runs. The walk starts from everything that would run and only takes away, until
 * nothing changes, so a branch that runs is never left dormant by a loop of reasons.
 *
 * **When.** At the stage's block end, after its switches are read (decision 2): where a switch went off, came on, or started or ended a
 * fade, or a routing node's ports changed (`WALK`; a stop or a wake by silence is none), and, in a voice, where the shared stage walked,
 * or at the end of its first block when its switches may be away from rest or another stage makes something dormant. Applied from the
 * next block's start. A first block (a voice from silence, a reset, a stage's first block) runs every part that is heard and not switched
 * off: the masks apply from the second. An install is no first block for the nodes it keeps: the walk runs at the adopt
 * (`adoptDormancy`), from the kept nodes' states and the new plan's lists, and its result holds from the install's first block, so a kept
 * part that is dormant stays dormant and nothing runs because an install happened. At rest a stage checks one counter; a plan with
 * nothing switched off walks nothing.
 *
 * **What a dormant node leaves** is what an off node leaves (rule 5): skipped at the top of `runStage`'s loop, what it wrote cleared once,
 * its readers' sums leaving it out; while a reader that runs reads it, that reader's bindings hold its last frame and go back to it over
 * one fade when it wakes (`heldPhase`; with no reader running, nothing holds: what reads it wakes with it and follows it, as inside an off
 * use). It stops at once, with no fade: a node that keeps its input in its state (a declared tail or gap, an audio input wired) is reset
 * when it wakes, whatever the absence, and takes its inputs in over one fade (rule 4), so nothing it held comes back displaced in time and
 * nothing enters it as a step; any other node wakes by rule 6. A node's dormancy that must outlive an install is in its own state, with
 * its switch's (`switch.ts`): why it stopped, when it last ran, its wake fade. What is kept per copy here is derived by each walk.
 * Nothing here allocates in a block.
 */

/** How many walks have run in this process (for the tests: a plan with nothing switched off walks nothing at a note-on). */
let walkCount = 0
export const dormancyWalks = (): number => walkCount

/**
 * A stage copy's dormancy (`RunningStage.dormancy`): its plan's lists, a walk's scratch (shared by every copy of the plan's stage: walks
 * never overlap), and what the last walk left. Nothing of it is carried by an install; which nodes are dormant is in the stage's bytes
 * (`RunningStage.reasons`).
 */
export class RunningDormancy {
  /** How many nodes the last walk found dormant. */
  dormant = 0

  constructor(
    readonly plan: PlanDormancy,
    readonly work: Uint8Array,
    /** The nodes the plan does not hear, by index. */
    readonly unheard: Int32Array,
  ) {}
}

/** A walk's scratch and the unheard nodes per plan stage, shared by its copies. */
const scratch = new WeakMap<PlanDormancy, { readonly work: Uint8Array; readonly unheard: Int32Array }>()

/** A stage copy's dormancy from its plan's (`PlanStage.dormancy`); null for none. */
export const makeDormancy = (plan: PlanDormancy | undefined): RunningDormancy | null => {
  if (plan === undefined) return null
  let found = scratch.get(plan)
  if (found === undefined) {
    const unheard: number[] = []
    for (let n = 0; n < plan.flags.length; n++) if (((plan.flags[n] as number) & NODE_UNHEARD) !== 0) unheard.push(n)
    found = { work: new Uint8Array(plan.flags.length), unheard: Int32Array.from(unheard) }
    scratch.set(plan, found)
  }
  return new RunningDormancy(plan, found.work, found.unheard)
}

/** A stage just made: the nodes its plan does not hear have their reason from the start (`REASON_UNHEARD`). Only the bytes. */
export const markUnheard = (stage: RunningStage): void => {
  const dormancy = stage.dormancy
  if (dormancy === null) return
  const unheard = dormancy.unheard
  for (let k = 0; k < unheard.length; k++) setDormant(stage, unheard[k] as number, REASON_UNHEARD, true)
}

/** `state` without its first-block mark. */
const baseOf = (state: number): number => (state >= FRESH ? state - FRESH : state)

/** Node `n` of `stage` is inside an off use (ADR-0008 rule 13): its use's switch leaves what it leaves. */
const gatedAt = (stage: RunningStage, n: number): boolean => hasReason(stage, n, REASON_GATED)

/**
 * Node `n` of `stage` reads nothing, kept from its turn (inside an off use, dormant, not heard): what a walk of another stage reads of it.
 * Silence alone keeping it from its turn, it still reads everything it reads (rule 7): it listens there.
 */
const keptAt = (stage: RunningStage, n: number): boolean => {
  if (stage.reasons.length === 0) return false
  const why = (stage.reasons[n] as number) & REASONS
  return why !== 0 && why !== REASON_ASLEEP
}

/** No use around use `u` of `stage` (its parents, `PlanDormancy.useParent`) is off. */
const openAround = (stage: RunningStage, plan: PlanDormancy, u: number): boolean => {
  const scopes = stage.scopes
  if (scopes === null) return true
  let parent = plan.useParent[u] as number
  while (parent >= 0) {
    if (baseOf((scopes.switches[parent] as RunningSwitch).state[SWITCH_STATE] as number) === OFF) return false
    parent = plan.useParent[parent] as number
  }
  return true
}

/**
 * Whether reader `r` of `stage` (a node, or `nodes + s` for a use) reads now by `kind` (`READ_*`) at input `port` (−1 for a parameter or a
 * switch), given what runs there (`live`: this walk's for its own stage; null across the boundary, where the shared stage's bytes and
 * switches say, as its last walk left them). A routing node reads only the inputs its ports have (`portRead`).
 */
const readsNow = (stage: RunningStage, plan: PlanDormancy | null, live: Uint8Array | null, r: number, how: number, port: number): boolean => {
  const nodes = stage.nodes
  const kind = how & READ_KIND
  if (r >= nodes.length) {
    const u = r - nodes.length
    if (plan !== null && !openAround(stage, plan, u)) return false
    if (kind === READ_USE_SWITCH) return true
    if ((how & READ_LATENT) !== 0) return true
    const scopes = stage.scopes
    if (scopes === null) return false
    const sw = scopes.switches[u] as RunningSwitch
    return baseOf(sw.state[SWITCH_STATE] as number) !== RUNNING && passing(sw)
  }
  if (plan !== null && ((plan.flags[r] as number) & NODE_UNHEARD) !== 0) return false
  if (kind === READ_SWITCH) return !gatedAt(stage, r)
  // Stopped by silence, it reads as one that runs (`live` 1 for it).
  if (live !== null ? live[r] !== 1 : keptAt(stage, r)) return false
  if (!portRead(stage.routing, r, port)) return false
  if (kind === READ_PAIR) {
    // Running, or off and passing its pairs or feeding its line: `live` says one or the other.
    if (live !== null) return true
    const sw = (nodes[r] as RunningNode).switch
    return sw === null || baseOf(sw.state[SWITCH_STATE] as number) !== OFF || pairsRead(sw)
  }
  const sw = (nodes[r] as RunningNode).switch
  return sw === null || baseOf(sw.state[SWITCH_STATE] as number) !== OFF
}

/** Something reads node `n` now (backward, rule 7): its readers in `stage` (this walk's `work`) and, across, the shared stage's. */
const readNow = (stage: RunningStage, plan: PlanDormancy, work: Uint8Array, across: RunningStage | null, n: number): boolean => {
  const readers = plan.reader
  const hows = plan.how
  const ports = plan.port
  const end = plan.readStart[n + 1] as number
  for (let e = plan.readStart[n] as number; e < end; e++) {
    const how = hows[e] as number
    if ((how & READ_ACROSS) === 0) {
      if (readsNow(stage, plan, work, readers[e] as number, how, ports[e] as number)) return true
      continue
    }
    // Across the voice→shared boundary: by what the shared stage runs (its last walk, before this one).
    if (across === null) return true
    const dormancy = across.dormancy
    if (readsNow(across, dormancy === null ? null : dormancy.plan, null, readers[e] as number, how, ports[e] as number)) return true
  }
  return false
}

/**
 * A node the walk never takes away: one fading by its own switch (it finishes its fade, and a dormant one wakes for it, so what reads it
 * again within the fade reads what the render without walks does), or, at an install's adopt (`made`: the install's kept nodes by their
 * place in the running stage, −1 for a new one), one the install made new, which runs its first block. A node
 * whose switch is still to be read as in a first block is not kept by that: a first block clears the walk's reasons before it (a voice's
 * start), and a kept node that never ran is in no first block at an install; it is read when it first takes its turn.
 */
const pinned = (node: RunningNode, made: Int32Array | null, n: number): boolean => {
  if (made !== null && (made[n] as number) < 0) return true
  const sw = node.switch
  if (sw === null) return false
  const state = sw.state[SWITCH_STATE] as number
  return state === ENTERING || state === LEAVING
}

/** What the walk takes away from what would run or listen (`work`), until nothing changes (see the header). Allocates nothing. */
const takeAway = (stage: RunningStage, dormancy: RunningDormancy, across: RunningStage | null, made: Int32Array | null): void => {
  const plan = dormancy.plan
  const flags = plan.flags
  const nodes = stage.nodes
  const count = nodes.length
  const work = dormancy.work
  let changed = true
  while (changed) {
    changed = false
    for (let n = count - 1; n >= 0; n--) {
      if (work[n] !== 1 || ((flags[n] as number) & NODE_SIDE) !== 0 || pinned(nodes[n] as RunningNode, made, n)) continue
      if (readNow(stage, plan, work, across, n)) continue
      work[n] = 0
      changed = true
    }
  }
}

/**
 * The walk of a stage copy (see the header): what runs from the next block, each node's dormancy reason set by it and the node settled
 * where it changed (the one stop, the one wake: `suspend.ts`). At an install's adopt (`made`: its kept nodes by their place in the
 * running stage) every node is settled, since the bytes are new. `across` is the shared stage for a voice copy (walked before it).
 * Allocates nothing.
 */
export const walkDormancy = (stage: RunningStage, across: RunningStage | null, made: Int32Array | null = null): void => {
  const dormancy = stage.dormancy
  stage.switchEvents[WALK] = 0
  if (dormancy === null || !dormancy.plan.walks) return
  walkCount++
  // Its nodes' states may now hold what a start from silence puts back (a reason).
  stage.unsettled = true
  const plan = dormancy.plan
  const flags = plan.flags
  const nodes = stage.nodes
  const count = nodes.length
  const clock = stage.clock
  const work = dormancy.work
  // What would run, or listen: every heard node not inside an off use, not off (or off and passing its pairs or feeding its line). One
  // that silence has stopped listens on everything it reads, as one that runs.
  for (let n = 0; n < count; n++) {
    if (((flags[n] as number) & NODE_UNHEARD) !== 0 || gatedAt(stage, n)) {
      work[n] = 0
      continue
    }
    const sw = (nodes[n] as RunningNode).switch
    work[n] = sw === null || baseOf(sw.state[SWITCH_STATE] as number) !== OFF || pairsRead(sw) ? 1 : 0
  }
  takeAway(stage, dormancy, across, made)
  // Applied: each node's reason, and the node stopped or woken where it changed.
  const rendered = made === null
  let dormant = 0
  for (let n = 0; n < count; n++) {
    if (((flags[n] as number) & NODE_UNHEARD) !== 0) continue
    const node = nodes[n] as RunningNode
    const sw = node.switch
    // Inside an off use, or off with nothing read: that use or that switch leaves what it leaves, and dormancy adds no reason.
    const handed = gatedAt(stage, n) || (sw !== null && baseOf(sw.state[SWITCH_STATE] as number) === OFF && !pairsRead(sw))
    const away = !handed && work[n] === 0
    if (away) dormant++
    if (hasReason(stage, n, REASON_DORMANT) !== away) {
      if (away) setDormant(stage, n, REASON_DORMANT, true)
      else setReason(stage, n, REASON_DORMANT, false)
      if (rendered) settle(stage, n, false)
    }
  }
  // At an install the bytes are new: every node is settled by what its state says it was (`settleAll`).
  if (!rendered) settleAll(stage)
  // Each node dormancy or silence keeps from its turn, its own switch running: its readers that run hold what it left (rule 5); with
  // none running, nothing holds.
  const reasons = stage.reasons
  for (let n = 0; n < count; n++) {
    if (((reasons[n] as number) & (REASON_DORMANT | REASON_ASLEEP)) === 0) continue
    const sw = (nodes[n] as RunningNode).switch
    if (sw !== null) heldPhase(sw, clock, readNow(stage, plan, work, across, n))
  }
  dormancy.dormant = dormant
  // Readers whose source's phase moved (a stop, a wake) settle now, at the frame each read last: the last of the block before.
  const last = ((clock[CLOCK_FRAMES] as number) | 0) - 1
  if (rendered && stage.switchEvents[HOLD_EVENTS] !== 0 && last >= 0) settleStage(stage, last)
}

/** A walk is due at this block's end: a switch moved (`WALK` 1). */
export const walkDue = (stage: RunningStage): boolean => stage.dormancy !== null && stage.switchEvents[WALK] === 1

/**
 * A stage copy starts from silence (a voice's start), after its nodes are put back (`suspend.ts`'s `startFromSilence`): nothing of it is
 * dormant, and a walk is due at its first block's end where a switch of it may be away from rest (`RESTLESS`), or where another stage
 * makes something of it dormant (`WALK_FIRST`): the masks apply from its second block (rule 10). Allocates nothing.
 */
export const restartDormancy = (stage: RunningStage): void => {
  const dormancy = stage.dormancy
  if (dormancy === null) return
  stage.switchEvents[WALK] = stage.switchEvents[RESTLESS] !== 0 ? 1 : WALK_FIRST
  dormancy.dormant = 0
}

/**
 * A stage copy is at rest: no node of it has a reason not to take its turn or a wake fade (no byte set), every switch of it (its nodes'
 * and its uses') runs plainly, no node it keeps is still marked as kept from its turn in the graph it came from, and every routing node of
 * it reads every input it has wired (`routing.ts`'s `routesAtRest`: its ports, as its last turn reported them). With the stages it
 * reads at rest too, a walk takes nothing away (every heard node has a reader that reads) and no node needs settling: what `adoptDormancy` checks before it walks, a loop over the switches and the routing nodes. Allocates nothing.
 */
export const atRest = (stage: RunningStage): boolean => stage.marked === 0 && switchesAtRest(stage.switches) && routesAtRest(stage)

/**
 * `atRest` for a copy made over the running copy `from`, without reading its switches where the running copy says it for them (its
 * routing nodes' ports are read in any case: the new plan's wiring says which inputs they must read): `from`
 * has no byte set (it sounds, so it is settled: no reason, no wake fade), its last full read found every switch running, on and unbound
 * and none was set since (`RESTLESS` 0), and the install made no node new (`made`: a kept node's switch state is the running node's).
 * A stage with uses reads its switches (a use made new has a switch the running copy does not speak for), as does any other. Allocates
 * nothing.
 */
const restsOver = (stage: RunningStage, from: RunningStage, made: Int32Array): boolean => {
  if (stage.marked !== 0) return false
  // A routing node's ports are its own, not its switch's: a stage with one reads them (`routesAtRest`).
  if (!routesAtRest(stage)) return false
  if (from.marked === 0 && from.switchEvents[RESTLESS] === 0 && stage.scopes === null) {
    let kept = true
    for (let n = 0; n < made.length; n++) {
      if ((made[n] as number) < 0) {
        kept = false
        break
      }
    }
    if (kept) return true
  }
  return switchesAtRest(stage.switches)
}

/**
 * At an install (ADR-0010 rule 3, I4b "Installs and switches"), a stage copy made over a running one, once its uses' reasons are worked
 * out (`resyncScopes`) and its clock is the running stage's. Silence's reason follows the kept nodes' own states (`markSilenced`). A copy that sounds (an insert graph, an instrument's global and
 * shared stages, a voice's copies while it plays): the ordinary walk, from the kept nodes' states and the new plan's lists (`made`: the
 * kept nodes by their place in the running stage, −1 for a node the install made new, which runs its first block), and every node settled
 * by its reasons (`settleAll`): a kept node that did not take its turn and still does not stays as it was, one the new plan no longer
 * hears or leaves unread is stopped by the one stop, one it hears or reads again is woken by the one wake. Nothing runs because an install
 * happened. A walk is due at the first block's end, for what the install made new. Where the copy and the stages it reads are at rest
 * (`still`: those stages; `restsOver` the running copy `from`), the walk has nothing to find and is not run. A copy whose next block
 * is a first one (its voice has started and not rendered) runs every part in it: only its nodes are settled. Where that start was from
 * silence the copy's clock says so, as the running copy's did (`switch.ts`'s `firstBlock`), and a node the new plan wakes takes no
 * fade and counts any absence: its first block is a new instrument's of the new plan. A copy that does not sound renders nothing until its voice
 * starts from silence, which puts its nodes back whatever they carry (`suspend.ts`'s `startFromSilence`): the install is not called for
 * it. Allocates nothing.
 */
export const adoptDormancy = (stage: RunningStage, from: RunningStage, across: RunningStage | null, made: Int32Array, still: boolean): void => {
  stage.switchEvents[WALK] = 1
  if (still && restsOver(stage, from, made)) return
  // Silence's reason is the kept nodes' own (`HUSH`): this copy's bytes follow it before the walk reads them.
  markSilenced(stage)
  const dormancy = stage.dormancy
  if (dormancy !== null && dormancy.plan.walks && !stage.fresh) walkDormancy(stage, across, made)
  else settleAll(stage)
  stage.switchEvents[WALK] = 1
}

/**
 * An instrument's walks at its block's end (`Instrument.render`), first the shared stage's, where due; then each sounding voice copy's
 * (`walkCopy`). Returns what the voices' walks need to know, as `PlanDormancy.outside` names what a stage reads: the shared stage
 * walked. The global stage walks nothing (decision 5): its mark is only cleared. Allocates nothing.
 */
export const walkShared = (global: RunningStage, shared: RunningStage): number => {
  global.switchEvents[WALK] = 0
  if (!walkDue(shared)) {
    shared.switchEvents[WALK] = 0
    return 0
  }
  walkDormancy(shared, null)
  return OUTSIDE_SHARED
}

/**
 * The shared stage may leave something of a voice that starts from silence unread: a switch of it may be away from rest, or dormancy keeps
 * one of its nodes from its turn (one silence stopped still reads what it reads, rule 7). Read only at a voice's first block's end.
 * Allocates nothing.
 */
const leavesUnread = (shared: RunningStage): boolean => {
  if (shared.switchEvents[RESTLESS] !== 0) return true
  if (shared.marked === 0) return false
  const reasons = shared.reasons
  for (let n = 0; n < reasons.length; n++) if (((reasons[n] as number) & REASON_DORMANT) !== 0) return true
  return false
}

/**
 * A sounding voice copy's walk at the instrument's block end: where due; where the shared stage walked and the voice's plan reads that
 * stage (`PlanDormancy.outside`: a shared node reads one of its outputs); or at the end of its first block (`WALK_FIRST`) where that
 * stage may leave something of it unread (`leavesUnread`). `across` is `walkShared`'s. Allocates nothing.
 */
export const walkCopy = (copy: RunningStage, shared: RunningStage, across: number): void => {
  const dormancy = copy.dormancy
  const walk = copy.switchEvents[WALK] as number
  if (dormancy === null) {
    if (walk !== 0) copy.switchEvents[WALK] = 0
    return
  }
  const outside = dormancy.plan.outside
  if ((across & outside) !== 0 || walk === 1 || (walk === WALK_FIRST && (outside & OUTSIDE_SHARED) !== 0 && leavesUnread(shared))) walkDormancy(copy, shared)
  else if (walk !== 0) copy.switchEvents[WALK] = 0
}

/** An insert graph's walk at its block's end (`FxGraph.process`). Allocates nothing. */
export const walkGraph = (stage: RunningStage): void => {
  if (walkDue(stage)) walkDormancy(stage, null)
  else if (stage.switchEvents[WALK] !== 0) stage.switchEvents[WALK] = 0
}

/**
 * Node `n`'s state in a stage copy, for the tests and the status: 'unheard'; 'dormant' (nothing running listens, or nothing arrives:
 * every buffer its audio inputs read is a stopped part's, and its tail has passed); 'sleeping' (a quiet buffer among them, its tail
 * passed: ADR-0008's three words); or 'running'.
 */
export const dormancyOf = (stage: RunningStage, n: number): 'unheard' | 'dormant' | 'sleeping' | 'running' => {
  if (hasReason(stage, n, REASON_UNHEARD)) return 'unheard'
  if (hasReason(stage, n, REASON_DORMANT)) return 'dormant'
  if (!hasReason(stage, n, REASON_ASLEEP)) return 'running'
  const sw = (stage.nodes[n] as RunningNode).switch
  return sw !== null && hushOf(sw) === SILENT_QUIET ? 'sleeping' : 'dormant'
}
