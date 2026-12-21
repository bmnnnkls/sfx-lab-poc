import { EDGE_FIELDS, applyEdges, createBlepState, edgeResidualsAt, resetBlep } from '../aa/blep'
import { Oversampler } from '../aa/halfband'
import { MAX_BLOCK_FRAMES } from '../block'
import { exp2At, sinTurnAt } from '../fast-math'
import { lanePhase } from '../random'
import { type DspNode, type NodeDefinition, type NodeIO, type ParamFrame, type ParamSpec, type ProcessContext, type VoiceState, oversamplingFactor } from '../types'
import { TRIGGER } from '../voice-facts'
import { HeldParams, everyParam } from './held-params'

const WAVEFORMS = ['sine', 'saw', 'pulse', 'triangle'] as const
const RETRIGGERS = ['free', 'note'] as const
const SWITCH = ['off', 'on'] as const

/** The range of a pitch parameter (ADR-0003): MIDI note numbers, the sampler's and the comb's too, so a route's depth means the same semitones on each. */
const LOWEST_PITCH = 0
const HIGHEST_PITCH = 135

const PARAMS: readonly ParamSpec[] = [
  { id: 'waveform', label: 'Wave', min: 0, max: WAVEFORMS.length - 1, default: 0, step: 1, options: WAVEFORMS, smoothMs: 0 },
  // 57 is the 220 Hz the Freq parameter it replaces stood at.
  { id: 'pitch', label: 'Pitch', min: LOWEST_PITCH, max: HIGHEST_PITCH, default: 57, format: 'midiNote', rate: 'audio', mainInput: true },
  { id: 'detune', label: 'Detune', min: -1200, max: 1200, default: 0, step: 1, unit: 'ct', rate: 'audio' },
  { id: 'width', label: 'Width', min: 0.01, max: 0.99, default: 0.5, step: 0.01, rate: 'audio' },
  // Read at a start only, so never ramped: a set lands at the next start whatever its ramp would have been.
  { id: 'phase', label: 'Phase', min: 0, max: 1, default: 0, format: 'phase', smoothMs: 0 },
  { id: 'retrigger', label: 'Retrigger', min: 0, max: RETRIGGERS.length - 1, default: 0, step: 1, options: RETRIGGERS, smoothMs: 0 },
  // Structural: the naive path keeps no correction and is never oversampled, so a change rebuilds the node under the install's dip
  // rather than jump the two frames the corrected waves run late by (ADR-0010).
  { id: 'lofi', label: 'Lo-fi', min: 0, max: SWITCH.length - 1, default: 0, step: 1, options: SWITCH, smoothMs: 0, structural: true },
]

const WAVEFORM = 0
const PITCH = 1
const DETUNE = 2
const WIDTH = 3
const PHASE = 4
const RETRIGGER = 5
const LOFI = 6

/** Indices of `WAVEFORMS`. */
const SINE = 0
const SAW = 1
const PULSE = 2
const TRIANGLE = 3
/** The index of *note* in `RETRIGGERS`. */
const NOTE = 1

/** The inputs, in ADR-0003's order. */
const PM_IN = 0
const FM_IN = 1
const SYNC_IN = 2

/** `derived`'s fields: the frequency the pitch and the detune make, the pitch and detune it is for, and the exponent `exp2At` converts in place. */
const HZ = 0
const SEEN_PITCH = 1
const SEEN_DETUNE = 2
const EXPONENT = 3

/** `state`'s fields, the doubles the node keeps between blocks (in elements: a double field or argument boxes; ADR-0005 rule 1). */
/** The read phase of the next frame to render, in [0, 1): the phase with `pm` in it. */
const R = 0
/** The last `pm` frame taken: the next step adds the change from it. */
const PM_LAST = 1
/** The last `sync` frame: a rise from it through 0 is a reset. */
const SYNC_LAST = 2
/** The width the next naive frame uses: a frame's width acts on the frame after it, as its frequency does. */
const WIDTH_LAST = 3
/** The voice's `TRIGGER` fact last seen; NaN before the first block of a start. */
const SEEN_TRIGGER = 4
/** The lane's time offset, in seconds: its fixed draw times `LANE_SECONDS` (0 for lane 0). */
const LANE_OFFSET = 5
/** The frequency the pitch makes at the block's first frame, in Hz, with no `fm`: what a start's lane offset is worked out from. */
const HZ_FIRST = 6
/** The constant path's increment, in turns a frame. */
const INC = 7
/** The read phase a note's restart goes to. */
const RESTART_TO = 8
/** Under `high`: the last base frame's increment, from which the next block's first is stepped up by a line. */
const INC_PREV = 9
/** The wave the last block rendered (an index of `WAVEFORMS`), −1 before the first block of a start. */
const SHAPE_LAST = 10
/** At a start: the block's first `pm` frame, 0 when none is wired or it is not a finite number (`starts`). */
const PM_FIRST = 11
const STATE_SIZE = 12

/** `seg`'s fields: what `resetStep` and `crossings` read and write, so no double crosses a call. */
/** The phase a stretch of a step starts at, in [0, 1). */
const SEG_A = 0
/** Where it ends, unwrapped: `SEG_A` plus the phase it moves by. */
const SEG_B = 1
/** The phase it moves by in a whole frame, the rate the edge's fraction is worked out with. */
const SEG_RATE = 2
/** The frame time after the stretch ends, so an edge in it lies at least this far before the next frame. */
const SEG_TAIL = 3
/** The width of a pulse. */
const SEG_WIDTH = 4
/** A reset: the phase it comes from moving by `SEG_RATE`, the time in the step it lands at, the phase it goes to, and the step's own increment after it. */
const SEG_FROM = 5
const SEG_AT = 6
const SEG_TO = 7
const SEG_INC = 8
/** Scratch for `sinTurnAt`. */
const SEG_SINE = 9
/** A change of wave: the old wave's value and slope (per frame) at the read phase, then the new one's (`waveChange`). */
const SEG_OLD = 10
const SEG_NEW = 12
/** A sine's reset: the four residuals of its edge, for the frames j − 1 to j + 2 (`edgeResidualsAt`). */
const SEG_RESIDUALS = 14
const SEG_SIZE = 18

/** A lane starts its time offset of this many seconds times its draw into the cycle (X22). */
const LANE_SECONDS = 0.05

/** Edges one frame can make at most: a width that jumps (1), and a reset with a stretch before and after it (2 + 1 + 2). */
const EDGES_PER_FRAME = 6
/** The core's frames a block at most: twice a block under `high`. */
const CORE_FRAMES = 2 * MAX_BLOCK_FRAMES
/** `EDGE_FIELDS` as a module-local (an imported constant read in a hot loop can box, `gotchas.md`). */
const FIELDS = EDGE_FIELDS

/**
 * Scratch shared by every oscillator (no `process` runs inside another): the edge list a block's core notes, the parameters taken
 * per frame (`HeldParams.lane`), the core's increments, widths and inputs at its own rate, the sines of a block, and the core's
 * output under `high`.
 */
const EDGES = new Float64Array(CORE_FRAMES * EDGES_PER_FRAME * FIELDS)
const WAVES = new Float64Array(MAX_BLOCK_FRAMES)
const PITCHES = new Float64Array(MAX_BLOCK_FRAMES)
const DETUNES = new Float64Array(MAX_BLOCK_FRAMES)
const BASE_INCS = new Float64Array(MAX_BLOCK_FRAMES)
const BASE_WIDTHS = new Float64Array(MAX_BLOCK_FRAMES)
const INCS = new Float64Array(CORE_FRAMES)
const WIDTHS = new Float64Array(CORE_FRAMES)
const UP_PM = new Float32Array(CORE_FRAMES)
const UP_SYNC = new Float32Array(CORE_FRAMES)
const SINES = new Float64Array(CORE_FRAMES)
const CORE = new Float32Array(CORE_FRAMES)

/** The naive waves before I5, *Lo-fi*'s, as they were: the square is a pulse at 0.5. */
const naiveAt = (shape: number, phase: number, width: number): number => {
  if (shape === SAW) return 2 * phase - 1
  if (shape === PULSE) return phase < width ? 1 : -1
  if (shape === TRIANGLE) return 1 - 4 * Math.abs(phase - 0.5)
  return Math.sin(2 * Math.PI * phase)
}

/**
 * The oscillator (ADR-0011 rule 1, ADR-0014): a band-limited sine, saw, pulse and triangle at a pitch, a note number (ADR-0003;
 * `Note.pitch` is its usual binding): `f = 440 · 2^((pitch − 69) / 12 + detune / 1200) · (1 + fm)`.
 *
 * **The waves.** Each frame the core renders the naive wave at its read phase and notes every edge it makes on the way to the
 * next frame in the kit's edge list, at the fraction of the frame where it lies (`aa/blep.ts`): the saw's wrap, the pulse's two
 * edges and a jump of its width, the triangle's corners, a reset by `sync` or a note's restart by the height of the jump it makes
 * (and its change of slope); a phase running backwards wraps the other way and is corrected the same way. `applyEdges` then
 * band-limits the block once and puts it two frames late. The sine has no edge: it goes through `sinTurn` (its harmonics under
 * −169 dBFS) and delays itself the same two frames through the same state, so a change of wave moves nothing in time and the
 * frames on each side of it are the waves' own. The sine never passes the top's taps: a reset of it (`sync`, a note's
 * restart) adds the edge's residuals to its own frames, as a change of wave does, so only the reset's top droops (the kernel's
 * sinc⁴) and the sine with `sync` wired is the sine. The sidebands `fm` and `pm` make are not band-limited at 1×; `high` is
 * what they have.
 *
 * **Its inputs** act on the step to the next frame, as the frequency always has: a frame's `fm` sets its step, its `pm` adds its
 * change to it (wrapped to the nearer way round, since a phase wraps), its width is the next naive frame's, and a rise of `sync`
 * through 0 between the frame before and this one restarts the cycle at `phase` at the same fraction of the step after this one
 * (a line through the two frames). So the output answers each input three frames later, two of them the correction's.
 *
 * **Starts.** A start (creation, `reset()`, and with *note* a note start of its voice, the `TRIGGER` fact) puts the read phase at
 * `phase` plus the lane's time offset times the frequency the pitch makes at the first frame it renders (X22: two oscillators of
 * a lane at any ratio keep their relation), plus `pm`. A creation or a reset begins there; a note's restart is a reset at the
 * start of the step after the block's first frame, band-limited as `sync`'s. *free* runs on across notes, as does every
 * oscillator outside a voice.
 *
 * **Paths.** One branch before the loops (ADR-0005 rule 2, `gotchas.md`): a block with no parameter under a buffer, no input
 * wired and no restart runs the constant loops (`sineConstant`, `edgesConstant`), with the frequency worked out with `2 **` only
 * when Pitch or Detune changed (rules 3 and 7); any other runs `processVarying`, which takes the parameters per frame
 * (`HeldParams.lane`) and converts a moving pitch through `exp2At`. The wave is taken once a block, at its first frame (an enum
 * chooses a path; it is no level, ADR-0005 rule 3): under a buffer a change lands at the next block, and the jump it makes at the
 * block's first frame is band-limited as an edge (`waveChange`). Under `high` (`oversampling: 1`, so 2×) the core
 * runs at twice the rate, its increments, widths and inputs stepped up by a line between frames, and comes down through the
 * halfband (`aa/halfband.ts`). *Lo-fi* is the naive waves before I5, bit for bit, at every quality (`processLofi`; decision 12).
 *
 * Parameters are held inside their ranges, and a value that is not a finite number keeps the last one (`HeldParams`). Rule 4: a
 * read phase, a `pm` or a `sync` that is not a finite number at a block's end goes back to 0.
 */
class Oscillator implements DspNode {
  /** Every parameter enters the frequency or the wave directly: read per frame under a buffer. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  /** `HZ`, `SEEN_PITCH`, `SEEN_DETUNE` and `EXPONENT`: doubles in elements, never in fields or arguments, which box (rule 1). */
  private readonly derived = Float64Array.of(0, Number.NaN, Number.NaN, 0)
  /** `derived[HZ]` came from `exp2`, under a buffer: the next block without one works it out with `2 **` again. */
  private fast = false
  private readonly state = new Float64Array(STATE_SIZE)
  private readonly seg = new Float64Array(SEG_SIZE)
  /** The correction's state at the core's rate (`aa/blep.ts`), the sine's two frames of delay too. */
  private readonly blep = createBlepState()
  /** 1 until the first block after a creation or a reset has begun at the start. */
  private starting = 1
  /** The phase *Lo-fi* reads its wave at; a field as before I5 (initialized, so a number: rule 1). */
  private phase = 0

  constructor(
    lane: number,
    /** *Lo-fi*: the naive path, read in `create`. */
    private readonly lofi: boolean,
    /** Under `high`: the 2× oversampler, null at every other quality and under *Lo-fi*. */
    private readonly oversampler: Oversampler | null,
  ) {
    this.state[LANE_OFFSET] = lanePhase(lane) * LANE_SECONDS
    this.rest()
  }

  reset(): void {
    this.held.reset()
    this.rest()
  }

  /** The state of a node made now, the lane's offset kept. */
  private rest(): void {
    const state = this.state
    state[R] = 0
    state[PM_LAST] = 0
    state[SYNC_LAST] = 0
    state[WIDTH_LAST] = 0.5
    state[SEEN_TRIGGER] = Number.NaN
    state[INC_PREV] = 0
    state[SHAPE_LAST] = -1
    this.derived[SEEN_PITCH] = Number.NaN
    this.derived[SEEN_DETUNE] = Number.NaN
    this.fast = false
    this.starting = 1
    this.phase = 0
    resetBlep(this.blep)
    if (this.oversampler !== null) this.oversampler.reset()
  }

  /** The frequency, worked out with `2 **` when Pitch or Detune changed, or when the last one came from `exp2`. */
  private derive(): void {
    const current = this.held.current
    const derived = this.derived
    const pitch = current[PITCH] as number
    const detune = current[DETUNE] as number
    if (pitch !== derived[SEEN_PITCH] || detune !== derived[SEEN_DETUNE] || this.fast) {
      derived[SEEN_PITCH] = pitch
      derived[SEEN_DETUNE] = detune
      this.fast = false
      derived[HZ] = 440 * 2 ** ((pitch - 69) / 12 + detune / 1200)
    }
  }

  process({ frames, sampleRate, voice }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const inputs = io.inputs
    const pm = inputs[PM_IN]?.[0] ?? null
    const fm = inputs[FM_IN]?.[0] ?? null
    const sync = inputs[SYNC_IN]?.[0] ?? null
    const held = this.held
    const buffered = held.begin(params)
    const restart = voice === undefined ? 0 : this.noteStart(voice)
    if (this.lofi) {
      this.processLofi(frames, sampleRate, out, pm, fm, sync, restart)
      return
    }
    const shape = Math.round(held.current[WAVEFORM] as number)
    if (this.oversampler !== null) {
      this.processHigh(frames, sampleRate, out, pm, fm, sync, shape, restart)
      return
    }
    if (buffered !== 0 || pm !== null || fm !== null || sync !== null || restart !== 0) {
      this.processVarying(frames, sampleRate, out, pm, fm, sync, shape, restart)
      return
    }
    this.derive()
    const state = this.state
    const hz = this.derived[HZ] as number
    const inc = hz / sampleRate
    // The constant loops wrap once a frame forwards: a frequency at or past the rate (a detuned top note at a low rate) runs the general one.
    if (!(inc < 1)) {
      this.processVarying(frames, sampleRate, out, pm, fm, sync, shape, restart)
      return
    }
    state[INC] = inc
    state[HZ_FIRST] = hz
    WIDTHS[0] = held.current[WIDTH] as number
    this.starts(null, null, 0)
    this.seg[SEG_INC] = inc
    this.waveChange(shape)
    if (shape === SINE) this.sineConstant(out, frames)
    else applyEdges(out, frames, EDGES, this.edgesConstant(out, frames, shape), this.blep)
  }

  /**
   * 1 when this block starts a note the node restarts on (*note*, a `TRIGGER` it has not seen, after the first block of a start),
   * else 0. The fact is taken whatever the choice, so a change to *note* restarts at the next note, not at once.
   */
  private noteStart(voice: Readonly<VoiceState>): number {
    const state = this.state
    const trigger = voice[TRIGGER] as number
    const seen = state[SEEN_TRIGGER] as number
    if (trigger === seen) return 0
    state[SEEN_TRIGGER] = trigger
    // NaN before the first block: a creation or a reset begins at the start anyway.
    if (seen !== seen || this.starting === 1) return 0
    return Math.round(this.held.current[RETRIGGER] as number) === NOTE ? 1 : 0
  }

  /**
   * A start, called every block (ADR-0005 rule 1): a method called only at a start stays at the interpreter's tier, where every
   * double it works with boxes (7.9 of 9.0 B/block in the probe's *steal* when it was so), while one called every block is
   * optimised with the paths that call it. Its doubles are `state`'s slots or locals of one kind, never a local that is a constant
   * on one path and a computed number on another (`gotchas.md`). Does nothing in a block with no start and no restart.
   *
   * Where a start goes (`RESTART_TO`): `phase`, the lane's offset at `HZ_FIRST` and the first `pm`. At the first block after a
   * creation or a reset the read phase begins there, and the inputs and the width are taken as they are, so nothing reads as a
   * change at the first frame (`WIDTHS` holds the block's widths at the core's rate); with a note's restart, `edgesVarying` and
   * `sineVarying` reset to it.
   */
  private starts(pm: Float32Array | null, sync: Float32Array | null, restart: number): void {
    if (this.starting === 0 && restart === 0) return
    const state = this.state
    state[PM_FIRST] = 0
    if (pm !== null) state[PM_FIRST] = pm[0] as number
    const first = state[PM_FIRST] as number
    if (!(first - first === 0)) state[PM_FIRST] = 0
    const start = (this.held.current[PHASE] as number) + (state[HZ_FIRST] as number) * (state[LANE_OFFSET] as number) + (state[PM_FIRST] as number)
    const r = start - Math.floor(start)
    if (r >= 0 && r < 1) state[RESTART_TO] = r
    else state[RESTART_TO] = 0
    if (this.starting === 0) return
    state[R] = state[RESTART_TO] as number
    state[PM_LAST] = state[PM_FIRST] as number
    state[SYNC_LAST] = 0
    if (sync !== null) state[SYNC_LAST] = sync[0] as number
    state[WIDTH_LAST] = WIDTHS[0] as number
    this.starting = 0
  }

  /**
   * The sine, its frequency and phase constant through the block: `sinTurn` of the phase, two frames late through the correction's
   * state (frame j is the sine of frame j − 2; the first two are the frames the block before left, whatever wave they were), and
   * that state left as `applyEdges` would leave it after frames with no edge, so the next block can be any wave.
   */
  private sineConstant(out: Float32Array, frames: number): void {
    const state = this.state
    const blep = this.blep
    const sines = SINES
    const inc = state[INC] as number
    let r = state[R] as number
    let a1 = (blep[0] as number) + (blep[1] as number)
    let a2 = blep[4] as number
    let a3 = blep[5] as number
    // The corrections still to come on frames 0 and 1: an edge the block before ended on, or a change of wave.
    let p0 = blep[2] as number
    let p1 = blep[3] as number
    for (let j = 0; j < frames; j++) {
      sines[j] = r
      sinTurnAt(sines, j)
      out[j] = a2
      a3 = a2
      a2 = a1
      a1 = (sines[j] as number) + p0
      p0 = p1
      p1 = 0
      r += inc
      if (r >= 1) r -= 1
    }
    // The correction's state after frames with no edge: the last three, and what is still to come on the next two (a block of one frame).
    blep[0] = a1
    blep[1] = 0
    blep[2] = p0
    blep[3] = p1
    blep[4] = a2
    blep[5] = a3
    state[R] = r
    state[WIDTH_LAST] = WIDTHS[0] as number
  }

  /**
   * A saw, a pulse or a triangle at a constant frequency (`INC`, in (0, 1) turns a frame: forwards, at most one wrap a frame) and
   * width, with no input: the naive frames into `out` and their edges into `EDGES`, as `EdgeWave` writes them (`kit-edges.ts`).
   * Returns the edges' count.
   */
  private edgesConstant(out: Float32Array, frames: number, shape: number): number {
    const state = this.state
    const edges = EDGES
    const inc = state[INC] as number
    let r = state[R] as number
    let count = 0
    if (shape === SAW) {
      for (let j = 0; j < frames; j++) {
        out[j] = 2 * r - 1
        const b = r + inc
        if (b >= 1) {
          r = b - 1
          const at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = r / inc
          edges[at + 2] = -2
          edges[at + 3] = 0
          count++
        } else r = b
      }
    } else if (shape === PULSE) {
      const w = WIDTHS[0] as number
      const before = state[WIDTH_LAST] as number
      // A width set from outside with no ramp: the frame the block starts on has the old one (a frame's width is the next one's).
      if (w !== before) {
        const step = (r < w ? 1 : -1) - (r < before ? 1 : -1)
        if (step !== 0) {
          edges[0] = 1
          edges[1] = 1
          edges[2] = step
          edges[3] = 0
          count = 1
        }
      }
      // The first frame has the width before; every later one this block's.
      let wl = before
      for (let j = 0; j < frames; j++) {
        out[j] = r < wl ? 1 : -1
        wl = w
        let b = r + inc
        if (r < w && b >= w) {
          const at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = (b - w) / inc
          edges[at + 2] = -2
          edges[at + 3] = 0
          count++
        }
        if (b >= 1) {
          b -= 1
          let at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = b / inc
          edges[at + 2] = 2
          edges[at + 3] = 0
          count++
          if (b >= w) {
            at = count * FIELDS
            edges[at] = j + 1
            edges[at + 1] = (b - w) / inc
            edges[at + 2] = -2
            edges[at + 3] = 0
            count++
          }
        }
        r = b
      }
    } else {
      // The slope turns by 8 · inc a frame at each corner: down at ½, up at the wrap.
      const bend = 8 * inc
      for (let j = 0; j < frames; j++) {
        out[j] = r < 0.5 ? 4 * r - 1 : 3 - 4 * r
        let b = r + inc
        if (r < 0.5 && b >= 0.5) {
          const at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = (b - 0.5) / inc
          edges[at + 2] = 0
          edges[at + 3] = -bend
          count++
        }
        if (b >= 1) {
          b -= 1
          let at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = b / inc
          edges[at + 2] = 0
          edges[at + 3] = bend
          count++
          if (b >= 0.5) {
            at = count * FIELDS
            edges[at] = j + 1
            edges[at + 1] = (b - 0.5) / inc
            edges[at + 2] = 0
            edges[at + 3] = -bend
            count++
          }
        }
        r = b
      }
    }
    state[R] = r
    state[WIDTH_LAST] = WIDTHS[0] as number
    return count
  }

  /**
   * The increments of the block's frames, in turns of the core's rate (`factor` times `sampleRate`), into `into`: the pitch and the
   * detune per frame (`exp2At` where they differ from the last converted, `2 **` through `derive` otherwise, rule 7) times
   * `1 + fm`. `HZ_FIRST` takes the first frame's frequency without `fm`. `frames`, `sampleRate` and `factor` are whole numbers,
   * so passing them boxes nothing.
   */
  private fillIncs(frames: number, sampleRate: number, factor: number, fm: Float32Array | null, into: Float64Array): void {
    const held = this.held
    const derived = this.derived
    this.derive()
    const pitches = held.isBuffered(PITCH) ? PITCHES : null
    const detunes = held.isBuffered(DETUNE) ? DETUNES : null
    const heldPitch = held.current[PITCH] as number
    const heldDetune = held.current[DETUNE] as number
    if (pitches !== null) held.lane(PITCH, pitches, frames)
    if (detunes !== null) held.lane(DETUNE, detunes, frames)
    let seenPitch = derived[SEEN_PITCH] as number
    let seenDetune = derived[SEEN_DETUNE] as number
    let converted = derived[HZ] as number
    let fast = this.fast
    const scale = 1 / (sampleRate * factor)
    for (let i = 0; i < frames; i++) {
      const pitch = pitches !== null ? (pitches[i] as number) : heldPitch
      const detune = detunes !== null ? (detunes[i] as number) : heldDetune
      if (pitch !== seenPitch || detune !== seenDetune) {
        seenPitch = pitch
        seenDetune = detune
        fast = true
        derived[EXPONENT] = (pitch - 69) / 12 + detune / 1200
        exp2At(derived, EXPONENT)
        converted = 440 * (derived[EXPONENT] as number)
      }
      if (i === 0) this.state[HZ_FIRST] = converted
      into[i] = (fm !== null ? converted * (1 + (fm[i] as number)) : converted) * scale
    }
    derived[SEEN_PITCH] = seenPitch
    derived[SEEN_DETUNE] = seenDetune
    derived[HZ] = converted
    this.fast = fast
  }

  /** A block at 1× under a buffer, with an input wired or with a restart: every parameter per frame into the core's arrays, then the core. */
  private processVarying(frames: number, sampleRate: number, out: Float32Array, pm: Float32Array | null, fm: Float32Array | null, sync: Float32Array | null, shape: number, restart: number): void {
    this.fillIncs(frames, sampleRate, 1, fm, INCS)
    this.held.lane(WIDTH, WIDTHS, frames)
    this.core(out, frames, pm, sync, shape, restart)
  }

  /**
   * A block under `high`: the increments and widths at the base rate, stepped up to twice it by a line between frames (frame 2j
   * halfway from frame j − 1, frame 2j + 1 at frame j), the inputs the same, the core at twice the rate into `CORE`, and down
   * through the halfband into `out`.
   */
  private processHigh(frames: number, sampleRate: number, out: Float32Array, pm: Float32Array | null, fm: Float32Array | null, sync: Float32Array | null, shape: number, restart: number): void {
    const state = this.state
    const oversampler = this.oversampler as Oversampler
    this.fillIncs(frames, sampleRate, 2, fm, BASE_INCS)
    this.held.lane(WIDTH, BASE_WIDTHS, frames)
    // A start takes its first frames as they are: the line from them to themselves.
    // (Stores of one kind each, no ternary of a constant and a frame: `starts`' rule.)
    if (this.starting === 1) {
      state[INC_PREV] = BASE_INCS[0] as number
      state[WIDTH_LAST] = BASE_WIDTHS[0] as number
      state[PM_LAST] = 0
      if (pm !== null) state[PM_LAST] = pm[0] as number
      const first = state[PM_LAST] as number
      if (!(first - first === 0)) state[PM_LAST] = 0
      state[SYNC_LAST] = 0
      if (sync !== null) state[SYNC_LAST] = sync[0] as number
    }
    let inc = state[INC_PREV] as number
    let width = state[WIDTH_LAST] as number
    for (let j = 0; j < frames; j++) {
      const nextInc = BASE_INCS[j] as number
      const nextWidth = BASE_WIDTHS[j] as number
      INCS[2 * j] = 0.5 * (inc + nextInc)
      INCS[2 * j + 1] = nextInc
      WIDTHS[2 * j] = 0.5 * (width + nextWidth)
      WIDTHS[2 * j + 1] = nextWidth
      inc = nextInc
      width = nextWidth
    }
    state[INC_PREV] = inc
    if (pm !== null) stepUp(pm, UP_PM, frames, state, PM_LAST, 1)
    if (sync !== null) stepUp(sync, UP_SYNC, frames, state, SYNC_LAST, 0)
    const doubled = 2 * frames
    this.core(CORE, doubled, pm !== null ? UP_PM : null, sync !== null ? UP_SYNC : null, shape, restart)
    const output = oversampler.output
    // A frame that is not a finite number (a NaN on an input) goes into the halfband's feedback as 0, or it would stay there.
    for (let j = 0; j < doubled; j++) {
      const value = CORE[j] as number
      output[j] = value - value === 0 ? value : 0
    }
    oversampler.down(out, frames)
  }

  /** The core over `frames` frames of its own rate, `INCS` and `WIDTHS` filled: the sine, or the waves with edges and their correction. */
  private core(target: Float32Array, frames: number, pm: Float32Array | null, sync: Float32Array | null, shape: number, restart: number): void {
    this.starts(pm, sync, restart)
    this.seg[SEG_INC] = INCS[0] as number
    this.waveChange(shape)
    // The sine never passes the top's taps: its resets (a sync, a note's restart) add their residuals to its own frames.
    if (shape === SINE) this.sineVarying(target, frames, pm, sync, restart)
    else applyEdges(target, frames, EDGES, this.edgesVarying(target, frames, shape, pm, sync, restart), this.blep)
    // Rule 4: a NaN frame on an input reaches the correction's state (the frames it holds back); it goes back to 0 there, so the
    // next block starts finite. Only the inputs carry one in: the parameters are held finite.
    const blep = this.blep
    for (let i = 0; i < 6; i++) {
      const value = blep[i] as number
      if (!(value - value === 0)) blep[i] = 0
    }
  }

  /**
   * A change of wave at the block's start (the wave is read once a block): the naive wave jumps, at the first frame, from the old
   * wave to the new one at the same phase, and changes its slope. That jump is an edge exactly at frame 0, between the frame
   * before and this block's first, whose correction falls on the frame before, frame 0 and frame 1 (`aa/blep.ts` at a fraction
   * of 0: nothing on the frame two before, which is final), all three still in the correction's state: it is added there. The
   * slopes are per frame at the block's first increment (`SEG_INC`), the pulse's at the width its first frame uses. Not at a
   * start, which has no frame before. Called every block, as `starts` is and for its reason (a method run only at a change stays
   * at the interpreter's tier, where its doubles box); does nothing while the wave holds.
   */
  private waveChange(shape: number): void {
    const state = this.state
    const last = state[SHAPE_LAST] as number
    if (shape === last) return
    state[SHAPE_LAST] = shape
    if (last < 0) return
    const seg = this.seg
    const r = state[R] as number
    const inc = seg[SEG_INC] as number
    // The old wave and the new one at the read phase: each one's value into `seg[slot]`, its slope per frame into `seg[slot + 1]`.
    for (let k = 0; k < 2; k++) {
      const wave = k === 0 ? last : shape
      const slot = k === 0 ? SEG_OLD : SEG_NEW
      if (wave === SAW) {
        seg[slot] = 2 * r - 1
        seg[slot + 1] = 2 * inc
      } else if (wave === PULSE) {
        if (r < (state[WIDTH_LAST] as number)) seg[slot] = 1
        else seg[slot] = -1
        seg[slot + 1] = 0
      } else if (wave === TRIANGLE) {
        if (r < 0.5) {
          seg[slot] = 4 * r - 1
          seg[slot + 1] = 4 * inc
        } else {
          seg[slot] = 3 - 4 * r
          seg[slot + 1] = -4 * inc
        }
      } else {
        seg[slot] = r
        sinTurnAt(seg, slot)
        seg[slot + 1] = 2 * Math.PI * Math.cos(2 * Math.PI * r) * inc
      }
    }
    const step = (seg[SEG_NEW] as number) - (seg[SEG_OLD] as number)
    const slope = (seg[SEG_NEW + 1] as number) - (seg[SEG_OLD + 1] as number)
    if (!(step - step === 0 && slope - slope === 0)) return
    const blep = this.blep
    // The residuals at a fraction of 0 (`applyEdges`' four sums with d = 0): 1/24 and 1/120 before it, −1/2 and 7/30 at it, −1/24 and 1/120 after.
    blep[1] = (blep[1] as number) + step / 24 + slope / 120
    blep[2] = (blep[2] as number) - 0.5 * step + (7 / 30) * slope
    blep[3] = (blep[3] as number) - step / 24 + slope / 120
  }

  /**
   * The sine under a buffer, with an input wired or a restart: as `sineConstant`, its step per frame from `INCS` plus `pm`'s change.
   * A reset by `sync` or a note's restart is `resetStep`'s edge, its four residuals (`edgeResidualsAt`) added to the frames
   * around it with no taps, as `waveChange` adds its own: the sine's own signal never passes the top's taps, and only the reset's
   * top droops (the kernel's sinc⁴).
   */
  private sineVarying(target: Float32Array, frames: number, pm: Float32Array | null, sync: Float32Array | null, restart: number): void {
    const state = this.state
    const seg = this.seg
    const blep = this.blep
    const sines = SINES
    const incs = INCS
    let r = state[R] as number
    let pmLast = state[PM_LAST] as number
    let syncLast = state[SYNC_LAST] as number
    let a1 = (blep[0] as number) + (blep[1] as number)
    let a2 = blep[4] as number
    let a3 = blep[5] as number
    let p0 = blep[2] as number
    let p1 = blep[3] as number
    for (let j = 0; j < frames; j++) {
      sines[j] = r
      sinTurnAt(sines, j)
      target[j] = a2
      // Frame j − 1 (`a2`) and frame j (`a1`) take the corrections still to come; `p0` and `p1` are frames j + 1 and j + 2's.
      a3 = a2
      a2 = a1
      a1 = (sines[j] as number) + p0
      p0 = p1
      p1 = 0
      const inc = incs[j] as number
      let delta = inc
      if (pm !== null) {
        const now = pm[j] as number
        let change = now - pmLast
        change -= Math.round(change)
        delta += change
        pmLast = now
      }
      // A reset in this step: where in it, or −1 (as `edgesVarying`).
      let reset = -1
      if (sync !== null) {
        const s = sync[j] as number
        if (syncLast <= 0 && s > 0) {
          reset = syncLast / (syncLast - s)
          let to = (this.held.current[PHASE] as number) + pmLast
          to -= Math.floor(to)
          seg[SEG_TO] = to >= 0 && to < 1 ? to : 0
        }
        syncLast = s
      }
      if (j === 0 && restart === 1) {
        reset = 0
        seg[SEG_TO] = state[RESTART_TO] as number
      }
      if (reset >= 0) {
        seg[SEG_FROM] = r
        seg[SEG_RATE] = delta
        seg[SEG_AT] = reset
        seg[SEG_INC] = inc
        // The edge between frames j and j + 1: its residuals on frames j − 1 to j + 2.
        if (this.resetStep(SINE, 0, j + 1) === 1) {
          edgeResidualsAt(EDGES, 0, seg, SEG_RESIDUALS)
          a2 += seg[SEG_RESIDUALS] as number
          a1 += seg[SEG_RESIDUALS + 1] as number
          p0 += seg[SEG_RESIDUALS + 2] as number
          p1 += seg[SEG_RESIDUALS + 3] as number
        }
        r = seg[SEG_A] as number
        continue
      }
      const b = r + delta
      r = b - Math.floor(b)
      // A phase a hair below 0 comes back as 1 itself, which is 0.
      if (r >= 1) r = 0
    }
    blep[0] = a1
    blep[1] = 0
    blep[2] = p0
    blep[3] = p1
    blep[4] = a2
    blep[5] = a3
    state[R] = r - r === 0 ? r : 0
    state[PM_LAST] = pmLast - pmLast === 0 ? pmLast : 0
    if (sync !== null) state[SYNC_LAST] = syncLast - syncLast === 0 ? syncLast : 0
    // A call of no frames (a probe's settle) keeps the width it had.
    if (frames > 0) state[WIDTH_LAST] = WIDTHS[frames - 1] as number
  }

  /**
   * The saw, the pulse and the triangle (the sine is `sineVarying`'s) under a buffer, with an input wired or a restart: per frame,
   * the naive frame at the read phase, a jump of the pulse's width, the step by `INCS` plus `pm`'s change, and a reset by `sync` or a
   * restart, each edge noted. A step of a whole cycle or more notes no crossing (the wave is past the rate there: nothing to
   * band-limit). Returns the edges' count.
   */
  private edgesVarying(target: Float32Array, frames: number, shape: number, pm: Float32Array | null, sync: Float32Array | null, restart: number): number {
    const state = this.state
    const seg = this.seg
    const edges = EDGES
    const incs = INCS
    const widths = WIDTHS
    let r = state[R] as number
    let pmLast = state[PM_LAST] as number
    let syncLast = state[SYNC_LAST] as number
    let wl = state[WIDTH_LAST] as number
    let count = 0
    for (let j = 0; j < frames; j++) {
      let v: number
      // Never the sine, which `sineVarying` renders.
      if (shape === SAW) v = 2 * r - 1
      else if (shape === PULSE) v = r < wl ? 1 : -1
      else v = r < 0.5 ? 4 * r - 1 : 3 - 4 * r
      target[j] = v
      const inc = incs[j] as number
      let delta = inc
      if (pm !== null) {
        const now = pm[j] as number
        let change = now - pmLast
        change -= Math.round(change)
        delta += change
        pmLast = now
      }
      const w = widths[j] as number
      if (shape === PULSE && w !== wl) {
        // The width moved past the phase: a jump at this frame (its fraction 1), which the frame itself does not have yet.
        const step = (r < w ? 1 : -1) - v
        if (step !== 0) {
          const at = count * FIELDS
          edges[at] = j + 1
          edges[at + 1] = 1
          edges[at + 2] = step
          edges[at + 3] = 0
          count++
        }
      }
      wl = w
      // A reset in this step: where in it, or −1.
      let reset = -1
      if (sync !== null) {
        const s = sync[j] as number
        if (syncLast <= 0 && s > 0) {
          reset = syncLast / (syncLast - s)
          let to = (this.held.current[PHASE] as number) + pmLast
          to -= Math.floor(to)
          seg[SEG_TO] = to >= 0 && to < 1 ? to : 0
        }
        syncLast = s
      }
      if (j === 0 && restart === 1) {
        reset = 0
        seg[SEG_TO] = state[RESTART_TO] as number
      }
      if (reset >= 0) {
        seg[SEG_FROM] = r
        seg[SEG_RATE] = delta
        seg[SEG_AT] = reset
        seg[SEG_INC] = inc
        seg[SEG_WIDTH] = w
        count = this.resetStep(shape, count, j + 1)
        r = seg[SEG_A] as number
        continue
      }
      const b = r + delta
      if (delta < 1 && delta > -1) {
        seg[SEG_A] = r
        seg[SEG_B] = b
        seg[SEG_RATE] = delta
        seg[SEG_TAIL] = 0
        seg[SEG_WIDTH] = w
        count = this.crossings(shape, count, j + 1)
      }
      r = b - Math.floor(b)
      // A phase a hair below 0 comes back as 1 itself, which is 0.
      if (r >= 1) r = 0
    }
    state[R] = r - r === 0 ? r : 0
    state[PM_LAST] = pmLast - pmLast === 0 ? pmLast : 0
    state[SYNC_LAST] = syncLast - syncLast === 0 ? syncLast : 0
    state[WIDTH_LAST] = wl
    return count
  }

  /**
   * A step with a reset in it (`seg`: from `SEG_FROM` moving by `SEG_RATE` a frame, at `SEG_AT` of the step to `SEG_TO`, then by
   * `SEG_INC`): the stretch before it, the jump and turn of slope it makes, the stretch after it, each edge noted at its place for
   * the edge between frames `frame − 1` and `frame`. Leaves the phase the step ends at in `SEG_A`. Runs at a reset, not every frame.
   */
  private resetStep(shape: number, count: number, frame: number): number {
    const seg = this.seg
    const from = seg[SEG_FROM] as number
    const rate = seg[SEG_RATE] as number
    const at = seg[SEG_AT] as number
    const to = seg[SEG_TO] as number
    const inc = seg[SEG_INC] as number
    const w = seg[SEG_WIDTH] as number
    // Before it: from `from` for `at` of the step.
    const b1 = from + rate * at
    if (at > 0 && rate < 1 && rate > -1 && rate !== 0) {
      seg[SEG_A] = from
      seg[SEG_B] = b1
      seg[SEG_TAIL] = 1 - at
      count = this.crossings(shape, count, frame)
    }
    let there = b1 - Math.floor(b1)
    if (there >= 1) there = 0
    // The jump, from the wave where it got to the wave at the start, and its slope's turn, per frame.
    let step: number
    let slope: number
    if (shape === SAW) {
      step = 2 * (to - there)
      slope = 2 * (inc - rate)
    } else if (shape === PULSE) {
      step = (to < w ? 1 : -1) - (there < w ? 1 : -1)
      slope = 0
    } else if (shape === TRIANGLE) {
      step = (to < 0.5 ? 4 * to - 1 : 3 - 4 * to) - (there < 0.5 ? 4 * there - 1 : 3 - 4 * there)
      slope = (to < 0.5 ? 4 : -4) * inc - (there < 0.5 ? 4 : -4) * rate
    } else {
      seg[SEG_SINE] = to
      sinTurnAt(seg, SEG_SINE)
      step = seg[SEG_SINE] as number
      seg[SEG_SINE] = there
      sinTurnAt(seg, SEG_SINE)
      step -= seg[SEG_SINE] as number
      slope = 2 * Math.PI * (Math.cos(2 * Math.PI * to) * inc - Math.cos(2 * Math.PI * there) * rate)
    }
    if ((step !== 0 || slope !== 0) && step - step === 0 && slope - slope === 0) {
      const edges = EDGES
      const record = count * FIELDS
      edges[record] = frame
      edges[record + 1] = 1 - at
      edges[record + 2] = step
      edges[record + 3] = slope
      count++
    }
    // After it: from the start for the rest of the step.
    const b2 = to + inc * (1 - at)
    if (at < 1 && inc < 1 && inc > -1 && inc !== 0) {
      seg[SEG_A] = to
      seg[SEG_B] = b2
      seg[SEG_RATE] = inc
      seg[SEG_TAIL] = 0
      count = this.crossings(shape, count, frame)
    }
    let r = b2 - Math.floor(b2)
    if (!(r >= 0 && r < 1)) r = 0
    seg[SEG_A] = r
    return count
  }

  /**
   * The edges of a stretch of a step (`seg`: from `SEG_A` to `SEG_B`, unwrapped, at `SEG_RATE` a frame, ending `SEG_TAIL` before
   * the next frame), as the frame loop notes them for a whole step: an edge at phase x lies `SEG_TAIL + (SEG_B − x) / SEG_RATE`
   * before the next frame.
   */
  private crossings(shape: number, count: number, frame: number): number {
    const seg = this.seg
    const edges = EDGES
    const a = seg[SEG_A] as number
    const b = seg[SEG_B] as number
    const rate = seg[SEG_RATE] as number
    const tail = seg[SEG_TAIL] as number
    // The wave's points: the wrap (0, which is 1), where a saw falls by 2, a pulse rises by 2 and a triangle's slope turns up; and
    // a second one, the pulse's width (a fall by 2) or the triangle's peak (its slope turning down), crossed forwards. Backwards
    // a step is the other way and a turn of slope the same.
    // The sine's resets (`sineVarying` through `resetStep`) come here too: it has no such points.
    if (shape === SINE) return count
    let step = -2
    let turn = 0
    let second = -1
    let secondStep = 0
    let secondTurn = 0
    if (shape === PULSE) {
      step = 2
      second = seg[SEG_WIDTH] as number
      secondStep = -2
    } else if (shape === TRIANGLE) {
      step = 0
      turn = 8 * (rate < 0 ? -rate : rate)
      second = 0.5
      secondTurn = -turn
    }
    let at = count * FIELDS
    if (rate >= 0) {
      if (b >= 1) {
        edges[at] = frame
        edges[at + 1] = tail + (b - 1) / rate
        edges[at + 2] = step
        edges[at + 3] = turn
        at += FIELDS
      }
      if (second >= 0) {
        if (a < second && b >= second) {
          edges[at] = frame
          edges[at + 1] = tail + (b - second) / rate
          edges[at + 2] = secondStep
          edges[at + 3] = secondTurn
          at += FIELDS
        }
        if (b >= 1 + second) {
          edges[at] = frame
          edges[at + 1] = tail + (b - 1 - second) / rate
          edges[at + 2] = secondStep
          edges[at + 3] = secondTurn
          at += FIELDS
        }
      }
    } else {
      if (b < 0) {
        edges[at] = frame
        edges[at + 1] = tail + b / rate
        edges[at + 2] = -step
        edges[at + 3] = turn
        at += FIELDS
      }
      if (second >= 0) {
        if (a >= second && b < second) {
          edges[at] = frame
          edges[at + 1] = tail + (b - second) / rate
          edges[at + 2] = -secondStep
          edges[at + 3] = secondTurn
          at += FIELDS
        }
        if (b < second - 1) {
          edges[at] = frame
          edges[at + 1] = tail + (b + 1 - second) / rate
          edges[at + 2] = -secondStep
          edges[at + 3] = secondTurn
          at += FIELDS
        }
      }
    }
    return at / FIELDS
  }

  /**
   * *Lo-fi* (decision 12): the naive waves of the oscillator before I5, its arithmetic kept, so with no input wired, `phase` 0 and
   * *free* in lane 0 it is that oscillator bit for bit (`2 **` while neither Pitch nor Detune moves, `exp2At` per frame where they
   * do, the phase wrapped both ways, a phase that is not finite at a block's end back to 0). The new parameters and inputs act on
   * the same phase with no correction and no delay: the pulse at its width (the square at 0.5), `fm` as a fraction of the
   * frequency, `pm` added to the phase the wave is read at, a rise of `sync` restarting the cycle in the step after it at its
   * fraction, a start at `phase` plus the lane's offset, a note's restart at its first frame. Never oversampled.
   */
  private processLofi(frames: number, sampleRate: number, out: Float32Array, pm: Float32Array | null, fm: Float32Array | null, sync: Float32Array | null, restart: number): void {
    const held = this.held
    const derived = this.derived
    const state = this.state
    this.derive()
    const waves = held.isBuffered(WAVEFORM) ? WAVES : null
    const pitches = held.isBuffered(PITCH) ? PITCHES : null
    const detunes = held.isBuffered(DETUNE) ? DETUNES : null
    const heldShape = Math.round(held.current[WAVEFORM] as number)
    const heldPitch = held.current[PITCH] as number
    const heldDetune = held.current[DETUNE] as number
    if (waves !== null) held.lane(WAVEFORM, waves, frames)
    if (pitches !== null) held.lane(PITCH, pitches, frames)
    if (detunes !== null) held.lane(DETUNE, detunes, frames)
    held.lane(WIDTH, WIDTHS, frames)
    let seenPitch = derived[SEEN_PITCH] as number
    let seenDetune = derived[SEEN_DETUNE] as number
    let converted = derived[HZ] as number
    let fast = this.fast
    let phase = this.phase
    if (this.starting === 1 || restart === 1) {
      state[HZ_FIRST] = pitches !== null || detunes !== null ? 440 * 2 ** (((pitches !== null ? (pitches[0] as number) : heldPitch) - 69) / 12 + (detunes !== null ? (detunes[0] as number) : heldDetune) / 1200) : converted
      const start = (held.current[PHASE] as number) + (state[HZ_FIRST] as number) * (state[LANE_OFFSET] as number)
      phase = start - Math.floor(start)
      if (!(phase >= 0 && phase < 1)) phase = 0
      state[SYNC_LAST] = sync !== null ? (sync[0] as number) : 0
      this.starting = 0
    }
    let syncLast = state[SYNC_LAST] as number
    for (let i = 0; i < frames; i++) {
      const shape = waves !== null ? Math.round(waves[i] as number) : heldShape
      const pitch = pitches !== null ? (pitches[i] as number) : heldPitch
      const detune = detunes !== null ? (detunes[i] as number) : heldDetune
      if (pitch !== seenPitch || detune !== seenDetune) {
        seenPitch = pitch
        seenDetune = detune
        fast = true
        derived[EXPONENT] = (pitch - 69) / 12 + detune / 1200
        exp2At(derived, EXPONENT)
        converted = 440 * (derived[EXPONENT] as number)
      }
      const frequency = fm !== null ? converted + converted * (fm[i] as number) : converted
      let read = phase
      if (pm !== null) {
        read += pm[i] as number
        read -= Math.floor(read)
        if (read >= 1) read = 0
      }
      out[i] = naiveAt(shape, read, WIDTHS[i] as number)
      const step = frequency / sampleRate
      phase += step
      if (sync !== null) {
        const s = sync[i] as number
        if (syncLast <= 0 && s > 0) phase = (held.current[PHASE] as number) + step * (1 - syncLast / (syncLast - s))
        syncLast = s
      }
      // Into [0, 1) both ways (a frequency below 0 is through-zero FM); a phase a hair below 0 comes back as 1 itself, which is 0.
      if (phase >= 1 || phase < 0) {
        phase -= Math.floor(phase)
        if (phase >= 1) phase = 0
      }
    }
    derived[SEEN_PITCH] = seenPitch
    derived[SEEN_DETUNE] = seenDetune
    derived[HZ] = converted
    this.fast = fast
    state[SYNC_LAST] = syncLast - syncLast === 0 ? syncLast : 0
    // Rule 4: a phase that isn't finite (a NaN frame on an input) goes back to 0 for the next block; a finite one is kept as it is.
    this.phase = phase - phase === 0 ? phase : 0
  }
}

/**
 * `frames` frames of `input` stepped up to twice as many into `into`: frame 2j halfway from frame j − 1 (`state[last]` for j = 0),
 * 2j + 1 at frame j. With `phase` 1 the input is a phase in turns (`pm`) and halfway is the nearer way round: from 0.99 to 0 it is
 * 0.995, not 0.495, so a wrap of a phasor makes no half-cycle glitch in the core (which wraps each change to it the same way).
 */
const stepUp = (input: Float32Array, into: Float32Array, frames: number, state: Float64Array, last: number, phase: number): void => {
  let before = state[last] as number
  for (let j = 0; j < frames; j++) {
    const now = input[j] as number
    if (phase === 1) {
      let change = now - before
      change -= Math.round(change)
      into[2 * j] = before + 0.5 * change
    } else into[2 * j] = 0.5 * (before + now)
    into[2 * j + 1] = now
    before = now
  }
}

export const oscillatorNode: NodeDefinition = {
  type: 'oscillator',
  label: 'Oscillator',
  inputs: [
    { id: 'pm', label: 'PM', kind: 'audio', carries: 'phase' },
    { id: 'fm', label: 'FM', kind: 'audio', carries: 'value' },
    { id: 'sync', label: 'Sync', kind: 'audio', carries: 'trigger' },
  ],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  // One channel: the engine mixes it into a stereo node as it does any mono source.
  channels: 'mono',
  generator: true,
  // 1× under `normal`, 2× under `high` (ADR-0011 rule 3; decision 5).
  oversampling: 1,
  create: (setup) => {
    const lofi = Math.round(setup.structural[LOFI] as number) === 1
    const factor = oversamplingFactor(1, setup.quality)
    return new Oscillator(setup.lane, lofi, !lofi && factor === 2 ? new Oversampler(2) : null)
  },
}
