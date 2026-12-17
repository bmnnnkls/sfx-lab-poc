/**
 * Seeded randomness for nodes. A render must come out the same every time (exports, tests, a sound you want back), so nothing
 * here looks at the clock or `Math.random`. `seed` is a whole number the user sets; the same seed gives the same sequence.
 */

import type { ParamSpec } from './types'

/** mulberry32: a small, fast generator with a 32-bit state. `next()` is in [0, 1). */
export interface Rng {
  next(): number
  /** Back to the start of the sequence of `seed`. */
  reseed(seed: number): void
}

/**
 * The generator's 32-bit state for `seed`, for a node that keeps the state in its own typed array and writes the draw out in its
 * loop (`SeededRng`'s arithmetic, held equal by the node's test), where a call taken once in a while would run unoptimised and box.
 * The LFO writes this out too, with `voiceSeed` (its state returned from a call boxed, I5 step 10); its test holds the two equal.
 */
export const seedState = (seed: number): number => mix(seed)

const mix = (seed: number): number => {
  const whole = Number.isFinite(seed) ? Math.trunc(seed) : 0
  // Spread small seeds (0, 1, 2, ...) over the state so neighbours do not start alike.
  return Math.imul(whole ^ 0x9e3779b9, 0x85ebca6b) >>> 0 || 0x1234567
}

export const createRng = (seed: number): Rng => {
  let state = mix(seed)
  return {
    next() {
      state = (state + 0x6d2b79f5) >>> 0
      let t = state
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
    },
    reseed(next) {
      state = mix(next)
    },
  }
}

/**
 * `createRng`'s generator, the same sequence for the same seed, with its state in a typed array: the closure's state is a
 * 32-bit unsigned number, which a context slot keeps as a heap number when it does not fit a small integer, so every
 * `next()` of `createRng` allocates about half the time (16 bytes). A node's `process` uses this one (ADR-0005 rule 1).
 */
export class SeededRng implements Rng {
  private readonly state = new Uint32Array(1)

  constructor(seed: number) {
    this.state[0] = mix(seed)
  }

  next(): number {
    const state = ((this.state[0] as number) + 0x6d2b79f5) >>> 0
    this.state[0] = state
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
  }

  /**
   * `next()` written into `target[index]` instead of returned: for a draw in a branch taken now and then (a click, a roll),
   * whose call V8 may leave un-inlined, and an un-inlined call boxes the double it returns (ADR-0005 rule 1). The same
   * arithmetic as `next()`, written out for the same reason.
   */
  nextInto(target: Float64Array, index: number): void {
    const state = ((this.state[0] as number) + 0x6d2b79f5) >>> 0
    this.state[0] = state
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    target[index] = ((t ^ (t >>> 14)) >>> 0) / 0x100000000
  }

  reseed(seed: number): void {
    this.state[0] = mix(seed)
  }
}

/** A value in [-1, 1) that depends only on the whole number `index` and the seed: the same lattice point always gives the same gradient. */
export const hashSigned = (index: number, seed: number): number => {
  let h = Math.imul(index | 0, 0x27d4eb2d) ^ Math.imul(mix(seed), 0x165667b1)
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  h ^= h >>> 16
  return (h >>> 0) / 0x80000000 - 1
}

/** Apart from any seed a user can type (0 to 9999), and prime, so two voices never land on each other's seed. */
export const VOICE_STRIDE = 10007

/**
 * The seed a voice really uses. In a chord every voice has its own copy of a seeded node; started from one seed they would
 * all make the same noise and add up coherently (louder, and phasey). `differ` moves each voice's seed by its slot in the voice
 * pool, so the voices are different noise; `same` keeps the seed as typed (every note alike). Slot 0, which is every node outside
 * a voice (global, shared, insert graphs), is the typed seed either way, so it sounds as it always did.
 */
export const voiceSeed = (seed: number, salt: number, differ: boolean): number =>
  differ && Number.isFinite(salt) ? seed + Math.max(0, Math.trunc(salt)) * VOICE_STRIDE : seed

/**
 * The seed of a note's own randomness (ADR-0012 rule 1, ADR-0007 rule 6): its number from the instrument's note-on counter and the
 * unison lane's index (0 without unison), never the voice's slot, so the same notes in the same order draw the same values however
 * they are allocated. A whole number in [0, 2^32).
 */
export const noteSeed = (note: number, lane: number): number => (Math.imul((note | 0) ^ 0x2545f491, 0x9e3779b1) ^ Math.imul((lane | 0) + 1, 0x85ebca77)) >>> 0

/**
 * A note's value in [0, 1): the first draw of `noteSeed(note, lane)`'s sequence, as `new SeededRng(noteSeed(note, lane)).next()`
 * gives it, worked out without a generator, so a voice draws it at note-on and allocates nothing.
 */
export const noteRandom = (note: number, lane: number): number => {
  let t = (mix(noteSeed(note, lane)) + 0x6d2b79f5) >>> 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
}

/**
 * `noteRandom` written into `target[index]` instead of returned, for the voice at a note-on: a call left out of line there (the
 * note-on path runs unoptimised in a scene with few notes) boxes the double it returns (ADR-0005 rule 1). The same arithmetic.
 */
export const noteRandomInto = (target: Float64Array, index: number, note: number, lane: number): void => {
  let t = (mix(noteSeed(note, lane)) + 0x6d2b79f5) >>> 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  target[index] = ((t ^ (t >>> 14)) >>> 0) / 0x100000000
}

/**
 * The seed the lane phases are drawn from: a fixed number, so every build of every project gives each lane the same phase. Of the
 * seeds below 200 000, one whose eight phases lie at least 0.07 of a cycle apart and whose first N phases (N = 2 to 8) start a
 * unison's fundamental at 0.93 to 1.28 times √N, the level N unrelated oscillators add up to: lanes 1 to 7 at about 0.807, 0.615,
 * 0.078, 0.923, 0.261, 0.734 and 0.165.
 */
const LANE_PHASE_SEED = 127147

/**
 * The phase in [0, 1) an oscillator of unison lane `lane` starts at, after its creation and after `reset()` (ADR-0007 rule 3, I3b
 * decision 13): 0 for lane 0, so one lane is as it always was, and for each other lane a fixed draw of the lane's own seed, the same
 * in every build and every voice, and for every oscillator of the lane. It is a fraction of a cycle, not a time: oscillators at one
 * frequency keep their relation in every lane, but a stack at other ratios (a 2:1 pair) starts at another relative phase in each
 * lane (a time offset per lane, which keeps it, is I5's to weigh). Drawn rather than spread evenly: N phases spread evenly cancel the
 * fundamental of a unison's first cycles, where drawn ones add up as unrelated oscillators do.
 */
export const lanePhase = (lane: number): number => {
  const whole = Number.isFinite(lane) ? Math.trunc(lane) : 0
  if (whole <= 0) return 0
  let t = (mix(Math.imul(whole, 0x9e3779b1) ^ LANE_PHASE_SEED) + 0x6d2b79f5) >>> 0
  t = Math.imul(t ^ (t >>> 15), t | 1)
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
  return ((t ^ (t >>> 14)) >>> 0) / 0x100000000
}

/** The `voices` choice of a seeded source: index 0 is `differ`, 1 is `same`. `byDefault` is the index a new node starts with. */
export const voicesParam = (byDefault: 0 | 1): ParamSpec => ({
  id: 'voices',
  label: 'Voices',
  min: 0,
  max: 1,
  default: byDefault,
  step: 1,
  options: ['differ', 'same'],
})

/** Whether a `voices` parameter value asks for different noise in every voice. */
export const voicesDiffer = (value: number): boolean => Math.round(value) === 0
