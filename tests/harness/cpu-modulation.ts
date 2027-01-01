import { createNonFiniteCount, fxGraphFromPatch } from '../../src/core/instrument'
import { ACTIVE_PARAM, nodeDefinitions } from '../../src/core/dsp'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import { fromSlider, toSlider } from '../../src/core/dsp/param-scale'
import type { Channels, NodeDefinition, NodeIO, ParamSpec, ProcessContext } from '../../src/core/dsp/types'
import { FxGraph } from '../../src/core/instrument'
import { type Patch, noteGraphFrom } from '../../src/core/patch'
import { SampleBank } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { type Copy, HARNESS_SAMPLE_ID, type Moving, type NodeCase, RING_BLOCKS, TRIAL_BLOCKS, WARM_UP_BLOCKS, caseOf, harnessSamples, nodeContext, ringFor } from './cpu-nodes'
import { type MeasuredRow, measuredRow, timeInterleaved } from './timing'

/*
 * The modulated-parameter runner: what a parameter that moves inside a block costs a node, against the same node with the
 * parameter constant (ADR-0005 rule 3: "the harness measures a node under a varying parameter against the same node under a
 * constant; the target is 1.2×").
 *
 * The node rows (`modulation/<type>/...`): every registered type that has a numeric parameter (not an enum, a structural
 * or a latched one), alone, as `cpu-nodes.ts` runs it (`caseOf`: seeded inputs on every port, a voice holding a note, the
 * engine's boards stubbed), mono. The constant row runs it with every parameter at its default and no buffer; each
 * parameter's row runs it the same with that parameter under a curve, a buffer per block as the executor hands an
 * automation curve, its value after the block the curve's last frame, as `holdLastFrames` leaves it. The curve is a triangle over a second, 20% of the knob's travel wide around the
 * default (its slider position, `param-scale.ts`, so a logarithmic cutoff sweeps in octaves), so the node works near the
 * constant row's operating point and the two rows differ by the movement alone. The ratio is the curve's median over the
 * constant's; `extra` the difference in µs.
 *
 * The fixture wires every input, so a math node's operand rows measure a buffer its wired input overrides. The unwired rows
 * (`modulation/<type>/unwired`, and `modulation/<type>/<operand>/unwired` with that operand under a curve) run the math
 * types with no input wired, where the operand under a curve is the signal; they come after the other node rows.
 *
 * The four executor rows (`automation/...`), kept from the earlier runner for comparison with its baselines: four nodes in an
 * insert graph between `Track in` and `Track out` through the plan executor, the graph's automation cleared every block
 * and, in the automated case, a curve set on one parameter (a `Float64Array` per block, as the engine hands a lane's block),
 * then a block of noise; an empty graph is the floor. These rows include the executor's share (the curve's copy into its
 * float32 buffer, `holdLastFrames`).
 *
 * The audio-rate rows (`route/<type>/<param>`, I2 step 5): each audio-rate parameter (ADR-0004 "Rates and smoothing" rule 2)
 * under a route, through the plan executor in the same insert graph as the executor rows, with an LFO beside the node (sine,
 * 1 Hz, its bipolar output) routed into the parameter at depth 0.1, so the parameter swings a fifth of the knob's travel
 * around its default as the node rows' curves do (a logarithmic cutoff or frequency in octaves). The table works the formula
 * out every frame and the node reads it as its buffer. The constant row (`route/<type>/<param>/constant`) is the same graph
 * and LFO with the route drawn from a knob at 0 instead (a bipolar control, −1 to 1, read as the LFO's output is, with no
 * shape): it holds still, so the table hands the node no buffer and the value the formula gives once. (Not the LFO at depth
 * 0: its output is −0 on its negative half, a block whose bits differ, which takes the per-frame path.) The LFO runs in both,
 * so the two differ by the movement alone: the per-frame formula and the node's buffered path. They come after every other
 * row, which keep their places.
 */

/** How many trials per case, and how long a trial lasts at least: longer than the node runner's, since a ratio of two medians carries both their noise. */
export const MODULATION_TRIALS = 7
export const MODULATION_MIN_TRIAL_MS = 20

/** The share of the knob's travel the curve covers, around the default's position. */
const SWING = 0.2

/**
 * A parameter a curve moves through a range: not an enum, nothing read only in `create`, no latch (ADR-0005), and not the `active`
 * switch, which the node never reads (ADR-0008 rule 1), so the rows stay the baseline's.
 */
export const isModulated = (spec: ParamSpec): boolean => spec.options === undefined && spec.structural !== true && spec.latch === undefined && spec.id !== ACTIVE_PARAM

/** The types without such a parameter, which have no rows. */
export const unmodulatedTypes = (): string[] => nodeDefinitions.filter((definition) => !definition.params.some(isModulated)).map((definition) => definition.type)

export interface ModulationRow extends MeasuredRow {
  /** `node`: the node alone (`caseOf`); `executor`: I1's rows through an insert graph; `route`: an audio-rate parameter under a route, through an insert graph. */
  readonly path: 'node' | 'executor' | 'route'
  readonly type: string | null
  readonly param: string | null
  /** The parameter is under a curve in this row. */
  readonly modulated: boolean
  readonly blocksPerTrial: number
  /** A math type's row with no input wired (see the header). */
  readonly unwired: boolean
  /** On a modulated row: its median over the constant row's of the same type, path and wiring (and parameter, on a `route` row). */
  readonly ratio?: number
  /** On a modulated row: its median less the constant row's, in µs. */
  readonly extra?: number
  /** On an executor row with a curve: the ratio with the empty graph's median taken off both, the node's own share. */
  readonly ratioOverFloor?: number
}

/** The lower end of the curve, as a knob position: `SWING` below the default's position by half, kept inside the travel. */
const lowestPosition = (spec: ParamSpec): number => Math.min(1 - SWING, Math.max(0, Math.min(1, Math.max(0, toSlider(spec, spec.default))) - SWING / 2))

/** The values the curve on `spec` moves between. */
export const curveRange = (spec: ParamSpec): { readonly from: number; readonly to: number } => {
  const low = lowestPosition(spec)
  return { from: fromSlider(spec, low), to: fromSlider(spec, low + SWING) }
}

/** The curve of every block of a second, float32 as the executor's buffer holds it: a triangle in the knob's positions from `from` up to `to` and back. */
const curveRingOf = (spec: ParamSpec): Float32Array[] => {
  const low = lowestPosition(spec)
  const total = RING_BLOCKS * MAX_BLOCK_FRAMES
  return Array.from({ length: RING_BLOCKS }, (_, block) =>
    Float32Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => {
      const t = (block * MAX_BLOCK_FRAMES + i) / total
      return fromSlider(spec, low + SWING * (t < 0.5 ? 2 * t : 2 - 2 * t))
    }),
  )
}

/** A curve on one parameter: its index, the ring of buffers, and each buffer's last frame (the value the executor holds after it). */
interface Curve {
  readonly param: number
  readonly ring: readonly Float32Array[]
  readonly last: Float64Array
}

/**
 * One node of a type, alone, ready to run: its parameters at their defaults, one of them under a curve or none. `run(blocks)`
 * is the timed part: per block the moving inputs swapped for the next block's, the curve's buffer handed over, `process`, and
 * the value held after it, the same loop for a constant row and a modulated one.
 */
export class ModulatedCase {
  private slot = 0
  private readonly copies: readonly Copy[]
  private readonly ctx: ProcessContext

  constructor(
    readonly id: string,
    readonly type: string,
    readonly param: string | null,
    definition: NodeDefinition,
    private readonly curve: Curve | null,
    /** No input wired: every input null, nothing moving. */
    readonly unwired = false,
  ) {
    const nodeCase = caseOf(definition, false, nodeContext())
    this.copies = unwired ? nodeCase.copies.map((copy) => ({ ...copy, io: { inputs: copy.io.inputs.map(() => null), outputs: copy.io.outputs, read: copy.io.read }, moving: [] })) : nodeCase.copies
    this.ctx = nodeCase.ctx
  }

  run(blocks: number): void {
    const { ctx, copies, curve } = this
    for (let block = 0; block < blocks; block++) {
      const slot = this.slot
      for (let c = 0; c < copies.length; c++) {
        const copy = copies[c] as Copy
        for (let m = 0; m < copy.moving.length; m++) {
          const moving = copy.moving[m] as Moving
          copy.io.inputs[moving.index] = moving.ring[slot] as readonly Float32Array[]
        }
        const frame = copy.frame
        if (curve !== null) (frame.buffers as Array<Float32Array | null>)[curve.param] = curve.ring[slot] as Float32Array
        copy.dsp.process(ctx, copy.io as NodeIO, frame)
        if (curve !== null) frame.values[curve.param] = curve.last[slot] as number
      }
      this.slot = slot === RING_BLOCKS - 1 ? 0 : slot + 1
    }
  }

  /** The first output's first channel, as the last block left it. */
  get output(): Float32Array | undefined {
    return (this.copies[0] as Copy).io.outputs[0]?.[0]
  }

  get finite(): boolean {
    return this.copies.every((copy) => copy.io.outputs.every((channels) => channels.every((buffer) => buffer.every(Number.isFinite))))
  }
}

const curveOf = (definition: NodeDefinition, index: number): Curve => {
  const ring = curveRingOf(definition.params[index] as ParamSpec)
  return { param: index, ring, last: Float64Array.from(ring, (buffer) => buffer[MAX_BLOCK_FRAMES - 1] as number) }
}

/**
 * A math type's operands: the parameters that are also an input of the same id (`math-node.ts`); math types are `global`,
 * which leaves out the filter, whose `cutoff` input modulates its parameter of that id and doesn't replace it.
 */
export const operandsOf = (definition: NodeDefinition): number[] =>
  definition.global !== true ? [] : definition.params.flatMap((spec, index) => (definition.inputs.some((port) => port.id === spec.id) ? [index] : []))

/**
 * Every type with a numeric parameter: its constant case, then a case per such parameter under a curve, in the order of
 * `params`; then, for every type with operands, its unwired constant case and a case per operand under a curve, unwired.
 */
export const modulationCases = (): ModulatedCase[] => [
  ...nodeDefinitions.flatMap((definition) => {
    const params = definition.params.flatMap((spec, index) => (isModulated(spec) ? [index] : []))
    if (params.length === 0) return []
    return [
      new ModulatedCase(`modulation/${definition.type}/constant`, definition.type, null, definition, null),
      ...params.map((index) => new ModulatedCase(`modulation/${definition.type}/${(definition.params[index] as ParamSpec).id}`, definition.type, (definition.params[index] as ParamSpec).id, definition, curveOf(definition, index))),
    ]
  }),
  ...nodeDefinitions.flatMap((definition) => {
    const operands = operandsOf(definition)
    if (operands.length === 0) return []
    return [
      new ModulatedCase(`modulation/${definition.type}/unwired`, definition.type, null, definition, null, true),
      ...operands.map((index) => new ModulatedCase(`modulation/${definition.type}/${(definition.params[index] as ParamSpec).id}/unwired`, definition.type, (definition.params[index] as ParamSpec).id, definition, curveOf(definition, index), true)),
    ]
  }),
]

/**
 * A type with every numeric parameter under its curve at once, for the allocation probe (`alloc.ts`): a node then takes both
 * its per-frame and its sampled paths in the same block. The same copies and curves as `ModulatedCase`, its own loop, so the
 * timed runner is left as it was.
 */
export class CurvedCase {
  private slot = 0
  private readonly copies: readonly Copy[]
  private readonly ctx: ProcessContext
  /** What `cpu-nodes.ts` says of the node, for the probe's row. */
  readonly row: NodeCase['row']

  constructor(
    readonly id: string,
    definition: NodeDefinition,
    private readonly curves: readonly Curve[],
  ) {
    const nodeCase = caseOf(definition, false, nodeContext())
    this.copies = nodeCase.copies
    this.ctx = nodeCase.ctx
    this.row = nodeCase.row
  }

  run(blocks: number): void {
    const { ctx, copies, curves } = this
    for (let block = 0; block < blocks; block++) {
      const slot = this.slot
      for (let c = 0; c < copies.length; c++) {
        const copy = copies[c] as Copy
        for (let m = 0; m < copy.moving.length; m++) {
          const moving = copy.moving[m] as Moving
          copy.io.inputs[moving.index] = moving.ring[slot] as readonly Float32Array[]
        }
        const frame = copy.frame
        for (let k = 0; k < curves.length; k++) {
          const curve = curves[k] as Curve
          ;(frame.buffers as Array<Float32Array | null>)[curve.param] = curve.ring[slot] as Float32Array
        }
        copy.dsp.process(ctx, copy.io as NodeIO, frame)
        for (let k = 0; k < curves.length; k++) {
          const curve = curves[k] as Curve
          frame.values[curve.param] = curve.last[slot] as number
        }
      }
      this.slot = slot === RING_BLOCKS - 1 ? 0 : slot + 1
    }
  }
}

/** A `CurvedCase` for every type with a numeric parameter, in the registry's order: `node/<type>/curve`. */
export const curvedCases = (): CurvedCase[] =>
  nodeDefinitions.flatMap((definition) => {
    const curves = definition.params.flatMap((spec, index) => (isModulated(spec) ? [curveOf(definition, index)] : []))
    return curves.length === 0 ? [] : [new CurvedCase(`node/${definition.type}/curve`, definition, curves)]
  })

// ---------------------------------------------------------------------------------------------------------------------
// The executor rows (I1's runner)
// ---------------------------------------------------------------------------------------------------------------------

/** The parameter each node has automated and the range its curve moves over. */
export const AUTOMATED: ReadonlyArray<{ readonly type: string; readonly param: string; readonly from: number; readonly to: number }> = [
  { type: 'gain', param: 'gain', from: 0.2, to: 1.2 },
  { type: 'filter', param: 'cutoff', from: 300, to: 6000 },
  // 110 to 880 Hz, as its Freq's curve moved before I3b step 5: as pitches, 45 to 81.
  { type: 'oscillator', param: 'pitch', from: 45, to: 81 },
  { type: 'lfo', param: 'rate', from: 0.5, to: 8 },
]

export const FLOOR_ID = 'automation/empty-graph'

/** A curve for every block of a second: up from `from` to `to` over half of it and back. */
const automationRing = (from: number, to: number): readonly Float64Array[] =>
  Array.from({ length: RING_BLOCKS }, (_, block) =>
    Float64Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => {
      const t = (block * MAX_BLOCK_FRAMES + i) / (RING_BLOCKS * MAX_BLOCK_FRAMES)
      return from + (to - from) * (t < 0.5 ? 2 * t : 2 - 2 * t)
    }),
  )

/**
 * `Track in` → the node → `Track out`, or the node → `Track out` for one without an input; or nothing between them. The sampler
 * plays the node runner's sample (`harnessSamples`) in *loop* mode, its gate held by a *Constant* at 1, so it sounds every block.
 */
export const graphOf = (type: string | null): Patch => {
  if (type === null) return noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
  if (type === 'sampler') {
    const graph = noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'g', type: 'constant' }, { id: 'n', type, params: { mode: 2 } }, { id: 'out', type: 'trackOut' }], ['g.out>n.gate', 'n.out>out.in'])
    return { ...graph, nodes: graph.nodes.map((node) => (node.id === 'n' ? { ...node, sampleId: HARNESS_SAMPLE_ID } : node)) }
  }
  const wires = type === 'oscillator' || type === 'lfo' ? ['n.out>out.in'] : ['in.out>n.in', 'n.out>out.in']
  return noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'n', type }, { id: 'out', type: 'trackOut' }], wires)
}

/** A graph ready to run; `run(blocks)` is the timed part. */
export class AutomationCase {
  private slot = 0
  private readonly graph: FxGraph
  private readonly input = ringFor('noise', MAX_BLOCK_FRAMES).map((block): Channels => [block])
  private readonly curve: readonly Float64Array[] | null
  /** The left channel of the last block. */
  last: Float32Array = new Float32Array(0)

  constructor(
    readonly id: string,
    readonly type: string | null,
    readonly param: string | null,
    automated: { from: number; to: number } | null,
  ) {
    this.graph = fxGraphFromPatch(graphOf(type), SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    this.curve = automated && automationRing(automated.from, automated.to)
  }

  run(blocks: number): void {
    const { graph, curve, param, input } = this
    for (let block = 0; block < blocks; block++) {
      graph.clearAutomation()
      if (curve && param) graph.setAutomationCurve('n', param, curve[this.slot] as Float64Array)
      this.last = graph.process(input[this.slot] as Channels, BLOCK_SIZE)[0] as Float32Array
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }
}

/** The floor, then a constant and an automated case for every node of `AUTOMATED`. */
export const automationCases = (): AutomationCase[] => [
  new AutomationCase(FLOOR_ID, null, null, null),
  ...AUTOMATED.flatMap(({ type, param, from, to }) => [
    new AutomationCase(`automation/${type}/constant`, type, param, null),
    new AutomationCase(`automation/${type}/automated`, type, param, { from, to }),
  ]),
]

// ---------------------------------------------------------------------------------------------------------------------
// The audio-rate rows (I2 step 5)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The audio-rate parameters (I2 decision 4, the oscillator's pitch in place of its frequency since I3b step 5, and the pitch of
 * the sampler and the comb since I3b step 4), each measured under a route: a pitch on a constant (the `.../constant` row: no buffer, converted once per block) and moving (converted per frame,
 * ADR-0005 rule 7).
 */
export const ROUTED: ReadonlyArray<{ readonly type: string; readonly param: string }> = [
  { type: 'gain', param: 'gain' },
  { type: 'filter', param: 'cutoff' },
  { type: 'oscillator', param: 'pitch' },
  { type: 'oscillator', param: 'detune' },
  { type: 'oscillator', param: 'width' },
  { type: 'sampler', param: 'pitch' },
  { type: 'comb', param: 'pitch' },
]

/** The route's depth: ±0.1 of the knob's travel, a fifth of it, as the node rows' curves swing. */
const ROUTE_DEPTH = 0.1

/** The executor rows' graph with an LFO (1 Hz, sine) and a bipolar knob at 0 beside the node, one of them routed into the parameter: the LFO when it moves. */
const routedGraphOf = (type: string, param: string, moving: boolean): Patch => {
  const graph = graphOf(type)
  // The oscillator's width shapes only its pulse (I5 step 5): that row plays one, at 880 Hz so that every block holds its edges;
  // the others play the 220 Hz sine they always have.
  const shaped = type === 'oscillator' && param === 'width' ? graph.nodes.map((node) => (node.id === 'n' ? { ...node, params: { ...node.params, waveform: 2, pitch: 81 } } : node)) : graph.nodes
  return {
    nodes: [...shaped, { id: 'l', type: 'lfo', x: 0, y: 0, params: { rate: 1, depth: 1 } }, { id: 'k', type: 'control', x: 0, y: 0, params: { value: 0, min: -1, max: 1 } }],
    connections: [...graph.connections, { id: 'route', from: { node: moving ? 'l' : 'k', port: 'out' }, to: { node: 'n', port: `param:${param}` }, role: 'route', depth: ROUTE_DEPTH }],
  }
}

/** An insert graph with an audio-rate parameter under a route; `run(blocks)` is the timed part, as `AutomationCase`'s. */
export class RouteCase {
  private slot = 0
  private readonly graph: FxGraph
  private readonly input = ringFor('noise', MAX_BLOCK_FRAMES).map((block): Channels => [block])
  /** The left channel of the last block. */
  last: Float32Array = new Float32Array(0)

  constructor(
    readonly id: string,
    readonly type: string,
    readonly param: string,
    /** The LFO moves the parameter; otherwise a knob at 0 holds it still. */
    readonly moving: boolean,
  ) {
    this.graph = fxGraphFromPatch(routedGraphOf(type, param, moving), SAMPLE_RATE, harnessSamples(), undefined, createNonFiniteCount())
  }

  run(blocks: number): void {
    const { graph, input } = this
    for (let block = 0; block < blocks; block++) {
      this.last = graph.process(input[this.slot] as Channels, BLOCK_SIZE)[0] as Float32Array
      this.slot = this.slot === RING_BLOCKS - 1 ? 0 : this.slot + 1
    }
  }
}

/** For every audio-rate parameter, its constant case, then its routed one. */
export const routeCases = (): RouteCase[] =>
  ROUTED.flatMap(({ type, param }) => [new RouteCase(`route/${type}/${param}/constant`, type, param, false), new RouteCase(`route/${type}/${param}`, type, param, true)])

// ---------------------------------------------------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------------------------------------------------

/** The blocks a trial runs for a case that took `ms` for `probe` blocks: enough to last `MODULATION_MIN_TRIAL_MS`, never fewer than `TRIAL_BLOCKS`, in whole hundreds. */
export const modulationTrialBlocks = (ms: number, probe: number): number => Math.max(TRIAL_BLOCKS, Math.ceil((MODULATION_MIN_TRIAL_MS * probe) / ms / 100) * 100)

interface Timed {
  readonly id: string
  readonly path: 'node' | 'executor' | 'route'
  readonly unwired: boolean
  readonly type: string | null
  readonly param: string | null
  readonly modulated: boolean
  run(blocks: number): void
}

/**
 * Every case warmed up, one after the other (so `process` has seen every type, as in the engine), then timed for
 * `TRIAL_BLOCKS` blocks to size its trial, then `MODULATION_TRIALS` trials across all cases, trial by trial
 * (`timeInterleaved`), so load that drifts lands on every row alike.
 */
export const measureModulation = (): ModulationRow[] => {
  const cases: Timed[] = [
    ...modulationCases().map((modulated) => ({ id: modulated.id, path: 'node' as const, type: modulated.type, param: modulated.param, modulated: modulated.param !== null, unwired: modulated.unwired, run: (blocks: number) => modulated.run(blocks) })),
    ...automationCases().map((automated) => ({ id: automated.id, path: 'executor' as const, type: automated.type, param: automated.param, modulated: automated.id.endsWith('/automated'), unwired: false, run: (blocks: number) => automated.run(blocks) })),
    ...routeCases().map((routed) => ({ id: routed.id, path: 'route' as const, type: routed.type, param: routed.param, modulated: routed.moving, unwired: false, run: (blocks: number) => routed.run(blocks) })),
  ]
  for (const timed of cases) timed.run(WARM_UP_BLOCKS)
  const blocks = cases.map((timed) => {
    const start = performance.now()
    timed.run(TRIAL_BLOCKS)
    return modulationTrialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((timed, index) => () => timed.run(blocks[index] as number)), MODULATION_TRIALS)
  const rows = cases.map((timed, index) => ({
    ...measuredRow(timed.id, 'us/block', times[index] as number[], blocks[index] as number, 1000),
    path: timed.path,
    type: timed.type,
    param: timed.param,
    modulated: timed.modulated,
    unwired: timed.unwired,
    blocksPerTrial: blocks[index] as number,
  }))
  const floor = rows.find((row) => row.id === FLOOR_ID)?.median ?? 0
  return rows.map((row): ModulationRow => {
    if (!row.modulated) return row
    const constant = rows.find((other) => other.path === row.path && other.type === row.type && other.unwired === row.unwired && !other.modulated && (row.path !== 'route' || other.param === row.param))?.median
    if (constant === undefined) return row
    const ratio = row.median / constant
    const extra = row.median - constant
    return row.path === 'executor' ? { ...row, ratio, extra, ratioOverFloor: (row.median - floor) / (constant - floor) } : { ...row, ratio, extra }
  })
}
