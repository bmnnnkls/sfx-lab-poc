import { MAX_BLOCK_FRAMES } from './block'
import type { VoiceState } from './types'

/*
 * A voice's facts: the `VoiceState` ADR-0007 rule 6 says the voice holds and the Note node outputs (the key, the pitch, the gate,
 * velocity, pressure, bend, slide, the note's random value, the lane, the age and the frequency). One `Float64Array` per lane, each
 * fact at a fixed index, written by the voice before each render and read by the Note node and the filter's key tracking (the comb
 * takes its pitch as a parameter since I3b step 4). One typed array, not an object with optional fields: every read has one shape and no double is boxed on its way in or
 * out (ADR-0005 rule 1; I3b's decision 9). Outside a voice the facts are all zeros (`NO_VOICE`).
 *
 * The six facts that ramp (the glided key `GLIDED`, the pitch's `OFFSET`, `VELOCITY`, `PRESSURE`, `BEND`, `SLIDE`) hold three numbers each: their target
 * (the value at the fact's own index: where it goes, the newest value the voice worked out), where the running ramp started (`…_FROM`;
 * `PITCH_FROM` for `GLIDED`) and how many of the ramp's `RAMP_FRAMES` frames have played before the coming render (`…_DONE`;
 * `PITCH_DONE`). The ramp runs over a block's length whatever lengths an instrument renders it in (it splits its block at its own note
 * events), so a render shorter than what is left of it writes its part and leaves the fact on the way; a new target starts a new ramp
 * from where the fact is then. Frame `k` of a ramp (counted from 1) is `from + (target − from) · k / RAMP_FRAMES`, the target itself
 * from frame `RAMP_FRAMES` on; a fact whose ramp is done (`…_DONE` at `RAMP_FRAMES`) is its target, a constant (ADR-0004 "Rates and
 * smoothing" rule 5). A fact arrives at each whole block's target at the block's end.
 *
 * The sounding pitch is two of them, each on its own ramp: the glided key (`GLIDED`: the key through the tuning, where its glide is)
 * and the offset (`OFFSET`: the bend times the wheel's range, plus the unison lane's detune). Only the glide's own movement is on the
 * glided key's ramp: while a glide moves, it reaches its target over the frames the glide moves in the render (all of them, or up to
 * its arrival; I4a decision 15), its `PITCH_DONE` starting that many frames short of `RAMP_FRAMES` and its `PITCH_FROM` where a ramp of
 * that slope would have started, so it is the glide's own line however an instrument's renders are split, and arrives with it.
 * Everything else that moves the pitch (the bend, a change of the wheel's range, a detune set, a lane joining a voice) moves the
 * offset, whose ramp keeps its `RAMP_FRAMES` from wherever it is, so it never steps. `PITCH` is the sum's target, and `FREQUENCY`,
 * which has no ramp, is always that target's.
 */

/** The key, before tuning and bend (a note number). */
export const NOTE = 0
/** The sounding pitch's target: the key through the tuning table, glided, then bent (a note number), at the render's last frame. */
export const PITCH = 1
/** 1 while the key is held, 0 after its release and outside a voice. */
export const GATE = 2
/** Counts the voice's note starts: a start the Note node has not seen dips its gate for a frame. */
export const TRIGGER = 3
/** The velocity's target, 0 to 1: the note's, or in mono the one a retrigger ramps to from the sounding note's. */
export const VELOCITY = 4
/** The track's pressure (until MPE), 0 to 1: its target. */
export const PRESSURE = 5
/** The track's pitch wheel (until MPE), −1 to 1: its target. */
export const BEND = 6
/** The track's CC 74 (until MPE), 0 to 1: its target. */
export const SLIDE = 7
/** The note's own random value, 0 to 1, from its number and the lane (ADR-0012 rule 1). */
export const RANDOM = 8
/** The unison lane's position, −1 to 1; 0 without unison. */
export const LANE = 9
/** Seconds since the note started, at the render's first frame. */
export const AGE = 10
/** The pitch's target in Hz, the frequency the voice has always handed its nodes (`Voice.express`'s arithmetic): no ramp. */
export const FREQUENCY = 11
/** Where the glided key's (`GLIDED`'s) running ramp started (while a glide moves, where a `RAMP_FRAMES` ramp of its slope would have: see above). */
export const PITCH_FROM = 12
/** Where the velocity's running ramp started. */
export const VELOCITY_FROM = 13
/** Where the pressure's running ramp started. */
export const PRESSURE_FROM = 14
/** Where the bend's running ramp started. */
export const BEND_FROM = 15
/** Where the slide's running ramp started. */
export const SLIDE_FROM = 16
/** Frames of the glided key's (`GLIDED`'s) ramp played before the coming render, 0 to `RAMP_FRAMES`. */
export const PITCH_DONE = 17
/** Frames of the velocity's ramp played. */
export const VELOCITY_DONE = 18
/** Frames of the pressure's ramp played. */
export const PRESSURE_DONE = 19
/** Frames of the bend's ramp played. */
export const BEND_DONE = 20
/** Frames of the slide's ramp played. */
export const SLIDE_DONE = 21
/** The glided key's target: the key through the tuning table, where its glide is at the render's last frame (a note number). */
export const GLIDED = 22
/** The pitch's offset from the glided key, in semitones: the bend's target times the wheel's range, plus the lane's detune. Its target. */
export const OFFSET = 23
/** Where the offset's running ramp started. */
export const OFFSET_FROM = 24
/** Frames of the offset's ramp played before the coming render, 0 to `RAMP_FRAMES`. */
export const OFFSET_DONE = 25
/** How many facts a voice holds. */
export const VOICE_FACTS = 26

/** How long a ramping fact takes to reach a new target: a block's length, counted in frames, however the engine splits its renders. */
export const RAMP_FRAMES = MAX_BLOCK_FRAMES

/** What a Note node or a filter outside a voice reads: every fact 0, every ramp done. Never written. */
export const NO_VOICE: Readonly<VoiceState> = (() => {
  const facts = new Float64Array(VOICE_FACTS)
  for (const done of [PITCH_DONE, VELOCITY_DONE, PRESSURE_DONE, BEND_DONE, SLIDE_DONE, OFFSET_DONE]) facts[done] = RAMP_FRAMES
  return facts
})()

/** The facts a test, the harness or a tool sets by name; a missing one is 0, and a ramp is done (its fact a constant) unless given. */
export interface VoiceFactValues {
  readonly note?: number
  /** The (unbent) pitch's target; from `frequency` when only that is given. With `reach`, the sounding pitch's target is it bent by `bend`. */
  readonly pitch?: number
  /** In Hz; from `pitch` when only that is given. */
  readonly frequency?: number
  readonly gate?: boolean | number
  readonly trigger?: number
  readonly velocity?: number
  readonly pressure?: number
  readonly bend?: number
  readonly slide?: number
  readonly random?: number
  readonly lane?: number
  readonly age?: number
  /** The pitch's offset from the glided key (`OFFSET`: bend times range plus detune), 0 when absent; `pitch` is then the glided key's. */
  readonly offset?: number
  readonly offsetFrom?: number
  readonly offsetDone?: number
  /** A ramp: where it started (its target when absent) and the frames of it played (`RAMP_FRAMES`, done, when absent); the pitch's is the glided key's. */
  readonly pitchFrom?: number
  readonly pitchDone?: number
  readonly velocityFrom?: number
  readonly velocityDone?: number
  readonly pressureFrom?: number
  readonly pressureDone?: number
  readonly bendFrom?: number
  readonly bendDone?: number
  readonly slideFrom?: number
  readonly slideDone?: number
}

/**
 * A voice's facts from named values (tests, the CPU harness, `dsp/probe.ts`'s callers): a pitch and a frequency each worked out from
 * the other when only one is given, as the voice relates them; each ramp done at its target unless given. Allocates.
 */
export const voiceFacts = (values: VoiceFactValues = {}): VoiceState => {
  const facts = new Float64Array(VOICE_FACTS)
  // `pitch` is the glided key's target; with an offset, the sounding pitch's target is the two added, and the frequency is that one's.
  const offset = values.offset ?? 0
  const pitch = values.pitch ?? (values.frequency !== undefined && values.frequency > 0 ? 69 + 12 * Math.log2(values.frequency / 440) - offset : 0)
  const sounding = offset === 0 ? pitch : pitch + offset
  const frequency = values.frequency ?? (values.pitch !== undefined ? 440 * 2 ** ((sounding - 69) / 12) : 0)
  facts[NOTE] = values.note ?? 0
  facts[GATE] = values.gate === true || (typeof values.gate === 'number' && values.gate > 0) ? 1 : 0
  facts[TRIGGER] = values.trigger ?? 0
  facts[RANDOM] = values.random ?? 0
  facts[LANE] = values.lane ?? 0
  facts[AGE] = values.age ?? 0
  facts[FREQUENCY] = frequency
  const ramp = (target: number, at: number, fromAt: number, doneAt: number, from: number | undefined, done: number | undefined): void => {
    facts[at] = target
    facts[fromAt] = from ?? target
    facts[doneAt] = done ?? RAMP_FRAMES
  }
  facts[PITCH] = sounding
  ramp(pitch, GLIDED, PITCH_FROM, PITCH_DONE, values.pitchFrom, values.pitchDone)
  ramp(offset, OFFSET, OFFSET_FROM, OFFSET_DONE, values.offsetFrom, values.offsetDone)
  ramp(values.velocity ?? 0, VELOCITY, VELOCITY_FROM, VELOCITY_DONE, values.velocityFrom, values.velocityDone)
  ramp(values.pressure ?? 0, PRESSURE, PRESSURE_FROM, PRESSURE_DONE, values.pressureFrom, values.pressureDone)
  ramp(values.bend ?? 0, BEND, BEND_FROM, BEND_DONE, values.bendFrom, values.bendDone)
  ramp(values.slide ?? 0, SLIDE, SLIDE_FROM, SLIDE_DONE, values.slideFrom, values.slideDone)
  return facts
}
