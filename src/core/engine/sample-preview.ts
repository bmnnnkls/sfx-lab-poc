import { type SampleData, channelAt, frameCount } from '../sample'
import type { PreviewStatus } from './status'

/** What part of a sample a preview plays: frames `from` up to `to`, once or looping. The whole sample by default. */
export interface PreviewRange {
  readonly from?: number
  readonly to?: number
  readonly loop?: boolean
}

/** Where `readBetween` reads (`INDEX`, `NEXT`, `FRACTION`) and what it gives (`VALUE`), in one array the preview reuses. */
const INDEX = 0
const NEXT = 1
const FRACTION = 2
const VALUE = 3

/**
 * `channel`'s value `between[FRACTION]` of the way from frame `between[INDEX]` to `between[NEXT]`, into `between[VALUE]`. A
 * small function the reads inline into, its numbers in a typed array: in the engine's `render`, which the preview is inlined
 * into, `channelAt` stays a call, and a double returned from a call is boxed (four a frame).
 */
const readBetween = (sample: SampleData, channel: 0 | 1, between: Float64Array): void => {
  const a = channelAt(sample, channel, between[INDEX]!)
  const b = channelAt(sample, channel, between[NEXT]!)
  between[VALUE] = a + (b - a) * between[FRACTION]!
}

/** Plays one sample straight to the master output so a user can audition it. Not part of any track. */
export class SamplePreview {
  private sample: SampleData | null = null
  private read = 0
  private from = 0
  private to = 0
  private loop = false
  private readonly between = new Float64Array(4)

  constructor(
    private readonly sampleRate: number,
    private readonly level = 0.8,
  ) {}

  start(sample: SampleData, { from = 0, to, loop = false }: PreviewRange = {}): void {
    const length = frameCount(sample)
    const start = Math.max(0, Math.min(length, Math.floor(from)))
    const end = Math.max(start, Math.min(length, Math.floor(to ?? length)))
    this.sample = end > start ? sample : null
    this.from = start
    this.to = end
    this.loop = loop
    this.read = start
  }

  stop(): void {
    this.sample = null
  }

  /** The sample playing and the frame it has reached, or null when nothing is. */
  position(): PreviewStatus | null {
    return this.sample ? { sampleId: this.sample.id, frame: Math.floor(this.read) } : null
  }

  /** Adds the next `left.length` samples of the preview into the stereo buffers: each channel to its side, mono to both. */
  mixInto(left: Float32Array, right: Float32Array): void {
    const sample = this.sample
    if (!sample) return
    const speed = sample.sampleRate / this.sampleRate
    const { from, to, loop } = this

    for (let i = 0; i < left.length; i++) {
      if (this.read >= to) {
        if (!loop) {
          this.sample = null
          return
        }
        this.read = from + ((this.read - to) % (to - from))
      }
      const index = Math.floor(this.read)
      const between = this.between
      between[FRACTION] = this.read - index
      // A loop's last frame leads back into its first, so the seam is continuous.
      between[INDEX] = index
      between[NEXT] = loop && index + 1 >= to ? from : index + 1
      readBetween(sample, 0, between)
      left[i] = (left[i] ?? 0) + between[VALUE]! * this.level
      readBetween(sample, 1, between)
      right[i] = (right[i] ?? 0) + between[VALUE]! * this.level
      this.read += speed
    }
  }
}
