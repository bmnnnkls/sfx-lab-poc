import { MAX_BLOCK_FRAMES } from '../dsp'
import { INSTALL_FADE_SECONDS } from '../instrument'

/*
 * The fade of a track that stops or starts being heard (I5 step 13): its mute, another track's solo, its group's, on its strip
 * (`ChannelStrip`) and on each send to a return it is blocked from or unblocked to (`SendGate`). It is a switch's fade (ADR-0008
 * rule 4): the same 5 ms (`INSTALL_FADE_SECONDS`) and the same shape, a raised cosine of the fade's progress, so the gain has no
 * corner where it starts or ends; a change in the middle of a fade turns it round from the level it has reached, its speed turning
 * over a sixteenth of a fade, so the gain has no corner there either.
 *
 * The rule is `instrument/switch-fade.ts`'s (`fadeCurve`, `fadeTurn`), written again here: that module is reached only through
 * `instrument`'s index, which does not export it. `mix-fade.test.ts` holds this copy to ADR-0008 rule 4's formula and turn.
 *
 * A fade counts frames, never blocks, so the same commands at the same frames give the same gains whatever the block cuts
 * (ADR-0012 rule 3). Its state is a `Float64Array` (a double in a field or passed to a call boxes), and nothing allocates once
 * it is made.
 */

/** A fade's length: a switch's (ADR-0008 rule 4). */
export const MIX_FADE_SECONDS = INSTALL_FADE_SECONDS

/** A fade turned round turns its speed round over this part of a fade, as a switch's does. */
const TURN_PARTS = 16

/** The tables made so far, by fade length in frames: made where a fade is made, never in a block. */
const curves = new Map<number, Float64Array>()

/** A fade's length in frames at `sampleRate`: 5 ms, one frame at least. */
export const mixFadeFrames = (sampleRate: number): number => Math.max(1, Math.round(MIX_FADE_SECONDS * sampleRate))

/** The gain at each whole frame of a fade of `total` frames, 0 to `total`: (1 − cos(π·level/total)) / 2, 0 at 0 and exactly 1 at `total`. */
export const mixFadeCurve = (total: number): Float64Array => {
  let curve = curves.get(total)
  if (curve === undefined) {
    curve = new Float64Array(total + 1)
    for (let level = 0; level <= total; level++) curve[level] = level >= total ? 1 : 0.5 - 0.5 * Math.cos(Math.PI * (level / total))
    curves.set(total, curve)
  }
  return curve
}

/** How much the speed (the level's step per frame, −1 to 1) changes per frame while a fade turns round: over a sixteenth of a fade. */
export const mixFadeTurn = (total: number): number => 2 / Math.max(1, Math.round(total / TURN_PARTS))

const LEVEL = 0
const SPEED = 1
const TURN = 2
const TOTAL = 3
const DIR = 4

export class MixFade {
  /** The fade's length in frames. */
  readonly total: number
  /** The gain of each frame of the block `step` moved, while `moving`. */
  readonly gains = new Float64Array(MAX_BLOCK_FRAMES)
  /** The block `step` moved has a gain other than its end's somewhere: `gains` holds it. */
  moving = false
  private readonly curve: Float64Array
  /**
   * The level (frames of the fade), the speed, the turn's step per frame, the length and the direction of the block being moved
   * (1 open, −1 silent): every number the walk's loop reads comes from here, none from a field or a ternary of small integers. With
   * the length read from `total` and the direction from `open ? 1 : -1`, `step` inlined into its two callers (still in Maglev)
   * boxed about 10 B a block each in the probe's `strip/mute-fade` row; read from here, the row reads 0.
   */
  private readonly state = new Float64Array(5)

  constructor(sampleRate: number, open: boolean) {
    const total = mixFadeFrames(sampleRate)
    this.total = total
    this.curve = mixFadeCurve(total)
    this.state[TURN] = mixFadeTurn(total)
    this.state[TOTAL] = total
    this.state[LEVEL] = open ? total : 0
  }

  /** Fully open, at rest. */
  get open(): boolean {
    return this.state[LEVEL] === this.total && this.state[SPEED] === 0
  }

  /** Silent, at rest. */
  get silent(): boolean {
    return this.state[LEVEL] === 0 && this.state[SPEED] === 0
  }

  /** At an end, at rest, with no fade: a first block takes its state this way. */
  snap(open: boolean): void {
    this.state[LEVEL] = open ? this.total : 0
    this.state[SPEED] = 0
    this.moving = false
  }

  /**
   * Moves the fade on by a block of `frames` toward open (`open`) or silent, a frame of the fade per frame, and fills `gains` while
   * it moves: from rest at full speed (the raised cosine is flat at its ends); going the other way, its speed turns round; at the end
   * it goes to, held there, its speed stopped. At rest at that end already, `moving` is false and `gains` is left as it was.
   */
  step(open: boolean, frames: number): void {
    const state = this.state
    state[DIR] = open ? 1 : -1
    const dir = state[DIR] as number
    const total = state[TOTAL] as number
    let level = state[LEVEL] as number
    let speed = state[SPEED] as number
    if (speed === 0 && level === (open ? total : 0)) {
      this.moving = false
      return
    }
    this.moving = true
    // From rest at the other end: at full speed at once. (A turn may leave the speed at 0 between two ends: it goes on turning.)
    if (speed === 0 && (level === 0 || level === total)) speed = dir
    const turn = state[TURN] as number
    const curve = this.curve
    const gains = this.gains
    for (let i = 0; i < frames; i++) {
      if (speed !== dir) {
        speed += dir * turn
        if (speed * dir > 1) speed = dir
      }
      level += speed
      if (level <= 0) {
        level = 0
        if (speed < 0) speed = 0
        gains[i] = 0
      } else if (level >= total) {
        level = total
        if (speed > 0) speed = 0
        gains[i] = 1
      } else {
        const j = level | 0
        const at = curve[j] as number
        gains[i] = at + ((curve[j + 1] as number) - at) * (level - j)
      }
    }
    state[LEVEL] = level
    state[SPEED] = speed
  }
}
