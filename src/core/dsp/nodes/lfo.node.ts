import { seedState } from '../random'
import { type DspNode, type NodeDefinition, type NodeIO, type ParamFrame, type ParamSpec, type ProcessContext, tempoOf } from '../types'
import { HeldParams, everyParam } from './held-params'

const SHAPES = ['sine', 'triangle', 'saw', 'square', 'random'] as const
const SYNCS = ['off', 'beat'] as const

const PARAMS: readonly ParamSpec[] = [
  { id: 'shape', label: 'Shape', min: 0, max: SHAPES.length - 1, default: 0, step: 1, options: SHAPES, smoothMs: 0 },
  // In Hz, or cycles per beat when Sync is `beat`; so no fixed unit is shown.
  { id: 'rate', label: 'Rate', min: 0.05, max: 30, default: 2, step: 0.01 },
  { id: 'sync', label: 'Sync', min: 0, max: SYNCS.length - 1, default: 0, step: 1, options: SYNCS, smoothMs: 0 },
  { id: 'depth', label: 'Depth', min: 0, max: 1, default: 1, step: 0.01 },
]

const SHAPE = 0
const RATE = 1
const SYNC = 2
const DEPTH = 3

/** Indices of `SHAPES`; anything else (0) is the sine. */
const TRIANGLE = 1
const SAW = 2
const SQUARE = 3
const RANDOM = 4

/**
 * The sample-and-hold sequence's seed, after creation and after `reset`: fixed, so every voice draws the same sequence, as it
 * always has (ADR-0012 rule 2: `dsp/random.ts` is the only generator). A seed parameter and a Voices option come with I5's LFO.
 */
const RANDOM_SEED = 1

/**
 * Low-frequency oscillator for modulating other nodes. `out` swings both ways around zero (for pitch,
 * vibrato), `uni` stays between 0 and `depth` (for gain or cutoff). A rising edge on the optional
 * `gate` input restarts the cycle, so every note gets the same modulation; unconnected, it free-runs. With `sync` on `beat` the rate is in cycles per beat of the project's tempo (1 is once a beat, 0.25 once a bar), so the LFO
 * keeps time when the tempo changes.
 *
 * The increment is worked out at the block's start from the parameters held and the tempo, and per frame under a
 * buffer. Parameters are held inside their ranges, and a value that is not a finite number keeps the last one. In block
 * mode (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames: the phase moves on by the increments of the
 * frames it stands for, wrapping and drawing as the full render does (`renderHops`).
 */
class Lfo implements DspNode {
  /** Rate, Depth, Shape and Sync enter the increment and the wave directly, at the cost of a multiply. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private phase = 0
  /**
   * The sample-and-hold generator's state and the value it holds, in typed arrays rather than locals or fields: a 32-bit unsigned
   * state is no small integer, and carried through the loop it made the loop box a number every frame (rule 1). The generator is
   * `dsp/random.ts`'s (`SeededRng`), its draw written out where it is taken: a call made once a cycle can stay unoptimised and box
   * its state (the routed scene of the allocation probe read about a byte a block with `SeededRng.nextInto` called there).
   */
  private readonly seed = new Uint32Array(1)
  private readonly heldValue = new Float64Array(1)
  private previousGate = 0

  constructor() {
    this.reset()
  }

  reset(): void {
    this.held.reset()
    this.phase = 0
    this.seed[0] = seedState(RANDOM_SEED)
    this.draw()
    this.previousGate = 0
  }

  /** The next value of the sample-and-hold sequence (`SeededRng.next()`'s arithmetic), mapped to -1..1. `process` has it written out where it draws. */
  private draw(): void {
    const seed = this.seed
    const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
    seed[0] = state
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    this.heldValue[0] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
  }

  process(context: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    const uni = io.outputs[1]?.[0]
    const varying = this.held.begin(params)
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
    const { heldValue, seed } = this
    let { phase, previousGate } = this

    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        held.frame(i)
        shape = Math.round(current[SHAPE] as number)
        increment = ((current[RATE] as number) * (Math.round(current[SYNC] as number) === 1 ? tempo / 60 : 1)) / sampleRate
        depth = current[DEPTH] as number
      }
      if (gate !== null) {
        const level = gate[i] as number
        if (level > 0.5 && previousGate <= 0.5) {
          phase = 0
          // `draw()`, written out.
          const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
          seed[0] = state
          let t = state
          t = Math.imul(t ^ (t >>> 15), t | 1)
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
          heldValue[0] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
        }
        previousGate = level
      }

      // The shapes written out here, not in a function: a call that is not inlined boxes the double it returns (rule 1).
      let wave: number
      if (shape === TRIANGLE) wave = 4 * Math.abs(phase - 0.5) - 1
      else if (shape === SAW) wave = 2 * phase - 1
      else if (shape === SQUARE) wave = phase < 0.5 ? 1 : -1
      else if (shape === RANDOM) wave = heldValue[0] as number
      else wave = Math.sin(2 * Math.PI * phase)
      const value = wave * depth
      if (out) out[i] = value
      if (uni) uni[i] = (value + depth) / 2

      phase += increment
      if (phase >= 1) {
        phase -= Math.floor(phase)
        const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
        seed[0] = state
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        heldValue[0] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
      }
    }
    this.phase = phase
    this.previousGate = previousGate
  }

  /**
   * Block mode: each rendered frame is the last of the `hop` frames it stands for, bit for bit the full render's: the phase moves
   * on by the `hop − 1` increments before it, wrapping and drawing as the full render would, then the frame is made, then one
   * increment more. The executor hands a node in block mode no buffer and no gate (a wired gate keeps it at full rate,
   * ADR-0005), so the held parameters hold for the block and the gate is not read. Kept out of `process`, whose loop stays as it
   * is; the settings are read here again, not passed in (a double passed to a call is boxed).
   */
  private renderHops(context: ProcessContext, out: Float32Array | undefined, uni: Float32Array | undefined): void {
    const { frames, hop, sampleRate } = context
    const current = this.held.current
    const shape = Math.round(current[SHAPE] as number)
    const increment = ((current[RATE] as number) * (Math.round(current[SYNC] as number) === 1 ? tempoOf(context) / 60 : 1)) / sampleRate
    const depth = current[DEPTH] as number
    const { heldValue, seed } = this
    let phase = this.phase
    for (let i = 0; i < frames; i++) {
      for (let k = 1; k < hop; k++) {
        phase += increment
        if (phase >= 1) {
          phase -= Math.floor(phase)
          const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
          seed[0] = state
          let t = state
          t = Math.imul(t ^ (t >>> 15), t | 1)
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
          heldValue[0] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
        }
      }
      let wave: number
      if (shape === TRIANGLE) wave = 4 * Math.abs(phase - 0.5) - 1
      else if (shape === SAW) wave = 2 * phase - 1
      else if (shape === SQUARE) wave = phase < 0.5 ? 1 : -1
      else if (shape === RANDOM) wave = heldValue[0] as number
      else wave = Math.sin(2 * Math.PI * phase)
      const value = wave * depth
      if (out) out[i] = value
      if (uni) uni[i] = (value + depth) / 2
      phase += increment
      if (phase >= 1) {
        phase -= Math.floor(phase)
        const state = ((seed[0] as number) + 0x6d2b79f5) >>> 0
        seed[0] = state
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        heldValue[0] = (((t ^ (t >>> 14)) >>> 0) / 0x100000000) * 2 - 1
      }
    }
    this.phase = phase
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
  create: () => new Lfo(),
}
