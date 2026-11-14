import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { describeNode } from '../../src/core/patch'
import { type LegacyNodeSetup, type V1Definition, adaptV1 } from './v1-adapter'

/*
 * Equivalence of a node ported to v2 against the node it was (the engine PI's I1, ADR-0005, plan "Equivalence").
 *
 * The reference is the node as I0 had it: `src/core` at the I0 commit is read through git (`git archive`) into a scratch
 * directory and its registry imported, so no copy of the old code lives in the tree. The old v1 definition is wrapped by
 * `adaptV1` (`v1-adapter.ts`, which did what I0's compile and stage loop did), so the reference runs
 * through the same `process(ctx, io, params)` as the candidate and both are driven by one set of inputs, one context and
 * one `ParamFrame` (the same values, the same buffers).
 *
 * The fixture, per node: seeded inputs on every port (noise, zeros, large values, steps, gates), every parameter at a few
 * values across its range (the ends, the default, 0 where the range holds it, two points between, and values past both
 * ends, which a node must hold inside its range), each alone and all together; a change of every value in the middle of
 * the run; the inputs wired none, all and one at a time; then each parameter, and all of them, under a float32-exact
 * per-frame curve for a stretch of the run. Without a curve the outputs must be equal bit for bit; under one, within
 * `CURVE_TOLERANCE` (the plan's decision 2: the per-frame re-run and the buffer path may round differently). Blocks of
 * 128 frames, and 100 and 7 for the combinations, since the engine splits blocks at events.
 *
 * The tempo is held steady in every run (so a setting that changes between blocks is the only reason for a node to work
 * something out again), and varied from block to block as well in the combinations.
 *
 * Mono, one channel per port: channels, the sends and taps boards and latches are in `equivalence-routing.ts`.
 * `CompareOptions` (all absent by default, so a run is as above) adds what the controls, indicators and
 * analysis nodes need: their `readout()` compared after every block, values and scenarios that suit one node's ranges,
 * tones in the inputs (a pitch detector hears nothing in noise) and blocks with NaN and infinite samples.
 */

/** The commit I0 landed in ("I0 lands"): its node files are the reference for I1's ports. */
export const I0_COMMIT = 'be9bfe9'

/** What the plan allows a ported node to differ by under a curve (decision 2), relative to the larger of 1 and the values. */
export const CURVE_TOLERANCE = 1e-6

/**
 * The parameters whose handling under a buffer changed when ADR-0005 rules 3 and 7 were applied to every node, by node
 * type: sampled once per stretch of 16 frames where a derive costs (a coefficient, an `exp`, a `sin`, a hash), converted
 * through the fast `exp2` where a pitch moves per frame, a Send's frames added in one call. Under a curve on one of them the
 * node renders otherwise than the I0 node did, during the curve and after it (its state differs), so the comparisons with
 * I0 leave those runs out (the I2 plan's decision 3: the suites lose the curve cases of the nodes a change reaches). A curve on any other
 * parameter, and every run without a curve, is compared bit for bit as before; the reset checks, which compare a node
 * with itself, keep every run.
 */
export const CHANGED_UNDER_A_CURVE: Readonly<Record<string, readonly string[]>> = {
  filter: ['mode', 'cutoff', 'resonance', 'cvAmount', 'keyTrack', 'gain', 'slope'],
  eq: ['lowFreq', 'lowGain', 'midFreq', 'midGain', 'midQ', 'highFreq', 'highGain'],
  compressor: ['attack', 'release'],
  follower: ['attack', 'release'],
  level: ['time'],
  pan: ['pan'],
  send: ['amount'],
  oscillator: ['detune'],
  comb: ['pitch'],
  sampler: ['root', 'tune'],
  geiger: ['decay'],
  perlin: ['seed', 'voices'],
  // The math settings a rule names `sampled` (a costly derive in its `block`); the others stay per frame, as before.
  smooth: ['time'],
}

/** Whether a run with these parameters (by index) under a curve is left out of the comparison with I0 (`CHANGED_UNDER_A_CURVE`). */
export const curveChanged = (definition: NodeDefinition, curved: readonly number[]): boolean => {
  const changed = CHANGED_UNDER_A_CURVE[definition.type]
  return changed !== undefined && curved.some((p) => changed.includes(definition.params[p]?.id ?? ''))
}

/** Whether some curve on a parameter of the type is still compared with I0: one of its parameters is not in `CHANGED_UNDER_A_CURVE`. */
export const keepsCurves = (definition: NodeDefinition): boolean =>
  definition.params.some((spec) => !(CHANGED_UNDER_A_CURVE[definition.type] ?? []).includes(spec.id))

const ROOT = resolve(import.meta.dirname, '../..')

/**
 * The commit of I1's step 1, which declared `carries` on the v1 ports (the nodes of the math batch were otherwise as at I0):
 * what a port means is checked against it, because I0 predates the declaration.
 */
export const STEP1_COMMIT = 'bdd5fa6'

/** Whether a commit is in this clone (CI checks out one commit deep), so a test can say it was skipped and why. */
export const commitAvailable = (hash: string): boolean => {
  try {
    execFileSync('git', ['cat-file', '-e', `${hash}^{commit}`], { cwd: ROOT, stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

export const i0Available = (): boolean => commitAvailable(I0_COMMIT)

/** A commit's `src/core`, extracted once into a scratch directory (named by the commit, so a new commit gets a new one). */
const directoryAt = (hash: string): string => {
  const commit = execFileSync('git', ['rev-parse', '--verify', `${hash}^{commit}`], { cwd: ROOT, encoding: 'utf8' }).trim()
  const directory = join(tmpdir(), `sfx-lab-i0-${commit.slice(0, 12)}`)
  const registry = join(directory, 'src/core/dsp/registry.ts')
  if (existsSync(registry)) return directory
  // Into a directory of our own and then renamed, so a worker that starts while another extracts never sees half a tree.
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

/**
 * The four outputs the v16 bump renamed to `out` (ADR-0003 rule 3; I2 step 1), by node type, with what I0's code called each.
 * The old nodes are driven by position, so the names matter only where ids are compared: the patcher's shape, the control
 * ports and the ports the adapter hands the compiler. `loadDefinitionsAt` gives the old definitions the new names so those
 * comparisons stay as they were.
 */
const RENAMED_OUTPUTS: Readonly<Record<string, string>> = { midiCC: 'value', geiger: 'click', xyPad: 'x', pitch: 'frequency' }

/** A v1 definition with its renamed output under the new name; any other definition as it is. */
const withNewPortNames = (definition: V1Definition): V1Definition => {
  const old = RENAMED_OUTPUTS[definition.type]
  if (old === undefined) return definition
  const [first, ...rest] = definition.outputs
  if (first?.id !== old) throw new Error(`${definition.type} has no output ${old} to rename: it has ${definition.outputs.map((port) => port.id).join(', ')}`)
  return { ...definition, outputs: [{ ...first, id: 'out' }, ...rest] }
}

/** The v1 definitions a commit had, by type, with the four renamed outputs under their new names. Throws if the commit is not there: check `commitAvailable` first. */
export const loadDefinitionsAt = async (hash: string): Promise<ReadonlyMap<string, V1Definition>> => {
  const registry = join(directoryAt(hash), 'src/core/dsp/registry.ts')
  const module = (await import(/* @vite-ignore */ registry)) as { nodeDefinitions: readonly V1Definition[] }
  return new Map(module.nodeDefinitions.map((definition) => [definition.type, withNewPortNames(definition)]))
}

/** The v1 definitions of the I0 commit, by type. Throws if the commit is not there: check `i0Available()` first. */
export const loadI0Definitions = (): Promise<ReadonlyMap<string, V1Definition>> => loadDefinitionsAt(I0_COMMIT)

/**
 * What a v1 definition said besides its ports, as a v2 definition says it: the declarations that did not exist (the channel
 * policy, tails, gaps, latency, `generator`, `sideEffects`, `bypass`, `fadeMs`, `wake`, `blockMode`) and a parameter's `rate`,
 * `structural`, `smoothMs`, `bindingsOnly` and `latch` left out, ports and the way `create` is called not compared. Equal
 * for a native definition and for the v1 one behind `adaptV1`: the picker, the parameter UI and the file loader read these.
 */
export const v1Metadata = (definition: NodeDefinition) => {
  const { create: _create, inputs: _inputs, outputs: _outputs, channels: _channels, latencySamples: _latency, tailSeconds: _tail, gapSeconds: _gap, generator: _generator, sideEffects: _sideEffects, bypass: _bypass, fadeMs: _fadeMs, wake: _wake, blockMode: _blockMode, params, ...rest } = definition
  return {
    ...rest,
    params: params.map((param) => {
      const { rate: _rate, structural: _structural, smoothMs: _smoothMs, bindingsOnly: _bindingsOnly, latch: _latch, ...v1 } = param
      return v1
    }),
  }
}

/**
 * The patcher's ports for a v1 definition, plain or lifted to stereo, as `stereoPorts` worked them out at I0: each port's
 * kind (`signal` when absent), and whether `PatchNode.stereo` applies. The shape `describeNode` derives from the v2 definition
 * must say the same (`patcherShape`).
 */
export const v1PatcherShape = (definition: V1Definition, stereo: boolean) => {
  const lifted = stereo && definition.stereoCapable === true
  const kind = (port: V1Definition['inputs'][number]) => (lifted && port.control !== true && (port.kind ?? 'signal') === 'signal' ? 'stereo' : (port.kind ?? 'signal'))
  return {
    toggle: definition.stereoCapable === true,
    inputs: definition.inputs.map((port) => [port.id, kind(port)]),
    outputs: definition.outputs.map((port) => [port.id, kind(port)]),
  }
}

/** The same from the shape of a type in the patcher (`describeNode`), without the parameter sockets (which are all `control`). */
export const patcherShape = (type: string, stereo: boolean) => {
  const shape = describeNode({ id: 'n', type, x: 0, y: 0, params: {}, ...(stereo ? { stereo: true } : {}) })
  if (!shape) throw new Error(`No shape for ${type}`)
  const ports = (list: readonly { id: string; kind?: string; param?: string }[]) => list.filter((port) => port.param === undefined).map((port) => [port.id, port.kind ?? 'signal'])
  return { toggle: shape.hasStereoToggle === true, inputs: ports(shape.inputs), outputs: ports(shape.outputs) }
}

/** The definition I0 had, as the v2 contract sees it: the old node behind the adapter. */
export const referenceOf = (i0: ReadonlyMap<string, V1Definition>, type: string): NodeDefinition => {
  const definition = i0.get(type)
  if (!definition) throw new Error(`The I0 commit has no node type ${type}`)
  return adaptV1(definition)
}

// ---------------------------------------------------------------------------------------------------------------------
// The fixture
// ---------------------------------------------------------------------------------------------------------------------

const SAMPLE_RATE = 48000
const SAMPLES = { get: () => undefined, loopOf: () => undefined }
/** The tempo of a run that holds it steady: a setting that changes between blocks is then the only reason to work anything out again. */
const STEADY_TEMPO = 120
/** The tempo of each block, in turn, in a run that varies it, so what follows the tempo is re-worked out too. */
const TEMPOS = [120, 90, 133.3, 60, 240, 77]

export interface Scenario {
  readonly name: string
  /** Which input ports are wired (to a seeded signal); the others are null. */
  readonly wired: readonly boolean[]
  /** The value of each parameter in the first half of the run. */
  readonly initial: readonly number[]
  /** And from the middle on. */
  readonly changed: readonly number[]
  /** The parameters under a per-frame curve between `curveFrom` and `curveTo` (blocks); none for a plain run. */
  readonly curved: readonly number[]
  /** The block sizes to run this scenario at. */
  readonly frames: readonly number[]
}

export interface RunLength {
  readonly blocks: number
  readonly changeAt: number
  readonly curveFrom: number
  readonly curveTo: number
}

/** 200 blocks, the change at the 100th, a curve from the 20th to the 180th. */
export const RUN: RunLength = { blocks: 200, changeAt: 100, curveFrom: 20, curveTo: 180 }

/** What a run adds to the fixture beyond the common one; none of it is on unless asked for. */
export interface CompareOptions {
  /** Compare the nodes' `readout()` after every block, and that both have one or neither does (an indicator's). */
  readonly readout?: boolean
  /** Values to try for a parameter (by id) besides `valuesOf`'s: the ranges and steps a node's own settings make interesting. */
  readonly values?: Readonly<Record<string, readonly number[]>>
  /** Whole scenarios to run besides the generated ones. */
  readonly scenarios?: readonly Scenario[]
  /** Feed the ports sustained sine tones among the other signals. */
  readonly tone?: boolean
  /** Feed the ports blocks with some NaN and infinite samples among the other signals. */
  readonly nonFinite?: boolean
  /** Let the curves swing past both ends of a parameter's range (a wire or a route can drive a parameter past it): the node must hold them inside. */
  readonly overshoot?: boolean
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

/** The values a parameter is tried at: the ends, the default, 0, two points between; every option of an enum. */
export const valuesOf = (spec: ParamSpec): number[] => {
  if (spec.options) return Array.from({ length: spec.options.length }, (_, index) => spec.min + index)
  const span = spec.max - spec.min
  const picks = [spec.min, spec.default, spec.max, spec.min + span * 0.3, spec.min + span * 0.7]
  if (spec.min < 0 && spec.max > 0) picks.push(0)
  return [...new Set(picks)]
}

/** Past both ends, where a node must hold the value inside the range (`Params.set` did in v1). */
const beyond = (spec: ParamSpec, side: 'above' | 'below'): number => {
  const span = Math.max(1, spec.max - spec.min)
  return side === 'above' ? spec.max + span + 1 : spec.min - span - 1
}

const wirings = (inputs: number): boolean[][] => {
  const none = Array.from({ length: inputs }, () => false)
  if (inputs === 0) return [none]
  const all = Array.from({ length: inputs }, () => true)
  const alone = inputs > 1 && inputs <= 4 ? none.map((_, port) => none.map((__, other) => other === port)) : []
  return [none, all, ...alone]
}

const BLOCK_SIZES = [MAX_BLOCK_FRAMES, 100, 7]

/** Every scenario of the fixture for a node (see the header). */
export const scenariosFor = (definition: NodeDefinition, extra: CompareOptions = {}): Scenario[] => {
  const specs = definition.params
  const defaults = specs.map((spec) => spec.default)
  const lists = specs.map((spec) => [...new Set([...valuesOf(spec), ...(extra.values?.[spec.id] ?? [])])])
  const ports = definition.inputs.length
  const options = wirings(ports)
  const alone = options.slice(2)
  const base = options.slice(0, 2)
  const scenarios: Scenario[] = []
  const add = (name: string, wired: readonly boolean[], initial: readonly number[], changed: readonly number[], curved: readonly number[], frames: readonly number[]) =>
    scenarios.push({ name, wired, initial, changed, curved, frames })
  const label = (wired: readonly boolean[]) => `wired ${wired.map((on) => (on ? '1' : '0')).join('') || '-'}`

  for (const wired of base) add(`defaults, ${label(wired)}`, wired, defaults, defaults, [], [MAX_BLOCK_FRAMES])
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
  // All together: the k-th value of each, then the (k+1)-th.
  const sets = Math.max(1, ...lists.map((list) => list.length))
  for (let k = 0; k < sets; k++) {
    const initial = lists.map((list) => list[k % list.length] as number)
    const changed = lists.map((list) => list[(k + 1) % list.length] as number)
    for (const wired of [...base, ...alone]) add(`set ${k}, ${label(wired)}`, wired, initial, changed, [], BLOCK_SIZES)
  }
  // Past the ends: held inside the range, above then below and the other way round.
  for (const wired of base) {
    const above = specs.map((spec) => beyond(spec, 'above'))
    const below = specs.map((spec) => beyond(spec, 'below'))
    add(`past the ends, ${label(wired)}`, wired, above, below, [], [MAX_BLOCK_FRAMES])
    add(`past the ends reversed, ${label(wired)}`, wired, below, above, [], [MAX_BLOCK_FRAMES])
  }
  // Under a curve: each parameter alone, then all of them, with the other values at the middle set.
  const middle = lists.map((list) => list[Math.floor(list.length / 2)] as number)
  specs.forEach((spec, p) => {
    for (const wired of base) add(`curve on ${spec.id}, ${label(wired)}`, wired, middle, middle.map((v, q) => (q === p ? (lists[q] as number[])[0] as number : v)), [p], [MAX_BLOCK_FRAMES])
  })
  if (specs.length > 1) {
    for (const wired of [...base, ...alone]) add(`curve on every parameter, ${label(wired)}`, wired, middle, defaults, specs.map((_, p) => p), BLOCK_SIZES)
  }
  scenarios.push(...(extra.scenarios ?? []))
  return scenarios
}

/** What a port is fed with, a block at a time: the same seeded signal for the reference and the candidate. */
class Signals {
  readonly buffers: Float32Array[]
  private random = mulberry32(1)
  /** Per port, for the tone: the phase it is at, its frequency, and whether the last block was a tone. */
  private readonly phase: number[]
  private readonly pitch: number[]
  private readonly toned: boolean[]

  constructor(
    private readonly carries: readonly string[],
    private readonly options: CompareOptions = {},
  ) {
    this.buffers = carries.map(() => new Float32Array(MAX_BLOCK_FRAMES))
    this.phase = carries.map(() => 0)
    this.pitch = carries.map(() => 0)
    this.toned = carries.map(() => false)
  }

  reseed(seed: number): void {
    this.random = mulberry32(seed)
  }

  /** Fills every buffer with the next block. Each port picks, per block, a kind of signal from those that suit what it carries. */
  next(frames: number): void {
    const random = this.random
    this.buffers.forEach((buffer, port) => {
      const gate = this.carries[port] === 'gate' || this.carries[port] === 'trigger'
      const { tone, nonFinite } = this.options
      const kinds = gate ? [4, 4, 4, 3, 0, 1] : [0, 1, 2, 3, 5, 6, 3, ...(nonFinite ? [8] : [])]
      let kind = kinds[Math.floor(random() * kinds.length)] as number
      // A tone lasts: most blocks continue the one before, so a detector has a stretch of it to hear.
      if (tone && !gate && (this.toned[port] ? random() < 0.92 : random() < 0.5)) kind = 7
      if (kind === 7 && !this.toned[port]) this.pitch[port] = 50 + random() * 1500
      this.toned[port] = kind === 7
      let remaining = 0
      let level = 0
      for (let i = 0; i < frames; i++) {
        if (kind === 7) {
          this.phase[port] = ((this.phase[port] as number) + (this.pitch[port] as number) / SAMPLE_RATE) % 1
          buffer[i] = 0.8 * Math.sin(2 * Math.PI * (this.phase[port] as number))
        } else if (kind === 8) {
          const roll = random()
          buffer[i] = roll < 0.03 ? NaN : roll < 0.05 ? Infinity : roll < 0.07 ? -Infinity : random() * 2 - 1
        } else if (kind === 0) buffer[i] = random() * 2 - 1
        else if (kind === 1) buffer[i] = 0
        else if (kind === 2) buffer[i] = (random() * 2 - 1) * 1000
        else if (kind === 5) buffer[i] = (random() * 2 - 1) * 100000
        else if (kind === 6) buffer[i] = i / frames
        else {
          if (remaining === 0) {
            remaining = 1 + Math.floor(random() * (kind === 4 ? 60 : 40))
            // A gate sits at 0 or 1, sometimes just either side of the 0.5 that every trigger looks for.
            level = kind === 4 ? ([0, 1, 0, 1, 0.45, 0.55][Math.floor(random() * 6)] as number) : ([-1, 0, 0.5, 1, 2, 440, -60, 0.25][Math.floor(random() * 8)] as number)
          }
          buffer[i] = level
          remaining--
        }
      }
    })
  }
}

/** A curve value that float32 holds exactly, so the buffer is the number a double-valued reference sets (decision 2). */
const curveValue = (spec: ParamSpec, block: number, frame: number, frames: number, p: number, swing = 0.4): number =>
  Math.fround(spec.min + (spec.max - spec.min) * (0.5 + swing * Math.sin((block * frames + frame) / (53 + 11 * p))))

/** One node under test, with the objects it is handed. */
class Instance {
  readonly node: DspNode
  readonly outputs: Float32Array[]
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  private readonly frame: ParamFrame
  private readonly io: NodeIO

  constructor(
    definition: NodeDefinition,
    scenario: Scenario,
    signals: Signals,
  ) {
    const params = definition.params
    const setup: LegacyNodeSetup = {
      sampleRate: SAMPLE_RATE,
      structural: new Float64Array(params.length),
      channels: 1,
      layout: 'mono',
      quality: 'normal',
      voiceSalt: 0,
      // The reference starts as the compiler started a v1 node: every stored parameter set. A v2 node ignores it.
      legacyParams: Object.fromEntries(params.map((spec, p) => [spec.id, scenario.initial[p] as number])),
    }
    this.node = definition.create(setup as NodeSetup)
    this.values = Float64Array.from(scenario.initial)
    this.buffers = params.map(() => null)
    this.frame = { values: this.values, buffers: this.buffers, latched: new Uint16Array(params.length) }
    this.outputs = definition.outputs.map(() => new Float32Array(MAX_BLOCK_FRAMES))
    this.io = {
      inputs: definition.inputs.map((_, port) => (scenario.wired[port] ? [signals.buffers[port] as Float32Array] : null)),
      outputs: this.outputs.map((buffer) => [buffer]),
    }
  }

  run(context: ProcessContext): void {
    for (const output of this.outputs) output.fill(NaN)
    this.node.process(context, this.io, this.frame)
  }
}

const context = (frames: number, block: number, varyingTempo: boolean): ProcessContext => ({
  frames,
  hop: 1,
  sampleRate: SAMPLE_RATE,
  tempo: varyingTempo ? (TEMPOS[block % TEMPOS.length] as number) : STEADY_TEMPO,
  samples: SAMPLES,
})

/** Sets the block's parameters on an instance: the values of the run's half and the curve buffers while one is on. */
const drive = (instance: Instance, scenario: Scenario, curves: ReadonlyArray<Float32Array | null>, block: number, run: RunLength): void => {
  instance.values.set(block >= run.changeAt ? scenario.changed : scenario.initial)
  const curved = block >= run.curveFrom && block < run.curveTo
  for (let p = 0; p < curves.length; p++) instance.buffers[p] = curved ? (curves[p] ?? null) : null
}

/** The curve buffers of a block: one per curved parameter, null for the others. */
const curvesOf = (definition: NodeDefinition, scenario: Scenario, block: number, frames: number, into: Array<Float32Array | null>, store: Float32Array[], swing?: number): void => {
  for (let p = 0; p < into.length; p++) {
    if (!scenario.curved.includes(p)) {
      into[p] = null
      continue
    }
    const buffer = store[p] as Float32Array
    const spec = definition.params[p] as ParamSpec
    for (let i = 0; i < frames; i++) buffer[i] = curveValue(spec, block, i, frames, p, swing)
    into[p] = buffer
  }
}

const bitsOf = (value: number): number => {
  const view = new Float32Array(1)
  view[0] = value
  return new Uint32Array(view.buffer)[0] as number
}

/** The first difference between two renders of a block, or undefined: bit for bit when `tolerance` is 0. */
const firstDifference = (a: Float32Array, b: Float32Array, frames: number, tolerance: number): string | undefined => {
  for (let i = 0; i < frames; i++) {
    const x = a[i] as number
    const y = b[i] as number
    const same = tolerance === 0 ? bitsOf(x) === bitsOf(y) : Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y))
    if (!same) return `frame ${i}: ${x} against ${y}`
  }
  return undefined
}

/** How the readouts of two nodes differ right now (bit for bit), or undefined: a `readout` one has and the other lacks counts. */
const readoutDifference = (reference: DspNode, candidate: DspNode): string | undefined => {
  if ((reference.readout === undefined) !== (candidate.readout === undefined)) return `readout() is ${reference.readout ? 'there' : 'missing'} in the reference and ${candidate.readout ? 'there' : 'missing'} in the candidate`
  if (!reference.readout || !candidate.readout) return undefined
  const x = reference.readout()
  const y = candidate.readout()
  return Object.is(x, y) ? undefined : `readout() ${x} against ${y}`
}

export interface Outcome {
  /** How many (scenario, block size) runs were compared. */
  readonly cases: number
  /** One line per run that differed, with where. */
  readonly failures: string[]
  /** How many of the runs under a curve were equal bit for bit although the tolerance allowed less. */
  readonly curvesExact: number
  readonly curves: number
  /** How many runs under a curve were left out, the curve being on a parameter I2's step 3 changed (`CHANGED_UNDER_A_CURVE`). */
  readonly curvesLeftOut: number
}

/**
 * Renders every scenario of the fixture with both definitions and compares block by block. `candidate` is the ported
 * definition, `reference` the I0 node behind the adapter.
 */
export const compare = (reference: NodeDefinition, candidate: NodeDefinition, run: RunLength = RUN, options: CompareOptions = {}): Outcome => {
  const failures: string[] = []
  let cases = 0
  let curves = 0
  let curvesExact = 0
  let curvesLeftOut = 0
  // Every run's signals are seeded by its place in the fixture, a run left out included, so the others keep theirs.
  let seed = 0
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const buffers: Array<Float32Array | null> = candidate.params.map(() => null)
  for (const scenario of scenariosFor(candidate, options)) {
    // The tempo is held steady in every run, and varied block by block as well in the combinations.
    const runs = (scenario.frames.length === 0 ? [MAX_BLOCK_FRAMES] : scenario.frames).flatMap((frames) =>
      scenario.frames.length > 1 ? [{ frames, varying: false }, { frames, varying: true }] : [{ frames, varying: false }],
    )
    const leftOut = curveChanged(candidate, scenario.curved)
    for (const { frames, varying } of runs) {
      seed++
      if (leftOut) {
        curvesLeftOut++
        continue
      }
      cases++
      const signals = new Signals(candidate.inputs.map((port) => port.carries), options)
      signals.reseed(seed)
      const a = new Instance(reference, scenario, signals)
      const b = new Instance(candidate, scenario, signals)
      const curved = scenario.curved.length > 0
      let exact = true
      let failure: string | undefined
      for (let block = 0; block < run.blocks && failure === undefined; block++) {
        signals.next(frames)
        curvesOf(candidate, scenario, block, frames, buffers, store, options.overshoot ? 1.2 : undefined)
        drive(a, scenario, buffers, block, run)
        drive(b, scenario, buffers, block, run)
        const ctx = context(frames, block, varying)
        a.run(ctx)
        b.run(ctx)
        const onCurve = curved && block >= run.curveFrom && block < run.curveTo
        for (let port = 0; port < a.outputs.length && failure === undefined; port++) {
          const out = a.outputs[port] as Float32Array
          const other = b.outputs[port] as Float32Array
          // Without a curve the rule is bit for bit, with one the plan's tolerance.
          const found = firstDifference(out, other, frames, onCurve ? CURVE_TOLERANCE : 0)
          if (found !== undefined) failure = `${candidate.type} [${scenario.name}] at ${frames} frames${varying ? ', tempo varying' : ''}, block ${block}, output ${port}, ${found}`
          else if (onCurve && exact && firstDifference(out, other, frames, 0) !== undefined) exact = false
        }
        // An indicator's latest value is what the screen shows: exactly what it was, after every block.
        if (options.readout && failure === undefined) {
          const found = readoutDifference(a.node, b.node)
          if (found !== undefined) failure = `${candidate.type} [${scenario.name}] at ${frames} frames${varying ? ', tempo varying' : ''}, block ${block}, ${found}`
        }
      }
      if (failure !== undefined) failures.push(failure)
      if (curved) {
        curves++
        if (exact) curvesExact++
      }
    }
  }
  return { cases, failures, curves, curvesExact, curvesLeftOut }
}

/**
 * After `reset()` a node gives what a node made now gives, bit for bit: one instance is run for a while under the
 * scenario, reset, and then run beside a fresh one on the same new signals.
 */
export const compareReset = (candidate: NodeDefinition, run: RunLength = RUN, options: CompareOptions = {}): Outcome => {
  const failures: string[] = []
  let cases = 0
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const buffers: Array<Float32Array | null> = candidate.params.map(() => null)
  const length = { ...run, blocks: 40, changeAt: 20, curveFrom: 5, curveTo: 35 }
  for (const scenario of scenariosFor(candidate, options)) {
    // The combinations (every block size) are the ones with all parameters set, or all under a curve.
    if (scenario.frames.length < 2) continue
    cases++
    const frames = MAX_BLOCK_FRAMES
    const signals = new Signals(candidate.inputs.map((port) => port.carries), options)
    const used = new Instance(candidate, scenario, signals)
    signals.reseed(900 + cases)
    for (let block = 0; block < 60; block++) {
      signals.next(frames)
      curvesOf(candidate, scenario, block, frames, buffers, store, options.overshoot ? 1.2 : undefined)
      drive(used, scenario, buffers, block, { ...length, blocks: 60 })
      used.run(context(frames, block, true))
    }
    used.node.reset()
    const fresh = new Instance(candidate, scenario, signals)
    signals.reseed(77 + cases)
    let failure: string | undefined
    for (let block = 0; block < length.blocks && failure === undefined; block++) {
      signals.next(frames)
      curvesOf(candidate, scenario, block, frames, buffers, store, options.overshoot ? 1.2 : undefined)
      drive(used, scenario, buffers, block, length)
      drive(fresh, scenario, buffers, block, length)
      used.run(context(frames, block, true))
      fresh.run(context(frames, block, true))
      for (let port = 0; port < used.outputs.length && failure === undefined; port++) {
        const found = firstDifference(used.outputs[port] as Float32Array, fresh.outputs[port] as Float32Array, frames, 0)
        if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, output ${port}, ${found}`
      }
      if (options.readout && failure === undefined) {
        const found = readoutDifference(used.node, fresh.node)
        if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, ${found}`
      }
    }
    if (failure !== undefined) failures.push(failure)
  }
  return { cases, failures, curves: 0, curvesExact: 0, curvesLeftOut: 0 }
}
