import { clamp } from '../../shared'
import { MAX_BLOCK_FRAMES } from '../block'
import type { Channels, DspNode, NodeDefinition, NodeIO, ParamFrame, ParamSpec, ProcessContext } from '../types'

export const SEND_TYPE = 'send'

const AMOUNT: ParamSpec = { id: 'amount', label: 'Amount', min: 0, max: 1, default: 1, step: 0.01 }
/** Amount's range as plain numbers of this module, for the loop under a buffer (a field read from a record there would box). */
const LOWEST = 0
const HIGHEST = 1

/**
 * Adds the signal, times Amount, to a return track, and ends here: nothing continues from a Send, so put it beside the
 * path that carries on (a wire may feed any number of inputs). Wherever it sits in the graph is where the signal is
 * taken, before or after other effects. With no return chosen it does nothing.
 *
 * The board (`SendSink.add`) takes the signal's channels in a list. The node copies its two channel views into buffers of
 * its own, listed in `create`, with `set` (block copies, no allocation), and hands that list over: a list of the engine's
 * own views could only be made once the views are known, in `process`, which must not allocate (ADR-0005 rule 1). Under a
 * buffer on Amount each frame is scaled by its own amount into those buffers, and they are added in one call with an
 * amount of 1 (one `add` per block, where it added a frame at a time; the product is now rounded to float32 once before the
 * add). A frame whose amount is 0 is written as 0, not as the input times 0, so a sample that isn't finite there reaches the
 * board as 0, as the per-frame call left it out. Amount is held inside its range, and a value that is not a finite number
 * keeps the last one.
 */
class Send implements DspNode {
  private amount = AMOUNT.default
  private trackId: string | null = null
  /** The channels handed to the board: both channels of the input, copied every block (scaled frame by frame under a buffer). */
  private readonly copy: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]

  reset(): void {
    this.amount = AMOUNT.default
  }

  setTrack(trackId: string | null): void {
    this.trackId = trackId
  }

  process({ frames, sends }: ProcessContext, io: NodeIO, { values, buffers }: ParamFrame): void {
    const value = values[0] as number
    if (Number.isFinite(value)) this.amount = clamp(value, AMOUNT.min, AMOUNT.max)
    const channels = io.inputs[0]
    const left = channels?.[0]
    const trackId = this.trackId
    if (trackId === null || !left || !sends) {
      this.follow(buffers[0] ?? null, frames)
      return
    }
    const right = channels?.[1] ?? left
    const buffer = buffers[0]
    if (!buffer) {
      // Whole views: what lies past `frames` is never read by the board. Both assume 128-frame channel views, which the plan
      // hands every node (`pool.ts`); a longer one would throw.
      const copy = this.copy
      ;(copy[0] as Float32Array).set(left)
      ;(copy[1] as Float32Array).set(right)
      sends.add(trackId, copy, this.amount, frames)
      return
    }
    const copy = this.copy
    const copyLeft = copy[0] as Float32Array, copyRight = copy[1] as Float32Array
    let amount = this.amount
    for (let i = 0; i < frames; i++) {
      const at = buffer[i] as number
      // `clamp` written out, with the bounds as this module's own numbers: a call with doubles that isn't inlined boxes them.
      if (Number.isFinite(at)) amount = at < LOWEST ? LOWEST : at > HIGHEST ? HIGHEST : at
      copyLeft[i] = amount === 0 ? 0 : (left[i] as number) * amount
      copyRight[i] = amount === 0 ? 0 : (right[i] as number) * amount
    }
    this.amount = amount
    sends.add(trackId, copy, 1, frames)
  }

  /** Takes a curve's last finite frame when nothing is sent, so the amount is where it would have been. */
  private follow(buffer: Float32Array | null, frames: number): void {
    if (!buffer) return
    for (let i = frames - 1; i >= 0; i--) {
      const at = buffer[i] as number
      if (Number.isFinite(at)) {
        this.amount = clamp(at, AMOUNT.min, AMOUNT.max)
        return
      }
    }
  }
}

export const sendNode: NodeDefinition = {
  type: SEND_TYPE,
  label: 'Send',
  // Two channels whatever reaches it (a mono signal heard in both), until I3a's layouts (ADR-0006).
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio', channels: 2 }],
  outputs: [],
  params: [AMOUNT],
  insertOnly: true,
  usesTrack: 'return',
  channels: 'layout',
  // Its work is what it adds to the return track: never dormant (ADR-0008).
  sideEffects: true,
  create: () => new Send(),
}
