import { type Channels, DEFAULT_TEMPO, type SendSink, type SignalTaps } from '../dsp'
import { type EffectiveSource, FxGraph, type GraphPlan, type NonFiniteCount, fxGraphBuild } from '../instrument'
import type { SampleLookup } from '../sample'
import type { GraphBuilds } from './graph-builds'
import { KeptSets } from './kept-sets'
import { PendingGraph } from './pending-graph'

/** What a graph with nothing running reports: no parameter. */
export const NO_EFFECTIVE: EffectiveSource = { effectiveKeys: () => {}, readEffective: (_into, offset) => offset }

const NO_READOUTS: Readonly<Record<string, number>> = Object.freeze({})

/**
 * An owner's insert graph (a track's, a bus's, the master's): the graph that runs, and the build of its next plan (ADR-0010 rule 2).
 * A new plan is built beside the running graph (`GraphBuilds`), which plays on bit for bit until the build is installed at a block's
 * edge; sets made meanwhile go to the running graph and are kept for the new one (`KeptSets`). Until its first build is installed a
 * graph runs nothing: `process` returns null and its owner is silent.
 */
export class InsertGraph {
  private graph: FxGraph | null = null
  private pending: PendingGraph | null = null
  private readonly kept = new KeptSets()
  private tempo = DEFAULT_TEMPO
  /** The return tracks the running graph's *Send* nodes feed, and the tracks its *Track audio* nodes read (`GraphPlan`). */
  sendTargets: string[] = []
  audioSources: string[] = []

  constructor(
    private readonly sampleRate: number,
    private readonly samples: SampleLookup,
    private readonly nonFinite: NonFiniteCount,
    private readonly builds: GraphBuilds,
  ) {}

  /** The graph that runs, null until the first build is installed. */
  get running(): FxGraph | null {
    return this.graph
  }

  /** A build is pending. */
  get building(): boolean {
    return this.pending !== null
  }

  /**
   * Builds a graph from `plan` in place of a pending build, if any (the latest command wins), and installs it when it is ready: the
   * new graph made, with the sets made since the build started, then `onInstall`, then the swap (the running graph dropped), then
   * `installed`. `failed` runs when placing or installing it threw in a block (the running graph plays on).
   */
  build(plan: GraphPlan, onInstall?: () => void, installed?: () => void, failed?: () => void): void {
    const replaced = this.pending
    this.kept.clear()
    const build = fxGraphBuild(plan, this.sampleRate, this.samples)
    // The sets kept meanwhile are played onto what the build makes, a set a step, and those kept after at the install.
    build.replayFrom(this.kept)
    const pending: PendingGraph = new PendingGraph(
      build,
      () => {
        // The graph first, with the sets made since the build started; then the owner's own install, then the swap.
        const graph = new FxGraph(plan, this.sampleRate, this.samples, this.tempo, this.nonFinite, build)
        this.kept.playOnto(graph)
        this.kept.clear()
        this.pending = null
        onInstall?.()
        this.graph = graph
        this.sendTargets = [...plan.sendTargets]
        this.audioSources = [...plan.audioSources]
        installed?.()
      },
      (threw) => {
        if (this.pending !== pending) return
        this.pending = null
        this.kept.clear()
        if (threw) failed?.()
      },
    )
    this.pending = pending
    this.builds.start(pending, replaced)
  }

  /** Forgets a pending build (the owner is gone). */
  dropBuild(): void {
    if (this.pending !== null) this.builds.remove(this.pending)
  }

  /** The tempo in BPM, for the running graph from its next block and for the next one built. */
  setTempo(bpm: number): void {
    this.tempo = bpm
    this.graph?.setTempo(bpm)
  }

  clearAutomation(): void {
    this.graph?.clearAutomation()
  }

  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void {
    this.graph?.setAutomationCurve(nodeId, paramId, values)
  }

  setParam(nodeId: string, paramId: string, value: number): void {
    this.graph?.setParam(nodeId, paramId, value)
    if (this.pending !== null) {
      KEPT_VALUE[0] = value
      this.kept.param(nodeId, paramId, KEPT_VALUE)
    }
  }

  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.graph?.setParamAt(nodeId, paramId, values)
    if (this.pending !== null) this.kept.param(nodeId, paramId, values)
  }

  setRouteDepthAt(wireId: string, values: Float64Array): void {
    this.graph?.setRouteDepthAt(wireId, values)
    if (this.pending !== null) this.kept.depth(wireId, values)
  }

  /** A lane handing its value back (`FxGraph.handBackAt`; `values` from, to, frame): the new graph takes the value it hands back. */
  handBackAt(nodeId: string, paramId: string, values: Float64Array, carry: number): void {
    this.graph?.handBackAt(nodeId, paramId, values, carry)
    if (this.pending !== null) this.kept.param(nodeId, paramId, values, 1)
  }

  peekAt(nodeId: string, paramId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    const graph = this.graph
    return graph !== null && graph.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  setSample(nodeId: string, sampleId: string | null): void {
    this.graph?.setSample(nodeId, sampleId)
    if (this.pending !== null) this.kept.sample(nodeId, sampleId)
  }

  readouts(): Readonly<Record<string, number>> {
    return this.graph === null ? NO_READOUTS : this.graph.readouts()
  }

  /** The running graph, whose effective values `engine/watchParams` reports; one with nothing while none runs. */
  effective(): EffectiveSource {
    return this.graph ?? NO_EFFECTIVE
  }

  /** The running graph's output for `frames` of `input` (`FxGraph.process`), or null while none runs. */
  process(input: Channels, frames: number, boards?: { sends?: SendSink; taps?: SignalTaps }): Channels | null {
    const graph = this.graph
    return graph === null ? null : graph.process(input, frames, boards)
  }
}

/** The value `setParam` keeps, handed on in an element. */
const KEPT_VALUE = new Float64Array(1)
