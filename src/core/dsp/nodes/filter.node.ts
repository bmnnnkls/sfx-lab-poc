import { MODULATION_BLOCK, SILENT_BLOCK, stretchEnd } from '../block'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { A1, A2, B0, B1, B2, DESIGN_CUTOFF, DESIGN_GAIN, DESIGN_MODE, DESIGN_Q, DESIGN_RATE, FILTER_MODES, RING, RING_BOOST, RING_SECONDS, RING_SECTIONS, designBiquadInto, designRing } from './biquad'
import { HeldParams } from './held-params'
import { MAX_TAIL_SECONDS, heldIn, limitsOf } from './tail'
import { FREQUENCY, NO_VOICE, PITCH } from '../voice-facts'

const PARAMS: readonly ParamSpec[] = [
  { id: 'mode', label: 'Mode', min: 0, max: FILTER_MODES.length - 1, default: 0, step: 1, options: FILTER_MODES, smoothMs: 0 },
  { id: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 2000, unit: 'Hz', rate: 'audio' },
  { id: 'resonance', label: 'Res', min: 0.1, max: 20, default: 0.707 },
  { id: 'keyTrack', label: 'Key track', min: 0, max: 1, default: 0, step: 0.01 },
  { id: 'gain', label: 'Gain', min: -24, max: 24, default: 0, unit: 'dB' },
  { id: 'slope', label: 'Slope', min: 0, max: 1, default: 0, step: 1, options: ['12 dB', '24 dB'], smoothMs: 0 },
]

const MODE = 0
const CUTOFF = 1
const RESONANCE = 2
const KEY_TRACK = 3
const GAIN = 4
const SLOPE = 5

/** The note at which key tracking leaves the cutoff where the knob says: middle C (ADR-0003 "Pitch": key tracking is a pitch amount around C4). */
const KEY_TRACK_CENTRE = 60

/** `Filter.note`'s fields. */
const NOTE_PITCH = 0
const HAS_NOTE = 1

/*
 * How much the voice's pitch moves the cutoff (Key track): 0 not at all, 1 by the same interval as the note (an octave up, an
 * octave brighter), in between partway: `2^(keyTrack · (pitch − 60) / 12)`. Outside a voice (a shared or insert stage) there is no
 * note, so nothing moves.
 */

/**
 * A biquad low-pass, high-pass, band-pass, notch, peak or shelf. Its cutoff is an audio-rate parameter: a modulation of it is a
 * route, added on the knob's logarithmic scale and clamped to its range (ADR-0004), so an envelope routed at a depth of one
 * octave per unit raises it by an octave at 1. At 24 dB two identical biquads run in a row, with their own state, on the same
 * coefficients.
 *
 * Node API v2 (ADR-0005): the coefficients are redesigned when a setting, the key-tracking ratio or the slope differs from
 * what they were made for (rule 3), into a typed array of the node (rule 1). Under a parameter buffer every setting is a
 * coefficient's, so none is read per frame: each stretch of 16 frames (`MODULATION_BLOCK`) takes the buffers' values at its last
 * frame (`stretchEnd`) and is designed once (rule 3: the filter and the EQ redesign every 16 frames under a parameter buffer).
 * Key tracking reads the voice's pitch fact (`PITCH`, the target at the render's end) once per block. The filter's state lives in
 * locals inside the loop. No denormal flush on the state: it could change output bits against I0; a state or a design that is
 * not finite is put back at the block's end (rule 4).
 */
class Filter implements DspNode {
  /** Every setting makes the coefficients: sampled once per stretch under a buffer, none per frame. */
  private readonly held = new HeldParams(PARAMS, [])
  /** The settings the coefficients were last checked against: a difference makes them stale (v1 dropped them on `setParam`). */
  private readonly seen = new Float64Array(PARAMS.length)
  /** The design's settings and the coefficients (`biquad.ts`'s indices): typed arrays, so nothing is boxed in the loop. */
  private readonly args = new Float64Array(5)
  private readonly coefficients = new Float64Array(5)
  /** Whether `coefficients` hold a design for the current settings. */
  private valid = false
  private z1 = 0
  private z2 = 0
  private z3 = 0
  private z4 = 0
  /** The key-tracking ratio the coefficients were designed for. */
  private tracked = 1
  private slope24 = false
  /**
   * The block's pitch, and whether a note is there (the voice's frequency fact above 0), for `prepare`, which takes no arguments
   * (a double passed to a call that isn't inlined is boxed): `NOTE_PITCH` and `HAS_NOTE` (1 or 0).
   */
  private readonly note = new Float64Array(2)
  private sampleRate = 0
  private cutoff = 0

  constructor() {
    this.seen.fill(Number.NaN)
  }

  reset(): void {
    this.held.reset()
    for (let p = 0; p < this.seen.length; p++) this.seen[p] = Number.NaN
    this.valid = false
    this.z1 = this.z2 = this.z3 = this.z4 = 0
    this.tracked = 1
    this.slope24 = false
  }

  /** What v1 worked out at the start of each call: what the settings and the note say, and a design if stale. */
  private prepare(): void {
    this.settle()
    if (!this.valid) {
      this.args[DESIGN_CUTOFF] = this.cutoff
      designBiquadInto(this.coefficients, this.args)
      this.valid = true
    }
  }

  /** `prepare` without the design: the settings read, `valid` cleared when the coefficients no longer match them. */
  private settle(): void {
    const current = this.held.current
    const seen = this.seen
    for (let p = 0; p < seen.length; p++) {
      if (current[p] !== seen[p]) {
        seen[p] = current[p] as number
        this.valid = false
      }
    }
    // The tracking ratio, written out: a call with doubles that isn't inlined boxes them.
    const amount = current[KEY_TRACK] as number
    const note = this.note
    const tracked = amount > 0 && note[HAS_NOTE] === 1 ? 2 ** ((amount * ((note[NOTE_PITCH] as number) - KEY_TRACK_CENTRE)) / 12) : 1
    if (tracked !== this.tracked) {
      this.tracked = tracked
      this.valid = false
    }
    this.cutoff = (current[CUTOFF] as number) * tracked
    const slope24 = Math.round(current[SLOPE] as number) === 1
    if (slope24 !== this.slope24) {
      this.slope24 = slope24
      this.valid = false
    }
    const args = this.args
    args[DESIGN_MODE] = Math.round(current[MODE] as number)
    args[DESIGN_Q] = current[RESONANCE] as number
    args[DESIGN_GAIN] = current[GAIN] as number
    args[DESIGN_RATE] = this.sampleRate
  }

  process({ frames, sampleRate, voice }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    if (!out) return
    const input = io.inputs[0]?.[0] ?? SILENT_BLOCK
    // The voice's pitch fact, and whether there is a note (its frequency fact above 0), from one array either way (`NO_VOICE`
    // outside a voice: no note, no tracking), so the read has one shape and nothing is boxed (rule 1).
    const facts = voice !== undefined ? voice : NO_VOICE
    const note = this.note
    note[NOTE_PITCH] = facts[PITCH] as number
    note[HAS_NOTE] = (facts[FREQUENCY] as number) > 0 ? 1 : 0
    this.sampleRate = sampleRate
    const { held, coefficients: c } = this
    if (held.begin(params) !== 0) {
      this.processSampled(frames, input, out)
      return
    }
    this.prepare()
    const b0 = c[B0] as number
    const b1 = c[B1] as number
    const b2 = c[B2] as number
    const a1 = c[A1] as number
    const a2 = c[A2] as number
    const twice = this.slope24
    let { z1, z2, z3, z4 } = this
    for (let i = 0; i < frames; i++) {
      const x = input[i] as number
      let y = b0 * x + z1
      z1 = b1 * x - a1 * y + z2
      z2 = b2 * x - a2 * y
      if (twice) {
        const w = b0 * y + z3
        z3 = b1 * y - a1 * w + z4
        z4 = b2 * y - a2 * w
        y = w
      }
      out[i] = y
    }
    // Rule 4: a state or a design that is not finite (a NaN in, an unstable modulation overflowing) goes back to 0 or is
    // designed again; finite ones are untouched (x − x is 0 only for a finite x). Written out here, not a call (`guard`):
    // the no-buffer path measured 10% slower with the call.
    this.z1 = z1 - z1 === 0 ? z1 : 0
    this.z2 = z2 - z2 === 0 ? z2 : 0
    this.z3 = z3 - z3 === 0 ? z3 : 0
    this.z4 = z4 - z4 === 0 ? z4 : 0
    if ((c[B0] as number) - (c[B0] as number) !== 0 || (c[B1] as number) - (c[B1] as number) !== 0 || (c[B2] as number) - (c[B2] as number) !== 0 || (c[A1] as number) - (c[A1] as number) !== 0 || (c[A2] as number) - (c[A2] as number) !== 0) this.valid = false
  }

  /**
   * A block under a parameter buffer: stretches of `MODULATION_BLOCK` frames, each with the settings of its last frame and
   * one design (none when nothing changed), the biquads run over the stretch on locals.
   */
  private processSampled(frames: number, input: Float32Array, out: Float32Array): void {
    const { held, coefficients: c, args } = this
    let { z1, z2, z3, z4 } = this
    for (let start = 0; start < frames; start += MODULATION_BLOCK) {
      const end = stretchEnd(start, frames)
      held.sample(end)
      this.settle()
      if (!this.valid) {
        args[DESIGN_CUTOFF] = this.cutoff
        designBiquadInto(c, args)
        this.valid = true
      }
      const b0 = c[B0] as number
      const b1 = c[B1] as number
      const b2 = c[B2] as number
      const a1 = c[A1] as number
      const a2 = c[A2] as number
      // The slope is a setting too: read after `settle`, as each stretch's design is.
      const twice = this.slope24
      for (let i = start; i <= end; i++) {
        const x = input[i] as number
        let y = b0 * x + z1
        z1 = b1 * x - a1 * y + z2
        z2 = b2 * x - a2 * y
        if (twice) {
          const w = b0 * y + z3
          z3 = b1 * y - a1 * w + z4
          z4 = b2 * y - a2 * w
          y = w
        }
        out[i] = y
      }
    }
    this.z1 = z1
    this.z2 = z2
    this.z3 = z3
    this.z4 = z4
    this.guard()
  }

  /**
   * After a block under a buffer, `process`'s rule-4 guard: it reads the fields, so no double crosses the call (rule 1).
   */
  private guard(): void {
    const c = this.coefficients
    const { z1, z2, z3, z4 } = this
    this.z1 = z1 - z1 === 0 ? z1 : 0
    this.z2 = z2 - z2 === 0 ? z2 : 0
    this.z3 = z3 - z3 === 0 ? z3 : 0
    this.z4 = z4 - z4 === 0 ? z4 : 0
    if ((c[B0] as number) - (c[B0] as number) !== 0 || (c[B1] as number) - (c[B1] as number) !== 0 || (c[B2] as number) - (c[B2] as number) !== 0 || (c[A1] as number) - (c[A1] as number) !== 0 || (c[A2] as number) - (c[A2] as number) !== 0) this.valid = false
  }
}

/** How far down key tracking can move the cutoff, per unit of Key track: from middle C to the lowest note (MIDI 0), 5 octaves. */
const KEY_TRACK_OCTAVES_DOWN = KEY_TRACK_CENTRE / 12

/** Its parameters' ranges and defaults as numbers, for its tail declaration (`heldIn`). */
const LIMITS = limitsOf(PARAMS)
/** `MAX_TAIL_SECONDS`, module-local (an imported constant on the audio thread can stay a heap number). */
const CAP = MAX_TAIL_SECONDS

/**
 * How long the filter rings after its input stops (ADR-0005 `tailSeconds`), at the settings in `values`: its slowest pole
 * at the lowest cutoff those settings reach, until 80 dB below the input from its resonant peak (`designRing`; two poles in a row at 24 dB
 * ring longer than one, and count both sections' peak). Key tracking
 * lowers the cutoff by up to 5 octaves times Key track, for the lowest note, which the declaration can't see, so it takes the
 * lowest. A peak or a shelf counts its ring from the louder of its gain now and the gain's top, +24 dB, at the poles it has now
 * (`designRing`): what an earlier, louder gain stored still rings out after the gain is turned down, to 0 included.
 * The engine passes the values the node holds, a routed or a bound cutoff where its table left it (I4b decision 13);
 * `nodeTailSeconds` passes the stored ones unless it is given the held.
 */
/** The gain's largest boost (its range's top, +24 dB): a peak's or a shelf's ring is counted from what that could have stored. */
const GAIN_BOOST = (PARAMS[GAIN] as ParamSpec).max

const filterTailSeconds = ({ sampleRate }: NodeSetup, values: Float64Array): number => {
  const octavesDown = KEY_TRACK_OCTAVES_DOWN * heldIn(values, LIMITS, KEY_TRACK)
  // Through scratch (`RING`), making nothing and passing no double through a call: a switch calls this on the audio thread (I4b).
  RING[DESIGN_CUTOFF] = heldIn(values, LIMITS, CUTOFF) * 2 ** -octavesDown
  RING[DESIGN_Q] = heldIn(values, LIMITS, RESONANCE)
  RING[DESIGN_RATE] = sampleRate
  RING[DESIGN_GAIN] = heldIn(values, LIMITS, GAIN)
  RING[RING_BOOST] = GAIN_BOOST
  RING[DESIGN_MODE] = Math.round(heldIn(values, LIMITS, MODE))
  RING[RING_SECTIONS] = Math.round(heldIn(values, LIMITS, SLOPE)) === 1 ? 2 : 1
  designRing()
  let seconds = RING[RING_SECONDS] as number
  // Capped by statements, not a ternary with a constant arm (which keeps a heap number).
  if (!(seconds < CAP)) seconds = CAP
  if (!(seconds > 0)) seconds = 0
  return seconds
}

export const filterNode: NodeDefinition = {
  type: 'filter',
  label: 'Filter',
  inputs: [{ id: 'in', label: 'In', kind: 'audio', carries: 'audio' }],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'lift',
  // Bypassed, its input passes to its output (ADR-0008 rule 2, I4b decision 7).
  bypass: [{ input: 'in', output: 'out' }],
  tailSeconds: filterTailSeconds,
  create: () => new Filter(),
}
