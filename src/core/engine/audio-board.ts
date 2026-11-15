import { type Channels, MAX_BLOCK_FRAMES, type SendSink } from '../dsp'
import { type NonFiniteCount, sanitizeFrames } from '../instrument'

/**
 * Where the tracks leave sound for the return tracks (or, on a second board, for the group buses), two channels per return
 * track or bus. The engine clears it before every stretch of audio it mixes, tracks that send add to it (Send nodes, send
 * knobs; members their output), and a return track or bus reads its own channels as its input; the engine runs senders
 * before the returns they send to, so each slot is complete by then. A return reads its slot through `readFinite`, the send
 * board's sanitizing point (ADR-0003 "Safety").
 */
export class AudioBoard implements SendSink {
  private readonly slots = new Map<string, Channels>()
  /** Every channel of every slot, for `clear` to walk without an iterator. */
  private channelList: Float32Array[] = []

  /** Keeps one pair of channels per id in `ids` (allocating here, not while rendering) and forgets the rest. */
  sync(ids: Iterable<string>): void {
    const wanted = new Set(ids)
    for (const id of this.slots.keys()) if (!wanted.has(id)) this.slots.delete(id)
    for (const id of wanted) if (!this.slots.has(id)) this.slots.set(id, [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)])
    this.channelList = [...this.slots.values()].flat()
  }

  /** A slot's left and right channels, to mix into at offset 0; undefined when there is no such id. */
  channels(id: string): Channels | undefined {
    return this.slots.get(id)
  }

  /** Empties the first `frames` samples of every channel. */
  clear(frames: number): void {
    const channels = this.channelList
    for (let i = 0; i < channels.length; i++) (channels[i] as Float32Array).fill(0, 0, frames)
  }

  /** What has been sent to a return track so far (its two channels), or undefined when there is no such return. */
  read(trackId: string): Channels | undefined {
    return this.slots.get(trackId)
  }

  /**
   * `read`, with the slot's first `frames` made finite first (ADR-0003 "Safety": a send's board): a frame a Send node or a send
   * knob left non-finite is replaced by 0 and counted into `count`, so the return track's graph never reads one. A finite frame
   * is not written to. The engine mixes a return after every track that sends to it, so the slot is complete here.
   */
  readFinite(trackId: string, frames: number, count: NonFiniteCount): Channels | undefined {
    const slot = this.slots.get(trackId)
    if (slot) count.frames += sanitizeFrames(slot[0] as Float32Array, frames) + sanitizeFrames(slot[1] as Float32Array, frames)
    return slot
  }

  /**
   * `add` at offset 0 with the amount in `amount[0]`: the send knobs' path, whose amount is worked out every block (a double
   * passed to a call that isn't inlined is boxed). The same arithmetic.
   */
  addAmount(trackId: string, source: Channels, amount: Float64Array, frames: number): void {
    const slot = this.slots.get(trackId)
    const scale = amount[0]!
    if (!slot || scale === 0) return
    const left = slot[0] as Float32Array, right = slot[1] as Float32Array
    // A mono source is added to both channels.
    const sourceLeft = source[0] as Float32Array
    const sourceRight = (source.length > 1 ? source[1] : sourceLeft) as Float32Array
    for (let i = 0; i < frames; i++) {
      left[i] = (left[i] as number) + (sourceLeft[i] as number) * scale
      right[i] = (right[i] as number) + (sourceRight[i] as number) * scale
    }
  }

  add(trackId: string, source: Channels, amount: number, frames: number, offset = 0): void {
    const slot = this.slots.get(trackId)
    if (!slot || amount === 0) return
    const left = slot[0] as Float32Array, right = slot[1] as Float32Array
    const sourceLeft = source[0] as Float32Array
    const sourceRight = (source.length > 1 ? source[1] : sourceLeft) as Float32Array
    for (let i = 0; i < frames; i++) {
      left[offset + i] = (left[offset + i] as number) + (sourceLeft[i] as number) * amount
      right[offset + i] = (right[offset + i] as number) + (sourceRight[i] as number) * amount
    }
  }
}
