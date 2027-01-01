import { MAX_BLOCK_FRAMES, SILENT_BLOCK } from '../block'
import { type DspNode, LIVE_INPUTS, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type ProcessContext } from '../types'
import { CROSSFADER_TYPE, GAIN_STEPS, HOLD_SECONDS, QUARTER_SINE, RAISED_COSINE } from './routing'

const PARAMS: readonly ParamSpec[] = [{ id: 'position', label: 'Position', min: 0, max: 1, default: 0.5 }]

const POSITION = 0

/** `Crossfader.at`'s slots. */
const HEARD = 0
const PREV = 1
const FROM = 2
const GOAL = 3
const LIFT = 4
const NEXT = 5

/** How long a move's ramp lasts, in frames: the engine's block, whatever the calls' sizes. */
const RAMP_FRAMES = MAX_BLOCK_FRAMES
/** The raised-cosine table's steps per frame of the ramp: a whole number, so frame `k` reads entry `k × RAMP_STEP` exactly. */
const RAMP_STEP = GAIN_STEPS / RAMP_FRAMES
const RAMP_INVERSE = 1 / RAMP_FRAMES

const A = 1
const B = 2
const OUT = 1 << LIVE_INPUTS
/** Both inputs and the output. */
const ALL = A | B | OUT

/** Where a position is: at A's end, between, at B's end (what it reads). */
const AT_A = 0
const BETWEEN = 1
const AT_B = 2

/** A position held to 0 to 1. */
const clamp = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x)

/**
 * Two inputs into one by position, equal power (ADR-0008 rule 11; unlike the linear *Mix*): A × cos(π·p/2) + B × sin(π·p/2), so A
 * alone at 0, B alone at 1 (0 dB), each −3 dB at 0.5 and two uncorrelated inputs keep their power all the way. It reads only what
 * its position needs (`live`): at an end, the other input's branch goes dormant.
 *
 * **Its block of delay** (I4b step 8): the position is a block parameter, read at each block's last frame (in the block's last call
 * only, `ProcessContext.midBlock`: a block its instrument splits at its own note events is a call per segment, and the walk runs at the
 * block's end) and heard from the next call on, through a ramp from where it is to the position read that lasts `RAMP_FRAMES` (the
 * engine's block) however the calls are cut. The ramp is a raised cosine in time, from + (goal − from)·(1 − cos(π·t))/2, which starts
 * and ends with zero slope: the gain law's own slope at an end (A's cos(π·p/2) reaches 0 at p = 1 with a slope) is never met with a
 * corner, so a whole 0 → 1 jump has no click. A position read while a ramp runs (calls shorter than the ramp read it at every block
 * end) starts a new ramp from where it is, carrying its slope: the raised cosine plus `lift`·s(1 − s)², s = t, a term that is 0 at both
 * ends, has the slope `lift` per ramp at its start and none at its end, `lift` being the last frame's step times `RAMP_FRAMES`. Such a
 * ramp can pass an end by a little; the gains are read past it as the same sines (sin(π·x/2) is odd about 0 and even about 1), so
 * nothing is clipped into a corner. So when it leaves an end, the input it fades towards is reported live in the block it was read in,
 * woken by the engine at that block's end, and runs from the first frame its gain is above 0. The lag is the same at every position
 * (one block), so the position is never shortened or stepped to catch up. In its first block (made, or reset at its voice's start) it
 * plays its position at frame 0, held for the block.
 *
 * A position that has not stayed at one end, or between them, for 50 ms reports both inputs live (the 50 ms rule), so CPU does not
 * depend on a modulation's phase.
 */
class Crossfader implements DspNode {
  live = ALL
  /**
   * The position heard at the last frame rendered (`HEARD`) and at the frame before it (`PREV`), set in its first block; the ramp's
   * start (`FROM`), its end (`GOAL`, where it is once still) and the slope it carried in (`LIFT`); and the position read at the last
   * block's end, taken at the next call's start (`NEXT`, while `pending`): elements of a typed array, so a double stored every block is
   * never boxed.
   */
  private readonly at = Float64Array.of(-1, -1, 0, 0, 0, 0)
  /** Frames of the ramp done, `RAMP_FRAMES` when still. */
  private done = RAMP_FRAMES
  /**
   * 1 once its first block has run, 0 as made or reset: never read from a position's sign, since a ramp that carried a slope in can pass
   * below 0.
   */
  private started = 0
  /** 1 while `NEXT` holds a position read and not taken yet. */
  private pending = 0
  /** Where the position last read is (`AT_A`, `BETWEEN`, `AT_B`). */
  private where = BETWEEN
  /** Frames since `where` last changed, up to `hold`. */
  private held = 0
  private hold = 0

  constructor(sampleRate: number) {
    this.hold = Math.max(1, Math.round(HOLD_SECONDS * sampleRate))
    this.held = this.hold
  }

  reset(): void {
    const at = this.at
    at[HEARD] = -1
    at[PREV] = -1
    at[FROM] = 0
    at[GOAL] = 0
    at[LIFT] = 0
    at[NEXT] = 0
    this.done = RAMP_FRAMES
    this.started = 0
    this.pending = 0
    this.where = BETWEEN
    this.held = this.hold
    this.live = ALL
  }

  process({ frames, midBlock }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const at = this.at
    if (this.started === 0) {
      this.started = 1
      // Its first block: the position at frame 0, held, and where it is taken as held since long ago (a first read moves nothing).
      let first = values[POSITION] as number
      if (first - first !== 0) {
        const buffer = buffers[POSITION]
        first = buffer !== null && buffer !== undefined && frames > 0 ? (buffer[frames - 1] as number) : 0.5
        if (first - first !== 0) first = 0.5
      }
      first = clamp(first)
      at[HEARD] = first
      at[PREV] = first
      at[GOAL] = first
      this.done = RAMP_FRAMES
      this.pending = 0
      this.where = first <= 0 ? AT_A : first >= 1 ? AT_B : BETWEEN
    }
    // The position read at the last block's end: a ramp to it from where it is, carrying the slope it has, over the engine's block.
    if (this.pending !== 0) {
      this.pending = 0
      const next = at[NEXT] as number
      if (next !== (at[GOAL] as number)) {
        const heard = at[HEARD] as number
        at[FROM] = heard
        at[GOAL] = next
        at[LIFT] = this.done < RAMP_FRAMES ? (heard - (at[PREV] as number)) * RAMP_FRAMES : 0
        this.done = 0
      }
    }
    const start = at[HEARD] as number
    const from = at[FROM] as number
    const goal = at[GOAL] as number
    const lift = at[LIFT] as number
    const span = goal - from
    let done = this.done
    const out = io.outputs[0]?.[0]
    if (done >= RAMP_FRAMES) {
      // Still: two gains for the call, A alone or B alone exactly at an end.
      if (out !== undefined) {
        const a = io.inputs[0]?.[0] ?? SILENT_BLOCK
        const b = io.inputs[1]?.[0] ?? SILENT_BLOCK
        if (goal <= 0) for (let i = 0; i < frames; i++) out[i] = a[i] as number
        else if (goal >= 1) for (let i = 0; i < frames; i++) out[i] = b[i] as number
        else {
          const ub = goal * GAIN_STEPS
          const jb = ub | 0
          const gb = (QUARTER_SINE[jb] as number) + ((QUARTER_SINE[jb + 1] as number) - (QUARTER_SINE[jb] as number)) * (ub - jb)
          const ua = (1 - goal) * GAIN_STEPS
          const ja = ua | 0
          const ga = (QUARTER_SINE[ja] as number) + ((QUARTER_SINE[ja + 1] as number) - (QUARTER_SINE[ja] as number)) * (ua - ja)
          for (let i = 0; i < frames; i++) out[i] = (a[i] as number) * ga + (b[i] as number) * gb
        }
      }
      if (frames > 0) at[PREV] = goal
    } else {
      // Moving: frame `done` of the ramp, then still at the goal. The last two positions heard are kept for a ramp that starts from here.
      const a = io.inputs[0]?.[0] ?? SILENT_BLOCK
      const b = io.inputs[1]?.[0] ?? SILENT_BLOCK
      let last = start
      let before = at[PREV] as number
      for (let i = 0; i < frames; i++) {
        let p = goal
        if (done < RAMP_FRAMES) {
          done++
          if (done < RAMP_FRAMES) {
            const t = done * RAMP_INVERSE
            const rest = 1 - t
            p = from + span * (RAISED_COSINE[done * RAMP_STEP] as number) + lift * t * rest * rest
          }
        }
        before = last
        last = p
        if (out === undefined) continue
        // sin(π·x/2) read from the table for B (x = p) and A (x = 1 − p), past 0 as its mirror below 0 and past 1 as its mirror about 1.
        let xb = p
        let sb = 1
        if (xb > 1) xb = 2 - xb
        else if (xb < 0) {
          xb = -xb
          sb = -1
        }
        const ub = xb * GAIN_STEPS
        const jb = ub | 0
        const gb = sb * ((QUARTER_SINE[jb] as number) + ((QUARTER_SINE[jb + 1] as number) - (QUARTER_SINE[jb] as number)) * (ub - jb))
        let xa = 1 - p
        let sa = 1
        if (xa > 1) xa = 2 - xa
        else if (xa < 0) {
          xa = -xa
          sa = -1
        }
        const ua = xa * GAIN_STEPS
        const ja = ua | 0
        const ga = sa * ((QUARTER_SINE[ja] as number) + ((QUARTER_SINE[ja + 1] as number) - (QUARTER_SINE[ja] as number)) * (ua - ja))
        out[i] = (a[i] as number) * ga + (b[i] as number) * gb
      }
      if (frames > 0) {
        at[HEARD] = last
        at[PREV] = before
      }
    }
    this.done = done
    // The position read at this block's end, held to 0 to 1 (one that is not a number keeps the latest); none in a segment before it.
    let read = goal
    if (midBlock !== true && frames > 0) {
      const buffer = buffers[POSITION]
      const value = buffer !== null && buffer !== undefined ? (buffer[frames - 1] as number) : (values[POSITION] as number)
      if (value - value === 0) read = clamp(value)
      at[NEXT] = read
      this.pending = 1
      // The 50 ms rule: where the position read is (an end, or between) has held, or both inputs are live.
      const where = read <= 0 ? AT_A : read >= 1 ? AT_B : BETWEEN
      if (where !== this.where) {
        this.where = where
        this.held = 0
      } else if (this.held < this.hold) this.held = this.held + frames < this.hold ? this.held + frames : this.hold
    } else if (this.held < this.hold) this.held = this.held + frames < this.hold ? this.held + frames : this.hold
    // While a ramp that carried a slope in runs it can pass an end: both inputs, as at the 50 ms rule.
    if (this.held < this.hold || (lift !== 0 && done < RAMP_FRAMES)) {
      this.live = ALL
      return
    }
    // What this call heard (`start` to its last position) and what is still to come (the goal, and the position read): A wherever a
    // position is below 1, B wherever above 0.
    let low = start < goal ? start : goal
    let high = start > goal ? start : goal
    if (read < low) low = read
    if (read > high) high = read
    this.live = (low < 1 ? A : 0) | (high > 0 ? B : 0) | OUT
  }
}

export const crossfaderNode: NodeDefinition = {
  type: CROSSFADER_TYPE,
  label: 'Crossfader',
  inputs: [
    { id: 'in', label: 'A', kind: 'audio', carries: 'audio' },
    { id: 'in2', label: 'B', kind: 'audio', carries: 'audio' },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  routing: true,
  create: (setup: NodeSetup) => new Crossfader(setup.sampleRate),
}
