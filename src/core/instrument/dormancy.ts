import { MAX_TAIL_SECONDS } from '../dsp'
import type { RunningNode, RunningStage } from './executor'
import {
  FEED_OUTSIDE,
  FEED_PAIRED,
  NODE_FORWARD,
  NODE_SIDE,
  NODE_UNHEARD,
  OUTSIDE_GLOBAL,
  OUTSIDE_SHARED,
  type PlanDormancy,
  READ_ACROSS,
  READ_KIND,
  READ_LATENT,
  READ_PAIR,
  READ_SWITCH,
  READ_USE_SWITCH,
} from './plan-dormancy'
import { REASONS, REASON_DORMANT, REASON_GATED, REASON_UNHEARD, hasReason, setDormant, setReason, settle, settleAll } from './suspend'
import {
  ENTERING,
  FRESH,
  HOLD_EVENTS,
  LEAVING,
  OFF,
  RESTLESS,
  RUNNING,
  type RunningSwitch,
  SWITCH_QUIET,
  SWITCH_STATE,
  SWITCH_TAIL,
  WALK,
  WALK_FIRST,
  heldPhase,
  pairsRead,
  passing,
  settleStage,
  switchesAtRest,
} from './switch'

/*
 * Dormancy at runtime (ADR-0008 rules 7, 8 and 10, I4b decisions 5, 6, 17 and 18, "Dormancy"): which nodes of a stage copy (the voice
 * stage's per voice and lane) need not run, worked out by a walk over the plan's reader and feeder lists (`plan-dormancy.ts`). What it
 * finds is one reason among others in the node's byte (`suspend.ts`: `REASON_DORMANT`, beside a use that is off and a plan that does not
 * hear the node), and a dormant node is stopped and woken by the one stop and the one wake every reason shares.
 *
 * **What is dormant.** A node not `heard` has its reason from its creation on, in every stage (`REASON_UNHEARD`). In a stage that walks (an
 * instrument's voice and shared stages, an insert graph; never the global stage, decision 5) a node that would run, or would pass its
 * pairs or feed its line while off, is dormant when (backward, rule 7) it is not `sideEffects` and nothing reads it now: every reader is
 * off, dormant, not heard or inside an off use, or bypassed and reading it at no pair's input (an off node whose line is fed reads its
 * pairs' inputs too, I4b step 3), the engine reading it only for a switch whose scopes are off, a use's pair only while it passes; across
 * the voice→shared boundary by the shared stage's readers. Or (forward, rule 8) it has a switch, is not a `generator` or `sideEffects`, and
 * every input of it that `carries: 'audio'` and is wired is fed only by parts that do not carry (off, dormant, not heard, an off use's
 * boundary that passes nothing; a bypassed node or use carries what it passes, a voice→shared boundary always carries), and its tail from
 * the values it held when they stopped (`SwitchTail`, rule 6's) has passed since. A node fading by its own switch, or made new by the
 * install the walk runs at, runs. The two directions feed each other (a filter stopped forward leaves the
 * LFO on its cutoff unread), so the walk repeats them until nothing changes: it starts from everything that would run and only takes away,
 * so a branch that runs is never left dormant by a loop of reasons.
 *
 * **When.** At the stage's block end, after its switches are read (decision 2): where a switch went off, came on, or started or ended a
 * fade (`WALK`), where a forward count ends (`deadline`), and, in a voice, where the shared stage walked or a global switch changed, or at
 * the end of its first block when its switches may be away from rest or another stage makes something dormant. Applied from the next
 * block's start. A first block (a voice from silence, a reset, a stage's first block) runs every part that is heard and not switched off:
 * the masks apply from the second. An install is no first block for the nodes it keeps: the walk runs at the adopt (`adoptDormancy`), from
 * the kept nodes' states and the new plan's lists, and its result holds from the install's first block, so a kept part that is dormant
 * stays dormant and nothing runs because an install happened. At rest a stage checks one counter; a plan with nothing switched off walks
 * nothing.
 *
 * **What a dormant node leaves** is what an off node leaves (rule 5): skipped at the top of `runStage`'s loop, what it wrote cleared once,
 * its readers' sums leaving it out; while a reader that runs reads it (forward), that reader's bindings hold its last frame and go back to
 * it over one fade when it wakes (`heldPhase`; with no reader running, nothing holds: what reads it wakes with it and follows it, as inside
 * an off use). It stops at once, with no fade: a node that keeps its input in its state (a declared tail or gap, an audio input wired) is
 * reset when it wakes, whatever the absence, and takes its inputs in over one fade (rule 4), so nothing it held comes back displaced in
 * time and nothing enters it as a step; any other node wakes by rule 6. A node's dormancy that must outlive an install is in its own
 * state, with its switch's (`switch.ts`): why it stopped, when it last ran, its wake fade, its forward count. What is kept per copy here
 * is derived by each walk. Nothing here allocates in a block.
 */

/** No forward count running: a clock no stage reaches (`RunningStage.clock[1]`, the clock the first forward count still running ends at). */
export const NO_DEADLINE = 2 ** 52
const DEADLINE = 1

/** How many walks have run in this process (for the tests: a plan with nothing switched off walks nothing at a note-on). */
let walkCount = 0
export const dormancyWalks = (): number => walkCount

/**
 * A stage copy's dormancy (`RunningStage.dormancy`): its plan's lists, a walk's scratch (shared by every copy of the plan's stage: walks
 * never overlap), and what the last walk left. Nothing of it is carried by an install; which nodes are dormant is in the stage's bytes
 * (`RunningStage.reasons`), and a forward count's end in its clock's second slot.
 */
export class RunningDormancy {
  /** How many nodes the last walk found dormant. */
  dormant = 0

  constructor(
    readonly plan: PlanDormancy,
    readonly work: Uint8Array,
    readonly candidate: Uint8Array,
    /** The nodes the plan does not hear, by index. */
    readonly unheard: Int32Array,
  ) {}
}

/** A walk's scratch and the unheard nodes per plan stage, shared by its copies. */
const scratch = new WeakMap<PlanDormancy, { readonly work: Uint8Array; readonly candidate: Uint8Array; readonly unheard: Int32Array }>()

/** A stage copy's dormancy from its plan's (`PlanStage.dormancy`); null for none. */
export const makeDormancy = (plan: PlanDormancy | undefined): RunningDormancy | null => {
  if (plan === undefined) return null
  let found = scratch.get(plan)
  if (found === undefined) {
    const unheard: number[] = []
    for (let n = 0; n < plan.flags.length; n++) if (((plan.flags[n] as number) & NODE_UNHEARD) !== 0) unheard.push(n)
    found = { work: new Uint8Array(plan.flags.length), candidate: new Uint8Array(plan.flags.length), unheard: Int32Array.from(unheard) }
    scratch.set(plan, found)
  }
  return new RunningDormancy(plan, found.work, found.candidate, found.unheard)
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

/** Node `n` of `stage` is kept from its turn (inside an off use, dormant, not heard): what a walk of another stage reads of it. */
const keptAt = (stage: RunningStage, n: number): boolean => stage.reasons.length > 0 && hasReason(stage, n, REASONS)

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
 * Whether reader `r` of `stage` (a node, or `nodes + s` for a use) reads now by `kind` (`READ_*`), given what runs there (`live`: this walk's
 * for its own stage; null across the boundary, where the shared stage's bytes and switches say, as its last walk left them).
 */
const readsNow = (stage: RunningStage, plan: PlanDormancy | null, live: Uint8Array | null, r: number, how: number): boolean => {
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
  if (live !== null ? live[r] !== 1 : keptAt(stage, r)) return false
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
  const end = plan.readStart[n + 1] as number
  for (let e = plan.readStart[n] as number; e < end; e++) {
    const how = hows[e] as number
    if ((how & READ_ACROSS) === 0) {
      if (readsNow(stage, plan, work, readers[e] as number, how)) return true
      continue
    }
    // Across the voice→shared boundary: by what the shared stage runs (its last walk, before this one).
    if (across === null) return true
    const dormancy = across.dormancy
    if (readsNow(across, dormancy === null ? null : dormancy.plan, null, readers[e] as number, how)) return true
  }
  return false
}

/** A node of `stage` carries what it writes now (`live` its walk's): it runs, or, off, passes its pairs at a paired output (`paired`). */
const carries = (stage: RunningStage, plan: PlanDormancy | null, live: Uint8Array | null, f: number, paired: boolean): boolean => {
  if (plan !== null && ((plan.flags[f] as number) & NODE_UNHEARD) !== 0) return false
  if (live !== null && live[f] !== 1) return false
  const sw = (stage.nodes[f] as RunningNode).switch
  if (sw === null || baseOf(sw.state[SWITCH_STATE] as number) !== OFF) return true
  return paired && passing(sw)
}

/**
 * Something that carries feeds node `n` at an audio input now (forward, rule 8): a feeder of `stage` (this walk's `work`), read across the
 * uses it is inside of (the outermost one not plainly running decides: off, its boundary passes its pair or nothing; fading, it carries); a
 * global one (`global`, which runs unless off); or one outside (a voice→shared boundary).
 */
const fedNow = (stage: RunningStage, plan: PlanDormancy, work: Uint8Array, global: RunningStage | null, n: number): boolean => {
  const end = plan.feedStart[n + 1] as number
  for (let e = plan.feedStart[n] as number; e < end; e++) {
    const f = plan.feeder[e] as number
    const paired = ((plan.feedHow[e] as number) & FEED_PAIRED) !== 0
    if (f === FEED_OUTSIDE) return true
    if (f < 0) {
      if (global === null) return true
      const dormancy = global.dormancy
      if (carries(global, dormancy === null ? null : dormancy.plan, null, -1 - f, paired)) return true
      continue
    }
    let decided = false
    const crossEnd = plan.crossStart[e + 1] as number
    for (let c = plan.crossStart[e] as number; c < crossEnd; c++) {
      const scopes = stage.scopes
      if (scopes === null) break
      const sw = scopes.switches[plan.cross[c] as number] as RunningSwitch
      const state = baseOf(sw.state[SWITCH_STATE] as number)
      if (state === RUNNING) continue
      decided = true
      if (state !== OFF || (plan.crossPaired[c] === 1 && passing(sw))) return true
      break
    }
    if (!decided && carries(stage, plan, work, f, paired)) return true
  }
  return false
}

/**
 * A tail at the cap of ADR-0005's `tailSeconds` (its frames at `MAX_TAIL_SECONDS`): not known to have ended, so the node does not go forward
 * dormant (ADR-0008 rule 8), as an infinite tail never sleeps (rule 9). The tail is whole frames (`stopTail`), the cap's at least as many.
 */
const endless = (stage: RunningStage, sw: RunningSwitch): boolean => (sw.state[SWITCH_TAIL] as number) >= MAX_TAIL_SECONDS * stage.context.sampleRate

/**
 * A node the walk never takes away: one fading by its own switch (it finishes its fade, and a dormant one wakes for it, so what reads it
 * again within the fade reads what the render without walks does), or, at an install's adopt (`made`: the install's kept nodes by their
 * place in the running stage, −1 for a new one), one the install made new, which runs its first block. Its forward count stands. A node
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

/** What the walk takes away from what would run (`work`), backward then forward, until nothing changes (see the header). Allocates nothing. */
const takeAway = (stage: RunningStage, dormancy: RunningDormancy, across: RunningStage | null, global: RunningStage | null, made: Int32Array | null): void => {
  const plan = dormancy.plan
  const flags = plan.flags
  const nodes = stage.nodes
  const count = nodes.length
  const now = stage.clock[0] as number
  const work = dormancy.work
  const candidate = dormancy.candidate
  let changed = true
  while (changed) {
    changed = false
    for (let n = count - 1; n >= 0; n--) {
      if (work[n] !== 1 || ((flags[n] as number) & NODE_SIDE) !== 0 || pinned(nodes[n] as RunningNode, made, n)) continue
      if (readNow(stage, plan, work, across, n)) continue
      work[n] = 0
      changed = true
    }
    for (let n = 0; n < count; n++) {
      if (work[n] !== 1 || ((flags[n] as number) & NODE_FORWARD) === 0) continue
      const sw = (nodes[n] as RunningNode).switch as RunningSwitch
      const state = sw.state
      if (state[SWITCH_STATE] !== RUNNING) continue
      if (fedNow(stage, plan, work, global, n)) {
        candidate[n] = 0
        continue
      }
      // Its feeders stopped: its count begins, against its tail from the values it holds now.
      if ((state[SWITCH_QUIET] as number) < 0) {
        state[SWITCH_QUIET] = now
        sw.stopTail(nodes[n] as RunningNode)
      }
      // A tail at the cap never ends: not a candidate, so no deadline is set for it.
      if (endless(stage, sw)) {
        candidate[n] = 0
        continue
      }
      candidate[n] = 1
      if (now - (state[SWITCH_QUIET] as number) < (state[SWITCH_TAIL] as number)) continue
      work[n] = 0
      changed = true
    }
  }
}

/**
 * The walk of a stage copy (see the header): what runs from the next block, each node's dormancy reason set by it and the node settled
 * where it changed (the one stop, the one wake: `suspend.ts`), and the forward counts still running. At an install's adopt (`made`: its
 * kept nodes by their place in the running stage) every node is settled, since the bytes are new. `across` is the shared stage for a voice copy (walked before it),
 * `global` the instrument's global stage. Allocates nothing.
 */
export const walkDormancy = (stage: RunningStage, across: RunningStage | null, global: RunningStage | null, made: Int32Array | null = null): void => {
  const dormancy = stage.dormancy
  stage.switchEvents[WALK] = 0
  if (dormancy === null || !dormancy.plan.walks) return
  walkCount++
  // Its nodes' states may now hold what a start from silence puts back (a forward count, a reason).
  stage.unsettled = true
  const plan = dormancy.plan
  const flags = plan.flags
  const nodes = stage.nodes
  const count = nodes.length
  const clock = stage.clock
  const work = dormancy.work
  const candidate = dormancy.candidate
  // What would run: every heard node not inside an off use, not off (or off and passing its pairs or feeding its line).
  for (let n = 0; n < count; n++) {
    candidate[n] = 0
    if (((flags[n] as number) & NODE_UNHEARD) !== 0 || gatedAt(stage, n)) {
      work[n] = 0
      continue
    }
    const sw = (nodes[n] as RunningNode).switch
    work[n] = sw === null || baseOf(sw.state[SWITCH_STATE] as number) !== OFF || pairsRead(sw) ? 1 : 0
  }
  takeAway(stage, dormancy, across, global, made)
  // Applied: each node's reason, and the node stopped or woken where it changed; the forward counts still running.
  const rendered = made === null
  let deadline = NO_DEADLINE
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
    if (sw === null) continue
    if (candidate[n] === 1) {
      if (work[n] === 1) {
        const end = (sw.state[SWITCH_QUIET] as number) + (sw.state[SWITCH_TAIL] as number)
        if (end < deadline) deadline = end
      }
    } else if (!pinned(node, made, n)) sw.state[SWITCH_QUIET] = -1
  }
  // At an install the bytes are new: every node is settled by what its state says it was (`settleAll`).
  if (!rendered) settleAll(stage)
  // Each dormant node with its own switch running: its readers that run hold what it left (rule 5); with none running, nothing holds.
  for (let n = 0; n < count; n++) {
    if (!hasReason(stage, n, REASON_DORMANT)) continue
    const sw = (nodes[n] as RunningNode).switch
    if (sw !== null) heldPhase(sw, clock, readNow(stage, plan, work, across, n))
  }
  dormancy.dormant = dormant
  clock[DEADLINE] = deadline
  // Readers whose source's phase moved (a stop, a wake) settle now, at the frame each read last.
  if (rendered && stage.switchEvents[HOLD_EVENTS] !== 0 && stage.context.frames > 0) settleStage(stage, stage.context.frames - 1)
}

/** A walk is due at this block's end: a switch moved (`WALK` 1), or a forward count ended. */
export const walkDue = (stage: RunningStage): boolean => {
  const dormancy = stage.dormancy
  return dormancy !== null && (stage.switchEvents[WALK] === 1 || (stage.clock[0] as number) >= (stage.clock[DEADLINE] as number))
}

/**
 * A stage copy starts from silence (a voice's start), after its nodes are put back (`suspend.ts`'s `startFromSilence`): nothing of it is
 * dormant, no forward count has an end to wait for, and a walk is due at its first block's end where a switch of it may be away from
 * rest (`RESTLESS`), or where another stage makes something of it dormant (`WALK_FIRST`): the masks apply from its second block (rule
 * 10). Allocates nothing.
 */
export const restartDormancy = (stage: RunningStage): void => {
  const dormancy = stage.dormancy
  if (dormancy === null) return
  stage.switchEvents[WALK] = stage.switchEvents[RESTLESS] !== 0 ? 1 : WALK_FIRST
  dormancy.dormant = 0
  stage.clock[DEADLINE] = NO_DEADLINE
}

/**
 * A stage copy is at rest: no node of it has a reason not to take its turn or a wake fade (no byte set), every switch of it (its nodes'
 * and its uses') runs plainly, and no node it keeps is still marked as kept from its turn in the graph it came from. With the stages it
 * reads at rest too, a walk takes nothing away (every heard node has a reader that reads, every feeder carries) and no node needs
 * settling: what `adoptDormancy` checks before it walks, a loop over the switches. Allocates nothing.
 */
export const atRest = (stage: RunningStage): boolean => stage.marked === 0 && switchesAtRest(stage.switches)

/**
 * `atRest` for a copy made over the running copy `from`, without reading its switches where the running copy says it for them: `from`
 * has no byte set (it sounds, so it is settled: no reason, no wake fade), its last full read found every switch running, on and unbound
 * and none was set since (`RESTLESS` 0), and the install made no node new (`made`: a kept node's switch state is the running node's).
 * A stage with uses reads its switches (a use made new has a switch the running copy does not speak for), as does any other. Allocates
 * nothing.
 */
const restsOver = (stage: RunningStage, from: RunningStage, made: Int32Array): boolean => {
  if (stage.marked !== 0) return false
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
 * out (`resyncScopes`) and its clock is the running stage's. A copy that sounds (an insert graph, an instrument's global and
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
export const adoptDormancy = (stage: RunningStage, from: RunningStage, across: RunningStage | null, global: RunningStage | null, made: Int32Array, still: boolean): void => {
  stage.switchEvents[WALK] = 1
  if (still && restsOver(stage, from, made)) return
  const dormancy = stage.dormancy
  if (dormancy !== null && dormancy.plan.walks && !stage.fresh) walkDormancy(stage, across, global, made)
  else settleAll(stage)
  stage.switchEvents[WALK] = 1
}

/** `walkShared`'s result, bit by bit as `PlanDormancy.outside` names what a stage reads: the shared stage walked, a global switch moved; and, two bits up, each may leave something of a voice that starts from silence unread or unfed. */
const ACROSS_FIRST_SHIFT = 2

/**
 * An instrument's walks at its block's end (`Instrument.render`), first the shared stage's, where due or where a global switch changed
 * and a global node feeds it; then each sounding voice copy's (`walkCopy`). Returns what the voices' walks need to know (the shared stage
 * walked, a global switch moved; a switch there away from rest or a node there dormant, for a voice's first block). Allocates nothing.
 */
export const walkShared = (global: RunningStage, shared: RunningStage): number => {
  const events = global.switchEvents
  const moved = events[WALK] !== 0
  events[WALK] = 0
  let across = moved ? OUTSIDE_GLOBAL : 0
  const dormancy = shared.dormancy
  if (dormancy !== null && ((moved && (dormancy.plan.outside & OUTSIDE_GLOBAL) !== 0) || walkDue(shared))) {
    walkDormancy(shared, null, global)
    across |= OUTSIDE_SHARED
  } else shared.switchEvents[WALK] = 0
  if (shared.switchEvents[RESTLESS] !== 0 || (dormancy !== null && dormancy.dormant > 0)) across |= OUTSIDE_SHARED << ACROSS_FIRST_SHIFT
  if (events[RESTLESS] !== 0) across |= OUTSIDE_GLOBAL << ACROSS_FIRST_SHIFT
  return across
}

/**
 * A sounding voice copy's walk at the instrument's block end: where due; where the shared stage walked or a global switch changed and the
 * voice's plan reads that stage (`PlanDormancy.outside`: a shared node reads one of its outputs, a global node feeds one of its audio
 * inputs); or at the end of its first block (`WALK_FIRST`) where such a stage may leave something of it unread or unfed (`across`, from
 * `walkShared`). Allocates nothing.
 */
export const walkCopy = (copy: RunningStage, shared: RunningStage, global: RunningStage, across: number): void => {
  const dormancy = copy.dormancy
  const walk = copy.switchEvents[WALK] as number
  if (dormancy === null) {
    if (walk !== 0) copy.switchEvents[WALK] = 0
    return
  }
  const outside = dormancy.plan.outside
  if ((across & outside) !== 0 || walk === 1 || (walk === WALK_FIRST && ((across >> ACROSS_FIRST_SHIFT) & outside) !== 0) || (copy.clock[0] as number) >= (copy.clock[DEADLINE] as number)) walkDormancy(copy, shared, global)
  else if (walk !== 0) copy.switchEvents[WALK] = 0
}

/** An insert graph's walk at its block's end (`FxGraph.process`). Allocates nothing. */
export const walkGraph = (stage: RunningStage): void => {
  if (walkDue(stage)) walkDormancy(stage, null, null)
  else if (stage.switchEvents[WALK] !== 0) stage.switchEvents[WALK] = 0
}

/** Node `n`'s state in a stage copy, for the tests: 'unheard', 'dormant' or 'running'. */
export const dormancyOf = (stage: RunningStage, n: number): 'unheard' | 'dormant' | 'running' => {
  if (hasReason(stage, n, REASON_UNHEARD)) return 'unheard'
  return hasReason(stage, n, REASON_DORMANT) ? 'dormant' : 'running'
}
