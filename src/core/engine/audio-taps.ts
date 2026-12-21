import { type Channels, MAX_BLOCK_FRAMES, type SignalTaps } from '../dsp'

interface Slot {
  readonly before: Channels
  readonly after: Channels
}

/**
 * What the tracks produced in the stretch being mixed, for Track audio nodes to read: each track's sound before and
 * after its insert graph (both before its fader), two channels each. Like the sends, it is cleared before every stretch
 * the engine mixes and the engine mixes a track after the tracks it takes audio from, so what a node reads is complete.
 * Only tracks someone reads are written, so a project without Track audio nodes pays nothing.
 */
export class AudioTaps implements SignalTaps {
  private readonly slots = new Map<string, Slot>()
  /** Every channel of every slot, for `clear` to walk without an iterator or a pair per slot. */
  private channels: Float32Array[] = []

  /** Keeps a pair of channels before and after for each track in `wanted` (allocating here, not while rendering) and forgets the rest. */
  sync(wanted: Iterable<string>): void {
    const ids = new Set(wanted)
    for (const id of this.slots.keys()) if (!ids.has(id)) this.slots.delete(id)
    const pair = (): Channels => [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
    for (const id of ids) if (!this.slots.has(id)) this.slots.set(id, { before: pair(), after: pair() })
    this.channels = [...this.slots.values()].flatMap(({ before, after }) => [...before, ...after])
  }

  /** Empties the first `frames` samples of every channel. */
  clear(frames: number): void {
    const channels = this.channels
    for (let i = 0; i < channels.length; i++) (channels[i] as Float32Array).fill(0, 0, frames)
  }

  /** Records a track's sound (`tap` 0 before its effects, 1 after); a mono signal is stored in both channels. No-op when nobody reads the track. */
  write(trackId: string, tap: number, source: Channels, frames: number): void {
    const slot = this.slots.get(trackId)
    if (!slot) return
    const target = tap === 0 ? slot.before : slot.after
    const left = target[0] as Float32Array, right = target[1] as Float32Array
    const sourceLeft = source[0] as Float32Array
    const sourceRight = (source.length > 1 ? source[1] : sourceLeft) as Float32Array
    for (let i = 0; i < frames; i++) {
      left[i] = sourceLeft[i] as number
      right[i] = sourceRight[i] as number
    }
  }

  read(trackId: string, tap: number): Channels | undefined {
    const slot = this.slots.get(trackId)
    return slot && (tap === 0 ? slot.before : slot.after)
  }
}
