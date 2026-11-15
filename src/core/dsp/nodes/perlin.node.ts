import { MAX_BLOCK_FRAMES, MODULATION_BLOCK, stretchEnd } from '../block'
import { hashSigned, voiceSeed, voicesDiffer, voicesParam } from '../random'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams } from './held-params'

/** A stretch's first frame is one where `i & STRETCH_MASK` is 0 (`MODULATION_BLOCK`, as this module's own constant for the loop). */
const STRETCH_MASK = MODULATION_BLOCK - 1

const MAX_OCTAVES = 6

const PARAMS: readonly ParamSpec[] = [
  { id: 'rate', label: 'Rate', min: 0.01, max: 200, default: 1, unit: 'Hz' },
  { id: 'octaves', label: 'Octaves', min: 1, max: MAX_OCTAVES, default: 2, step: 1 },
  { id: 'persistence', label: 'Persistence', min: 0, max: 1, default: 0.5, step: 0.01 },
  { id: 'depth', label: 'Depth', min: 0, max: 1, default: 1, step: 0.01 },
  // The noise is a function of the seed, read every block: a set does nothing more than change the value, so no latch.
  { id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, step: 1, socket: false, smoothMs: 0 },
  // The Retrig input exists so that every note wanders alike, so voices match unless asked otherwise.
  { ...voicesParam(1), smoothMs: 0 },
]

const RATE = 0
const OCTAVES = 1
const PERSISTENCE = 2
const DEPTH = 3
const SEED = 4
const VOICES = 5

/** Smooth ease between lattice points (Perlin's quintic), so the curve has no corners. */
const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10)

/**
 * One octave of 1D gradient noise at `x`: each whole number has a seeded slope, and the curve passes through zero there,
 * leaning along the slope, blending smoothly between them. Within about [-1, 1].
 */
export const gradientNoise = (x: number, seed: number): number => {
  const cell = Math.floor(x)
  const t = x - cell
  const left = hashSigned(cell, seed) * t
  const right = hashSigned(cell + 1, seed) * (t - 1)
  return 2 * (left + (right - left) * fade(t))
}

/** Octaves summed, each twice as fast and `persistence` times as strong as the one before; kept within [-1, 1]. */
export const fractalNoise = (x: number, seed: number, octaves: number, persistence: number): number => {
  let sum = 0
  let strength = 1
  let total = 0
  let speed = 1
  for (let octave = 0; octave < octaves; octave++) {
    // A different seed per octave, or each would repeat the shape of the one below it.
    sum += strength * gradientNoise(x * speed, seed + octave * 101)
    total += strength
    strength *= persistence
    speed *= 2
  }
  return total === 0 ? 0 : Math.max(-1, Math.min(1, sum / total))
}

/**
 * Smooth, organic wandering: Perlin noise as a signal. `out` swings both ways around zero, `uni` stays between 0 and
 * `depth`. Free-running, or restarted at the start of every note by a rise on the optional `Retrig` input, so each note
 * wanders the same way. Seeded: the same seed is the same wander, in every voice of a chord (`voices` same) or a path of its own for each (`differ`).
 *
 * Everything is worked out at the block's start from the parameters held and the voice's salt, and per frame under a
 * buffer (the voice's seed only when the seed or the voices choice differs from the last seen, ADR-0005 rule 3); under a
 * buffer the seed and the voices choice are sampled once per stretch of 16 frames, at its last frame, since a new seed is a
 * hash (rule 3; I1 took them every frame). Parameters are held inside their ranges, and a value that is not a finite number keeps the last one. In block
 * mode (`ctx.hop` above 1, ADR-0005) a rendered frame stands for `hop` frames: the position moves on by the increments of the
 * frames it stands for (`renderHops`).
 */
class Perlin implements DspNode {
  /** What enters the noise directly; the seed and the voices choice make a hash, sampled. */
  private readonly held = new HeldParams(PARAMS, ['rate', 'octaves', 'persistence', 'depth'])
  /** Position along the noise, in whole noise cells (one per 1/rate seconds). */
  private position = 0
  private previousGate = 0
  // What `derive` works out from the parameters held, for the block.
  private increment = 0
  private octaves = 0
  private persistence = 0
  private depth = 0
  private seed = 0
  private seenSeed = NaN
  private seenVoices = NaN
  /** The same, frame by frame, for a block under a buffer (`deriveFrames`). */
  private readonly increments = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly octaveCounts = new Int32Array(MAX_BLOCK_FRAMES)
  private readonly persistences = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly depths = new Float64Array(MAX_BLOCK_FRAMES)
  private readonly seeds = new Float64Array(MAX_BLOCK_FRAMES)

  constructor(private readonly salt: number) {}

  reset(): void {
    this.held.reset()
    this.position = 0
    this.previousGate = 0
    this.seenSeed = NaN
    this.seenVoices = NaN
  }

  private derive(sampleRate: number): void {
    const current = this.held.current
    this.increment = (current[RATE] as number) / sampleRate
    this.octaves = Math.round(current[OCTAVES] as number)
    this.persistence = current[PERSISTENCE] as number
    this.depth = current[DEPTH] as number
    const seed = current[SEED] as number
    const voices = current[VOICES] as number
    if (seed !== this.seenSeed || voices !== this.seenVoices) {
      this.seenSeed = seed
      this.seenVoices = voices
      this.seed = voiceSeed(seed, this.salt, voicesDiffer(voices))
    }
  }

  /**
   * Under a buffer: every frame's settings, worked out before the loop that renders them, not inside it. That loop then
   * calls nothing but `fractalNoise`, which stays inlined, so the doubles it is handed and returns are never boxed
   * (ADR-0005 rule 1; worked out inside the loop it was not, at 64 bytes a frame).
   */
  private deriveFrames(frames: number, sampleRate: number): void {
    const held = this.held
    const sampled = held.sampled !== 0
    const framed = held.framed !== 0
    for (let i = 0; i < frames; i++) {
      if (sampled && (i & STRETCH_MASK) === 0) held.sample(stretchEnd(i, frames))
      if (framed) held.frame(i)
      this.derive(sampleRate)
      this.increments[i] = this.increment
      this.octaveCounts[i] = this.octaves
      this.persistences[i] = this.persistence
      this.depths[i] = this.depth
      this.seeds[i] = this.seed
    }
  }

  process({ frames, hop, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const out = io.outputs[0]?.[0]
    const uni = io.outputs[1]?.[0]
    const gate = io.inputs[0]?.[0] ?? null
    const varying = this.held.begin(params)
    this.derive(sampleRate)
    if (hop > 1) {
      this.renderHops(out, uni, frames, hop)
      return
    }
    if (varying !== 0) this.deriveFrames(frames, sampleRate)
    this.renderFrames(out, uni, gate, frames, varying)
  }

  /**
   * The full render's loop, in a method of its own: with it in `process` beside the call to `renderHops`, V8 re-optimised
   * `process` once a block-mode Perlin had run and stopped inlining `gradientNoise` here (6 full-rate Perlins 16.5 → 24.3 µs a
   * block).
   */
  private renderFrames(out: Float32Array | undefined, uni: Float32Array | undefined, gate: Float32Array | null, frames: number, varying: number): void {
    const { increments, octaveCounts, persistences, depths, seeds } = this
    let { increment, octaves, persistence, depth, seed, position, previousGate } = this
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        increment = increments[i] as number
        octaves = octaveCounts[i] as number
        persistence = persistences[i] as number
        depth = depths[i] as number
        seed = seeds[i] as number
      }
      if (gate !== null) {
        const level = gate[i] as number
        if (level > 0.5 && previousGate <= 0.5) position = 0
        previousGate = level
      }
      const value = fractalNoise(position, seed, octaves, persistence) * depth
      if (out) out[i] = value
      if (uni) uni[i] = (value + depth) / 2
      position += increment
    }
    this.position = position
    this.previousGate = previousGate
  }

  /**
   * Block mode: each rendered frame is the last of the `hop` frames it stands for, bit for bit the full render's: the position
   * moves on by the `hop − 1` increments before it, the frame is made, then one increment more. The executor hands a node in
   * block mode no buffer and no gate (a wired gate keeps it at full rate, ADR-0005), so the block's settings (`derive`) hold
   * and the gate is not read. Kept out of `process`, whose loop stays as it is.
   */
  private renderHops(out: Float32Array | undefined, uni: Float32Array | undefined, frames: number, hop: number): void {
    const { increment, octaves, persistence, depth, seed } = this
    let position = this.position
    for (let i = 0; i < frames; i++) {
      for (let k = 1; k < hop; k++) position += increment
      const value = fractalNoise(position, seed, octaves, persistence) * depth
      if (out) out[i] = value
      if (uni) uni[i] = (value + depth) / 2
      position += increment
    }
    this.position = position
  }
}

export const perlinNode: NodeDefinition = {
  type: 'perlin',
  label: 'Perlin noise',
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
  create: (setup: NodeSetup) => new Perlin(setup.voiceSalt),
}
