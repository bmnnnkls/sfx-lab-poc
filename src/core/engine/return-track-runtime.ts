import type { Channels } from '../dsp'
import type { MixContext } from './playable-track'
import { StereoBus } from './stereo-bus'

/** Live counterpart of a return track: no clips, only the effects it applies to what the other tracks sent it. */
export class ReturnTrackRuntime extends StereoBus {
  /** A return has no send knobs, only Send nodes. */
  setSends(): void {}

  sameSends(): boolean {
    return false
  }

  sendHandBackAt(): void {}

  sendPeekAt(): boolean {
    return false
  }

  setSendLevel(): boolean {
    return false
  }

  /** What the other tracks sent, made finite and counted first (`AudioBoard.readFinite`, ADR-0003 "Safety"). */
  protected input(mix: MixContext, frames: number): Channels | undefined {
    return mix.sends.readFinite(this.trackId, frames, this.nonFinite)
  }

  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void {
    const signal = this.process(frames, mix)
    if (signal !== null) this.strip.mixInto(left, right, offset, frames, signal)
  }
}
