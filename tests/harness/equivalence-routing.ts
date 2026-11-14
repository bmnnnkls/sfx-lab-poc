import type { Channels, DspNode, NodeDefinition, NodeIO, NodeSetup, ParamFrame, ParamSpec, ProcessContext, SendSink, SignalTaps, TrackExpression, VoiceState } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { initialLatchEvents, latchEvents } from '../../src/core/dsp/latch'
import { type LegacyNodeSetup, isAdapted } from './v1-adapter'
import { CURVE_TOLERANCE, type Outcome, RUN, type RunLength, curveChanged, valuesOf } from './equivalence'

/*
 * Equivalence for the nodes of the engine PI's I1 step 4 that `equivalence.ts` cannot drive: the ends and routing nodes,
 * the Note and MIDI CC sources, and the Switch with its latch. Same rule (the I0 node behind the adapter against the v2
 * node, one set of inputs, bit for bit, within `CURVE_TOLERANCE` under a float32-exact curve), more of the world:
 *
 * - Ports of two channels (fixed stereo ones), fed and read channel by channel.
 * - The context: the graph's input (mono, stereo or none, changing from block to block), a voice (frequency, gate,
 *   velocity, pressure, bend, a trigger that counts new notes), the track's expression (the CCs), the sends board (every
 *   `add` recorded, with its buffer's frames, amount and offset, and compared) and the taps (tracks with stereo, other
 *   stereo and mono sound, and none), each with or without boards.
 * - `setTrack` at creation and again at the change, to another track or none.
 * - Parameters set as the executor sets them (`setStageParam`): a value changes only by a set from outside (at the start,
 *   at the change, and back after a curve), the adapted reference gets each set at once (`setLegacyParam`), the v2 node
 *   counts it in `ParamFrame.latched` for a latched parameter (`dsp/latch.ts`) and sees the count for one block; after a
 *   curve the value is the curve's last finite frame. A latched parameter is also pressed and released on a schedule.
 *
 * Several parameters set between the same two blocks (the stored ones at creation, all of them at the change) are set in
 * the order of the definition, where v1 and v2 agree: the Switch's `on` before its `pulse`, so a press is timed by the
 * pulse held before (v1 read it at the moment of the press, the v2 node takes the one held at the end of the block
 * before). A pulse set before the press in the same gap is the one divergence, tested natively in `latch.test.ts`; that
 * includes a patch that stores `pulse` before `on`, since I0's compiler set the stored parameters in the order the patch
 * stores them (`Object.entries`) and creation counts as one gap. Patches made by the app store them in the definition's
 * order. A curve on a latched parameter latches nothing (ADR-0005), where v1 pulsed on each rise inside the
 * curve: a caller skips the runs where that shows (`RoutingOptions.skip`).
 */

const SAMPLE_RATE = 48000
const TEMPO = 120
const SAMPLES = { get: () => undefined, loopOf: () => undefined }

/** Presses and releases of a latched parameter: at these blocks, these sets one after the other, between two blocks. */
const LATCH_SCHEDULE: ReadonlyArray<readonly [number, readonly number[]]> = [
  [30, [1, 0]],
  [45, [1]],
  [60, [0]],
  [70, [0.4, 0.6]],
  [85, [0.6, 0.7, 0]],
  [95, [1, 0, 1, 0]],
  [120, [7, -2]],
  [140, [0.5]],
  [150, [0.49999, 0.2]],
  [160, [1]],
  [175, [0]],
  [190, [1, 0]],
]

/** The tracks the taps know: two with stereo sound, one with a mono buffer (which Track audio treats as nothing). */
const TRACKS = ['a', 'b', 'm'] as const

export interface RoutingScenario {
  readonly name: string
  readonly wired: readonly boolean[]
  readonly initial: readonly number[]
  readonly changed: readonly number[]
  readonly curved: readonly number[]
  readonly frames: readonly number[]
  /** The track given with `setTrack` at creation, and at the change (a `usesTrack` node only). */
  readonly track: readonly [string | null, string | null]
  /** Whether the context has the sends and taps boards. */
  readonly boards: boolean
}

export interface RoutingOptions {
  /** A reason to leave a run out of the comparison (a divergence the ADR intends), or undefined to compare it. */
  readonly skip?: (scenario: RoutingScenario) => string | undefined
  /**
   * The node runs in stereo (`PatchNode.stereo`): a port that declares no channels has two, as the plan gives them. A v2
   * `layout` node gets both channels in one instance; a reference that is lifted runs one copy per channel, each handed its
   * own channel and told which (`legacyChannel`), as the compiler ran it.
   */
  readonly stereo?: boolean
}

export interface RoutingOutcome extends Outcome {
  /** The runs left out, with the reason. */
  readonly skipped: string[]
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

const beyond = (spec: ParamSpec, side: 'above' | 'below'): number => {
  const span = Math.max(1, spec.max - spec.min)
  return side === 'above' ? spec.max + span + 1 : spec.min - span - 1
}

const BLOCK_SIZES = [MAX_BLOCK_FRAMES, 100, 7]

/** Every scenario for a node: as `equivalence.ts` builds them, with the tracks and the boards varied too. */
export const routingScenariosFor = (definition: NodeDefinition): RoutingScenario[] => {
  const specs = definition.params
  const defaults = specs.map((spec) => spec.default)
  // And a small value inside the range, off any round number: a switch's pulse of 738.85 frames, which rounding decides.
  const lists = specs.map((spec) => (spec.options ? valuesOf(spec) : [...valuesOf(spec), spec.min + (spec.max - spec.min) * 0.0072]))
  const none = definition.inputs.map(() => false)
  const all = definition.inputs.map(() => true)
  const base = definition.inputs.length === 0 ? [none] : [none, all]
  const tracked = definition.usesTrack !== undefined
  const track: readonly [string | null, string | null] = tracked ? ['a', 'b'] : [null, null]
  const scenarios: RoutingScenario[] = []
  const add = (name: string, wired: readonly boolean[], initial: readonly number[], changed: readonly number[], curved: readonly number[], frames: readonly number[], extra: Partial<RoutingScenario> = {}) =>
    scenarios.push({ name, wired, initial, changed, curved, frames, track, boards: true, ...extra })
  const label = (wired: readonly boolean[]) => `wired ${wired.map((on) => (on ? '1' : '0')).join('') || '-'}`

  for (const wired of base) {
    add(`defaults, ${label(wired)}`, wired, defaults, defaults, [], BLOCK_SIZES)
    add(`defaults without boards, ${label(wired)}`, wired, defaults, defaults, [], [MAX_BLOCK_FRAMES], { boards: false })
    if (tracked) {
      for (const pair of [[null, 'a'], ['a', null], ['m', 'a'], ['b', 'b']] as const) {
        add(`defaults, track ${pair[0]} then ${pair[1]}, ${label(wired)}`, wired, defaults, defaults, [], [MAX_BLOCK_FRAMES], { track: pair })
      }
    }
  }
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
    for (const wired of base) add(`set ${k}, ${label(wired)}`, wired, initial, changed, [], BLOCK_SIZES)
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
    }
  })
  if (specs.length > 1) {
    const unlatched = specs.flatMap((spec, p) => (spec.latch === undefined ? [p] : []))
    for (const wired of base) {
      add(`curve on every parameter, ${label(wired)}`, wired, middle, defaults, specs.map((_, p) => p), BLOCK_SIZES)
      if (unlatched.length < specs.length) {
        for (let k = 0; k < sets; k++) {
          const initial = lists.map((list) => list[k % list.length] as number)
          add(`curve on every parameter but the latched, set ${k}, ${label(wired)}`, wired, initial, defaults, unlatched, BLOCK_SIZES)
        }
      }
    }
  }
  return scenarios
}

/** I0's single-buffer stereo, which the world fills its stereo buffers as (so the draws are what they were). */
const STEREO_FRAMES = 2 * MAX_BLOCK_FRAMES
const halves = (buffer: Float32Array): Channels => [buffer.subarray(0, MAX_BLOCK_FRAMES), buffer.subarray(MAX_BLOCK_FRAMES)]

/** The world of one block, the same for the reference and the candidate: inputs, the graph's input, the voice, the expression, the taps. */
class World {
  readonly inputs: Float32Array[][]
  readonly monoInput = new Float32Array(MAX_BLOCK_FRAMES)
  /** Two blocks, filled as one (the same draws as when the boundary was one array), handed on as two channels. */
  readonly stereoInput = new Float32Array(STEREO_FRAMES)
  private readonly monoChannels: Channels = [this.monoInput]
  private readonly stereoChannels: Channels = halves(this.stereoInput)
  readonly voice: VoiceState = { frequency: 440, velocity: 0, gate: false, trigger: 0, pressure: 0, bend: 0 }
  readonly expression: TrackExpression = { bend: 0, bendRange: 2, pressure: 0, cc: new Float32Array(120) }
  private readonly tapBuffers = new Map<string, Float32Array[]>(
    TRACKS.map((id) => [id, [0, 1].map(() => new Float32Array(id === 'm' ? MAX_BLOCK_FRAMES : STEREO_FRAMES))]),
  )
  /** Each tap as the boards hand it: two channels, or one for the mono track `m` (which a Track audio node reads as none). */
  private readonly tapChannels = new Map<string, Channels[]>([...this.tapBuffers].map(([id, buffers]) => [id, buffers.map((buffer) => (buffer.length === STEREO_FRAMES ? halves(buffer) : [buffer]))]))
  readonly taps: SignalTaps = { read: (trackId, tap) => this.tapChannels.get(trackId)?.[tap] }
  input: Channels | undefined
  private readonly random: () => number

  constructor(channels: readonly number[], seed: number) {
    this.random = mulberry32(seed)
    this.inputs = channels.map((count) => Array.from({ length: count }, () => new Float32Array(MAX_BLOCK_FRAMES)))
  }

  private fill(buffer: Float32Array, length: number): void {
    const random = this.random
    const kind = Math.floor(random() * 5)
    for (let i = 0; i < length; i++) {
      buffer[i] = kind === 0 ? 0 : kind === 1 ? (random() * 2 - 1) * 1000 : kind === 2 ? i / length : random() * 2 - 1
    }
  }

  next(block: number, frames: number): void {
    const random = this.random
    for (const port of this.inputs) for (const channel of port) this.fill(channel, frames)
    const kind = block % 3
    if (kind === 0) {
      this.fill(this.monoInput, MAX_BLOCK_FRAMES)
      this.input = this.monoChannels
    } else if (kind === 1) {
      this.fill(this.stereoInput, STEREO_FRAMES)
      this.input = this.stereoChannels
    } else this.input = undefined
    const voice = this.voice
    voice.frequency = 20 + random() * 4000
    voice.velocity = random()
    voice.gate = random() < 0.7
    if (random() < 0.3) voice.trigger++
    voice.pressure = random() < 0.2 ? undefined : random()
    voice.bend = random() < 0.2 ? undefined : random() * 2 - 1
    const cc = this.expression.cc
    for (let i = 0; i < cc.length; i++) cc[i] = random()
    for (const [id, buffers] of this.tapBuffers) for (const buffer of buffers) this.fill(buffer, id === 'm' ? MAX_BLOCK_FRAMES : STEREO_FRAMES)
  }
}

/** A sends board that records every `add`: the track, the amount, the frames, the offset, and the buffer's frames read. */
class RecordingSends implements SendSink {
  readonly log: Array<number | string> = []

  add(trackId: string, source: Channels, amount: number, frames: number, offset?: number): void {
    const left = source[0] as Float32Array, right = source[source.length - 1] as Float32Array
    this.log.push(trackId, amount, frames, offset ?? -1, source.length)
    for (let i = 0; i < frames; i++) this.log.push(left[i] as number, right[i] as number)
  }
}

const curveValue = (spec: ParamSpec, block: number, frame: number, frames: number, p: number): number =>
  Math.fround(spec.min + (spec.max - spec.min) * (0.5 + 0.4 * Math.sin((block * frames + frame) / (53 + 11 * p))))

/** One node under test, driven as the executor drives a node. */
class Instance {
  /** One node, or one copy per channel for a lifted reference in stereo. */
  readonly nodes: DspNode[]
  readonly outputs: Float32Array[][]
  readonly values: Float64Array
  readonly buffers: Array<Float32Array | null>
  readonly latched: Uint16Array
  readonly sends = new RecordingSends()
  private readonly frame: ParamFrame
  private readonly ios: NodeIO[]
  private readonly params: readonly ParamSpec[]

  /** `order`: the order in which the stored parameters are set at creation (see the header). */
  /** `shape`: the channels of each port, and which of them a lifted copy takes one of (see `shapeOf`). */
  constructor(definition: NodeDefinition, scenario: RoutingScenario, world: World, shape: Shape, creationLatch: boolean, order: readonly number[]) {
    const params = definition.params
    this.params = params
    const outputChannels = shape.outputs
    const lifted = shape.stereo && definition.channels === 'lift'
    const setup: LegacyNodeSetup = {
      sampleRate: SAMPLE_RATE,
      structural: new Float64Array(params.length),
      // As the plan sets a node up: two channels and `stereo` for a node with a two-channel port, unless lifted.
      channels: !lifted && [...outputChannels, ...shape.inputs].some((count) => count === 2) ? 2 : 1,
      layout: !lifted && [...outputChannels, ...shape.inputs].some((count) => count === 2) ? 'stereo' : 'mono',
      quality: 'normal',
      voiceSalt: 0,
      legacyParams: Object.fromEntries(order.map((p) => [params[p]?.id as string, scenario.initial[p] as number])),
    }
    const copies = lifted ? [0, 1] : [null]
    this.nodes = copies.map((channel) => definition.create((channel === null ? setup : { ...setup, legacyChannel: channel }) as NodeSetup))
    if (definition.usesTrack !== undefined) this.setTrack(scenario.track[0])
    this.values = Float64Array.from(scenario.initial)
    this.buffers = params.map(() => null)
    // What the plan starts a v2 node with: a stored latched value counts as one set (`PlanNode.latched`).
    this.latched = Uint16Array.from(params, (spec, p) => (creationLatch ? initialLatchEvents(spec, scenario.initial[p]) : 0))
    this.frame = { values: this.values, buffers: this.buffers, latched: this.latched }
    this.outputs = outputChannels.map((count) => Array.from({ length: count }, () => new Float32Array(MAX_BLOCK_FRAMES)))
    const inputs = world.inputs.map((port, p) => (scenario.wired[p] ? port : null))
    // A lifted copy is handed its own channel of every port that follows the node, and the others whole.
    this.ios = copies.map((channel) => ({
      inputs: inputs.map((port, p) => (port && channel !== null && shape.followInputs[p] ? [port[channel] as Float32Array] : port)),
      outputs: this.outputs.map((port, p) => (channel !== null && shape.followOutputs[p] ? [port[channel] as Float32Array] : port)),
    }))
  }

  setTrack(trackId: string | null): void {
    for (const node of this.nodes) node.setTrack?.(trackId)
  }

  reset(): void {
    for (const node of this.nodes) node.reset()
  }

  /** A set from outside, as `setStageParam` makes it. */
  set(p: number, value: number): void {
    if (latchEvents(this.params[p]?.latch, this.values[p] as number, value) === 1) this.latched[p] = (this.latched[p] as number) + 1
    this.values[p] = value
    for (const node of this.nodes) if (isAdapted(node)) node.setLegacyParam(p, value)
  }

  run(context: ProcessContext): void {
    for (const port of this.outputs) for (const channel of port) channel.fill(NaN)
    this.sends.log.length = 0
    for (let c = 0; c < this.nodes.length; c++) (this.nodes[c] as DspNode).process(context, this.ios[c] as NodeIO, this.frame)
    this.latched.fill(0)
  }

  /** After a block under curves: the value is the last finite frame the node got, as `holdLastFrames` leaves it. */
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
  tolerance === 0 ? bitsOf(x) === bitsOf(y) : Math.abs(x - y) <= tolerance * Math.max(1, Math.abs(x), Math.abs(y))

const firstDifference = (a: Float32Array, b: Float32Array, frames: number, tolerance: number): string | undefined => {
  for (let i = 0; i < frames; i++) if (!same(a[i] as number, b[i] as number, tolerance)) return `frame ${i}: ${a[i]} against ${b[i]}`
  return undefined
}

const logDifference = (a: ReadonlyArray<number | string>, b: ReadonlyArray<number | string>, tolerance: number): string | undefined => {
  if (a.length !== b.length) return `sends: ${a.length} entries against ${b.length}`
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as number | string
    const y = b[i] as number | string
    if (typeof x === 'string' || typeof y === 'string' ? x !== y : !same(x, y, tolerance)) return `sends entry ${i}: ${String(x)} against ${String(y)}`
  }
  return undefined
}

/** The sets of a scenario between block `block - 1` and `block`, in the order they are made (the stored order). */
const setsBefore = (definition: NodeDefinition, scenario: RoutingScenario, block: number, run: RunLength): Array<readonly [number, number]> => {
  const sets: Array<readonly [number, number]> = []
  const latched = definition.params.flatMap((spec, p) => (spec.latch === undefined ? [] : [p]))
  const ordered = storedOrder(definition)
  if (block === run.changeAt) for (const p of ordered) sets.push([p, scenario.changed[p] as number])
  // After a curve its parameters are set back to the scenario's value: a change after a curve.
  if (block === run.curveTo) for (const p of ordered) if (scenario.curved.includes(p)) sets.push([p, (block >= run.changeAt ? scenario.changed : scenario.initial)[p] as number])
  for (const [at, values] of LATCH_SCHEDULE) if (at === block) for (const p of latched) for (const value of values) sets.push([p, value])
  return sets
}

/** Parameter indices in the definition's order, which is the order a patch stores them in (see the header). */
const storedOrder = (definition: NodeDefinition): number[] => [...definition.params.keys()]

/** The node's channels per port as the plan gives them (one, or the port's declared count). */
interface Shape {
  readonly stereo: boolean
  readonly inputs: readonly number[]
  readonly outputs: readonly number[]
  /** The ports that declare no channels and so have the node's (two in stereo). */
  readonly followInputs: readonly boolean[]
  readonly followOutputs: readonly boolean[]
}

/** The channels of each port of the candidate as the plan gives them: the declared count, else the node's (`stereo`). */
const shapeOf = (definition: NodeDefinition, stereo: boolean): Shape => {
  const wide = stereo && definition.channels !== 'mono'
  const follows = (port: NodeDefinition['inputs'][number]) => port.kind === 'audio' && port.channels === undefined
  return {
    stereo,
    inputs: definition.inputs.map((port) => port.channels ?? (wide && follows(port) ? 2 : 1)),
    outputs: definition.outputs.map((port) => port.channels ?? (wide && follows(port) ? 2 : 1)),
    followInputs: definition.inputs.map((port) => wide && follows(port)),
    followOutputs: definition.outputs.map((port) => wide && follows(port)),
  }
}

const context = (world: World, frames: number, instance: Instance, scenario: RoutingScenario): ProcessContext => ({
  frames,
  hop: 1,
  sampleRate: SAMPLE_RATE,
  tempo: TEMPO,
  voice: world.voice,
  samples: SAMPLES,
  expression: world.expression,
  ...(world.input === undefined ? {} : { input: world.input }),
  ...(scenario.boards ? { sends: instance.sends, taps: world.taps } : {}),
})

/** Renders every scenario with both definitions and compares every output channel and every send, block by block. */
export const compareRouting = (reference: NodeDefinition, candidate: NodeDefinition, options: RoutingOptions = {}, run: RunLength = RUN): RoutingOutcome => {
  const failures: string[] = []
  const skipped: string[] = []
  let cases = 0
  let curves = 0
  let curvesExact = 0
  let curvesLeftOut = 0
  // Every run's world is seeded by its place in the fixture, a run left out for a changed curve included, so the others keep theirs.
  let seed = 0
  const channels = shapeOf(candidate, options.stereo === true)
  const order = storedOrder(candidate)
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  for (const scenario of routingScenariosFor(candidate)) {
    const reason = options.skip?.(scenario)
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
      const world = new World(channels.inputs, seed)
      const a = new Instance(reference, scenario, world, channels, false, order)
      const b = new Instance(candidate, scenario, world, channels, true, order)
      const curved = scenario.curved.length > 0
      let exact = true
      let failure: string | undefined
      for (let block = 0; block < run.blocks && failure === undefined; block++) {
        world.next(block, frames)
        if (block === run.changeAt && scenario.track[1] !== scenario.track[0]) {
          a.setTrack(scenario.track[1])
          b.setTrack(scenario.track[1])
        }
        for (const [p, value] of setsBefore(candidate, scenario, block, run)) {
          a.set(p, value)
          b.set(p, value)
        }
        const onCurve = curved && block >= run.curveFrom && block < run.curveTo
        for (let p = 0; p < store.length; p++) {
          const buffer = scenario.curved.includes(p) && onCurve ? (store[p] as Float32Array) : null
          if (buffer) for (let i = 0; i < frames; i++) buffer[i] = curveValue(candidate.params[p] as ParamSpec, block, i, frames, p)
          a.buffers[p] = buffer
          b.buffers[p] = buffer
        }
        a.run(context(world, frames, a, scenario))
        b.run(context(world, frames, b, scenario))
        a.hold(frames)
        b.hold(frames)
        const tolerance = onCurve ? CURVE_TOLERANCE : 0
        const where = `${candidate.type} [${scenario.name}] at ${frames} frames, block ${block}`
        for (let port = 0; port < a.outputs.length && failure === undefined; port++) {
          const left = a.outputs[port] as Float32Array[]
          for (let c = 0; c < left.length && failure === undefined; c++) {
            const x = left[c] as Float32Array
            const y = (b.outputs[port] as Float32Array[])[c] as Float32Array
            const found = firstDifference(x, y, frames, tolerance)
            if (found !== undefined) failure = `${where}, output ${port} channel ${c}, ${found}`
            else if (onCurve && exact && firstDifference(x, y, frames, 0) !== undefined) exact = false
          }
        }
        if (failure === undefined) {
          const found = logDifference(a.sends.log, b.sends.log, tolerance)
          if (found !== undefined) failure = `${where}, ${found}`
          else if (onCurve && exact && logDifference(a.sends.log, b.sends.log, 0) !== undefined) exact = false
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
 * After `reset()` a node renders what a node made now renders, bit for bit, both driven alike from there on (latches,
 * sets, curves, tracks): one is run for a while first and reset, the other is new. Neither starts with the plan's latch
 * from the stored values, which is the engine's, not the node's.
 */
export const compareRoutingReset = (candidate: NodeDefinition, options: Pick<RoutingOptions, 'stereo'> = {}): RoutingOutcome => {
  const failures: string[] = []
  let cases = 0
  const channels = shapeOf(candidate, options.stereo === true)
  const store = candidate.params.map(() => new Float32Array(MAX_BLOCK_FRAMES))
  const length: RunLength = { blocks: 200, changeAt: 100, curveFrom: 20, curveTo: 180 }
  for (const scenario of routingScenariosFor(candidate)) {
    if (scenario.frames.length < 2) continue
    cases++
    const frames = MAX_BLOCK_FRAMES
    const world = new World(channels.inputs, 900 + cases)
    const used = new Instance(candidate, scenario, world, channels, false, storedOrder(candidate))
    const drive = (instances: readonly Instance[], block: number) => {
      world.next(block, frames)
      for (const [p, value] of setsBefore(candidate, scenario, block, length)) for (const instance of instances) instance.set(p, value)
      const onCurve = block >= length.curveFrom && block < length.curveTo
      for (let p = 0; p < store.length; p++) {
        const buffer = scenario.curved.includes(p) && onCurve ? (store[p] as Float32Array) : null
        if (buffer) for (let i = 0; i < frames; i++) buffer[i] = curveValue(candidate.params[p] as ParamSpec, block, i, frames, p)
        for (const instance of instances) instance.buffers[p] = buffer
      }
      for (const instance of instances) {
        instance.run(context(world, frames, instance, scenario))
        instance.hold(frames)
      }
    }
    for (let block = 0; block < 100; block++) drive([used], block)
    used.reset()
    const fresh = new Instance(candidate, scenario, world, channels, false, storedOrder(candidate))
    used.values.set(scenario.initial)
    if (candidate.usesTrack !== undefined) used.setTrack(scenario.track[0])
    let failure: string | undefined
    for (let block = 0; block < length.blocks && failure === undefined; block++) {
      drive([used, fresh], block)
      for (let port = 0; port < used.outputs.length && failure === undefined; port++) {
        for (let c = 0; c < (used.outputs[port] as Float32Array[]).length && failure === undefined; c++) {
          const found = firstDifference((used.outputs[port] as Float32Array[])[c] as Float32Array, (fresh.outputs[port] as Float32Array[])[c] as Float32Array, frames, 0)
          if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, output ${port} channel ${c}, ${found}`
        }
      }
      if (failure === undefined) {
        const found = logDifference(used.sends.log, fresh.sends.log, 0)
        if (found !== undefined) failure = `${candidate.type} [${scenario.name}] after reset, block ${block}, ${found}`
      }
    }
    if (failure !== undefined) failures.push(failure)
  }
  return { cases, failures, curves: 0, curvesExact: 0, curvesLeftOut: 0, skipped: [] }
}
