import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { exp2At } from '../fast-math'
import { scrubNonFinite } from './guard'
import { HeldParams } from './held-params'
import { feedbackTailSeconds, heldValue } from './tail'

/** The lowest frequency the comb can ring at; its delay line is made for this. */
const MIN_FREQUENCY = 20
const MAX_FREQUENCY = 8000

const PARAMS: readonly ParamSpec[] = [
  // A note number (ADR-0003), over the oscillator's and the sampler's range, so a route's depth means the same semitones on each.
  { id: 'pitch', label: 'Pitch', min: 0, max: 135, default: 57, format: 'midiNote', rate: 'audio', mainInput: true },
  { id: 'transpose', label: 'Transpose', min: -36, max: 36, default: 0, step: 0.01, unit: 'st' },
  { id: 'feedback', label: 'Feedback', min: -0.995, max: 0.995, default: 0.9, step: 0.001 },
  { id: 'damping', label: 'Damp', min: 0, max: 0.99, default: 0.2, step: 0.01 },
  { id: 'mix', label: 'Mix', min: 0, max: 1, default: 1 },
  { id: 'position', label: 'Position', min: 0, max: 1, default: 0, step: 0.01 },
]

const PITCH = 0
const TRANSPOSE = 1
const FEEDBACK = 2
const DAMPING = 3
const MIX = 4
const POSITION = 5

/**
 * How long a change of the period takes (X26), 99% of the way: the read glides there, so it never jumps. Slow enough that a jump
 * down, which lengthens the read, does not move it back through the line fast enough to lift a bright ring into the highs (the
 * class doc).
 */
const GLIDE_SECONDS = 0.0076
/** The time constants three one-poles in a row take to go 99% of the way: x where e^−x · (1 + x + x²/2) is 0.01. */
const GLIDE_TAUS = 8.405946914885465
/**
 * A glide whose three stages are all this close to its target is set on it and at rest (in frames for the read and the tap, a
 * share for the depth): the last step a 1e-5 frame, and no stage creeps towards its target in values that end in denormals.
 */
const NEAR = 1e-5
/** A strike point closer to an end than this fades its notches in from nothing (position 0 and 1 are out). */
const POSITION_FADE = 0.1
/**
 * The most the tuning to the ring's pole counts the loop as losing in a round, in nepers (12 dB): a ring that loses more falls 40
 * dB in under four rounds and has no pitch to hear, and is tuned as one that loses this much, so a feedback near 0 leaves the read
 * where it is.
 */
const LOSS_MAX = 2 * Math.LN2
/** Rule 4: a feedback state under this is set to 0. */
const TINY = 1e-20
/** The shortest read the third-order interpolation can make: its first tap a frame back. */
const MIN_READ = 2
/** The shortest delay of the pick position's tap, on a line written before it is read: its first tap the frame just written. */
const MIN_TAP = 1
/**
 * What a setting was last seen at before any was, or since the targets were set from another (no pitch, transpose, feedback,
 * damping or position is): `retune` then works everything out again.
 */
const UNSEEN = -1000
const SIXTH = 1 / 6

// The state, one `Float64Array` (rule 1: no double in a field or across a call). Three glides of GLIDE_SIZE slots each.
const LOW = 0
/**
 * A glide: where it is (its third stage), its target, and its first and second stages. At rest all three stages are its target
 * (`still`).
 */
const G_VALUE = 0
const G_TARGET = 1
const G_ONE = 2
const G_TWO = 3
const GLIDE_SIZE = 4
/** The read's delay, in frames. */
const READ = 1
/** The pick position's tap, in frames, and its depth, 0 to 1. */
const TAP = READ + GLIDE_SIZE
const DEPTH = TAP + GLIDE_SIZE
/** The loop's own delay at its pole, taken off the period (`retune`). */
const COMP = DEPTH + GLIDE_SIZE
const POSITION_ON = COMP + 1
const FRESH = POSITION_ON + 1
const BETA = FRESH + 1
const SEEN_PERIOD = BETA + 1
const SEEN_DAMPING = SEEN_PERIOD + 1
const SEEN_FEEDBACK = SEEN_DAMPING + 1
const SEEN_POSITION = SEEN_FEEDBACK + 1
const SEEN_PITCH = SEEN_POSITION + 1
const SEEN_TRANSPOSE = SEEN_PITCH + 1
/** NaN after a block whose input had a frame that is not finite, for `finish`. */
const POISON = SEEN_TRANSPOSE + 1
/** The period in frames as it moves frame by frame (the `period` field takes it at the block's end). */
const PERIOD = POISON + 1
/** Each glide stage's step a frame, α = 1 − e^(−1/τ), τ the time constant that takes the glide 99% of the way in `GLIDE_SECONDS`. */
const ALPHA = PERIOD + 1
const STATE_SIZE = ALPHA + 1

/** `exp2At`'s slot (rule 1: no double across the call); shared by every comb, since no `process` runs inside another. */
const EXP = new Float64Array(1)

/** The smallest power of two at least `n`: a line's length, so an index wraps by a mask. */
const powerOfTwo = (n: number): number => 2 ** Math.ceil(Math.log2(n))

/** Whether the glide at `base` is at rest: its three stages on its target. */
const still = (state: Float64Array, base: number): boolean => {
  const target = state[base + G_TARGET] as number
  return state[base + G_VALUE] === target && state[base + G_ONE] === target && state[base + G_TWO] === target
}

/**
 * A feedback comb tuned to a pitch, Extended Karplus-Strong (ADR-0014): the sound comes back after one period of the note, again
 * and again, so it rings at the note and its harmonics (a short noise burst through it is a plucked string, a drum through it a
 * metallic resonance). The period is 1 / frequency, the frequency of Pitch (a note number, ADR-0003; `Note.pitch` is its usual
 * binding, and unwired it rings at the stored pitch) shifted by Transpose semitones, held between 20 Hz and 8 kHz. It reads no
 * voice. Negative feedback rings an octave lower with only the odd harmonics, hollow like a clarinet. Damp darkens each round
 * trip (a one-pole lowpass in the loop), so the highs die first, like a real string.
 *
 * In tune: the line is read with third-order (four-point Lagrange) interpolation, and the loop's own delay is taken off the period
 * so that its ring is heard at the note asked for (half of it under negative feedback): tuned to the ring's pole, not only to
 * where the loop turns by one cycle. The lowpass delays the note by its phase, and takes the loop's level down with frequency,
 * which pulls a decaying ring a little flat of where the phase puts it (3.5 cents at 4 kHz, damping 0.5 and feedback 0.995 at 48
 * kHz). So `retune` solves the loop's pole near the note: the loss per round |feedback| · |lowpass| gives the pole's distance
 * inside the unit circle to first order (the loss over the loop's group delay, the read's and the lowpass's), and the
 * lowpass's phase is taken there, with `atan2`, rather than on the circle. Measured within a fraction of a cent of the note
 * wherever a ring lasts long enough to have a pitch, from 30 Hz to 4 kHz (`tests/quality/comb.quality.test.ts`). Feedback so
 * enters the tuning as Damp does. Two bounds keep it where it means something: the loss counted at most 12 dB a round
 * (`LOSS_MAX`), and the pole taken no further inside than the lowpass's own (its radius at least Damp), so the read is never
 * shorter than three quarters of the period (half of it under negative feedback), whatever the settings.
 * Lagrange over a first-order allpass for the fraction: its phase is flattest at low frequencies and it keeps no state, so a read
 * that moves adds nothing of its own; its highs droop a little at half a frame, which the loop hears as a touch more damping.
 *
 * Position is where the string is struck, 0 to 1 along it (0.5 the middle, 0.3 and 0.7 the same): what enters the loop less
 * itself delayed by that share of the period, `(x − g·x[n − β·P]) / (1 + g)`, which takes out every harmonic with a node at the
 * strike point (at 0.5 every second one); at 0 (and 1) it is out, and within `POSITION_FADE` of an end its depth g fades in, so
 * the knob has no step there. Divided by 1 + g, the partials it keeps stay at their level. What enters is written to its line
 * every frame, position or not, so the tap reads what came in when it starts.
 *
 * A change of the period glides (X26): the read's delay goes to its new value through three one-pole smoothers in a row, each
 * frame `s1 += α(target − s1)`, `s2 += α(s1 − s2)`, `read += α(s2 − read)`, with a time constant τ of 0.904 ms (43.4 frames at 48
 * kHz) that takes it 99% of the way in 7.6 ms; once all three are within `NEAR` of the target they are set on it and the glide is
 * at rest (by about 23 ms). A jump leaves at rest and arrives at rest, so neither it nor a jump while gliding has a corner; a
 * period that keeps moving (a route) is followed about 2.7 ms behind, a vibrato whole and a movement faster than about 90 Hz
 * smoothed (−3 dB there). While the read's length moves, the read passes through what the line holds at a speed other than a frame
 * a frame, which shifts the ring's partials by that speed, into the band above 8 kHz where a bright ring has none. A jump down
 * reads the line backwards fast, and the glide's 7.6 ms keeps that near the new note held: a saw's ring at feedback 0.99 and Damp
 * 0.2 reads at worst −69.9 dBFS above 8 kHz from 45 to 33 over eight moments of the jump (−80.5 held), where a 5 ms glide would put
 * −37.9 there at the first (−22.7 at the worst). A jump up rings the shorter loop on what the old ring left in the line, whatever
 * the glide's time (6.6 to 8.4 ms moves it under 2.4 dB): there it reads at worst −26.5 from 45 to 57 and −20.0 from 45 to 69
 * (−79 held), by where in the ring the jump falls, 21 dB apart
 * (`tests/quality/comb.quality.test.ts`). Each step is an average of two values already within the targets the glide was given, so
 * the read never leaves their range, however it is re-aimed. A re-aim only sets the target, so
 * one at the target it has changes nothing. At Damp 0 the read's targets are the periods frame by frame whatever the blocks, so
 * its path does not depend on where a block starts (bit for bit at blocks of 1 to 128 under a buffered pitch). Above Damp 0, under
 * a buffered pitch, the tuning is taken at 16-frame stretches counted from each block's start, so blocks of 1 and of 128 leave the
 * read apart by what the tuning moves inside a stretch: under a ±0.3-semitone vibrato at 25 Hz, 9e-9 frames at Damp 0.2, 3e-7 at
 * 0.5 and 1.5e-4 at 0.9. The pick position's tap and depth glide the same way. A comb made or reset takes its targets at once.
 *
 * Node API v2 (ADR-0005): with no buffer the period is worked out once per block with `2 **` (rule 7), the tuning when a setting
 * moved (rule 3), and the plain loop, `processPlain`, the read's coefficients fixed (`processShaped` with the position in). Under
 * a buffer on Mix, on Feedback at Damp 0 (where Feedback does not move the tuning), or on both, the read at rest and
 * the position out, `processHeld`: the plain loop with the two read per frame. Under any other buffer, or while a glide runs,
 * `processMoving`: Pitch and Transpose per frame, the period through `exp2At` each frame they moved (rule 7) and the glide's
 * target with it; Feedback, Damp and Mix per frame (they enter the loop); the tuning (a `sin`, a `cos`, two `atan2`, a `log`, an
 * `exp`) and the position once per 16-frame stretch (rule 3), the glide carrying them between. The read's coefficients each frame
 * the read moves.
 * Rule 4: a value written into the line under 1e-20 is written as 0, the lowpass under 1e-20 is set to 0 at the block's end, and
 * after an input frame or a state that is not finite the loop goes back to 0. The glides need no flush: their end snap sets them on
 * their targets before a stage's distance from one gets near a denormal.
 */
class Comb implements DspNode {
  /** Pitch, Transpose, Feedback, Damp and Mix per frame under a buffer; Position once per 16-frame stretch. */
  private readonly held = new HeldParams(PARAMS, ['pitch', 'transpose', 'feedback', 'damping', 'mix'])
  private readonly line: Float32Array
  private readonly mask: number
  /** What entered, for the pick position's tap. */
  private readonly inputLine: Float32Array
  private readonly inputMask: number
  private readonly state = new Float64Array(STATE_SIZE)
  private writeIndex = 0
  private inputIndex = 0
  /**
   * The period the settings ask for, in frames, at the last block's end (what the read glides to, before the loop's own delay is
   * taken off): `sync.test.ts` and `derives.test.ts` read it. The class is not exported, so nothing else can.
   */
  period = 0
  private readonly sampleRate: number

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate
    // The longest read, at 20 Hz, and its three further taps.
    this.line = new Float32Array(powerOfTwo(Math.ceil(sampleRate / MIN_FREQUENCY) + 4))
    this.mask = this.line.length - 1
    this.inputLine = new Float32Array(powerOfTwo(Math.ceil(sampleRate / (2 * MIN_FREQUENCY)) + 4))
    this.inputMask = this.inputLine.length - 1
    this.rest()
  }

  reset(): void {
    this.held.reset()
    this.line.fill(0)
    this.inputLine.fill(0)
    this.rest()
  }

  /** The state of a comb made now (indexed loops and small integers only: `reset` runs on the audio thread). */
  private rest(): void {
    const state = this.state
    for (let i = 0; i < STATE_SIZE; i++) state[i] = 0
    state[FRESH] = 1
    state[ALPHA] = 1 - Math.exp(-GLIDE_TAUS / (GLIDE_SECONDS * this.sampleRate))
    state[SEEN_PERIOD] = UNSEEN
    state[SEEN_PITCH] = UNSEEN
    state[SEEN_TRANSPOSE] = UNSEEN
    this.writeIndex = 0
    this.inputIndex = 0
  }

  /**
   * The period in frames for the settings, once per block: the frequency of Pitch plus Transpose with `2 **`, `midiToFrequency`
   * written out (a call that isn't inlined boxes the double it returns), held between 20 Hz and 8 kHz.
   */
  private periodOf(): void {
    const current = this.held.current
    const pitch = current[PITCH] as number
    const transpose = current[TRANSPOSE] as number
    const state = this.state
    state[SEEN_PITCH] = pitch
    state[SEEN_TRANSPOSE] = transpose
    const frequency = 440 * 2 ** ((pitch + transpose - 69) / 12)
    state[PERIOD] = this.sampleRate / (frequency > MIN_FREQUENCY ? (frequency < MAX_FREQUENCY ? frequency : MAX_FREQUENCY) : MIN_FREQUENCY)
  }

  /** `periodOf` for a frame under a buffer: the frequency through `exp2At` (rule 7), when Pitch or Transpose moved; 1 if it did. */
  private periodFrame(): number {
    const current = this.held.current
    const pitch = current[PITCH] as number
    const transpose = current[TRANSPOSE] as number
    const state = this.state
    if (pitch === state[SEEN_PITCH] && transpose === state[SEEN_TRANSPOSE]) return 0
    state[SEEN_PITCH] = pitch
    state[SEEN_TRANSPOSE] = transpose
    EXP[0] = (pitch + transpose - 69) / 12
    exp2At(EXP, 0)
    const frequency = 440 * (EXP[0] as number)
    state[PERIOD] = this.sampleRate / (frequency > MIN_FREQUENCY ? (frequency < MAX_FREQUENCY ? frequency : MAX_FREQUENCY) : MIN_FREQUENCY)
    return 1
  }

  /**
   * What the period, Feedback, Damp and Position make (rule 3: only when one moved): the loop's own delay at its pole, the pick
   * position's strike point, and the glides' targets (a comb made or reset takes them at once). The position's depth comes in
   * from 0. Costs a `sin`, a `cos`, two `atan2`,
   * a `log` and an `exp`: once a block, or once a 16-frame stretch under a buffer.
   *
   * The pole: the loop's gain is feedback · L(z) · z^−read, L the lowpass (1 − d) / (1 − d·z⁻¹). Its ring at angle θ (the note,
   * half of it under negative feedback) decays by r a frame, where r^read = |feedback| · |L(r·e^iθ)|; it sounds at θ when the
   * read is the period less L's phase there over θ. To first order r = e^−σ with σ the loss per round, ln(|feedback| · |L|) on
   * the circle (at most `LOSS_MAX`), over the loop's group delay at θ (the read and L's); L at r·e^iθ is L with d / r for d.
   */
  private retune(): void {
    const state = this.state
    const current = this.held.current
    const period = state[PERIOD] as number
    const feedback = current[FEEDBACK] as number
    const damping = current[DAMPING] as number
    const position = current[POSITION] as number
    if (period === state[SEEN_PERIOD] && feedback === state[SEEN_FEEDBACK] && damping === state[SEEN_DAMPING] && position === state[SEEN_POSITION]) return
    state[SEEN_PERIOD] = period
    state[SEEN_FEEDBACK] = feedback
    state[SEEN_DAMPING] = damping
    state[SEEN_POSITION] = position
    let comp = 0
    if (damping > 0) {
      // Under negative feedback the loop rings where it turns by half a cycle: half the note.
      const ring = (feedback < 0 ? Math.PI : 2 * Math.PI) / period
      const sine = Math.sin(ring)
      const cosine = Math.cos(ring)
      const den = 1 - 2 * damping * cosine + damping * damping
      const gain = (feedback < 0 ? -feedback : feedback) * (1 - damping)
      let loss = gain > 0 ? 0.5 * Math.log((gain * gain) / den) : -LOSS_MAX
      if (loss < -LOSS_MAX) loss = -LOSS_MAX
      // The read the phase on the circle asks for, and the loop's group delay there (the read's and the lowpass's).
      const delay = period - Math.atan2(damping * sine, 1 - damping * cosine) / ring + (damping * cosine - damping * damping) / den
      let q = damping * Math.exp(-loss / delay)
      if (q > 1) q = 1
      comp = Math.atan2(q * sine, 1 - q * cosine) / ring
    }
    state[COMP] = comp
    state[READ + G_TARGET] = period - comp
    // Position: the strike point's share of the period from the nearer end, and the depth it fades in with near the ends. Its
    // line holds what came in, so the tap starts where it belongs, at rest, and the depth glides in from 0.
    const beta = position < 0.5 ? position : 1 - position
    state[BETA] = beta
    if (beta > 0 && state[POSITION_ON] === 0) {
      state[POSITION_ON] = 1
      state[DEPTH + G_VALUE] = 0
      state[DEPTH + G_ONE] = 0
      state[DEPTH + G_TWO] = 0
      this.tapTarget()
      this.land(TAP)
    }
    if (state[POSITION_ON] === 1) {
      state[DEPTH + G_TARGET] = beta < POSITION_FADE ? beta / POSITION_FADE : 1
      // While the position fades out (β 0) the tap holds where it is.
      if (beta > 0) this.tapTarget()
    }
    if (state[FRESH] === 1) {
      this.land(READ)
      this.land(TAP)
      this.land(DEPTH)
    }
  }

  /** The pick position's tap goes to its share of the period. */
  private tapTarget(): void {
    const state = this.state
    const tap = (state[BETA] as number) * (state[PERIOD] as number)
    state[TAP + G_TARGET] = tap > MIN_TAP ? tap : MIN_TAP
  }

  /** The glide at `base` set on its target, at rest. */
  private land(base: number): void {
    const state = this.state
    const target = state[base + G_TARGET] as number
    state[base + G_VALUE] = target
    state[base + G_ONE] = target
    state[base + G_TWO] = target
  }

  /** The glide at `base` one frame on: each stage a step of α towards the one before it, and at rest once all are `NEAR` its target. */
  private advance(base: number): void {
    const state = this.state
    if (still(state, base)) return
    const alpha = state[ALPHA] as number
    const target = state[base + G_TARGET] as number
    const one = (state[base + G_ONE] as number) + alpha * (target - (state[base + G_ONE] as number))
    const two = (state[base + G_TWO] as number) + alpha * (one - (state[base + G_TWO] as number))
    const value = (state[base + G_VALUE] as number) + alpha * (two - (state[base + G_VALUE] as number))
    if (one - target < NEAR && one - target > -NEAR && two - target < NEAR && two - target > -NEAR && value - target < NEAR && value - target > -NEAR) {
      this.land(base)
      return
    }
    state[base + G_ONE] = one
    state[base + G_TWO] = two
    state[base + G_VALUE] = value
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    const held = this.held
    const state = this.state
    const varying = held.begin(params)
    // One branch before the loops (`gotchas.md`): a buffer, or a glide that runs, takes `processMoving`; the position in, held
    // still, `processShaped`; the plain comb `processPlain`. Under a buffer `processMoving` retunes at its first frame, and converts
    // the period there itself when Pitch or Transpose is buffered.
    if (varying !== 0) {
      if (held.isBuffered(PITCH) || held.isBuffered(TRANSPOSE) || held.isBuffered(DAMPING) || held.isBuffered(POSITION) || (held.isBuffered(FEEDBACK) && (held.current[DAMPING] as number) > 0)) {
        if (!held.isBuffered(PITCH) && !held.isBuffered(TRANSPOSE)) this.periodOf()
        this.processMoving(frames, input, out, true)
        return
      }
      // Mix under a buffer, or Feedback at Damp 0 (where it does not move the tuning): the read stays where it is.
      this.periodOf()
      this.retune()
      if (!still(state, READ) || state[POSITION_ON] === 1) this.processMoving(frames, input, out, true)
      else this.processHeld(frames, input, out)
      return
    }
    this.periodOf()
    this.retune()
    if (!still(state, READ) || (state[POSITION_ON] === 1 && (!still(state, TAP) || !still(state, DEPTH)))) {
      this.processMoving(frames, input, out, false)
      return
    }
    if (state[POSITION_ON] === 1) this.processShaped(frames, input, out)
    else this.processPlain(frames, input, out)
  }

  /** The plain loop, every setting and glide at rest and the position out. */
  private processPlain(frames: number, input: Float32Array, out: Float32Array): void {
    const state = this.state
    const current = this.held.current
    const line = this.line
    const mask = this.mask
    const inputLine = this.inputLine
    const inputMask = this.inputMask
    const feedback = current[FEEDBACK] as number
    const damping = current[DAMPING] as number
    const undamped = 1 - damping
    const mix = current[MIX] as number
    const dry = 1 - mix
    let read = state[READ + G_VALUE] as number
    if (read < MIN_READ) read = MIN_READ
    const whole = read | 0
    const f = read - whole
    const h0 = -f * (f - 1) * (f - 2) * SIXTH
    const h1 = (f + 1) * (f - 1) * (f - 2) * 0.5
    const h2 = -(f + 1) * f * (f - 2) * 0.5
    const h3 = (f + 1) * f * (f - 1) * SIXTH
    let writeIndex = this.writeIndex
    let inputIndex = this.inputIndex
    let low = state[LOW] as number
    /** NaN once an input frame was not finite (x · 0 is 0 only for a finite x). */
    let poison = 0
    for (let i = 0; i < frames; i++) {
      const x = input[i] as number
      poison += x * 0
      inputLine[inputIndex] = x
      inputIndex = (inputIndex + 1) & inputMask
      const at = writeIndex - whole
      const delayed = h0 * (line[(at + 1) & mask] as number) + h1 * (line[at & mask] as number) + h2 * (line[(at - 1) & mask] as number) + h3 * (line[(at - 2) & mask] as number)
      low = delayed * undamped + low * damping
      let y = x + low * feedback
      if (y < TINY && y > -TINY) y = 0
      line[writeIndex] = y
      writeIndex = (writeIndex + 1) & mask
      out[i] = x * dry + y * mix
    }
    this.writeIndex = writeIndex
    this.inputIndex = inputIndex
    state[POISON] = poison
    state[LOW] = low
    this.finish()
  }

  /** The plain loop with the pick position in, every setting and glide at rest. */
  private processShaped(frames: number, input: Float32Array, out: Float32Array): void {
    const state = this.state
    const current = this.held.current
    const line = this.line
    const mask = this.mask
    const feedback = current[FEEDBACK] as number
    const damping = current[DAMPING] as number
    const undamped = 1 - damping
    const mix = current[MIX] as number
    const dry = 1 - mix
    let read = state[READ + G_VALUE] as number
    if (read < MIN_READ) read = MIN_READ
    const whole = read | 0
    const f = read - whole
    const h0 = -f * (f - 1) * (f - 2) * SIXTH
    const h1 = (f + 1) * (f - 1) * (f - 2) * 0.5
    const h2 = -(f + 1) * f * (f - 2) * 0.5
    const h3 = (f + 1) * f * (f - 1) * SIXTH
    const inputLine = this.inputLine
    const inputMask = this.inputMask
    let tap = state[TAP + G_VALUE] as number
    if (tap < MIN_TAP) tap = MIN_TAP
    const tapWhole = tap | 0
    const tf = tap - tapWhole
    const k0 = -tf * (tf - 1) * (tf - 2) * SIXTH
    const k1 = (tf + 1) * (tf - 1) * (tf - 2) * 0.5
    const k2 = -(tf + 1) * tf * (tf - 2) * 0.5
    const k3 = (tf + 1) * tf * (tf - 1) * SIXTH
    const depth = state[DEPTH + G_VALUE] as number
    const scale = 1 / (1 + depth)
    let writeIndex = this.writeIndex
    let inputIndex = this.inputIndex
    let low = state[LOW] as number
    let poison = 0
    for (let i = 0; i < frames; i++) {
      const x = input[i] as number
      poison += x * 0
      inputLine[inputIndex] = x
      const was = inputIndex - tapWhole
      const then = k0 * (inputLine[(was + 1) & inputMask] as number) + k1 * (inputLine[was & inputMask] as number) + k2 * (inputLine[(was - 1) & inputMask] as number) + k3 * (inputLine[(was - 2) & inputMask] as number)
      inputIndex = (inputIndex + 1) & inputMask
      const at = writeIndex - whole
      const delayed = h0 * (line[(at + 1) & mask] as number) + h1 * (line[at & mask] as number) + h2 * (line[(at - 1) & mask] as number) + h3 * (line[(at - 2) & mask] as number)
      low = delayed * undamped + low * damping
      let y = (x - depth * then) * scale + low * feedback
      if (y < TINY && y > -TINY) y = 0
      line[writeIndex] = y
      writeIndex = (writeIndex + 1) & mask
      out[i] = x * dry + y * mix
    }
    this.writeIndex = writeIndex
    this.inputIndex = inputIndex
    state[POISON] = poison
    state[LOW] = low
    this.finish()
  }

  /**
   * The plain loop under a buffer on Mix, or on Feedback at Damp 0, the read at rest and the position out: both read per frame
   * (they enter the signal, rule 3), the read's coefficients fixed, as the comb before I5 ran its buffered loop.
   */
  private processHeld(frames: number, input: Float32Array, out: Float32Array): void {
    const held = this.held
    const state = this.state
    const current = held.current
    const line = this.line
    const mask = this.mask
    const inputLine = this.inputLine
    const inputMask = this.inputMask
    const damping = current[DAMPING] as number
    const undamped = 1 - damping
    let read = state[READ + G_VALUE] as number
    if (read < MIN_READ) read = MIN_READ
    const whole = read | 0
    const f = read - whole
    const h0 = -f * (f - 1) * (f - 2) * SIXTH
    const h1 = (f + 1) * (f - 1) * (f - 2) * 0.5
    const h2 = -(f + 1) * f * (f - 2) * 0.5
    const h3 = (f + 1) * f * (f - 1) * SIXTH
    let writeIndex = this.writeIndex
    let inputIndex = this.inputIndex
    let low = state[LOW] as number
    let poison = 0
    for (let i = 0; i < frames; i++) {
      held.frame(i)
      const feedback = current[FEEDBACK] as number
      const mix = current[MIX] as number
      const x = input[i] as number
      poison += x * 0
      inputLine[inputIndex] = x
      inputIndex = (inputIndex + 1) & inputMask
      const at = writeIndex - whole
      const delayed = h0 * (line[(at + 1) & mask] as number) + h1 * (line[at & mask] as number) + h2 * (line[(at - 1) & mask] as number) + h3 * (line[(at - 2) & mask] as number)
      low = delayed * undamped + low * damping
      let y = x + low * feedback
      if (y < TINY && y > -TINY) y = 0
      line[writeIndex] = y
      writeIndex = (writeIndex + 1) & mask
      out[i] = x * (1 - mix) + y * mix
    }
    this.writeIndex = writeIndex
    this.inputIndex = inputIndex
    state[POISON] = poison
    state[LOW] = low
    this.finish()
  }

  /**
   * A block under a buffer, or while a glide runs. Per frame: the parameters a buffer moves; the period through `exp2At` when
   * Pitch or Transpose moved, and the glides' targets with it; each glide one frame on, the read's in locals (handed to the state
   * and back around a `retune`), the tap's and the depth's through `advance`; the read's coefficients when it moved. Every 16
   * frames what the tuning and the position derive from the settings (`retune`).
   */
  private processMoving(frames: number, input: Float32Array, out: Float32Array, buffered: boolean): void {
    const held = this.held
    const state = this.state
    const current = held.current
    const line = this.line
    const mask = this.mask
    const inputLine = this.inputLine
    const inputMask = this.inputMask
    let feedback = current[FEEDBACK] as number
    let damping = current[DAMPING] as number
    let mix = current[MIX] as number
    let writeIndex = this.writeIndex
    let inputIndex = this.inputIndex
    let low = state[LOW] as number
    let struck = state[POSITION_ON] === 1
    // The read's glide.
    const alpha = state[ALPHA] as number
    let target = state[READ + G_TARGET] as number
    let one = state[READ + G_ONE] as number
    let two = state[READ + G_TWO] as number
    let value = state[READ + G_VALUE] as number
    // The read's coefficients, worked out again only when the read moved.
    let last = -1
    let whole = 0
    let h0 = 0
    let h1 = 0
    let h2 = 0
    let h3 = 0
    // At each stretch `retune` when the period, Feedback, Damp or Position can have moved (Mix alone leaves the read where it is).
    const pitched = held.isBuffered(PITCH) || held.isBuffered(TRANSPOSE)
    const tuned = held.isBuffered(FEEDBACK) || held.isBuffered(DAMPING) || held.isBuffered(POSITION)
    let poison = 0
    for (let i = 0; i < frames; i++) {
      if (buffered) {
        held.frame(i)
        const stretch = (i & (MODULATION_BLOCK - 1)) === 0
        if (stretch && held.sampled > 0) held.sample(stretchEnd(i, frames))
        if (stretch && (i === 0 || pitched || tuned)) {
          if (pitched) this.periodFrame()
          // The read's glide to the state: `retune` may set a new target.
          state[READ + G_TARGET] = target
          state[READ + G_ONE] = one
          state[READ + G_TWO] = two
          state[READ + G_VALUE] = value
          this.retune()
          state[FRESH] = 0
          struck = state[POSITION_ON] === 1
          target = state[READ + G_TARGET] as number
          one = state[READ + G_ONE] as number
          two = state[READ + G_TWO] as number
          value = state[READ + G_VALUE] as number
        } else if (pitched && this.periodFrame() === 1) {
          // The period moved inside a stretch: the read's target and the tap's with it (the tuning stays the stretch's). The targets
          // now come from a period `retune` did not work them out from, so the next `retune` works them out again, whatever period
          // it finds.
          target = (state[PERIOD] as number) - (state[COMP] as number)
          if (struck && (state[BETA] as number) > 0) this.tapTarget()
          state[SEEN_PERIOD] = UNSEEN
        }
        feedback = current[FEEDBACK] as number
        damping = current[DAMPING] as number
        mix = current[MIX] as number
      }
      // `advance` written out on the locals: through `advance` the gliding block costs about 15% more (`node/comb/glide`).
      if (one !== target || two !== target || value !== target) {
        one += alpha * (target - one)
        two += alpha * (one - two)
        value += alpha * (two - value)
        if (one - target < NEAR && one - target > -NEAR && two - target < NEAR && two - target > -NEAR && value - target < NEAR && value - target > -NEAR) {
          one = target
          two = target
          value = target
        }
      }
      let read = value
      if (read < MIN_READ) read = MIN_READ
      if (read !== last) {
        last = read
        whole = read | 0
        const f = read - whole
        h0 = -f * (f - 1) * (f - 2) * SIXTH
        h1 = (f + 1) * (f - 1) * (f - 2) * 0.5
        h2 = -(f + 1) * f * (f - 2) * 0.5
        h3 = (f + 1) * f * (f - 1) * SIXTH
      }
      const x = input[i] as number
      poison += x * 0
      inputLine[inputIndex] = x
      let enter = x
      if (struck) {
        this.advance(TAP)
        this.advance(DEPTH)
        let tap = state[TAP + G_VALUE] as number
        if (tap < MIN_TAP) tap = MIN_TAP
        const tapWhole = tap | 0
        const tf = tap - tapWhole
        const depth = state[DEPTH + G_VALUE] as number
        const was = inputIndex - tapWhole
        const then =
          -tf * (tf - 1) * (tf - 2) * SIXTH * (inputLine[(was + 1) & inputMask] as number) +
          (tf + 1) * (tf - 1) * (tf - 2) * 0.5 * (inputLine[was & inputMask] as number) -
          (tf + 1) * tf * (tf - 2) * 0.5 * (inputLine[(was - 1) & inputMask] as number) +
          (tf + 1) * tf * (tf - 1) * SIXTH * (inputLine[(was - 2) & inputMask] as number)
        enter = (x - depth * then) / (1 + depth)
      }
      inputIndex = (inputIndex + 1) & inputMask
      const at = writeIndex - whole
      const delayed = h0 * (line[(at + 1) & mask] as number) + h1 * (line[at & mask] as number) + h2 * (line[(at - 1) & mask] as number) + h3 * (line[(at - 2) & mask] as number)
      low = delayed * (1 - damping) + low * damping
      let y = enter + low * feedback
      if (y < TINY && y > -TINY) y = 0
      line[writeIndex] = y
      writeIndex = (writeIndex + 1) & mask
      out[i] = x * (1 - mix) + y * mix
    }
    state[READ + G_TARGET] = target
    state[READ + G_ONE] = one
    state[READ + G_TWO] = two
    state[READ + G_VALUE] = value
    this.writeIndex = writeIndex
    this.inputIndex = inputIndex
    state[POISON] = poison
    state[LOW] = low
    this.finish()
  }

  /**
   * The block's end (rule 4): the lowpass under 1e-20 to 0; after an input frame or a state that is not finite, the loop back to 0
   * (its line, the position's line, the lowpass). The position goes out once its depth has glided to 0 at 0.
   */
  private finish(): void {
    const state = this.state
    this.period = state[PERIOD] as number
    const poison = state[POISON] as number
    let low = state[LOW] as number
    state[FRESH] = 0
    if (poison !== poison || low - low !== 0) {
      low = low - low === 0 ? low : 0
      scrubNonFinite(this.line)
      scrubNonFinite(this.inputLine)
    }
    state[LOW] = low >= TINY || low <= -TINY ? low : 0
    if (state[POSITION_ON] === 1 && state[BETA] === 0 && still(state, DEPTH)) state[POSITION_ON] = 0
  }
}

/**
 * How often the comb's loop comes round at the settings in `values`: one period of Pitch plus Transpose, held as the node holds
 * it. The engine passes the values the node holds (ADR-0005 `tailSeconds`: a comb bound to the note playing C1 declares C1's tail);
 * `nodeTailSeconds` passes the stored ones unless it is given the held.
 */
const combPeriod = (values: Float64Array): number =>
  1 / Math.min(MAX_FREQUENCY, Math.max(MIN_FREQUENCY, 440 * 2 ** ((heldValue(values, PARAMS, PITCH) + heldValue(values, PARAMS, TRANSPOSE) - 69) / 12)))

/**
 * How long the comb rings after its input stops (ADR-0005 `tailSeconds`): its loop at its feedback (the lowpass inside passes the
 * lows at full gain, so the feedback bounds a round's gain), until it is 80 dB down, capped.
 */
const combTailSeconds = (_setup: NodeSetup, values: Float64Array): number => feedbackTailSeconds(combPeriod(values), heldValue(values, PARAMS, FEEDBACK))

export const combNode: NodeDefinition = {
  type: 'comb',
  label: 'Comb',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  // A resonator: the plan counts it with the sources, which never sleep (ADR-0008).
  generator: true,
  tailSeconds: combTailSeconds,
  // No gap: a resonator rings without leaving silence (its loop is 1 / 20 Hz at most).
  create: ({ sampleRate }) => new Comb(sampleRate),
}
