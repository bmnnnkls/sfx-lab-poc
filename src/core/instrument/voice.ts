import { DEFAULT_TEMPO, MAX_BLOCK_FRAMES, type VoiceState, type TrackExpression } from '../dsp'
import { bentFrequencyAt } from '../midi'
import type { EffectiveDomain } from '../patch'
import { stageEffectiveKeys, readStageEffective, stageEffectiveCount } from './effective'
import { type RunningStage, resetStage, restartStage, runStage, setStageSample, stageReadouts } from './executor'
import { GLIDE_NOW, createGlide, glideStep } from './glide'

/** Below this peak level (about -80 dB) of its audio a released voice counts as silent. */
const SILENCE_LEVEL = 1e-4
/** A released voice must stay silent (or, with no audio path, its outputs into shared parameters still) this long before it is given up. */
const SILENT_SECONDS = 0.05
/** Safety net: free a released voice even if it never goes quiet (e.g. a patch with no envelope). */
const MAX_RELEASE_SECONDS = 10
/** How long a stolen voice fades out while the note that stole it starts in a spare voice (ADR-0007 rule 4). */
export const FADE_SECONDS = 0.003

/**
 * `Voice.level`'s fields. `PEAK`: what the steal compares (`measurePeak`), and a render's own peak on its way (`writePeak`).
 * `GATHERING`: the peak of the note's frames since the window being gathered started. `LAST_WINDOW`: the peak of the window before,
 * whole: a block's frames or more.
 */
const PEAK = 0
const GATHERING = 1
const LAST_WINDOW = 2

/** One note's worth of the patch's voice stage, plus the bookkeeping to know when it is done. */
export class Voice {
  active = false
  released = false
  pitch = -1
  /** Allocation order (the pool's count of note-ons when this voice's note started), used to steal the oldest voice and to find the newest (`VoicePool.newest`). */
  startedAt = 0
  /** The note's number: the run's note-on counter at its note-on (`VoiceRun`), what its own randomness derives from (ADR-0012 rule 1). */
  number = 0
  /**
   * Stolen and fading out (ADR-0007 rule 4): released, its note's identity given up, its sound added through a ramp to 0 over
   * `fadeFrames` (`Instrument.render`), then reset and kept as a spare. It counts as active, is never the newest and is never stolen
   * again.
   */
  fading = false
  /** Frames of the fade still to play. */
  fadeLeft = 0
  /** The fade's length in frames. */
  readonly fadeFrames: number
  /** It has rendered a frame since its note started: a victim that has not is cut, its note never having sounded. */
  rendered = false
  /** The note's pitch as it glides (`glide.ts`): now, its key, the rate. Written by the pool at a start or a legato change. */
  readonly glide = createGlide()
  /**
   * The peak of its note's audio over at least its last block's frames, held or released (`measurePeak` writes it into `level[0]`),
   * which the steal order compares among released voices (the Design: each released voice keeps its last block's peak); the fields
   * are `PEAK`, `GATHERING` and `LAST_WINDOW` above. A render can be a single frame (the engine splits a render at every note event),
   * and one frame of a loud voice near a zero crossing is no measure of its level. Cleared when a note starts, so a voice never
   * carries an old note's level; a note younger than a block is measured on the frames it has rendered.
   */
  readonly level = new Float64Array(3)
  /** The frames the window in `level[GATHERING]` has gathered: a window is whole at `MAX_BLOCK_FRAMES`. */
  private windowFrames = 0

  private readonly note: VoiceState = { frequency: 440, velocity: 0, gate: false, trigger: 0, pressure: 0, bend: 0 }
  /** The pitch, the wheel and its range, then the frequency (`bentFrequencyAt`); and the pressure. */
  private readonly bent = new Float64Array(4)
  /** Its audio: every channel of its Output nodes' inputs and of its `sum` boundary sources, each view once. */
  private readonly sinks: readonly Float32Array[]
  /** With no audio path, every channel of its `newestSources` as their bits, to tell when they stop moving; empty otherwise. */
  private readonly moving: readonly Int32Array[]
  /** Each of `moving`'s last frame in the last render, its bits. */
  private readonly lastBits: Int32Array
  /** Frames since the release that the voice was silent (with no audio path: its outputs held still). */
  private silentFrames = 0
  private releasedFrames = 0

  constructor(
    private readonly stage: RunningStage,
    /**
     * This voice's audible output, one view per channel added into the instrument's voice sum: the channels of each voice-stage
     * Output node's input, in the order the instrument pairs them with its voice sum's channels (a view may appear more than once:
     * a mono Output is heard in every channel of a wider sum).
     */
    readonly outputSources: readonly Float32Array[],
    /**
     * This voice's channels of each `sum` voice→shared boundary, in the plan's order and each boundary's channels in order, added
     * into the boundary's target channel by channel (ADR-0006 rule 4); a port that does not exist has none.
     */
    readonly boundarySources: readonly Float32Array[],
    /**
     * This voice's buffer of each `newest` boundary (into a shared node's parameter socket), one view per channel, in the plan's
     * order; null where the port does not exist. A wider one is downmixed into the boundary's one-channel target by the instrument.
     */
    readonly newestSources: ReadonlyArray<readonly Float32Array[] | null>,
    private readonly sampleRate: number,
    /** The track's wheel and pressure, read at every start and block: a held note follows the wheel. */
    private readonly expression?: Readonly<TrackExpression>,
  ) {
    // Whether the voice still sounds is decided by its audio alone: its Output nodes' inputs and what it adds into the shared stage's
    // inputs. Its outputs into shared parameters (`newestSources`) don't keep it alive (ADR-0004 "Voices and visibility"): an
    // envelope through a Map range rests above 0 and would hold a released voice, the newest, for the safety net's 10 s. Unless it
    // has no audio path at all: then it lives while they still move, so a released envelope that only modulates runs to its end.
    // Every channel counts: a voice panned hard right is silent in its first channel and still sounds.
    this.sinks = [...new Set([...outputSources, ...boundarySources])]
    this.moving = this.sinks.length > 0 ? [] : newestSources.flatMap((source) => source ?? []).map((source) => new Int32Array(source.buffer, source.byteOffset, source.length))
    this.lastBits = new Int32Array(this.moving.length)
    this.fadeFrames = Math.max(1, Math.round(FADE_SECONDS * sampleRate))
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

  /**
   * Starts a note: its key, its velocity, its order among the pool's note-ons and its number from the run's counter. The pool has
   * set `glide` before. The nodes keep their state (a reused voice's oscillators run on, a mono voice's envelope retriggers from its
   * level); a stolen one was `reset` first.
   */
  start(pitch: number, velocity: number, startedAt: number, number: number): void {
    this.active = true
    this.released = false
    this.pitch = pitch
    this.startedAt = startedAt
    this.number = number
    this.rendered = false
    this.express()
    this.note.velocity = velocity
    this.note.gate = true
    this.note.trigger++
    this.silentFrames = 0
    this.releasedFrames = 0
    // The level the steal compares is this note's: a mono restart or a voice reused after it ended starts it again.
    this.level.fill(0)
    this.windowFrames = 0
    // A note never glides in from where the last one left a parameter.
    restartStage(this.stage)
  }

  /** A legato change of note (ADR-0007 rule 1): the key, and the pitch through `glide` (set by the pool), and nothing else. */
  legato(pitch: number): void {
    this.pitch = pitch
  }

  release(): void {
    if (!this.active || this.released) return
    this.released = true
    this.note.gate = false
  }

  /** Stolen: released, and faded out over `fadeFrames` by the instrument, which then resets it (ADR-0007 rule 4). */
  fadeOut(): void {
    this.release()
    this.fading = true
    this.fadeLeft = this.fadeFrames
  }

  /**
   * Back to the just-created state without reallocating, for a stolen voice (ADR-0007 rule 4, ADR-0005 `reset`): every node
   * `reset()`, and the voice free and silent. A voice that ended by itself is not reset (its oscillators run on), so a render
   * without a steal stays as it was.
   */
  reset(): void {
    resetStage(this.stage)
    this.active = false
    this.released = false
    this.fading = false
    this.fadeLeft = 0
    this.rendered = false
    this.note.gate = false
    this.silentFrames = 0
    this.releasedFrames = 0
    this.windowFrames = 0
    this.level.fill(0)
    this.lastBits.fill(0)
  }

  /**
   * Writes the steal's "quietest" into `level[0]`: the peak of its note's audio over the window being gathered and the whole one
   * before it, at least its last block's frames once the note has rendered that many, the release in between or not (0 with no audio
   * path). Allocates nothing.
   */
  measurePeak(): void {
    const level = this.level
    const gathering = level[GATHERING] as number
    const last = level[LAST_WINDOW] as number
    level[PEAK] = gathering > last || gathering !== gathering ? gathering : last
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
    // The pitch where its glide is (the key itself when it does not glide, bit for bit).
    bent[0] = this.glide[GLIDE_NOW] as number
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

  /** Renders a block: the pitch is the glide's at the block's end, a constant for the block (ADR-0007 rule 2). */
  render(frames: number, tempo = DEFAULT_TEMPO): void {
    glideStep(this.glide, frames)
    this.express()
    const context = this.stage.context
    context.frames = frames
    context.tempo = tempo
    runStage(this.stage)
    if (frames > 0) this.rendered = true
    // A fading voice ends when its fade does (`Instrument.render`), not when it falls silent; it is never stolen again.
    if (this.fading) return
    // Held or released, its level for a steal (a scan of its audio, the one the silence check of a released voice reads).
    if (this.sinks.length > 0) this.gather(frames)
    if (this.released) this.checkFinished(frames)
    else if (this.moving.length > 0) this.stillFor(frames)
  }

  private checkFinished(frames: number): void {
    this.releasedFrames += frames
    let quiet: boolean
    // With an audio path, the render's peak, which `render` has just written (`gather`).
    if (this.sinks.length > 0) quiet = (this.level[PEAK] as number) < SILENCE_LEVEL
    else quiet = this.stillFor(frames)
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

  /**
   * The peak of the render's `frames` frames into `level[PEAK]` (`writePeak`), and into the window being gathered; a window that has
   * gathered a block's frames becomes the last whole one and a new one starts. Runs for every render of a sounding voice that is not
   * fading; an idle voice is not rendered.
   */
  private gather(frames: number): void {
    this.writePeak(frames)
    const level = this.level
    const peak = level[PEAK] as number
    if (peak > (level[GATHERING] as number) || peak !== peak) level[GATHERING] = peak
    this.windowFrames += frames
    if (this.windowFrames >= MAX_BLOCK_FRAMES) {
      level[LAST_WINDOW] = level[GATHERING] as number
      level[GATHERING] = 0
      this.windowFrames = 0
    }
  }

  /**
   * The peak of the first `frames` frames of its audio, written into `level[PEAK]` rather than returned, so no double is boxed on its
   * way out (the allocation probe's *steal* and *arp* scenes read one when it was returned).
   */
  private writePeak(frames: number): void {
    const sinks = this.sinks
    let peak = 0
    for (let s = 0; s < sinks.length; s++) {
      const sink = sinks[s] as Float32Array
      for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(sink[i] ?? 0))
    }
    this.level[PEAK] = peak
  }
}
