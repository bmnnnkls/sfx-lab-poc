import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext, VoiceState } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { initialLatchEvents, latchEvents } from '../../src/core/dsp/latch'
import { type LegacyNodeSetup, isAdapted } from './v1-adapter'
import { SampleBank } from '../../src/core/sample'
import { CURVE_TOLERANCE, type Outcome, RUN, type RunLength, curveChanged, valuesOf } from './equivalence'

/*
 * Equivalence for the sources and modulators of the engine PI's I1 step 5 (part A): oscillator, noise, geiger, sampler,
 * envelope, lfo, perlin, random. The rule is `equivalence.ts`'s (the I0 node behind the adapter against the v2 node, one
 * set of inputs, bit for bit, within `CURVE_TOLERANCE` under a float32-exact curve); the driving is the executor's, as in
 * `equivalence-routing.ts`, with what these nodes add:
 *
 * - Parameters set as the executor sets them (`setStageParam`): a value changes only by a set from outside (at the start,
 *   at the change, back after a curve, and on a schedule for every seed and voices choice), the adapted reference gets
 *   each set at once (`setLegacyParam`, v1's `setParam`: a reseed for noise, geiger and random), the v2 node counts it in
 *   `ParamFrame.latched` for a latched parameter and sees the count for one block. The schedule sets a seed and sets it
 *   back, sets the value it already has, sets it past both ends, sets the seed and the voices choice in one gap; and a
 *   patch that stores its values counts them as one set at creation (`PlanNode.latched`), one that stores none doesn't.
 *   After a curve the value is the curve's last finite frame. A curve on a latched parameter latches nothing (ADR-0005),
 *   where v1 reseeded inside the curve: those runs are left out, with the reason.
 * - The voice's salt (`NodeSetup.voiceSalt`, ADR-0012): every scenario at salt 0, the combinations at the others too.
 * - The tempo held steady, and varied from block to block in the combinations (the LFO's beat sync).
 * - Samples (the sampler): a bank with a mono ramp, a stereo sample at another rate with a loop, a short one and one whose
 *   loop lies past its end; `setSample` at creation and again at the change (to another sample, to none, from none), and
 *   the stereo sample's loop moved and then cleared during the run.
 * - Two sample rates: 48 kHz throughout, and 44.1 kHz for the defaults, the combinations at 128 frames and the curves on
 *   every unlatched parameter (each node works something out from the rate: an increment, a step, a fall, a speed).
 * - Inputs by what a port carries: gates (0, 1 and just either side of 0.5) for gates and triggers, frequencies, values,
 *   noise, steps and ramps for values; blocks with NaN and infinite samples in some runs.
 *
 * Several parameters set between the same two blocks are set in the order of the definition, as a patch the app made
 * stores them.
 */

const SAMPLE_RATE = 48000
/** The other rate a subset of the scenarios runs at (`sourceScenariosFor`): every one of these nodes derives something from the rate. */
export const OTHER_SAMPLE_RATE = 44100
const STEADY_TEMPO = 120
const TEMPOS = [120, 90, 133.3, 60, 240, 77]
const BLOCK_SIZES = [MAX_BLOCK_FRAMES, 100, 7]

/** The voices' salts tried: 0 (outside a voice, and the first voice), and two others. */
export const SALTS = [0, 1, 6] as const

/** The samples the bank holds (see `bankOf`), and none. */
type SampleChoice = 'ramp' | 'stereo' | 'short' | 'farLoop' | null

export interface SourceScenario {
  readonly name: string
  readonly wired: readonly boolean[]
  readonly initial: readonly number[]
  readonly changed: readonly number[]
  readonly curved: readonly number[]
  readonly frames: readonly number[]
  readonly salt: number
  readonly tempo: 'steady' | 'varying'
  /** Whether the patch stores the initial values (set at creation, and a latched one counted once), or none (defaults). */
  readonly stored: boolean
  /** The sample given with `setSample` at creation, and at the change (a `usesSample` node only). */
  readonly sample: readonly [SampleChoice, SampleChoice]
  /** Some input blocks hold NaN and infinite samples. */
  readonly nonFinite: boolean
  /** The curves swing past both ends of each range (a node holds them inside). */
  readonly overshoot: boolean
  /** The rate the node is made and run at. */
  readonly sampleRate: number
}

export interface SourceOptions {
  /** A reason to leave a run out of the comparison (a divergence the ADR intends), or undefined to compare it. */
  readonly skip?: (scenario: SourceScenario, definition: NodeDefinition) => string | undefined
}

export interface SourceOutcome extends Outcome {
  readonly skipped: string[]
}

/** ADR-0005: a curve on a latched parameter latches nothing, where v1 acted on each value of it (a reseed per frame). */
export const curveOnLatched = (scenario: SourceScenario, definition: NodeDefinition): string | undefined =>
  scenario.curved.some((p) => definition.params[p]?.latch !== undefined) ? 'a curve on a latched parameter latches nothing (ADR-0005), where v1 reseeded on its values' : undefined

const mulberry32 = (seed: number) => {
  let state = seed >>> 0
  return (): number => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const beyond = (spec: ParamSpec, side: 'above' | 'below'): number => {
  const span = Math.max(1, spec.max - spec.min)
  return side === 'above' ? spec.max + span + 1 : spec.min - span - 1
}

/** The parameters a seed schedule sets (`scheduleOf`): the latched ones, and any seed or voices choice. */
const scheduled = (spec: ParamSpec): boolean => spec.latch !== undefined || spec.id === 'seed' || spec.id === 'voices'

/**
 * The sets of a scheduled parameter: at these blocks, these values one after the other between two blocks. `'back'` is
 * the value the parameter had before the block's sets (a set back, or a set of the value it already has).
 */
const scheduleOf = (spec: ParamSpec, p: number): ReadonlyArray<readonly [number, ReadonlyArray<number | 'back'>]> => {
  const span = spec.max - spec.min
  const at = (fraction: number) => (spec.step === 1 ? Math.round(spec.min + span * fraction) : spec.min + span * fraction)
  // Offset per parameter, so the seed and the voices choice are mostly set in different gaps, and in one gap at 120.
  const shift = p % 2 === 0 ? 0 : 3
  return [
    [30 + shift, [at(0.37), 'back']],
    [45 + shift, ['back']],
    [60 + shift, [spec.max]],
    [70 + shift, [at(0.11) + 0.4, spec.min]],
    [85 + shift, [beyond(spec, 'below')]],
    [95 + shift, [beyond(spec, 'above')]],
    [120, [at(0.5), at(0.5)]],
    [140 + shift, [at(0.81)]],
    [160 + shift, ['back', at(0.2), 'back']],
    [190 + shift, [at(0.64), at(0.3)]],
  ]
}

/** Every scenario for a node (see the header). */
export const sourceScenariosFor = (definition: NodeDefinition): SourceScenario[] => {
  const specs = definition.params
  const defaults = specs.map((spec) => spec.default)
  const lists = specs.map((spec) => valuesOf(spec))
  const inputs = definition.inputs.length
  const none = definition.inputs.map(() => false)
  const all = definition.inputs.map(() => true)
  const base = inputs === 0 ? [none] : [none, all]
  const alone = inputs > 1 ? none.map((_, port) => none.map((__, other) => other === port)) : []
  const sampled = definition.usesSample === true
  const sample: readonly [SampleChoice, SampleChoice] = sampled ? ['ramp', 'stereo'] : [null, null]
  const scenarios: SourceScenario[] = []
  const add = (name: string, wired: readonly boolean[], initial: readonly number[], changed: readonly number[], curved: readonly number[], frames: readonly number[], extra: Partial<SourceScenario> = {}) =>
    scenarios.push({ name, wired, initial, changed, curved, frames, salt: 0, tempo: 'steady', stored: true, sample, nonFinite: false, overshoot: false, sampleRate: SAMPLE_RATE, ...extra })
  const label = (wired: readonly boolean[]) => `wired ${wired.map((on) => (on ? '1' : '0')).join('') || '-'}`

  for (const wired of [...base, ...alone]) {
    add(`defaults, ${label(wired)}`, wired, defaults, defaults, [], BLOCK_SIZES)
    add(`nothing stored, ${label(wired)}`, wired, defaults, defaults, [], [MAX_BLOCK_FRAMES], { stored: false })
    for (const salt of SALTS.slice(1)) add(`defaults, salt ${salt}, ${label(wired)}`, wired, defaults, defaults, [], [MAX_BLOCK_FRAMES], { salt })
  }
  if (sampled) {
    const pairs: ReadonlyArray<readonly [SampleChoice, SampleChoice]> = [[null, 'ramp'], ['ramp', null], ['stereo', 'stereo'], ['short', 'farLoop'], ['farLoop', 'stereo'], [null, null]]
    for (const pair of pairs) {
      for (let mode = 0; mode < 3; mode++) {
        const initial = defaults.map((d, q) => (specs[q]?.id === 'mode' ? mode : d))
        add(`mode ${mode}, sample ${pair[0]} then ${pair[1]}, ${label(all)}`, all, initial, initial, [], [MAX_BLOCK_FRAMES], { sample: pair })
      }
    }
  }
  // Each parameter alone at each of its values, changing to its next one in the middle of the run.
  specs.forEach((spec, p) => {
    const list = lists[p] as number[]
    list.forEach((value, k) => {
      const next = list[(k + 1) % list.length] as number
      const initial = defaults.map((d, q) => (q === p ? value : d))
      const changed = defaults.map((d, q) => (q === p ? next : d))
      for (const wired of base) add(`${spec.id}=${value} then ${next}, ${label(wired)}`, wired, initial, changed, [], [MAX_BLOCK_FRAMES])
    })
  })
  // All together: the k-th value of each, then the (k+1)-th, at every block size and a salt in turn, and with the tempo varying.
  const sets = Math.max(1, ...lists.map((list) => list.length))
  for (let k = 0; k < sets; k++) {
    const initial = lists.map((list) => list[k % list.length] as number)
    const changed = lists.map((list) => list[(k + 1) % list.length] as number)
    for (const wired of [...base, ...alone]) {
      add(`set ${k}, ${label(wired)}`, wired, initial, changed, [], BLOCK_SIZES, { salt: SALTS[k % SALTS.length] as number })
      add(`set ${k}, tempo varying, ${label(wired)}`, wired, initial, changed, [], [MAX_BLOCK_FRAMES], { salt: SALTS[(k + 1) % SALTS.length] as number, tempo: 'varying' })
    }
    if (inputs > 0) add(`set ${k}, inputs not finite, ${label(all)}`, all, initial, changed, [], [MAX_BLOCK_FRAMES], { nonFinite: true })
  }
  // Past the ends: held inside the range, above then below and the other way round.
  for (const wired of base) {
    const above = specs.map((spec) => beyond(spec, 'above'))
    const below = specs.map((spec) => beyond(spec, 'below'))
    add(`past the ends, ${label(wired)}`, wired, above, below, [], [MAX_BLOCK_FRAMES])
    add(`past the ends reversed, ${label(wired)}`, wired, below, above, [], [MAX_BLOCK_FRAMES])
  }
  // Under a curve: each parameter alone, the others at each of their first values; then all of them.
  const middle = lists.map((list) => list[Math.floor(list.length / 2)] as number)
  specs.forEach((spec, p) => {
    for (const wired of base) {
      for (let k = 0; k < 3; k++) {
        const others = lists.map((list, q) => (q === p ? (middle[q] as number) : (list[k % list.length] as number)))
        add(`curve on ${spec.id}, others at value ${k}, ${label(wired)}`, wired, others, others.map((v, q) => (q === p ? (lists[q] as number[])[0] as number : v)), [p], [MAX_BLOCK_FRAMES])
      }
    }
  })
  if (specs.length > 1) {
    const unlatched = specs.flatMap((spec, p) => (spec.latch === undefined ? [p] : []))
    for (const wired of [...base, ...alone]) {
      for (let k = 0; k < sets; k++) {
        const initial = lists.map((list) => list[k % list.length] as number)
        add(`curve on every unlatched parameter, set ${k}, ${label(wired)}`, wired, initial, defaults, unlatched, BLOCK_SIZES, { salt: SALTS[k % SALTS.length] as number })
      }
      add(`curve on every unlatched parameter past the ends, ${label(wired)}`, wired, middle, defaults, unlatched, [MAX_BLOCK_FRAMES], { overshoot: true, tempo: 'varying' })
      if (unlatched.length < specs.length) add(`curve on every parameter, ${label(wired)}`, wired, middle, defaults, specs.map((_, p) => p), [MAX_BLOCK_FRAMES])
    }
  }
  // At the other rate: a subset that still reaches every derive (the defaults, the combinations, the curves).
  const atOtherRate = scenarios.filter((scenario) => scenario.name.startsWith('defaults, wired') || scenario.name.startsWith('set ') || scenario.name.startsWith('curve on every unlatched parameter, set'))
  for (const scenario of atOtherRate) {
    scenarios.push({ ...scenario, name: `${scenario.name}, ${OTHER_SAMPLE_RATE} Hz`, frames: [MAX_BLOCK_FRAMES], sampleRate: OTHER_SAMPLE_RATE })
  }
  return scenarios
}

/** The samples of a run: a fresh bank each, since the run moves a loop. */
const bankOf = (): SampleBank => {
  const bank = new SampleBank()
  bank.set({ id: 'ramp', sampleRate: SAMPLE_RATE, channels: [Float32Array.from({ length: 1000 }, (_, i) => i / 1000)] })
  const random = mulberry32(99)
  bank.set({
    id: 'stereo',
    sampleRate: 44100,
    channels: [Float32Array.from({ length: 3000 }, (_, i) => Math.sin(i * 0.031) * 0.8), Float32Array.from({ length: 3000 }, () => random() * 2 - 1)],
  })
  bank.setLoop('stereo', { from: 700, to: 1900 })
  bank.set({ id: 'short', sampleRate: 96000, channels: [Float32Array.from({ length: 50 }, (_, i) => 1 - i / 25)] })
  bank.set({ id: 'farLoop', sampleRate: SAMPLE_RATE, channels: [Float32Array.from({ length: 400 }, (_, i) => Math.cos(i * 0.2))] })
  bank.setLoop('farLoop', { from: 380, to: 900 })
  return bank
}

/** What happens to the bank during a run: the stereo sample's loop moves, then goes. */
const editBank = (bank: SampleBank, block: number): void => {
  if (block === 130) bank.setLoop('stereo', { from: 100, to: 260 })
  if (block === 170) bank.setLoop('stereo', null)
}

/** What the input ports are fed, a block at a time: the same seeded signals for the reference and the candidate. */
class Signals {
  readonly buffers: Float32Array[]
  private readonly random: () => number

  constructor(
    private readonly carries: readonly string[],
    seed: number,
    private readonly nonFinite: boolean,
  ) {
    this.buffers = carries.map(() => new Float32Array(MAX_BLOCK_FRAMES))
    this.random = mulberry32(seed)
  }

  next(frames: number): void {
    const random = this.random
    this.buffers.forEach((buffer, port) => {
      const gate = this.carries[port] === 'gate' || this.carries[port] === 'trigger'
      const kinds = gate ? [4, 4, 4, 3, 0, 1, ...(this.nonFinite ? [8] : [])] : [0, 1, 2, 3, 6, 7, 7, 3, ...(this.nonFinite ? [8] : [])]
      const kind = kinds[Math.floor(random() * kinds.length)] as number
      let remaining = 0
      let level = 0
      const frequency = 20 + random() * 2000
      for (let i = 0; i < frames; i++) {
        if (kind === 8) {
          const roll = random()
          buffer[i] = roll < 0.03 ? NaN : roll < 0.05 ? Infinity : roll < 0.07 ? -Infinity : random() * 2 - 1
        } else if (kind === 0) buffer[i] = random() * 2 - 1
        else if (kind === 1) buffer[i] = 0
        else if (kind === 2) buffer[i] = (random() * 2 - 1) * 1000
        else if (kind === 6) buffer[i] = i / frames
        else if (kind === 7) buffer[i] = frequency
        else {
          if (remaining === 0) {
            remaining = 1 + Math.floor(random() * (kind === 4 ? 60 : 40))
            // A gate sits at 0 or 1, sometimes just either side of the 0.5 that every trigger looks for.
            level = kind === 4 ? ([0, 1, 0, 1, 0.45, 0.55][Math.floor(random() * 6)] as number) : ([-1, 0, 0.5, 1, 2, 440, -60, 0.25, 261.6256][Math.floor(random() * 9)] as number)
          }
          buffer[i] = level
          remaining--
        }
      }
    })
  }
}

const curveValue = (spec: ParamSpec, block: number, frame: number, frames: number, p: number, swing: number): number =>
  Math.fround(spec.min + (spec.max - spec.min) * (0.5 + swing * Math.sin((block * frames + frame) / (53 + 11 * p))))

const VOICE: VoiceState = { frequency: 440, velocity: 0.8, gate: true, trigger: 1 }

/** One node under test, driven as the executor drives a node. */
class Instance {
  readonly node: DspNode
  readonly outputs: Float32Array[]
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  readonly latched: Uint16Array
  private readonly frame: ParamFrame
  private readonly io: NodeIO
  private readonly params: readonly ParamSpec[]

  /** `creationLatch`: a stored latched value counts as one set in the first block (the plan's, for a v2 node). */
  constructor(definition: NodeDefinition, scenario: SourceScenario, signals: Signals, creationLatch: boolean) {
    const params = definition.params
    this.params = params
    const setup: LegacyNodeSetup = {
      sampleRate: scenario.sampleRate,
      structural: new Float64Array(params.length),
      channels: 1,
      layout: 'mono',
      quality: 'normal',
      voiceSalt: scenario.salt,
      // The reference starts as the compiler started a v1 node: every stored parameter set. A v2 node ignores it.
      ...(scenario.stored ? { legacyParams: Object.fromEntries(params.map((spec, p) => [spec.id, scenario.initial[p] as number])) } : {}),
    }
    this.node = definition.create(setup as NodeSetup)
    if (definition.usesSample) this.node.setSample?.(scenario.sample[0])
    this.values = Float64Array.from(scenario.stored ? scenario.initial : params.map((spec) => spec.default))
    this.buffers = params.map(() => null)
    this.latched = Uint16Array.from(params, (spec, p) => (creationLatch && scenario.stored ? initialLatchEvents(spec, scenario.initial[p]) : 0))
    this.frame = { values: this.values, buffers: this.buffers, latched: this.latched }
    this.outputs = definition.outputs.map(() => new Float32Array(MAX_BLOCK_FRAMES))
    this.io = {
      inputs: definition.inputs.map((_, port) => (scenario.wired[port] ? [signals.buffers[port] as Float32Array] : null)),
      outputs: this.outputs.map((buffer) => [buffer]),
    }
  }

  /** A set from outside, as `setStageParam` makes it. */
  set(p: number, value: number): void {
    if (latchEvents(this.params[p]?.latch, this.values[p] as number, value) === 1) this.latched[p] = (this.latched[p] as number) + 1
    this.values[p] = value
    if (isAdapted(this.node)) this.node.setLegacyParam(p, value)
  }

  run(context: ProcessContext): void {
    for (const output of this.outputs) output.fill(NaN)
    this.node.process(context, this.io, this.frame)
    this.latched.fill(0)
  }

  /** After a block under curves: the value is the last finite frame the node got, as the executor leaves it. */
  hold(frames: number): void {
    for (let p = 0; p < this.buffers.length; p++) {
      const buffer = this.buffers[p]
      if (!buffer) continue
      for (let i = frames - 1; i >= 0; i--) {
        if (Number.isFinite(buffer[i] as number)) {
          this.values[p] = buffer[i] as number
          break
        }
      }
    }
  }
}

const bitsOf = (value: number): number => {
  const view = new Float32Array(1)
  view[0] = value
  return new Uint32Array(view.buffer)[0] as number
}

const same = (x: number, y: number, tolerance: number): boolean =>
  tolerance === 0 ? bitsOf(x) === bitsOf(y) : Object.is(x, y) || Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y))

const firstDifference = (a: Float32Array, b: Float32Array, frames: number, tolerance: number): string | undefined => {
  for (let i = 0; i < frames; i++) if (!same(a[i] as number, b[i] as number, tolerance)) return `frame ${i}: ${a[i]} against ${b[i]}`
  return undefined
}

/** The sets of a scenario between block `block - 1` and `block`, in the order they are made. `values` is what the parameters hold before them. */
const setsBefore = (definition: NodeDefinition, scenario: SourceScenario, block: number, run: RunLength, values: Float64Array): Array<readonly [number, number]> => {
  const sets: Array<readonly [number, number]> = []
  const order = [...definition.params.keys()]
  if (block === run.changeAt) for (const p of order) sets.push([p, scenario.changed[p] as number])
  // After a curve its parameters are set back to the scenario's value: a change after a curve.
  if (block === run.curveTo) for (const p of order) if (scenario.curved.includes(p)) sets.push([p, (block >= run.changeAt ? scenario.changed : scenario.initial)[p] as number])
  definition.params.forEach((spec, p) => {
    if (!scheduled(spec)) return
    const before = values[p] as number
    for (const [at, list] of scheduleOf(spec, p)) if (at === block) for (const value of list) sets.push([p, value === 'back' ? before : value])
  })
  return sets
}

const contextOf = (frames: number, block: number, scenario: SourceScenario, samples: SampleBank): ProcessContext => ({
  frames,
  hop: 1,
  sampleRate: scenario.sampleRate,
  tempo: scenario.tempo === 'varying' ? (TEMPOS[block % TEMPOS.length] as number) : STEADY_TEMPO,
  voice: VOICE,
  samples,
})

/** Drives a set of instances through one block: the bank's edits, the sample change, the sets, the curves; then runs them. */
const driveBlock = (definition: NodeDefinition, scenario: SourceScenario, instances: readonly Instance[], signals: Signals, bank: SampleBank, store: readonly Float32Array[], block: number, frames: number, run: RunLength): boolean => {
  signals.next(frames)
  editBank(bank, block)
  if (block === run.changeAt && definition.usesSample) for (const instance of instances) instance.node.setSample?.(scenario.sample[1])
  for (const [p, value] of setsBefore(definition, scenario, block, run, (instances[0] as Instance).values)) for (const instance of instances) instance.set(p, value)
  const onCurve = scenario.curved.length > 0 && block >= run.curveFrom && block < run.curveTo
  for (let p = 0; p < store.length; p++) {
    const buffer = scenario.curved.includes(p) && onCurve ? (store[p] as Float32Array) : null
    if (buffer) for (let i = 0; i < frames; i++) buffer[i] = curveValue(definition.params[p] as ParamSpec, block, i, frames, p, scenario.overshoot ? 1.2 : 0.4)
    for (const instance of instances) instance.buffers[p] = buffer
  }
  const context = contextOf(frames, block, scenario, bank)
  for (const instance of instances) {
    instance.run(context)
    instance.hold(frames)
  }
  return onCurve
}

/** Renders every scenario with both definitions and compares every output, block by block. */
export const compareSources = (reference: NodeDefinition, candidate: NodeDefinition, options: SourceOptions = {}, run: RunLength = RUN): SourceOutcome => {
  const failures: string[] = []
  const skipped: string[] = []
  let cases = 0
  let curves = 0
  let curvesExact = 0
  let curvesLeftOut = 0
  // Every run's signals are seeded by its place in the fixture, a run left out for a changed curve included, so the others keep theirs.
  let seed = 0
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  for (const scenario of sourceScenariosFor(candidate)) {
    const reason = options.skip?.(scenario, candidate)
    if (reason !== undefined) {
      skipped.push(`${scenario.name}: ${reason}`)
      continue
    }
    const leftOut = curveChanged(candidate, scenario.curved)
    for (const frames of scenario.frames) {
      seed++
      if (leftOut) {
        curvesLeftOut++
        continue
      }
      cases++
      const signals = new Signals(candidate.inputs.map((port) => port.carries), seed, scenario.nonFinite)
      const bank = bankOf()
      const a = new Instance(reference, scenario, signals, false)
      const b = new Instance(candidate, scenario, signals, true)
      const curved = scenario.curved.length > 0
      let exact = true
      let failure: string | undefined
      for (let block = 0; block < run.blocks && failure === undefined; block++) {
        const onCurve = driveBlock(candidate, scenario, [a, b], signals, bank, store, block, frames, run)
        const tolerance = onCurve ? CURVE_TOLERANCE : 0
        for (let port = 0; port < a.outputs.length && failure === undefined; port++) {
          const x = a.outputs[port] as Float32Array
          const y = b.outputs[port] as Float32Array
          const found = firstDifference(x, y, frames, tolerance)
          if (found !== undefined) failure = `${candidate.type} [${scenario.name}, salt ${scenario.salt}] at ${frames} frames, block ${block}, output ${port}, ${found}`
          else if (onCurve && exact && firstDifference(x, y, frames, 0) !== undefined) exact = false
        }
      }
      if (failure !== undefined) failures.push(failure)
      if (curved) {
        curves++
        if (exact) curvesExact++
      }
    }
  }
  return { cases, failures, curves, curvesExact, curvesLeftOut, skipped }
}

/**
 * After `reset()` a node renders what a node made now renders, bit for bit, both driven alike from there on (sets, latches,
 * curves, the sample, the salt): one is run for 100 blocks first and reset, the other is new. The new one starts as the
 * plan starts it (a stored latched value counted as one set when `creationLatch`), the reset one with no count: the
 * engine has no stored values to count again at a reset.
 */
export const compareSourcesReset = (candidate: NodeDefinition, creationLatch: boolean): SourceOutcome => {
  const failures: string[] = []
  let cases = 0
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const length: RunLength = { blocks: 200, changeAt: 100, curveFrom: 20, curveTo: 180 }
  for (const scenario of sourceScenariosFor(candidate)) {
    if (scenario.frames.length < 2) continue
    cases++
    const frames = MAX_BLOCK_FRAMES
    const signals = new Signals(candidate.inputs.map((port) => port.carries), 900 + cases, scenario.nonFinite)
    let bank = bankOf()
    const used = new Instance(candidate, scenario, signals, creationLatch)
    for (let block = 0; block < 100; block++) driveBlock(candidate, scenario, [used], signals, bank, store, block, frames, length)
    used.node.reset()
    bank = bankOf()
    const fresh = new Instance(candidate, scenario, signals, creationLatch)
    used.values.set(fresh.values)
    used.latched.fill(0)
    if (candidate.usesSample) used.node.setSample?.(scenario.sample[0])
    let failure: string | undefined
    for (let block = 0; block < length.blocks && failure === undefined; block++) {
      driveBlock(candidate, scenario, [used, fresh], signals, bank, store, block, frames, length)
      for (let port = 0; port < used.outputs.length && failure === undefined; port++) {
        const found = firstDifference(used.outputs[port] as Float32Array, fresh.outputs[port] as Float32Array, frames, 0)
        if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, output ${port}, ${found}`
      }
    }
    if (failure !== undefined) failures.push(failure)
  }
  return { cases, failures, curves: 0, curvesExact: 0, curvesLeftOut: 0, skipped: [] }
}
