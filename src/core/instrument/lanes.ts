import { smoothingFrames } from './smoothing'
import type { VoiceSilence } from './voice-silence'

/*
 * Unison as lanes inside a voice (ADR-0007 rule 3; I3b decisions 1, 6, 8 and 13). A voice runs its stage once per lane, each lane
 * with its own facts (`Voice`), parameter tables and buffers; this module places the lanes and sums them.
 *
 * * **Order and position.** Lanes are ordered from the centre outwards: lane 0 is the centre, or with an even count the first right
 *   of it, then outwards, right before left (three lanes: 0, +1, −1; four: +⅓, −⅓, +1, −1), so one lane is the voice as it always was. Their positions are spread
 *   evenly over −1 to 1 (0 alone); the `lane` fact is the position, and the lane's detune is `position × detune` cents.
 * * **Level.** A lane's weight is 1 for the centre lane (or the centre pair) and `blend` for the others; its level is its weight over
 *   the root of the sum of the squared weights, so `blend` 1 is ADR-0007's 1/√N and `blend` 0 the centre alone.
 * * **The sum and the width.** With more than one lane each voice adds its lanes into sum buffers of its own, one per sink and `sum`
 *   boundary (`LaneSum`). At `spread` 0 a sum has its source's width and each lane is added at its level. Above 0 it has two channels
 *   at least (the plan widens the voice sum and the boundaries to match, `PlanSettings.voiceWidth`), and a lane is placed at
 *   `position × spread` on the balance curve (`balanceGains`, ADR-0006 rule 3): a mono lane into both channels, a stereo one balanced;
 *   a source wider than stereo is summed without spread.
 * * **Live changes.** The detune, the blend and a spread on the same side of 0 are values (decision 8): set on the running instrument
 *   (`configure`), the detune reaching each lane's pitch through its ramp (`Voice`), the gains ramping over `LANE_GAIN_MS` as a mixer
 *   level does (ADR-0004 "Rates and smoothing" rule 4), counted in frames across renders, so no set steps a voice's level.
 *
 * * **What it sounds like.** A lane's oscillators start at its own fixed phase (`lanePhase`), so at a detune of 0 the lanes never drift
 *   apart: each harmonic is the sum of N fixed phasors, a fixed comb over the spectrum, not the √N of unrelated lanes. And a patch
 *   whose gate opens its sound without an envelope clicks at its first note's onset in every lane but lane 0, which starts at phase 0
 *   (a sine at 0), where the others start mid-cycle.
 *
 * Nothing here allocates once made; a gain is read from its typed array inside the loop that uses it, never passed as an argument.
 */

/** What the instrument reads of a track's unison (`VoiceSettings.unison`, ADR-0007 rule 1): lanes 1 to 8, detune in cents, spread and blend 0 to 1. */
export interface UnisonSettings {
  readonly lanes: number
  readonly detune: number
  readonly spread: number
  readonly blend: number
}

/** One lane, nothing spread: a voice as it always was. */
export const NO_UNISON: UnisonSettings = { lanes: 1, detune: 0, spread: 0, blend: 1 }

/** The most lanes a voice holds (ADR-0007 rule 1). */
export const MAX_LANES = 8

/** How long a gain takes to follow a set of the blend or the spread: a mixer level's ramp (ADR-0004 "Rates and smoothing" rule 4). */
export const LANE_GAIN_MS = 10

/** A lane count from any value: a whole number from 1 to `MAX_LANES`, 1 when it is not a finite number. */
export const laneCount = (lanes: number): number => (Number.isFinite(lanes) ? Math.min(MAX_LANES, Math.max(1, Math.round(lanes))) : 1)

/** The place, from left to right (0 to `count` − 1), of lane `lane` of `count`: the centre (or the first right of it) first, then outwards, right before left (three lanes: 0, +1, −1; four: +⅓, −⅓, +1, −1). */
const placeOf = (lane: number, count: number): number => {
  const centre = count >> 1
  if (count % 2 === 1) return lane % 2 === 1 ? centre + (lane + 1) / 2 : centre - lane / 2
  return lane % 2 === 0 ? centre + lane / 2 : centre - (lane + 1) / 2
}

/** The position of each of `count` lanes, in lane order: evenly over −1 to 1 from left to right, 0 alone (`Note.lane`). */
export const lanePositions = (count: number): Float64Array => {
  const lanes = laneCount(count)
  return Float64Array.from({ length: lanes }, (_, lane) => (lanes === 1 ? 0 : -1 + (2 * placeOf(lane, lanes)) / (lanes - 1)))
}

/** The lanes weighted 1 whatever the blend: the centre lane, or the centre pair. */
const centreLanes = (count: number): number => (count % 2 === 1 ? 1 : 2)

/**
 * A blend in `values[at]` held to 0 to 1 in place: below 0 is 0, above 1 is 1, and one that is not a number is the default, 1. By
 * comparisons only, so nothing read here is boxed by arithmetic (`Lanes.configure` runs unoptimised).
 */
const holdBlend = (values: Float64Array, at: number): void => {
  if ((values[at] as number) >= 0) {
    if ((values[at] as number) > 1) values[at] = 1
  } else values[at] = (values[at] as number) < 0 ? 0 : 1
}

/**
 * The level of each of `count` lanes into `into` (decision 1), at the blend in `values[at]` (held to 0 to 1, `holdBlend`): the weight
 * (1 for the centre lane or pair, the blend for the others) over the root of the sum of the squared weights. The one place the
 * levels are worked out, for the engine (`Lanes`) and for `laneLevels`. In elements (`scratch[SCRATCH_NORM]` holds the norm), so no double is a
 * local or an argument.
 */
const levelsInto = (count: number, values: Float64Array, at: number, scratch: Float64Array, into: Float64Array): void => {
  const centre = centreLanes(count)
  scratch[SCRATCH_NORM] = Math.sqrt(centre + (count - centre) * (values[at] as number) * (values[at] as number))
  for (let lane = 0; lane < count; lane++) into[lane] = (lane < centre ? 1 : (values[at] as number)) / (scratch[SCRATCH_NORM] as number)
}

/** The level of each of `count` lanes at `blend` (decision 1), as an instrument works it out: `levelsInto`. Allocates; for tests and tools. */
export const laneLevels = (count: number, blend: number): Float64Array => {
  const levels = new Float64Array(laneCount(count))
  const values = Float64Array.of(blend)
  holdBlend(values, 0)
  levelsInto(levels.length, values, 0, new Float64Array(2), levels)
  return levels
}

/** `Lanes.gains`' parts: a lane's level, its left gain on the balance curve, its right one, each `count` long. */
export const GAIN_LEVEL = 0
export const GAIN_LEFT = 1
export const GAIN_RIGHT = 2

/**
 * An instrument's lanes: their count, positions and detunes (shared by every voice), and the gains a voice sums them with, which
 * ramp after a live set. `advance` moves the ramp on once per render, after every voice has summed its lanes.
 */
export class Lanes {
  readonly count: number
  /** Each lane's position, −1 to 1, in lane order (`lanePositions`): its `lane` fact. */
  readonly positions: Float64Array
  /** Each lane's detune in semitones: `position × detune / 100`, exactly 0 for the centre lane. */
  readonly detunes: Float64Array
  /** The sums are placed on the balance curve: more than one lane and `spread` above 0 at build (a change across 0 rebuilds). */
  readonly spreads: boolean
  /**
   * Where the gains go, `count` each of `GAIN_LEVEL`, `GAIN_LEFT` and `GAIN_RIGHT` one after the other: a lane's level, and its level
   * times the balance curve's left and right gain at `position × spread`.
   */
  readonly gains: Float64Array
  /** Where the running ramp started, in the same places. */
  readonly from: Float64Array
  /** The ramp's length in frames. */
  readonly total: number
  /** Frames of the ramp played: `total` when none runs. */
  done = 0
  /** Work space: the new gains. */
  private readonly next: Float64Array
  /** Each lane's left gains on the balance curve at `position × spread`, then its right ones: `balanceGains` of each lane. */
  private readonly pans: Float64Array
  /** The detune, spread and blend set last (`SET_DETUNE`, `SET_SPREAD`, `SET_BLEND`), held to their ranges: what the gains are for. */
  private readonly seen = new Float64Array(3)
  /** A set's values as they come, in the same places, before they are compared with `seen`. */
  private readonly coming = new Float64Array(3)
  /** Work space: the levels' norm (`SCRATCH_NORM`) and a lane's place on the balance curve (`SCRATCH_PAN`). */
  private readonly scratch = new Float64Array(2)

  constructor(unison: UnisonSettings, sampleRate: number) {
    this.count = laneCount(unison.lanes)
    this.positions = lanePositions(this.count)
    this.detunes = new Float64Array(this.count)
    // `unisonSpreads` (`voice-width.ts`), written out: that file imports this one.
    this.spreads = this.count > 1 && unison.spread > 0
    this.gains = new Float64Array(3 * this.count)
    this.from = new Float64Array(3 * this.count)
    this.next = new Float64Array(3 * this.count)
    this.pans = new Float64Array(2 * this.count)
    this.total = smoothingFrames(LANE_GAIN_MS, sampleRate)
    this.settle(unison)
  }

  /**
   * The detune, the blend and the spread at once, with no ramp, as a new instrument starts with them: in the constructor, and when an
   * instrument built over several blocks is installed with what was set meanwhile (ADR-0010 rule 2). Not the count, and not the spread
   * across 0, which are what the lanes were made for.
   */
  settle(unison: UnisonSettings): void {
    this.done = this.total
    this.take(unison)
    this.seen.set(this.coming)
    this.placeDetunes()
    this.placeLevels()
    this.placePans()
    this.compose()
    this.gains.set(this.next)
    this.from.set(this.next)
  }

  /**
   * The detune, the blend and the spread set on the running instrument (decision 8: not the count, and not the spread across 0, which
   * rebuild): the detunes at once (each lane's pitch ramps to its own, `Voice`), the gains through a ramp from where they are now.
   *
   * A set is rare, so this runs unoptimised, where every double is boxed, the ones read from an array included (ADR-0005 rule 1): it
   * works in elements and does only what the set changed. With one lane there is nothing to set (its position is 0, so no detune,
   * and its gains are 1); a set that changes none of the three (a change of mode or glide) stops after comparing them; a detune
   * alone leaves the gains; the gains' ramp starts from where they are, copied whole (`set`) when no ramp runs.
   */
  configure(unison: UnisonSettings): void {
    if (this.count === 1) return
    this.take(unison)
    // Lanes going down for an install (`retire`): the install's instrument takes the set; if that install is called off, `restore`
    // comes back to it.
    if (this.retiring) {
      this.setWhileRetiring = true
      return
    }
    const seen = this.seen
    const coming = this.coming
    const detune = coming[SET_DETUNE] !== seen[SET_DETUNE]
    const spread = coming[SET_SPREAD] !== seen[SET_SPREAD]
    const blend = coming[SET_BLEND] !== seen[SET_BLEND]
    if (!detune && !spread && !blend) return
    seen.set(coming)
    if (detune) this.placeDetunes()
    if (!spread && !blend) return
    if (blend) this.placeLevels()
    if (spread) this.placePans()
    this.compose()
    const { gains, from } = this
    const done = this.done
    const total = this.total
    if (done >= total) from.set(gains)
    else for (let g = 0; g < gains.length; g++) from[g] = (from[g] as number) + ((gains[g] as number) - (from[g] as number)) * (done / total)
    gains.set(this.next)
    this.done = 0
  }

  /**
   * At an install by identity (ADR-0010 rule 3), the running instrument's lanes: of the same count and spread, their detunes and gains,
   * and the gains' ramp, go on here. Of another count or spread (a change of the lanes, ADR-0010 rule 2), these lanes, settled at the
   * unison set now, take their gains through a ramp from where the running ones are (`at`), a lane the running instrument did not have
   * from 0: a lane added comes in (its envelopes attack under the held note), and none steps. Lanes taken away went down before the
   * install (`retire`), the lanes kept to where these start.
   */
  adopt(running: Lanes): void {
    if (running.count !== this.count || running.spreads !== this.spreads) {
      const count = this.count
      const before = running.count
      const from = this.from
      for (let part = GAIN_LEVEL; part <= GAIN_RIGHT; part++) {
        for (let lane = 0; lane < count; lane++) from[part * count + lane] = lane < before ? running.at(part * before + lane) : 0
      }
      let same = true
      for (let g = 0; g < from.length; g++) same &&= from[g] === this.gains[g]
      this.done = same ? this.total : 0
      return
    }
    this.detunes.set(running.detunes)
    this.gains.set(running.gains)
    this.from.set(running.from)
    this.done = running.done
    this.pans.set(running.pans)
    this.seen.set(running.seen)
  }

  /** Gain `g` (an index into `gains`) where the ramp is now. Runs at an install, not per block. */
  private at(g: number): number {
    const to = this.gains[g] as number
    return this.done >= this.total ? to : (this.from[g] as number) + (to - (this.from[g] as number)) * (this.done / this.total)
  }

  /**
   * Going down for an install that takes lanes away, or the spread to 0 (ADR-0010 rule 2): the gains ramp from where they are to
   * `next`'s for the lanes it keeps (`next`, the instrument being installed, is settled at the unison set when it was built) and to 0
   * for the others, so the lanes that go are silent at the install and those that stay are where `next` starts them; with the spread
   * taken to 0, each lane's left and right gains meet at its level, the centre, which the unspread sum `next` makes is. Meanwhile a set
   * waits for the install, whose instrument takes it (`configure`). Once.
   */
  retire(next: Lanes): void {
    if (this.retiring || (next.count >= this.count && (next.spreads || !this.spreads))) return
    this.retiring = true
    const count = this.count
    const gains = this.gains
    for (let g = 0; g < gains.length; g++) this.from[g] = this.at(g)
    for (let part = GAIN_LEVEL; part <= GAIN_RIGHT; part++) {
      for (let lane = 0; lane < count; lane++) gains[part * count + lane] = lane < next.count ? (next.gains[part * next.count + lane] as number) : 0
    }
    this.done = 0
  }

  /**
   * The install that took lanes away was called off: the gains ramp back from where they are to the lanes' own (`retire`), at the unison
   * set last, one set while they went down included (`configure`).
   */
  restore(): void {
    if (!this.retiring) return
    this.retiring = false
    if (this.setWhileRetiring) {
      this.setWhileRetiring = false
      this.seen.set(this.coming)
      this.placeDetunes()
    }
    const gains = this.gains
    for (let g = 0; g < gains.length; g++) this.from[g] = this.at(g)
    this.placeLevels()
    this.placePans()
    this.compose()
    gains.set(this.next)
    this.done = 0
  }

  /** Going down for an install (`retire`). */
  private retiring = false
  /** A set came while going down (`configure`), held in `coming` for `restore`. */
  private setWhileRetiring = false

  /** Lanes that went down for an install (`retire`) are silent: their ramp is over. True when none went down. */
  get retired(): boolean {
    return !this.retiring || this.done >= this.total
  }

  /** The gains' ramp moves on by the frames every voice has just summed. */
  advance(frames: number): void {
    const done = this.done + frames
    this.done = done < this.total ? done : this.total
  }

  /** A set's detune, spread and blend into `coming`, each held to its range; one that is not a number is 0, 0 and 1. */
  private take(unison: UnisonSettings): void {
    const coming = this.coming
    coming[SET_DETUNE] = unison.detune
    coming[SET_SPREAD] = unison.spread
    coming[SET_BLEND] = unison.blend
    // Comparisons only: no arithmetic on what is read here.
    if (!((coming[SET_DETUNE] as number) > -Infinity && (coming[SET_DETUNE] as number) < Infinity)) coming[SET_DETUNE] = 0
    if (!((coming[SET_SPREAD] as number) > 0)) coming[SET_SPREAD] = 0
    else if ((coming[SET_SPREAD] as number) > 1) coming[SET_SPREAD] = 1
    holdBlend(coming, SET_BLEND)
  }

  /** Each lane's detune from `seen`: `position × detune / 100` semitones, 0 at position 0. */
  private placeDetunes(): void {
    const positions = this.positions
    const detunes = this.detunes
    const seen = this.seen
    for (let lane = 0; lane < this.count; lane++) detunes[lane] = positions[lane] === 0 ? 0 : ((positions[lane] as number) * (seen[SET_DETUNE] as number)) / 100
  }

  /** Each lane's level into `next` from `seen`'s blend (`levelsInto`). */
  private placeLevels(): void {
    levelsInto(this.count, this.seen, SET_BLEND, this.scratch, this.next)
  }

  /** Each lane's pair on the balance curve into `pans` from `seen`'s spread: `balanceGains`' arithmetic, written out in elements. */
  private placePans(): void {
    const count = this.count
    const positions = this.positions
    const pans = this.pans
    const seen = this.seen
    const scratch = this.scratch
    for (let lane = 0; lane < count; lane++) {
      scratch[SCRATCH_PAN] = (positions[lane] as number) * (seen[SET_SPREAD] as number)
      pans[lane] = scratch[SCRATCH_PAN] === 0 ? 1 : Math.SQRT2 * Math.cos((((scratch[SCRATCH_PAN] as number) + 1) * Math.PI) / 4)
      pans[count + lane] = scratch[SCRATCH_PAN] === 0 ? 1 : Math.SQRT2 * Math.sin((((scratch[SCRATCH_PAN] as number) + 1) * Math.PI) / 4)
    }
  }

  /** The left and right gains into `next`: each lane's level times its pair on the balance curve. */
  private compose(): void {
    const count = this.count
    const next = this.next
    const pans = this.pans
    for (let lane = 0; lane < count; lane++) {
      next[GAIN_LEFT * count + lane] = (next[lane] as number) * (pans[lane] as number)
      next[GAIN_RIGHT * count + lane] = (next[lane] as number) * (pans[count + lane] as number)
    }
  }
}

/** `Lanes`' places in `seen` and `coming`. */
const SET_DETUNE = 0
const SET_SPREAD = 1
const SET_BLEND = 2
/** `Lanes`' places in `scratch`. */
const SCRATCH_NORM = 0
const SCRATCH_PAN = 1

/**
 * One voice's sums of its lanes: every channel of its sum buffers, and the taps that add the lanes into them. A tap is a target
 * channel, the lane's channel added into it and the gain's place in `Lanes.gains`; the taps of a channel are in lane order, so a
 * sum adds its lanes in the same order every time.
 */
export class LaneSum {
  constructor(
    private readonly lanes: Lanes,
    /** Every channel of the voice's sum buffers, each once, emptied before the lanes are added. */
    private readonly channels: readonly Float32Array[],
    private readonly tapTargets: readonly Float32Array[],
    private readonly tapSources: readonly Float32Array[],
    private readonly tapGains: Int32Array,
    /** Per tap, its source's place in `VoiceSilence.copies`, −1 for one never left out. */
    private readonly tapCopies: Int32Array,
  ) {}

  /**
   * Empties the sums and adds every lane's first `frames` frames into them at its gain, through the gains' ramp while it runs; a lane's
   * buffer that holds zeros (`silence`, read by the caller) is left out.
   */
  sum(frames: number, silence: VoiceSilence): void {
    const channels = this.channels
    for (let c = 0; c < channels.length; c++) (channels[c] as Float32Array).fill(0, 0, frames)
    const lanes = this.lanes
    const gains = lanes.gains
    const targets = this.tapTargets
    const sources = this.tapSources
    const at = this.tapGains
    const copies = this.tapCopies
    const silent = silence.copies
    const some = silence.some === 1
    if (lanes.done >= lanes.total) {
      for (let t = 0; t < targets.length; t++) {
        if (some && (copies[t] as number) >= 0 && silent[copies[t] as number] === 1) continue
        addScaled(targets[t] as Float32Array, sources[t] as Float32Array, gains, at[t] as number, frames)
      }
      return
    }
    for (let t = 0; t < targets.length; t++) {
      if (some && (copies[t] as number) >= 0 && silent[copies[t] as number] === 1) continue
      addRamped(targets[t] as Float32Array, sources[t] as Float32Array, gains, lanes.from, at[t] as number, lanes.done, lanes.total, frames)
    }
  }
}

/** `target += gain × source` over `frames`, the gain `gains[at]`. */
const addScaled = (target: Float32Array, source: Float32Array, gains: Float64Array, at: number, frames: number): void => {
  const gain = gains[at] as number
  for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + gain * (source[i] as number)
}

/**
 * `target += gain × source` with the gain on its ramp: frame `k` of the ramp (from 1) is `from + (to − from) × k / total`, `to` itself
 * from frame `total` on; `done` frames of it have played before this render.
 */
const addRamped = (target: Float32Array, source: Float32Array, gains: Float64Array, starts: Float64Array, at: number, done: number, total: number, frames: number): void => {
  const to = gains[at] as number
  const from = starts[at] as number
  const step = (to - from) / total
  for (let i = 0; i < frames; i++) {
    const k = done + i + 1
    const gain = k >= total ? to : from + step * k
    target[i] = (target[i] as number) + gain * (source[i] as number)
  }
}

/**
 * How a voice's lanes reach one of its sum buffers: `width` channels (`sumWidth`), each fed from the lane's channel at the same place,
 * or its one channel when it is mono; the gain is the lane's level, or with the spread its balanced left and right gain.
 */
export const sumTaps = (
  lanes: Lanes,
  targets: readonly Float32Array[],
  sources: ReadonlyArray<readonly Float32Array[]>,
): { readonly targets: Float32Array[]; readonly sources: Float32Array[]; readonly gains: number[]; readonly lanes: number[] } => {
  const width = targets.length
  const spread = lanes.spreads && width === 2
  const tapTargets: Float32Array[] = []
  const tapSources: Float32Array[] = []
  const gains: number[] = []
  const laneOf: number[] = []
  for (let channel = 0; channel < width; channel++) {
    for (let lane = 0; lane < lanes.count; lane++) {
      const source = sources[lane] as readonly Float32Array[]
      tapTargets.push(targets[channel] as Float32Array)
      tapSources.push(source[source.length === 1 ? 0 : channel] as Float32Array)
      gains.push((spread ? (channel === 0 ? GAIN_LEFT : GAIN_RIGHT) : GAIN_LEVEL) * lanes.count + lane)
      laneOf.push(lane)
    }
  }
  return { targets: tapTargets, sources: tapSources, gains, lanes: laneOf }
}

/** The channels a voice sums its lanes of a `channels`-wide source into: two at least when the lanes are spread (and the source is at most stereo), else the source's. */
export const sumWidth = (lanes: Lanes, channels: number): number => (lanes.spreads && channels < 2 ? 2 : channels)
