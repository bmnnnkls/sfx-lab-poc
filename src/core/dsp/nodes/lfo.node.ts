import { VOICE_STRIDE, voicesParam } from '../random'
import { type DspNode, type NodeDefinition, type NodeIO, type NodeSetup, type ParamFrame, type ParamSpec, type ProcessContext, tempoOf } from '../types'
import { HeldParams, everyParam } from './held-params'

const SHAPES = ['sine', 'triangle', 'saw', 'square', 'random', 'smooth'] as const
const SYNCS = ['off', 'beat'] as const
const RETRIGGERS = ['note', 'free', 'one-shot'] as const

/*
 * The parameters, in the order format v16 ships with (I5 decision 21): the four of before I5 keep their ids, ranges and defaults
 * (*smooth* comes last among the shapes), and every new one is neutral at its default, so an LFO saved before sounds as it did.
 */
const PARAMS: readonly ParamSpec[] = [
  { id: 'shape', label: 'Shape', min: 0, max: SHAPES.length - 1, default: 0, step: 1, options: SHAPES, smoothMs: 0 },
  // In Hz, or cycles per beat when Sync is `beat`; so no fixed unit is shown.
  { id: 'rate', label: 'Rate', min: 0.05, max: 30, default: 2, step: 0.01 },
  { id: 'sync', label: 'Sync', min: 0, max: SYNCS.length - 1, default: 0, step: 1, options: SYNCS, smoothMs: 0 },
  { id: 'depth', label: 'Depth', min: 0, max: 1, default: 1, step: 0.01 },
  // Read at a start only (a restart, a reset, the node's creation), so never ramped: a set lands at the next start.
  { id: 'phase', label: 'Phase', min: 0, max: 1, default: 0, format: 'phase', smoothMs: 0 },
  { id: 'fade', label: 'Fade', min: 0, max: 10, default: 0, unit: 's' },
  { id: 'retrigger', label: 'Retrigger', min: 0, max: RETRIGGERS.length - 1, default: 0, step: 1, options: RETRIGGERS, smoothMs: 0 },
  // The Random node's: every set starts the sequence again, the same seed included (the latch, ADR-0005).
  { id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, step: 1, socket: false, latch: 'set', smoothMs: 0 },
  // `same` by default, so every voice draws the sequence the LFO drew before I5.
  { ...voicesParam(1), latch: 'set', smoothMs: 0 },
]

const SHAPE = 0
const RATE = 1
const SYNC = 2
const DEPTH = 3
const PHASE = 4
const FADE = 5
const RETRIGGER = 6
const SEED = 7
const VOICES = 8

/** Indices of `SHAPES`; anything else (0) is the sine. */
const TRIANGLE = 1
const SAW = 2
const SQUARE = 3
const RANDOM = 4
const SMOOTH = 5

/** Indices of `RETRIGGERS`; anything else (0) is *note*. */
const FREE = 1
const ONE_SHOT = 2

/**
 * Low-frequency oscillator for modulating other nodes. `out` swings both ways around zero (for pitch, vibrato), `uni` stays between
 * 0 and `depth` (for gain or cutoff). With `sync` on `beat` the rate is in cycles per beat of the project's tempo (1 is once a beat,
 * 0.25 once in four beats), so the LFO keeps time when the tempo changes; it is not locked to the transport's position.
 *
 * A start puts the cycle at `phase` and the fade at 0. The node's creation and a reset are starts, and so is a rise on the `gate`
 * input under `retrigger`'s *note* and *one-shot* (*free* ignores it; unwired, nothing rises). *One-shot* runs one cycle from a
 * start and holds the last frame of it: the phase stops where the next step would complete the cycle, so the value stays (a saw
 * from 0 holds just under its top, a random shape the value of its cycle); with the gate unwired that is one cycle after the
 * creation or a reset. Switched to *one-shot* later (a change of `retrigger` to it, between blocks or under a buffer), it runs a
 * cycle from where it is, then holds, however often it held before. `fade` raises the output's scale from 0 to `depth` in a
 * straight line over its time after a start, both outputs together, so `uni` rises from 0 too.
 *
 * *Random* holds a value for a cycle, drawn at each wrap and at each restart; *smooth* moves from where it was to that value over the
 * cycle on a smoothstep (3p² − 2p³ of the phase p: no slope at either end, and its steepest step 1.5 times the distance a cycle, under
 * a sine's 2π). After a start it leaves from 0, after a restart from where it was. The draws come from `dsp/random.ts`'s generator
 * (ADR-0012 rule 2), seeded from `seed` and, under `voices` *differ*, the voice's salt (rule 1): with *same* and seed 1 every voice
 * draws the sequence the LFO always drew. The seed is taken at the first block that renders a frame after the node is made or
 * reset, from the values it then holds, and again at a block that follows a set of `seed` or `voices` (`ParamFrame.latched`),
 * which starts the sequence again where the cycle is. Under *random* it draws at once, so the output jumps to the new sequence's first value (a sample and hold);
 * under *smooth* (the shape held at the set) it draws nothing then: the curve it is on runs to the cycle's end, and the wrap draws
 * the new sequence's first value and moves to it from there, so a set does not click. Leaving from where it is mid-cycle would
 * either jump (the curve's start is at the cycle's start) or reach the new value in what is left of the cycle, steeper than a sine
 * near the cycle's end. A curve on either takes nothing.
 *
 * The increment is worked out at the block's start from the parameters held and the tempo, and per frame under a buffer on Rate or
 * Sync; the fade's step when Fade's value moves. Parameters are held inside their ranges, and a value that is not a finite number
 * keeps the last one. In block mode (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames: the phase, the fade and one-shot's count move on by the frames it stands for,
 * wrapping and drawing as the full render does (`renderHops`).
 */
class Lfo implements DspNode {
  /** Rate, Depth, Shape and Sync enter the increment and the wave directly, at the cost of a multiply; Phase and Fade are read at a start. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private phase = 0
  /**
   * The generator's state and the two values the random shapes read, in typed arrays rather than locals or fields: a 32-bit unsigned
   * state is no small integer, and carried through the loop it made the loop box a number every frame (rule 1). `knots[1]` is the
   * last draw (what *random* holds), `knots[0]` where *smooth* leaves from. The generator is `dsp/random.ts`'s (`SeededRng`), its
   * draw written out where it is taken: a call made once a cycle can stay unoptimised and box its state (the routed scene of the
   * allocation probe read about a byte a block with `SeededRng.nextInto` called there).
   */
  private readonly seed = new Uint32Array(1)
  private readonly knots = new Float64Array(2)
  private previousGate = 0
  /** The fade's scale, 0 to 1: 1 once the fade is done or with no fade. */
  private level = 1
  /** The cycles *one-shot* has run since the last start or the switch to it; 1 once it holds. Counted only under *one-shot*. */
  private travelled = 0
  /** The `retrigger` of the last frame rendered (an index of `RETRIGGERS`), so a switch to *one-shot* starts its cycle afresh. */
  private retrigger = 0
  /** False until the first block that renders a frame after the node is made or reset, which takes the start's values (`start`). */
  private started = false

  constructor(private readonly salt: number) {
    this.reset()
  }

  reset(): void {
    this.held.reset()
    this.phase = 0
    this.seed[0] = 0
    this.knots[0] = 0
    this.knots[1] = 0
    this.previousGate = 0
    this.level = 1
    this.travelled = 0
    this.retrigger = 0
    this.started = false
  }

  /**
   * The start of the node's creation or a reset, from the values held at its first block: the phase, the fade, the sequence from
   * its start, *smooth* leaving from 0 for the first value drawn.
   */
  private start(): void {
    const current = this.held.current
    const phase = current[PHASE] as number
    this.phase = phase - Math.floor(phase)
    this.level = (current[FADE] as number) > 0 ? 0 : 1
    this.travelled = 0
    this.seedFromParams()
    this.knots[0] = 0
    this.draw()
  }

  /**
   * A set of `seed` or `voices`: the sequence from its start. Under *smooth* nothing is drawn here (the curve runs on and the wrap
   * draws the first value); under any other shape the first value is drawn now, which *random* holds at once.
   */
  private reseed(): void {
    this.seedFromParams()
    if (Math.round(this.held.current[SHAPE] as number) !== SMOOTH) this.draw()
  }

  /**
   * The generator seeded from the seed and voices held and the voice's salt (ADR-0012 rule 1): `seedState(voiceSeed(seed, salt,
   * voicesDiffer(voices)))` written out (held equal by the node's test), since a state over a small integer's range returned from a
   * call that isn't inlined boxes (a recall of the seed allocated in the probe's *sets*, I5 step 10).
   */
  private seedFromParams(): void {
    const current = this.held.current
    const salt = this.salt
    let seed = current[SEED] as number
    if (Math.round(current[VOICES] as number) === 0 && salt - salt === 0) {
      const whole = Math.trunc(salt)
      seed += (whole > 0 ? whole : 0) * VOICE_STRIDE
    }
    const whole = seed - seed === 0 ? Math.trunc(seed) : 0
    this.seed[0] = Math.imul(whole ^ 0x9e3779b9, 0x85ebca6b) >>> 0 || 0x1234567
  }

  /** The next value of the sequence (`SeededRng.next()`'s arithmetic), mapped to -1..1. The loops have it written out where they draw. */
  private draw(): void {
    const seed = this.seed
    const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
    seed[0] = state
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    this.knots[1] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
  }

  process(context: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    const uni = io.outputs[1]?.[0]
    const varying = this.held.begin(params)
    const { latched } = params
    if (!this.started) {
      // A call of no frames (the probe's, before a latched set) renders nothing: the start is taken again at the first that does,
      // so a set before the first frame is part of the start, under smooth too.
      this.start()
      this.started = context.frames > 0
    } else if ((latched[SEED] as number) > 0 || (latched[VOICES] as number) > 0) this.reseed()
    if (context.hop > 1) this.renderHops(context, out, uni)
    else this.renderFrames(context, out, uni, io.inputs[0]?.[0] ?? null, varying)
  }

  /**
   * The full render, in a method of its own beside `renderHops`: sharing `process` with the block-mode call, its loop ran a
   * third slower than before block mode in a process where no LFO had rendered in block mode (V8 optimised the two paths
   * together; the Perlin's loop lost an inline the same way).
   */
  private renderFrames(context: ProcessContext, out: Float32Array | undefined, uni: Float32Array | undefined, gate: Float32Array | null, varying: number): void {
    const { frames, sampleRate } = context
    const tempo = tempoOf(context)
    const held = this.held
    const current = held.current
    let shape = Math.round(current[SHAPE] as number)
    let increment = ((current[RATE] as number) * (Math.round(current[SYNC] as number) === 1 ? tempo / 60 : 1)) / sampleRate
    let depth = current[DEPTH] as number
    let fade = current[FADE] as number
    let fadeStep = fade > 0 ? 1 / (fade * sampleRate) : 1
    const { knots, seed } = this
    let { phase, previousGate, level, travelled, retrigger } = this
    // Under a buffer only what is under one is read again per frame: what is not holds its value for the block. Shape, Rate,
    // Sync and Depth enter the wave and the increment; Retrigger and Fade are read on a change (the fade's step costs a division).
    const shapeVaries = varying !== 0 && held.isBuffered(SHAPE)
    const rateVaries = varying !== 0 && (held.isBuffered(RATE) || held.isBuffered(SYNC))
    const slowVaries = varying !== 0 && (held.isBuffered(RETRIGGER) || held.isBuffered(FADE))
    // A switch to one-shot starts its cycle from where it is (as `renderHops` does); under a buffer the frames take it below.
    if (!slowVaries) {
      const now = Math.round(current[RETRIGGER] as number)
      if (now === ONE_SHOT && retrigger !== ONE_SHOT) travelled = 0
      retrigger = now
    }

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        if (shapeVaries) shape = Math.round(current[SHAPE] as number)
        if (rateVaries) increment = ((current[RATE] as number) * (Math.round(current[SYNC] as number) === 1 ? tempo / 60 : 1)) / sampleRate
        depth = current[DEPTH] as number
        if (slowVaries) {
          const now = Math.round(current[RETRIGGER] as number)
          if (now !== retrigger) {
            if (now === ONE_SHOT) travelled = 0
            retrigger = now
          }
          const fadeNow = current[FADE] as number
          if (fadeNow !== fade) {
            fade = fadeNow
            fadeStep = fade > 0 ? 1 / (fade * sampleRate) : 1
          }
        }
      }
      if (gate !== null) {
        const gateLevel = gate[i] as number
        if (gateLevel > 0.5 && previousGate <= 0.5 && retrigger !== FREE) {
          // A restart: *smooth* leaves from where it is, the cycle goes to Phase, the fade and one-shot's cycle begin, and a value is drawn.
          const from = knots[0] as number
          knots[0] = from + ((knots[1] as number) - from) * (phase * phase * (3 - 2 * phase))
          const start = current[PHASE] as number
          phase = start - Math.floor(start)
          level = fade > 0 ? 0 : 1
          travelled = 0
          // `draw()`, written out.
          const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
          seed[0] = state
          let t = state
          t = Math.imul(t ^ (t >>> 15), t | 1)
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
          knots[1] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
        }
        previousGate = gateLevel
      }

      // The shapes written out here, not in a function: a call that is not inlined boxes the double it returns (rule 1).
      let wave: number
      if (shape === TRIANGLE) wave = 4 * Math.abs(phase - 0.5) - 1
      else if (shape === SAW) wave = 2 * phase - 1
      else if (shape === SQUARE) wave = phase < 0.5 ? 1 : -1
      else if (shape === RANDOM) wave = knots[1] as number
      else if (shape === SMOOTH) {
        const from = knots[0] as number
        wave = from + ((knots[1] as number) - from) * (phase * phase * (3 - 2 * phase))
      } else wave = Math.sin(2 * Math.PI * phase)
      // The fade scales both outputs; at its end `level` is 1 and the scale is `depth` exactly.
      const scale = depth * level
      const value = wave * scale
      if (out) out[i] = value
      if (uni) uni[i] = (value + scale) / 2

      if (level < 1) {
        level += fadeStep
        if (level > 1) level = 1
      }
      let step = increment
      if (retrigger === ONE_SHOT) {
        if (travelled + increment >= 1) {
          step = 0
          travelled = 1
        } else travelled += increment
      }
      phase += step
      if (phase >= 1) {
        phase -= Math.floor(phase)
        knots[0] = knots[1] as number
        const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
        seed[0] = state
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        knots[1] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
      }
    }
    this.phase = phase
    this.previousGate = previousGate
    this.level = level
    this.travelled = travelled
    this.retrigger = retrigger
  }

  /**
   * Block mode: each rendered frame is the last of the `hop` frames it stands for, bit for bit the full render's: the phase, the
   * fade and one-shot's count move on by the `hop − 1` frames before it, wrapping and drawing as the full render would, then the
   * frame is made, then one frame more. The executor hands a node in block mode no buffer and no gate (a wired gate keeps it at
   * full rate, ADR-0005), so the held parameters hold for the block and the gate is not read. Kept out of `process`, whose loop
   * stays as it is; the settings are read here again, not passed in (a double passed to a call is boxed).
   */
  private renderHops(context: ProcessContext, out: Float32Array | undefined, uni: Float32Array | undefined): void {
    const { frames, hop, sampleRate } = context
    const current = this.held.current
    const shape = Math.round(current[SHAPE] as number)
    const increment = ((current[RATE] as number) * (Math.round(current[SYNC] as number) === 1 ? tempoOf(context) / 60 : 1)) / sampleRate
    const depth = current[DEPTH] as number
    const retrigger = Math.round(current[RETRIGGER] as number)
    const oneShot = retrigger === ONE_SHOT
    const fade = current[FADE] as number
    const fadeStep = fade > 0 ? 1 / (fade * sampleRate) : 1
    const { knots, seed } = this
    let { phase, level, travelled } = this
    // A switch to one-shot starts its cycle from where it is, as the full render does.
    if (oneShot && this.retrigger !== ONE_SHOT) travelled = 0
    this.retrigger = retrigger
    for (let i = 0; i < frames; i++) {
      for (let k = 1; k < hop; k++) {
        if (level < 1) {
          level += fadeStep
          if (level > 1) level = 1
        }
        let step = increment
        if (oneShot) {
          if (travelled + increment >= 1) {
            step = 0
            travelled = 1
          } else travelled += increment
        }
        phase += step
        if (phase >= 1) {
          phase -= Math.floor(phase)
          knots[0] = knots[1] as number
          const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
          seed[0] = state
          let t = state
          t = Math.imul(t ^ (t >>> 15), t | 1)
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
          knots[1] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
        }
      }
      let wave: number
      if (shape === TRIANGLE) wave = 4 * Math.abs(phase - 0.5) - 1
      else if (shape === SAW) wave = 2 * phase - 1
      else if (shape === SQUARE) wave = phase < 0.5 ? 1 : -1
      else if (shape === RANDOM) wave = knots[1] as number
      else if (shape === SMOOTH) {
        const from = knots[0] as number
        wave = from + ((knots[1] as number) - from) * (phase * phase * (3 - 2 * phase))
      } else wave = Math.sin(2 * Math.PI * phase)
      const scale = depth * level
      const value = wave * scale
      if (out) out[i] = value
      if (uni) uni[i] = (value + scale) / 2
      if (level < 1) {
        level += fadeStep
        if (level > 1) level = 1
      }
      let step = increment
      if (oneShot) {
        if (travelled + increment >= 1) {
          step = 0
          travelled = 1
        } else travelled += increment
      }
      phase += step
      if (phase >= 1) {
        phase -= Math.floor(phase)
        knots[0] = knots[1] as number
        const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
        seed[0] = state
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        knots[1] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
      }
    }
    this.phase = phase
    this.level = level
    this.travelled = travelled
  }
}

export const lfoNode: NodeDefinition = {
  type: 'lfo',
  label: 'LFO',
  inputs: [{ id: 'gate', label: 'Retrig', kind: 'audio', carries: 'gate' }],
  outputs: [
    { id: 'out', label: 'Out ±', kind: 'audio', carries: 'bipolar' },
    { id: 'uni', label: 'Out 0–1', kind: 'audio', carries: 'unipolar' },
  ],
  params: PARAMS,
  channels: 'mono',
  blockMode: true,
  // Makes its signal with nothing wired in (ADR-0005: it free-runs, or holds its value): it never sleeps (ADR-0008).
  generator: true,
  create: (setup: NodeSetup) => new Lfo(setup.voiceSalt),
}
