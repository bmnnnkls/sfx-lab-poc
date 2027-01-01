import { MAX_BLOCK_FRAMES, MAX_CHANNELS } from '../dsp'

/*
 * The buffers of a running graph (ADR-0005, ADR-0006): views of `MAX_BLOCK_FRAMES` frames into one `ArrayBuffer`, so a
 * WASM kernel (ADR-0013) can later take the buffers over by changing that one allocation. A buffer has one view per
 * channel, planar and one after the other, 1 to `MAX_CHANNELS` of them: the count the plan compiled for it (ADR-0006 rule 6).
 *
 * A plan (`plan.ts`) places every buffer in one of two regions: the graph's own, used once, and the voice region, used
 * once per copy of the voice stage: per voice, once per unison lane (ADR-0007 rule 3). An instrument with more than one lane places
 * a third kind beside each voice's lanes: the `lanes` region, the voice's sums of its lanes (one per sink and `sum` boundary), used
 * once per voice. The pool is sized for one plan: a new plan is built in a pool of its own beside the running one, and the old pool
 * is dropped when the new graph is installed (ADR-0005 "Engine side", ADR-0010 rule 2).
 *
 * The layout: the graph region, then per voice its lanes' voice regions one after the other and its `lanes` region. With one lane
 * and no `lanes` region it is the graph region and one voice region per voice, as it always was.
 */

/** Where a buffer lives: in the graph's region, in each copy of the voice stage's, or in each voice's sums of its lanes; its first frame there, and its channels. */
export interface PlanBuffer {
  readonly region: 'graph' | 'voice' | 'lanes'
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

  /** The frames of a voice's `lanes` region: the buffers its lanes are summed into (`Instrument`, with more than one lane). */
  laneSumFrames = 0

  /** Adds a buffer of `channels` channels (an integer, 1 to `MAX_CHANNELS`) and returns its index in `buffers`. */
  add(region: 'graph' | 'voice' | 'lanes', channels: number): number {
    if (!Number.isInteger(channels) || channels < 1 || channels > MAX_CHANNELS) throw new RangeError(`a buffer has 1 to ${MAX_CHANNELS} channels, not ${channels}`)
    const offset = region === 'graph' ? this.graphFrames : region === 'voice' ? this.voiceFrames : this.laneSumFrames
    if (region === 'graph') this.graphFrames += channels * MAX_BLOCK_FRAMES
    else if (region === 'voice') this.voiceFrames += channels * MAX_BLOCK_FRAMES
    else this.laneSumFrames += channels * MAX_BLOCK_FRAMES
    this.buffers.push({ region, offset, channels })
    return this.buffers.length - 1
  }

  /**
   * Lays the buffers of each group over one another (all of one region, the group as wide as its widest), and the `graph` and `voice`
   * regions anew without the gaps that leaves, in the same order. What is written to one of a group is in the others, so nothing may read
   * any of them. For a table nothing has made views of yet.
   */
  share(groups: ReadonlyArray<readonly number[]>): void {
    if (groups.length === 0) return
    const width = new Map<number, number>()
    const over = new Map<number, number>()
    for (const group of groups) {
      const first = Math.min(...group)
      width.set(first, Math.max(...group.map((index) => (this.buffers[index] as PlanBuffer).channels)))
      for (const index of group) if (index !== first) over.set(index, first)
    }
    this.graphFrames = 0
    this.voiceFrames = 0
    this.buffers.forEach((buffer, index) => {
      if (buffer.region === 'lanes') return
      const shared = over.get(index)
      if (shared !== undefined) {
        this.buffers[index] = { ...buffer, offset: (this.buffers[shared] as PlanBuffer).offset }
        return
      }
      const frames = (width.get(index) ?? buffer.channels) * MAX_BLOCK_FRAMES
      this.buffers[index] = { ...buffer, offset: buffer.region === 'graph' ? this.graphFrames : this.voiceFrames }
      if (buffer.region === 'graph') this.graphFrames += frames
      else this.voiceFrames += frames
    })
  }
}

/** One `ArrayBuffer` per graph, holding the graph region, then per voice its lanes' voice regions and its `lanes` region. */
export class BufferPool {
  readonly memory: ArrayBuffer
  /** Frames from one voice's first lane to the next voice's: its lanes' regions and its sums. */
  private readonly stride: number

  constructor(
    private readonly graphFrames: number,
    private readonly voiceFrames: number,
    readonly voices: number,
    /** Copies of the voice stage per voice, its unison lanes (ADR-0007 rule 3): 1 without unison. */
    readonly lanes = 1,
    /** The frames of a voice's `lanes` region (`BufferTable` lays it out); 0 with one lane, which sums nothing. */
    readonly laneSumFrames = 0,
  ) {
    this.stride = voiceFrames * lanes + laneSumFrames
    this.memory = new ArrayBuffer((graphFrames + this.stride * voices) * Float32Array.BYTES_PER_ELEMENT)
  }

  /**
   * Where `buffer` starts in the pool, in frames: a graph buffer's one place; a voice buffer's in copy `copy` of the voice stage
   * (lane `copy % lanes` of voice `copy / lanes`, so without unison the voice itself); a `lanes` buffer's in voice `copy`.
   */
  private start(buffer: PlanBuffer, copy: number): number {
    if (buffer.region === 'graph') return buffer.offset
    if (buffer.region === 'lanes') return this.graphFrames + copy * this.stride + this.voiceFrames * this.lanes + buffer.offset
    const lanes = this.lanes
    const voice = Math.floor(copy / lanes)
    return this.graphFrames + voice * this.stride + (copy - voice * lanes) * this.voiceFrames + buffer.offset
  }

  /**
   * One channel of a buffer; a channel past its last is its last (a mono buffer's every channel is its one). `copy` is the copy of
   * the voice stage for a voice buffer (`voice × lanes + lane`), the voice for a `lanes` one. Allocates a view: for instantiating,
   * not for per-block code.
   */
  channel(buffer: PlanBuffer, channel: number, copy = 0): Float32Array {
    const at = this.start(buffer, copy) + Math.min(channel, buffer.channels - 1) * MAX_BLOCK_FRAMES
    return new Float32Array(this.memory, at * Float32Array.BYTES_PER_ELEMENT, MAX_BLOCK_FRAMES)
  }

  /** Every channel of a buffer, one view each. */
  channels(buffer: PlanBuffer, copy = 0): Float32Array[] {
    return Array.from({ length: buffer.channels }, (_, channel) => this.channel(buffer, channel, copy))
  }
}
