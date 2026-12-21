import {
  type DownmixMatrix,
  type DspNode,
  MAX_BLOCK_FRAMES,
  MAX_LATCHED,
  type NodeIO,
  type ParamFrame,
  type ParamLatch,
  type ProcessContext,
  latchEvents,
} from '../dsp'
import { type RunningDormancy, restartDormancy } from './dormancy'
import type { RunningTable } from './param-table'
import { CLOCK_FRAMES, LISTEN_COUNTS, LISTEN_QUIET, LISTEN_STOPS, type Listening, type StageSilence, counted, listen, listening, movedTables, stirs, watchTables } from './silence'
import { CLOCK_START, EVENTS, FRESH, HOLD_EVENTS, type HoldLink, OFF, RESTLESS, RUNNING, type RunningSwitch, type SumAlias, type SwitchInputs, SWITCH_STATE, WALK, clearOutputs, copyInputs, emptied, fadeInputs as fadeSwitchInputs, fadeOutputs, firstBlock, firstRead, freshSwitches, gainInputs, offBlock, pairsRead, restartHolds, scanSwitches, copySwitchStored, setSwitchStored, settleStage, toClear, wakeGains, wakeOver } from './switch'
import { type RunningBypass, clearLines, feedLines, restartLines } from './switch-bypass'
import { NO_SCOPE_FLAGS, type RunningScopes, SCOPE_AFTER, SCOPE_FADE_IN, SCOPE_FIRST, SCOPE_SWAP, fadeInnerInputs, innerInputGains, refresh as refreshScopes, scopeAfter, scopeEnd, scopeStart, scopeFirstReads, swapIn } from './scope'
import { REASONS, REASON_ASLEEP, SKIP_WORK, skippedTurn, startFromSilence, woken } from './suspend'
import { NO_LIVE, type RunningRouting, restartRouting } from './routing'

export { INSTALL_FADE_SECONDS, LANE_SALT_STRIDE, StageBuild, instantiateStage, stageContext } from './stage-build'

/*
 * Runs a plan (`plan.ts`) over a buffer pool (ADR-0005): `instantiateStage` (`stage-build.ts`) creates every node and resolves every
 * buffer index to its views once; `runStage` is then a flat loop over the nodes with no closures and no allocation.
 *
 * Per node and block:
 *
 * 1. Sums: several wires into one input are added into the input's own buffer: a source of the input's channels channel by
 *    channel, a mono one heard in every channel, any other through its matrix's taps (`PlanSum.downmix`), as `downmixInto`
 *    computes them (ADR-0006 rule 3; the table is in `docs/architecture/mixing-and-routing.md`).
 * 2. Parameters (`ParamFrame`): a stored value, as a constant for the block; an automation curve as its buffer; the ramp of a
 *    value set from outside as its buffer (`automation.ts`, written before the stage runs; ADR-0004 "Rates and smoothing"
 *    rule 4); a parameter that a wire moves through its table (`param-table.ts`, ADR-0004): its target worked out once per
 *    block from the last frame of each source, and a ramp to it from the value the last block ended on; or, at audio rate, the
 *    formula at every frame, and no buffer when every source holds still. A curve, or the ramp of a set, is a routed
 *    parameter's base frame by frame. A voice's first block after it starts (`restartStage`) and a
 *    graph's first block ramp from the formula at each source's frame 0, never from the previous block's value. After a block
 *    under a curve the parameter's value is the one the node was left holding (the last finite frame of the buffer it
 *    received, float32), until something sets it again; after a block of a table, its target (at audio rate, its last frame).
 * 3. Every instance of the node (one per channel when lifted, each on its channel's view of the ports that follow the node's
 *    channels, all on the same view of a port that declares its count) runs on the same frame.
 *
 * Block mode (ADR-0005 "Rates are decided by the executor, not by the wire"; `PlanNode.blockMode`): a node whose outputs only
 * block-rate readers take renders one frame with `ctx.hop` the block's frames (`runOneFrame`): its inputs are their last frames,
 * copied into a frame of its own, and its frame is copied to the block's last place, which every reader takes (a block-rate
 * table reads its sources' last frames; a block-mode reader's input is that frame). Block mode never changes the sound: the
 * frame is the full render's last, bit for bit, and where one frame would not be exact the node renders the whole block:
 * - in the stage's first block, or its voice's first since it started (`fresh`), whose parameters ramp from their sources'
 *   frame 0; and in a block the stage's owner marks `fullRate` (an instrument's global stage while a voice starts);
 * - when one of its parameters moves inside the block (a ramp, a curve, a set's ramp: a buffer) and no wire reaches its inputs:
 *   a modulator integrates its parameters over the block (an LFO's phase its rate), and one frame holds only their end. A node
 *   in block mode with a wired input is a stateless rule (of the types that declare `blockMode`, only the pure math rules have
 *   an input that carries neither gate nor trigger; `dsp/nodes/block-mode.test.ts` keeps it so), so it takes each moving
 *   parameter at the block's last frame, as its last frame reads it; it couldn't render the whole block anyway, since the
 *   producers of its inputs may have rendered one frame.
 *
 * A node with an `active` switch (ADR-0008 rules 1 and 4 to 6; `switch.ts`) is read at each block's end and changes from the next
 * block's start; one that reads off where no block came before (a stage's first block, a voice's from silence, a node an install made
 * new) is read as the loop reaches it and skipped from frame 0. A node that is off is skipped at the top of the loop: no sums, no
 * tables, no `process`, its latch counts kept for when it wakes; its outputs are cleared at the first block it is skipped, and a sum
 * leaves them out while they stay so (`RunningSum.skip`). A node fading on or off renders the whole block and its outputs go through
 * the fade after it has run (and its audio inputs before, when it keeps its input in its state). At rest a node with a switch costs a
 * check of its state, and a stage with no bound switch and no set or curve on one reads none at the block's end. A binding whose source
 * is not running holds (rule 5): its stage settles it after the switches are read, once a source of its bindings has changed, here or
 * in the global stage (`settleStage`), and at rest checks one flag. A node that is off and bypassed (rule 2, `switch-bypass.ts`) runs
 * no `process`: its pairs' inputs are summed (the sums that write them) and passed to its paired outputs, and its other outputs are
 * cleared once; a node fading into or out of bypass reads its sums whole (no input read in place), as one with a latency line does
 * every block, since its pairs read their inputs' buffers.
 *
 * A node that has a reason not to take its turn (`suspend.ts`: it is inside a use that is not running, the walk at a block's end found it
 * dormant, its plan does not hear it, or silence has stopped it; ADR-0008 rules 7 to 10 and 13) is skipped at the top of the loop by one
 * test of its byte, after the uses' work for the node before it: no sums, no tables, no `process`, what it wrote cleared at the first
 * block it is skipped; while no byte is set, the stage checks one reference per node. A node that may stop when nothing arrives at its
 * audio inputs (rules 8 and 9, `silence.ts`) reads those buffers' silent state as the loop reaches it, while something the stage reads
 * may be silent (one check a block otherwise): it counts its tail and stops there, and one that silence has stopped wakes there, in the
 * block an input of it is no longer silent.
 *
 * A node's audio inputs under a fade (an install's, a use's around it, its own switch's, a wake's from dormancy: ADR-0008 rule 4) are
 * read from one scratch: the sources are put there once and every fade in force multiplies its gain in, so the gains are one product
 * whatever fades meet.
 *
 * A module use with nodes in the stage (`scope.ts`, ADR-0008 rules 12 to 18) is a switch beside them, read with theirs; while one is not
 * plainly running a byte per node says what the loop does for it: read the use as in a first block where the order reaches its nodes,
 * fade the inputs of a node inside one that fades as its rules ask, swap the frames from before a use's fade into a point a reader inside
 * it reads around its turn, and, after the node writing a use's point, fade, clear or pass into that buffer in place; at rest the byte is
 * 0 and nothing else is checked.
 *
 * A parameter that declares a latch (ADR-0005 `latch`, `dsp/latch.ts`) also counts the sets made from outside between two
 * blocks (`setStageParam`, `setNodeParam`), starting from what the patch stores (`PlanNode.latched`); the node sees the count
 * in `ParamFrame.latched` in its next block, and only then: it is cleared once the node has run. A curve counts nothing.
 *
 * `setStageParam` and `setStageRouteDepth` take a value at once (the jump). The graphs (`Instrument`, `FxGraph`) set values
 * from outside through `Automation`, which ramps them over the parameter's `smoothMs` and comes here for those that jump; a
 * note graph's helpers (`NoteControlGraph`) are outside ADR-0005 and jump.
 */

type Mutable<T> = { -readonly [K in keyof T]: T[K] }

/** A stage's masks where it has no routing node: never read. */
const NO_LIVES = new Int32Array(0)

/** One context object per stage, filled in place every block. */
export type StageContext = Mutable<ProcessContext>

/** A sum of a running node (`PlanSum`, resolved to views). Exported for its tests. */
export interface RunningSum {
  /** One view per channel of the target. */
  readonly targets: readonly Float32Array[]
  /**
   * Per source, in the patch's order: a view per channel of the target (a mono source's one view in each), added channel by
   * channel; or, for a source in `downmix`, a view per channel of the source.
   */
  readonly sources: ReadonlyArray<readonly Float32Array[]>
  /** Per source, the matrix it reaches the target through (`PlanSum.downmix`), null for one added channel by channel. */
  readonly downmix: ReadonlyArray<DownmixMatrix | null>
  /** The matrix of a sum's only source when the table takes it: written into the target, as `downmixInto` writes it, not added to zero. */
  readonly only: DownmixMatrix | null
  /**
   * For a sum some of whose sources a node with a switch writes: per source, 1 while that node is off (its buffer cleared, nothing
   * writing it: `switch.ts`), so the sum leaves it out, and after the sources how many are left out. Leaving a cleared buffer out
   * changes no bit (a sum starts at +0 and no partial sum is −0). With one source left, added channel by channel, it is copied: the
   * patch without the others reads a source of the input's channels in place, bit for bit what the copy gives; a mono source into a
   * wider input it sums too, so there the copy keeps a −0 frame that patch makes +0. Absent when no source can be switched.
   */
  readonly skip?: Uint16Array
  /** The reader reading the one source left in place (`SumAlias`), for a sum into an input with a source that can be switched; null otherwise. */
  readonly alias?: SumAlias | null
}

/**
 * What a node's instances play now: the sample, the track whose audio it reads and the tuning they were last set to, by their plan
 * or since (`setStageSample`: a sample picked in the app arrives as `track/setSample` or `master/setSample`, without a plan). An
 * install compares a new plan with this, not with the running plan's fields (`playingNow`). A track and a tuning arrive only in plans
 * (they are structural in `diffProject`), so for them the two agree.
 */
export interface Playing {
  sampleId: string | null
  trackId: string | null
  tuningId: string | null
}

/** A node of a running stage: its instances, their views, and its parameters. */
export interface RunningNode {
  readonly id: string
  readonly runs: readonly DspNode[]
  /** What its instances play now; a kept node shares it with the running node it keeps, so a set on either reaches both. */
  readonly playing: Playing
  readonly ios: readonly NodeIO[]
  /** Parameter index by id. */
  readonly params: ReadonlyMap<string, number>
  readonly paramIds: readonly string[]
  /** 1 for a parameter with a binding: its stored value is ignored (ADR-0004 "The value of a parameter" rule 1). Shared by the node's instances in every voice. */
  readonly bound: Uint8Array
  /** Per parameter, its index in `tables`, -1 for none. Shared like `bound`. */
  readonly tableOf: Int16Array
  /** The parameters a wire moves, this instance's own state. */
  readonly tables: readonly RunningTable[]
  /** `frame.values`, `frame.buffers` and `frame.latched`, writable. */
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  readonly latched: Uint16Array
  readonly frame: ParamFrame
  /** Each parameter's latch, undefined for most: shared by every node of the type. */
  readonly latches: ReadonlyArray<ParamLatch | undefined>
  /** Some count in `latched` is not 0: the node's next run shows it, then it is cleared. */
  latchPending: boolean
  /** The latch counts the node was created with (`PlanNode.latched`), shown again after `resetStage`. */
  readonly createdLatched: readonly number[]
  /** The automation curve under each parameter this block, as the engine gave it (doubles); null for none. Counts `curveCount`; the node reads the float32 buffer. */
  readonly curves: Array<Float64Array | null>
  curveCount: number
  readonly sums: readonly RunningSum[]
  /** Renders one frame per block (`PlanNode.blockMode`), unless `runOneFrame` finds it must render the block. */
  readonly blockMode: boolean
  /** A wire reaches one of its inputs. */
  readonly wired: boolean
  /** In block mode, each instance's `NodeIO`: every wired input a frame of its own (`frameInputs`), the outputs as in `ios`. */
  readonly frameIos: readonly NodeIO[]
  /** The input views whose last frame is copied into the frame at the same index of `frameInputs` before a block-mode frame. */
  readonly frameSources: readonly Float32Array[]
  readonly frameInputs: readonly Float32Array[]
  /** Every output view, whose frame 0 is copied to the block's last frame after a block-mode frame. */
  readonly frameOutputs: readonly Float32Array[]
  /** The frame a block-mode node with a wired input gets while a parameter moves: each value at the block's last frame (`lastValues`), no buffer. */
  readonly lastFrame: ParamFrame
  readonly lastValues: Float64Array
  /**
   * The fade of its audio inputs around an install (ADR-0010 rule 3), for a node that keeps its input in its state (a delay line, a
   * reverb, a filter), so no step enters that state to be replayed after the dip: where the gain on its faded inputs is, in frames of
   * the fade (`fadeLevel / fadeTotal`), and which way it moves: −1 down to 0 and held there (a kept node whose input the coming
   * install changes, while the duck fades out), +1 up to 1 (after the install), 0 at rest (full gain, the inputs read as they are).
   */
  fadeLevel: number
  fadeDir: number
  /** The fade's length in frames (`INSTALL_FADE_SECONDS`); 0 for a node that can't fade. */
  fadeTotal: number
  /** Per input port, 1 for one the fade covers (`fadeIos`). */
  fadePorts: Uint8Array
  /** Each instance's `NodeIO` with every faded input read from a scratch view of its own, which the fade fills. */
  fadeIos: readonly NodeIO[]
  /** The input views the fade reads, and the scratch views at the same index it writes. */
  fadeSources: readonly Float32Array[]
  fadeTargets: readonly Float32Array[]
  /** Its `active` switch (`switch.ts`), on a node whose definition has one (`PlanNode.switch`); null on the others. */
  readonly switch: RunningSwitch | null
  /**
   * Each instance's `NodeIO` for reading in place an input whose sum has one source left (`SumAlias`): its own arrays, which only
   * `process` reads; empty for a node with no such sum. `aliased` counts the inputs read so now.
   */
  readonly aliasIos: readonly NodeIO[]
  aliased: number
  /** How many of its tables' bindings go back from a held value to their source now (`RunningTable.blend`), each block before they run. */
  blending: number
  /**
   * For a node that may stop when nothing arrives (ADR-0008 rules 8 and 9): where the silent state of each buffer its wired audio inputs
   * read is (`silence.ts`); null for the others, and in a stage that does not walk.
   */
  readonly listens: Listening | null
}

/** Where `setStageRouteDepth` finds a route: its table and its place there. */
export interface RouteRef {
  readonly table: RunningTable
  readonly index: number
}

export interface RunningStage {
  readonly nodes: readonly RunningNode[]
  readonly byId: ReadonlyMap<string, RunningNode>
  readonly context: StageContext
  /** The routes of every node of the stage, by wire id. */
  readonly routes: ReadonlyMap<string, RouteRef>
  /** The next block is the stage's first, or its voice's first since it started: parameters ramp from their sources' frame 0, not from their last value. */
  fresh: boolean
  /** How many of its nodes are in block mode (`PlanNode.blockMode`). */
  readonly blockNodes: number
  /** A block-mode node's context: one frame (`frames` 1) standing for the block (`hop`), everything else as `context` says. */
  readonly frameContext: StageContext
  /**
   * Set by the stage's owner for the next block: every node renders the whole block, block mode or not (an instrument's global
   * stage while a voice starts, since that voice's parameters ramp from frame 0 of the global sources they read). Cleared by
   * `runStage`.
   */
  fullRate: boolean
  /** How many of its nodes fade their inputs (`RunningNode.fadeDir` not 0): 0 at rest, the only thing `runStage` checks then. */
  fading: number
  /** Its nodes with a switch, in order (`switch.ts`). */
  readonly switches: readonly RunningNode[]
  /** How many of those have a binding: read at every block's end; and those nodes. */
  readonly boundSwitches: number
  readonly boundSwitchNodes: readonly RunningNode[]
  /**
   * Shared by its switches: sets and curves on them since their last read (`EVENTS`: above 0, the block's end reads every switch), 1
   * while one may be away from rest (`RESTLESS`: a voice's restart reads its switches again); and by its bindings that hold (`holds`): 1
   * once a source of theirs has changed (`HOLD_EVENTS`: they settle at its block's end), and how many hold or blend (`HOLD_AWAY`).
   */
  readonly switchEvents: Int32Array
  /**
   * Its bindings that hold while their source is not running (ADR-0008 rule 5; `switch.ts`), whose source is a switch of this stage or
   * of the instrument's global stage: settled at its block's end once one of those sources has changed (`settleStage`), and when a voice
   * starts from silence (`restartHolds`). A `newest` boundary's are the instrument's (`followBoundary`).
   */
  readonly holds: readonly HoldLink[]
  /**
   * The frames it has rendered (element 0), which a switch's absence and a silent count are counted in (ADR-0008 rules 6, 8 and 9); the
   * clock at the first frame of the last block in which nothing it reads was silent (`silence.ts`'s `CLOCK_CLOSED`); the clock at its
   * last start from silence (`switch.ts`'s `CLOCK_START`): while that and element 0 are the same its next block is its first block
   * from silence; and the frames of the block before (`CLOCK_FRAMES`).
   */
  readonly clock: Float64Array
  /**
   * Set by its owner for the next run: a segment that is not its block's last (a block its instrument splits at its own events), so its
   * switches are read after the block's last segment, at the block's end (I4b decision 2). Cleared by its owner.
   */
  deferScan: boolean
  /** Its parts of the module uses with nodes in it (`scope.ts`, ADR-0008 rules 12 to 18), their switches among `switches`; null for none. */
  readonly scopes: RunningScopes | null
  /** Every bypass of it with a latency line, its nodes' and its uses' points': a voice that starts from silence starts them from silence. */
  readonly lines: readonly RunningBypass[]
  /**
   * Its dormancy (`dormancy.ts`, ADR-0008 rules 7 and 10): the nodes not heard, and what the walk at a block's end reads; null where
   * nothing of it is ever dormant (`PlanStage.dormancy`).
   */
  readonly dormancy: RunningDormancy | null
  /**
   * Its part in the silence rule (`silence.ts`, ADR-0008 rules 8 and 9): its entries' scans and the stage it reads besides its own; null
   * where no node of it can stop by silence (none qualifies, or its plan does not walk).
   */
  readonly silence: StageSilence | null
  /**
   * Its routing nodes (`routing.ts`, ADR-0008 rule 11): the ports each one's instance says it reads and writes (`DspNode.live`), read after
   * its turn; null where it has none.
   */
  readonly routing: RunningRouting | null
  /**
   * Per node, why it does not take its turn (`suspend.ts`: inside a use that is not running, dormant, not heard, stopped by silence), and
   * whether its inputs are under a wake fade; empty for a stage in which nothing can be either. `marked` counts the bytes that are set.
   */
  readonly reasons: Uint8Array
  marked: number
  /** `reasons` while one is set, null otherwise: the only thing `runStage` checks then. */
  skips: Uint8Array | null
  /**
   * Its nodes' states may hold what a start from silence puts back and its bytes do not show (a silent count, a wake fade, a reason
   * from the copy an install made it over): it was made over a running graph, or a walk has run on it, or a silent count has begun in
   * it, since it last started from silence (`suspend.ts`'s `startFromSilence`, which runs where this is set; nothing else leaves a start anything to put back). Only
   * a voice's copies start from silence: on an instrument's shared and global stages and on an insert graph nothing reads this or
   * clears it, but an install before the stage's first block (`dormancy.ts`'s `adoptDormancy`).
   */
  unsettled: boolean
}

/**
 * Moves every fade of the stage's nodes to where it goes: a voice that was not sounding starts a note, or a voice is reset, so nothing
 * that sounded is in their state and a jump steps into nothing. A fade up ends, the inputs at full gain; a fade down (an install is
 * coming that changes them) holds at 0, so the note does not run the old source into the state the install keeps.
 */
const settleFades = (stage: RunningStage): void => {
  const nodes = stage.nodes
  let fading = 0
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    if (node.fadeDir < 0) {
      node.fadeLevel = 0
      fading++
    } else {
      node.fadeDir = 0
      node.fadeLevel = node.fadeTotal
    }
  }
  stage.fading = fading
}

/**
 * A voice starts a note: its next block ramps every parameter from its sources' frame 0, not from where the last note left it (ADR-0004
 * "Rates and smoothing" rule 1). A fade of its inputs around an install goes to its end when the voice was not sounding (`sounding`
 * false: nothing ran into its state; `settleFades`), and goes on when it was (a mono restart: its signal goes on, and a new filter's
 * input must not jump).
 */
export const restartStage = (stage: RunningStage, sounding = false): void => {
  stage.fresh = true
  if (stage.fading > 0 && !sounding) settleFades(stage)
  // From silence its switches are read as in a first block (I4b decision 2), and its bindings start as in one; a mono restart's go on
  // at block edges.
  if (!sounding) {
    // Nothing sounds, and its next block is a first block: every part that is heard and not switched off runs in it, with no fade.
    // What was dormant is woken (a node that keeps its input reset: ADR-0008 rule 4), what an install left on its nodes is settled, by
    // one path whatever the copy did since its last start; the masks apply from the second block (rule 10). The clock's start is
    // what tells every wake, until a frame is rendered, that the block is a first block (`switch.ts`'s `firstBlock`).
    stage.clock[CLOCK_START] = stage.clock[0] as number
    if (stage.unsettled) startFromSilence(stage)
    if (stage.dormancy !== null) restartDormancy(stage)
    // Its lines hold the last note's frames (an idle copy's clock does not move on, so no gap shows): they start from silence.
    const lines = stage.lines
    for (let k = 0; k < lines.length; k++) restartLines(lines[k] as RunningBypass)
    if (stage.switches.length > 0) freshSwitches(stage, false)
    if (stage.holds.length > 0) restartHolds(stage)
    // A use marked to be read as in a first block is read where the order reaches the nodes inside it (`scope.ts`).
    if (stage.scopes !== null) refreshScopes(stage, stage.scopes)
    // A routing node takes its choice at frame 0 of its first block, at once (ADR-0008 rule 10): it starts as one just made.
    if (stage.routing !== null) restartRouting(stage)
    // What a node last wrote was not heard: one that would leave from it (the LFO's restart) leaves from nothing.
    const nodes = stage.nodes
    for (let n = 0; n < nodes.length; n++) {
      const runs = (nodes[n] as RunningNode).runs
      for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).silenced?.()
    }
  }
}

/**
 * A stolen voice's stage back to the just-created state, without reallocating (ADR-0005 `reset`, ADR-0007 rule 4): every instance
 * of every node `reset()`, the latch counts it was created with shown again (a switch stored on pulses as in a new voice), and the
 * next block a first one. The parameters keep their values: those are the patch's and what was set since, as a new voice gets them.
 */
export const resetStage = (stage: RunningStage): void => {
  const nodes = stage.nodes
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const runs = node.runs
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).reset()
    // It holds nothing from here on, until it is fed (ADR-0008 rules 8 and 9: a node never fed since its reset waits out no tail).
    if (node.switch !== null) emptied(node.switch, stage.clock)
    // On top of any set from outside since the last block, which every voice is still to see.
    const created = node.createdLatched
    const latched = node.latched
    for (let p = 0; p < latched.length; p++) {
      const count = (latched[p] as number) + (created[p] as number)
      latched[p] = count
      if (count > 0) node.latchPending = true
    }
  }
  stage.fresh = true
  if (stage.fading > 0) settleFades(stage)
  // What was dormant stays so until the voice next starts from silence (`restartStage`), which wakes it as from dormancy.
  // Its switches are read as in a first block, and nothing a node holds is from before: a bypass's latency line neither.
  if (stage.switches.length > 0) freshSwitches(stage, true)
  const lines = stage.lines
  for (let k = 0; k < lines.length; k++) clearLines(lines[k] as RunningBypass)
  if (stage.scopes !== null) refreshScopes(stage, stage.scopes)
  // Its routing nodes were reset with the rest: their masks are a new node's until their first turn.
  if (stage.routing !== null) restartRouting(stage)
}

/**
 * A fading node's faded inputs into its scratch views, through its fade (the level moves a frame of the fade per frame, the gain
 * linear in it, `level / total`), and the fade moved on: up, it ends at full gain; down, it holds at 0. Returns the views the node
 * processes with.
 */
const fadeInputs = (stage: RunningStage, node: RunningNode, frames: number): readonly NodeIO[] => {
  const total = node.fadeTotal
  const dir = node.fadeDir
  const start = node.fadeLevel
  const step = 1 / total
  const sources = node.fadeSources
  const targets = node.fadeTargets
  for (let k = 0; k < sources.length; k++) {
    const source = sources[k] as Float32Array
    const target = targets[k] as Float32Array
    let level = start
    for (let i = 0; i < frames; i++) {
      level += dir
      if (level < 0) level = 0
      else if (level > total) level = total
      target[i] = (source[i] as number) * (level * step)
    }
  }
  let level = start + dir * frames
  if (level <= 0) level = 0
  else if (level >= total) {
    level = total
    node.fadeDir = 0
    stage.fading--
  }
  node.fadeLevel = level
  return node.fadeIos
}

/**
 * An install's fade of the inputs of a node that is off (`runStage`'s skip): it reads nothing, so the fade is where it goes. Down (an
 * install that changes them is coming), it is at 0 and holds there; up (after an install), it is over, the inputs at full gain, and the
 * switch's own fade takes them when the node runs again.
 */
const settleOffFade = (stage: RunningStage, node: RunningNode): void => {
  if (node.fadeDir < 0) {
    node.fadeLevel = 0
    return
  }
  node.fadeLevel = node.fadeTotal
  node.fadeDir = 0
  stage.fading--
}

/**
 * The install's fade of a node's inputs (ADR-0010 rule 3) onto the scratch its inputs under a fade are read from (`SwitchInputs`: filled
 * with the sources, under its own switch's fade and a use's around it where those are in force), on the ports the install fades, and
 * moved on as `fadeInputs` moves it. Returns the views to run with.
 */
const installOnto = (stage: RunningStage, node: RunningNode, inputs: SwitchInputs, frames: number): readonly NodeIO[] => {
  const total = node.fadeTotal
  const dir = node.fadeDir
  const start = node.fadeLevel
  const step = 1 / total
  const sources = inputs.sources
  const targets = inputs.targets
  const faded = node.fadeSources
  for (let k = 0; k < sources.length; k++) {
    // Only the ports the install fades: the same source views (`fadeSources`).
    let covered = false
    for (let f = 0; f < faded.length; f++) if (faded[f] === sources[k]) covered = true
    if (!covered) continue
    const target = targets[k] as Float32Array
    let level = start
    for (let i = 0; i < frames; i++) {
      level += dir
      if (level < 0) level = 0
      else if (level > total) level = total
      target[i] = (target[i] as number) * (level * step)
    }
  }
  let level = start + dir * frames
  if (level <= 0) level = 0
  else if (level >= total) {
    level = total
    node.fadeDir = 0
    stage.fading--
  }
  node.fadeLevel = level
  return inputs.ios
}

/**
 * The product of a use's inner input gains and a wake fade's for one block (`lineGains`): shared by every stage, filled just before it is
 * read. Correct only because each node fills it and reads it (its lines fed) within its own turn: nothing may keep it across another's.
 */
const LINE_GAINS = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * The gains node `n`'s latency lines take their whole input at for the block (`RunningBypass.inGains`): the inner input fade of the uses
 * around it that fade (`flags`' `SCOPE_FADE_IN`) and its wake fade (`wake`, from `wakeGains`), multiplied; null with neither. One product,
 * as on a running node's inputs. Allocates nothing.
 */
const lineGains = (scopes: RunningScopes | null, flags: number, n: number, wake: Float64Array | null, frames: number): Float64Array | null => {
  const inner = scopes !== null && (flags & SCOPE_FADE_IN) !== 0 ? innerInputGains(scopes, n, frames) : null
  if (wake === null || inner === null) return wake ?? inner
  for (let i = 0; i < frames; i++) LINE_GAINS[i] = (inner[i] as number) * (wake[i] as number)
  return LINE_GAINS
}

/**
 * Frames `from` to `to` of `inputs` through `matrix`'s taps into `outputs`: `downmixInto`'s taps and arithmetic over a range,
 * so a block-mode reader's last frame is the full block's. Written (`write`), each frame is what `downmixInto` writes; added,
 * each frame is rounded to a float32 first, so a downmixed source adds the same float32 term as `downmixInto` into a buffer of
 * its own would. Allocates nothing.
 */
const downmixFrames = (matrix: DownmixMatrix, inputs: readonly Float32Array[], outputs: readonly Float32Array[], from: number, to: number, write: boolean): void => {
  if (matrix.average) {
    const left = inputs[0] as Float32Array, right = inputs[1] as Float32Array, out = outputs[0] as Float32Array
    if (write) for (let i = from; i < to; i++) out[i] = ((left[i] as number) + (right[i] as number)) * 0.5
    else for (let i = from; i < to; i++) out[i] = (out[i] as number) + Math.fround(((left[i] as number) + (right[i] as number)) * 0.5)
    return
  }
  const { outChannels, tapStart, tapInput, tapGain } = matrix
  for (let o = 0; o < outChannels; o++) {
    const out = outputs[o] as Float32Array
    const first = tapStart[o] as number, end = tapStart[o + 1] as number
    for (let i = from; i < to; i++) {
      let sum = 0
      for (let t = first; t < end; t++) sum += (tapGain[t] as number) * ((inputs[tapInput[t] as number] as Float32Array)[i] as number)
      out[i] = write ? sum : (out[i] as number) + Math.fround(sum)
    }
  }
}

/**
 * Frames `from` to `to` of a sum: the target cleared, then each source added in the patch's order, channel by channel (each
 * partial sum a float32) or through the table. A single source the table takes is written as `downmixInto` writes it.
 * Exported for its tests (a matrix the plan can't build yet, such as quad into stereo).
 */
export const sumFrames = (sum: RunningSum, from: number, to: number): void => {
  const { targets, sources, downmix, only } = sum
  // Sources whose node is off are left out (`RunningSum.skip`): their buffers are cleared, and adding them changes no bit.
  const skip = sum.skip
  const skipping = skip !== undefined && skip[sources.length] !== 0
  if (only !== null) {
    if (skipping) for (let c = 0; c < targets.length; c++) (targets[c] as Float32Array).fill(0, from, to)
    else downmixFrames(only, sources[0] as readonly Float32Array[], targets, from, to, true)
    return
  }
  // One source left, added channel by channel: copied (see `RunningSum.skip` for what that gives against the patch without the others).
  if (skipping && (skip as Uint16Array)[sources.length] === sources.length - 1) {
    let k = 0
    while ((skip as Uint16Array)[k] === 1) k++
    if (downmix[k] === null) {
      const views = sources[k] as readonly Float32Array[]
      for (let c = 0; c < targets.length; c++) {
        const target = targets[c] as Float32Array
        const source = views[c] as Float32Array
        for (let i = from; i < to; i++) target[i] = source[i] as number
      }
      return
    }
  }
  for (let c = 0; c < targets.length; c++) (targets[c] as Float32Array).fill(0, from, to)
  for (let k = 0; k < sources.length; k++) {
    if (skipping && (skip as Uint16Array)[k] === 1) continue
    const views = sources[k] as readonly Float32Array[]
    const matrix = downmix[k] as DownmixMatrix | null
    if (matrix !== null) {
      downmixFrames(matrix, views, targets, from, to, false)
      continue
    }
    for (let c = 0; c < targets.length; c++) {
      const target = targets[c] as Float32Array
      const source = views[c] as Float32Array
      for (let i = from; i < to; i++) target[i] = (target[i] as number) + (source[i] as number)
    }
  }
}

/** Each table of the node whose bindings go back from a held value to their source fills its blend for the block (`RunningTable.blend`). */
const blendTables = (node: RunningNode, frames: number): void => {
  const tables = node.tables
  for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).blend(frames)
}

/** Adds the sources into the target for the block's frames. */
const runSum = (sum: RunningSum, frames: number): void => sumFrames(sum, 0, frames)

/**
 * After a block under a curve: each curved parameter without a table holds what the node last received from its buffer, the
 * last finite frame (a curve's float32 value, not the engine's double), so nothing is delivered again on the next block.
 */
const holdCurveEnds = (node: RunningNode, frames: number): void => {
  const { curves, buffers, values, tableOf } = node
  for (let p = 0; p < curves.length; p++) {
    const buffer = buffers[p]
    if (curves[p] === null || !buffer || (tableOf[p] as number) >= 0) continue
    for (let i = frames - 1; i >= 0; i--) {
      const last = buffer[i] as number
      if (Number.isFinite(last)) {
        values[p] = last
        break
      }
    }
  }
}

/**
 * Runs every node of a stage for `stage.context.frames` frames: a node in block mode one frame standing for them, unless the
 * block must be whole (the stage's first, its voice's first, or one its owner marks `fullRate`). Allocates nothing.
 */
export const runStage = (stage: RunningStage): void => {
  const { nodes, context } = stage
  const frames = context.frames
  // A segment before its block's last (`deferScan`): its nodes read nothing that is read at the block's end (decision 2).
  context.midBlock = stage.deferScan
  const fresh = stage.fresh
  const oneFrame = stage.blockNodes > 0 && frames > 1 && !fresh && !stage.fullRate
  // Nodes an install made new fade their audio inputs in (rendered whole meanwhile); at rest, this check is all.
  const fading = stage.fading > 0
  if (oneFrame) {
    const frameContext = stage.frameContext
    frameContext.hop = frames
    frameContext.tempo = context.tempo
    frameContext.voice = context.voice
    frameContext.expression = context.expression
    frameContext.input = context.input
    frameContext.sends = context.sends
    frameContext.taps = context.taps
  }
  // The module uses with nodes here (`scope.ts`): a byte per node, 0 while every use around it and every point it reads runs plainly.
  const scopes = stage.scopes
  const scopeFlags = scopes === null ? NO_SCOPE_FLAGS : scopes.flags
  // A use fading: its block of the fade worked out before any node reads it.
  if (scopes !== null && scopes.work && frames > 0) scopeStart(stage, scopes, frames)
  // Nothing arrives (ADR-0008 rules 8 and 9, `silence.ts`): whether something this stage reads may be silent in this block (one check;
  // while nothing is, no node reads its inputs' state), and whether the block is the stage's first from silence, which runs every part,
  // or the first after an install's adopt, in which nothing stops by silence either: the adopt marks the copy `fullRate` for it
  // (`StageBuild.adopt`; the only other owner that sets it, an instrument while a voice starts, sets it on the global stage, which has no
  // node that listens). Its views are new and empty there, so a kept node's last turn can't be read: it counts, and asks at the next.
  const silence = stage.silence
  const hush = silence !== null && frames > 0 && listening(stage, silence)
  const starts = hush && (stage.fullRate || firstBlock(stage.clock))
  // Where a buffer of the stage can be quiet, a node that may sleep notes each block whether one of its tables moved (rule 9).
  const quietens = silence !== null && silence.quietens && frames > 0
  // The nodes with a reason not to take their turn, or under a wake fade (`suspend.ts`): null while there is none.
  let skips = stage.skips
  // Its routing nodes' masks (`routing.ts`), each read after the node's turn; none, one check a node.
  const routing = stage.routing
  const lives = routing === null ? NO_LIVES : routing.lives
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    if (scopes !== null) {
      // The points the node before wrote (run or skipped) and its reads swapped back; then the uses around this one: read in a first block
      // (which may stop this node, or wake it), or a point it reads from inside a fading use swapped in.
      if (n > 0 && ((scopeFlags[n - 1] as number) & (SCOPE_AFTER | SCOPE_SWAP)) !== 0) scopeAfter(stage, scopes, n - 1, frames)
      if ((scopeFlags[n] as number) !== 0) {
        if (((scopeFlags[n] as number) & SCOPE_FIRST) !== 0 && frames > 0) {
          scopeFirstReads(stage, scopes, n)
          skips = stage.skips
        }
        // Before a skip too: what passes after a skipped node's turn (an inner use's pair) may read a point from inside.
        if (((scopeFlags[n] as number) & SCOPE_SWAP) !== 0) swapIn(scopes, n, frames)
      }
    }
    // The one test: a node with a reason not to take its turn (inside a use that is off, dormant, not heard) is skipped, what it wrote
    // cleared at the first block it is, no line fed (a line inside an off use plays silence when it wakes); one woken from dormancy that
    // keeps its input in its state runs with its inputs under the wake fade.
    let wakes = false
    if (skips !== null) {
      let why = skips[n] as number
      if (why !== 0) {
        // Silence alone keeps it from its turn: it wakes here, as the order reaches it, where an input of it is no longer silent (what
        // feeds it ran before it in this block), so no block late. What it reads ran on meanwhile: a part stopped by silence still
        // listens on everything it reads (ADR-0008 rule 7), so no walk follows its stop or its wake.
        if ((why & REASONS) === REASON_ASLEEP && frames > 0 && stirs(stage, n, node)) {
          skips = stage.skips
          why = skips === null ? 0 : (skips[n] as number)
        }
        if ((why & REASONS) !== 0) {
          if ((why & SKIP_WORK) !== 0) skippedTurn(stage, n, node)
          if (fading && node.fadeDir !== 0) settleOffFade(stage, node)
          continue
        }
        wakes = why !== 0 && frames > 0
      }
    }
    // A switch: read here in a first block; a node that is off is skipped; one fading renders whole and fades its outputs after.
    const sw = node.switch
    let switched = RUNNING
    // Its first block (its stage's from silence, the copy's first after an install's adopt, or its own, its switch just read as in one):
    // every part runs in it (rule 10), and nothing stops by silence (rules 8 and 9).
    let first = starts
    if (sw !== null) {
      switched = sw.state[SWITCH_STATE] as number
      if (switched !== RUNNING) {
        if (switched >= FRESH) {
          if (frames > 0) {
            firstRead(stage, node, sw)
            switched = sw.state[SWITCH_STATE] as number
            first = true
          } else switched = RUNNING
        }
        if (switched === OFF) {
          // What it wrote is cleared once (its paired outputs only once they no longer pass), before its pairs pass this block's: bypassed,
          // its pairs pass their inputs (summed first); with a latency line, its line is fed.
          if (toClear(sw)) clearOutputs(sw)
          const bypass = sw.bypass
          if (bypass !== null) {
            if (pairsRead(sw)) {
              const pairSums = bypass.sums
              for (let k = 0; k < pairSums.length; k++) runSum(pairSums[k] as RunningSum, frames)
            }
            // Its line takes its whole input through every fade in force on what feeds it (ADR-0008 rule 3: a line keeps its input):
            // a use's around it fading its inner inputs, and its own wake from dormancy, which left the line unfed.
            if (bypass.latent && frames > 0 && (wakes || (scopes !== null && ((scopeFlags[n] as number) & SCOPE_FADE_IN) !== 0))) {
              bypass.inGains = lineGains(scopes, scopeFlags[n] as number, n, wakes ? wakeGains(sw, frames) : null, frames)
              offBlock(stage, sw, frames)
              bypass.inGains = null
              if (wakes && wakeOver(sw)) woken(stage, n)
            } else offBlock(stage, sw, frames)
          }
          // An install's fade of its inputs is complete for a node that reads nothing: it holds no install up, and comes to rest.
          if (node.fadeDir !== 0) settleOffFade(stage, node)
          continue
        }
      }
    }
    // Nothing arrives at its audio inputs (rules 8 and 9): it counts its tail, and stops here once that has passed (`silence.ts`).
    let counts = false
    let quietly = false
    if (hush && node.listens !== null) {
      const heard = listen(stage, n, node, sw as RunningSwitch, node.listens, first)
      if (heard === LISTEN_STOPS) {
        if (node.fadeDir !== 0) settleOffFade(stage, node)
        skips = stage.skips
        continue
      }
      counts = heard === LISTEN_COUNTS || heard === LISTEN_QUIET
      quietly = heard === LISTEN_QUIET
    }
    const fades = fading && node.fadeDir !== 0
    // A use around it fading, its inputs fade with it (it keeps its input in its state, or it is a *Send*: `fadeInnerInputs`).
    const scopeFade = scopes !== null && ((scopeFlags[n] as number) & SCOPE_FADE_IN) !== 0 && frames > 0 && sw !== null && sw.inputs !== null
    if (oneFrame && node.blockMode && !fades && switched === RUNNING && !scopeFade && !wakes) {
      runOneFrame(node, context, stage.frameContext, frames)
      if (counts) counted(node, sw as RunningSwitch, stage.clock, quietly)
      continue
    }
    // An input whose sum has one source left is read in place (`SumAlias`) unless a fade reads its sum (an install's, a use's, a wake's,
    // or a switch's of a node that keeps its input in its state): its sum does not run.
    const aliasing = node.aliased > 0 && !fades && !scopeFade && !wakes && (switched === RUNNING || (sw as RunningSwitch).inputs === null) && (sw === null || sw.bypass === null || (switched === RUNNING && !sw.bypass.latent))
    const sums = node.sums
    for (let k = 0; k < sums.length; k++) {
      const sum = sums[k] as RunningSum
      if (aliasing && sum.alias?.active === true) continue
      runSum(sum, frames)
    }
    // Bindings going back from a held value to their source (rule 5), their sources run and summed by now.
    if (node.blending > 0) blendTables(node, frames)
    const tables = node.tables
    const watched = quietens && node.listens !== null && tables.length > 0
    if (watched) watchTables(node)
    for (let k = 0; k < tables.length; k++) {
      const table = tables[k] as RunningTable
      // The base frame by frame: a curve, or the ramp of a set from outside (`Automation`), or neither. A table an install made new
      // ramps from its sources' frame 0, as in a first block.
      table.run(node.values, node.buffers, table.curve ? node.curves[table.param] ?? table.ramp : null, frames, fresh || table.fresh)
    }
    if (watched) movedTables(node, sw as RunningSwitch)

    const runs = node.runs
    // Its audio inputs under a fade (ADR-0008 rule 4): one scratch, the sources put there once (by its own switch's fade where that
    // runs, else as they are), and every other fade in force multiplying its gain in: a use's around it, an install's (ADR-0010 rule 3),
    // a wake's from dormancy. No pair of fades has a case of its own.
    let ios = aliasing ? node.aliasIos : node.ios
    // The wake fade's block of gains, worked out once: for its inputs and for what feeds its latency lines.
    const wake = wakes ? wakeGains(sw as RunningSwitch, frames) : null
    if (frames > 0) {
      // Its scratch: its own, or, under a wake fade, the one a node with a latency and no tail has for that alone.
      const inputs = sw === null ? null : (sw.inputs ?? (wake !== null ? sw.wakeInputs : null))
      if (inputs !== null && (switched !== RUNNING || scopeFade || fades || wake !== null)) {
        ios = switched !== RUNNING && (sw as RunningSwitch).inputs !== null ? fadeSwitchInputs(sw as RunningSwitch, inputs, frames) : copyInputs(inputs, frames)
        if (scopeFade) fadeInnerInputs(scopes as RunningScopes, n, inputs, true, frames)
        if (fades) installOnto(stage, node, inputs, frames)
        if (wake !== null) gainInputs(inputs, wake, frames)
      } else if (fades) ios = fadeInputs(stage, node, frames)
    }
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(context, ios[r] as NodeIO, node.frame)
    // A routing node's ports (ADR-0008 rule 11): read after its turn, its readers later in the block and the silence rule reading them;
    // where they changed, the walk at this block's end finds what reads and runs from the next (`dormancy.ts`).
    if (routing !== null && lives[n] !== NO_LIVE) {
      const live = (runs[0] as DspNode).live as number
      if (live !== lives[n]) {
        lives[n] = live
        stage.switchEvents[WALK] = 1
      }
    }
    // Its line, fed as it runs, takes every fade in force on what feeds it too: a use's inner input fade around it, its wake's.
    const lines = sw === null ? null : sw.bypass
    const linesFade = lines !== null && lines.latent && frames > 0 && (wake !== null || (scopes !== null && ((scopeFlags[n] as number) & SCOPE_FADE_IN) !== 0))
    if (linesFade) (lines as NonNullable<typeof lines>).inGains = lineGains(scopes, scopeFlags[n] as number, n, wake, frames)
    if (switched !== RUNNING && frames > 0) fadeOutputs(stage, node, sw as RunningSwitch, frames)
    else if (lines !== null && lines.latent) feedLines(lines, frames, stage.clock[0] as number)
    if (linesFade) (lines as NonNullable<typeof lines>).inGains = null
    if (wake !== null && wakeOver(sw as RunningSwitch)) woken(stage, n)
    // Every instance has seen the latch counts: they were for this block only.
    if (node.latchPending) {
      node.latched.fill(0)
      node.latchPending = false
    }

    for (let k = 0; k < tables.length; k++) (tables[k] as RunningTable).commit(node.values)
    if (node.curveCount > 0) holdCurveEnds(node, frames)
    // While its silent count runs, its tail is kept current: from the values it holds after this block (I4b decision 13).
    if (counts) counted(node, sw as RunningSwitch, stage.clock, quietly)
  }
  // The last node's points, then the uses' fades moved on.
  if (scopes !== null) {
    if (nodes.length > 0 && ((scopeFlags[nodes.length - 1] as number) & (SCOPE_AFTER | SCOPE_SWAP)) !== 0) scopeAfter(stage, scopes, nodes.length - 1, frames)
    if (scopes.work && frames > 0) scopeEnd(stage, scopes, frames)
  }
  if (frames > 0) {
    stage.clock[0] = (stage.clock[0] as number) + frames
    stage.clock[CLOCK_FRAMES] = frames
    if (!stage.deferScan) {
      // The switches read at the block's end (I4b decision 2): every bound one, the others when a set or a curve reached one.
      if (stage.boundSwitches > 0 || (stage.switchEvents[EVENTS] as number) > 0) scanSwitches(stage, frames)
      // Then its bindings whose source changed (here, or in the global stage before it): what each read at this block's last frame is
      // still in its views (ADR-0008 rule 5).
      if (stage.switchEvents[HOLD_EVENTS] !== 0) settleStage(stage, frames - 1)
    }
    // The flags again if a use's state changed.
    if (scopes !== null) refreshScopes(stage, scopes)
  }
  stage.fresh = false
  stage.fullRate = false
}

/** A sum's last frame only, added as `runSum` adds every frame (each partial sum a float32), for a block-mode reader. */
const sumLastFrame = (sum: RunningSum, last: number): void => sumFrames(sum, last, last + 1)

/**
 * A block-mode node's block (see the header): its parameters as at full rate (a table's target from its sources' last frames);
 * then, when one moves inside the block and no wire reaches the node's inputs, the whole block; otherwise one frame standing for
 * the block, from its inputs' last frames and, for a moving parameter, the value its last frame holds (the buffer's last finite
 * frame, as a node takes a buffer frame by frame), copied to the last place of each output.
 */
const runOneFrame = (node: RunningNode, context: StageContext, frameContext: StageContext, frames: number): void => {
  const last = frames - 1
  const sums = node.sums
  for (let k = 0; k < sums.length; k++) sumLastFrame(sums[k] as RunningSum, last)
  if (node.blending > 0) blendTables(node, frames)
  const tables = node.tables
  for (let k = 0; k < tables.length; k++) {
    const table = tables[k] as RunningTable
    table.run(node.values, node.buffers, table.curve ? node.curves[table.param] ?? table.ramp : null, frames, false)
  }
  const buffers = node.buffers
  let moving = false
  for (let p = 0; p < buffers.length; p++) {
    if (buffers[p] !== null) {
      moving = true
      break
    }
  }
  const runs = node.runs
  if (moving && !node.wired) {
    const ios = node.ios
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(context, ios[r] as NodeIO, node.frame)
  } else {
    let frame = node.frame
    if (moving) {
      const values = node.lastValues
      values.set(node.values)
      for (let p = 0; p < buffers.length; p++) {
        const buffer = buffers[p]
        if (buffer === null || buffer === undefined) continue
        for (let i = last; i >= 0; i--) {
          const value = buffer[i] as number
          if (value - value === 0) {
            values[p] = value
            break
          }
        }
      }
      frame = node.lastFrame
    }
    const sources = node.frameSources
    const inputs = node.frameInputs
    for (let k = 0; k < sources.length; k++) (inputs[k] as Float32Array)[0] = (sources[k] as Float32Array)[last] as number
    const ios = node.frameIos
    for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).process(frameContext, ios[r] as NodeIO, frame)
    const outputs = node.frameOutputs
    for (let k = 0; k < outputs.length; k++) {
      const output = outputs[k] as Float32Array
      output[last] = output[0] as number
    }
  }
  if (node.latchPending) {
    node.latched.fill(0)
    node.latchPending = false
  }
  for (let k = 0; k < tables.length; k++) (tables[k] as RunningTable).commit(node.values)
  if (node.curveCount > 0) holdCurveEnds(node, frames)
}

/**
 * Changes a parameter of a node of the stage, for every instance, at once: the value of its next blocks. This is the jump; a set
 * from outside the graph reaches it through `Automation.setParam`, which ramps where the parameter is smoothed (ADR-0004 "Rates and
 * smoothing" rule 4) and comes here for one that jumps, before a graph's first block and under a curve. A latched parameter
 * counts the set (`dsp/latch.ts`) against the value it had, which is what the node shows in its next block, so two sets between
 * blocks both reach it (a trigger switch pressed and released). A parameter with a binding is left alone: the binding is its
 * base (ADR-0004 "The value of a parameter" rule 1). A parameter with routes and no binding takes the value as its base (rule 8):
 * at block rate its next block ramps to the new target; at audio rate the next block is the new formula from its first frame. A
 * value that is not a finite number is ignored.
 */
export const setStageParam = (stage: RunningStage, nodeId: string, paramId: string, value: number): void => {
  const node = stage.byId.get(nodeId)
  const param = node?.params.get(paramId)
  if (!node || param === undefined || !Number.isFinite(value)) return
  const io = SET_VALUE
  io[0] = value
  setNodeParam(node, param, io, 0)
}

/** The value `setStageParam` hands on. */
const SET_VALUE = new Float64Array(1)

/**
 * A set from outside on a bound parameter, which takes none (ADR-0004): its stored value only, which a binding from a part that has not
 * run reads (ADR-0008 rule 5): the table's (`RunningTable.setStoredAt`), or a bound switch's (`switch.ts`'s `setSwitchStored`).
 */
export const setBoundStored = (node: RunningNode, param: number, values: Float64Array, index: number): void => {
  const table = node.tableOf[param] as number
  if (table >= 0) (node.tables[table] as RunningTable).setStoredAt(values, index)
  const sw = node.switch
  if (sw !== null && sw.param === param) setSwitchStored(sw, values, index)
}

/**
 * A copy of a node built later takes its bound parameters' stored values from the first copy's (`first`), as an unbound parameter's
 * value is taken (`Automation.joinStage`): each table with bindings, and a bound switch.
 */
export const copyBoundStored = (node: RunningNode, first: RunningNode): void => {
  const tables = node.tables
  for (let t = 0; t < tables.length; t++) {
    const table = tables[t] as RunningTable
    const from = first.tables[t]
    if (table.bindings.length > 0 && from !== undefined) table.setStoredAt(from.state, 0)
  }
  const sw = node.switch
  if (sw !== null && sw.sources.length > 0 && first.switch !== null) copySwitchStored(sw, first.switch)
}

/**
 * `setStageParam` on one node, by parameter index, with the value in `values[index]` (a double passed to a call is boxed): the
 * jump, for every instance in turn. A bound parameter is left alone.
 */
export const setNodeParam = (node: RunningNode, param: number, values: Float64Array, index: number): void => {
  if (node.bound[param] === 1) return
  // A set on a switch is read at the block's end (I4b decision 2).
  const sw = node.switch
  if (sw !== null && sw.param === param) {
    sw.events[EVENTS] = (sw.events[EVENTS] as number) + 1
    sw.events[RESTLESS] = 1
  }
  const value = values[index] as number
  const latch = node.latches[param]
  if (latch !== undefined && latchEvents(latch, node.values[param] as number, value) === 1) {
    const count = node.latched[param] as number
    if (count < MAX_LATCHED) node.latched[param] = count + 1
    node.latchPending = true
  }
  const table = node.tableOf[param] as number
  if (table >= 0) (node.tables[table] as RunningTable).setBaseAt(values, index)
  else node.values[param] = value
}

/**
 * Changes a route's depth in place, by its wire's id, at once: read from the next block on, which at block rate ramps to the new
 * target, and at audio rate is the new formula from its first frame. `Automation.setRouteDepth` ramps a depth set by command
 * (`track/setRouteDepth`, I2 decision 9) over the parameter's `smoothMs` instead (ADR-0004 "Rates and smoothing" rule 4).
 * Clamped to −1..1; a value that is not a finite number is ignored, as is an unknown wire.
 */
export const setStageRouteDepth = (stage: RunningStage, wireId: string, depth: number): void => {
  const route = stage.routes.get(wireId)
  if (!route || !Number.isFinite(depth)) return
  route.table.depths[route.index] = Math.min(1, Math.max(-1, depth))
}

/**
 * Sets a sample on the node of `nodeId`'s instances, and records it as what the node plays (`RunningNode.playing`), only where an
 * instance takes one: a set sent to every graph of a track does not mark a node of the same id that plays no sample.
 */
export const setStageSample = (stage: RunningStage, nodeId: string, sampleId: string | null): void => {
  const node = stage.byId.get(nodeId)
  if (!node) return
  let takes = false
  for (const run of node.runs) {
    if (run.setSample === undefined) continue
    run.setSample(sampleId)
    takes = true
  }
  if (takes) node.playing.sampleId = sampleId
}

/**
 * Adds the latest value of every indicator node of the stage to `into`, by node id (`DspNode.readout`). Nothing is
 * allocated unless the stage has one.
 */
export const stageReadouts = (stage: RunningStage, into: Record<string, number>): void => {
  const nodes = stage.nodes
  for (let n = 0; n < nodes.length; n++) {
    const node = nodes[n] as RunningNode
    const run = node.runs[0]
    if (run?.readout) into[node.id] = run.readout()
  }
}
