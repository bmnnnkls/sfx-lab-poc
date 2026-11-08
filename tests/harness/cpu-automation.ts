import { createNonFiniteCount } from '../../src/core/instrument'
import { MAX_BLOCK_FRAMES } from '../../src/core/dsp/block'
import type { Channels } from '../../src/core/dsp/types'
import { FxGraph } from '../../src/core/instrument'
import { type Patch, noteGraphFrom } from '../../src/core/patch'
import { SampleBank } from '../../src/core/sample'
import { BLOCK_SIZE, SAMPLE_RATE } from './cpu'
import { RING_BLOCKS, TRIAL_BLOCKS, TRIALS, WARM_UP_BLOCKS, ringFor, trialBlocks } from './cpu-nodes'
import { type MeasuredRow, measuredRow, timeInterleaved } from './timing'

/*
 * What an automated parameter costs (the engine PI's I1 exit criterion: at most 1.2× an unautomated one, checked at
 * step 9 once every node is ported). A node sits in an insert graph between `Track in` and `Track out` and runs through
 * the plan executor as the engine runs it: every block the graph's automation is cleared and, in the automated case, a
 * curve for one parameter is set (a slow triangle between two values, one `Float64Array` per block as the engine hands
 * a lane's block), then the graph processes a block of noise. The constant case does the same without the curve, so the
 * two differ by the curve alone. An empty graph (`Track in` straight to `Track out`) is the floor: what the graph and the
 * loop cost around any node.
 */

/** The parameter each node has automated and the range its curve moves over. */
export const AUTOMATED: ReadonlyArray<{ readonly type: string; readonly param: string; readonly from: number; readonly to: number }> = [
  { type: 'gain', param: 'gain', from: 0.2, to: 1.2 },
  { type: 'filter', param: 'cutoff', from: 300, to: 6000 },
  { type: 'oscillator', param: 'frequency', from: 110, to: 880 },
  { type: 'lfo', param: 'rate', from: 0.5, to: 8 },
]

export const FLOOR_ID = 'automation/empty-graph'

export interface AutomationRow extends MeasuredRow {
  readonly type: string | null
  readonly param: string | null
  readonly automated: boolean
  /** On an automated row: its median over the constant row's of the same node. */
  readonly ratio?: number
  /** On an automated row: the same ratio with the empty graph's median taken off both, the node's own share. */
  readonly ratioOverFloor?: number
}

/** A curve for every block of a second: up from `from` to `to` over half of it and back. */
const curveRing = (from: number, to: number): readonly Float64Array[] =>
  Array.from({ length: RING_BLOCKS }, (_, block) =>
    Float64Array.from({ length: MAX_BLOCK_FRAMES }, (_, i) => {
      const t = (block * MAX_BLOCK_FRAMES + i) / (RING_BLOCKS * MAX_BLOCK_FRAMES)
      return from + (to - from) * (t < 0.5 ? 2 * t : 2 - 2 * t)
    }),
  )

/** `Track in` → the node → `Track out`, or the node → `Track out` for one without an input; or nothing between them. */
const graphOf = (type: string | null): Patch => {
  if (type === null) return noteGraphFrom([{ id: 'in', type: 'trackIn' }, { id: 'out', type: 'trackOut' }], ['in.out>out.in'])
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
    this.graph = new FxGraph(graphOf(type), SAMPLE_RATE, new SampleBank(), undefined, createNonFiniteCount())
    this.curve = automated && curveRing(automated.from, automated.to)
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

/** Warmed up one after the other, sized as `measureNodes` sizes a trial, timed trial by trial across every case. */
export const measureAutomation = (): AutomationRow[] => {
  const cases = automationCases()
  for (const automationCase of cases) automationCase.run(WARM_UP_BLOCKS)
  const blocks = cases.map((automationCase) => {
    const start = performance.now()
    automationCase.run(TRIAL_BLOCKS)
    return trialBlocks(performance.now() - start, TRIAL_BLOCKS)
  })
  const times = timeInterleaved(cases.map((automationCase, index) => () => automationCase.run(blocks[index] as number)), TRIALS)
  const rows = cases.map((automationCase, index) => ({
    ...measuredRow(automationCase.id, 'us/block', times[index] as number[], blocks[index] as number, 1000),
    type: automationCase.type,
    param: automationCase.param,
    automated: automationCase.id.endsWith('/automated'),
  }))
  const floor = rows.find((row) => row.id === FLOOR_ID)?.median ?? 0
  return rows.map((row): AutomationRow => {
    if (!row.automated) return row
    const constant = rows.find((other) => other.type === row.type && !other.automated)?.median
    if (constant === undefined) return row
    return { ...row, ratio: row.median / constant, ratioOverFloor: (row.median - floor) / (constant - floor) }
  })
}
