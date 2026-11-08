import { clamp } from '../../shared'
import { RIGHT, STEREO_FRAMES } from '../stereo'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2 } from '../types'

export const SEND_TYPE = 'send'

const AMOUNT: ParamSpecV2 = { id: 'amount', label: 'Amount', min: 0, max: 1, default: 1, step: 0.01 }

/**
 * Adds the signal, times Amount, to a return track, and ends here: nothing continues from a Send, so put it beside the
 * path that carries on (a wire may feed any number of inputs). Wherever it sits in the graph is where the signal is
 * taken, before or after other effects. With no return chosen it does nothing.
 *
 * The board (`SendSink.add`) takes one stereo buffer, planar with the right channel at `RIGHT`. The node copies its two
 * channel views into a buffer of its own, made in `create`, with `set` (a block copy of 2 × 128 floats, no allocation),
 * and hands that over: a view spanning the engine's two adjacent channels would save the copy but could only be made once
 * the views are known, in `process`, which must not allocate (ADR-0005 rule 1). Under a curve on Amount it adds a frame at
 * a time, each with its own amount, as the frame-at-a-time re-run did. Amount is held inside its range, and a value that
 * is not a finite number keeps the last one.
 */
class Send implements DspNodeV2 {
  private amount = AMOUNT.default
  private trackId: string | null = null
  /** The stereo buffer handed to the board: both channels of the input, copied every block. */
  private readonly planar = new Float32Array(STEREO_FRAMES)
  /** One frame of each channel, at 0 and at `RIGHT`, for the frame-at-a-time adds. */
  private readonly frame = new Float32Array(STEREO_FRAMES)

  reset(): void {
    this.amount = AMOUNT.default
  }

  setTrack(trackId: string | null): void {
    this.trackId = trackId
  }

  process({ frames, sends }: ProcessContextV2, io: NodeIO, { values, buffers }: ParamFrame): void {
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
      const planar = this.planar
      planar.set(left, 0)
      planar.set(right, RIGHT)
      sends.add(trackId, planar, this.amount, frames)
      return
    }
    const frame = this.frame
    for (let i = 0; i < frames; i++) {
      const at = buffer[i] as number
      if (Number.isFinite(at)) this.amount = clamp(at, AMOUNT.min, AMOUNT.max)
      frame[0] = left[i] as number
      frame[RIGHT] = right[i] as number
      sends.add(trackId, frame, this.amount, 1, i)
    }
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

export const sendNode: NodeDefinitionV2 = {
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
