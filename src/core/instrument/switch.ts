import { type DownmixMatrix, type DspNode, MAX_BLOCK_FRAMES, type NodeIO, type NodeSetup } from '../dsp'
import type { RunningNode, RunningStage } from './executor'
import { type RunningTable, TABLE_TARGET } from './param-table'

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
const TAIL = 5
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
const SLOTS = 13

/**
 * `RunningStage.switchEvents`' slots: sets and curves since the last read; 1 while a switch may be away from rest; 1 once a source of
 * the stage's bindings has changed since it settled them (`settleStage`); and how many of its bindings do not follow (`Holder`).
 */
export const EVENTS = 0
export const RESTLESS = 1
export const HOLD_EVENTS = 2
export const HOLD_AWAY = 3
/** `switchEvents`' length. */
export const SWITCH_EVENTS = 4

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

/** A binding and its source: the switch of the node writing what it reads, or null for a `newest` boundary's (`BoundaryHold`). */
export interface HoldLink {
  readonly holder: Holder
  readonly k: number
  readonly source: RunningSwitch | null
  /** The reader's stage, set once it is made (`StageBuild.finish`): a first read in its first block is the binding's first too. */
  stage: RunningStage | null
}

/**
 * What a switch's tail is worked out from (`stopTail`): its declaration, the setups of the node's instances, and the last values it was
 * worked out at with that tail in frames at slot 0 (a stop with the same values works nothing out again). One per plan node, shared by
 * every copy of it.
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
}

/** What a switch's readers hand it, made by the build once one has any (`RunningSwitch.addHolder`, `addSum`). */
interface SwitchLinks {
  /** The readers' bindings of its outputs, and their stages' `switchEvents`, each once (what `notify` tells). */
  readonly holders: HoldLink[]
  readonly notify: Int32Array[]
  readonly sums: Uint16Array[]
  readonly sumIndex: number[]
  readonly sumAliases: Array<SumAlias | null>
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
  ) {
    this.holds = holds ?? newHolds(sources.length)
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

  /** A new switch's state, into `state` (its slice of its stage's array): running and to be read as in a first block, its fade up, not run yet, its tail at the plan's values. */
  static initState(state: Float64Array, span: number, tail: number, stored: number): Float64Array {
    state[STORED_VALUE] = stored
    state[SWITCH_STATE] = RUNNING + FRESH
    state[SWITCH_LEVEL] = span
    state[STOPPED] = Number.NEGATIVE_INFINITY
    state[TAIL] = tail
    state[BEFORE] = PHASE_FULL
    state[CHANGED] = Number.NEGATIVE_INFINITY
    return state
  }

  private linked(): SwitchLinks {
    return (this.links ??= { holders: [], notify: [], sums: [], sumIndex: [], sumAliases: [] })
  }

  /** A reader's binding holds while this node is not running; its stage's `switchEvents` are told when it changes. Made by the build, never in a block. */
  addHolder(link: HoldLink, readerState: Int32Array): void {
    const links = this.linked()
    links.holders.push(link)
    if (!links.notify.includes(readerState)) links.notify.push(readerState)
  }

  /** A reader's sum (`skip`) leaves this node's output out, source `k`, while it is off (and reads `alias` in place). Made by the build. */
  addSum(skip: Uint16Array, k: number, alias: SumAlias | null): void {
    const links = this.linked()
    links.sums.push(skip)
    links.sumIndex.push(k)
    links.sumAliases.push(alias)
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
   * Its tail, in frames, at its stop (ADR-0005 `tailSeconds`, I4b decision 13), into `state`: from the values it holds. A parameter a wire
   * moves (`node`'s tables) counts at the value it holds when it held still through this block (a binding from a knob or a control: the
   * bound value, not the stored one), and at the value the tail was last worked out at while it moves (an LFO on it): working the tail
   * out boxes its result (a declaration returns a number), so a moving value would allocate at every stop; I4b step 7 keeps the tail
   * current while it moves.
   * Worked out again only when those differ from the last values it was worked out at (the cache its plan node's copies share), which is
   * after a set: a switch toggled with its values still, or only modulated, calls nothing, so the stop allocates nothing; after a set the
   * declaration (which makes nothing) runs once, and its result can box (ADR-0005 rule 1's "a derive after a set"). A lifted node's tail
   * is its instances' longest.
   */
  stopTail(node: RunningNode): void {
    const tail = this.spec.tail
    const at = tail.at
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
    for (let p = 0; p < values.length; p++) {
      const table = tableOf[p] as number
      let value = values[p] as number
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
  if (now === RUNNING) return PHASE_FULL
  return state[UNRUN] === 1 ? PHASE_UNRUN : PHASE_AWAY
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

/** Its phase for the next block changed: each stage its readers are in settles them at its block's end (`settleStage`). */
const notify = (sw: RunningSwitch): void => {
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
    settle(link.holder, link.k, phase, link.stage !== null && link.stage.fresh ? FIRST : CONTINUE, 0, null, 0, curve)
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
    const sw = link.source as RunningSwitch
    settle(link.holder, link.k, phaseNext(sw), CONTINUE, at, null, 0, sw.spec.curve)
  }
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
    const sw = link.source as RunningSwitch
    settle(link.holder, link.k, phaseNext(sw), FIRST, 0, null, 0, sw.spec.curve)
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

/**
 * The node's outputs, every frame, to 0: once, at the first block it is skipped (the block its fade ends in keeps the fade's last
 * frames); nothing writes them until it runs again.
 */
export const clearOutputs = (sw: RunningSwitch): void => {
  const outputs = sw.outputs
  for (let o = 0; o < outputs.length; o++) {
    const views = outputs[o] as readonly Float32Array[]
    for (let c = 0; c < views.length; c++) (views[c] as Float32Array).fill(0)
  }
  sw.state[DIRTY] = 0
  skipSources(sw, true)
}

/**
 * Its readers' sums leave its outputs out (`left`: it is off and they are cleared) or read them again (it runs again): each sum's flag
 * for it and its count of sources left out, and the reading in place that follows. Allocates nothing.
 */
export const skipSources = (sw: RunningSwitch, left: boolean): void => {
  const sums = sw.sums
  const index = sw.sumIndex
  const flag = left ? 1 : 0
  for (let s = 0; s < sums.length; s++) {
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
const wakeReset = (node: RunningNode): void => {
  const runs = node.runs
  for (let r = 0; r < runs.length; r++) (runs[r] as DspNode).reset()
  const tables = node.tables
  for (let t = 0; t < tables.length; t++) (tables[t] as RunningTable).fresh = true
}

/**
 * It comes on after `absence` frames off (Infinity for "from before this first block"): reset first when rule 6 asks, a node that
 * declares a tail off for longer than it, or one declaring `wake: 'reset'`.
 */
const wake = (node: RunningNode, sw: RunningSwitch, absence: number): void => {
  const state = sw.state
  if (state[RAN] === 1 && (sw.wakeReset || ((state[TAIL] as number) > 0 && absence > (state[TAIL] as number)))) wakeReset(node)
  state[RAN] = 1
  state[DIRTY] = 1
  state[UNRUN] = 0
}

/**
 * The switch read as in a first block (decision 2), as the stage's order reaches the node: on, it runs from frame 0 at full level (woken
 * from what it held before, as from long ago); off, it is skipped from frame 0, its outputs silent (it has not run since its voice
 * started). No fade either way. Its readers, which read after it in this block, are settled now by that phase (`settle`).
 */
export const firstRead = (_stage: RunningStage, node: RunningNode, sw: RunningSwitch): void => {
  const state = sw.state
  const was = (state[SWITCH_STATE] as number) - FRESH
  state[SWITCH_STATE] = was
  let on = readSwitch(node, sw, 0, true)
  if (on < 0) on = (sw.values[sw.param] as number) > 0.5 ? 1 : 0
  if (on === 1) {
    if (was !== RUNNING) wake(node, sw, Number.POSITIVE_INFINITY)
    else {
      state[RAN] = 1
      state[DIRTY] = 1
      state[UNRUN] = 0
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
  if (state[DIRTY] !== 1) skipSources(sw, true)
  state[UNRUN] = 1
  sw.events[RESTLESS] = 1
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
  gainsAt(sw.spec.curve, sw.span - sw.total, frames)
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
  const span = sw.span
  const dir = state[SWITCH_STATE] === ENTERING ? 1 : -1
  track(sw, dir, frames)
  // Below full output somewhere in the block; otherwise (the inputs fading, the outputs not yet or no more) nothing to scale.
  if ((TRACK[TRACK_LOWEST] as number) < total) {
    gainsAt(sw.spec.curve, 0, frames)
    const outputs = sw.outputs
    for (let o = 0; o < outputs.length; o++) {
      const views = outputs[o] as readonly Float32Array[]
      for (let c = 0; c < views.length; c++) {
        const output = views[c] as Float32Array
        for (let i = 0; i < frames; i++) output[i] = (output[i] as number) * (GAINS[i] as number)
      }
    }
  }
  const level = TRACK[TRACK_LEVEL] as number
  state[SPEED] = TRACK[TRACK_SPEED] as number
  const end = (stage.clock[0] as number) + frames
  if (dir < 0 && level <= 0) {
    markChange(sw, end)
    state[SWITCH_LEVEL] = 0
    state[SWITCH_STATE] = OFF
    state[STOPPED] = end
    sw.stopTail(node)
    return
  }
  if (dir > 0 && level >= span) {
    markChange(sw, end)
    state[SWITCH_STATE] = RUNNING
    notify(sw)
  }
  state[SWITCH_LEVEL] = level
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
        notify(sw)
      } else if (now === ENTERING) {
        markChange(sw, end)
        state[SWITCH_STATE] = LEAVING
      }
    } else if (on === 1) {
      if (now === OFF) {
        markChange(sw, end)
        wake(node, sw, end - (state[STOPPED] as number))
        skipSources(sw, false)
        state[SWITCH_STATE] = ENTERING
        state[SWITCH_LEVEL] = 0
        state[SPEED] = 1
      } else if (now === LEAVING) {
        markChange(sw, end)
        state[SWITCH_STATE] = ENTERING
      }
    }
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
  slot: number
  starts: number
  phase: number
}

/** A boundary's hold, settled by nothing yet. */
export const boundaryHold = (boundary: number, node: number): BoundaryHold => ({ boundary, node, links: [], slot: -1, starts: -1, phase: PHASE_UNKNOWN })

/**
 * Before the shared stage runs its block of `frames`, after the voices have rendered theirs: a boundary's readers' bindings settled by
 * the newest voice's node (`stage`, that voice's lane 0, in `slot`, started from silence `starts` times) and its phase in the block it
 * has just rendered, as every binding is settled before its reader's block (`settle`). What a following binding read last is the target's
 * last frame in the shared stage's last block (`last[index]`: the voices have written this block's since). Another voice than last time,
 * or one started again from silence, is another source (`SWAPPED`: off since it started, the stored value whatever was held); a mono
 * restart is the same one. Nothing changed, nothing to do. Allocates nothing.
 */
export const followBoundary = (hold: BoundaryHold, stage: RunningStage, frames: number, slot: number, starts: number, last: Float64Array): void => {
  const sw = (stage.nodes[hold.node] as RunningNode).switch as RunningSwitch
  const phase = phaseOfBlock(sw, stage.clock[0] as number, frames)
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
  state[SWITCH_LEVEL] = level >= from ? to : Math.min(level, to)
}

/** After an install (ADR-0010 rule 3): a full read of the stage's switches at its first block's end, and a restart reads them. */
export const recountSwitches = (stage: RunningStage): void => {
  stage.switchEvents[EVENTS] = 1
  stage.switchEvents[RESTLESS] = 1
}

/** Its outputs are left out of its readers' sums now: it is off and they are cleared (`skipSources`). */
export const leftOut = (sw: RunningSwitch): boolean => (sw.state[SWITCH_STATE] as number) % FRESH === OFF && sw.state[DIRTY] !== 1

/**
 * The node is off now, and stays off by its values (ADR-0010 rule 3, I4b "Installs and switches": a changed node that is inactive
 * does not duck): its switch has no binding, its value is off, and it is off or still to be read (a voice not started).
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
