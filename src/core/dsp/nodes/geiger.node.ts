import { MODULATION_BLOCK, stretchEnd } from '../block'
import { SeededRng, voiceSeed, voicesDiffer, voicesParam } from '../random'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../types'
import { HeldParams } from './held-params'

/** A stretch's first frame is one where `i & STRETCH_MASK` is 0 (`MODULATION_BLOCK`, as this module's own constant for the loop). */
const STRETCH_MASK = MODULATION_BLOCK - 1

const PARAMS: readonly ParamSpec[] = [
  { id: 'rate', label: 'Rate', min: 0, max: 5000, default: 20, step: 0.1, unit: '/s' },
  { id: 'decay', label: 'Decay', min: 0.05, max: 100, default: 2, unit: 'ms' },
  { id: 'spread', label: 'Spread', min: 0, max: 1, default: 0.7, step: 0.01 },
  { id: 'gate', label: 'Gate', min: 0.001, max: 1, default: 0.02, unit: 's' },
  // Every set restarts the clicks, the same seed again included (the latch, ADR-0005), as v1's `setParam` reseeded on each.
  { id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, step: 1, socket: false, latch: 'set', smoothMs: 0 },
  { ...voicesParam(0), latch: 'set', smoothMs: 0 },
]

const RATE = 0
const DECAY = 1
const SPREAD = 2
const GATE = 3
const SEED = 4
const VOICES = 5

/**
 * Below this a click's strength times a noise value in [-1, 1) rounds to a signed zero in the float32 output whatever it is
 * (half the smallest float32 subnormal is 2^-150, about 7e-46), so it is flushed to 0 without changing an output bit,
 * before the decaying double reaches the subnormal range (ADR-0005 rule 4).
 */
const SILENT_STRENGTH = 1e-46

/**
 * Random clicks at random times, like a Geiger counter, vinyl dust or rain. Each sample has the chance `rate / sampleRate`
 * of being an event (a Poisson process: the gaps are irregular, the average is `rate` per second). An event is both a burst
 * of crackle on `Click` (noise that dies away over `decay`; its strength varies by `spread`) and a gate on `Trigger` that
 * stays high for `gate` seconds, to fire an envelope or a sampler. Seeded: the same seed is the same clicks (in a chord, each voice has its own unless `voices` is `same`).
 *
 * Reseeded as the Noise node is: at the first block after it is made or reset, and at the start of every block that
 * follows a set of the seed or voices (`ParamFrame.latched`); a curve on either reseeds nothing (ADR-0005). The decay's
 * fall per sample is worked out again only when Decay or the rate differs from the last seen (ADR-0005 rule 3), and under
 * a buffer Decay is sampled once per stretch of 16 frames, at its last frame (an `exp`, at most every 16 frames; I1 took
 * it every frame); Rate, Spread and Gate enter a click directly and are read per frame.
 */
class Geiger implements DspNode {
  /** What enters a click directly; Decay's fall is an `exp`, sampled. The seeds are read at a block's start only. */
  private readonly held = new HeldParams(PARAMS, ['rate', 'spread', 'gate', 'seed', 'voices'])
  private readonly rng = new SeededRng(1)
  /** Where a click's draw of its strength lands (`SeededRng.nextInto`): drawn now and then, so not returned (rule 1). */
  private readonly draw = new Float64Array(1)
  private reseedPending = true
  private strength = 0
  private gateLeft = 0
  private fall = 0
  private seenDecay = NaN
  private seenRate = NaN

  constructor(private readonly salt: number) {}

  reset(): void {
    this.held.reset()
    this.reseedPending = true
    this.strength = 0
    this.gateLeft = 0
    this.seenDecay = NaN
    this.seenRate = NaN
  }

  private fallOf(decay: number, sampleRate: number): number {
    if (decay !== this.seenDecay || sampleRate !== this.seenRate) {
      this.seenDecay = decay
      this.seenRate = sampleRate
      this.fall = Math.exp(-1 / (Math.max(0.05, decay) * 0.001 * sampleRate))
    }
    return this.fall
  }

  process({ frames, sampleRate }: ProcessContext, io: NodeIO, params: ParamFrame): void {
    const { held, rng, draw } = this
    const current = held.current
    const varying = held.begin(params)
    const { latched } = params
    if ((latched[SEED] as number) > 0 || (latched[VOICES] as number) > 0) this.reseedPending = true
    if (this.reseedPending) {
      this.reseedPending = false
      rng.reseed(voiceSeed(current[SEED] as number, this.salt, voicesDiffer(current[VOICES] as number)))
    }
    const click = io.outputs[0]?.[0]
    const trigger = io.outputs[1]?.[0]
    let chance = Math.min(1, (current[RATE] as number) / sampleRate)
    let fall = this.fallOf(current[DECAY] as number, sampleRate)
    let spread = current[SPREAD] as number
    let gateSamples = Math.max(1, Math.round((current[GATE] as number) * sampleRate))
    let { strength, gateLeft } = this
    const sampled = held.sampled !== 0
    const framed = held.framed !== 0
    for (let i = 0; i < frames; i++) {
      if (varying !== 0) {
        if (sampled && (i & STRETCH_MASK) === 0) {
          held.sample(stretchEnd(i, frames))
          fall = this.fallOf(current[DECAY] as number, sampleRate)
        }
        if (framed) {
          held.frame(i)
          chance = Math.min(1, (current[RATE] as number) / sampleRate)
          spread = current[SPREAD] as number
          gateSamples = Math.max(1, Math.round((current[GATE] as number) * sampleRate))
        }
      }
      if (rng.next() < chance) {
        // 1 at no spread; at full spread anywhere from nothing to 1.
        rng.nextInto(draw, 0)
        strength = 1 - spread * (draw[0] as number)
        gateLeft = gateSamples
      }
      if (click) click[i] = strength * (rng.next() * 2 - 1)
      strength *= fall
      if (trigger) trigger[i] = gateLeft > 0 ? 1 : 0
      if (gateLeft > 0) gateLeft--
    }
    // Once a block is enough: from above the threshold no fall reaches the subnormals within a block.
    this.strength = strength < SILENT_STRENGTH ? 0 : strength
    this.gateLeft = gateLeft
  }
}

export const geigerNode: NodeDefinition = {
  type: 'geiger',
  label: 'Geiger',
  inputs: [],
  outputs: [
    { id: 'out', label: 'Click', kind: 'audio', carries: 'audio' },
    { id: 'trigger', label: 'Trigger', kind: 'audio', carries: 'trigger' },
  ],
  params: PARAMS,
  channels: 'mono',
  generator: true,
  create: (setup: NodeSetup) => new Geiger(setup.voiceSalt),
}
