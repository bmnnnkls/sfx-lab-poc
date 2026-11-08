import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { BounceOptions, BounceResult } from '../../src/core/engine'
import type { Project } from '../../src/core/project'
import type { SampleData } from '../../src/core/sample'
import type { DspNodeV2, NodeDefinitionV2, NodeIO, NodeSetup, ParamFrame, ParamSpecV2, ProcessContextV2, VoiceState } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { type LegacyNodeSetup, isAdapted } from '../../src/core/instrument/v1-adapter'
import { CURVE_TOLERANCE, type Outcome, RUN, type RunLength, valuesOf } from './equivalence'

/*
 * Equivalence for the filters and effects of the engine PI's I1 step 5 (part B): filter, comb, delay, reverb, stereoReverb,
 * pingPong, compressor, eq, gain, pan, width, monoSum. Same rule as `equivalence.ts` and `equivalence-routing.ts` (the I0
 * node behind the adapter against the v2 node, one set of inputs, bit for bit, within `CURVE_TOLERANCE` under a
 * float32-exact curve), driven as the executor drives a node, with what these nodes need on top:
 *
 * - Every wiring: none, all, and each input alone (the filter's and the gain's modulation input, the compressor's sidechain).
 * - Every parameter at its ends, inside, past both ends and at every option, alone and all together, changing in the
 *   middle of the run; a float32-exact curve on each parameter (with the others at several of their values, so a curve
 *   meets every mode) and on all of them, and one that swings past both ends (a wire or a route can drive a parameter there).
 * - Blocks of 128, 100 and 7 frames; the tempo steady, and varied from block to block for the combinations (the delays'
 *   beat sync follows it).
 * - Mono, lifted stereo (`PatchNode.stereo` on a `lift` node: one instance per channel, the reference two lifted copies,
 *   each told its channel, as the compiler ran them; a one-channel port is shared), and the fixed two-channel ports of the
 *   `layout` nodes, fed and read channel by channel.
 * - A voice in the context (its frequency moves block to block: the filter's key tracking, the comb's tuning), or none, as in
 *   a shared or insert stage.
 * - At 48 kHz, and at 44.1 kHz for the nodes that size their lines or work their coefficients out from the rate.
 * - Frames that are not finite numbers in the inputs. Every output frame the I0 node renders as a finite number is compared, before
 *   and after them, so a guard is shown to leave every finite bit alone; the frames where the I0 node's output isn't finite are
 *   skipped and counted: there its state had gone non-finite (after a non-finite input, or an unstable filter overflowing on
 *   finite ones; a delay's NaN returns once a period) and the v2 node, which clears what isn't finite of its state (ADR-0005 rule 4), is finite again. That is the declared
 *   divergence.
 * - A long tail: the inputs fall silent after a while and the run goes on for seconds, so what rings out (echoes, reverb,
 *   resonance) is compared too.
 *
 * Parameters are set as `setStageParam` sets them: a value changes by a set from outside (at the start, at the change and
 * back after a curve); the adapted reference gets each set at once (`setLegacyParam`); after a curve the value is the curve's
 * last finite frame, as `holdLastFrames` leaves it.
 */

const SAMPLE_RATE = 48000
const SAMPLES = { get: () => undefined, loopOf: () => undefined }
const STEADY_TEMPO = 120
const TEMPOS = [120, 90, 133.3, 60, 240, 77]
const BLOCK_SIZES = [MAX_BLOCK_FRAMES, 100, 7]

/** The tail runs: the inputs play for `TAIL_FROM` blocks, then are silent until `TAIL_BLOCKS` (about 5.3 s at 128 frames). */
const TAIL_FROM = 40
const TAIL_BLOCKS = 2000
/** In a run with frames that aren't finite: the block where they start, and how often a block has one after that. */
const NON_FINITE_FROM = 60
const NON_FINITE_EVERY = 25

export interface EffectsScenario {
  readonly name: string
  readonly wired: readonly boolean[]
  readonly initial: readonly number[]
  readonly changed: readonly number[]
  readonly curved: readonly number[]
  readonly frames: readonly number[]
  /** How far the curves swing about the middle of the range, as a share of it: 0.4 stays inside, 1.2 goes past both ends. */
  readonly swing: number
  /** A tail run: silent inputs from `TAIL_FROM` on, for `TAIL_BLOCKS` blocks. */
  readonly tail: boolean
  /** NaN and infinite frames in the inputs from `NON_FINITE_FROM` on. */
  readonly nonFinite: boolean
}

export interface EffectsOptions {
  /** `PatchNode.stereo`: a port that declares no channels has two (one per instance when lifted). */
  readonly stereo?: boolean
  /** Give the context a voice (else none, as a shared or insert stage). */
  readonly voice?: boolean
  /** The sample rate of the run: 48000 by default. */
  readonly sampleRate?: number
  /** Only the scenarios this keeps (all by default). */
  readonly only?: (scenario: EffectsScenario) => boolean
}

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

const beyond = (spec: ParamSpecV2, side: 'above' | 'below'): number => {
  const span = Math.max(1, spec.max - spec.min)
  return side === 'above' ? spec.max + span + 1 : spec.min - span - 1
}

/** None, all, and each input alone. */
const wirings = (inputs: number): boolean[][] => {
  const none = Array.from({ length: inputs }, () => false)
  if (inputs === 0) return [none]
  const all = Array.from({ length: inputs }, () => true)
  const alone = inputs > 1 ? none.map((_, port) => none.map((__, other) => other === port)) : []
  return [none, all, ...alone]
}

/** Every scenario for a node (see the header). */
export const effectsScenariosFor = (definition: NodeDefinitionV2): EffectsScenario[] => {
  const specs = definition.params
  const defaults = specs.map((spec) => spec.default)
  // And a small value inside the range, off any round number.
  const lists = specs.map((spec) => (spec.options ? valuesOf(spec) : [...valuesOf(spec), spec.min + (spec.max - spec.min) * 0.0072]))
  const every = wirings(definition.inputs.length)
  const base = every.slice(0, 2)
  const scenarios: EffectsScenario[] = []
  const add = (name: string, wired: readonly boolean[], initial: readonly number[], changed: readonly number[], curved: readonly number[], frames: readonly number[], extra: Partial<EffectsScenario> = {}) =>
    scenarios.push({ name, wired, initial, changed, curved, frames, swing: 0.4, tail: false, nonFinite: false, ...extra })
  const label = (wired: readonly boolean[]) => `wired ${wired.map((on) => (on ? '1' : '0')).join('') || '-'}`

  for (const wired of every) add(`defaults, ${label(wired)}`, wired, defaults, defaults, [], BLOCK_SIZES)
  specs.forEach((spec, p) => {
    const list = lists[p] as number[]
    list.forEach((value, k) => {
      const next = list[(k + 1) % list.length] as number
      const initial = defaults.map((d, q) => (q === p ? value : d))
      const changed = defaults.map((d, q) => (q === p ? next : d))
      for (const wired of base) add(`${spec.id}=${value} then ${next}, ${label(wired)}`, wired, initial, changed, [], [MAX_BLOCK_FRAMES])
    })
  })
  const sets = Math.max(1, ...lists.map((list) => list.length))
  for (let k = 0; k < sets; k++) {
    const initial = lists.map((list) => list[k % list.length] as number)
    const changed = lists.map((list) => list[(k + 1) % list.length] as number)
    for (const wired of every) add(`set ${k}, ${label(wired)}`, wired, initial, changed, [], BLOCK_SIZES)
  }
  if (specs.length > 0) {
    for (const wired of base) {
      const above = specs.map((spec) => beyond(spec, 'above'))
      const below = specs.map((spec) => beyond(spec, 'below'))
      add(`past the ends, ${label(wired)}`, wired, above, below, [], [MAX_BLOCK_FRAMES])
      add(`past the ends reversed, ${label(wired)}`, wired, below, above, [], [MAX_BLOCK_FRAMES])
    }
  }
  const middle = lists.map((list) => list[Math.floor(list.length / 2)] as number)
  specs.forEach((spec, p) => {
    for (const wired of base) {
      for (let k = 0; k < (lists[p] as number[]).length && k < 3; k++) {
        // The other parameters at each of their first values as well, so a curve meets every mode.
        const others = lists.map((list, q) => (q === p ? (middle[q] as number) : (list[k % list.length] as number)))
        add(`curve on ${spec.id}, others at value ${k}, ${label(wired)}`, wired, others, others.map((v, q) => (q === p ? (lists[q] as number[])[0] as number : v)), [p], [MAX_BLOCK_FRAMES])
      }
      add(`curve on ${spec.id} past both ends, ${label(wired)}`, wired, middle, middle, [p], [MAX_BLOCK_FRAMES], { swing: 1.2 })
    }
  })
  if (specs.length > 1) {
    for (const wired of every) add(`curve on every parameter, ${label(wired)}`, wired, middle, defaults, specs.map((_, p) => p), BLOCK_SIZES)
    for (const wired of base) add(`curve on every parameter past both ends, ${label(wired)}`, wired, middle, middle, specs.map((_, p) => p), [MAX_BLOCK_FRAMES], { swing: 1.2 })
  }
  // The tails: the defaults, every parameter at its top (the longest feedback, size, resonance), and the first sets.
  const all = every[1] as boolean[]
  const top = specs.map((spec) => spec.max)
  add('tail, defaults', all, defaults, defaults, [], [MAX_BLOCK_FRAMES], { tail: true })
  add('tail, every parameter at its top', all, top, top, [], [MAX_BLOCK_FRAMES], { tail: true })
  for (let k = 0; k < Math.min(sets, 4); k++) {
    const values = lists.map((list) => list[k % list.length] as number)
    add(`tail, set ${k}`, all, values, values, [], [MAX_BLOCK_FRAMES], { tail: true })
  }
  // Frames that aren't finite: at the defaults, every parameter at its top, and under a curve on all of them.
  for (const wired of every.slice(1)) {
    add(`non-finite frames, defaults, ${label(wired)}`, wired, defaults, defaults, [], BLOCK_SIZES, { nonFinite: true })
    add(`non-finite frames, every parameter at its top, ${label(wired)}`, wired, top, top, [], [MAX_BLOCK_FRAMES], { nonFinite: true })
    if (specs.length > 0) add(`non-finite frames, curve on every parameter, ${label(wired)}`, wired, middle, defaults, specs.map((_, p) => p), [MAX_BLOCK_FRAMES], { nonFinite: true })
  }
  return scenarios
}

/** The inputs of one block and the voice, the same for the reference and the candidate. */
class World {
  readonly inputs: Float32Array[][]
  readonly voice: VoiceState = { frequency: 440, velocity: 0, gate: false, trigger: 0, pressure: 0, bend: 0 }
  private readonly random: () => number
  /** Per port and channel: the phase of the tone it plays when it plays one, and its frequency. */
  private readonly phase: number[][]
  private readonly pitch: number[][]

  /** `values`: per port, whether it carries a value (a modulation input), which never gets the ±1000 noise an audio input may. */
  constructor(channels: readonly number[], seed: number, private readonly values: readonly boolean[] = []) {
    this.random = mulberry32(seed)
    this.inputs = channels.map((count) => Array.from({ length: count }, () => new Float32Array(MAX_BLOCK_FRAMES)))
    this.phase = channels.map((count) => Array.from({ length: count }, () => 0))
    this.pitch = channels.map((count) => Array.from({ length: count }, () => 0))
  }

  private fill(buffer: Float32Array, length: number, port: number, channel: number): void {
    const random = this.random
    let kind = Math.floor(random() * 8)
    if (kind === 1 && this.values[port]) kind = 3
    const phases = this.phase[port] as number[]
    const pitches = this.pitch[port] as number[]
    if (kind === 6) pitches[channel] = 30 + random() * 3000
    let level = 0
    let remaining = 0
    for (let i = 0; i < length; i++) {
      if (kind === 0) buffer[i] = 0
      else if (kind === 1) buffer[i] = (random() * 2 - 1) * 1000
      else if (kind === 2) buffer[i] = i / length
      else if (kind === 5) {
        // Steps between levels a modulation input sees (and a click now and then for the audio ones).
        if (remaining === 0) {
          remaining = 1 + Math.floor(random() * 40)
          level = [-1, 0, 0.5, 1, 2, -3, 0.25][Math.floor(random() * 7)] as number
        }
        buffer[i] = level
        remaining--
      } else if (kind === 6) {
        phases[channel] = ((phases[channel] as number) + (pitches[channel] as number) / SAMPLE_RATE) % 1
        buffer[i] = 0.8 * Math.sin(2 * Math.PI * (phases[channel] as number))
      } else if (kind === 7) buffer[i] = random() < 0.02 ? random() * 2 - 1 : 0
      else buffer[i] = random() * 2 - 1
    }
  }

  /** `nonFinite`: put one frame that is not a finite number (NaN, +∞ or −∞ in turn) into every input, at a random frame. */
  next(frames: number, silent: boolean, nonFinite = false): void {
    const random = this.random
    this.inputs.forEach((port, p) =>
      port.forEach((channel, c) => {
        if (silent) channel.fill(0)
        else this.fill(channel, frames, p, c)
      }),
    )
    if (nonFinite) {
      const at = Math.floor(random() * frames)
      const bad = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY][Math.floor(random() * 3)] as number
      for (const port of this.inputs) for (const channel of port) channel[at] = bad
    }
    const voice = this.voice
    voice.frequency = random() < 0.1 ? 0 : 20 + random() * 4000
    voice.velocity = random()
    voice.gate = random() < 0.7
    if (random() < 0.3) voice.trigger++
  }
}

/** The channels of each port as the plan gives them: the declared count, else the node's (two in stereo unless `mono`). */
interface Shape {
  readonly stereo: boolean
  readonly inputs: readonly number[]
  readonly outputs: readonly number[]
  readonly followInputs: readonly boolean[]
  readonly followOutputs: readonly boolean[]
}

const shapeOf = (definition: NodeDefinitionV2, stereo: boolean): Shape => {
  const wide = stereo && (definition.channels ?? 'lift') !== 'mono'
  const follows = (port: NodeDefinitionV2['inputs'][number]) => port.kind === 'audio' && port.channels === undefined
  return {
    stereo,
    inputs: definition.inputs.map((port) => port.channels ?? (wide && follows(port) ? 2 : 1)),
    outputs: definition.outputs.map((port) => port.channels ?? (wide && follows(port) ? 2 : 1)),
    followInputs: definition.inputs.map((port) => wide && follows(port)),
    followOutputs: definition.outputs.map((port) => wide && follows(port)),
  }
}

const curveValue = (spec: ParamSpecV2, block: number, frame: number, frames: number, p: number, swing: number): number =>
  Math.fround(spec.min + (spec.max - spec.min) * (0.5 + swing * Math.sin((block * frames + frame) / (53 + 11 * p))))

/** One node under test (one instance, or one per channel when lifted in stereo), driven as the executor drives a node. */
class Instance {
  readonly nodes: DspNodeV2[]
  readonly outputs: Float32Array[][]
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  private readonly frame: ParamFrame
  private readonly ios: NodeIO[]

  constructor(definition: NodeDefinitionV2, scenario: EffectsScenario, world: World, shape: Shape, sampleRate: number) {
    const params = definition.params
    const lifted = shape.stereo && (definition.channels ?? 'lift') === 'lift'
    const twoChannels = !lifted && [...shape.inputs, ...shape.outputs].some((count) => count === 2) && definition.channels === 'layout'
    const setup: LegacyNodeSetup = {
      sampleRate,
      structural: new Float64Array(params.length),
      channels: twoChannels ? 2 : 1,
      layout: twoChannels ? 'stereo' : 'mono',
      quality: 'normal',
      voiceSalt: 0,
      legacyParams: Object.fromEntries(params.map((spec, p) => [spec.id, scenario.initial[p] as number])),
    }
    const copies = lifted ? [0, 1] : [null]
    this.nodes = copies.map((channel) => definition.create((channel === null ? setup : { ...setup, legacyChannel: channel }) as NodeSetup))
    this.values = Float64Array.from(scenario.initial)
    this.buffers = params.map(() => null)
    this.frame = { values: this.values, buffers: this.buffers, latched: new Uint16Array(params.length) }
    this.outputs = shape.outputs.map((count) => Array.from({ length: count }, () => new Float32Array(MAX_BLOCK_FRAMES)))
    const inputs = world.inputs.map((port, p) => (scenario.wired[p] ? port : null))
    this.ios = copies.map((channel) => ({
      inputs: inputs.map((port, p) => (port && channel !== null && shape.followInputs[p] ? [port[channel] as Float32Array] : port)),
      outputs: this.outputs.map((port, p) => (channel !== null && shape.followOutputs[p] ? [port[channel] as Float32Array] : port)),
    }))
  }

  reset(): void {
    for (const node of this.nodes) node.reset()
  }

  set(p: number, value: number): void {
    this.values[p] = value
    for (const node of this.nodes) if (isAdapted(node)) node.setLegacyParam(p, value)
  }

  run(context: ProcessContextV2): void {
    for (const port of this.outputs) for (const channel of port) channel.fill(NaN)
    for (let c = 0; c < this.nodes.length; c++) (this.nodes[c] as DspNodeV2).process(context, this.ios[c] as NodeIO, this.frame)
  }

  /** After a block under curves: the value is the last finite frame the node got. */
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

/** Bit for bit, or within the tolerance; the same bits always pass (an infinity the two blew up to alike has no difference to measure). */
const same = (x: number, y: number, tolerance: number): boolean =>
  bitsOf(x) === bitsOf(y) || (tolerance > 0 && Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y)))

const firstDifference = (a: Float32Array, b: Float32Array, frames: number, tolerance: number): string | undefined => {
  for (let i = 0; i < frames; i++) if (!same(a[i] as number, b[i] as number, tolerance)) return `frame ${i}: ${a[i]} against ${b[i]}`
  return undefined
}

/** The sets between block `block - 1` and `block`: all at the change, and the curved ones back to the scenario's value after a curve. */
const setsBefore = (scenario: EffectsScenario, block: number, run: RunLength): Array<readonly [number, number]> => {
  const sets: Array<readonly [number, number]> = []
  if (block === run.changeAt) scenario.changed.forEach((value, p) => sets.push([p, value]))
  if (block === run.curveTo) for (const p of scenario.curved) sets.push([p, (block >= run.changeAt ? scenario.changed : scenario.initial)[p] as number])
  return sets
}

const context = (world: World, frames: number, tempo: number, voice: boolean, sampleRate: number): ProcessContextV2 => ({
  frames,
  hop: 1,
  sampleRate,
  tempo,
  samples: SAMPLES,
  ...(voice ? { voice: world.voice } : {}),
})

const valuePorts = (definition: NodeDefinitionV2): boolean[] => definition.inputs.map((port) => port.carries !== 'audio')

/** How the tempo goes in a run: steady, or a new one every block. */
const tempoAt = (varying: boolean, block: number): number => (varying ? (TEMPOS[block % TEMPOS.length] as number) : STEADY_TEMPO)

/**
 * Drives one block of a scenario on the instances: the world's next block (silent in a tail run once the inputs stop), the
 * sets made before it, the curves while they are on, the run, and the held values after it.
 */
const driveBlock = (definition: NodeDefinitionV2, scenario: EffectsScenario, instances: readonly Instance[], world: World, store: readonly Float32Array[], block: number, frames: number, run: RunLength, tempo: number, voice: boolean, sampleRate: number): boolean => {
  world.next(frames, scenario.tail && block >= TAIL_FROM, scenario.nonFinite && block >= NON_FINITE_FROM && (block - NON_FINITE_FROM) % NON_FINITE_EVERY === 0)
  for (const [p, value] of setsBefore(scenario, block, run)) for (const instance of instances) instance.set(p, value)
  const onCurve = scenario.curved.length > 0 && block >= run.curveFrom && block < run.curveTo
  for (let p = 0; p < store.length; p++) {
    const buffer = onCurve && scenario.curved.includes(p) ? (store[p] as Float32Array) : null
    if (buffer) for (let i = 0; i < frames; i++) buffer[i] = curveValue(definition.params[p] as ParamSpecV2, block, i, frames, p, scenario.swing)
    for (const instance of instances) instance.buffers[p] = buffer
  }
  const ctx = context(world, frames, tempo, voice, sampleRate)
  for (const instance of instances) {
    instance.run(ctx)
    instance.hold(frames)
  }
  return onCurve
}

/** Renders every scenario with both definitions and compares every output channel, block by block. */
export interface EffectsOutcome extends Outcome {
  /** The runs with frames skipped because the I0 node's output wasn't finite there (see the header): where it began, how many. */
  readonly divergent: string[]
  /** How many runs fed the node a frame that wasn't finite. */
  readonly nonFiniteInputs: number
}

/**
 * The first difference between two renders of a block at the frames where the reference is finite (bit for bit when
 * `tolerance` is 0), and how many frames were skipped because it wasn't.
 */
const finiteDifference = (a: Float32Array, b: Float32Array, frames: number, tolerance: number): { found: string | undefined; skipped: number } => {
  let skipped = 0
  for (let i = 0; i < frames; i++) {
    const x = a[i] as number
    if (!Number.isFinite(x)) {
      skipped++
      continue
    }
    if (!same(x, b[i] as number, tolerance)) return { found: `frame ${i}: ${x} against ${b[i]}`, skipped }
  }
  return { found: undefined, skipped }
}

/** The first frame (before `frames`) at which a channel of the list isn't a finite number, or `frames`. */
const firstNonFinite = (ports: ReadonlyArray<readonly Float32Array[] | null>, frames: number): number => {
  let first = frames
  for (const port of ports) for (const channel of port ?? []) for (let i = 0; i < first; i++) if (!Number.isFinite(channel[i] as number)) first = i
  return first
}

export const compareEffects = (reference: NodeDefinitionV2, candidate: NodeDefinitionV2, options: EffectsOptions = {}, run: RunLength = RUN): EffectsOutcome => {
  const failures: string[] = []
  let cases = 0
  const divergent: string[] = []
  let nonFiniteInputs = 0
  let curves = 0
  let curvesExact = 0
  const shape = shapeOf(candidate, options.stereo === true)
  const voice = options.voice === true
  const sampleRate = options.sampleRate ?? SAMPLE_RATE
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  for (const scenario of effectsScenariosFor(candidate).filter(options.only ?? (() => true))) {
    const length = scenario.tail ? { ...run, blocks: TAIL_BLOCKS } : run
    // The tempo is held steady in every run, and varied block by block as well in the combinations.
    const runs = scenario.frames.flatMap((frames) => (scenario.frames.length > 1 ? [{ frames, varying: false }, { frames, varying: true }] : [{ frames, varying: false }]))
    for (const { frames, varying } of runs) {
      cases++
      const world = new World(shape.inputs, cases, valuePorts(candidate))
      const a = new Instance(reference, scenario, world, shape, sampleRate)
      const b = new Instance(candidate, scenario, world, shape, sampleRate)
      let exact = true
      let skipped = 0
      let firstSkip = ''
      let badInputs = false
      let failure: string | undefined
      for (let block = 0; block < length.blocks && failure === undefined; block++) {
        const onCurve = driveBlock(candidate, scenario, [a, b], world, store, block, frames, length, tempoAt(varying, block), voice, sampleRate)
        const tolerance = onCurve ? CURVE_TOLERANCE : 0
        const where = `${candidate.type} [${scenario.name}] at ${frames} frames${varying ? ', tempo varying' : ''}, block ${block}`
        if (firstNonFinite(world.inputs.map((port, p) => (scenario.wired[p] ? port : null)), frames) < frames) badInputs = true
        // Every frame the I0 node rendered as a finite number; the others are skipped and counted (see the header).
        for (let port = 0; port < a.outputs.length && failure === undefined; port++) {
          const channels = a.outputs[port] as Float32Array[]
          for (let c = 0; c < channels.length && failure === undefined; c++) {
            const x = channels[c] as Float32Array
            const y = (b.outputs[port] as Float32Array[])[c] as Float32Array
            const { found, skipped: here } = finiteDifference(x, y, frames, tolerance)
            if (here > 0 && skipped === 0) firstSkip = `${where}, output ${port} channel ${c}`
            skipped += here
            if (found !== undefined) failure = `${where}, output ${port} channel ${c}, ${found}`
            else if (onCurve && exact && finiteDifference(x, y, frames, 0).found !== undefined) exact = false
          }
        }
      }
      if (failure !== undefined) failures.push(failure)
      if (badInputs) nonFiniteInputs++
      if (skipped > 0) divergent.push(`${firstSkip}: ${skipped} frames skipped, where the I0 node's output isn't finite`)
      if (scenario.curved.length > 0) {
        curves++
        if (exact) curvesExact++
      }
    }
  }
  return { cases, failures, curves, curvesExact, divergent, nonFiniteInputs }
}

/**
 * After `reset()` a node renders what a node made now renders, bit for bit, both driven alike from there on: one is run for
 * a while first (the combinations, at every tempo) and reset, the other is new.
 */
export const compareEffectsReset = (candidate: NodeDefinitionV2, options: EffectsOptions = {}): Outcome => {
  const failures: string[] = []
  let cases = 0
  const shape = shapeOf(candidate, options.stereo === true)
  const voice = options.voice === true
  const sampleRate = options.sampleRate ?? SAMPLE_RATE
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const length: RunLength = { blocks: 200, changeAt: 100, curveFrom: 20, curveTo: 180 }
  for (const scenario of effectsScenariosFor(candidate)) {
    if (scenario.frames.length < 2 && !scenario.tail) continue
    cases++
    const frames = MAX_BLOCK_FRAMES
    const world = new World(shape.inputs, 900 + cases, valuePorts(candidate))
    const used = new Instance(candidate, scenario, world, shape, sampleRate)
    const plain = { ...scenario, tail: false }
    for (let block = 0; block < 100; block++) driveBlock(candidate, plain, [used], world, store, block, frames, length, tempoAt(true, block), voice, sampleRate)
    used.reset()
    used.values.set(scenario.initial)
    const fresh = new Instance(candidate, scenario, world, shape, sampleRate)
    let failure: string | undefined
    for (let block = 0; block < length.blocks && failure === undefined; block++) {
      driveBlock(candidate, plain, [used, fresh], world, store, block, frames, length, tempoAt(true, block), voice, sampleRate)
      for (let port = 0; port < used.outputs.length && failure === undefined; port++) {
        const channels = used.outputs[port] as Float32Array[]
        for (let c = 0; c < channels.length && failure === undefined; c++) {
          const found = firstDifference(channels[c] as Float32Array, (fresh.outputs[port] as Float32Array[])[c] as Float32Array, frames, 0)
          if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, output ${port} channel ${c}, ${found}`
        }
      }
    }
    if (failure !== undefined) failures.push(failure)
  }
  return { cases, failures, curves: 0, curvesExact: 0 }
}

// ---------------------------------------------------------------------------------------------------------------------
// The bounce as it was: the tail decision before `gapSeconds` (`hasDelay`), for the shipped projects' renders
// ---------------------------------------------------------------------------------------------------------------------

/** The commit before I1 step 5: its bounce rendered the whole tail budget wherever a delay or a ping-pong was. */
export const EFFECTS_BOUNCE_COMMIT = '75af8c8'

const ROOT = resolve(import.meta.dirname, '../..')

/** A commit's `src/core`, extracted once into a scratch directory, as `equivalence.ts` extracts I0's. */
const effectsCoreAt = (hash: string): string => {
  const commit = execFileSync('git', ['rev-parse', '--verify', `${hash}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim()
  const directory = join(tmpdir(), `sfx-lab-i0-${commit.slice(0, 12)}`)
  if (existsSync(join(directory, 'src/core/engine/bounce.ts'))) return directory
  const staging = `${directory}.${process.pid}`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  const archive = execFileSync('git', ['archive', '--format=tar', commit, 'src/core'], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 })
  execFileSync('tar', ['-x', '-C', staging], { input: archive })
  try {
    renameSync(staging, directory)
  } catch {
    rmSync(staging, { recursive: true, force: true })
  }
  return directory
}

/** `renderProject` as a commit had it. Check `commitAvailable` first. */
export const effectsRenderProjectAt = async (hash: string): Promise<(project: Project, samples: readonly SampleData[], options: BounceOptions) => BounceResult> => {
  const module = (await import(/* @vite-ignore */ join(effectsCoreAt(hash), 'src/core/engine/bounce.ts'))) as { renderProject: (project: Project, samples: readonly SampleData[], options: BounceOptions) => BounceResult }
  return module.renderProject
}
