import type { SampleLookup } from '../sample'
import type { Automation } from './automation'
import { setStageSample } from './executor'
import { AutomationPart, CallPart, GraphBuild, openAutomation, setUnits } from './graph-build'
import type { GraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { StageBuild, stageContext, stageUnits } from './stage-build'

/** Where an insert graph's output and sinks are, as views of its pool: worked out by its build, so its install does no work. */
export interface FxViews {
  /** The graph's output channels (the owner's layout). */
  readonly out: readonly Float32Array[]
  /** Each sink's input, one view per channel. */
  readonly sinks: ReadonlyArray<readonly Float32Array[]>
  /** The plan's sanitizing points, one view per channel (the track's output). */
  readonly sanitizeAt: readonly Float32Array[]
}

/**
 * The build of an insert graph's plan (`FxGraph`; ADR-0010 rule 2): its one stage over a pool of its own, node by node, then its
 * automation a few nodes a step, then its views. Its install only puts the graph in place.
 */
export class FxGraphBuild extends GraphBuild {
  readonly stage: StageBuild
  readonly automation: Automation
  /** The views, made by the build's last part. */
  private readonly made: { views: FxViews | null }

  constructor(
    readonly plan: GraphPlan,
    sampleRate: number,
    samples: SampleLookup,
  ) {
    const pool = new BufferPool(plan.graphFrames, 0, 0)
    const stage = new StageBuild(plan.stage, plan.buffers, pool, stageContext(sampleRate, samples), stageUnits(plan.stage))
    const automation = openAutomation()
    const wiring = new AutomationPart(automation, [{ plan: plan.stage, copies: 1, running: () => [stage.running] }], plan.buffers, pool)
    const made: { views: FxViews | null } = { views: null }
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    const views = new CallPart(1, () => {
      wiring.seal()
      made.views = {
        out: pool.channels(at(plan.out)),
        sanitizeAt: plan.sanitize.flatMap(({ buffer }) => pool.channels(at(buffer))),
        sinks: plan.stage.nodes.filter((node) => node.sink >= 0).map((node) => pool.channels(at(node.sink))),
      }
    })
    // A set kept during the build goes where the graph would put it: its automation, its stage's samples.
    const target = {
      setParamAt: (nodeId: string, paramId: string, values: Float64Array) => automation.setParamAt(nodeId, paramId, values),
      setRouteDepthAt: (wireId: string, values: Float64Array) => automation.setRouteDepthAt(wireId, values),
      setSample: (nodeId: string, sampleId: string | null) => setStageSample(stage.running, nodeId, sampleId),
    }
    super(pool, [stage, wiring, views], 1, target, setUnits(1))
    this.stage = stage
    this.automation = automation
    this.made = made
  }

  /** The graph's views, once the build is ready. */
  get views(): FxViews {
    const views = this.made.views
    if (views === null) throw new Error('an insert graph build is read before its views are made')
    return views
  }
}

/** The build of an insert graph's plan. */
export const fxGraphBuild = (plan: GraphPlan, sampleRate: number, samples: SampleLookup): FxGraphBuild => new FxGraphBuild(plan, sampleRate, samples)
