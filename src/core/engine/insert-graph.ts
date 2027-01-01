import { type Channels, DEFAULT_TEMPO, type SendSink, type SignalTaps } from '../dsp'
import { type WatchedGraph, FxGraph, type FxGraphBuild, type GraphPlan, type NonFiniteCount, fxGraphBuild } from '../instrument'
import type { SampleLookup } from '../sample'
import { Duck } from './duck'
import type { GraphBuilds } from './graph-builds'
import { KeptSets } from './kept-sets'
import { PendingGraph } from './pending-graph'

/** What a graph with nothing running reports: no parameter, no part. */
export const NO_EFFECTIVE: WatchedGraph = { effectiveKeys: () => {}, readEffective: (_into, offset) => offset, powerKeys: () => {}, readPower: (_into, offset) => offset }

const NO_READOUTS: Readonly<Record<string, number>> = Object.freeze({})

/**
 * An owner's insert graph (a track's, a bus's, the master's): the graph that runs, and the build of its next plan (ADR-0010 rule 2).
 * A new plan is built beside the running graph (`GraphBuilds`), which plays on bit for bit until the build is installed at a block's
 * edge; sets made meanwhile go to the running graph and are kept for the new one (`KeptSets`). Until its first build is installed a
 * graph runs nothing: `process` returns null and its owner is silent.
 *
 * The install is by node identity (ADR-0010 rule 3): a kept node's instance and state move into the new graph, so a reverb off the
 * edit's path rings on. When the edit changes a node that is heard, the graph's output ducks (`Duck`, I4a decisions 7 to 9): it fades
 * to 0 once the build is ready, the install waits for the block edge after, and it fades back up. A graph that hasn't played a block
 * yet has nothing to duck. Plans whose ids can't be matched replace the graph whole, under the duck, and are counted
 * (`GraphBuilds.fallbacks`).
 */
export class InsertGraph {
  private graph: FxGraph | null = null
  private pending: PendingGraph | null = null
  private readonly kept = new KeptSets()
  private tempo = DEFAULT_TEMPO
  private readonly duck: Duck
  /** The running graph has played a block: an install that changes what is heard ducks. */
  private played = false
  /**
   * Whether what the owner hands the graph is all the way down now (an instrument's mix at the bottom of its own duck): then a node that
   * reads only the graph's input needs no fade at this install (`StageBuild.startFades`). Set once by an owner that has such an input.
   */
  inputSilent: () => boolean = () => false

  /**
   * Holds an install until the inputs of kept nodes it changes have faded down, and, when it ducks, the output with them
   * (`GraphBuild.gate`): both start when the gate is first asked. An install that neither ducks nor changes such an input goes at once.
   * A graph that hasn't played a block has nothing to duck or fade.
   */
  private gate(build: FxGraphBuild): boolean {
    if (!this.played) return true
    build.stage.fadeDown()
    if (!build.ducks) return build.stage.fadedDown
    if (this.duck.silent && build.stage.fadedDown) return true
    this.duck.down()
    return false
  }
  /** The return tracks the running graph's *Send* nodes feed, and the tracks its *Track audio* nodes read (`GraphPlan`). */
  sendTargets: string[] = []
  audioSources: string[] = []

  constructor(
    private readonly sampleRate: number,
    private readonly samples: SampleLookup,
    private readonly nonFinite: NonFiniteCount,
    private readonly builds: GraphBuilds,
  ) {
    this.duck = new Duck(sampleRate)
  }

  /** The graph that runs, null until the first build is installed. */
  get running(): FxGraph | null {
    return this.graph
  }

  /** A build is pending. */
  get building(): boolean {
    return this.pending !== null
  }

  /**
   * Builds a graph from `plan` in place of a pending build, if any (the latest command wins), over the running graph, and installs it
   * when it is ready, after the duck when it ducks: the new graph made, with the sets made since the build started, the running
   * graph's state moved over, then `onInstall`, then the swap (the running graph dropped), then `installed`. `failed` runs when placing
   * or installing it threw in a block (the running graph plays on).
   */
  build(plan: GraphPlan, onInstall?: () => void, installed?: () => void, failed?: () => void): void {
    const replaced = this.pending
    this.kept.clear()
    const running = this.graph
    const build = fxGraphBuild(plan, this.sampleRate, this.samples, running === null ? null : running.running())
    // The sets kept meanwhile are played onto what the build makes, a set a step, and those kept after at the install.
    build.replayFrom(this.kept)
    // Installed by identity, it may change a kept node's input, which fades down first whether or not the install ducks.
    if (build.ducks || build.identity) build.gate = () => this.gate(build)
    const pending: PendingGraph = new PendingGraph(
      build,
      () => {
        // The graph first, with the sets made since the build started and the running state moved over; then the owner's own
        // install, then the swap, and the output back up.
        const graph = new FxGraph(plan, this.sampleRate, this.samples, this.tempo, this.nonFinite, build)
        this.kept.playOnto(build.setTarget)
        if (running !== null && build.identity) graph.adopt(running, build)
        // A node made new over a running graph that has played fades its audio inputs in: what sounds enters no new state as a step.
        // Before the first block nothing sounds (a bounce's commands, the first install of a project): nothing fades.
        if (running !== null && this.played) build.stage.startFades(this.inputSilent())
        if (build.contradicted) this.builds.fallback()
        this.kept.clear()
        this.pending = null
        onInstall?.()
        this.graph = graph
        this.sendTargets = [...plan.sendTargets]
        this.audioSources = [...plan.audioSources]
        this.duck.up()
        installed?.()
      },
      (threw) => {
        // The running graph's targets forget this build's (a replacing build has already pointed its kept ones at its own), and the
        // inputs it faded down come back up.
        build.automation.detach()
        build.stage.fadeBack()
        if (this.pending !== pending) return
        this.pending = null
        this.kept.clear()
        this.duck.up()
        if (threw) failed?.()
      },
    )
    this.pending = pending
    // A build replaced while the output fades lets it come back up; this one turns it down again when it is ready.
    if (replaced !== null) this.duck.up()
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

  /** The running graph, whose effective values and power states `engine/watchParams` reports; one with nothing while none runs. */
  effective(): WatchedGraph {
    return this.graph ?? NO_EFFECTIVE
  }

  /**
   * The running graph's output for `frames` of `input` (`FxGraph.process`), through the duck, or null while none runs. While the duck
   * moves, what the graph's *Send* nodes hand to the return tracks goes through it too, frame by frame: every way out of the graph dips
   * as one (its taps are written by its owner from the output, after the duck).
   */
  process(input: Channels, frames: number, boards?: { sends?: SendSink; taps?: SignalTaps }): Channels | null {
    const graph = this.graph
    if (graph === null) return null
    const duck = this.duck
    if (duck.prepare(frames) && boards !== undefined) {
      const sends = boards.sends
      boards.sends = duck.sendsThrough(sends)
      const output = graph.process(input, frames, boards)
      boards.sends = sends
      duck.apply(output, frames)
      this.played = true
      return output
    }
    const output = graph.process(input, frames, boards)
    duck.apply(output, frames)
    this.played = true
    return output
  }
}

/** The value `setParam` keeps, handed on in an element. */
const KEPT_VALUE = new Float64Array(1)
