import type { RunningNode, RunningStage, RunningSum } from './executor'
import type { RunningTable } from './param-table'
import { RESUMED_DORMANT, clearedSwitch, haltSwitch, halted, hushOf, resumeSwitch, startSwitch, unhushSwitch, waking } from './switch'

/*
 * A node that does not take its turn (ADR-0008 rules 5 to 10 and 13, I4b "Dormancy": one state, one stop, one wake).
 *
 * **One byte per node per stage copy** (`RunningStage.reasons`) holds the reasons the node does not take its turn: it is inside a use that
 * is not running (`REASON_GATED`, rule 13, set by `scope.ts` from the uses' switches), dormant (`REASON_DORMANT`, rule 7, set by the
 * walk, `dormancy.ts`), not heard by its plan (`REASON_UNHEARD`, rule 7's static part, the plan's), or stopped by silence
 * (`REASON_ASLEEP`, rules 8 and 9, set as the stage's order reaches it, `silence.ts`: nothing arrives at its audio inputs and its tail
 * has passed; which silence, a stopped part's or a quiet entry's, is in its own state). `runStage` tests the byte once, at the top of
 * its loop: with a reason in it the node is skipped (`skippedTurn`). The byte is derived: a build makes it from the plan, the uses'
 * states, the walk and the nodes' own states, and nothing of it is carried from one copy to another.
 *
 * **One stop and one wake** serve every reason. `settle` is called where a node's reasons changed: with a reason and not yet stopped, the
 * node is stopped (a fade of its own switch in flight ends where it goes, what it wrote is cleared once at its next turn, and when it
 * last ran is recorded only if it ran since its last stop: `switch.ts`'s `haltSwitch`); with none left, it is woken (rule 6 judged once,
 * `resumeSwitch`). What must outlive an install is in the node's own state, where its switch's is (`switch.ts`: why it stopped, when it
 * last ran, its wake fade, its silent count and which silence stopped it), which an install shares with a kept node: so an install only derives the bytes again and
 * settles every node (`dormancy.ts`'s `adoptDormancy`), with no case for what a node was. A node with no switch has nothing to keep. A
 * stage that starts from silence puts all of it back by one path (`startFromSilence`).
 *
 * **A wake from dormancy** (rule 4): a node that keeps its input in its state and has an audio input wired is reset and takes its inputs
 * in over one fade (`WAKING`, `switch.ts`'s `wakeGains`); every node woken from dormancy takes its wired parameters up from their
 * sources' frame 0 of the block it wakes in (`freshen`), so nothing ramps from a value it held when it stopped. Nothing here allocates in
 * a block.
 */

/** `RunningStage.reasons`: why the node does not take its turn. */
export const REASON_GATED = 1
export const REASON_DORMANT = 2
export const REASON_UNHEARD = 4
/**
 * Stopped by silence (ADR-0008 rules 8 and 9, `silence.ts`): its wired audio inputs are all silent and its tail has passed. Under
 * stopped inputs it is dormant (nothing arrives), under a quiet one it sleeps: which, its own state says (`switch.ts`'s `HUSH`).
 */
export const REASON_ASLEEP = 8
/** Every reason: a byte with one of them skips the node. */
export const REASONS = REASON_GATED | REASON_DORMANT | REASON_UNHEARD | REASON_ASLEEP
/** The stop has been applied in this copy (`settle`): what makes it idempotent here, as the node's own state makes it across copies. */
const STOPPED = 16
/** What the node wrote is to be cleared at its next skipped turn: the one "outputs cleared" flag of a node kept from its turn. */
const CLEAR = 32
/** It runs with its audio inputs under the wake fade (rule 4). Not a reason: a byte with only this runs the node. */
export const WAKING = 64
/** A dormancy reason has held since the stop (`setDormant`): what a node without a switch, which has no state of its own, is woken by. */
const DOZED = 128

/** In a byte with a reason: the node's skipped turn has something to do (`skippedTurn`): what it wrote is still to be cleared. */
export const SKIP_WORK = CLEAR

/** A stage with nothing that can keep a node from its turn (no use, nothing dormant) has no bytes. */
export const NO_REASONS = new Uint8Array(0)

/** Node `n`'s byte is `value`: the stage keeps count of the bytes that are set, and shows them to `runStage` while one is. */
const put = (stage: RunningStage, n: number, value: number): void => {
  const reasons = stage.reasons
  const was = reasons[n] as number
  if (was === value) return
  reasons[n] = value
  if ((was === 0) === (value === 0)) return
  stage.marked += value === 0 ? -1 : 1
  stage.skips = stage.marked > 0 ? reasons : null
}

/** Reason `bit` holds for node `n` or no longer does. Only the byte: `settle` stops or wakes the node. */
export const setReason = (stage: RunningStage, n: number, bit: number, on: boolean): void => {
  const was = stage.reasons[n] as number
  put(stage, n, on ? was | bit : was & ~bit)
}

/** Node `n` has reason `bit`. */
export const hasReason = (stage: RunningStage, n: number, bit: number): boolean => ((stage.reasons[n] as number) & bit) !== 0

/**
 * A node woken from dormancy takes its wired parameters up where their sources are in the block it wakes in: each table ramps from its
 * sources' frame 0, as in a first block (ADR-0004 "Rates and smoothing" rule 1), not from the value it held when the node stopped. (The
 * sources run before it in that block; taken at the block's end before, one that was dormant too would still read as cleared.)
 */
const freshen = (node: RunningNode): void => {
  const tables = node.tables
  for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).fresh = true
}

/**
 * Node `n` of `stage` settled by its byte, where its reasons may have changed (a use's state, a walk, an install): the one stop where a
 * reason holds and it is not stopped, the one wake where none is left and it was. `longAgo`: no block came before the reason (a use read
 * off in a first block), so what the node holds is from long ago. In the stage's first block from silence the wake makes no fade and
 * counts any absence (`switch.ts`'s `firstBlock`, read there from the clock). Allocates nothing.
 */
export const settle = (stage: RunningStage, n: number, longAgo: boolean): void => {
  const node = stage.nodes[n] as RunningNode
  const sw = node.switch
  const byte = stage.reasons[n] as number
  const why = byte & REASONS
  if (why !== 0) {
    // The one stop: here once; in the node's state once for every copy it has been kept through.
    if ((byte & STOPPED) === 0) put(stage, n, (byte & ~WAKING) | STOPPED | CLEAR)
    if (sw !== null) haltSwitch(node, sw, why, stage.clock, longAgo)
    return
  }
  // The one wake: stopped in this copy, or in the copy an install kept it from.
  const stopped = (byte & STOPPED) !== 0
  if (!stopped && (sw === null || !halted(sw))) return
  let next = byte & ~(STOPPED | CLEAR | DOZED)
  let woke = (byte & DOZED) !== 0 ? RESUMED_DORMANT : 0
  if (sw !== null) {
    woke = resumeSwitch(node, sw, stage.clock)
    // Its inputs' wake fade begins, or one that a stop interrupted goes on.
    if (waking(sw)) next |= WAKING
  }
  put(stage, n, next)
  if (woke === RESUMED_DORMANT) freshen(node)
}

/** `setReason` for a dormancy reason (`REASON_DORMANT`, `REASON_UNHEARD`): the byte remembers it until the wake. */
export const setDormant = (stage: RunningStage, n: number, bit: number, on: boolean): void => {
  const was = stage.reasons[n] as number
  put(stage, n, on ? was | bit | DOZED : was & ~bit)
}

/** Every view node `n` writes: its outputs, its sums' targets and a sink's input of its own (`scope.ts`), each frame to 0. */
const clearWrites = (stage: RunningStage, n: number, node: RunningNode): void => {
  const ios = node.ios
  for (let r = 0; r < ios.length; r++) {
    const outputs = (ios[r] as RunningNode['ios'][number]).outputs
    for (let p = 0; p < outputs.length; p++) {
      const views = outputs[p] as readonly Float32Array[]
      for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
    }
  }
  const sums = node.sums
  for (let k = 0; k < sums.length; k++) {
    const targets = (sums[k] as RunningSum).targets
    for (let c = 0; c < targets.length; c++) (targets[c] as Float32Array).fill(0)
  }
  const scopes = stage.scopes
  const sink = scopes === null ? null : scopes.sinks[n]
  if (sink !== null && sink !== undefined) {
    const views = sink.views
    for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
  }
}

/**
 * Node `n`'s turn while a reason keeps it from it (`runStage`): no sums, no tables, no `process`, no pass, no line fed. What it wrote is
 * cleared, at the first such turn after it stopped (the block it stopped in keeps its last frames for what reads them after the
 * stage) and at the turn after each block in which a use's boundary wrote into one of its buffers (`rearm`), so every reader reads the
 * silence an off node leaves (rule 5), and its readers' sums leave it out. Allocates nothing.
 */
export const skippedTurn = (stage: RunningStage, n: number, node: RunningNode): void => {
  const byte = stage.reasons[n] as number
  if ((byte & CLEAR) === 0) return
  stage.reasons[n] = byte & ~CLEAR
  clearWrites(stage, n, node)
  if (node.switch !== null) clearedSwitch(node.switch)
}

/**
 * A use's boundary wrote into a buffer of node `n` (`scope.ts`: a fade in place, a crossfade with its pair's source, its pair passed):
 * the buffer no longer holds what the node left. A node kept from its turn does not write it again, so it owes it its leftover, silence,
 * at its next turn: the boundary's next block then reads that, never its own last block (ADR-0008 rule 17: a point's buffer holds what
 * its producer left before each use on it works on it). Whatever the reason the node does not take its turn. Allocates nothing.
 */
export const rearm = (stage: RunningStage, n: number): void => {
  const byte = stage.reasons[n] as number
  if ((byte & STOPPED) !== 0) stage.reasons[n] = byte | CLEAR
}

/**
 * At an install, before its walk: whether silence keeps a node from its turn is in the node's own state (`switch.ts`'s `HUSH`), which a
 * kept node brings with it, so its bit in this copy follows it, where the new plan lets it stop by silence (it listens: `listens`). One
 * the new plan does not (a value output of it now read, a stage left with no listener) loses its silence here, and the install's
 * settling wakes it by the one wake, reset as a wake by silence is. Only the bytes and that mark: the install settles every node.
 * Allocates nothing.
 */
export const markSilenced = (stage: RunningStage): void => {
  const reasons = stage.reasons
  const nodes = stage.nodes
  for (let n = 0; n < reasons.length; n++) {
    const node = nodes[n] as RunningNode
    const sw = node.switch
    if (sw === null) continue
    const hushed = hushOf(sw) !== 0
    if (hushed && node.listens === null) unhushSwitch(sw)
    setReason(stage, n, REASON_ASLEEP, hushed && node.listens !== null)
  }
}

/** Node `n`'s wake fade has ended (`switch.ts`'s `wakeOver`): it runs plainly. */
export const woken = (stage: RunningStage, n: number): void => {
  put(stage, n, (stage.reasons[n] as number) & ~WAKING)
}

/**
 * The stage starts from silence (a voice's start): its next block is a first block (ADR-0008 rule 1), in which every part that is heard
 * and not switched off runs, with no fade. One path, whatever the copy did since it last started (it walked or not, an install settled
 * it, left it alone or made it), and running it again before a block is rendered changes nothing:
 *
 * - no node is dormant, and silence keeps none from its turn: those reasons go (the unheard and the nodes inside an off use keep
 *   theirs);
 * - every node is settled by the reasons left: one that was dormant in the last block the copy rendered, or that the copy an install
 *   made this one over kept from its turn for a reason this copy does not have, is woken by the one wake, which in a first block makes
 *   no fade and counts any absence (`switch.ts`'s `firstBlock`: rule 6; one that keeps its input in its state is reset, rule 4). What
 *   was reset starts as a new voice's does, but for the phase of a source that runs free;
 * - every dormancy mark from before the start is consumed, in the byte and in the node's own state, whether or not another reason
 *   still holds: such a node is reset here (`startSwitch`), and the reason left ends later by its own rule;
 * - no wake fade is left from before, and no silent count runs (`startSwitch`).
 *
 * `dormancy.ts`'s `restartDormancy` puts the walk's own counts back. Allocates nothing.
 */
export const startFromSilence = (stage: RunningStage): void => {
  const reasons = stage.reasons
  const nodes = stage.nodes
  for (let n = 0; n < reasons.length; n++) {
    const byte = reasons[n] as number
    if ((byte & (REASON_DORMANT | REASON_ASLEEP)) !== 0) put(stage, n, byte & ~(REASON_DORMANT | REASON_ASLEEP))
    settle(stage, n, false)
    const node = nodes[n] as RunningNode
    if (node.switch !== null) startSwitch(node, node.switch, (reasons[n] as number) & REASONS, stage.clock)
    // No fade, and no "was dormant" from before the start: a node still kept from its turn by a use keeps that reason alone. (One its
    // plan does not hear keeps `DOZED` with that reason: it is the dormancy that still holds.)
    const now = reasons[n] as number
    const left = (now & REASON_UNHEARD) !== 0 ? now & ~WAKING : now & ~(WAKING | DOZED)
    if (left !== now) put(stage, n, left)
  }
  stage.unsettled = false
}

/**
 * Every node of a stage settled by its byte, at an install (the bytes derived again from the new plan, the uses' states, the walk and,
 * for silence, the node's own state) or where a stage is made: a kept node that did not take its turn and still does not stays as it was (its state says so), one the new
 * plan stops is stopped, one it frees is woken, and a wake fade in flight goes on. No case for what a node was. Allocates nothing.
 */
export const settleAll = (stage: RunningStage): void => {
  const reasons = stage.reasons
  const nodes = stage.nodes
  for (let n = 0; n < reasons.length; n++) {
    settle(stage, n, false)
    const sw = (nodes[n] as RunningNode).switch
    if (sw !== null && waking(sw) && ((reasons[n] as number) & REASONS) === 0) put(stage, n, (reasons[n] as number) | WAKING)
  }
}
