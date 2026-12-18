import { type Channels, MAX_BLOCK_FRAMES, type SendSink } from '../dsp'
import { type NonFiniteCount, sanitizeFrames } from '../instrument'

/** The channels of a slot in a layout nobody named: a stereo owner's. */
const STEREO = 2

/**
 * Where the tracks leave sound for the return tracks (or, on a second board, for the group buses), one slot per return
 * track or bus, as wide as its layout (two channels for a stereo one, one for a mono one). The engine clears it before every stretch of audio it mixes, tracks that send add to it (Send nodes, send
 * knobs; members their output), and a return track or bus reads its own channels as its input; the engine runs senders
 * before the returns they send to, so each slot is complete by then. A return reads its slot through `readFinite`, the send
 * board's sanitizing point (ADR-0003 "Safety"). What is added to a slot of another width than the source's is made to fit
 * (ADR-0006 rule 5, "where layouts meet"): a mono source is heard in both channels of a stereo slot, a stereo one is downmixed
 * into a mono slot (`(L + R) · 0.5`, the table's row).
 */
export class AudioBoard implements SendSink {
  private readonly slots = new Map<string, Channels>()
  /** Every channel of every slot, for `clear` to walk without an iterator. */
  private channelList: Float32Array[] = []

  /**
   * Keeps a slot per id in `ids`, of `channelsOf(id)` channels (two when absent), allocating here, not while rendering, and
   * forgets the rest. A slot whose width changed is made again, empty.
   */
  sync(ids: Iterable<string>, channelsOf: (id: string) => number = () => STEREO): void {
    const wanted = new Set(ids)
    for (const id of this.slots.keys()) if (!wanted.has(id)) this.slots.delete(id)
    for (const id of wanted) {
      const width = channelsOf(id)
      if (this.slots.get(id)?.length !== width) this.slots.set(id, Array.from({ length: width }, () => new Float32Array(MAX_BLOCK_FRAMES)))
    }
    this.channelList = [...this.slots.values()].flat()
  }

  /** A slot's channels (left and right for a stereo one), to mix into at offset 0; undefined when there is no such id. */
  channels(id: string): Channels | undefined {
    return this.slots.get(id)
  }

  /** Empties the first `frames` samples of every channel. */
  clear(frames: number): void {
    const channels = this.channelList
    for (let i = 0; i < channels.length; i++) (channels[i] as Float32Array).fill(0, 0, frames)
  }

  /** What has been sent to a return track so far (its channels), or undefined when there is no such return. */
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
    if (slot) for (let c = 0; c < slot.length; c++) count.frames += sanitizeFrames(slot[c] as Float32Array, frames)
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
    this.addInto(slot, source, scale, frames, 0)
  }

  add(trackId: string, source: Channels, amount: number, frames: number, offset = 0): void {
    const slot = this.slots.get(trackId)
    if (!slot || amount === 0) return
    this.addInto(slot, source, amount, frames, offset)
  }

  /**
   * `add`, the amount in `amount[0]`, through a fade's gain at each frame (`gains[offset + i]` for the source's frame `i`, the block's
   * frame it lands on): a send to a return track its sender is being blocked from or unblocked to (`SendGate`, I5 step 13). Where
   * a gain is 1 the frame is what `add` adds, bit for bit.
   */
  addFaded(trackId: string, source: Channels, amount: Float64Array, gains: Float64Array, frames: number, offset: number): void {
    const slot = this.slots.get(trackId)
    const scale = amount[0]!
    if (!slot || scale === 0) return
    const sourceLeft = source[0] as Float32Array
    if (slot.length === 1) {
      const into = slot[0] as Float32Array
      if (source.length > 1) {
        const sourceRight = source[1] as Float32Array
        for (let i = 0; i < frames; i++) into[offset + i] = (into[offset + i] as number) + Math.fround(((sourceLeft[i] as number) + (sourceRight[i] as number)) * 0.5) * scale * (gains[offset + i] as number)
      } else {
        for (let i = 0; i < frames; i++) into[offset + i] = (into[offset + i] as number) + (sourceLeft[i] as number) * scale * (gains[offset + i] as number)
      }
      return
    }
    const left = slot[0] as Float32Array, right = slot[1] as Float32Array
    const sourceRight = (source.length > 1 ? source[1] : sourceLeft) as Float32Array
    for (let i = 0; i < frames; i++) {
      const gain = gains[offset + i] as number
      left[offset + i] = (left[offset + i] as number) + (sourceLeft[i] as number) * scale * gain
      right[offset + i] = (right[offset + i] as number) + (sourceRight[i] as number) * scale * gain
    }
  }

  /** `source` times `scale` into `slot` from `offset`, widened or downmixed to the slot's channels (mono and stereo, the layouts a track has). */
  private addInto(slot: Channels, source: Channels, scale: number, frames: number, offset: number): void {
    const sourceLeft = source[0] as Float32Array
    if (slot.length === 1) {
      const into = slot[0] as Float32Array
      if (source.length > 1) {
        const sourceRight = source[1] as Float32Array
        for (let i = 0; i < frames; i++) into[offset + i] = (into[offset + i] as number) + Math.fround(((sourceLeft[i] as number) + (sourceRight[i] as number)) * 0.5) * scale
      } else {
        for (let i = 0; i < frames; i++) into[offset + i] = (into[offset + i] as number) + (sourceLeft[i] as number) * scale
      }
      return
    }
    const left = slot[0] as Float32Array, right = slot[1] as Float32Array
    // A mono source is added to both channels.
    const sourceRight = (source.length > 1 ? source[1] : sourceLeft) as Float32Array
    for (let i = 0; i < frames; i++) {
      left[offset + i] = (left[offset + i] as number) + (sourceLeft[i] as number) * scale
      right[offset + i] = (right[offset + i] as number) + (sourceRight[i] as number) * scale
    }
  }
}
