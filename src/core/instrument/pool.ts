import { MAX_BLOCK_FRAMES, MAX_CHANNELS } from '../dsp'

/*
 * The buffers of a running graph (ADR-0005, ADR-0006): views of `MAX_BLOCK_FRAMES` frames into one `ArrayBuffer`, so a
 * WASM kernel (ADR-0013) can later take the buffers over by changing that one allocation. A buffer has one view per
 * channel, planar and one after the other, 1 to `MAX_CHANNELS` of them: the count the plan compiled for it (ADR-0006 rule 6).
 *
 * A plan (`plan.ts`) places every buffer in one of two regions: the graph's own, used once, and the voice region, used
 * once per voice. The pool is sized for one generation of the plan; I4 adds the second.
 */

/** Where a buffer lives: in the graph's region or in each voice's, its first frame there, and its channels. */
export interface PlanBuffer {
  readonly region: 'graph' | 'voice'
  /** In frames from the region's start; a multiple of `MAX_BLOCK_FRAMES`. */
  readonly offset: number
  /** 1 to `MAX_CHANNELS`. */
  readonly channels: number
}

/** Places buffers while a plan is compiled: each region grows by the buffers added to it. */
export class BufferTable {
  readonly buffers: PlanBuffer[] = []
  graphFrames = 0
  voiceFrames = 0

  /** Adds a buffer of `channels` channels (an integer, 1 to `MAX_CHANNELS`) and returns its index in `buffers`. */
  add(region: 'graph' | 'voice', channels: number): number {
    if (!Number.isInteger(channels) || channels < 1 || channels > MAX_CHANNELS) throw new RangeError(`a buffer has 1 to ${MAX_CHANNELS} channels, not ${channels}`)
    const offset = region === 'graph' ? this.graphFrames : this.voiceFrames
    if (region === 'graph') this.graphFrames += channels * MAX_BLOCK_FRAMES
    else this.voiceFrames += channels * MAX_BLOCK_FRAMES
    this.buffers.push({ region, offset, channels })
    return this.buffers.length - 1
  }
}

/** One `ArrayBuffer` holding the graph region, then one voice region per voice. */
export class BufferPool {
  readonly memory: ArrayBuffer

  constructor(
    private readonly graphFrames: number,
    private readonly voiceFrames: number,
    readonly voices: number,
  ) {
    this.memory = new ArrayBuffer((graphFrames + voiceFrames * voices) * Float32Array.BYTES_PER_ELEMENT)
  }

  /** Where `buffer` starts in the pool, in frames, for `voice` (ignored for a graph buffer). */
  private start(buffer: PlanBuffer, voice: number): number {
    return buffer.region === 'graph' ? buffer.offset : this.graphFrames + voice * this.voiceFrames + buffer.offset
  }

  /** One channel of a buffer; a channel past its last is its last (a mono buffer's every channel is its one). Allocates a view: for instantiating, not for per-block code. */
  channel(buffer: PlanBuffer, channel: number, voice = 0): Float32Array {
    const at = this.start(buffer, voice) + Math.min(channel, buffer.channels - 1) * MAX_BLOCK_FRAMES
    return new Float32Array(this.memory, at * Float32Array.BYTES_PER_ELEMENT, MAX_BLOCK_FRAMES)
  }

  /** Every channel of a buffer, one view each. */
  channels(buffer: PlanBuffer, voice = 0): Float32Array[] {
    return Array.from({ length: buffer.channels }, (_, channel) => this.channel(buffer, channel, voice))
  }
}
