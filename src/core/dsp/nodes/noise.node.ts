import { MAX_BLOCK_FRAMES } from '../block'
import { SeededRng, voiceSeed, voicesDiffer, voicesParam } from '../random'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams, everyParam } from './held-params'

const COLOURS = ['white', 'pink', 'brown'] as const

const PARAMS: readonly ParamSpec[] = [
  { id: 'colour', label: 'Colour', min: 0, max: COLOURS.length - 1, default: 0, step: 1, options: COLOURS, smoothMs: 0 },
  { id: 'level', label: 'Level', min: 0, max: 1, default: 0.5, step: 0.01 },
  // The same seed is the same noise, every time; a setting, not a signal. Every set restarts the noise, the same seed
  // again included (the latch, ADR-0005), as v1's `setParam` reseeded on each.
  { id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, step: 1, socket: false, latch: 'set', smoothMs: 0 },
  { ...voicesParam(0), latch: 'set', smoothMs: 0 },
]

const COLOUR = 0
const LEVEL = 1
const SEED = 2
const VOICES = 3

/** Scratch for buffered parameters' frames (`HeldParams.lane`), shared by every node of the type: no `process` runs inside another. */
const COLOUR_LANE = new Float64Array(MAX_BLOCK_FRAMES)
const LEVEL_LANE = new Float64Array(MAX_BLOCK_FRAMES)

/** Pink noise from the three filters peaks near 2.1 at a gain of 0.25 (measured over 20 million samples); this keeps it under 1. */
const PINK_GAIN = 0.11

/** How far the brown noise integrator leaks each sample: without it the random walk drifts off to the rails. */
const LEAK = 0.998

/** Brown noise is a random walk, so it is scaled down to rarely reach the rails (and is clamped when it does). */
const BROWN_GAIN = 1.2

/**
 * Noise with a spectrum: white (flat), pink (falls 3 dB per octave, like most natural sounds) or brown (falls 6 dB per
 * octave: a rumble). White is uniform in [-1, 1); the others are scaled to peak below 1 at full level, which makes them quieter than white. Seeded, so it is
 * the same noise every time. In a chord each voice makes its own noise (`voices` differ) unless asked to match (`same`).
 *
 * The generator is reseeded at the start of the first block after it is made or reset, from the seed and voices it then
 * holds, and at the start of every block that follows a set of either (`ParamFrame.latched`): what v1 did at creation and
 * on each `setParam`, since nothing draws from the generator between a set and the next block. A curve on either reseeds
 * nothing (ADR-0005). Parameters are held inside their ranges, and a value that is not a finite number keeps the last one.
 */
class Noise implements DspNode {
  /** Level and Colour enter the signal directly; the seeds are read at a block's start only. */
  private readonly held = new HeldParams(PARAMS, everyParam(PARAMS))
  private readonly rng = new SeededRng(1)
  /** The generator takes the seed held at the next block's start. */
  private reseedPending = true
  // Paul Kellet's economy pink filter: three one-pole filters summed with the white input.
  private b0 = 0
  private b1 = 0
  private b2 = 0
  private brown = 0

  constructor(private readonly salt: number) {}

  reset(): void {
    this.held.reset()
    this.reseedPending = true
    this.b0 = 0
    this.b1 = 0
    this.b2 = 0
    this.brown = 0
  }

  process({ frames }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const { held, rng } = this
    const current = held.current
    const varying = held.begin(params)
    const { latched } = params
    if ((latched[SEED] as number) > 0 || (latched[VOICES] as number) > 0) this.reseedPending = true
    if (this.reseedPending) {
      this.reseedPending = false
      rng.reseed(voiceSeed(current[SEED] as number, this.salt, voicesDiffer(current[VOICES] as number)))
    }
    const out = io.outputs[0]?.[0]
    if (!out) return
    let colour = Math.round(current[COLOUR] as number)
    let level = current[LEVEL] as number
    let { b0, b1, b2, brown } = this
    if (varying !== 0) {
      // Colour and Level frame by frame, taken into lanes in one loop each (`HeldParams.lane`).
      held.lane(COLOUR, COLOUR_LANE, frames)
      held.lane(LEVEL, LEVEL_LANE, frames)
    }
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        colour = Math.round(COLOUR_LANE[i] as number)
        level = LEVEL_LANE[i] as number
      }
      const white = rng.next() * 2 - 1
      let sample = white
      if (colour === 1) {
        b0 = 0.99765 * b0 + white * 0.099046
        b1 = 0.963 * b1 + white * 0.2965164
        b2 = 0.57 * b2 + white * 1.0526913
        sample = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.1848) * PINK_GAIN))
      } else if (colour === 2) {
        brown = brown * LEAK + white * 0.02
        sample = Math.max(-1, Math.min(1, brown * BROWN_GAIN))
      }
      out[i] = sample * level
    }
    this.b0 = b0
    this.b1 = b1
    this.b2 = b2
    this.brown = brown
  }
}

export const noiseNode: NodeDefinition = {
  type: 'noise',
  label: 'Noise',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', kind: 'audio', carries: 'audio' }],
  params: PARAMS,
  channels: 'mono',
  generator: true,
  create: (setup: NodeSetup) => new Noise(setup.voiceSalt),
}
