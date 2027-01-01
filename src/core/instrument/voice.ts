import {
  AGE,
  BEND,
  BEND_DONE,
  BEND_FROM,
  DEFAULT_TEMPO,
  FREQUENCY,
  GATE,
  GLIDED,
  LANE,
  MAX_BLOCK_FRAMES,
  NOTE,
  OFFSET,
  OFFSET_DONE,
  OFFSET_FROM,
  PITCH,
  PITCH_DONE,
  PITCH_FROM,
  PRESSURE,
  PRESSURE_DONE,
  PRESSURE_FROM,
  RAMP_FRAMES,
  RANDOM,
  SLIDE,
  SLIDE_DONE,
  SLIDE_FROM,
  TRIGGER,
  type TrackExpression,
  VELOCITY,
  VELOCITY_DONE,
  VELOCITY_FROM,
  VOICE_FACTS,
  type VoiceState,
  noteRandomInto,
} from '../dsp'
import type { EffectiveDomain } from '../patch'
import { stageEffectiveKeys, readStageEffective, stageEffectiveCount } from './effective'
import { type RunningStage, resetStage, restartStage, runStage, setStageSample, stageReadouts } from './executor'
import { GLIDE_NOW, GLIDE_RATE, GLIDE_TARGET, createGlide, glideStep } from './glide'
import { type LaneSum, Lanes, NO_UNISON } from './lanes'
import { VoiceSilence } from './voice-silence'

/** Below this peak level (about -80 dB) of its audio a released voice counts as silent. */
const SILENCE_LEVEL = 1e-4
/** A released voice must stay silent (or, with no audio path, its outputs into shared parameters still) this long before it is given up. */
const SILENT_SECONDS = 0.05
/** Safety net: free a released voice even if it never goes quiet (e.g. a patch with no envelope). */
const MAX_RELEASE_SECONDS = 10
/** How long a stolen voice fades out while the note that stole it starts in a spare voice (ADR-0007 rule 4). */
export const FADE_SECONDS = 0.003
/** The track's CC that is a note's `slide` until MPE fills it per note (ADR-0007 rule 6): 74, the CC MPE uses for it. */
export const SLIDE_CC = 74

/**
 * The ramping facts, in the order `next` holds their new targets: each one's target, where its ramp started, its frames played. The
 * pitch is two of them (`voice-facts.ts`): the glided key (`GLIDED`) and its offset (`OFFSET`: bend times range plus the lane's detune),
 * which the Note node adds; the offset's target is the lane's own, worked out per lane, not kept in `next`.
 */
const RAMPED = Uint8Array.of(GLIDED, VELOCITY, PRESSURE, BEND, SLIDE, OFFSET)
const RAMPED_FROM = Uint8Array.of(PITCH_FROM, VELOCITY_FROM, PRESSURE_FROM, BEND_FROM, SLIDE_FROM, OFFSET_FROM)
const RAMPED_DONE = Uint8Array.of(PITCH_DONE, VELOCITY_DONE, PRESSURE_DONE, BEND_DONE, SLIDE_DONE, OFFSET_DONE)
/** `next`'s places. */
const NEXT_PITCH = 0
const NEXT_VELOCITY = 1
const NEXT_PRESSURE = 2
const NEXT_BEND = 3
const NEXT_SLIDE = 4
const NEXT_OFFSET = 5
/** A module local: an imported constant read in a hot path boxes (`gotchas.md`). */
const RAMP = RAMP_FRAMES
const STEP = 1 / RAMP_FRAMES
/** Frames a glide's arrival may be past a whole number and still count as it (`advanceFacts`): far above a quotient's rounding, far below a frame. */
const ARRIVAL_SLACK = 1e-6

/**
 * `Voice.level`'s fields. `PEAK`: what the steal compares (`measurePeak`), and a render's own peak on its way (`writePeak`).
 * `GATHERING`: the peak of the note's frames since the window being gathered started. `LAST_WINDOW`: the peak of the window before,
 * whole: a block's frames or more.
 */
const PEAK = 0
const GATHERING = 1
const LAST_WINDOW = 2

/**
 * One note's worth of the patch's voice stage, once per unison lane (ADR-0007 rule 3), plus the bookkeeping to know when it is done.
 * One note-on, release, steal and reset covers every lane. Lane 0 is the centre (`lanes.ts`): what the readouts, the effective values,
 * the `newest` boundaries and the check of a voice without an audio path read, and with one lane the voice as it always was.
 */
export class Voice {
  active = false
  released = false
  pitch = -1
  /** Allocation order (the pool's count of note-ons when this voice's note started), used to steal the oldest voice and to find the newest (`VoicePool.newest`). */
  startedAt = 0
  /** The note's number: the run's note-on counter at its note-on (`VoiceRun`), what its own randomness derives from (ADR-0012 rule 1). */
  number = 0
  /** How many notes it has started from silence (a mono restart is none): which voice a `newest` boundary's readers follow (`followBoundary`). */
  starts = 0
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
   * are `PEAK`, `GATHERING` and `LAST_WINDOW` above. A render can be a single frame (an instrument splits its block at its own note events, and a host may render one frame),
   * and one frame of a loud voice near a zero crossing is no measure of its level. Cleared when a note starts, so a voice never
   * carries an old note's level; a note younger than a block is measured on the frames it has rendered.
   */
  readonly level = new Float64Array(3)
  /** The frames the window in `level[GATHERING]` has gathered: a window is whole at `MAX_BLOCK_FRAMES`. */
  private windowFrames = 0

  /**
   * Its facts (`dsp/voice-facts.ts`), one array per lane, each its lane's stage's `ProcessContext.voice`: written before each render
   * (`render`), the ramping ones as their target, where their running ramp started and its frames played. A lane's differ from lane
   * 0's only in its pitch (its detune added), its frequency, its random value and its position (`LANE`).
   */
  readonly laneFacts: readonly VoiceState[]
  /** The lanes' stages, lane 0 first. */
  private readonly stages: readonly RunningStage[]
  /** Lane 0's stage. */
  private readonly stage: RunningStage
  /** The ramping facts' new targets as a render works them out (`express`), in `RAMPED`'s order, before they are compared. */
  private readonly next = new Float64Array(RAMPED.length)
  /** The wheel's range, read from the expression into an element: a field that is either the expression's or 0 is boxed. */
  private readonly range = new Float64Array(1)
  /** The note's velocity as it came with its note-on, kept in an element: `VELOCITY` ramps to it. */
  private readonly velocity = new Float64Array(1)
  /**
   * Where the glide was after the last render (`glide[GLIDE_NOW]` then), kept in an element: a carried start whose glide begins
   * there goes on along the pitch's ramp (`advanceFacts`), a same-key retrigger after its glide arrived among them.
   */
  private readonly glideLeft = new Float64Array(1)
  /** Frames rendered since the note started: `AGE` is this at a render's first frame, in seconds. */
  private ageFrames = 0
  /**
   * A note started or a legato change came since the last render: the next render starts the pitch at the note's own pitch where its
   * glide is (a new key is a step, as a key always was), and, unless `carried`, every other ramping fact at the note's own value.
   */
  private fresh = false
  /**
   * The velocity, pressure, bend and slide go on from where the sounding note's are (a mono retrigger, a legato change), so a new
   * target ramps there rather than steps: an envelope that restarts from its level does not hide a velocity that steps on a gain (the
   * owner's call after I3b step 2's review), and the track's wheel goes on where it was.
   */
  private carried = false
  /** Its audio: every channel of its Output nodes' inputs and of its `sum` boundary sources, each view once. */
  private readonly sinks: readonly Float32Array[]
  /** Per view of `sinks`, its buffer's place in `silence`, −1 for none. */
  private readonly sinkBuffers: Int32Array
  /** With no audio path, every channel of its `newestSources` as their bits, to tell when they stop moving; empty otherwise. */
  private readonly moving: readonly Int32Array[]
  /** Each of `moving`'s last frame in the last render, its bits. */
  private readonly lastBits: Int32Array
  /** Frames since the release that the voice was silent (with no audio path: its outputs held still). */
  private silentFrames = 0
  private releasedFrames = 0

  constructor(
    /** One stage per lane, lane 0 first: one without unison. */
    stages: readonly RunningStage[],
    /**
     * This voice's audible output, one view per channel added into the instrument's voice sum: the channels of each voice-stage
     * Output node's input, in the order the instrument pairs them with its voice sum's channels (a view may appear more than once:
     * a mono Output is heard in every channel of a wider sum). With more than one lane, the channels of the voice's sums of them.
     */
    readonly outputSources: readonly Float32Array[],
    /**
     * This voice's channels of each `sum` voice→shared boundary, in the plan's order and each boundary's channels in order, added
     * into the boundary's target channel by channel (ADR-0006 rule 4); a port that does not exist has none. With more than one lane,
     * the voice's sums of them.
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
    /** The instrument's lanes: their positions and detunes (`lanes.ts`). One, undetuned, by default. */
    private readonly lanes: Lanes = new Lanes(NO_UNISON, sampleRate),
    /** Adds the lanes into the voice's sums (`outputSources`, `boundarySources`) after they have run; null with one lane. */
    private readonly laneSum: LaneSum | null = null,
    /** Which of the buffers it adds hold zeros (`VoiceSilence`), and, per view of `boundarySources`, its buffer's place there. */
    readonly silence: VoiceSilence = new VoiceSilence(stages, new Int32Array(0)),
    readonly boundaryBuffers: Int32Array = new Int32Array(boundarySources.length).fill(-1),
  ) {
    this.stages = stages
    this.stage = stages[0] as RunningStage
    this.laneFacts = this.stages.map((stage, lane) => {
      const facts = new Float64Array(VOICE_FACTS)
      facts[LANE] = lanes.positions[lane] ?? 0
      stage.context.voice = facts
      return facts
    })
    // Whether the voice still sounds is decided by its audio alone: its Output nodes' inputs and what it adds into the shared stage's
    // inputs. Its outputs into shared parameters (`newestSources`) don't keep it alive (ADR-0004 "Voices and visibility"): an
    // envelope through a Map range rests above 0 and would hold a released voice, the newest, for the safety net's 10 s. Unless it
    // has no audio path at all: then it lives while they still move, so a released envelope that only modulates runs to its end.
    // Every channel counts: a voice panned hard right is silent in its first channel and still sounds.
    this.sinks = [...new Set([...outputSources, ...boundarySources])]
    this.sinkBuffers = Int32Array.from(this.sinks, (view) => (outputSources.includes(view) ? -1 : (boundaryBuffers[boundarySources.indexOf(view)] as number)))
    this.moving = this.sinks.length > 0 ? [] : newestSources.flatMap((source) => source ?? []).map((source) => new Int32Array(source.buffer, source.byteOffset, source.length))
    this.lastBits = new Int32Array(this.moving.length)
    this.fadeFrames = Math.max(1, Math.round(FADE_SECONDS * sampleRate))
  }

  /** Its lanes' stages, lane 0 first: what a build installed over the instrument keeps instances of (`Instrument.running`). */
  get laneStages(): readonly RunningStage[] {
    return this.stages
  }

  /**
   * At an install by identity (ADR-0010 rule 3), the voice of the same slot of the running instrument: its note, its facts in every
   * lane, its glide, its age, its fade, its level and its silence go on here. Its stages' kept instances are the running ones already.
   * With another lane count (a change of the lanes, ADR-0010 rule 2), a lane the running voice had takes its facts, a new lane lane 0's
   * (its pitch then ramps to its own detune, as a set detune does) but its own random value, and every lane its new place (`LANE`).
   */
  adopt(running: Voice): void {
    this.active = running.active
    this.released = running.released
    this.pitch = running.pitch
    this.startedAt = running.startedAt
    this.number = running.number
    this.starts = running.starts
    this.fading = running.fading
    this.fadeLeft = running.fadeLeft
    this.rendered = running.rendered
    this.glide.set(running.glide)
    this.level.set(running.level)
    this.windowFrames = running.windowFrames
    const lanes = this.laneFacts
    const before = running.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) (lanes[lane] as VoiceState).set(before[lane < before.length ? lane : 0] as VoiceState)
    if (before.length !== lanes.length) {
      for (let lane = 0; lane < lanes.length; lane++) {
        const facts = lanes[lane] as VoiceState
        facts[LANE] = this.lanes.positions[lane] as number
        // A lane's own random value (ADR-0007 rule 3), from the note's number and its index, not lane 0's.
        noteRandomInto(facts, RANDOM, this.number, lane)
      }
    }
    this.next.set(running.next)
    this.range.set(running.range)
    this.velocity.set(running.velocity)
    this.glideLeft.set(running.glideLeft)
    this.ageFrames = running.ageFrames
    this.fresh = running.fresh
    this.carried = running.carried
    this.silentFrames = running.silentFrames
    this.releasedFrames = running.releasedFrames
    if (this.lastBits.length === running.lastBits.length) this.lastBits.set(running.lastBits)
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
   * Starts a note: its key, its velocity (`velocities[at]`, read there: a double passed to a call is boxed), its order among the pool's
   * note-ons and its number from the run's counter. The pool has set `glide` before. The nodes keep their state (a reused voice's
   * oscillators run on, a mono voice's envelope retriggers from its level); a stolen one was `reset` first.
   */
  start(pitch: number, velocities: Float64Array, at: number, startedAt: number, number: number): void {
    // A mono retrigger of a note that has sounded: the velocity, pressure, bend and slide go on from where they are, and ramp to the
    // new note's (`render`). Nothing here reads a fraction into a local: this path can run unoptimised, which would box it. A second
    // start before any render keeps what the first set.
    // Sounding: a mono retrigger of a note that has sounded, whose signal goes on (a fade of its inputs after an install goes on too).
    const sounding = this.active && this.rendered
    if (sounding) this.carried = true
    else if (!this.active) this.carried = false
    // From silence it is another source to what reads its newest output (`followBoundary`); a mono restart is the same one.
    if (!sounding) this.starts++
    this.active = true
    this.released = false
    this.pitch = pitch
    this.startedAt = startedAt
    this.number = number
    this.rendered = false
    this.fresh = true
    this.ageFrames = 0
    this.velocity[0] = velocities[at] as number
    const lanes = this.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) {
      const facts = lanes[lane] as VoiceState
      facts[NOTE] = pitch
      facts[GATE] = 1
      facts[TRIGGER] = (facts[TRIGGER] as number) + 1
    }
    this.silentFrames = 0
    this.releasedFrames = 0
    // The level the steal compares is this note's: a mono restart or a voice reused after it ended starts it again.
    this.level.fill(0)
    this.windowFrames = 0
    // A note never glides in from where the last one left a parameter.
    const stages = this.stages
    for (let lane = 0; lane < stages.length; lane++) restartStage(stages[lane] as RunningStage, sounding)
  }

  /**
   * A legato change of note (ADR-0007 rule 1): the key, and the pitch through `glide` (set by the pool), and nothing else. The pitch
   * goes to the new note's where its glide is, and the other ramps go on from where they were.
   */
  legato(pitch: number): void {
    this.pitch = pitch
    const lanes = this.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) (lanes[lane] as VoiceState)[NOTE] = pitch
    if (!this.fresh) this.carried = true
    this.fresh = true
  }

  release(): void {
    if (!this.active || this.released) return
    this.released = true
    const lanes = this.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) (lanes[lane] as VoiceState)[GATE] = 0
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
    const stages = this.stages
    for (let lane = 0; lane < stages.length; lane++) resetStage(stages[lane] as RunningStage)
    const lanes = this.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) (lanes[lane] as VoiceState)[GATE] = 0
    this.active = false
    this.released = false
    this.fading = false
    this.fadeLeft = 0
    this.rendered = false
    this.fresh = false
    this.carried = false
    this.ageFrames = 0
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
    for (const stage of this.stages) setStageSample(stage, nodeId, sampleId)
  }

  /**
   * The new targets of the facts that follow the glide and the track, where the glide is now, into `next`: the note's velocity, the
   * wheel, pressure and slide, and the unbent pitch (the glided, tuned pitch; ADR-0007 rule 2), before a lane's detune (`advanceFacts`
   * adds it, bends the target by the wheel's range, and works out each lane's frequency).
   */
  private express(): void {
    // Each field read in a branch of its own, not `?.`/`??`: a number that is either a field or 0 from a missing expression is
    // boxed, every block, once the wheel or pressure holds a fraction (ADR-0005 rule 1). Everything is worked out in the arrays.
    const expression = this.expression
    const next = this.next
    const range = this.range
    next[NEXT_VELOCITY] = this.velocity[0] as number
    if (expression !== undefined) {
      next[NEXT_BEND] = expression.bend
      next[NEXT_PRESSURE] = expression.pressure
      next[NEXT_SLIDE] = expression.cc[SLIDE_CC] as number
      range[0] = expression.bendRange
    } else {
      next[NEXT_BEND] = 0
      next[NEXT_PRESSURE] = 0
      next[NEXT_SLIDE] = 0
      range[0] = 0
    }
    // The pitch where its glide is (the key's tuned pitch itself when it does not glide, bit for bit).
    next[NEXT_PITCH] = this.glide[GLIDE_NOW] as number
  }

  /**
   * Renders a block, or the part of one before or after one of its instrument's own note events (I4a decision 13; `midBlock`, a part that is
   * not the block's last: its switches are read after the last one): every lane's
   * stage, lane 0 first, then with more than one lane their sums (`LaneSum`). The facts first (`advanceFacts`); after the stages have
   * run, the ramps move on by the frames rendered. Without frames the facts are left as they are, so the next render's ramps start
   * where the last one left them.
   */
  render(frames: number, tempo = DEFAULT_TEMPO, midBlock = false): void {
    if (frames > 0) this.advanceFacts(frames)
    const stages = this.stages
    for (let lane = 0; lane < stages.length; lane++) {
      const stage = stages[lane] as RunningStage
      const context = stage.context
      context.frames = frames
      context.tempo = tempo
      // A segment that is not its block's last: its switches are read at the block's end (I4b decision 2).
      stage.deferScan = midBlock
      runStage(stage)
    }
    if (frames > 0) this.silence.read()
    if (this.laneSum !== null) this.laneSum.sum(frames, this.silence)
    if (frames > 0) {
      this.rendered = true
      this.played(frames)
    }
    // A fading voice ends when its fade does (`Instrument.render`), not when it falls silent; it is never stolen again.
    if (this.fading) return
    // Held or released, its level for a steal (a scan of its audio, the one the silence check of a released voice reads): with more
    // than one lane, of the lanes' sums.
    if (this.sinks.length > 0) this.gather(frames)
    if (this.released) this.checkFinished(frames)
    else if (this.moving.length > 0) this.stillFor(frames)
  }

  /**
   * The facts for a render of `frames` frames (decision 14 of I3b's plan, ADR-0004 "Rates and smoothing" rule 5), in every lane. A
   * note's first render starts at its own values: its velocity, pressure, bend and slide where the track and its note-on put them, at
   * rest (unless `carried`: a mono retrigger or a legato change goes on from where the sounding note's are), and its glided key where
   * its glide is, with its offset (the bend times the wheel's range, plus the lane's detune) as a ramping fact like the bend. Then the
   * glide moves on by the render's frames and each ramping fact takes its new target: a target that differs from the last starts a new
   * ramp of `RAMP_FRAMES` frames from where the fact is now (the glided key's, while the glide moves, over the frames it moves: I4a
   * decision 15), so nothing ever steps, however an instrument's block is split (a range or a detune set on the running instrument, a
   * lane joining a voice, among them); one that does not leaves the running ramp as it is. `PITCH` is the glided key bent by the wheel's
   * target, plus the detune. A lane's pitch is the voice's plus its detune (exactly the voice's at a detune of
   * 0: the centre lane of an odd count, and every lane at a detune of 0 cents; with an even count lane 0 sits right of centre and is
   * detuned), its frequency that pitch's, and its random value drawn from the note's number and the lane's index.
   */
  private advanceFacts(frames: number): void {
    const lanes = this.laneFacts
    const detunes = this.lanes.detunes
    const next = this.next
    if (this.fresh) {
      this.express()
      const carried = this.carried
      // The glided key is the new note's where its glide is (a step without a glide); the offset (bend times range plus detune) is a
      // ramping fact like the bend: at the note's own value, or, carried (a mono retrigger, a legato change), going on from where it is.
      // A carried start whose glide begins where the last render left the glide (it glides on from the last note's, or it is the same
      // key) moves on from there: the glided key then keeps its ramp and only takes the new target below, so it never steps; another key
      // without a glide is a step, as a key always was.
      const keeps = carried && ((this.glide[GLIDE_RATE] as number) > 0 || (this.glide[GLIDE_NOW] as number) === (this.glideLeft[0] as number))
      for (let lane = 0; lane < lanes.length; lane++) {
        const facts = lanes[lane] as VoiceState
        if (!carried) {
          // The lane's offset (written out, not a call: a double returned from a call left out of line is boxed).
          const bend = next[NEXT_BEND] as number
          const reach = this.range[0] as number
          const bent = bend === 0 || reach === 0 ? 0 : bend * reach
          const detune = detunes[lane] as number
          const offset = detune === 0 ? bent : bent + detune
          for (let r = NEXT_VELOCITY; r < RAMPED.length; r++) {
            const at = RAMPED[r] as number
            const value = r === NEXT_OFFSET ? offset : (next[r] as number)
            facts[at] = value
            facts[RAMPED_FROM[r] as number] = value
            facts[RAMPED_DONE[r] as number] = RAMP
          }
        }
        if (keeps) continue
        const glided = this.glide[GLIDE_NOW] as number
        facts[GLIDED] = glided
        facts[PITCH_FROM] = glided
        facts[PITCH_DONE] = RAMP
      }
      this.fresh = false
      this.carried = false
    }
    const age = this.ageFrames
    this.ageFrames = age + frames
    // While the glide moves, the glided key ramps to where it is at the render's end over the frames it moves in this render (I4a
    // decision 15): all of them, or up to its arrival, the frame at which it reaches its target (a hair under a whole number of frames
    // counts as that number: a quotient a rounding puts just above it would be a frame late). So the pitch is the glide's own line
    // however the renders are split, and arrives with it; the offset (bend, range, detune) keeps its own ramp of `RAMP_FRAMES`.
    const glide = this.glide
    const glideNow = glide[GLIDE_NOW] as number
    const glideTo = glide[GLIDE_TARGET] as number
    const rate = glide[GLIDE_RATE] as number
    let glideFrames = 0
    if (glideNow !== glideTo && rate > 0) {
      const distance = glideTo > glideNow ? glideTo - glideNow : glideNow - glideTo
      const arrival = Math.ceil(distance / rate - ARRIVAL_SLACK)
      glideFrames = arrival < frames ? (arrival > 1 ? arrival : 1) : frames
    }
    glideStep(glide, frames)
    this.glideLeft[0] = this.glide[GLIDE_NOW] as number
    this.express()
    for (let lane = 0; lane < lanes.length; lane++) {
      const facts = lanes[lane] as VoiceState
      // The note's random value, from its number and the lane's index, never the slot (ADR-0012 rule 1): the same every block of the
      // note (a legato change keeps the phrase's number, a mono restart takes the new note's). Worked out every block rather than once
      // at the note-on: a call made once a note runs unoptimised and boxes its 32-bit intermediates (16 bytes a note-on in the probe's
      // *arp* and *steal* scenes), where a call made every block is optimised; it is a few integer operations.
      noteRandomInto(facts, RANDOM, this.number, lane)
      facts[AGE] = age / this.sampleRate
      const detune = detunes[lane] as number
      const glided = next[NEXT_PITCH] as number
      // The lane's offset from the glided key (bend times range, plus the detune), and the sounding pitch's target: the glided key bent
      // by the wheel's target, plus the detune (the Note node plays the key and the offset on their own ramps).
      const bend = next[NEXT_BEND] as number
      const reach = this.range[0] as number
      const bentBy = bend === 0 || reach === 0 ? 0 : bend * reach
      const offset = detune === 0 ? bentBy : bentBy + detune
      const bent = bend === 0 || reach === 0 ? glided : glided + bend * reach
      const pitch = detune === 0 ? bent : bent + detune
      facts[PITCH] = pitch
      // The frequency the voice has always handed its nodes: `440 · 2^((pitch − 69) / 12)`, so a patch on `Note.frequency` hears what
      // it always did.
      facts[FREQUENCY] = 440 * 2 ** ((pitch - 69) / 12)
      for (let r = 0; r < RAMPED.length; r++) {
        const at = RAMPED[r] as number
        const target = r === NEXT_PITCH ? glided : r === NEXT_OFFSET ? offset : (next[r] as number)
        if (target === (facts[at] as number)) continue
        const fromAt = RAMPED_FROM[r] as number
        const doneAt = RAMPED_DONE[r] as number
        // Where the fact is after the frames of its ramp played so far: the Note node's arithmetic for the last frame it wrote. Written
        // out here, not a call: a double returned from a call left out of line is boxed.
        const done = facts[doneAt] as number
        const to = facts[at] as number
        const from = facts[fromAt] as number
        const now = done >= RAMP ? to : from + (to - from) * (done * STEP)
        facts[at] = target
        if (r === NEXT_PITCH && glideFrames > 0) {
          // The glide's ramp over `glideFrames`, written as the `RAMP_FRAMES` ramp the Note node plays: its last `glideFrames` frames
          // reach the target from where the glided key is now, so it starts where a ramp of that slope would have started.
          const skipped = RAMP - glideFrames
          facts[fromAt] = now - (target - now) * (skipped / glideFrames)
          facts[doneAt] = skipped
          continue
        }
        facts[fromAt] = now
        facts[doneAt] = 0
      }
    }
  }

  /** The ramps move on by the frames rendered, up to their end, in every lane. */
  private played(frames: number): void {
    const lanes = this.laneFacts
    for (let lane = 0; lane < lanes.length; lane++) {
      const facts = lanes[lane] as VoiceState
      for (let r = 0; r < RAMPED_DONE.length; r++) {
        const doneAt = RAMPED_DONE[r] as number
        const done = (facts[doneAt] as number) + frames
        facts[doneAt] = done < RAMP ? done : RAMP
      }
    }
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
    const silence = this.silence
    const buffers = this.sinkBuffers
    let peak = 0
    for (let s = 0; s < sinks.length; s++) {
      if (silence.some === 1 && (buffers[s] as number) >= 0 && silence.whole[buffers[s] as number] === 1) continue
      const sink = sinks[s] as Float32Array
      for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(sink[i] ?? 0))
    }
    this.level[PEAK] = peak
  }
}
