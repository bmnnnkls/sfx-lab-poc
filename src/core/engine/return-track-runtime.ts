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

  protected input(mix: MixContext): Channels | undefined {
    return mix.sends.read(this.trackId)
  }

  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void {
    this.strip.mixInto(left, right, offset, frames, this.process(frames, mix))
  }
}
