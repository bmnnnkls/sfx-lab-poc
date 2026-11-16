import { DEFAULT_TEMPO, type DownmixMatrix, type VoiceState, type TrackExpression, downmixInto } from '../dsp'
import { bentFrequencyAt } from '../midi'
import type { EffectiveDomain } from '../patch'
import { stageEffectiveKeys, readStageEffective, stageEffectiveCount } from './effective'
import { type RunningStage, restartStage, runStage, setStageSample, stageReadouts } from './executor'

/** Below this peak level (about -80 dB) of its audio a released voice counts as silent. */
const SILENCE_LEVEL = 1e-4
/** A released voice must stay silent (or, with no audio path, its outputs into shared parameters still) this long before it is given up. */
const SILENT_SECONDS = 0.05
/** Safety net: free a released voice even if it never goes quiet (e.g. a patch with no envelope). */
const MAX_RELEASE_SECONDS = 10

/**
 * A voice output wider than the one-channel voice→shared boundary it crosses: its channels, downmixed by the table into a
 * buffer of the voice's own (ADR-0006 rule 3), which the boundary then reads in place of the output's first channel.
 */
export interface BoundaryDownmix {
  readonly matrix: DownmixMatrix
  readonly inputs: readonly Float32Array[]
  readonly outputs: readonly Float32Array[]
}

/** One note's worth of the patch's voice stage, plus the bookkeeping to know when it is done. */
export class Voice {
  active = false
  released = false
  pitch = -1
  /** Allocation order (the pool's count of note-ons when this voice's note started), used to steal the oldest voice and to find the newest (`VoicePool.newest`). */
  startedAt = 0

  private readonly note: VoiceState = { frequency: 440, velocity: 0, gate: false, trigger: 0, pressure: 0, bend: 0 }
  /** The pitch, the wheel and its range, then the frequency (`bentFrequencyAt`); and the pressure. */
  private readonly bent = new Float64Array(4)
  /** Its audio: its Output nodes' inputs and its `sum` boundary sources. */
  private readonly sinks: readonly Float32Array[]
  /** With no audio path, its `newestSources` as their bits, to tell when they stop moving; empty otherwise. */
  private readonly moving: readonly Int32Array[]
  /** Each of `moving`'s last frame in the last render, its bits. */
  private readonly lastBits: Int32Array
  /** Frames since the release that the voice was silent (with no audio path: its outputs held still). */
  private silentFrames = 0
  private releasedFrames = 0

  constructor(
    private readonly stage: RunningStage,
    /** This voice's audible output: the input of each voice-stage Output node (its first channel). */
    readonly outputSources: readonly Float32Array[],
    /** This voice's buffer of each `sum` voice→shared boundary, in the plan's order; null where the port does not exist. */
    readonly boundarySources: ReadonlyArray<Float32Array | null>,
    /** This voice's buffer of each `newest` boundary (into a shared node's parameter socket), in the plan's order; null where the port does not exist. */
    readonly newestSources: ReadonlyArray<Float32Array | null>,
    private readonly sampleRate: number,
    /** The track's wheel and pressure, read at every start and block: a held note follows the wheel. */
    private readonly expression?: Readonly<TrackExpression>,
    /** The boundary sources wider than one channel, downmixed after each block (their `outputs` are in the two lists above). */
    private readonly downmixes: readonly BoundaryDownmix[] = [],
  ) {
    // Whether the voice still sounds is decided by its audio alone: its Output nodes' inputs and what it adds into the shared stage's
    // inputs. Its outputs into shared parameters (`newestSources`) don't keep it alive (ADR-0004 "Voices and visibility"): an
    // envelope through a Map range rests above 0 and would hold a released voice, the newest, for the safety net's 10 s. Unless it
    // has no audio path at all: then it lives while they still move, so a released envelope that only modulates runs to its end.
    this.sinks = [...outputSources, ...boundarySources.filter((source): source is Float32Array => source !== null)]
    this.moving = this.sinks.length > 0 ? [] : newestSources.filter((source): source is Float32Array => source !== null).map((source) => new Int32Array(source.buffer, source.byteOffset, source.length))
    this.lastBits = new Int32Array(this.moving.length)
    stage.context.voice = this.note
  }

  /** The latest value of this voice's indicators. */
  readouts(into: Record<string, number>): void {
    stageReadouts(this.stage, into)
  }

  /** How many parameters of this voice's stage a wire moves (`effective.ts`). */
  effectiveCount(): number {
    return stageEffectiveCount(this.stage)
  }

  effectiveKeys(domain: EffectiveDomain, into: string[]): void {
    stageEffectiveKeys(this.stage, domain, into)
  }

  /** This voice's moved parameters after its last block, written into `into` from `offset`; returns the offset after them. */
  readEffective(into: Float32Array, offset: number): number {
    return readStageEffective(this.stage, into, offset)
  }

  start(pitch: number, velocity: number, startedAt: number): void {
    this.active = true
    this.released = false
    this.pitch = pitch
    this.startedAt = startedAt
    this.express()
    this.note.velocity = velocity
    this.note.gate = true
    this.note.trigger++
    this.silentFrames = 0
    this.releasedFrames = 0
    // A note never glides in from where the last one left a parameter.
    restartStage(this.stage)
  }

  release(): void {
    if (!this.active || this.released) return
    this.released = true
    this.note.gate = false
  }

  setSample(nodeId: string, sampleId: string | null): void {
    setStageSample(this.stage, nodeId, sampleId)
  }

  /** Takes the track's wheel and pressure: the frequency is the pitch bent by the wheel. */
  private express(): void {
    // Each field read in a branch of its own, not `?.`/`??`: a number that is either a field or 0 from a missing expression is
    // boxed, every block, once the wheel or pressure holds a fraction (ADR-0005 rule 1). The frequency is worked out in place.
    const expression = this.expression
    const note = this.note
    const bent = this.bent
    bent[0] = this.pitch
    if (expression !== undefined) {
      bent[1] = expression.bend
      bent[2] = expression.bendRange
      bent[3] = expression.pressure
    } else {
      bent[1] = 0
      bent[2] = 0
      bent[3] = 0
    }
    note.bend = bent[1]!
    note.pressure = bent[3]!
    bentFrequencyAt(bent)
    note.frequency = bent[0]!
  }

  render(frames: number, tempo = DEFAULT_TEMPO): void {
    this.express()
    const context = this.stage.context
    context.frames = frames
    context.tempo = tempo
    runStage(this.stage)
    const downmixes = this.downmixes
    for (let d = 0; d < downmixes.length; d++) {
      const downmix = downmixes[d] as BoundaryDownmix
      downmixInto(downmix.matrix, downmix.inputs, downmix.outputs, frames)
    }
    if (this.released) this.checkFinished(frames)
    else if (this.moving.length > 0) this.stillFor(frames)
  }

  private checkFinished(frames: number): void {
    this.releasedFrames += frames
    const quiet = this.sinks.length > 0 ? this.peak(frames) < SILENCE_LEVEL : this.stillFor(frames)
    this.silentFrames = quiet ? this.silentFrames + frames : 0

    const silentLongEnough = this.silentFrames >= this.sampleRate * SILENT_SECONDS
    const releasedTooLong = this.releasedFrames >= this.sampleRate * MAX_RELEASE_SECONDS
    if (silentLongEnough || releasedTooLong) this.active = false
  }

  /**
   * Whether every output into a shared parameter held still through the render, bit for bit, from the last render's last frame on;
   * keeps each one's last frame for the next. Without frames, nothing moved.
   */
  private stillFor(frames: number): boolean {
    if (frames <= 0) return true
    const moving = this.moving
    const lastBits = this.lastBits
    let still = true
    for (let s = 0; s < moving.length; s++) {
      const bits = moving[s] as Int32Array
      let previous = lastBits[s] as number
      for (let i = 0; i < frames; i++) {
        const current = bits[i] as number
        if (current !== previous) still = false
        previous = current
      }
      lastBits[s] = previous
    }
    return still
  }

  private peak(frames: number): number {
    let peak = 0
    for (const sink of this.sinks) {
      for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(sink[i] ?? 0))
    }
    return peak
  }
}
