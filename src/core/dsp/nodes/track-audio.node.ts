import { clamp } from '../../shared'
import { MAX_BLOCK_FRAMES } from '../block'
import { RIGHT, STEREO_FRAMES } from '../stereo'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, ParamFrame, ParamSpecV2, ProcessContextV2, SignalTaps } from '../types'

export const TRACK_AUDIO_TYPE = 'trackAudio'

/** Where a Track audio node takes the other track's sound from. */
const TAPS = ['before its effects', 'after its effects'] as const

const TAP: ParamSpecV2 = { id: 'tap', label: 'Take', min: 0, max: TAPS.length - 1, default: 1, step: 1, options: TAPS, smoothMs: 0 }

/**
 * Another track's sound as a source in this graph, before or after that track's own effects (both before its fader, so a
 * track turned all the way down can still be taken). The mirror of Track notes: use it for a parallel chain, or to
 * modulate with another track (wire it into a Gain's CV). Silent with no track chosen, and in a graph that cannot see
 * other tracks. The tap is held inside its range, and a value that is not a finite number keeps the last one.
 */
class TrackAudio implements DspNodeV2 {
  private tap = TAP.default
  private trackId: string | null = null
  /** A copy of the tapped buffer, made each whole block, and its two channels as views: all made here, none in `process`. */
  private readonly scratch = new Float32Array(STEREO_FRAMES)
  private readonly scratchLeft = this.scratch.subarray(0, MAX_BLOCK_FRAMES)
  private readonly scratchRight = this.scratch.subarray(RIGHT, STEREO_FRAMES)

  reset(): void {
    this.tap = TAP.default
  }

  setTrack(trackId: string | null): void {
    this.trackId = trackId
  }

  /** The stereo buffer of the chosen track at `tap`, or undefined when there is none (or it is not stereo). */
  private source(taps: SignalTaps | undefined, tap: number): Float32Array | undefined {
    const source = this.trackId === null ? undefined : taps?.read(this.trackId, tap)
    return source?.length === STEREO_FRAMES ? source : undefined
  }

  process({ frames, taps }: ProcessContextV2, io: NodeIO, { values, buffers }: ParamFrame): void {
    const value = values[0] as number
    if (Number.isFinite(value)) this.tap = clamp(value, TAP.min, TAP.max)
    const channels = io.outputs[0]
    const left = channels?.[0]
    const right = channels?.[1]
    if (!left || !right) return
    const buffer = buffers[0]
    if (!buffer) {
      const source = this.source(taps, Math.round(this.tap))
      if (!source) {
        left.fill(0, 0, frames)
        right.fill(0, 0, frames)
      } else if (frames === MAX_BLOCK_FRAMES && left.length === MAX_BLOCK_FRAMES && right.length === MAX_BLOCK_FRAMES) {
        // A whole block: the planar source copied whole into the scratch, then each half into its channel (block copies,
        // and no view made here).
        const scratch = this.scratch
        scratch.set(source)
        left.set(this.scratchLeft)
        right.set(this.scratchRight)
      } else {
        for (let i = 0; i < frames; i++) {
          left[i] = source[i] as number
          right[i] = source[RIGHT + i] as number
        }
      }
      return
    }
    // Under a curve the tap may change from frame to frame: each frame is read from the tap it has then, the source looked
    // up again only when the tap does.
    let tap = -1
    let source: Float32Array | undefined
    for (let i = 0; i < frames; i++) {
      const at = buffer[i] as number
      if (Number.isFinite(at)) this.tap = clamp(at, TAP.min, TAP.max)
      const rounded = Math.round(this.tap)
      if (rounded !== tap) {
        tap = rounded
        source = this.source(taps, rounded)
      }
      left[i] = source ? (source[i] as number) : 0
      right[i] = source ? (source[RIGHT + i] as number) : 0
    }
  }
}

export const trackAudioNode: NodeDefinitionV2 = {
  type: TRACK_AUDIO_TYPE,
  label: 'Track audio',
  inputs: [],
  // Two channels, until I3a's layouts (ADR-0006).
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio', channels: 2 }],
  params: [TAP],
  insertOnly: true,
  usesTrack: 'audio',
  channels: 'layout',
  // It reads another track: never dormant, so that track's sound is always taken when it is there (ADR-0008).
  sideEffects: true,
  create: () => new TrackAudio(),
}
