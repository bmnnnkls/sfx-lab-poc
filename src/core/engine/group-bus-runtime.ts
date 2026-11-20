import type { Channels } from '../dsp'
import type { SendLevels } from '../project'
import { SendKnobs } from './channel-strip'
import type { MixContext } from './playable-track'
import { StereoBus } from './stereo-bus'

/**
 * Live counterpart of a group's bus, keyed by the group's id: its members' sound after their faders, summed on the
 * engine's `outputs` board, through its effects and its strip, with post-fader send knobs as a track has.
 */
export class GroupBusRuntime extends StereoBus {
  /** The send knobs, post-fader. */
  private readonly sendKnobs = new SendKnobs(this.sampleRate)

  setSends(sends: SendLevels): void {
    this.sendKnobs.set(sends)
  }

  sameSends(sends: SendLevels): boolean {
    return this.sendKnobs.same(sends)
  }

  sendHandBackAt(returnId: string, values: Float64Array, carry: number): void {
    this.sendKnobs.handBackAt(returnId, values, carry)
  }

  sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.sendKnobs.peekAt(returnId, into, at, ahead, count)
  }

  setSendLevel(returnId: string, values: Float64Array, index: number): boolean {
    return this.sendKnobs.setLevel(returnId, values, index)
  }

  sendTargets(): string[] {
    return [...new Set([...super.sendTargets(), ...this.sendKnobs.ids])]
  }

  /** The members' sound, made finite and counted first (`AudioBoard.readFinite`, ADR-0003 "Safety"): a fader can scale a finite signal past float32's range. */
  protected input(mix: MixContext, frames: number): Channels | undefined {
    return mix.outputs.readFinite(this.trackId, frames, this.nonFinite)
  }

  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void {
    const signal = this.process(frames, mix)
    if (signal === null) return
    this.strip.mixInto(left, right, offset, frames, signal)
    const sends = this.strip.sendsTo(mix.sends)
    this.strip.sendAll(sends, this.sendKnobs, signal, frames)
  }
}
