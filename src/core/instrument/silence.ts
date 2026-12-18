import { type DspNode, LIVE_INPUTS, MAX_TAIL_SECONDS } from '../dsp'
import type { RunningNode, RunningStage } from './executor'
import { type RunningTable, TABLE_TARGET } from './param-table'
import { REASONS, REASON_ASLEEP, SKIP_WORK, setReason, settle, skippedTurn } from './suspend'
import {
  EMPTY_FED,
  RESTLESS,
  type RunningSwitch,
  SILENT_NOT,
  SILENT_QUIET,
  SILENT_STOPPED,
  QUIET_PAUSED,
  SWITCH_DEADLINE,
  SWITCH_EMPTY,
  SWITCH_MOVED,
  SWITCH_QUIET,
  SWITCH_TAIL,
  fadingNow,
  hushOf,
  hushSwitch,
  leftOut,
  silentStill,
  toClear,
  unhushSwitch,
} from './switch'

/*
 * Nothing arrives (ADR-0008 rules 8 and 9, I4b "Sleep": one mechanism for forward dormancy and sleep). A node with a switch and a wired
 * input that carries audio, neither a `generator` nor `sideEffects`, with no read output that carries a value (`plan-dormancy.ts`'s
 * `NODE_FORWARD`), reads the silent state of the buffers those inputs read, block by block, as its stage's order reaches it:
 *
 * * **A buffer's silent state** is kept where the buffer's content is decided, and nowhere else. A node's output is silent from the turn
 *   the node first skips, when what it wrote is cleared (`suspend.ts`'s `skippedTurn`, a switch's `clearOutputs`), until it runs again:
 *   its byte of reasons and its switch say so, and nothing is copied from them. The cause is *stopped*, or *quiet* where silence stopped
 *   the node under a quiet buffer (`switch.ts`'s `HUSH`). A paired output of a bypassed node, and a use's point its boundary passes
 *   into, run for their readers. An output a routing node does not write now (`DspNode.live`: the router's other outputs, the audio
 *   switch's while it is off) is *stopped* (rule 8), and one it writes is as silent as the inputs it reads now: silence passes through it,
 *   by its own `Listening` (`through`), while it runs and reads its choice. An entry of the stage is *quiet* in a block whose frames are all under −100 dBFS on every channel
 *   (`scanEntry`, once a block before the stage's nodes, in an insert graph and an instrument's shared stage): the graph's input, for
 *   *Track in*, *Return in*, *Group in* and *Master in*, and each `sum` boundary's target. Anything else a running node writes is
 *   running. A source that sums several is silent when all are, quiet when one is quiet.
 * * **The count.** In the first block all its sources are silent the node's silent count starts (the stage's clock there, in its state
 *   beside the stop time), its tail worked out from the values it holds then and again after every block it runs while it counts
 *   (`RunningSwitch.stopTail`, which calls the declaration only where a value changed). Its deadline is the count's start plus the
 *   longest of those tails (`SWITCH_DEADLINE`): a tail turned down never shortens it, since what rang before still rings out. It runs
 *   while the block's start is before the deadline, and after it until its own output in its last counted turn was under −80 dBFS on
 *   every frame (`quietOutputs`, read only where a stop is decided: a tail declared short still cuts nothing above that); a node with
 *   no declared tail stops in the first such block, as does one whose deadline passes in its count's first block; one whose inputs have
 *   been silent since its state was last reset (a voice's start from silence among the resets) has nothing to ring out and stops at
 *   once. None of them stops while one of its instances says it is not at rest (`DspNode.atRest`: the compressor, which holds its gain
 *   reduction with no tail and no reset): it runs on and asks again. Never while its tail is at the cap (not known to end), nor, under a
 *   quiet buffer (rule 9), after a block in which one of its tables moved (one at audio rate handed the node a buffer, one at block rate left the parameter on another value): its count is
 *   paused then, its tail not worked out, and starts again at the first turn that ends with its tables still (`QUIET_PAUSED`). Under
 *   stopped buffers alone (rule 8) a
 *   moving table does not keep it awake. The time it does not run for another reason (its switch, a use, dormancy) is no part of a
 *   count: it is frozen then, not ringing out, and a count starts again after it. A first block (its stage's from silence, its own after
 *   an install made it) runs every part, nothing stops by silence in the block after an install's adopt either (the copy's views are
 *   new and empty there, so a kept node's last counted turn can't be read: the owner's call, 2026-11-29), and a node whose own switch
 *   fades runs to its fade's end (woken for it where silence had stopped it, as a dormant node is): they only count. A count is not
 *   started again by either, only not ended in that block; a node silence stopped stays stopped.
 * * **The stop** is the one stop (`suspend.ts`, `REASON_ASLEEP`), with no fade; what it wrote is cleared in the same turn, so its readers
 *   later in the block read silence, and its bindings' readers hold what they read last (rule 5: it is not dormant, so the last walk
 *   found a reader of it, and one stopped by silence counts there as one that runs).
 * * **The wake** is the one wake, in the block one of its sources is no longer silent, at its turn (what feeds it ran before it), so no
 *   block late: reset where it keeps its input in its state (its tail has passed), with no input fade, since what arrives starts from
 *   silence; its wired parameters from their sources' frame 0.
 * * **What it reads runs on.** A node stopped by silence still listens on everything it reads (ADR-0008 rule 7, the owner's call on
 *   2026-11-29): for the backward walk it is a reader like a running one, at its audio inputs and at its parameters, `cv`, gate and
 *   pitch, so the LFO or envelope it reads is running in the block it wakes in, and no walk follows its stop or its wake.
 *
 * While nothing a stage reads is silent (no node of it or of the stage before it kept from its turn or switched off, no entry quiet:
 * `listening`; a node the plan does not hear, which nothing heard reads, does not count) it checks that once a block and no node reads
 * anything: the shipped content, playing. Nothing here allocates.
 */

/** An entry is quiet in a block when every frame of every channel is under this: −100 dBFS (I4b decision 12). */
const QUIET_LEVEL = 1e-5

/** `RunningStage.clock`'s slot: the clock at the first frame of the last block in which nothing the stage reads was silent (−1: none yet). */
export const CLOCK_CLOSED = 1
/** `RunningStage.clock`'s slot: the frames of the block before (the last frame its nodes' buffers hold is at that less one). */
export const CLOCK_FRAMES = 3
/** `RunningStage.clock`'s length. */
export const CLOCK_SLOTS = 4

/** A byte that is never set: what a source reads that no node of the graph writes, or that is no entry. */
export const NO_BYTE = new Uint8Array(1)

/**
 * What a node that may stop when nothing arrives reads (`RunningNode.listens`): per buffer its wired audio inputs read (a sum's every
 * source), where that buffer's silent state is. Made with the node (its numbers once per plan node), never written in a block.
 */
export interface Listening {
  /** Per source, its producer's byte of reasons (its stage's `reasons`, and its place there); `NO_BYTE` and 0 for a buffer no node writes. */
  readonly bytes: readonly Uint8Array[]
  readonly at: Int32Array
  /** Per source, its producer's switch; null without one. */
  readonly switches: ReadonlyArray<RunningSwitch | null>
  /** Per source, 1 where it is a paired output of its producer: running while that node passes its pairs. */
  readonly paired: Int32Array
  /** Per source, the entry scan's byte (`StageSilence.entries`, and its place there); `NO_BYTE` and 0 for a buffer that is no entry. */
  readonly scans: readonly Uint8Array[]
  readonly scanAt: Int32Array
  /**
   * Per source written by a routing node (ADR-0008 rule 11): its stage's masks (`RunningRouting.lives`) and its place there, and the bit
   * of the output the buffer is (`1 << (LIVE_INPUTS + o)`), 0 for a source no routing node writes; and the routing node's own `Listening`
   * over its audio inputs, which silence passes through (null for none).
   */
  readonly lives: readonly Int32Array[]
  readonly liveAt: Int32Array
  readonly outBits: Int32Array
  readonly through: ReadonlyArray<Listening | null>
  /** Per source, the input port it reaches: a routing node's own `Listening` reads only the ports its mask has. */
  readonly ports: Int32Array
}

/** A stage copy's part in the silence rule (`RunningStage.silence`): null where no node of it can stop by it. */
export interface StageSilence {
  /** The stage whose buffers it reads besides its own (an instrument's global stage, for its voice and shared stages); null for none. */
  readonly upstream: RunningStage | null
  /** The stage its walk reads the readers of (an instrument's shared stage, for a voice copy: `dormancy.ts`'s `across`); null for none. */
  readonly across: RunningStage | null
  /** Per entry of the stage, 1 while it is quiet in this block (`scanEntry`). */
  readonly entries: Uint8Array
  /** How many of them are quiet now. */
  quiet: number
  /**
   * A buffer of the stage can be quiet (it has entries: an insert graph, an instrument's shared stage): each node of it that may stop
   * by silence notes, every block it runs, whether one of its tables moved (`watchTables`). False in a voice, whose silence is stopped
   * parts' alone.
   */
  readonly quietens: boolean
}

/** What a node's own last counted turn must have stayed under, on every frame of every output, for it to stop: −80 dBFS (`listen`). */
const STOP_LEVEL = 1e-4

/**
 * Every frame of the last block, `frames` long, of every view in `outputs` (a switch's `outputs`: what the node wrote in its last turn,
 * which nothing else writes) is under `STOP_LEVEL`; a frame that is not a number is not. Read only where a stop is decided. Allocates
 * nothing.
 */
const quietOutputs = (outputs: ReadonlyArray<readonly Float32Array[]>, frames: number): boolean => {
  for (let p = 0; p < outputs.length; p++) {
    const views = outputs[p] as readonly Float32Array[]
    for (let c = 0; c < views.length; c++) {
      const view = views[c] as Float32Array
      const end = frames < view.length ? frames : view.length
      for (let i = 0; i < end; i++) {
        const x = view[i] as number
        if (!(x < STOP_LEVEL && x > -STOP_LEVEL)) return false
      }
    }
  }
  return true
}

/**
 * Every instance of a node is at rest (`DspNode.atRest`; one without it always is). Read only where a stop is decided, last. Allocates
 * nothing.
 */
const atRest = (runs: readonly DspNode[]): boolean => {
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r] as DspNode
    if (run.atRest !== undefined && !run.atRest()) return false
  }
  return true
}

/** `QUIET_LEVEL` squared: a block whose squares add up to less has no frame at the level. */
const QUIET_ENERGY = QUIET_LEVEL * QUIET_LEVEL

/**
 * Entry `entry` of a stage for the coming block of `frames`: quiet when every frame of every channel of `channels` is under −100 dBFS
 * (a frame that is not a number is not quiet; no channels at all are silence). Once a block, before the stage's nodes. Allocates nothing.
 *
 * Three steps, the same answer as reading every frame against the level: a channel that sounds says so at its first frame nearly
 * always (a track playing: one comparison); else its frames' squares are added up, with no branch, and a sum under the level's square
 * means every frame is under the level (a silent block: that pass alone); else every frame is read (a block that is nearly quiet).
 */
export const scanEntry = (silence: StageSilence, entry: number, channels: readonly Float32Array[] | undefined, frames: number): void => {
  let quiet = 1
  if (channels !== undefined) {
    scan: for (let c = 0; c < channels.length; c++) {
      const view = channels[c] as Float32Array
      const end = frames < view.length ? frames : view.length
      if (end === 0) continue
      const first = view[0] as number
      if (!(first < QUIET_LEVEL && first > -QUIET_LEVEL)) {
        quiet = 0
        break
      }
      // Four sums side by side: one sum would wait for itself at every frame.
      let e0 = 0
      let e1 = 0
      let e2 = 0
      let e3 = 0
      const whole = end - (end & 3)
      for (let i = 0; i < whole; i += 4) {
        const a = view[i] as number
        const b = view[i + 1] as number
        const c2 = view[i + 2] as number
        const d = view[i + 3] as number
        e0 += a * a
        e1 += b * b
        e2 += c2 * c2
        e3 += d * d
      }
      for (let i = whole; i < end; i++) {
        const x = view[i] as number
        e0 += x * x
      }
      if (e0 + e1 + e2 + e3 < QUIET_ENERGY) continue
      for (let i = 0; i < end; i++) {
        const x = view[i] as number
        if (!(x < QUIET_LEVEL && x > -QUIET_LEVEL)) {
          quiet = 0
          break scan
        }
      }
    }
  }
  const entries = silence.entries
  const was = entries[entry] as number
  if (was === quiet) return
  entries[entry] = quiet
  silence.quiet += quiet - was
}

/**
 * Something a stage reads may be silent in the coming block: a node of it, or of the stage before it, is kept from its turn or may be
 * switched off, or an entry is quiet. False, every buffer its nodes read is running and every node of it runs; the clock says so
 * (`CLOCK_CLOSED`), which is what feeds a node reset before (`SWITCH_EMPTY`). Once a block. Allocates nothing.
 */
export const listening = (stage: RunningStage, silence: StageSilence): boolean => {
  const upstream = silence.upstream
  // A routing node leaves an output it does not write silent while it runs: with one here or upstream, the stage always listens.
  if (keeps(stage) || stage.switchEvents[RESTLESS] !== 0 || silence.quiet > 0 || stage.routing !== null) return true
  if (upstream !== null && (keeps(upstream) || upstream.switchEvents[RESTLESS] !== 0 || upstream.routing !== null)) return true
  stage.clock[CLOCK_CLOSED] = stage.clock[0] as number
  return false
}

/**
 * A node of the stage is kept from its turn, or under a wake fade, beyond those its plan does not hear: those never run and nothing
 * heard reads them (a reader of one would not be heard either), so they leave nothing silent that a node listens to. Allocates nothing.
 */
export const keeps = (stage: RunningStage): boolean => {
  const dormancy = stage.dormancy
  return stage.marked > (dormancy === null ? 0 : dormancy.unheard.length)
}

/**
 * The silent state of what `listens` reads, now: `SILENT_NOT` where one buffer is running; else `SILENT_QUIET` where one is quiet,
 * else `SILENT_STOPPED`. A producer's output is silent once the producer is kept from its turn and what it wrote is cleared (not while
 * a use's boundary writes into it), or once it is off and cleared, a paired output only while its pairs do not pass. A routing node's
 * output is stopped where its mask leaves it out, and else as silent as what it reads now (its own `Listening`, read with its mask:
 * `live`, −1 for every source). Allocates nothing.
 */
export const silentNow = (listens: Listening, live = -1): number => {
  const at = listens.at
  const bytes = listens.bytes
  const switches = listens.switches
  const paired = listens.paired
  const scans = listens.scans
  const scanAt = listens.scanAt
  const outBits = listens.outBits
  let cause = SILENT_STOPPED
  for (let k = 0; k < at.length; k++) {
    // A routing node's own sources: only the inputs its mask reads now.
    if (live >= 0) {
      const port = listens.ports[k] as number
      if (port >= 0 && port < LIVE_INPUTS && (live & (1 << port)) === 0) continue
    }
    // Its producer first: one kept from its turn, what it wrote cleared, leaves a stopped output (an entry node that is dormant too), or
    // a quiet one where silence stopped it under a quiet buffer; one switched off and cleared, a stopped one.
    const byte = (bytes[k] as Uint8Array)[at[k] as number] as number
    const sw = switches[k] as RunningSwitch | null
    if ((byte & REASONS) !== 0 && (byte & SKIP_WORK) === 0) {
      // Quiet only where silence alone keeps it from its turn: gated by a use, dormant or not heard, what it leaves is stopped.
      if ((byte & REASONS) === REASON_ASLEEP && sw !== null && hushOf(sw) === SILENT_QUIET) cause = SILENT_QUIET
      continue
    }
    if (sw !== null && leftOut(sw, paired[k] === 1)) continue
    // A routing node that takes its turn: an output it does not write is stopped, one it writes as silent as what it reads now. (One kept
    // from its turn whose buffer a use's boundary wrote into is past here only for that: what the boundary wrote runs.)
    const bit = outBits[k] as number
    if (bit !== 0 && (byte & REASONS) === 0) {
      const mask = (listens.lives[k] as Int32Array)[listens.liveAt[k] as number] as number
      if ((mask & bit) === 0) continue
      const inner = listens.through[k] as Listening | null
      if (inner !== null) {
        const through = silentNow(inner, mask)
        if (through === SILENT_NOT) return SILENT_NOT
        if (through === SILENT_QUIET) cause = SILENT_QUIET
        continue
      }
    }
    // Then, for an entry (the node that hands the graph's input on runs; a boundary's target no node writes), its scan.
    if ((scans[k] as Uint8Array)[scanAt[k] as number] !== 0) {
      cause = SILENT_QUIET
      continue
    }
    return SILENT_NOT
  }
  return cause
}

/**
 * What node `n` of `stage` last wrote has been cleared and nothing of it has been written since: it is kept from its turn, or off. Read
 * after the stage's run. Not for a buffer a use's boundary writes into, nor for a node with bypass pairs that is off (they may pass: it
 * says false). Allocates nothing.
 *
 * Some of its checks are a second safety, so no render changes without one of them:
 * * `SKIP_WORK`: frames still to be cleared, in the block that stopped the node. Where a use stopped it, its output is a boundary point,
 *   which is not asked about (`VoiceRecipe`). Where nothing reads it any more, no frame of it is heard. A test of this function holds it.
 * * `!toClear` and `leftOut` overlap: both say no to outputs still to be cleared, and an off node's turn clears before this is read. No
 *   test tells them apart.
 */
export const outputSilent = (stage: RunningStage, n: number): boolean => {
  if (stage.marked > 0) {
    const byte = stage.reasons[n] as number
    if ((byte & REASONS) !== 0) return (byte & SKIP_WORK) === 0
  }
  if (stage.switchEvents[RESTLESS] === 0) return false
  const sw = (stage.nodes[n] as RunningNode).switch
  return sw !== null && sw.bypass === null && leftOut(sw) && !toClear(sw)
}

/** Each table's parameter as the node holds it before its block (`watchTables`); a node has fewer tables than this, or counts as moved. */
const HELD = new Float64Array(256)

/**
 * Before the tables of a node that may stop by silence run its block, in a stage with entries: each parameter a wire moves as the node
 * holds it now, kept for `movedTables`. Allocates nothing.
 */
export const watchTables = (node: RunningNode): void => {
  const tables = node.tables
  const values = node.values
  const count = tables.length < HELD.length ? tables.length : HELD.length
  for (let t = 0; t < count; t++) HELD[t] = values[(tables[t] as RunningTable).param] as number
}

/**
 * After those tables ran: whether one of them moved in this block (ADR-0008 rule 9, decision 20, the twin's reading 14), into the node's
 * state: one evaluated per frame (audio rate) where it handed the node a buffer, whatever its value did (a source that holds still
 * hands none, though the formula worked out once in doubles can leave the value a hair off the float32 frame the last buffer ended on);
 * one evaluated per block where it left the parameter on another value than it held before the block. Allocates nothing.
 */
export const movedTables = (node: RunningNode, sw: RunningSwitch): void => {
  const tables = node.tables
  const buffers = node.buffers
  let moved = tables.length > HELD.length ? 1 : 0
  const count = tables.length < HELD.length ? tables.length : HELD.length
  for (let t = 0; t < count && moved === 0; t++) {
    const table = tables[t] as RunningTable
    if (table.audio) {
      if (buffers[table.param] !== null) moved = 1
      continue
    }
    const target = table.state[TABLE_TARGET] as number
    const held = HELD[t] as number
    if (target !== held && !(target !== target && held !== held)) moved = 1
  }
  sw.state[SWITCH_MOVED] = moved
}

/**
 * Node `n`'s turn while it would run (no reason keeps it from it; its own switch running or fading), in a block of `frames` > 0, while
 * `listening`: the silence rule (the header). `first`: a first block (the stage's from silence, the copy's first after an install's
 * adopt, or the node's own, just read): it runs, and only counts.
 * Returns `LISTEN_RUNS` (an input is not silent), `LISTEN_COUNTS` (all are, and it runs: its tail is worked out again after its turn,
 * `counted`) or `LISTEN_STOPS` (silence stops it here: the one stop is done and what it wrote cleared; it is skipped). Allocates nothing.
 */
export const LISTEN_RUNS = 0
export const LISTEN_COUNTS = 1
export const LISTEN_STOPS = 2
/** `LISTEN_COUNTS` under a quiet buffer (rule 9): after its turn a table that moved pauses the count (`counted`). */
export const LISTEN_QUIET = 3
export const listen = (stage: RunningStage, n: number, node: RunningNode, sw: RunningSwitch, listens: Listening, first: boolean): number => {
  const cause = silentNow(listens)
  const state = sw.state
  if (cause === SILENT_NOT) {
    state[SWITCH_EMPTY] = EMPTY_FED
    state[SWITCH_QUIET] = -1
    return LISTEN_RUNS
  }
  const clock = stage.clock
  const now = clock[0] as number
  const since = state[SWITCH_QUIET] as number
  // Kept awake by a table that moves under a quiet buffer: its tail is not worked out until a turn ends with its tables still.
  if (since === QUIET_PAUSED && cause === SILENT_QUIET) return LISTEN_QUIET
  if (since < 0 || (clock[CLOCK_CLOSED] as number) >= since) {
    // The count begins (one from before a block in which nothing the stage read was silent ended there: no node read anything in
    // that block to end it), against the tail of the values it holds now; a start from silence puts it back (`startSwitch`).
    state[SWITCH_QUIET] = now
    sw.stopTail(node)
    state[SWITCH_DEADLINE] = now + (state[SWITCH_TAIL] as number)
    stage.unsettled = true
  }
  const counts = cause === SILENT_QUIET ? LISTEN_QUIET : LISTEN_COUNTS
  // A first block runs every part, and a node whose own switch fades runs to its fade's end: they only count.
  if (first || fadingNow(sw)) return counts
  // A tail at the cap is not known to have ended (rule 8); a table that moved keeps it awake under a quiet buffer (rule 9).
  if ((state[SWITCH_TAIL] as number) >= MAX_TAIL_SECONDS * stage.context.sampleRate) return counts
  if (cause === SILENT_QUIET && state[SWITCH_MOVED] === 1) return counts
  // Fed since its state was last reset, it rings its tail out; never fed, it has nothing to ring out.
  const empty = state[SWITCH_EMPTY] as number
  const fed = empty === EMPTY_FED || (empty >= 0 && (clock[CLOCK_CLOSED] as number) >= empty)
  if (fed && now < (state[SWITCH_DEADLINE] as number)) return counts
  // Verified before it stops: one with a counted turn behind it (its count began before this block) stops only once that turn's output
  // was under −80 dBFS, the bound on what sleep cuts; else it takes this turn too and asks again at its next. Where its tail was rightly
  // declared that output is under it already. Never fed, or with no counted turn (a tail of 0, a deadline passed in the count's first
  // block), there is nothing to read.
  if (fed && (state[SWITCH_QUIET] as number) < now && !quietOutputs(sw.outputs, (clock[CLOCK_FRAMES] as number) | 0)) return counts
  // What it holds could still audibly change what it makes of sound arriving now: it lets go first, fed or not.
  if (!atRest(node.runs)) return counts
  // The stop: which silence, its readers' bindings holding what they read last, then the one stop, and what it wrote cleared now.
  hushSwitch(sw, cause, clock, ((clock[CLOCK_FRAMES] as number) | 0) - 1)
  setReason(stage, n, REASON_ASLEEP, true)
  settle(stage, n, false)
  skippedTurn(stage, n, node)
  stage.unsettled = true
  // No walk: stopped by silence, it still listens on everything it reads (ADR-0008 rule 7), so nothing upstream stops for its sake.
  return LISTEN_STOPS
}

/**
 * After node `node`'s turn while its silent count runs (`LISTEN_COUNTS`, or `LISTEN_QUIET` under a quiet buffer: `quiet`), at the stage's
 * clock (`clock[0]`, the turn's block, not yet moved on): its tail from the values it holds now (a set, a curve or a table alike, each
 * at the turn's last frame), and its deadline the count's start plus the longest tail so far (a shorter one never brings it in). Under a
 * quiet buffer a table that moved in the turn keeps it awake (rule 9): its tail is not worked out, and the count is paused
 * (`QUIET_PAUSED`) until a turn ends with its tables still, where it starts again (that turn's block, the tail of the values then).
 * Allocates nothing; the declaration, where a value changed since it last ran, can box its result (ADR-0005 rule 1).
 */
export const counted = (node: RunningNode, sw: RunningSwitch, clock: Float64Array, quiet: boolean): void => {
  const state = sw.state
  if (quiet && state[SWITCH_MOVED] === 1) {
    state[SWITCH_QUIET] = QUIET_PAUSED
    return
  }
  sw.stopTail(node)
  const tail = state[SWITCH_TAIL] as number
  if (state[SWITCH_QUIET] === QUIET_PAUSED) {
    state[SWITCH_QUIET] = clock[0] as number
    state[SWITCH_DEADLINE] = (clock[0] as number) + tail
    return
  }
  const end = (state[SWITCH_QUIET] as number) + tail
  if (end > (state[SWITCH_DEADLINE] as number)) state[SWITCH_DEADLINE] = end
}

/**
 * Node `n`, which silence alone keeps from its turn, at its turn in a block of frames (`runStage`, as the order reaches it: what feeds it
 * ran before it in this block, so a chain wakes in one block): where one of its inputs is no longer silent, or its own switch has begun a
 * fade, it wakes, by the one wake, and returns true (it runs in this block, unless its own switch is off); else it stays stopped, and what
 * arrives next starts from silence (`silentStill`). What it reads ran on while it was stopped (it still listened there, rule 7): no walk
 * follows, and its wired parameters take their sources' frame 0 in this block. Allocates nothing.
 */
export const stirs = (stage: RunningStage, n: number, node: RunningNode): boolean => {
  const sw = node.switch
  const listens = node.listens
  if (sw === null || listens === null) return false
  // A fade its own switch begins is run to its end (rule 4): it wakes for it, as a dormant node does.
  const cause = silentNow(listens)
  if (cause !== SILENT_NOT && !fadingNow(sw)) {
    silentStill(sw, cause)
    return false
  }
  unhushSwitch(sw)
  setReason(stage, n, REASON_ASLEEP, false)
  settle(stage, n, false)
  return true
}
