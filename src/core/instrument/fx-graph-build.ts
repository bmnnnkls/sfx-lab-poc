import type { SampleLookup } from '../sample'
import type { Automation } from './automation'
import { type RunningNode, type RunningStage, setStageSample } from './executor'
import { insideOff } from './scope'
import { switchedOff } from './switch'
import { AutomationPart, CallPart, GraphBuild, INSTANCES_PER_UNIT, openAutomation, setUnits } from './graph-build'
import { anyHeard, matchPlans, steadyBuffers } from './install-match'
import { type GraphPlan, sinkBufferOf } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { StageBuild, inputOnlyBuffers, playingNow, stageContext, stageUnits, storedKey } from './stage-build'

/** Where an insert graph's output and sinks are, as views of its pool: worked out by its build, so its install does no work. */
export interface FxViews {
  /** The graph's output channels (the owner's layout). */
  readonly out: readonly Float32Array[]
  /** Each sink's input, one view per channel. */
  readonly sinks: ReadonlyArray<readonly Float32Array[]>
  /** The plan's sanitizing points, one view per channel (the track's output). */
  readonly sanitizeAt: readonly Float32Array[]
}

/** What a build installed by identity reads of the running insert graph (`FxGraph.running`, ADR-0010 rule 3). */
export interface RunningGraph {
  readonly plan: GraphPlan
  readonly stage: RunningStage
  readonly automation: Automation
}

/**
 * The build of an insert graph's plan (`FxGraph`; ADR-0010 rule 2): its one stage over a pool of its own, node by node, then its
 * automation a few nodes a step, then its views. Its install only puts the graph in place. Built over a running graph, its plan is
 * matched with the running one's (`matchPlans`, ADR-0010 rules 3 and 4): a kept node takes the running node's instance and state, and
 * the install moves the rest over (`FxGraph.adopt`); over plans whose ids can't be matched (`contradicted`) it is a whole replacement.
 */
export class FxGraphBuild extends GraphBuild {
  readonly stage: StageBuild
  readonly automation: Automation
  /** The views, made by the build's last part. */
  private readonly made: { views: FxViews | null }
  /** Installed by identity over the running graph it was built over (`FxGraph.adopt`). */
  readonly identity: boolean
  /** Built over a running graph whose plan's ids and this one's can't be matched: the fallback, a whole replacement. */
  readonly contradicted: boolean
  /** Its install ducks the graph's output (I4a decisions 7 and 9): a node it changes is heard; false with nothing running. */
  readonly ducks: boolean
  /** The kept nodes whose sample was set while the build was pending: the running nodes took it. */
  readonly sampled: ReadonlySet<string>
  /** The kept nodes' parameters set while the build was pending (`storedKey`): their stored value is not the plan's at the install. */
  readonly storedSets: ReadonlySet<string>

  constructor(
    readonly plan: GraphPlan,
    sampleRate: number,
    samples: SampleLookup,
    /** The graph that runs, which the build is installed over (ADR-0010 rule 3); null for a whole one. */
    running: RunningGraph | null = null,
  ) {
    const pool = new BufferPool(plan.graphFrames, 0, 0)
    // Matched with the running graph as it plays now: a sample set on it since its plan counts, not the plan's stale field.
    // A running node switched off by its value: a change to it is not heard when the new plan keeps it off (no duck).
    const offNow = running === null ? null : (_stage: number, index: number): boolean => switchedOff(running.stage.nodes[index] as RunningNode)
    const insideOffNow = running === null ? null : (_stage: number, index: number): boolean => insideOff(running.stage, index)
    const match = running === null ? null : matchPlans([playingNow(running.plan.stage, running.stage)], [plan.stage], offNow, insideOffNow)
    const matched = match?.stages[0] ?? null
    const keep = matched === null ? null : { match: matched, stage: (running as RunningGraph).stage }
    // Over a running graph: the signals that go on through the install (`steadyBuffers`; none, replaced whole), against which a kept
    // node's changed inputs are told (`StageBuild`'s fades), and those that carry only the graph's input.
    const fadeFrom =
      running === null
        ? null
        : {
            steady: matched === null ? new Set<number>() : steadyBuffers([{ plan: plan.stage, match: matched }]),
            inputOnly: inputOnlyBuffers(plan.stage, matched?.from ?? null),
          }
    const stage = new StageBuild(plan.stage, plan.buffers, pool, stageContext(sampleRate, samples), stageUnits(plan.stage, matched), -1, 0, keep, fadeFrom)
    const automation = openAutomation()
    const kept = matched === null ? null : { previous: (running as RunningGraph).automation, match: matched }
    const wiring = new AutomationPart(automation, [{ plan: plan.stage, copies: 1, running: () => [stage.running], keep: kept }], plan.buffers, pool)
    const made: { views: FxViews | null } = { views: null }
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    const views = new CallPart(1, () => {
      wiring.seal()
      made.views = {
        out: pool.channels(at(plan.out)),
        sanitizeAt: plan.sanitize.flatMap(({ buffer }) => pool.channels(at(buffer))),
        sinks: plan.stage.nodes.flatMap((node, n) => (node.sink >= 0 ? [pool.channels(at(sinkBufferOf(plan.stage, n)))] : [])),
      }
    })
    // A set kept during the build goes where the graph would put it: its automation, its stage's samples. A kept node took it on the
    // running graph, whose instance and state are its own (`Automation` leaves its parameters).
    const sampled = new Set<string>()
    // And the kept nodes' parameters set while it builds: a bound one's stored value set then is newer than the plan's (`StageBuild.adopt`).
    const storedSets = new Set<string>()
    const target = {
      setParamAt: (nodeId: string, paramId: string, values: Float64Array) => {
        if (match?.kept.has(nodeId) === true) storedSets.add(storedKey(nodeId, paramId))
        automation.setParamAt(nodeId, paramId, values)
      },
      setRouteDepthAt: (wireId: string, values: Float64Array) => automation.setRouteDepthAt(wireId, values),
      setSample: (nodeId: string, sampleId: string | null) => {
        if (match?.kept.has(nodeId) === true) sampled.add(nodeId)
        else setStageSample(stage.running, nodeId, sampleId)
      },
    }
    super(pool, [stage, wiring, views], match === null ? 1 : 1 + Math.ceil(plan.stage.nodes.length / INSTANCES_PER_UNIT), target, setUnits(1))
    this.stage = stage
    this.automation = automation
    this.made = made
    this.sampled = sampled
    this.storedSets = storedSets
    this.identity = match !== null
    this.contradicted = running !== null && match === null
    this.ducks = running === null ? false : match !== null ? match.ducks : anyHeard([plan.stage]) || anyHeard([running.plan.stage])
  }

  /** The graph's views, once the build is ready. */
  get views(): FxViews {
    const views = this.made.views
    if (views === null) throw new Error('an insert graph build is read before its views are made')
    return views
  }
}

/** The build of an insert graph's plan, over the graph that runs (`running`) or whole. */
export const fxGraphBuild = (plan: GraphPlan, sampleRate: number, samples: SampleLookup, running: RunningGraph | null = null): FxGraphBuild =>
  new FxGraphBuild(plan, sampleRate, samples, running)
