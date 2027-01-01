import { type DownmixMatrix, type DspNode, MAX_BLOCK_FRAMES, type NodeIO, type NodeSetup } from '../dsp'
import type { RunningNode, RunningStage } from './executor'
import { type RunningTable, TABLE_TARGET } from './param-table'
import { type RunningBypass, clearPairs, feedLines, mixPairs, passPairs } from './switch-bypass'

/*
 * A node's `active` switch, running (ADR-0008 rules 1 and 4 to 6, I4b decision 2): one per node that has one (`PlanSwitch`), in every
 * copy of its stage (voice and lane).
 *
 * **When it takes effect.** The engine reads every switch at a block's end (`scanSwitches`): its bindings' last frame (their sum, a
 * wider source downmixed as a socket hears it, ADR-0006 rule 3), else a curve's last frame, else the value stored or set; above 0.5
 * is on. A change starts at the next block's start, with the fade, so a switch is up to one block late. Where no block came before (a
 * voice that starts from silence, a stage's first block, a node an install made new: `FRESH`) the switch is read as the stage's order
 * reaches the node (`firstRead`): the stored value, a curve's first frame, or frame 0 of its bindings' sources, which the order puts
 * before it. A node that reads off there is skipped from that first frame, with no fade. A voice that starts again while it sounds (a
 * mono note change) is no first block: its switches are read and applied at block edges.
 *
 * **The fade** (decision 3) is a raised cosine over the node's `fadeMs` (5 ms by default, 0 to 20; one frame at least; `switch-fade.ts`),
 * at its own outputs, after it has run: fading off (`LEAVING`) from what it makes to silence, fading on (`ENTERING`) from silence up. Its
 * level moves a frame per frame. A switch reversed mid-fade turns the fade round from its level: the level's speed turns round over a
 * sixteenth of a fade (`SPEED`, `track`), so it slows, stops and comes back and the gain turns with no corner. A node that keeps its input
 * in its state (a declared tail or gap: a delay line, a reverb, a filter) also fades its wired audio inputs (`fadeInputs`; with none
 * wired, one fade), one fade after the other on one level (`SWITCH_LEVEL`, 0 to two fades): fading off, its inputs go down first and its outputs after, fading on, its outputs
 * come up first and its inputs after. So what froze in it ends in silence and what it takes in after a wake starts from silence (a node
 * that resumes replays no step where its state froze), and a signal through it (its dry path) passes one fade, not two in a row. The node
 * stops once its fade is down (`OFF`): its outputs are cleared once, at the first block it is skipped, nothing writes them until it runs
 * again, so they read as silence, and a reader's sum leaves them out (`skipSources`), or reads its one source left in place (`SumAlias`).
 * An output buffer's state is its producer's: running while it runs, leaving while it fades off, silent once it is off.
 *
 * **What its readers read** (rule 5): an audio input and a route read the buffer (silence: a route's target falls to its base, ramping
 * during the fade); a binding holds. One mechanism serves every binding, whatever stages its reader and its source are in:
 * * A binding (`Holder`, binding `k`: a table's, or a switch's own) reads one of three things, `FOLLOW` its source, `HOLD` a value, or
 *   `BLEND` from a value to its source over one fade, kept in its reader's state, which an install carries on with the reader.
 * * Its source shows, for each block, a **phase**: `PHASE_FULL` (running at full level from the block's first frame), `PHASE_AWAY`
 *   (leaving, off or fading on, having run), or `PHASE_UNRUN` (off since its voice's, or its stage's, first block: it has not run).
 * * One function, `settle`, moves a binding before its reader's next block, by that block's phase: full, a held binding blends back to
 *   its source (no step); away, a following or blending one holds what it read at its last frame; unrun, it holds the parameter's
 *   stored value, as a binding that has read nothing of its source does whatever the phase (`FIRST`: its reader's first block, or a
 *   binding a build made new). The stored value is the one stored now: a set on the bound parameter and an install that stores another
 *   reach it (`RunningTable.setStoredAt`, `setSwitchStored`); while every binding of a parameter holds it, the parameter is the stored
 *   value (ADR-0004: the bindings' sum, else the stored value), and while one does not, those holding it add nothing.
 * * When: at the end of the **reader's** block (`settleStage`), once a source has told the reader's stage that it changed. Its source has
 *   then rendered the same block and not the next, whether it is in the reader's stage, in the instrument's global stage, or across the
 *   voice→shared boundary, and whatever segments the track split the block into (the switches are read after the last), so what the
 *   binding read at its last frame is still in the views it reads (its source's buffer, its own sum of it, or its hold buffer): the
 *   value held is the last frame before the source began leaving, for every order of the stages. A source's first read settles its
 *   readers at once (they read after it in that block); a voice that starts from silence settles its bindings from their sources'
 *   phase then (`restartHolds`), its readers' first block; and a `newest` boundary, whose source is the node in whichever voice is newest,
 *   settles its shared readers before the shared stage runs, from that node's phase in the block it has just rendered
 *   (`followBoundary`).
 *
 * **Waking** (rule 6): a node that declares a tail and comes on after it has been off longer than that tail (worked out from the values
 * it held when it stopped) is `reset()` first, and one declaring `wake: 'reset'` always is; otherwise it resumes where it froze, as a
 * node with no declared tail does. A voice that starts from silence counts what an off node holds from before as from long ago.
 *
 * **Kept from its turn** (rule 6's last sentences; `suspend.ts`): a node may also not run because a use around it is off, because it is
 * dormant, because its plan does not hear it, or because nothing arrives at its audio inputs and its tail has passed (`silence.ts`).
 * Whatever the reason, one stop records when it last ran (`haltSwitch`: only if it ran since its last stop) and one wake judges the
 * absence, when the last reason goes (`resumeSwitch`). What that needs is in the state below (`HALT`, `SINCE`, `WAKE`, `QUIET`, `HUSH`,
 * `EMPTY`, `AWAY`), with the switch's own: an install shares it with a kept node and translates nothing. A node that keeps its input in
 * its state, woken from dormancy, is reset whatever the absence and takes its inputs in over one fade (rule 4, `wakeGains`); woken where
 * silence had stopped it, it is reset and takes no fade, since what arrives starts from silence; the freeze and the resume are for the
 * switch, and for a use.
 *
 * **Bypass** (ADR-0008 rule 2, I4b step 3): a node whose definition declares bypass pairs (`switch-bypass.ts`) leaves on each paired
 * output, while it is inactive, the pair's input (delayed by its latency, through the downmix table where the widths differ) when it is
 * bypassed, and silence when it is off: its **leftover**. The leftover has a level of its own (`LEFT`, 0 for silence to one fade for the
 * pair's source), at its plan's choice (`SwitchSpec.bypass`) at rest; an install that changes only `whenInactive` keeps the node and moves
 * the level over one fade on the same curve, so an inactive node fades from one leftover to the other and an active one hears nothing.
 * The fade of the switch mixes the processed output down and the leftover up (`mixPairs`), into bypass and out of it the other way; its
 * unpaired outputs (the compressor's `gr`) fade to silence. A paired output that passes is **running** for its readers: no sum leaves it
 * out, and a binding of it follows it (`linkPhase`) once the leftover is at the bypass from a block's first frame (while an install fades
 * it up, the output is not at full level, and a binding holds); its unpaired outputs are silent and their bindings hold, as an off node's.
 * A paired output of a node off since its first block whose pairs have passed nothing since (a node with latency never bypassed, a new
 * note's copy after an install ended the bypass) is unrun, as any output of a node that has not run (`pairedPhase`). A node read
 * as off in a first block that is bypassed passes its pairs from frame 0 (`offBlock`). A node that keeps its input in its state and
 * fades its inputs too takes the two fades in the other order into bypass (`ORDER`): its outputs crossfade to the bypass first, while its
 * input still runs, and its inputs fade after, unheard; out of bypass its inputs come up first, unheard, then its outputs crossfade
 * back. So the dry signal, which the processed output and the bypass both carry, passes one crossfade, with no dip between two fades.
 *
 * The state is a `Float64Array` an install shares with a kept node, as it shares the node's values: a kept part that is off stays off,
 * mid-fade it fades on (its level and its speed carried). Nothing here allocates in a block.
 */

/** `RunningSwitch.state`'s slots: its state (below), the fade's level in frames (0 to `span`; between two frames after a turn, `SPEED`). */
export const SWITCH_STATE = 0
export const SWITCH_LEVEL = 1
/** It has run since it was made or reset: what it holds is its own, and a wake may reset it. */
const RAN = 2
/** Its outputs hold what it wrote since they were last cleared: the first block it is skipped clears them (`clearOutputs`). */
export const SWITCH_DIRTY = 3
const DIRTY = SWITCH_DIRTY
/** The stage's clock (`RunningStage.clock`) when it stopped, −Infinity for "long ago"; and its tail then, in frames. */
const STOPPED = 4
export const SWITCH_STOPPED = STOPPED
const TAIL = 5
/** Its tail in frames as last worked out (rule 6, and the silent count's, `silence.ts`), read in place (a double returned from a call is boxed). */
export const SWITCH_TAIL = TAIL
/**
 * Its phase in the block at whose end its state last changed (`markChange`), and the stage's clock at that block's end: the phase its
 * readers saw in that block, once its state has moved on to the next (`phaseOfBlock`).
 */
const BEFORE = 6
const CHANGED = 7
/**
 * It has been off since its voice's (or its stage's) first block: it has not run since, its outputs are clean, and a binding from it
 * holds the stored value. A new voice finds it as a first block would leave it, so it is not read again (`freshSwitches`).
 */
const UNRUN = 8
/** A curve on the switch this block (`curveEnds`): its first frame and its last finite one, as `Automation` hands it over. */
const CURVE_FIRST = 9
const CURVE_LAST = 10
/**
 * A bound switch's stored value (the plan's, then a set's or an install's: `setSwitchStored`), which it reads while every binding holds
 * the stored value (`readSwitch`). Its own value at `param` takes no set while it is bound (ADR-0004).
 */
const STORED_VALUE = 11
/**
 * The fade's speed: its level's step per frame at the last frame it moved, −1 to 1 (`track`). A fade from rest starts at full speed; one
 * reversed mid-fade turns its speed round over `SwitchSpec.turn` per frame.
 */
const SPEED = 12
/**
 * The leftover's level (bypass): 0, silence (off), to one fade, the pairs' source (bypassed), its gain the fade's curve of it; at its
 * plan's choice at rest, moving a frame per frame toward it where an install changed it (`leftGain`). A node without pairs keeps 0.
 */
const LEFT = 13
/**
 * The order of the two fades of the fade in flight, set where it starts from rest (`orderOf`): 0, the inputs' fade on the level's top (off:
 * inputs first going down); 1, the outputs' fade there (bypass: outputs first going down, `outputsFrom`, `inputsFrom`).
 */
const ORDER = 14
/** Its paired outputs hold what the node or its bypass wrote since they were last cleared (`clearOutputs`): a node with pairs only. */
const PAIRED_DIRTY = 15
/** The leftover level's speed, −1 to 1, at the last frame it moved; 0 at rest (`leftGain`), turned round as the fade's is (`SPEED`). */
const LEFT_SPEED = 16
/**
 * Its pairs have passed since it was last read off as in a first block (`UNRUN`): a binding of a paired output has read them, so it is
 * away, not unrun, once they stop (`pairedPhase`). 0 from that first read, 1 from the first block they pass (`offBlock`).
 */
const PASSED = 17
/**
 * The stage's clock at the end of the block in which the leftover last reached the bypass (`leftGain`), −Infinity where it was put there
 * at once (`settleLeft`, `initState`): its paired outputs run at full level from the block after (`pairedPhase`).
 */
const LEFT_AT = 18
/**
 * 1 while the node does not take its turn (`suspend.ts`), its own switch running, and a reader that runs reads it (a node stopped
 * where nothing arrives, ADR-0008 rules 8 and 9): its readers' bindings hold as an off node's do (rule 5, `phaseNext`, `heldPhase`). Read only while the switch runs: an
 * off node's phase is its own.
 */
const AWAY = 19
/**
 * Why the node has not taken its turn since it last ran (ADR-0008 rule 6: "the engine records once when it last ran, and judges the
 * absence once, when the last reason goes"): the reasons that have held at some time since the first of them stopped it (`suspend.ts`'s
 * `REASON_*` bits), and `HALT_CUT` when that stop found it running; 0 while none holds. Kept here, with the node, so an install carries it
 * (ADR-0010): a kept part that is dormant stays dormant, and nothing translates it.
 */
const HALT = 20
/** In `HALT`: the stop found the node running (its switch on or fading, a block run since it last became free to), so its state is cut there. */
const HALT_CUT = 16
/** In `HALT`: the reasons that are dormancy's (`suspend.ts`'s `REASON_DORMANT`, `REASON_UNHEARD`), after which rule 4's wake applies. */
const HALT_DORMANCY = 2 | 4
/** In `HALT`: silence stopped it (`suspend.ts`'s `REASON_ASLEEP`): its tail had passed, so what it holds is reset at its wake (rules 8 and 9). */
const HALT_SILENCE = 8
/**
 * In `HALT`: a reason that holds now under which nothing of the node is ever heard, whatever its own switch does (it is inside a use that
 * is off, `suspend.ts`'s `REASON_GATED`, or its plan does not hear it, `REASON_UNHEARD`): a fade its switch begins ends at once
 * (`scanSwitches`). A node that is only dormant, or that silence has stopped, wakes for its switch's fade instead (what arrives within
 * the fade is then heard through it, as in the render without walks).
 */
const HALT_SHUT = 32
const SHUTTING = 1 | 4
/**
 * `RunningStage.clock`'s third slot: the clock when the stage last started from silence (a voice's start, `restartStage`; 0 for a stage
 * that has not started since it was made). While the clock is still there the stage has rendered nothing since: its next block is its
 * first block from silence (`firstBlock`), a fact of the copy that no path has to pass on and that ends by itself with the first frame
 * rendered. An install copies it with the clock.
 */
export const CLOCK_START = 2
/**
 * The stage whose clock this is has rendered nothing since it started from silence: what the one wake reads (`resumeSwitch`), whoever
 * calls it. Rule 1: a first block has no fade. Rule 6: its clock stood still while nothing sounded, so any absence counts.
 */
export const firstBlock = (clock: Float64Array): boolean => clock[0] === clock[CLOCK_START]
/**
 * The stage's clock when the node last became free to run (its switch came on, its last reason went, a first read on): a stop at the same
 * clock finds that it has not run since, and records nothing (`haltSwitch`).
 */
const SINCE = 21
/**
 * The frames left of the fade its audio inputs take after a wake from dormancy (ADR-0008 rule 4: a node that keeps its input in its
 * state is reset and takes its inputs in over one fade), 0 at rest; it moves while the node runs (`wakeGains`).
 */
const WAKE = 22
/**
 * The silent count (rules 8 and 9, `silence.ts`): the stage's clock at the first frame of the first block in which its wired audio inputs
 * were all silent, −1 while one is not, or none is counted; `QUIET_PAUSED` while a table that moves keeps it awake under a quiet input
 * (its tail is not worked out then, and the count starts again at the first turn that ends with its tables still). Beside the stop
 * time, in what an install shares.
 */
const QUIET = 23
export const SWITCH_QUIET = QUIET
export const QUIET_PAUSED = -2
/** `WAKE`'s slot, for the tests: the frames left of a wake fade. */
export const SWITCH_WAKE = WAKE
/**
 * While silence keeps the node from its turn (`suspend.ts`'s `REASON_ASLEEP`), which silence: `SILENT_STOPPED`, every buffer its audio
 * inputs read was a stopped part's (it is dormant: rule 8), or `SILENT_QUIET`, one was quiet (it sleeps: rule 9). 0 otherwise. What it
 * leaves on its own outputs is silent with that cause.
 */
const HUSH = 24
export const SWITCH_HUSH = HUSH
/**
 * Whether its inputs have been silent since its state was last reset (it has nothing to ring out, and waits out no tail): `EMPTY_FED`
 * once an audio input of it was not silent in a block it ran; else the stage's clock at that reset (it is fed too by any block since in
 * which nothing its stage reads was silent, `silence.ts`'s `CLOCK_CLOSED`); `EMPTY_BUILT` from its build to its first block.
 */
const EMPTY = 25
export const SWITCH_EMPTY = EMPTY
export const EMPTY_FED = -1
export const EMPTY_BUILT = -2
/**
 * 1 where one of its tables moved in the block it last ran (one at audio rate handed the node a buffer; one at block rate left the
 * parameter on another value than the block began on): what keeps it awake under a quiet buffer (ADR-0008 rule 9, decision 20). Written every block it runs, in a
 * stage with entries (`silence.ts`'s `watchTables`); 0 elsewhere, where no buffer is quiet.
 */
const MOVED = 26
export const SWITCH_MOVED = MOVED
/**
 * While its silent count runs (`QUIET` ≥ 0), the stage's clock before which it still takes its turn (ADR-0008 rule 8, the deadline):
 * the count's start plus the longest tail its values have given since (worked out at the start and after each turn). A longer tail
 * moves it out; a shorter one never brings it in, since a ring decays at least as fast as the slowest tail its values gave it since
 * the start. Read in place (`silence.ts`).
 */
const DEADLINE = 27
export const SWITCH_DEADLINE = DEADLINE
const SLOTS = 28

/** A buffer's silent state (ADR-0008 rules 8 and 9, I4b "Sleep"): running, or silent with its cause, quiet winning where both meet. */
export const SILENT_NOT = 0
export const SILENT_STOPPED = 1
export const SILENT_QUIET = 2

/**
 * `RunningStage.switchEvents`' slots: sets and curves since the last read; 1 while a switch may be away from rest; 1 once a source of
 * the stage's bindings has changed since it settled them (`settleStage`); how many of its bindings do not follow (`Holder`); and what
 * the dormancy walk has to do at the stage's block end (`dormancy.ts`): 1, a switch of the stage started or ended a fade, went off or
 * came on, so what runs may change; 2, the stage started from silence, so a walk is due only where another stage makes something in it
 * dormant; 0, nothing.
 */
export const EVENTS = 0
export const RESTLESS = 1
export const HOLD_EVENTS = 2
export const HOLD_AWAY = 3
export const WALK = 4
export const WALK_FIRST = 2
/** `switchEvents`' length. */
export const SWITCH_EVENTS = 5

/** The states. `RUNNING` is the one a block checks and passes. */
export const RUNNING = 0
export const ENTERING = 1
export const LEAVING = 2
export const OFF = 3
/** Added to the state while the switch is to be read as in a first block (`firstRead`), the state it had kept beneath. */
export const FRESH = 4

/** A source's phase for a block, as its readers' bindings take it (`settle`); `PHASE_UNKNOWN` for one still to be read (`FRESH`). */
export const PHASE_FULL = 0
export const PHASE_AWAY = 1
export const PHASE_UNRUN = 2
export const PHASE_UNKNOWN = -1

/** What a binding reads (`Holder.mode`): its source, a value it holds, or a crossfade on the fade's curve from a value it held to its source. */
export const FOLLOW = 0
export const HOLD = 1
export const BLEND = 2

/**
 * How a binding takes its source's phase (`settle`): it has read that source before (`CONTINUE`); it has read nothing of it (`FIRST`,
 * its reader's first block); or its source is another node now (`SWAPPED`: a `newest` boundary's newest voice changed).
 */
export const CONTINUE = 0
export const FIRST = 1
export const SWAPPED = 2

/**
 * A reader's binding `k` that holds while its source is not running (ADR-0008 rule 5): a table's (`RunningTable`), or a switch's own.
 * Its mode and its value are in its reader's state. Only `settle` moves it.
 */
export interface Holder {
  /** `FOLLOW`, `HOLD` or `BLEND`. */
  mode(k: number): number
  /** Made by a build and not settled yet: it has read nothing of its source. */
  isNew(k: number): boolean
  settled(k: number): void
  /**
   * Back to its source: over one fade from the value it holds, on `curve` (its source switch's `SwitchSpec.curve`, kept with the binding:
   * a table's), at once for null (a first block); a blend in flight goes on.
   */
  follow(k: number, curve: Float64Array | null): void
  /** Holds the parameter's stored value (with other bindings beside it, 0: they make the base without it). */
  holdStored(k: number): void
  /** Holds `values[index]` (a double passed to a call is boxed). */
  holdAt(k: number, values: Float64Array, index: number): void
  /** Holds what it read at frame `at` of the block it last ran: its source there, or its blend's last frame. */
  holdLast(k: number, at: number): void
}

/**
 * A binding and its source: the switch of the node writing what it reads, or null for a `newest` boundary's (`BoundaryHold`), or for a
 * node without a switch read through the boundary of a use (`scopes`).
 */
export interface HoldLink {
  readonly holder: Holder
  readonly k: number
  readonly source: RunningSwitch | null
  /** It reads a paired output of its source: running while the source is bypassed (`linkPhase`). */
  readonly paired: boolean
  /** The reader's stage, set once it is made (`StageBuild.finish`): a first read in its first block is the binding's first too. */
  stage: RunningStage | null
  /**
   * The switches of the uses whose boundary the binding reads across (ADR-0008 rule 15: a use's outputs follow rule 5 as a node's do),
   * outermost first, and for each whether the port is one of its pairs' outputs; null for none. The binding takes the phase of the
   * outermost one that is not plainly running, else its source's (`chainPhase`).
   */
  readonly scopes?: readonly RunningSwitch[] | null
  readonly scopePaired?: Uint8Array | null
}

/**
 * What a switch's tail is worked out from (`stopTail`): its declaration, the setups of the node's instances, and its tail in frames at
 * slot 0 at the plan's values after it. One per plan node, shared by every copy of it and never written after its build: each copy's
 * switch starts its own cache from it (`RunningSwitch.tailAt`).
 */
export interface SwitchTail {
  readonly declare: ((setup: NodeSetup, values: Float64Array) => number) | undefined
  readonly setups: readonly NodeSetup[]
  readonly at: Float64Array
}

/**
 * The audio inputs a node that keeps its input in its state reads through its switch's fade: each instance's `NodeIO` with those inputs
 * on scratch views (shared by every node: they are filled just before the node runs), and each source view with the scratch it fills.
 */
export interface SwitchInputs {
  readonly ios: readonly NodeIO[]
  readonly sources: readonly Float32Array[]
  readonly targets: readonly Float32Array[]
}

/** A scratch element for a switch's value (a double returned from a call is boxed). */
const READ = new Float64Array(1)
/**
 * A fading block's level at each frame (`track`), and the gain there (`gainsAt`): shared by every switch, filled just before it is read.
 * A block is never longer than `MAX_BLOCK_FRAMES` (`Instrument.render`, `FxGraph.process`).
 */
const LEVELS = new Float64Array(MAX_BLOCK_FRAMES)
const GAINS = new Float64Array(MAX_BLOCK_FRAMES)
/** A block's leftover gain at each frame while it moves between silence and the bypass (`leftGain`): shared by every switch. */
const LEFTS = new Float64Array(MAX_BLOCK_FRAMES)
/** What `track` leaves: the level and the speed after the block, and the lowest level in it. */
const TRACK = new Float64Array(3)
const TRACK_LEVEL = 0
const TRACK_SPEED = 1
const TRACK_LOWEST = 2
/** The values a tail is worked out from (`stopTail`): more than any definition has parameters (`ensureTailValues` grows it at a build). */
let TAIL_VALUES = new Float64Array(32)

/** `TAIL_VALUES` holds `count` values. Grown where a node is built, never in a block. */
export const ensureTailValues = (count: number): void => {
  if (TAIL_VALUES.length < count) TAIL_VALUES = new Float64Array(count)
}

/** What a switch without them holds: never written. */
const NO_LINKS: HoldLink[] = []
const NO_NOTIFY: Int32Array[] = []
const NO_INDEX: number[] = []
const NO_SKIPS: Uint16Array[] = []
const NO_ALIASES: Array<SumAlias | null> = []
const NO_HOLDS = new Float64Array(0)
/** The tail cache of a switch whose node declares no tail: never read. */
const NO_TAIL_AT = new Float64Array(0)
const NO_BUFFERS: readonly number[] = []
const NO_PAIRED: number[] = []

/**
 * `RunningSwitch.holds`' slots per binding: its mode (`Holder`), the value it holds, 1 while it is new (`isNew`), 1 while it holds the
 * stored value (read as the switch's value or as nothing: `readSwitch`).
 */
const HOLD_SLOTS = 4
const HOLD_MODE = 0
const HOLD_VALUE = 1
const HOLD_NEW = 2
const HOLD_STORED = 3

/** The slots of one switch's state (`RunningSwitch.state`), which a stage's build lays out one after another in one array. */
export const SWITCH_SLOTS = SLOTS

/** What every copy of a plan node's switch shares, made once per plan node: never written in a block. */
export interface SwitchSpec {
  /** `active`'s index in the node's parameters. */
  readonly param: number
  /** One fade's length in frames: `fadeMs`, at least one frame. */
  readonly total: number
  /** The fade's whole span, the level's top (`SWITCH_LEVEL`): `total`, or twice it for a node that fades its inputs too, one after the other. */
  readonly span: number
  /** The fade's gain at each whole frame of one fade (`switch-fade.ts`'s `fadeCurve`: a raised cosine), shared by every switch with that `total`. */
  readonly curve: Float64Array
  /** How much the fade's speed changes per frame while a reversal turns it round (`switch-fade.ts`'s `fadeTurn`). */
  readonly turn: number
  /** `wake: 'reset'`. */
  readonly wakeReset: boolean
  readonly tail: SwitchTail
  /** Per binding, the table's downmix of a wider source into one channel; null for a one-channel source. */
  readonly matrices: ReadonlyArray<DownmixMatrix | null>
  /** Bypassed while inactive (`whenInactive: 'bypass'` on a node with pairs, `PlanBypass.on`): the leftover's level at rest is one fade. */
  readonly bypass: boolean
}

/** What a switch's readers hand it, made by the build once one has any (`RunningSwitch.addHolder`, `addSum`). */
interface SwitchLinks {
  /** The readers' bindings of its outputs, and their stages' `switchEvents`, each once (what `notify` tells). */
  readonly holders: HoldLink[]
  readonly notify: Int32Array[]
  readonly sums: Uint16Array[]
  readonly sumIndex: number[]
  readonly sumAliases: Array<SumAlias | null>
  /** Per sum, 1 where it reads a paired output (`skipSources`' `PAIRED`), 0 for an unpaired one. */
  readonly sumPaired: number[]
}

/** New holds for `count` bindings: each following, and new (`HOLD_NEW`). */
const newHolds = (count: number): Float64Array => {
  if (count === 0) return NO_HOLDS
  const holds = new Float64Array(HOLD_SLOTS * count)
  for (let k = 0; k < count; k++) holds[HOLD_SLOTS * k + HOLD_NEW] = 1
  return holds
}

export class RunningSwitch implements Holder {
  /** The readers' bindings and sums (`holders`, `sums`), null until the build hands it one. */
  private links: SwitchLinks | null = null
  /** Its own bindings' holds (`Holder`), `HOLD_SLOTS` each. Shared with a kept node whose switch is wired as before. */
  readonly holds: Float64Array
  /**
   * This copy's tail cache (`stopTail`): its tail in frames at slot 0, worked out at the values after it. Its own, so copies that count at
   * different values (two voices at different notes) never find each other's values there; made from the plan node's (`SwitchTail.at`,
   * the plan's values) where the switch is made, a kept node's too, since the plan node's setups may be new.
   */
  readonly tailAt: Float64Array

  constructor(
    readonly spec: SwitchSpec,
    /** The node's values: the switch's own (stored or set) at `param`. */
    readonly values: Float64Array,
    /** Per binding, every channel of its source. */
    readonly sources: ReadonlyArray<readonly Float32Array[]>,
    /** Its state (the slots above): its own slice of its stage's array, shared with the node an install keeps. */
    readonly state: Float64Array,
    /** Its holds (`holds`), shared with a kept node's, or null for new ones. */
    holds: Float64Array | null,
    /** Every output view of the node, once, in lists: an instance's outputs by port, or one list of a lifted node's views. */
    readonly outputs: ReadonlyArray<readonly Float32Array[]>,
    /** The stage's `switchEvents`, shared by the stage's switches, where its own bindings also count while they do not follow (`HOLD_AWAY`). */
    readonly events: Int32Array,
    /** For a node that keeps its input in its state, its audio inputs through the fade (`fadeInputs`); null for the others. */
    readonly inputs: SwitchInputs | null = null,
    /** Its bypass pairs in this copy (`switch-bypass.ts`), on a node that declares any with the input wired; null otherwise. */
    readonly bypass: RunningBypass | null = null,
    /** Its outputs without a bypass pair, as `outputs` lists them (all of them without pairs): silent while the pairs pass. */
    readonly unpaired: ReadonlyArray<readonly Float32Array[]> = outputs,
    /** Its paired outputs' buffers in the plan: a reader of one reads a running output while the node is bypassed. */
    readonly pairedBuffers: readonly number[] = NO_BUFFERS,
    /**
     * For a node that declares a latency and no tail, its audio inputs through a wake fade, and nothing else: it holds frames like a
     * node that keeps its input, so a wake from dormancy resets it and brings its inputs in over the fade (`resumeSwitch`), while its
     * own switch's fades and an install's treat it as its definition says (`inputs` null). Null for the others.
     */
    readonly wakeInputs: SwitchInputs | null = null,
  ) {
    this.holds = holds ?? newHolds(sources.length)
    this.tailAt = spec.tail.declare === undefined ? NO_TAIL_AT : Float64Array.from(spec.tail.at)
  }

  /** `buffer` is one of its paired outputs (`pairedBuffers`). */
  isPaired(buffer: number): boolean {
    return this.pairedBuffers.includes(buffer)
  }

  get param(): number {
    return this.spec.param
  }

  get total(): number {
    return this.spec.total
  }

  get span(): number {
    return this.spec.span
  }

  get wakeReset(): boolean {
    return this.spec.wakeReset
  }

  get matrices(): ReadonlyArray<DownmixMatrix | null> {
    return this.spec.matrices
  }

  /** The readers' bindings that hold while this node is not running (`HoldLink`). */
  get holders(): readonly HoldLink[] {
    return this.links === null ? NO_LINKS : this.links.holders
  }

  /** The `switchEvents` of each stage those readers are in, once each: what a change of its phase tells (`notify`). */
  get notified(): readonly Int32Array[] {
    return this.links === null ? NO_NOTIFY : this.links.notify
  }

  /** The readers' sums that read one of its outputs, the source of each, and each sum's reading in place (`SumAlias`) or null. */
  get sums(): Uint16Array[] {
    return this.links === null ? NO_SKIPS : this.links.sums
  }

  get sumIndex(): number[] {
    return this.links === null ? NO_INDEX : this.links.sumIndex
  }

  get sumAliases(): Array<SumAlias | null> {
    return this.links === null ? NO_ALIASES : this.links.sumAliases
  }

  get sumPaired(): number[] {
    return this.links === null ? NO_PAIRED : this.links.sumPaired
  }

  /**
   * A new switch's state, into `state` (its slice of its stage's array): running and to be read as in a first block, its fade up, not run
   * yet, its tail at the plan's values, its leftover at `left` (the plan's: silence, or a whole fade for the bypass).
   */
  static initState(state: Float64Array, span: number, tail: number, stored: number, left = 0): Float64Array {
    state[STORED_VALUE] = stored
    state[LEFT] = left
    state[LEFT_AT] = Number.NEGATIVE_INFINITY
    state[SWITCH_STATE] = RUNNING + FRESH
    state[SWITCH_LEVEL] = span
    state[STOPPED] = Number.NEGATIVE_INFINITY
    state[TAIL] = tail
    state[BEFORE] = PHASE_FULL
    state[CHANGED] = Number.NEGATIVE_INFINITY
    state[SINCE] = Number.NEGATIVE_INFINITY
    state[QUIET] = -1
    state[EMPTY] = EMPTY_BUILT
    return state
  }

  private linked(): SwitchLinks {
    return (this.links ??= { holders: [], notify: [], sums: [], sumIndex: [], sumAliases: [], sumPaired: [] })
  }

  /** A reader's binding holds while this node is not running; its stage's `switchEvents` are told when it changes. Made by the build, never in a block. */
  addHolder(link: HoldLink, readerState: Int32Array): void {
    const links = this.linked()
    links.holders.push(link)
    if (!links.notify.includes(readerState)) links.notify.push(readerState)
  }

  /**
   * A reader's sum (`skip`) leaves this node's output out, source `k`, while it is off (and reads `alias` in place): one of its paired
   * outputs (`paired`) only while the pairs do not pass. Made by the build.
   */
  addSum(skip: Uint16Array, k: number, alias: SumAlias | null, paired = false): void {
    const links = this.linked()
    links.sums.push(skip)
    links.sumIndex.push(k)
    links.sumAliases.push(alias)
    links.sumPaired.push(paired ? 1 : 0)
  }

  mode(k: number): number {
    return this.holds[HOLD_SLOTS * k + HOLD_MODE] as number
  }

  isNew(k: number): boolean {
    return this.holds[HOLD_SLOTS * k + HOLD_NEW] === 1
  }

  settled(k: number): void {
    this.holds[HOLD_SLOTS * k + HOLD_NEW] = 0
  }

  /** A switch reads a value against 0.5 once a block: it takes its source again at once, never over a blend. */
  follow(k: number, _curve: Float64Array | null): void {
    const slot = HOLD_SLOTS * k
    if (this.holds[slot + HOLD_MODE] === FOLLOW) return
    this.holds[slot + HOLD_MODE] = FOLLOW
    this.holds[slot + HOLD_STORED] = 0
    this.events[HOLD_AWAY] = (this.events[HOLD_AWAY] as number) - 1
  }

  /** Holds the stored value: the switch's stored value as it is now while every binding does, else nothing (`readSwitch`). */
  holdStored(k: number): void {
    READ[0] = 0
    this.holdAt(k, READ, 0)
    this.holds[HOLD_SLOTS * k + HOLD_STORED] = 1
  }

  holdAt(k: number, values: Float64Array, index: number): void {
    const slot = HOLD_SLOTS * k
    if (this.holds[slot + HOLD_MODE] === FOLLOW) this.events[HOLD_AWAY] = (this.events[HOLD_AWAY] as number) + 1
    this.holds[slot + HOLD_VALUE] = values[index] as number
    this.holds[slot + HOLD_MODE] = HOLD
    this.holds[slot + HOLD_STORED] = 0
  }

  holdLast(k: number, at: number): void {
    readBinding(this, k, at)
    this.holdAt(k, READ, 0)
  }

  /**
   * Its tail, in frames (ADR-0005 `tailSeconds`, I4b decision 13), into `state`: from the values it holds. Called where it stops, and,
   * while its silent count runs, after every block it runs (`silence.ts`: the tail is kept current, so the count goes on against the
   * newest). After its block (its tables committed) each parameter is read as it stands, a bound or a routed one at the value its table
   * left it on. Inside its block (the end of its own switch's fade, `fadeOutputs`) a parameter a wire moves counts at the value it holds
   * when it held still through the block (a binding from a knob or a control: the bound value, not the stored one), and at the value the
   * tail was last worked out at while it moves.
   * Worked out again only when those differ from the last values this copy's tail was worked out at (`tailAt`, its own): a switch
   * toggled, or a count running, with its values still calls nothing, whatever another copy's values. Where they differ (after a set, under a curve, while a wire
   * moves one) the declaration, which makes nothing, runs once per instance, and the number it returns can box (ADR-0005 rule 1's "a
   * derive after a set"; a call's result is a heap number unless the call is inlined). A lifted node's tail is its instances' longest.
   */
  stopTail(node: RunningNode): void {
    const tail = this.spec.tail
    const at = this.tailAt
    const values = this.values
    const state = this.state
    const declare = tail.declare
    if (declare === undefined) {
      state[TAIL] = 0
      return
    }
    // The values the tail reads: each held one, a moved one where its table ends this block if it held still through it.
    const read = TAIL_VALUES
    const tableOf = node.tableOf
    const tables = node.tables
    let same = true
    const active = this.spec.param
    for (let p = 0; p < values.length; p++) {
      const table = tableOf[p] as number
      // Its own switch's value is no part of what it declares: a tail worked out while it is on stands where it stops, switched off.
      let value = p === active ? (at[p + 1] as number) : (values[p] as number)
      if (table >= 0) {
        // Its table's value at this block's end against the value at its start (not committed yet): still, the value it holds.
        const end = (tables[table] as RunningTable).state[TABLE_TARGET] as number
        value = end === value ? end : (at[p + 1] as number)
      }
      read[p] = value
      const was = at[p + 1] as number
      if (value !== was && !(value !== value && was !== was)) same = false
    }
    if (!same) {
      // The whole scratch: a declaration reads its parameters by index, and the ones past them are not its.
      let longest = 0
      const setups = tail.setups
      for (let s = 0; s < setups.length; s++) {
        const setup = setups[s] as NodeSetup
        const frames = declare(setup, read) * setup.sampleRate
        if (frames > longest) longest = frames
      }
      at[0] = Math.ceil(longest)
      for (let p = 0; p < values.length; p++) at[p + 1] = read[p] as number
    }
    state[TAIL] = at[0] as number
  }
}

/** Binding `k`'s value at frame `at` into `READ[0]`: the value it holds, or its source there, a wider one downmixed as a socket hears it. */
const readBinding = (sw: RunningSwitch, k: number, at: number): void => {
  const holds = sw.holds
  if (holds[HOLD_SLOTS * k + HOLD_MODE] === HOLD) {
    READ[0] = holds[HOLD_SLOTS * k + HOLD_VALUE] as number
    return
  }
  const views = sw.sources[k] as readonly Float32Array[]
  const matrix = sw.matrices[k] as DownmixMatrix | null
  if (matrix === null) {
    READ[0] = (views[0] as Float32Array)[at] as number
    return
  }
  if (matrix.average) {
    READ[0] = (((views[0] as Float32Array)[at] as number) + ((views[1] as Float32Array)[at] as number)) * 0.5
    return
  }
  const { tapStart, tapInput, tapGain } = matrix
  const end = tapStart[1] as number
  let sum = 0
  for (let t = tapStart[0] as number; t < end; t++) sum += (tapGain[t] as number) * ((views[tapInput[t] as number] as Float32Array)[at] as number)
  READ[0] = sum
}

/**
 * What the switch reads: 1 on, 0 off, −1 for a value that is not a number (the switch stays as it is). Its bindings' sum at frame `at`
 * (each held or read; one holding the stored value adds nothing, and while every one does the switch reads its stored value, as a
 * parameter does: `RunningTable.holdStored`), else a curve's first frame (`first`) or last finite one, which the value then keeps, as a
 * curved parameter keeps its curve's last frame, else the value stored or set.
 */
const readSwitch = (node: RunningNode, sw: RunningSwitch, at: number, first: boolean): number => {
  const sources = sw.sources
  let value: number
  if (sources.length > 0) {
    const holds = sw.holds
    let stored = 0
    value = 0
    for (let k = 0; k < sources.length; k++) {
      if (holds[HOLD_SLOTS * k + HOLD_STORED] === 1) {
        stored++
        continue
      }
      readBinding(sw, k, at)
      value += READ[0] as number
    }
    if (stored === sources.length) value = sw.state[STORED_VALUE] as number
  } else if (node.curves[sw.param] !== null) {
    value = sw.state[first ? CURVE_FIRST : CURVE_LAST] as number
    if (!first && value - value === 0) node.values[sw.param] = value
  } else value = node.values[sw.param] as number
  if (value - value !== 0) return -1
  return value > 0.5 ? 1 : 0
}

/**
 * A curve on a switch for the coming block (`Automation`, before the stages run): its frame at `offset` and its last finite one of the
 * `frames` from there, into the switch's state, where it is read (`readSwitch`). No buffer of the node's holds it.
 */
export const curveEnds = (node: RunningNode, curve: Float64Array, offset: number, frames: number): void => {
  const sw = node.switch
  if (sw === null) return
  const state = sw.state
  const first = curve[offset] as number
  state[CURVE_FIRST] = first - first === 0 ? Math.fround(first) : first
  for (let i = offset + frames - 1; i >= offset; i--) {
    const value = curve[i] as number
    if (value - value === 0) {
      state[CURVE_LAST] = Math.fround(value)
      return
    }
  }
  state[CURVE_LAST] = Number.NaN
}

/**
 * The phase a source shows its readers for its next block, from its state now (after a block's end, before the next): running (at full
 * level from that block's first frame, a fade on that ended in the last block included), unrun, or away; unknown while it is still to
 * be read as in a first block, whose read settles its readers (`firstRead`).
 */
export const phaseNext = (sw: RunningSwitch): number => {
  const state = sw.state
  const now = state[SWITCH_STATE] as number
  if (now >= FRESH) return PHASE_UNKNOWN
  // A dormant node that a running reader reads does not run (ADR-0008 rule 5 holds for it as for an off one): its readers hold.
  if (now === RUNNING) return state[AWAY] === 1 ? PHASE_AWAY : PHASE_FULL
  return state[UNRUN] === 1 ? PHASE_UNRUN : PHASE_AWAY
}

/**
 * The leftover passes: a node with pairs whose leftover is the bypass, or is moving from or to it (an install). Its paired outputs then
 * carry it while the node is inactive, and run for their readers.
 */
export const passing = (sw: RunningSwitch): boolean => sw.bypass !== null && ((sw.state[LEFT] as number) > 0 || sw.spec.bypass)

/**
 * Its leftover may still pass after an install: it passes (`passing`), and it is not to be read as in a first block under a plan that
 * leaves it off. That read puts the leftover at its plan's choice (`settleLeft`), so a copy that has not rendered since an install ended
 * its bypass (a voice that has not started since) passes nothing whatever level it kept; under a plan that bypasses it, it may start, and
 * pass, before the install. Read where an install decides whether to build a copy's pairs (`StageBuild`).
 */
export const mayPass = (sw: RunningSwitch): boolean => passing(sw) && (sw.spec.bypass || (sw.state[SWITCH_STATE] as number) < FRESH)

/**
 * The phase a binding of `link` takes for its source's next block from the source's `phase` for it (ADR-0008 rule 5): a binding of a
 * paired output of a bypassed node follows it, the output running for its readers (`pairedPhase`); any other the phase.
 */
export const linkPhase = (link: HoldLink, phase: number): number => {
  const scopes = link.scopes
  if (scopes !== undefined && scopes !== null) return chainPhase(link, scopes)
  return link.source === null ? phase : pairedPhase(link.source, link.paired, phase, NEXT_BLOCK)
}

/**
 * The phase a binding read across uses' boundaries takes for the next block (ADR-0008 rules 5 and 15): the outermost use that is not
 * plainly running decides (what the boundary makes: leaving, off, fading on, or a bypass running for its readers), each running one is
 * read through, and with every one running the source's own phase decides (full for a node without a switch). Unknown while a use is
 * still to be read as in a first block: its read settles the binding.
 */
const chainPhase = (link: HoldLink, scopes: readonly RunningSwitch[]): number => {
  for (let s = 0; s < scopes.length; s++) {
    const sw = scopes[s] as RunningSwitch
    const now = sw.state[SWITCH_STATE] as number
    if (now >= FRESH) return PHASE_UNKNOWN
    if (now === RUNNING) continue
    return pairedPhase(sw, (link.scopePaired as Uint8Array)[s] === 1, phaseNext(sw), NEXT_BLOCK)
  }
  const source = link.source
  if (source === null) return PHASE_FULL
  return pairedPhase(source, link.paired, phaseNext(source), NEXT_BLOCK)
}

/**
 * The fade curve a binding of `link` goes back to its source on: the outermost use it reads across that is not running (`HoldLink.scopes`,
 * the one `chainPhase` takes the phase of), else its source's, else (a source without a switch) its innermost use's.
 */
export const linkCurve = (link: HoldLink): Float64Array => {
  const scopes = link.scopes
  if (scopes !== undefined && scopes !== null && scopes.length > 0) {
    for (let s = 0; s < scopes.length; s++) if ((scopes[s] as RunningSwitch).state[SWITCH_STATE] !== RUNNING) return (scopes[s] as RunningSwitch).spec.curve
    if (link.source === null) return (scopes[scopes.length - 1] as RunningSwitch).spec.curve
  }
  return (link.source as RunningSwitch).spec.curve
}

/**
 * `pairedPhase`'s block: the one after the last its node rendered. A clock is never negative (a Smi: a double passed to a call is boxed,
 * and Infinity would be, in a block).
 */
const NEXT_BLOCK = -1

/**
 * The phase a reader of `sw`'s output takes from `phase`, the node's own for a block whose first frame is at its stage's clock `from`
 * (`NEXT_BLOCK` for the block after the last it rendered). For a paired output (`paired`) of a node whose pairs are built: running while `sw`
 * is bypassed and its leftover was at the bypass from that first frame (what it puts out is then what it makes, the crossfade, or the
 * pair's input, each at full level); while the leftover fades up into the bypass after an install, not at full level, so the node's own
 * phase, as for a node that is not bypassed. There a node off since its first block (unrun) is away if its pairs passed since (what they
 * passed was read: a binding that followed it holds its last frame when the pass ends, never the stored value) and unrun if they did not
 * (it has passed nothing, as a node without pairs: a binding of it holds the stored value). Else `phase`.
 */
const pairedPhase = (sw: RunningSwitch, paired: boolean, phase: number, from: number): number => {
  if (!paired || phase === PHASE_UNKNOWN || sw.bypass === null) return phase
  const state = sw.state
  // A dormant node passes nothing: its own phase (`phaseNext`).
  if (state[AWAY] === 1 && state[SWITCH_STATE] === RUNNING) return phase
  if (sw.spec.bypass && state[LEFT] === sw.spec.total && (from === NEXT_BLOCK || (state[LEFT_AT] as number) <= from)) return PHASE_FULL
  return phase === PHASE_UNRUN && state[PASSED] === 1 ? PHASE_AWAY : phase
}

/**
 * At an install that changes a kept node's `whenInactive` (`kept`, the running switch; `made`, the new one sharing its state), before any
 * reader of the new graph reads its holds: if the node is not running at full level (off, or fading), each running reader's binding of
 * a paired output settled by what the output is from the next block (`pairedPhase`, as every reader of it takes it). No longer bypassed,
 * the leftover begins to fade out: away, and a following binding holds what it read at the last frame of the running graph's last block,
 * the frame before that fade, as a switch off holds the frame before its fade (rule 5). Bypassed now, the leftover begins to fade up and
 * is not at full level yet: a held binding goes on holding, and goes back to the output once the leftover is at the bypass (`leftGain`
 * tells its readers). Its readers' views still hold that block; a binding the install carries shares its state with its new reader.
 * Allocates nothing.
 */
export const settleRebypassed = (kept: RunningSwitch, made: RunningSwitch): void => {
  const links = kept.holders
  const next = phaseNext(made)
  // Running at full level, its paired outputs are what it makes, whatever it would leave: nothing changes for their readers.
  if (next === PHASE_UNKNOWN || next === PHASE_FULL) return
  const phase = pairedPhase(made, true, next, NEXT_BLOCK)
  const curve = made.spec.curve
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    if (!link.paired) continue
    const at = link.stage === null ? 0 : link.stage.context.frames - 1
    settle(link.holder, link.k, phase, CONTINUE, at, null, 0, curve)
  }
}

/**
 * `settleRebypassed` for a kept module use (`kept`, the running switch; `made`, the new one sharing its state): each running reader's
 * binding read across its boundary settled by what the boundary is from the next block, the chain of uses it crosses read with `made`
 * in `kept`'s place (`chainPhase`). The use's switch is a node's: the same rule. Allocates nothing.
 */
export const settleRescoped = (kept: RunningSwitch, made: RunningSwitch): void => {
  const next = phaseNext(made)
  if (next === PHASE_UNKNOWN || next === PHASE_FULL) return
  const links = kept.holders
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    const scopes = link.scopes
    if (scopes === undefined || scopes === null) continue
    const phase = chainPhaseWith(link, scopes, kept, made)
    if (phase === PHASE_UNKNOWN) continue
    const at = link.stage === null ? 0 : link.stage.context.frames - 1
    settle(link.holder, link.k, phase, CONTINUE, at, null, 0, made.spec.curve)
  }
}

/** `chainPhase` with `made` read in place of `kept` (an install that changes a kept use's `whenInactive`). */
const chainPhaseWith = (link: HoldLink, scopes: readonly RunningSwitch[], kept: RunningSwitch, made: RunningSwitch): number => {
  for (let s = 0; s < scopes.length; s++) {
    const sw = scopes[s] === kept ? made : (scopes[s] as RunningSwitch)
    const now = sw.state[SWITCH_STATE] as number
    if (now >= FRESH) return PHASE_UNKNOWN
    if (now === RUNNING) continue
    return pairedPhase(sw, (link.scopePaired as Uint8Array)[s] === 1, phaseNext(sw), NEXT_BLOCK)
  }
  const source = link.source
  if (source === null) return PHASE_FULL
  return pairedPhase(source, link.paired, phaseNext(source), NEXT_BLOCK)
}

/**
 * The phase it showed in the block it last rendered, which ended at its stage's clock `clock` after `frames` frames: the phase before a
 * change made at that block's end (`markChange`), else its state's. For a reader that runs after the source's whole block, its state
 * moved on already (the `newest` boundary's, `followBoundary`).
 */
export const phaseOfBlock = (sw: RunningSwitch, clock: number, frames: number): number => {
  const state = sw.state
  return (state[CHANGED] as number) > clock - frames ? (state[BEFORE] as number) : phaseNext(sw)
}

/** Its state is about to change at the end of the block that ends at its stage's clock `end`: the phase it had there, kept first. */
const markChange = (sw: RunningSwitch, end: number): void => {
  const state = sw.state
  if (state[CHANGED] === end) return
  state[BEFORE] = phaseNext(sw)
  state[CHANGED] = end
}

/**
 * `markChange` at its stage's clock now (`clock[0]`), read here: where the caller is not inlined (a walk, a stop or a wake by silence,
 * which run now and then) a double handed to a call is a heap number.
 */
const markChangeNow = (sw: RunningSwitch, clock: Float64Array): void => {
  const state = sw.state
  if (state[CHANGED] === clock[0]) return
  state[BEFORE] = phaseNext(sw)
  state[CHANGED] = clock[0] as number
}

/** Its phase for the next block changed: each stage its readers are in settles them at its block's end (`settleStage`). */
export const notify = (sw: RunningSwitch): void => {
  const notified = sw.notified
  for (let s = 0; s < notified.length; s++) (notified[s] as Int32Array)[HOLD_EVENTS] = 1
}

/**
 * Binding `k` of `holder` before its reader's next block (ADR-0008 rule 5), by its source's `phase` for that block and `flavor`
 * (`CONTINUE`, `FIRST`, `SWAPPED`; a new binding is `FIRST` whatever it is given): full, it goes back to its source over one fade on
 * `curve` (its source switch's fade curve) from a value it holds (a blend in flight goes on), at once in a first block; unrun, it holds the stored value, unless it holds already
 * and its source is the one it held (a node an install rebuilt reading off leaves the hold it carried); away, it keeps holding, or it
 * holds what it read at its last frame: its blend's last frame, its source's at `at` (its views still hold its last block), or, for a
 * source whose buffer has moved on since (`given`, a `newest` boundary), `given[index]`; in a first block it holds the stored value: it
 * has read nothing. Allocates nothing.
 */
export const settle = (holder: Holder, k: number, phase: number, flavor: number, at: number, given: Float64Array | null, index: number, curve: Float64Array): void => {
  if (phase === PHASE_UNKNOWN) return
  const first = flavor === FIRST || holder.isNew(k)
  holder.settled(k)
  const mode = holder.mode(k)
  if (phase === PHASE_FULL) {
    if (first) holder.follow(k, null)
    else if (mode === HOLD) holder.follow(k, curve)
    return
  }
  if (first || (phase === PHASE_UNRUN && (flavor === SWAPPED || mode === FOLLOW))) {
    holder.holdStored(k)
    return
  }
  if (mode === HOLD) return
  if (mode === FOLLOW && given !== null) holder.holdAt(k, given, index)
  else holder.holdLast(k, at)
}

/** Its readers read after it in this block (its first read, `phase` full or unrun): each settled now, a first block's as a first. */
const settleReaders = (sw: RunningSwitch, phase: number): void => {
  const links = sw.holders
  const curve = sw.spec.curve
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    // A binding read across a use's boundary takes the phase of the whole chain (`chainPhase`), its source or a use.
    const chained = link.scopes !== undefined && link.scopes !== null
    settle(link.holder, link.k, chained ? linkPhaseNow(link) : linkPhase(link, phase), link.stage !== null && link.stage.fresh ? FIRST : CONTINUE, 0, null, 0, chained ? linkCurve(link) : curve)
  }
}

/**
 * At the end of a reader stage's block (`frames - 1` is `at`), after its switches are read, once a source of its bindings has changed
 * (`HOLD_EVENTS`): each binding settled by its source's phase for the next block. The source has rendered this block and not the next
 * (in this stage, or in the global stage, which runs first), so each binding holds what it read at frame `at`.
 */
export const settleStage = (stage: RunningStage, at: number): void => {
  stage.switchEvents[HOLD_EVENTS] = 0
  const links = stage.holds
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    settle(link.holder, link.k, linkPhaseNow(link), CONTINUE, at, null, 0, linkCurve(link))
  }
}

/** The phase a binding of `link` takes for its source's next block, from the states now (`linkPhase`). */
export const linkPhaseNow = (link: HoldLink): number => {
  const source = link.source
  return linkPhase(link, source === null ? PHASE_FULL : phaseNext(source))
}

/**
 * A voice's stage that starts from silence (its switches marked to be read first, `freshSwitches`): its bindings start as in a first
 * block from their sources' phase now (a source in the global stage, or one of its own left as it is), and those whose source is still
 * to be read are settled by that read. Nothing to do while every binding follows and no source has changed since (the shipped content).
 */
export const restartHolds = (stage: RunningStage): void => {
  const events = stage.switchEvents
  if (events[HOLD_EVENTS] === 0 && events[HOLD_AWAY] === 0) return
  events[HOLD_EVENTS] = 0
  const links = stage.holds
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    settle(link.holder, link.k, linkPhaseNow(link), FIRST, 0, null, 0, linkCurve(link))
  }
}

/**
 * A reader's input that sums several sources, some of them written by nodes with a switch (`RunningSum.alias`): while all but one are
 * left out and that one is added channel by channel, the reader reads it in place, as the patch without the others does, and the sum
 * does not run. Its views are made where the node is built: per source that can be read so (no downmix), one input list per instance;
 * `refreshAlias` swaps them into the reader's `aliasIos` at the block edge where the sources left out change.
 */
export class SumAlias {
  /** The reader reads one source in place now. */
  active = false
  /** The reader (set once it is made), whose count of inputs read in place is `RunningNode.aliased`. */
  node: RunningNode | null = null

  constructor(
    readonly skip: Uint16Array,
    /** The input port the sum is written for. */
    readonly port: number,
    /** The reader's own `NodeIO` per instance for reading in place (`RunningNode.aliasIos`), whose `port` this swaps. */
    readonly ios: readonly NodeIO[],
    /**
     * Per source, per instance (at `source × instances + instance`), the input list of the source's buffer, the views the sum reads it
     * through (no list of its own); null for a source that only a downmix takes.
     */
    readonly lists: ReadonlyArray<readonly Float32Array[] | null>,
  ) {}
}

/** The reader of `alias` reads its one source left in place, or the sum again (`SumAlias`). Allocates nothing. */
export const refreshAlias = (alias: SumAlias): void => {
  const skip = alias.skip
  const count = skip.length - 1
  let source = -1
  if (skip[count] === count - 1) {
    let k = 0
    while (skip[k] === 1) k++
    if (alias.lists[k * alias.ios.length] !== null) source = k
  }
  const ios = alias.ios
  const port = alias.port
  const node = alias.node
  if (source >= 0) {
    const lists = alias.lists
    const first = source * ios.length
    for (let r = 0; r < ios.length; r++) ((ios[r] as NodeIO).inputs as Array<readonly Float32Array[] | null>)[port] = lists[first + r] as readonly Float32Array[]
    if (!alias.active) {
      alias.active = true
      if (node !== null) node.aliased++
    }
    return
  }
  if (!alias.active) return
  // The node's own views of the sum's buffer, put back.
  const live = node === null ? ios : node.ios
  for (let r = 0; r < ios.length; r++) ((ios[r] as NodeIO).inputs as Array<readonly Float32Array[] | null>)[port] = (live[r] as NodeIO).inputs[port] ?? null
  alias.active = false
  if (node !== null) node.aliased--
}

/** Which of a node's outputs `skipSources` takes: those without a bypass pair, those with one, or all. */
const UNPAIRED = 1
const PAIRED = 2
const ALL = UNPAIRED | PAIRED

/**
 * The node's outputs, every frame, to 0: once, at the first block it is skipped (the block its fade ends in keeps the fade's last
 * frames); nothing writes them until it runs again. While its pairs pass, only its unpaired outputs (the paired carry the bypass); its
 * paired outputs once they stop passing (an install that leaves it off). Called while either is to be cleared.
 */
export const clearOutputs = (sw: RunningSwitch): void => {
  const state = sw.state
  const pass = passing(sw)
  // A switch built without its pairs (an install after they stopped passing) clears what they passed with the rest.
  if (state[DIRTY] === 1 || (sw.bypass === null && state[PAIRED_DIRTY] === 1)) {
    const outputs = pass ? sw.unpaired : sw.outputs
    for (let o = 0; o < outputs.length; o++) {
      const views = outputs[o] as readonly Float32Array[]
      for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
    }
    state[DIRTY] = 0
    skipSources(sw, true, pass ? UNPAIRED : ALL)
    if (!pass) state[PAIRED_DIRTY] = 0
    return
  }
  if (pass || state[PAIRED_DIRTY] !== 1) return
  clearPairs(sw.bypass as RunningBypass)
  state[PAIRED_DIRTY] = 0
  skipSources(sw, true, PAIRED)
}

/** An off node has outputs to clear (`clearOutputs`): what it wrote, or what its pairs passed before they stopped. */
export const toClear = (sw: RunningSwitch): boolean => sw.state[DIRTY] === 1 || sw.state[PAIRED_DIRTY] === 1

/**
 * Its readers' sums leave its outputs out (`left`: it is off and they are cleared) or read them again (it runs again, or its pairs pass):
 * each sum's flag for it and its count of sources left out, and the reading in place that follows; of the outputs `which` names, the
 * unpaired or the paired ones or all. Allocates nothing.
 */
export const skipSources = (sw: RunningSwitch, left: boolean, which = ALL): void => {
  const sums = sw.sums
  const index = sw.sumIndex
  const paired = sw.sumPaired
  const flag = left ? 1 : 0
  for (let s = 0; s < sums.length; s++) {
    if ((which & (paired[s] === 1 ? PAIRED : UNPAIRED)) === 0) continue
    const skip = sums[s] as Uint16Array
    const k = index[s] as number
    if (skip[k] === flag) continue
    skip[k] = flag
    const count = skip.length - 1
    skip[count] = (skip[count] as number) + (left ? 1 : -1)
    const alias = sw.sumAliases[s]
    if (alias !== null && alias !== undefined) refreshAlias(alias)
  }
}

/** Back to its just-created state before it runs again (rule 6), its tables ramping from their sources' frame 0 as a new node's do. */
const wakeReset = (node: RunningNode, clock: Float64Array): void => {
  resetRuns(node, clock)
  const tables = node.tables
  for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).fresh = true
}

/**
 * Every instance back to its just-created state (ADR-0005 `reset`), at its stage's clock (`clock[0]`): it holds nothing from now, until
 * an audio input of it is not silent in a block it runs (`EMPTY`).
 */
const resetRuns = (node: RunningNode, clock: Float64Array): void => {
  const runs = node.runs
  for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).reset()
  const sw = node.switch
  if (sw !== null) sw.state[EMPTY] = clock[0] as number
}

/**
 * A node's instances were reset where no wake did it (a stolen voice's stage, `resetStage`): it holds nothing from its stage's clock
 * (`clock[0]`) on (`EMPTY`). Allocates nothing.
 */
export const emptied = (sw: RunningSwitch, clock: Float64Array): void => {
  sw.state[EMPTY] = clock[0] as number
}

/**
 * Its switch comes on at its stage's clock (`clock[0]`), off since `STOPPED`, or (`longAgo`) from before this first block: reset first when
 * rule 6 asks, a node that declares a tail off for longer than it, or one declaring `wake: 'reset'`. While something else keeps it from
 * its turn (`HALT`: a use around it, dormancy, a plan that does not hear it) it does not run yet, and the absence is judged once, when the
 * last reason goes (`resumeSwitch`). The clock, not the absence, is passed: a double passed to a call that is not inlined is boxed (the
 * gotchas' `Infinity` case).
 */
const wake = (node: RunningNode, sw: RunningSwitch, clock: Float64Array, longAgo: boolean): void => {
  const state = sw.state
  const tail = state[TAIL] as number
  if (state[HALT] === 0 && state[RAN] === 1 && (sw.wakeReset || (tail > 0 && (longAgo || (clock[0] as number) - (state[STOPPED] as number) > tail)))) wakeReset(node, clock)
  state[RAN] = 1
  state[DIRTY] = 1
  if (sw.bypass !== null) state[PAIRED_DIRTY] = 1
  state[UNRUN] = 0
  state[SINCE] = clock[0] as number
  // It was frozen while it was off, not ringing out: a silent count starts again where its inputs are next all silent.
  state[QUIET] = -1
}

/** The leftover at its plan's choice at once (a first block, or a fade starting from rest, where nothing of it is heard). */
const settleLeft = (sw: RunningSwitch): void => {
  sw.state[LEFT] = sw.spec.bypass && sw.bypass !== null ? sw.spec.total : 0
  sw.state[LEFT_SPEED] = 0
  sw.state[LEFT_AT] = Number.NEGATIVE_INFINITY
}

/**
 * The order of the two fades of a node that fades its inputs too, for a fade that starts now (`ORDER`): the outputs' fade on the level's
 * top while its pairs pass (bypass: its outputs crossfade while its input runs, its inputs fade unheard), else its inputs' (off).
 */
const orderOf = (sw: RunningSwitch): number => (sw.span > sw.total && passing(sw) ? 1 : 0)

/** Where the outputs' fade starts on the level, and where the inputs' does, by the fade's order (`ORDER`). */
const outputsFrom = (sw: RunningSwitch): number => (sw.state[ORDER] === 1 ? sw.span - sw.total : 0)
const inputsFrom = (sw: RunningSwitch): number => (sw.state[ORDER] === 1 ? 0 : sw.span - sw.total)

/**
 * The leftover's gain for a block of `frames` that ends at its stage's clock `end`, while it is read (`offBlock`, `fadeOutputs`): 1 at the
 * bypass, 0 at silence, or, moving between them after an install, -1 with each frame's in `LEFTS`: the fade's curve of the level, which
 * moves a frame per frame toward the plan's choice. From rest it starts at full speed; one reversed in flight (a second install) turns its
 * speed round over a sixteenth of a fade (`SwitchSpec.turn`), as the switch's fade does (`track`), so the gain has no corner there either.
 * Moves the level on. Where it reaches the bypass, its paired outputs run at full level from the next block (`LEFT_AT`, `pairedPhase`),
 * and its readers' stages settle their bindings by that (`notify`), as at the end of a fade on.
 */
const leftGain = (sw: RunningSwitch, frames: number, end: number): number => {
  const state = sw.state
  const total = sw.spec.total
  const target = sw.spec.bypass && sw.bypass !== null ? total : 0
  let level = state[LEFT] as number
  let speed = state[LEFT_SPEED] as number
  if (level === target && speed === 0) return level > 0 ? 1 : 0
  const dir = target > 0 ? 1 : -1
  // From rest at an end, at full speed: the gain is flat there.
  if (speed === 0 && (level === 0 || level === total)) speed = dir
  const turn = sw.spec.turn
  const curve = sw.spec.curve
  for (let i = 0; i < frames; i++) {
    if (speed !== dir) {
      speed += dir * turn
      if (speed * dir > 1) speed = dir
    }
    level += speed
    if (level <= 0) {
      level = 0
      if (speed < 0) speed = 0
    } else if (level >= total) {
      level = total
      if (speed > 0) speed = 0
    }
    if (level <= 0) LEFTS[i] = 0
    else if (level >= total) LEFTS[i] = 1
    else {
      const j = level | 0
      const at = curve[j] as number
      LEFTS[i] = at + ((curve[j + 1] as number) - at) * (level - j)
    }
  }
  state[LEFT] = level
  state[LEFT_SPEED] = speed
  if (target > 0 && level === total) {
    state[LEFT_AT] = end
    notify(sw)
  }
  return -1
}

/**
 * An off node's block (the top of `runStage`'s loop), for a node with pairs, its pairs' inputs summed by now when `pairsRead`: while its
 * pairs pass, each paired output is the leftover (the pair's input, at the leftover's gain), from frame 0 in a first block, a sum leaving
 * it out reading it again; otherwise its lines fed, if any. Its unpaired outputs are cleared once (`clearOutputs`). Allocates nothing.
 */
export const offBlock = (stage: RunningStage, sw: RunningSwitch, frames: number): void => {
  const bypass = sw.bypass as RunningBypass
  const clock = stage.clock[0] as number
  if (!passing(sw)) {
    if (bypass.latent) feedLines(bypass, frames, clock)
    return
  }
  const state = sw.state
  if (state[PAIRED_DIRTY] !== 1) {
    skipSources(sw, false, PAIRED)
    state[PAIRED_DIRTY] = 1
  }
  state[PASSED] = 1
  passPairs(bypass, frames, clock, leftGain(sw, frames, clock + frames), LEFTS)
}

/** An off node's pairs' inputs are read in its block (`offBlock`): they pass, or feed a line. */
export const pairsRead = (sw: RunningSwitch): boolean => sw.bypass !== null && (sw.bypass.latent || passing(sw))

/**
 * The switch read as in a first block (decision 2), as the stage's order reaches the node: on, it runs from frame 0 at full level (woken
 * from what it held before, as from long ago); off, it is skipped from frame 0, its outputs silent (it has not run since its voice
 * started). No fade either way. Its readers, which read after it in this block, are settled now by that phase (`settle`).
 */
export const firstRead = (stage: RunningStage, node: RunningNode, sw: RunningSwitch): void => {
  const state = sw.state
  const was = (state[SWITCH_STATE] as number) - FRESH
  state[SWITCH_STATE] = was
  // Its first block since it was built: it holds nothing from here on, until it is fed (`EMPTY`).
  if (state[EMPTY] === EMPTY_BUILT) state[EMPTY] = stage.clock[0] as number
  let on = readSwitch(node, sw, 0, true)
  if (on < 0) on = (sw.values[sw.param] as number) > 0.5 ? 1 : 0
  settleLeft(sw)
  if (on === 1) {
    if (was !== RUNNING) wake(node, sw, stage.clock, true)
    else {
      state[RAN] = 1
      state[DIRTY] = 1
      if (sw.bypass !== null) state[PAIRED_DIRTY] = 1
      state[UNRUN] = 0
      state[SINCE] = stage.clock[0] as number
    }
    state[SWITCH_STATE] = RUNNING
    state[SWITCH_LEVEL] = sw.span
    skipSources(sw, false)
    settleReaders(sw, PHASE_FULL)
    return
  }
  state[SWITCH_STATE] = OFF
  state[SWITCH_LEVEL] = 0
  // Its outputs are cleared as the block skips it, if it wrote any (and its readers' sums leave them out from then on); clean, they
  // leave them out at once. Whatever it holds is from before this first block: a wake later counts it as long ago.
  state[STOPPED] = Number.NEGATIVE_INFINITY
  // Bypassed, its paired outputs pass from frame 0 (`offBlock`), running for its readers; the rest are silent.
  const pass = passing(sw)
  if (pass) skipSources(sw, false, PAIRED)
  if (state[DIRTY] !== 1) skipSources(sw, true, pass || state[PAIRED_DIRTY] === 1 ? UNPAIRED : ALL)
  state[ORDER] = orderOf(sw)
  state[UNRUN] = 1
  // Nothing of it has passed since this first block: its pairs, if they pass, from this block on (`offBlock`).
  state[PASSED] = 0
  sw.events[RESTLESS] = 1
  // What runs from the stage's second block on is worked out at its first block's end (`dormancy.ts`).
  sw.events[WALK] = 1
  settleReaders(sw, PHASE_UNRUN)
}

/**
 * The fade's level at each frame of a block of `frames` (`LEVELS`), from the switch's level and speed, toward `dir` (ADR-0008 rule 4): a
 * frame of the fade per frame; where a reversal left it going the other way, its speed turns round over `turn` per frame (the level
 * slows, stops and comes back, so the gain has no corner there); held at an end (0, `span`), where the gain is flat, its speed stopped
 * there. Then the level and the speed after the block and the lowest level in it (`TRACK`). Reads the switch's state and writes none of
 * it, so the inputs' fade and the outputs' fade read the same levels for the block. Allocates nothing.
 */
const track = (sw: RunningSwitch, dir: number, frames: number): void => {
  const state = sw.state
  const span = sw.span
  const turn = sw.spec.turn
  let level = state[SWITCH_LEVEL] as number
  let speed = state[SPEED] as number
  let lowest = span
  for (let i = 0; i < frames; i++) {
    if (speed !== dir) {
      speed += dir * turn
      if (speed * dir > 1) speed = dir
    }
    level += speed
    if (level <= 0) {
      level = 0
      if (speed < 0) speed = 0
    } else if (level >= span) {
      level = span
      if (speed > 0) speed = 0
    }
    if (level < lowest) lowest = level
    LEVELS[i] = level
  }
  TRACK[TRACK_LEVEL] = level
  TRACK[TRACK_SPEED] = speed
  TRACK[TRACK_LOWEST] = lowest
}

/**
 * The gain at each frame of the block (`GAINS`) of the fade that starts `from` frames up the level (`LEVELS`, from `track`): `curve`'s,
 * 0 at or below its start, 1 from one fade above it, the line between two of its frames for a level a turn left between them.
 */
const gainsAt = (curve: Float64Array, from: number, frames: number): void => {
  const total = curve.length - 1
  for (let i = 0; i < frames; i++) {
    const x = (LEVELS[i] as number) - from
    if (x <= 0) GAINS[i] = 0
    else if (x >= total) GAINS[i] = 1
    else {
      const j = x | 0
      const at = curve[j] as number
      GAINS[i] = at + ((curve[j + 1] as number) - at) * (x - j)
    }
  }
}

/**
 * Before a fading node that keeps its input in its state runs its block of `frames`: its audio inputs into their scratch views through
 * their fade, the second of the two on the level (`span` less one fade up to `span`), which its outputs' fade (`fadeOutputs`, the first)
 * then moves on. Returns the views the node runs with.
 */
export const fadeInputs = (sw: RunningSwitch, inputs: SwitchInputs, frames: number): readonly NodeIO[] => {
  const dir = sw.state[SWITCH_STATE] === ENTERING ? 1 : -1
  track(sw, dir, frames)
  gainsAt(sw.spec.curve, inputsFrom(sw), frames)
  const sources = inputs.sources
  const targets = inputs.targets
  for (let k = 0; k < sources.length; k++) {
    const source = sources[k] as Float32Array
    const target = targets[k] as Float32Array
    for (let i = 0; i < frames; i++) {
      const gain = GAINS[i] as number
      target[i] = gain > 0 ? (source[i] as number) * gain : 0
    }
  }
  return inputs.ios
}

/**
 * After a fading node has run its block of `frames`: its outputs through their fade (the level's first fade: the gain is the fade's curve
 * of the level up to one fade, a raised cosine), the level moving a frame per frame (`track`), and the fade ended where the level reaches
 * the end it goes to: down, the node stops (its outputs cleared at its next block, its tail worked out from its values); up, it runs at
 * full level from the next block, and its readers' stages settle their bindings by that (`notify`).
 */
export const fadeOutputs = (stage: RunningStage, node: RunningNode, sw: RunningSwitch, frames: number): void => {
  const state = sw.state
  const total = sw.total
  const dir = state[SWITCH_STATE] === ENTERING ? 1 : -1
  track(sw, dir, frames)
  const from = outputsFrom(sw)
  const pass = passing(sw)
  // Below full output somewhere in the block; otherwise (the inputs fading, the outputs not yet or no more) nothing to scale.
  const below = (TRACK[TRACK_LOWEST] as number) < from + total
  if (below || pass) gainsAt(sw.spec.curve, from, frames)
  if (below) {
    // Its outputs fade to silence; with its pairs passing, the paired ones to the leftover (`mixPairs`) and only the rest to silence.
    const outputs = pass ? sw.unpaired : sw.outputs
    for (let o = 0; o < outputs.length; o++) {
      const views = outputs[o] as readonly Float32Array[]
      for (let c = 0; c < views.length; c++) {
        const output = views[c] as Float32Array
        for (let i = 0; i < frames; i++) output[i] = (output[i] as number) * (GAINS[i] as number)
      }
    }
  }
  const bypass = sw.bypass
  if (pass) {
    state[PAIRED_DIRTY] = 1
    mixPairs(bypass as RunningBypass, frames, stage.clock[0] as number, GAINS, leftGain(sw, frames, (stage.clock[0] as number) + frames), LEFTS)
  } else if (bypass !== null && bypass.latent) feedLines(bypass, frames, stage.clock[0] as number)
  if (commitFade(sw, (stage.clock[0] as number) + frames)) sw.stopTail(node)
}

/**
 * The fade's level and speed after a block (`TRACK`, from `track` or a use's `scopeGains`) put into the switch's state, for a block that
 * ends at its stage's clock `end`: down, it stops (true: the caller works its tail out; its outputs are cleared at its next block); up,
 * it runs at full level from the next block, and its readers' stages settle their bindings by that (`notify`). The same for a node's
 * switch (`fadeOutputs`) and a use's (`scopeCommit`). Allocates nothing.
 */
const commitFade = (sw: RunningSwitch, end: number): boolean => {
  const state = sw.state
  const now = state[SWITCH_STATE] as number
  const level = TRACK[TRACK_LEVEL] as number
  state[SPEED] = TRACK[TRACK_SPEED] as number
  if (now === LEAVING && level <= 0) {
    markChange(sw, end)
    state[SWITCH_LEVEL] = 0
    state[SWITCH_STATE] = OFF
    state[STOPPED] = end
    sw.events[WALK] = 1
    return true
  }
  if (now === ENTERING && level >= sw.span) {
    markChange(sw, end)
    state[SWITCH_STATE] = RUNNING
    sw.events[WALK] = 1
    notify(sw)
  }
  state[SWITCH_LEVEL] = level
  return false
}

/**
 * At a block's end, after a block of `frames` (decision 2): the switches of the stage read at its last frame (every one after a set or a
 * curve reached one, else only the bound ones), a change started for the next block. Off: a running node begins leaving (its readers'
 * stages are told, and settle their bindings at their block's end, `notify`), a node fading on fades down from where it is. On: a node
 * that is off wakes (rule 6) and fades on from silence, one fading off fades up from where it is. Then whether every switch is at rest
 * again.
 */
export const scanSwitches = (stage: RunningStage, frames: number): void => {
  const events = stage.switchEvents
  const switches = (events[EVENTS] as number) > 0 ? stage.switches : stage.boundSwitchNodes
  const everyOne = (events[EVENTS] as number) > 0
  events[EVENTS] = 0
  const at = frames - 1
  const end = stage.clock[0] as number
  let restless = stage.boundSwitchNodes.length > 0
  for (let n = 0; n < switches.length; n++) {
    const node = switches[n] as RunningNode
    const sw = node.switch as RunningSwitch
    const state = sw.state
    const now = state[SWITCH_STATE] as number
    if (now >= FRESH) {
      restless = true
      continue
    }
    const on = readSwitch(node, sw, at, false)
    if (on === 0) {
      if (now === RUNNING) {
        markChange(sw, end)
        state[SWITCH_STATE] = LEAVING
        // From rest at full speed: the gain is flat at an end of the fade.
        state[SPEED] = -1
        // The leftover it fades to is its plan's now, and the order of its two fades follows (`ORDER`).
        settleLeft(sw)
        state[ORDER] = orderOf(sw)
        // What reads it, or what it feeds, may change with it (`dormancy.ts`).
        events[WALK] = 1
        notify(sw)
      } else if (now === ENTERING) {
        markChange(sw, end)
        state[SWITCH_STATE] = LEAVING
      }
    } else if (on === 1) {
      if (now === OFF) {
        markChange(sw, end)
        wake(node, sw, stage.clock, false)
        skipSources(sw, false)
        state[SWITCH_STATE] = ENTERING
        state[SWITCH_LEVEL] = 0
        state[SPEED] = 1
        state[ORDER] = orderOf(sw)
        events[WALK] = 1
      } else if (now === LEAVING) {
        markChange(sw, end)
        state[SWITCH_STATE] = ENTERING
      }
    }
    // Inside a use that is off, or not heard by its plan: nothing of it is heard, so a fade its switch begins ends where it goes, now (it
    // has not run: when it last ran stands). A node that is only dormant is woken for the fade by the walk at this block's end
    // (`dormancy.ts`: a fading node runs, so what reads it again within the fade reads what the render without walks does).
    if (state[SWITCH_STATE] !== now && ((state[HALT] as number) & HALT_SHUT) !== 0) endFade(node, sw, stage.clock, false)
    if (state[SWITCH_STATE] !== RUNNING || on !== 1 || node.curves[sw.param] !== null) restless = true
  }
  // Read every switch (after a set or a curve): whether one is away from rest, which a voice's restart then reads (`freshSwitches`).
  if (everyOne) events[RESTLESS] = restless ? 1 : 0
}

/**
 * Every switch of the stage is read as in a first block at its next block (a voice starting from silence, a reset). A stage whose every
 * switch is at rest (running, unbound, on, no curve: `RESTLESS` 0) has nothing to read. A switch with no binding and no curve that is
 * already what that read would make it is left as it is, so its first block is the check at the top of the loop and nothing else: off
 * since its last first block with its value off (`UNRUN`: its outputs are clean and left out of its readers' sums, and its readers
 * start from the stored value, `restartHolds`; what it holds counts as from long ago when it wakes), or running at full level with its
 * value on.
 */
export const freshSwitches = (stage: RunningStage, reset: boolean): void => {
  if (stage.switchEvents[RESTLESS] === 0) return
  const switches = stage.switches
  for (let n = 0; n < switches.length; n++) {
    const node = switches[n] as RunningNode
    const sw = node.switch as RunningSwitch
    const state = sw.state
    const now = state[SWITCH_STATE] as number
    if (reset) state[RAN] = 0
    if (now >= FRESH) continue
    if (sw.sources.length === 0 && node.curves[sw.param] === null) {
      const on = (sw.values[sw.param] as number) > 0.5
      if (!on && now === OFF && state[UNRUN] === 1) {
        state[STOPPED] = Number.NEGATIVE_INFINITY
        // As a first read leaves it: nothing has passed in this note yet, and a leftover at its plan's choice is there from frame 0.
        state[PASSED] = 0
        state[LEFT_AT] = Number.NEGATIVE_INFINITY
        // From silence the leftover is its plan's from frame 0, as a first read leaves it (its paired outputs, if they pass, run).
        if (sw.bypass !== null && (state[LEFT] as number) !== (sw.spec.bypass ? sw.spec.total : 0)) state[SWITCH_STATE] = now + FRESH
        continue
      }
      if (on && now === RUNNING) {
        state[RAN] = 1
        continue
      }
    }
    state[SWITCH_STATE] = now + FRESH
  }
}

/**
 * A voice→shared `newest` boundary whose voice output a node with a switch writes (ADR-0008 rule 5 across the boundary): the shared
 * readers' bindings of the boundary's target (`links`, sourceless: their source is that node in whichever voice is newest), and what
 * they were last settled by: the newest voice's slot and its count of starts from silence (`Voice.starts`), and its node's phase.
 */
export interface BoundaryHold {
  /** The boundary's place among the plan's `newest` boundaries (`Instrument`'s targets). */
  readonly boundary: number
  /** The voice node writing its source, by its index in the voice stage. */
  readonly node: number
  readonly links: HoldLink[]
  /** The voice output is a paired output of the node: running while the node is bypassed (`linkPhase`). */
  readonly paired: boolean
  /**
   * The uses whose boundary the voice output is (ADR-0008 rule 15), by their index in the voice stage's scopes, outermost first, and
   * whether each one's port is paired: the readers hold by the outermost one that is not plainly running, else by the node.
   */
  readonly scopes: Int32Array
  readonly scopePaired: Uint8Array
  slot: number
  starts: number
  phase: number
}

/** A boundary's hold, settled by nothing yet. */
export const boundaryHold = (boundary: number, node: number, paired = false, scopes: Int32Array = NO_SCOPE_CHAIN, scopePaired: Uint8Array = NO_SCOPE_PAIRED): BoundaryHold => ({ boundary, node, links: [], paired, scopes, scopePaired, slot: -1, starts: -1, phase: PHASE_UNKNOWN })
const NO_SCOPE_CHAIN = new Int32Array(0)
const NO_SCOPE_PAIRED = new Uint8Array(0)

/**
 * Before the shared stage runs its block of `frames`, after the voices have rendered theirs: a boundary's readers' bindings settled by
 * the newest voice's node (`stage`, that voice's lane 0, in `slot`, started from silence `starts` times) and its phase in the block it
 * has just rendered, as every binding is settled before its reader's block (`settle`). What a following binding read last is the target's
 * last frame in the shared stage's last block (`last[index]`: the voices have written this block's since). Another voice than last time,
 * or one started again from silence, is another source (`SWAPPED`: off since it started, the stored value whatever was held); a mono
 * restart is the same one. Nothing changed, nothing to do. Allocates nothing.
 */
export const followBoundary = (hold: BoundaryHold, stage: RunningStage, frames: number, slot: number, starts: number, last: Float64Array): void => {
  const node = (stage.nodes[hold.node] as RunningNode).switch
  const clock = stage.clock[0] as number
  // The outermost use around the output that was not plainly running in that block decides (rule 15); else the node, if it has a switch.
  let sw: RunningSwitch | null = null
  let phase = PHASE_FULL
  const chain = hold.scopes
  const scopes = stage.scopes
  if (chain.length > 0 && scopes !== null) {
    for (let k = 0; k < chain.length; k++) {
      const use = scopes.switches[chain[k] as number] as RunningSwitch
      const was = phaseOfBlock(use, clock, frames)
      if (was === PHASE_FULL) continue
      sw = use
      phase = pairedPhase(use, hold.scopePaired[k] === 1, was, clock - frames)
      break
    }
  }
  if (sw === null && node !== null) {
    sw = node
    phase = pairedPhase(node, hold.paired, phaseOfBlock(node, clock, frames), clock - frames)
  }
  if (sw === null) {
    if (chain.length === 0 || scopes === null) return
    sw = scopes.switches[chain[0] as number] as RunningSwitch
  }
  const swapped = slot !== hold.slot || starts !== hold.starts
  if (!swapped && phase === hold.phase) return
  hold.slot = slot
  hold.starts = starts
  hold.phase = phase
  const links = hold.links
  const flavor = swapped ? SWAPPED : CONTINUE
  const curve = sw.spec.curve
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    settle(link.holder, link.k, phase, flavor, 0, last, hold.boundary, curve)
  }
}

/** A bound switch's stored value, as `to` takes it from the same node's switch in the first voice (`Automation.joinStage`). */
export const copySwitchStored = (to: RunningSwitch, from: RunningSwitch): void => setSwitchStored(to, from.state, STORED_VALUE)

/** A bound switch's stored value (for the tests). */
export const switchStored = (node: RunningNode): number => (node.switch === null ? Number.NaN : (node.switch.state[STORED_VALUE] as number))

/** A bound switch's stored value is `values[index]` (a set, or an install that stores another): what it reads while its bindings hold it. */
export const setSwitchStored = (sw: RunningSwitch, values: Float64Array, index: number): void => {
  sw.state[STORED_VALUE] = values[index] as number
}

/**
 * At an install, a kept node whose fade's span changed (`from`: the running switch's; its audio inputs wired where none were, or none
 * where some were, so it fades them too or no longer does): its level, shared with the running node, mapped onto the new span with no
 * step in what it outputs. At full level it is at the new full level. Below it, the level is kept (at most the new span), and its speed
 * with it: the outputs' gain is the same curve of the level up to one fade on either span (`curve`, by `total`, which a span does not
 * change), and the inputs the new span starts fading were unwired until the install (silence), so they may start from 0; ones it stops
 * fading are unwired now. Allocates nothing.
 */
export const respanSwitch = (sw: RunningSwitch, from: number): void => {
  const state = sw.state
  const to = sw.span
  if (from === to) return
  const level = state[SWITCH_LEVEL] as number
  if (state[ORDER] !== 1 || level >= from) {
    state[SWITCH_LEVEL] = level >= from ? to : Math.min(level, to)
    return
  }
  // A fade into or out of bypass (`ORDER` 1) has the outputs' fade on the level's top: its gain is kept, the outputs' fade put on the
  // new span's top (the inputs' fade below it, if any, at full: they were unwired, or are no longer).
  const total = sw.total
  const outputs = Math.min(total, Math.max(0, level - (from - total)))
  state[SWITCH_LEVEL] = outputs + (to - total)
}

/**
 * After an install (ADR-0010 rule 3): a full read of the stage's switches at its first block's end, and a restart reads them; and what runs
 * from its second block on is worked out at that first block's end (`dormancy.ts`: in the first block every part that is not switched off
 * runs).
 */
export const recountSwitches = (stage: RunningStage): void => {
  stage.switchEvents[EVENTS] = 1
  stage.switchEvents[RESTLESS] = 1
  stage.switchEvents[WALK] = 1
}

/**
 * Its output is left out of its readers' sums now (`skipSources`): it is off and the output cleared; a paired one (`paired`) also
 * not passing the bypass.
 */
export const leftOut = (sw: RunningSwitch, paired = false): boolean => {
  const state = sw.state
  if ((state[SWITCH_STATE] as number) % FRESH !== OFF || state[DIRTY] === 1) return false
  return !paired || (!passing(sw) && state[PAIRED_DIRTY] !== 1)
}

/**
 * The node is off now, and stays off by its values (ADR-0010 rule 3, I4b "Installs and switches": a changed node that is inactive
 * does not duck): its switch has no binding, its value is off, and it is off or still to be read (a voice not started). A bypassed one
 * is off too: what it passes is told apart by the plans (`matchPlans`).
 */
export const switchedOff = (node: RunningNode): boolean => {
  const sw = node.switch
  if (sw === null || sw.sources.length > 0 || (sw.values[sw.param] as number) > 0.5) return false
  const now = sw.state[SWITCH_STATE] as number
  return now === OFF || now >= FRESH
}

/** The switch's state, its first-block mark left out: `RUNNING` for a node without one (for the tests). */
export const switchState = (node: RunningNode): number => {
  const sw = node.switch
  return sw === null ? RUNNING : (sw.state[SWITCH_STATE] as number) % FRESH
}

/*
 * A module use's switch (ADR-0008 rules 12 to 18, I4b decisions 3 and 4; `scope.ts`): a `RunningSwitch` like a node's, of a stand-in node
 * with no instances, whose heard fade is at the use's boundary points (decision 3); a use with nodes inside that keep their input in their
 * state takes two fades, as such a node does (rule 4), the second those nodes' audio inputs', unheard.
 */

/** `scopeGains`' results, at its `at`: the fade's level and speed after the block, and the leftover's gain (−1: per frame). */
export const SCOPE_LEVEL = 0
export const SCOPE_SPEED = 1
export const SCOPE_LEFT = 2
/** 1 where its pairs passed at the block's start (`passing`, read before the leftover moved on): the block's boundary passes them. */
export const SCOPE_PASS = 3
export const SCOPE_SLOTS = 4

/**
 * A use's fade for a block of `frames` ending at its stage's clock `end`, worked out once a block (ADR-0008 rule 4, on the same curve and
 * with the same turn as a node's): while it fades, the gain at each frame into `gains` and the level and speed after the block into `out`;
 * while its pairs pass, the leftover's gain into `out` (−1, with each frame's in `lefts`), its level moved on as an off node's is
 * (`leftGain`). Writes no state of the switch's fade: `scopeCommit` moves it. Allocates nothing.
 */
export const scopeGains = (sw: RunningSwitch, frames: number, end: number, gains: Float64Array, inGains: Float64Array, lefts: Float64Array, out: Float64Array, at: number): void => {
  const state = sw.state
  const now = state[SWITCH_STATE] as number
  if (now === ENTERING || now === LEAVING) {
    // `track`'s walk, written out here: called from here it boxed its doubles (179 bytes a block in the probe's `scene/switch-use`).
    const dir = now === ENTERING ? 1 : -1
    const span = sw.spec.span
    const turn = sw.spec.turn
    let level = state[SWITCH_LEVEL] as number
    let speed = state[SPEED] as number
    for (let i = 0; i < frames; i++) {
      if (speed !== dir) {
        speed += dir * turn
        if (speed * dir > 1) speed = dir
      }
      level += speed
      if (level <= 0) {
        level = 0
        if (speed < 0) speed = 0
      } else if (level >= span) {
        level = span
        if (speed > 0) speed = 0
      }
      LEVELS[i] = level
    }
    TRACK[TRACK_LEVEL] = level
    TRACK[TRACK_SPEED] = speed
    // The boundary's fade where the outputs' is on the level, and, for a use whose inner nodes fade their inputs, theirs (rule 4's order).
    gainsAt(sw.spec.curve, outputsFrom(sw), frames)
    for (let i = 0; i < frames; i++) gains[i] = GAINS[i] as number
    if (sw.span > sw.total) {
      gainsAt(sw.spec.curve, inputsFrom(sw), frames)
      for (let i = 0; i < frames; i++) inGains[i] = GAINS[i] as number
    }
    out[at + SCOPE_LEVEL] = TRACK[TRACK_LEVEL] as number
    out[at + SCOPE_SPEED] = TRACK[TRACK_SPEED] as number
  }
  // Whether it passes is read before the leftover moves on, as a node's fade reads it (`fadeOutputs`, `offBlock`): a leftover that reaches
  // silence in this block passes until it does.
  if (!passing(sw)) {
    out[at + SCOPE_LEFT] = 0
    out[at + SCOPE_PASS] = 0
    return
  }
  out[at + SCOPE_PASS] = 1
  const left = leftGain(sw, frames, end)
  out[at + SCOPE_LEFT] = left
  if (left < 0) for (let i = 0; i < frames; i++) lefts[i] = LEFTS[i] as number
}

/**
 * A use's fade moved on after its block (`out` from `scopeGains`), as a node's is after its outputs' fade (`fadeOutputs`): down, it stops
 * (its stage then skips everything inside it); up, it runs at full level from the next block and its readers' stages settle their
 * bindings by that. Allocates nothing.
 */
export const scopeCommit = (sw: RunningSwitch, out: Float64Array, at: number, end: number): void => {
  const now = sw.state[SWITCH_STATE] as number
  if (now !== ENTERING && now !== LEAVING) return
  TRACK[TRACK_LEVEL] = out[at + SCOPE_LEVEL] as number
  TRACK[TRACK_SPEED] = out[at + SCOPE_SPEED] as number
  // A use declares no tail: what is inside it keeps its own (`haltSwitch`).
  if (commitFade(sw, end)) sw.state[TAIL] = 0
}

/** A use's pairs passed in this block (an off use whose leftover is the bypass): a binding of a paired output has read them (`pairedPhase`). */
export const scopePassed = (sw: RunningSwitch): void => {
  sw.state[PASSED] = 1
}

/** Whether the node's pairs have passed since its last first read (`PASSED`), and the clock its leftover last reached the bypass at (`LEFT_AT`): for the tests. */
export const switchPassed = (node: RunningNode): number => (node.switch === null ? Number.NaN : (node.switch.state[PASSED] as number))
export const switchLeftAt = (node: RunningNode): number => (node.switch === null ? Number.NaN : (node.switch.state[LEFT_AT] as number))

/*
 * A node that does not take its turn (`suspend.ts`): inside a use that is not running (ADR-0008 rule 13), dormant (rule 7), not
 * heard by its plan, stopped by silence (rules 8 and 9). Whatever the reason, the engine records once when the node last ran and judges the absence
 * once, when the last reason goes (rule 6): `haltSwitch` and `resumeSwitch`, the halves of the one stop and the one wake that are in the
 * node's own state, which an install shares with a kept node.
 */

/**
 * A fade of the switch that nothing hears ends where it goes, at its stage's clock (`clock[0]`): off, the node is off as at the end of
 * its fade (its stop recorded there and its tail worked out when it ran to here, `ran`); on, it is at full level. Allocates nothing.
 */
const endFade = (node: RunningNode, sw: RunningSwitch, clock: Float64Array, ran: boolean): void => {
  const state = sw.state
  const now = state[SWITCH_STATE] as number
  if (now === LEAVING) {
    markChange(sw, clock[0] as number)
    state[SWITCH_LEVEL] = 0
    state[SPEED] = 0
    state[SWITCH_STATE] = OFF
    if (ran) {
      state[STOPPED] = clock[0] as number
      sw.stopTail(node)
    }
    sw.events[WALK] = 1
  } else if (now === ENTERING) {
    markChange(sw, clock[0] as number)
    state[SWITCH_LEVEL] = sw.span
    state[SPEED] = 0
    state[SWITCH_STATE] = RUNNING
    sw.events[WALK] = 1
    notify(sw)
  }
}

/**
 * The one stop, in the node's state: it does not take its turn from its stage's clock (`clock[0]`) on, for the reasons `why`
 * (`suspend.ts`'s `REASON_*`, every one that holds now). The first reason to hold ends a fade of its own switch in flight where it goes (nothing of it is heard)
 * and, only if the node ran since it last became free to (`SINCE`), records when it last ran and its tail from the values it holds
 * (rule 6); a reason added to others records nothing, so the absence is counted from the block the node last ran. `longAgo`: no block
 * came before (a use read off in a first block), so what the node holds is from long ago. Allocates nothing.
 */
export const haltSwitch = (node: RunningNode, sw: RunningSwitch, why: number, clock: Float64Array, longAgo: boolean): void => {
  const state = sw.state
  const was = state[HALT] as number
  let halt = was | why
  if (was === 0) {
    const ran = state[SINCE] !== clock[0]
    const own = (state[SWITCH_STATE] as number) % FRESH
    if (ran && own !== OFF) halt |= HALT_CUT
    endFade(node, sw, clock, ran)
    if (ran && (state[SWITCH_STATE] as number) % FRESH === RUNNING) {
      state[STOPPED] = clock[0] as number
      sw.stopTail(node)
    }
  }
  state[HALT] = (why & SHUTTING) !== 0 ? halt | HALT_SHUT : halt & ~HALT_SHUT
  if (longAgo && (state[SWITCH_STATE] as number) % FRESH === RUNNING) {
    state[STOPPED] = Number.NEGATIVE_INFINITY
    sw.stopTail(node)
  }
}

/** The node is kept from its turn (`HALT`): by a use, dormancy or a plan that does not hear it, in this copy or the one an install kept it from. */
export const halted = (sw: RunningSwitch): boolean => sw.state[HALT] !== 0

/**
 * It keeps its input in its state, for the wake after the reasons `halted` (a `HALT`): by its definition (it fades its inputs too), or
 * by a latency it declares, where a stop found it running (`HALT_CUT`: dormancy cut the frames it held). Switched off by its own
 * switch before anything else stopped it, a node with a latency and no tail is its switch's to wake, as its definition says.
 */
const keepsAtWake = (sw: RunningSwitch, halted: number): boolean => (sw.inputs !== null && sw.span > sw.total) || (sw.wakeInputs !== null && (halted & HALT_CUT) !== 0)

/** What `resumeSwitch` returns for a node that runs again after dormancy kept it from its turn (its parameters start from their sources' frame 0, `suspend.ts`); else 0. */
export const RESUMED_DORMANT = 1

/**
 * The one wake, in the node's state: the last reason that kept it from its turn is gone at its stage's clock (`clock[0]`), and the absence
 * is judged once (rule 6). A node that keeps its input in its state with an audio input wired, kept from its turn by dormancy (rule 7, a
 * plan that did not hear it), is reset whatever the absence and takes its inputs in over one fade (rule 4, `wakeGains`): the engine
 * stopped it at once, its input ran on, and what it held would come back displaced in time. One that silence had stopped (rules 8 and 9,
 * `HALT_SILENCE`) is reset too, its tail having passed while it counted, and takes no fade for that: what arrives starts from silence
 * (a dormancy since, not yet followed by a block in which its inputs were found silent, still asks for the fade: `silentStill`). Its
 * switch off when the last reason goes, the reset holds only where the stop found it running (`HALT_CUT`): the fade waits for its switch.
 * A latency line (rule 3: it keeps its input too) was not fed while its node was dormant and starts from silence: what feeds it takes
 * the same fade; and a node that declares a latency and no tail counts, for this wake, as keeping its input (`wakeInputs`: it would
 * replay the frames it froze). Any other node is reset when it declares a tail and did not run for longer than it (a first block counts
 * any absence), or declares `wake: 'reset'`; else it resumes where it froze. A node whose own switch is off stays off: its switch wakes
 * it. Whatever kept it, the time it did not run is no silent count: one starts again where its inputs are next all silent. Returns
 * `RESUMED_DORMANT` (after dormancy or silence: its wired parameters start from their sources' frame 0) or 0.
 *
 * In its stage's first block from silence (`firstBlock`, read from the clock: the start itself, a use read on in that block, an
 * install's adopt before it renders) no wake fade is made, here, the only place one is, and any absence counts as longer than a tail:
 * the node is reset where the rules reset it and takes its input unfaded, as a new voice's does. Allocates nothing.
 */
export const resumeSwitch = (node: RunningNode, sw: RunningSwitch, clock: Float64Array): number => {
  const state = sw.state
  const was = state[HALT] as number
  if (was === 0) return 0
  state[HALT] = 0
  state[QUIET] = -1
  const first = firstBlock(clock)
  // One fade's length, or none in a first block: the only values a wake sets `WAKE` to.
  const fade = first ? 0 : sw.total
  const own = state[SWITCH_STATE] as number
  // Its readers' bindings held while a running reader read it (`heldPhase`): they go back to it over one fade.
  if (state[AWAY] === 1) {
    if (own === RUNNING) markChangeNow(sw, clock)
    state[AWAY] = 0
    if (own === RUNNING) notify(sw)
  }
  const dormant = (was & HALT_DORMANCY) !== 0
  const silenced = (was & HALT_SILENCE) !== 0
  const keeps = keepsAtWake(sw, was)
  const lined = sw.bypass !== null && sw.bypass.latent
  if (own % FRESH === OFF) {
    if (!dormant && !silenced) return 0
    if (keeps && (was & HALT_CUT) !== 0) {
      if (state[RAN] === 1) resetRuns(node, clock)
      if (dormant) state[WAKE] = fade
    } else if (lined && dormant) state[WAKE] = fade
    return 0
  }
  const empties = (dormant || silenced) && keeps
  // A switch still to be read as in a first block is woken by that read; what dormancy cut is reset here.
  if (own >= FRESH) {
    if (empties && state[RAN] === 1) resetRuns(node, clock)
  } else {
    const tail = state[TAIL] as number
    if (state[RAN] === 1 && (empties || sw.wakeReset || (tail > 0 && (first || (clock[0] as number) - (state[STOPPED] as number) > tail)))) {
      wakeReset(node, clock)
    }
    state[RAN] = 1
    state[DIRTY] = 1
    if (sw.bypass !== null) state[PAIRED_DIRTY] = 1
    skipSources(sw, false)
    state[SINCE] = clock[0] as number
  }
  // A wake fade a stop interrupted (a use that went off over it) goes on from where it is; one after dormancy starts. (A node with a
  // latency line keeps its input, by its tail or by `wakeInputs`: its line takes this fade too.)
  if (dormant && keeps) state[WAKE] = fade
  return dormant || silenced ? RESUMED_DORMANT : 0
}

/*
 * Silence in the node's state (ADR-0008 rules 8 and 9, `silence.ts`): what the stop by silence and its wake write beside the one stop
 * and the one wake (`haltSwitch`, `resumeSwitch`), which do the rest.
 */

/**
 * Silence stops the node at its stage's clock (`clock[0]`), before its turn in the block that starts there: which silence (`cause`,
 * `SILENT_STOPPED` or `SILENT_QUIET`); no wake fade is left (its inputs are silent: nothing it would fade); and its readers' bindings,
 * which read after it in this block, hold what they read at the last frame of the block before (frame `last`, a small integer),
 * still in their views (rule 5), before what it wrote is cleared. Then the one stop (`suspend.ts`). Allocates nothing.
 */
export const hushSwitch = (sw: RunningSwitch, cause: number, clock: Float64Array, last: number): void => {
  const state = sw.state
  state[HUSH] = cause
  state[WAKE] = 0
  if (state[AWAY] === 1) return
  markChangeNow(sw, clock)
  state[AWAY] = 1
  const links = sw.holders
  if (links.length === 0) return
  const curve = sw.spec.curve
  for (let h = 0; h < links.length; h++) {
    const link = links[h] as HoldLink
    settle(link.holder, link.k, linkPhase(link, PHASE_AWAY), CONTINUE, last, null, 0, curve)
  }
}

/** Silence no longer keeps the node from its turn (an input of it is not silent, or its stage starts from silence): `HUSH` goes. */
export const unhushSwitch = (sw: RunningSwitch): void => {
  sw.state[HUSH] = 0
}

/**
 * Silence keeps the node from its turn and its inputs were found silent again in this block, with `cause` (`SILENT_STOPPED` or
 * `SILENT_QUIET`): which silence it is follows its inputs block by block (`HUSH`); and whatever dormancy it went through since silence
 * stopped it, what next arrives starts from silence, so its wake takes no fade (`resumeSwitch`). Allocates nothing.
 */
export const silentStill = (sw: RunningSwitch, cause: number): void => {
  const state = sw.state
  state[HUSH] = cause
  const halt = state[HALT] as number
  if ((halt & HALT_DORMANCY) !== 0) state[HALT] = halt & ~HALT_DORMANCY
}

/**
 * A node kept from its turn has had what it wrote cleared (`suspend.ts`'s `skippedTurn`): its outputs read as silence, nothing writes them
 * until it runs or passes again, and its readers' sums leave them out. Allocates nothing.
 */
export const clearedSwitch = (sw: RunningSwitch): void => {
  const state = sw.state
  state[DIRTY] = 0
  state[PAIRED_DIRTY] = 0
  skipSources(sw, true)
}

/**
 * A node kept from its turn by dormancy, its own switch running, read by a reader that runs (`away`: rule 5, its readers' bindings hold its
 * last frame and settle at this block's end) or by none (they follow it, as a reader inside an off use follows what is inside: nothing that
 * runs reads them). Its phase changes at the stage's clock (`clock[0]`), its readers told. Allocates nothing.
 */
export const heldPhase = (sw: RunningSwitch, clock: Float64Array, away: boolean): void => {
  const state = sw.state
  if (state[SWITCH_STATE] !== RUNNING || (state[AWAY] === 1) === away) return
  markChangeNow(sw, clock)
  state[AWAY] = away ? 1 : 0
  notify(sw)
}

/**
 * A block's wake fade gain at each frame (`wakeGains`): shared by every switch, filled just before it is read. Correct only because each
 * node fills it and reads it within its own turn of `runStage`: nothing may keep it across another node's turn.
 */
const WAKES = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * The wake fade's gain at each frame of a block of `frames` (ADR-0008 rule 4), for a node woken from dormancy as it takes its turn: the
 * switch's curve over one fade from the first frame of the block it woke in (frame `i` of the fade at `curve[i + 1]`, full from frame
 * `total − 1` on). One of the gains on its audio inputs (`gainInputs`) and on what feeds its latency lines (`RunningBypass.inGains`).
 * Moves the fade on by the block (`wakeOver` once it has ended). Allocates nothing.
 */
export const wakeGains = (sw: RunningSwitch, frames: number): Float64Array => {
  const state = sw.state
  const total = sw.spec.total
  const curve = sw.spec.curve
  const left = state[WAKE] as number
  const from = total - left
  for (let i = 0; i < frames; i++) WAKES[i] = i < left ? (curve[from + i + 1] as number) : 1
  state[WAKE] = left > frames ? left - frames : 0
  return WAKES
}

/** The wake fade has ended. */
export const wakeOver = (sw: RunningSwitch): boolean => sw.state[WAKE] === 0

/** A fade's gains for the block multiplied into a node's audio inputs, which are in their scratch already (`SwitchInputs.targets`): one of the product's factors. Allocates nothing. */
export const gainInputs = (inputs: SwitchInputs, gains: Float64Array, frames: number): void => {
  const targets = inputs.targets
  for (let k = 0; k < targets.length; k++) {
    const target = targets[k] as Float32Array
    for (let i = 0; i < frames; i++) target[i] = (target[i] as number) * (gains[i] as number)
  }
}

/**
 * Every switch of `nodes` (a stage's nodes with one, and its uses' stand-ins) runs plainly, is kept from its turn by nothing (`HALT`) and
 * has no wake fade in flight or waiting: what a stage at rest looks like (`dormancy.ts`'s `atRest`). Allocates nothing.
 */
export const switchesAtRest = (nodes: readonly RunningNode[]): boolean => {
  for (let k = 0; k < nodes.length; k++) {
    const state = ((nodes[k] as RunningNode).switch as RunningSwitch).state
    if (state[SWITCH_STATE] !== RUNNING || state[HALT] !== 0 || state[WAKE] !== 0) return false
  }
  return true
}

/**
 * Its stage starts from silence (`suspend.ts`'s `startFromSilence`), after the node is settled: no wake fade is left (one in flight
 * when the last block ended, one that waited for the switch), no silent count runs (`QUIET`) and silence keeps it from nothing
 * (`HUSH`), and no dormancy or silence from before the start is left in its state. Allocates nothing.
 */
export const startSwitch = (node: RunningNode, sw: RunningSwitch, why: number, clock: Float64Array): void => {
  const state = sw.state
  const halt = state[HALT] as number
  // Still kept from its turn by another reason (a use that is off: with none left the wake has cleared `HALT`), it carries a dormancy
  // that does not hold now (`why`: the reasons that do): it was dormant, or stopped by silence, at some time since it stopped, or not
  // heard by a plan since replaced. The start consumes that mark: the node is reset now, as the wake resets a node that was dormant in
  // the last block rendered, and the reason left ends later by its own rule, with no wake from dormancy.
  const stale = halt & (HALT_DORMANCY | HALT_SILENCE) & ~why
  if (stale !== 0) {
    if (state[RAN] === 1 && (keepsAtWake(sw, halt) || sw.wakeReset || (state[TAIL] as number) > 0)) wakeReset(node, clock)
    state[HALT] = halt & ~stale
  }
  state[WAKE] = 0
  state[QUIET] = -1
  state[HUSH] = 0
  state[MOVED] = 0
  // The voice ended below −80 dB: nothing is left to ring out, so what fed the node before the start does not count (`EMPTY`).
  state[EMPTY] = clock[0] as number
}

/** A wake fade is in flight, or waits for the node's switch (`WAKE`): what an install reads to go on with it. */
export const waking = (sw: RunningSwitch): boolean => (sw.state[WAKE] as number) > 0

/**
 * A node's audio inputs into their scratch (`SwitchInputs`) as they are, where a fade other than its own switch's is in force on them (a
 * use's, an install's, a wake's): each such fade then multiplies its gain in. Returns the views it runs with. Allocates nothing.
 */
export const copyInputs = (inputs: SwitchInputs, frames: number): readonly NodeIO[] => {
  const sources = inputs.sources
  const targets = inputs.targets
  for (let k = 0; k < sources.length; k++) {
    const source = sources[k] as Float32Array
    const target = targets[k] as Float32Array
    for (let i = 0; i < frames; i++) target[i] = source[i] as number
  }
  return inputs.ios
}

/** The node's own switch is fading, on or off: it runs to its fade's end, whatever else would stop it (dormancy, silence). */
export const fadingNow = (sw: RunningSwitch): boolean => {
  const state = sw.state[SWITCH_STATE] as number
  return state === ENTERING || state === LEAVING
}

/** Which silence keeps the node from its turn (`HUSH`): 0, `SILENT_STOPPED` or `SILENT_QUIET`. */
export const hushOf = (sw: RunningSwitch): number => sw.state[HUSH] as number

/** Whether a reader that runs reads the dormant node, by its switch's mark (for the tests). */
export const switchDormant = (node: RunningNode): boolean => node.switch !== null && node.switch.state[AWAY] === 1
