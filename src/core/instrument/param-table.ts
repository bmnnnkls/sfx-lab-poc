import { MAX_BLOCK_FRAMES, type ScaleTable, denormAt, denormLane, normAt, normLane, scaleTable, snapAt } from '../dsp'
import type { PlanTable } from './plan'
import type { Holder } from './switch'

/*
 * A parameter that a wire moves, running (ADR-0004 "The value of a parameter" and "Rates and smoothing" rule 1; the plan's
 * `PlanTable`): once per block its target is worked out from the last frame of each source,
 *
 *   value = snap(denorm(clamp01(norm(base) + Σ depth × shape(source))))
 *
 * with `param-scale.ts`'s arithmetic (`normAt`, `denormAt`, `snapAt`: a knob and the engine agree bit for bit), and the
 * parameter ramps linearly from the value the last block ended on to the target, which its last frame holds. The base is the
 * bindings' sum, else the stored value. With no routes the target is the bindings' sum as it is, without the knob's mapping
 * or the clamp, as a wire into a socket was before routes. `snap` is for a parameter that means whole steps, bound or routed
 * (rule 6): options and booleans are rounded to their index and never ramp, and a stepped count (a `step` with
 * `smoothMs: 0`) snaps its target and each frame of its ramp; any other `step` is the knob's resolution and is not snapped.
 * A voice's first block and a graph's first block (`fresh`) ramp from the formula at each source's first frame, which that
 * frame holds, to the target, never from the previous block's value. A source in block mode holds its one frame at the block's
 * last place, where this reads it, and renders the whole block in a first block (`executor.ts`). A curve on a routed parameter is its base frame by
 * frame, and the routes' sum ramps across the block in normalized space (I2 decision 7). A target that is not finite keeps
 * the last one.
 *
 * An audio-rate parameter (`PlanTable.rate`, ADR-0004 "Rates and smoothing" rule 2) is the formula at every frame, with no
 * ramp and so nothing from before: a first block is like any other. When every source holds still through the block (each
 * binding's and each route's frames all equal, and no curve), it is the formula once, with the block functions, and no
 * buffer (ADR-0005: null when constant), so a knob bound to a gain or a cutoff leaves the node on its constant path; a block
 * holds still when its frames are the same float32 bit for bit. Else:
 * one binding and no route hands the node its source's own buffer, uncopied (a stepped count's is copied, snapped); several
 * bindings are their sum, frame by frame;
 * with routes, `norm(base)` is worked out once when the base is the stored value or bindings that hold still, and per frame
 * when it moves (bindings, or a curve under routes, decision 7), through `param-scale.ts`'s lanes, which take a logarithmic
 * knob through `fast-math.ts` (`log2`, `exp2`). A frame whose base or routes' sum is not a number holds the frame before.
 * `values[p]` is the value at the block's first frame and, once the node has run, at its last.
 *
 * A value set from outside (ADR-0004 "Rates and smoothing" rule 4, `automation.ts`) reaches a table two ways: the stored base of
 * a routed parameter ramps, handed over frame by frame as a curve is (`ramp`); and a route's depth set by command ramps, read
 * at the block's end at block rate (`depths`) and frame by frame at audio rate (`depthLanes`), where the parameter is then the
 * formula at every frame even when its sources hold still.
 *
 * A binding whose source's node is not running (ADR-0008 rule 5: switched off, or fading off or back on; `switch.ts`) holds: the
 * table reads a buffer of its own (`hold`) that holds one value, or a crossfade from that value to its source while it goes back to it
 * over one fade, on the switch fade's curve (`BLEND`, filled before the table runs, `blend`); a route reads its source as it is
 * (silence: 0). Which of the three a binding reads is moved by `switch.ts`'s `settle` alone (the table is its `Holder`); a held binding
 * is a source that holds still, so it takes the paths above unchanged. Each binding's mode, value and blend are in `state` after its four slots, so a table an install carries
 * on holds as the running one does; the buffers are each table's own (`holdable`, made where the table is built, for the bindings
 * whose source can be switched).
 *
 * Nothing here allocates.
 */

/** Scratch lanes for an audio-rate parameter's positions and routes' sums, shared by every table: no table runs inside another. */
const POSITIONS = new Float64Array(MAX_BLOCK_FRAMES)
const SUMS = new Float64Array(MAX_BLOCK_FRAMES)

/**
 * Whether frames `[0, frames)` of a buffer, read through an int32 view of its bits, are all the same float32 bit for bit: a
 * source that holds still in this block. Integer compares with no branch inside the loop, since every audio-rate parameter
 * bound to a knob asks this of every block, in every voice. (A 0 and a −0 differ, so such a block counts as moving, which
 * only costs it the per-frame path; NaNs with the same bits are still, and their value is not finite, so the parameter keeps
 * the one before, as a NaN frame does on the per-frame path.) It reads frames 0 to `frames − 1`, so it assumes a source
 * rendered for the whole block, which every source of an audio-rate parameter is: an audio-rate reader keeps its source out of
 * block mode (`plan.ts`'s `blockModeNodes`, ADR-0005).
 */
const holdsStill = (bits: Int32Array, frames: number): boolean => {
  const first = bits[0] as number
  let differ = (bits[frames - 1] as number) ^ first
  if (differ !== 0) return false
  for (let i = 1; i < frames - 1; i++) differ |= (bits[i] as number) ^ first
  return differ === 0
}

/** An int32 view of a float32 buffer's bits, for `holdsStill`; made when the table is built. */
const bitsOf = (buffer: Float32Array): Int32Array => new Int32Array(buffer.buffer, buffer.byteOffset, buffer.length)

const AS_IS = 0
const TO_BIPOLAR = 1
const TO_UNIPOLAR = 2

/**
 * `state` slots: the stored value (the base of a parameter without a binding), the routes' sum the last block ended on,
 * this block's target, and where the routes' sum starts under a curve. Doubles live in elements, never in fields or
 * arguments, which box (ADR-0005 rule 1).
 */
const BASE = 0
const ROUTES = 1
const TARGET = 2
/** `RunningTable.state`'s slot of the value the parameter ends its last block on: what its node holds (`switch.ts`'s `stopTail`). */
export const TABLE_TARGET = TARGET
const FROM = 3
/** After those, per binding, its hold (ADR-0008 rule 5): `HOLD_STRIDE` slots. */
const HOLDS = 4

/** What every copy of a plan table's node reads alike and nothing writes: its routes' shapes and ids, and its scale. */
interface FixedParts {
  readonly shapes: Uint8Array
  readonly ids: readonly string[]
  readonly scale: ScaleTable
}

const fixedParts = new WeakMap<PlanTable, FixedParts>()

/** A plan table's `FixedParts`, made once per plan table and shared by every copy of its node. */
const fixedOf = (plan: PlanTable): FixedParts => {
  let fixed = fixedParts.get(plan)
  if (fixed === undefined) {
    fixed = {
      shapes: Uint8Array.from(plan.routes, (route) => (route.shape === 'to-bipolar' ? TO_BIPOLAR : route.shape === 'to-unipolar' ? TO_UNIPOLAR : AS_IS)),
      ids: plan.routes.map((route) => route.id),
      scale: scaleTable(plan.scale.curve, plan.scale.min, plan.scale.max, plan.scale.step),
    }
    fixedParts.set(plan, fixed)
  }
  return fixed
}

/** A plan table's routes' depths, a copy for a table of its own. */
const depthsOf = (plan: PlanTable): Float64Array => {
  const routes = plan.routes
  const depths = new Float64Array(routes.length)
  for (let r = 0; r < routes.length; r++) depths[r] = (routes[r] as PlanTable['routes'][number]).depth
  return depths
}

/**
 * A table's bindings that can hold (`RunningTable.holdable`): per binding, the buffer it reads while it holds or blends and its bits (null
 * for one whose source has no switch), and its stage's `switchEvents`, where its bindings count while they do not follow.
 */
interface TableHolds {
  readonly views: Array<Float32Array | null>
  readonly bits: Array<Int32Array | null>
  readonly counts: Int32Array
}

/** What a table counts its blending bindings into (`RunningTable.blend`): its node (`RunningNode.blending`). */
export interface BlendOwner {
  blending: number
}

/**
 * `state`'s slots per binding, after `HOLDS`: its mode (`switch.ts`'s `FOLLOW`, `HOLD`, `BLEND`), the value held (where a blend starts),
 * the blend's last frame written, frames of its blend left (−1: its last block blended to the end, it reads its source from the next),
 * the blend's length, 1 while it is new (`isNew`: made by a build and not settled), and 1 while it holds the parameter's stored value
 * (`holdStored`, which follows the stored value: `setStoredAt`).
 */
const HOLD_STRIDE = 7
const MODE = 0
const VALUE = 1
const LAST = 2
const LEFT = 3
const SPAN = 4
const NEW = 5
const STORED = 6
/** `switch.ts`'s modes (not imported: `switch.ts` imports this file). */
const FOLLOW = 0
const HOLD = 1
const BLEND = 2
/** A scratch element for a value read from a buffer (a double passed to a call is boxed). */
const READ = new Float64Array(1)
/** `RunningStage.switchEvents`' slot counting the bindings that do not follow (`switch.ts`'s `HOLD_AWAY`). */
const AWAY = 3

export class RunningTable implements Holder {
  readonly param: number
  /** The bindings' first channels, or, for one that holds, its hold buffer (`hold`): its own copy once a binding can hold (`holdable`). */
  bindings: Float32Array[]
  /** The routes' sources' first channels, their shapes, depths and wire ids, in the plan's order. */
  readonly sources: readonly Float32Array[]
  /** The bindings' and the sources' bits (`holdsStill`), for an audio-rate parameter. */
  private bindingBits: Int32Array[]
  /** The bindings' own first channels and their bits, which `bindings` reads again when a hold ends. */
  private readonly live: readonly Float32Array[]
  private readonly liveBits: readonly Int32Array[]
  /** Its hold buffers and where they count (`TableHolds`), null until a binding can hold (`holdable`). */
  private holding: TableHolds | null = null
  /** Its node, which counts the tables whose bindings blend (`blend`); set where the node is made. */
  owner: BlendOwner | null = null
  /** Its bindings blending now. */
  private blendCount = 0
  /**
   * Per binding, the fade curve its blend runs on (its source switch's `SwitchSpec.curve`, given by `follow`), null until one blends:
   * shared with the table an install carries on, as `state` is, so a blend in flight goes on there.
   */
  private readonly blendCurves: Array<Float64Array | null>
  private readonly sourceBits: readonly Int32Array[]
  readonly shapes: Uint8Array
  readonly depths: Float64Array
  readonly ids: readonly string[]
  readonly scale: ScaleTable
  readonly whole: boolean
  /** A curve is the base (`PlanTable.curve`): the executor hands it over. */
  readonly curve: boolean
  /** Where the ramp is written; handed to the node as the parameter's buffer in a block that ramps. */
  readonly buffer: Float32Array
  /** A stepped count snaps each frame of its ramp (`PlanTable.scale.step`, 0 for any other parameter). */
  private readonly snaps: boolean
  /** Evaluated per frame (`PlanTable.rate`); an option or a boolean stays a block's value, never ramped, whatever its rate. */
  readonly audio: boolean
  readonly state: Float64Array
  /** The value at a frame (`valueAt`), in and out of the scale functions, and the routes' sum there (a double passed to or from a call is boxed; an element is not). */
  private readonly io = new Float64Array(2)
  /**
   * While a set from outside ramps the stored base (`Automation`, ADR-0004 "Rates and smoothing" rule 4): the ramp's frames for
   * this block, which the executor hands over as the base, frame by frame, as it hands a curve (one array for every voice). Null
   * otherwise.
   */
  ramp: Float64Array | null = null
  /**
   * Per route, while a depth set by command ramps on an audio-rate parameter: the depth at each frame of this block (one array
   * for every voice), read in place of `depths`; null otherwise. A block-rate parameter reads `depths`, the depth at the block's
   * last frame, as it reads its sources. `rampingDepths` counts the lanes that are not null.
   */
  readonly depthLanes: Array<Float64Array | null>
  rampingDepths = 0
  /**
   * The next block ramps from the sources' frame 0, as a stage's first block does (`run`'s `fresh`): a table new to a node an install
   * keeps, or one whose wiring changed (ADR-0010 rule 3). Cleared once the node has run.
   */
  fresh = false

  /**
   * `running`: the table of the running graph that this one carries on (an install keeps its node and its wiring, ADR-0010 rule 3):
   * its state, its depths and its depth lanes are shared, not copied, so the running graph moves them until the install and this one
   * from its first block; `stored` is then not read. The views are this table's own, into the new graph's pool.
   */
  constructor(plan: PlanTable, stored: number, view: (index: number) => Float32Array, running: RunningTable | null = null) {
    this.param = plan.param
    this.live = plan.bindings.map(view)
    this.liveBits = this.live.map(bitsOf)
    // The same lists until a binding can hold (`holdable` makes its own copies to swap in).
    this.bindings = this.live as Float32Array[]
    this.bindingBits = this.liveBits as Int32Array[]
    this.sources = plan.routes.map((route) => view(route.source))
    this.sourceBits = this.sources.map(bitsOf)
    // Read only, the same in every copy of the node: shared (`fixedOf`).
    const fixed = fixedOf(plan)
    this.shapes = fixed.shapes
    this.depths = running === null ? depthsOf(plan) : running.depths
    this.ids = fixed.ids
    this.depthLanes = running === null ? plan.routes.map(() => null) : running.depthLanes
    this.scale = fixed.scale
    this.whole = plan.whole
    this.curve = plan.curve
    this.buffer = view(plan.buffer)
    this.snaps = plan.scale.step !== 0 && !plan.whole
    this.audio = plan.rate === 'audio' && !plan.whole
    if (running !== null) {
      this.state = running.state
      this.blendCurves = running.blendCurves
      return
    }
    this.blendCurves = plan.bindings.map(() => null)
    this.state = new Float64Array(HOLDS + HOLD_STRIDE * plan.bindings.length)
    this.state[BASE] = stored
    this.state[TARGET] = stored
    for (let k = 0; k < plan.bindings.length; k++) this.state[HOLDS + HOLD_STRIDE * k + NEW] = 1
  }

  /**
   * Binding `k`'s source can be switched off (ADR-0008 rule 5): it gets a buffer to hold in, and counts in `counts` (its stage's
   * `switchEvents`) while it does not follow. Made where the table is built, never in a block.
   */
  holdable(k: number, counts: Int32Array): void {
    if (this.holding === null) {
      this.holding = { views: this.live.map(() => null), bits: this.live.map(() => null), counts }
      this.bindings = [...this.live]
      this.bindingBits = [...this.liveBits]
    }
    const holding = this.holding
    if (holding.views[k] === null) {
      const view = new Float32Array(MAX_BLOCK_FRAMES)
      holding.views[k] = view
      holding.bits[k] = bitsOf(view)
    }
  }

  /**
   * At an install, binding `k` reads what the state it shares with the running table says (a table carried on holds, or blends, as the
   * running one did): its hold buffer, filled with the value held, or its source. Counts a blend in its node.
   */
  syncHold(k: number): void {
    if (this.holding?.views[k] == null) return
    const slot = HOLDS + HOLD_STRIDE * k
    const state = this.state
    if (state[slot + MODE] === FOLLOW) {
      this.readLive(k)
      return
    }
    this.fillHold(k)
    if (state[slot + MODE] === BLEND) this.countBlend(1)
  }

  /** Binding `k` reads its hold buffer: it holds or blends back (for the tests). */
  held(k: number): boolean {
    return this.state[HOLDS + HOLD_STRIDE * k + MODE] !== FOLLOW
  }

  mode(k: number): number {
    return this.state[HOLDS + HOLD_STRIDE * k + MODE] as number
  }

  isNew(k: number): boolean {
    return this.state[HOLDS + HOLD_STRIDE * k + NEW] === 1
  }

  settled(k: number): void {
    this.state[HOLDS + HOLD_STRIDE * k + NEW] = 0
  }

  /**
   * Binding `k` goes back to its source (its source runs at full level from the next block's first frame): over one fade, a crossfade
   * from the value it holds to the source's frames on `curve`, its source switch's fade curve (`blend`), so the parameter neither jumps
   * nor turns a corner; at once for null (a first block). A blend in flight goes on. One that held the stored value while every binding did
   * starts its crossfade from the whole stored value, and the others then hold 0 (`restoreStored`), so the parameter goes on from the
   * stored value with no step.
   */
  follow(k: number, curve: Float64Array | null): void {
    if (this.holding?.views[k] == null) return
    const state = this.state
    const slot = HOLDS + HOLD_STRIDE * k
    const mode = state[slot + MODE] as number
    if (mode === FOLLOW) return
    const stored = state[slot + STORED] === 1
    const whole = stored && this.allStored()
    state[slot + STORED] = 0
    if (curve === null) {
      this.endBlend(k)
      this.toLive(k)
      if (stored) this.restoreStored()
      return
    }
    if (mode === BLEND) return
    if (whole) state[slot + VALUE] = state[BASE] as number
    const frames = curve.length - 1
    this.blendCurves[k] = curve
    state[slot + MODE] = BLEND
    state[slot + LEFT] = frames
    state[slot + SPAN] = frames
    state[slot + LAST] = state[slot + VALUE] as number
    this.countBlend(1)
    if (stored) this.restoreStored()
  }

  /**
   * Binding `k` holds the parameter's stored value (its source has not run since its voice started). Its bindings make the parameter (ADR-0004
   * "The value of a parameter"): while every one of them holds the stored value, the parameter is the stored value, as if nothing bound it
   * (one of them holds it, the others 0); while one follows, blends or holds what it read, those holding the stored value add nothing (0).
   */
  holdStored(k: number): void {
    if (this.holding?.views[k] == null) return
    this.state[HOLDS + HOLD_STRIDE * k + STORED] = 1
    this.restoreStored()
  }

  /**
   * The parameter's stored value is `values[index]` (a set from outside on a bound parameter, or an install that stores another value):
   * the bindings that hold it take it (`holdStored`), so a binding from a part that has not run reads what a new build would read.
   * Allocates nothing.
   */
  setStoredAt(values: Float64Array, index: number): void {
    this.state[BASE] = values[index] as number
    this.restoreStored()
  }


  /** Binding `k` holds what it read at frame `at` of its last block: its blend's last frame, or its source's there. */
  holdLast(k: number, at: number): void {
    const slot = HOLDS + HOLD_STRIDE * k
    if (this.state[slot + MODE] === BLEND) {
      this.holdAt(k, this.state, slot + LAST)
      return
    }
    READ[0] = (this.bindings[k] as Float32Array)[at] as number
    this.holdAt(k, READ, 0)
  }

  /** Binding `k` holds `values[index]` from now on, a blend in flight ended where it was (ADR-0008 rule 5). Allocates nothing. */
  holdAt(k: number, values: Float64Array, index: number): void {
    if (this.holding?.views[k] == null) return
    const slot = HOLDS + HOLD_STRIDE * k
    const stored = this.state[slot + STORED] === 1
    this.state[slot + STORED] = 0
    this.place(k, values, index)
    if (stored) this.restoreStored()
  }

  /** Every binding of the table holds the stored value. */
  private allStored(): boolean {
    const state = this.state
    for (let k = 0; k < this.live.length; k++) if (state[HOLDS + HOLD_STRIDE * k + STORED] !== 1) return false
    return true
  }

  /** The bindings that hold the stored value hold what `holdStored` says: the stored value in the first of them while all do, else 0. */
  private restoreStored(): void {
    const state = this.state
    let whole = this.allStored()
    for (let k = 0; k < this.live.length; k++) {
      if (state[HOLDS + HOLD_STRIDE * k + STORED] !== 1) continue
      READ[0] = whole ? (state[BASE] as number) : 0
      whole = false
      this.place(k, READ, 0)
    }
  }

  /** Binding `k` holds `values[index]`, its hold buffer filled with it (only when it changes). */
  private place(k: number, values: Float64Array, index: number): void {
    const state = this.state
    const slot = HOLDS + HOLD_STRIDE * k
    const value = values[index] as number
    const mode = state[slot + MODE] as number
    if (mode === HOLD && state[slot + VALUE] === value) return
    this.endBlend(k)
    state[slot + VALUE] = value
    state[slot + MODE] = HOLD
    if (mode === FOLLOW) this.count(1)
    this.fillHold(k)
  }

  /**
   * Before the node's tables run a block of `frames` (its sources run, its sums summed): each binding going back to its source fills its
   * hold buffer with the crossfade from the value it held to the source, frame by frame, its amount the switch fade's raised cosine over
   * the blend's length (the curve `follow` kept, made where the source's switch was built; its last frame kept, `LAST`), and reads its
   * source once the crossfade has reached it.
   */
  blend(frames: number): void {
    if (this.blendCount === 0) return
    const state = this.state
    const views = (this.holding as TableHolds).views
    for (let k = 0; k < this.live.length; k++) {
      const slot = HOLDS + HOLD_STRIDE * k
      const left = state[slot + LEFT] as number
      if (left === 0) continue
      if (left < 0) {
        // Its last block blended to the source: it reads the source from this block on.
        this.endBlend(k)
        this.toLive(k)
        continue
      }
      const view = views[k] as Float32Array
      const live = this.live[k] as Float32Array
      const held = state[slot + VALUE] as number
      const span = state[slot + SPAN] as number
      const curve = this.blendCurves[k] as Float64Array
      const done = span - left
      for (let i = 0; i < frames; i++) {
        const at = done + i + 1
        const amount = at < span ? (curve[at] as number) : 1
        view[i] = held + ((live[i] as number) - held) * amount
      }
      state[slot + LAST] = view[frames - 1] as number
      // This block is read from the blend, the last one too: it reads the source from the next.
      state[slot + LEFT] = left - frames > 0 ? left - frames : -1
    }
  }

  /** Binding `k` follows its source again. */
  private toLive(k: number): void {
    this.state[HOLDS + HOLD_STRIDE * k + MODE] = FOLLOW
    this.count(-1)
    this.readLive(k)
  }

  /** Binding `k`'s blend, if any, is over: its count goes. */
  private endBlend(k: number): void {
    const slot = HOLDS + HOLD_STRIDE * k
    if (this.state[slot + LEFT] === 0) return
    this.state[slot + LEFT] = 0
    this.countBlend(-1)
  }

  private countBlend(by: number): void {
    this.blendCount += by
    const owner = this.owner
    if (owner !== null) owner.blending += by
  }

  /** Its stage's count of bindings that do not follow (`switchEvents`). */
  private count(by: number): void {
    const holding = this.holding
    if (holding !== null) holding.counts[AWAY] = (holding.counts[AWAY] as number) + by
  }

  /** Binding `k` reads its source. */
  private readLive(k: number): void {
    this.bindings[k] = this.live[k] as Float32Array
    this.bindingBits[k] = this.liveBits[k] as Int32Array
  }

  /** Binding `k`'s hold buffer, every frame the value held (a loop: `fill` with a fraction boxes it), read in its source's place. */
  private fillHold(k: number): void {
    const view = this.holding?.views[k]
    if (view === null || view === undefined) return
    const value = this.state[HOLDS + HOLD_STRIDE * k + VALUE] as number
    for (let i = 0; i < view.length; i++) view[i] = value
    this.bindings[k] = view
    this.bindingBits[k] = (this.holding as TableHolds).bits[k] as Int32Array
  }

  /** The stored value: the base until something binds the parameter, read from the next block on. */
  setBase(value: number): void {
    this.state[BASE] = value
  }

  /** `setBase` with the value in `values[index]` (a double passed to a call is boxed). */
  setBaseAt(values: Float64Array, index: number): void {
    this.state[BASE] = values[index] as number
  }

  /** After the node has run: the parameter holds the target from now on (it already does unless the block ramped). */
  commit(values: Float64Array): void {
    values[this.param] = this.state[TARGET]!
    this.fresh = false
  }

  /**
   * Fills the parameter's frame for a block of `frames`: `values[p]` is the value at the block's start (the value the last
   * block ended on, or in a first block the formula at frame 0), and `buffers[p]` is the ramp or null. `curve` is the
   * automation curve under it, or null.
   */
  run(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number, fresh: boolean): void {
    if (this.audio) {
      if (this.rampingDepths === 0) this.runAudio(values, buffers, curve, frames)
      else this.runRampingDepths(values, buffers, curve, frames)
      return
    }
    // The common case first, small enough to be inlined: one binding whose value has not moved.
    const bindings = this.bindings
    if (!fresh && bindings.length === 1 && this.sources.length === 0 && !this.snaps) {
      const p = this.param
      const value = (bindings[0] as Float32Array)[frames - 1] as number
      if (value === values[p]) {
        buffers[p] = null
        return
      }
    }
    this.evaluate(values, buffers, curve, frames, fresh)
  }

  /**
   * An audio-rate parameter's frame (the header): no buffer when every source holds still, the one binding's own buffer, or
   * the formula per frame.
   */
  private runAudio(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number): void {
    const p = this.param
    const state = this.state
    const bindings = this.bindings
    const sources = this.sources
    // The common case first: one binding (a knob into a gain or a cutoff), its value as `valueAt` adds it, when it holds still.
    if (sources.length === 0 && bindings.length === 1) {
      const source = bindings[0] as Float32Array
      if (!holdsStill(this.bindingBits[0] as Int32Array, frames)) {
        // A stepped count can't take its source's buffer as it is: copied, each frame snapped.
        if (this.snaps) this.bindingsPerFrame(values, buffers, frames)
        else this.handOver(values, buffers, frames)
        return
      }
      let value = 0 + (source[0] as number)
      if (this.snaps) {
        const io = this.io
        io[0] = value
        snapAt(this.scale, io)
        value = io[0] as number
      }
      if (Number.isFinite(value)) {
        values[p] = value
        state[TARGET] = value
      } else state[TARGET] = values[p] as number
      buffers[p] = null
      return
    }
    let basesStill = true
    for (let k = 0; k < bindings.length; k++) {
      if (!holdsStill(this.bindingBits[k] as Int32Array, frames)) {
        basesStill = false
        break
      }
    }
    let routesStill = true
    for (let k = 0; k < sources.length; k++) {
      if (!holdsStill(this.sourceBits[k] as Int32Array, frames)) {
        routesStill = false
        break
      }
    }
    if (basesStill && routesStill && curve === null) {
      // The formula once, with the block functions: what a knob shows, bit for bit, and what the parameter was at block rate.
      this.valueAt(frames - 1, null)
      let target = this.io[0] as number
      if (sources.length > 0) state[ROUTES] = this.io[1] as number
      if (!Number.isFinite(target)) target = values[p] as number
      values[p] = target
      state[TARGET] = target
      buffers[p] = null
      return
    }
    if (sources.length > 0) this.formulaPerFrame(values, buffers, curve, frames, basesStill)
    else this.bindingsPerFrame(values, buffers, frames)
  }

  /**
   * An audio-rate parameter while a route's depth ramps (`depthLanes`): the formula at every frame, whether or not the sources
   * hold still, since the route's contribution moves. Kept out of `runAudio`, which stays small enough to inline.
   */
  private runRampingDepths(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number): void {
    let basesStill = true
    for (let k = 0; k < this.bindings.length; k++) {
      if (!holdsStill(this.bindingBits[k] as Int32Array, frames)) {
        basesStill = false
        break
      }
    }
    this.formulaPerFrame(values, buffers, curve, frames, basesStill)
  }

  /**
   * Several bindings, no route, moving (or one, on a stepped count): their sum at every frame, added as `valueAt` adds them,
   * as it is (no knob mapping, no clamp, as a binding alone), a stepped count's snapped (ADR-0004 "The value of a parameter"
   * rule 6: on a binding as on a route); a sum that is not a number holds the frame before.
   */
  private bindingsPerFrame(values: Float64Array, buffers: Array<Float32Array | null>, frames: number): void {
    const p = this.param
    const bindings = this.bindings
    const sums = SUMS
    for (let i = 0; i < frames; i++) sums[i] = 0
    for (let k = 0; k < bindings.length; k++) {
      const binding = bindings[k] as Float32Array
      for (let i = 0; i < frames; i++) sums[i] = (sums[i] as number) + (binding[i] as number)
    }
    const buffer = this.buffer
    let value = values[p] as number
    for (let i = 0; i < frames; i++) {
      const sum = sums[i] as number
      if (sum - sum === 0) value = sum
      buffer[i] = value
    }
    this.state[TARGET] = value
    if (this.snaps) this.snapBuffer(frames)
    values[p] = buffer[0] as number
    buffers[p] = buffer
  }

  /** A stepped count's frames in `buffer`, and its target, rounded to its step (each frame in float32, as the buffer holds it). */
  private snapBuffer(frames: number): void {
    const io = this.io
    const scale = this.scale
    const buffer = this.buffer
    for (let i = 0; i < frames; i++) {
      io[0] = buffer[i] as number
      snapAt(scale, io)
      buffer[i] = io[0] as number
    }
    const state = this.state
    io[0] = state[TARGET] as number
    snapAt(scale, io)
    state[TARGET] = io[0] as number
  }

  /** One binding, no route, moving: the node reads its source's own buffer, and the parameter ends on its last finite frame. */
  private handOver(values: Float64Array, buffers: Array<Float32Array | null>, frames: number): void {
    const p = this.param
    const source = this.bindings[0] as Float32Array
    let held = values[p] as number
    const first = source[0] as number
    if (Number.isFinite(first)) held = first
    values[p] = held
    let end = held
    for (let i = frames - 1; i >= 0; i--) {
      const frame = source[i] as number
      if (Number.isFinite(frame)) {
        end = frame
        break
      }
    }
    this.state[TARGET] = end
    buffers[p] = source
  }

  /**
   * The formula at every frame into `buffer`, in three passes: the routes' sum per frame; the base's position (once when it
   * holds still, else per frame through `normLane`) plus the sum, clamped once; `denormLane` into the buffer.
   */
  private formulaPerFrame(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number, basesStill: boolean): void {
    const p = this.param
    const state = this.state
    const io = this.io
    const scale = this.scale
    const bindings = this.bindings

    // The routes' sum per frame, each route as `valueAt` adds it to a sum that starts at 0.
    const sources = this.sources
    const sums = SUMS
    const shapes = this.shapes
    const depths = this.depths
    const lanes = this.depthLanes
    for (let k = 0; k < sources.length; k++) {
      const source = sources[k] as Float32Array
      const depth = depths[k] as number
      const shape = shapes[k]
      const lane = lanes[k]
      if (lane) {
        // A depth set by command, ramping: the depth at each frame, as the loops below take a constant one.
        for (let i = 0; i < frames; i++) {
          const s = source[i] as number
          const shaped = shape === TO_BIPOLAR ? 2 * s - 1 : shape === TO_UNIPOLAR ? (s + 1) / 2 : s
          sums[i] = (k === 0 ? 0 : (sums[i] as number)) + (lane[i] as number) * shaped
        }
      } else if (k === 0) {
        if (shape === TO_BIPOLAR) for (let i = 0; i < frames; i++) sums[i] = 0 + depth * (2 * (source[i] as number) - 1)
        else if (shape === TO_UNIPOLAR) for (let i = 0; i < frames; i++) sums[i] = 0 + depth * (((source[i] as number) + 1) / 2)
        else for (let i = 0; i < frames; i++) sums[i] = 0 + depth * (source[i] as number)
      } else if (shape === TO_BIPOLAR) for (let i = 0; i < frames; i++) sums[i] = (sums[i] as number) + depth * (2 * (source[i] as number) - 1)
      else if (shape === TO_UNIPOLAR) for (let i = 0; i < frames; i++) sums[i] = (sums[i] as number) + depth * (((source[i] as number) + 1) / 2)
      else for (let i = 0; i < frames; i++) sums[i] = (sums[i] as number) + depth * (source[i] as number)
    }

    // Plus the base's position, then clamped once. A sum that is not finite is the frame before's; a base that is not a
    // number leaves the frame NaN, which holds the value before.
    const positions = POSITIONS
    let sum = state[ROUTES] as number
    if (curve === null && basesStill) {
      // The stored value, or bindings that hold still: their position once, with the block functions.
      let base = state[BASE] as number
      if (bindings.length > 0) {
        base = 0
        for (let k = 0; k < bindings.length; k++) base += (bindings[k] as Float32Array)[0] as number
      }
      let from = Number.NaN
      if (Number.isFinite(base)) {
        io[0] = base
        normAt(scale, io)
        from = io[0] as number
        // A base at or below 0 on a logarithmic knob has no logarithm: below the bottom, where the clamp puts it.
        if (from !== from) from = -Infinity
      }
      for (let i = 0; i < frames; i++) {
        const frameSum = sums[i] as number
        if (frameSum - frameSum === 0) sum = frameSum
        let position = from + sum
        if (!(position >= 0)) position = position === position ? 0 : Number.NaN
        else if (position > 1) position = 1
        positions[i] = position
      }
    } else {
      if (curve !== null) {
        for (let i = 0; i < frames; i++) positions[i] = curve[i] as number
        // The curve's last frame is the base once it ends, as at block rate.
        state[BASE] = Math.fround(curve[frames - 1] as number)
      } else {
        // The bindings' sum per frame, added as `valueAt` adds them.
        const first = bindings[0] as Float32Array
        for (let i = 0; i < frames; i++) positions[i] = 0 + (first[i] as number)
        for (let k = 1; k < bindings.length; k++) {
          const binding = bindings[k] as Float32Array
          for (let i = 0; i < frames; i++) positions[i] = (positions[i] as number) + (binding[i] as number)
        }
      }
      normLane(scale, positions, frames)
      for (let i = 0; i < frames; i++) {
        const frameSum = sums[i] as number
        if (frameSum - frameSum === 0) sum = frameSum
        let position = (positions[i] as number) + sum
        if (!(position >= 0)) position = position === position ? 0 : Number.NaN
        else if (position > 1) position = 1
        positions[i] = position
      }
    }
    state[ROUTES] = sum

    // Into the parameter's buffer; a frame with no value holds the one before (at the block's start, the last block's end).
    const buffer = this.buffer
    io[0] = values[p] as number
    denormLane(scale, positions, buffer, frames, io)
    state[TARGET] = io[0] as number
    if (this.snaps) this.snapBuffer(frames)
    values[p] = buffer[0] as number
    buffers[p] = buffer
  }

  /**
   * The formula at frame `index` of the sources into `io[0]` (not a number when a binding's base is not), and the routes'
   * sum there into `io[1]` (a sum that is not finite is the last block's). `curve` is the base when given.
   */
  private valueAt(index: number, curve: Float64Array | null): void {
    const state = this.state
    const io = this.io
    let base = state[BASE] as number
    const bindings = this.bindings
    if (bindings.length > 0) {
      base = 0
      for (let k = 0; k < bindings.length; k++) base += (bindings[k] as Float32Array)[index] as number
    } else if (curve !== null) base = curve[index] as number
    const sources = this.sources
    let sum = 0
    if (sources.length > 0) {
      const shapes = this.shapes
      const depths = this.depths
      for (let k = 0; k < sources.length; k++) {
        const s = (sources[k] as Float32Array)[index] as number
        const shape = shapes[k]
        sum += (depths[k] as number) * (shape === TO_BIPOLAR ? 2 * s - 1 : shape === TO_UNIPOLAR ? (s + 1) / 2 : s)
      }
      if (!Number.isFinite(sum)) sum = state[ROUTES] as number
      // A base that is not finite (a binding's) keeps the last target, as a binding alone does.
      if (Number.isFinite(base)) {
        io[0] = base
        normAt(this.scale, io)
        // Clamped once; a position that is not a number (a base at or below 0 on a logarithmic knob) is the knob's bottom.
        let position = (io[0] as number) + sum
        if (!(position >= 0)) position = 0
        else if (position > 1) position = 1
        io[0] = position
        denormAt(this.scale, io)
      } else io[0] = Number.NaN
    } else io[0] = base
    io[1] = sum
    snapAt(this.scale, io)
  }

  private evaluate(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array | null, frames: number, fresh: boolean): void {
    const p = this.param
    const state = this.state
    const io = this.io
    const last = frames - 1
    const whole = this.whole
    // A first block starts where the sources start: the formula at frame 0.
    let first = Number.NaN
    let firstSum = 0
    if (fresh && last > 0) {
      this.valueAt(0, whole ? curve : null)
      first = io[0] as number
      firstSum = io[1] as number
    }
    this.valueAt(last, whole ? curve : null)
    let target = io[0] as number
    if (this.sources.length > 0) {
      const sum = io[1] as number
      state[FROM] = fresh ? (last > 0 ? firstSum : sum) : (state[ROUTES] as number)
      state[ROUTES] = sum
      if (curve !== null) {
        // The curve's last frame is the base once it ends, as an unrouted parameter keeps a curve's last frame.
        state[BASE] = Math.fround(curve[last] as number)
        if (!whole) {
          this.runCurve(values, buffers, curve, frames, fresh)
          return
        }
      }
    }
    const previous = values[p] as number
    if (!Number.isFinite(target)) target = previous
    state[TARGET] = target
    const start = fresh ? (Number.isFinite(first) ? first : target) : previous
    if (whole || target === start) {
      values[p] = target
      buffers[p] = null
      return
    }
    values[p] = start
    // The line to the target, on it at the last frame: from where the last block ended, or in a first block from frame 0.
    const buffer = this.buffer
    const offset = fresh ? 0 : 1
    const step = (target - start) / (last + offset)
    if (this.snaps) {
      const scale = this.scale
      for (let i = 0; i < last; i++) {
        io[0] = start + step * (i + offset)
        snapAt(scale, io)
        buffer[i] = io[0] as number
      }
    } else for (let i = 0; i < last; i++) buffer[i] = start + step * (i + offset)
    buffer[last] = target
    buffers[p] = buffer
  }

  /**
   * A curve as the base, frame by frame, with the routes' sum ramping from `state[FROM]` to `state[ROUTES]` across the block
   * (in a first block from frame 0, where the sum starts).
   */
  private runCurve(values: Float64Array, buffers: Array<Float32Array | null>, curve: Float64Array, frames: number, fresh: boolean): void {
    const buffer = this.buffer
    const io = this.io
    const scale = this.scale
    const state = this.state
    const from = state[FROM] as number
    const offset = fresh ? 0 : 1
    const span = frames - 1 + offset
    const step = span > 0 ? ((state[ROUTES] as number) - from) / span : 0
    let value = values[this.param] as number
    for (let i = 0; i < frames; i++) {
      io[0] = curve[i] as number
      normAt(scale, io)
      let position = (io[0] as number) + from + step * (i + offset)
      if (!(position >= 0)) position = 0
      else if (position > 1) position = 1
      io[0] = position
      denormAt(scale, io)
      snapAt(scale, io)
      if (Number.isFinite(io[0] as number)) value = io[0] as number
      buffer[i] = value
    }
    if (fresh) values[this.param] = buffer[0] as number
    state[TARGET] = value
    buffers[this.param] = buffer
  }
}
