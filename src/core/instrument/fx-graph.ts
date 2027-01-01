import { type Channels, DEFAULT_TEMPO, type SendSink, type SignalTaps } from '../dsp'
import type { EffectiveDomain } from '../patch'
import type { SampleLookup } from '../sample'
import type { Automation } from './automation'
import { type EffectiveSource, readStageEffective, stageEffectiveKeys } from './effective'
import { walkGraph } from './dormancy'
import { type RunningStage, runStage, setStageSample, stageReadouts } from './executor'
import { type FxGraphBuild, type RunningGraph, fxGraphBuild } from './fx-graph-build'
import type { GraphPlan } from './plan'
import { GraphPower, NO_VOICES, type PowerSource } from './power'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'
import { scanEntry } from './silence'

/**
 * A track's insert graph, running, made from its plan (`compileGraphPlan`, compiled where its command is built, ADR-0010 rule 1;
 * `fxGraphFromPatch` compiles one for the tests and the harness): the track's sound goes in at `Track in` (what the track hands it: an instrument's channels,
 * one for a mono patch; an audio track's two), or a return track's sum at `Return in`, through whatever is wired up, and
 * what reaches `Track out` comes back at its owner's layout (`output` channels, two for a stereo one: a mono signal is heard in
 * both, a wider one is downmixed at `Track out`). Unlike an
 * instrument it keeps one copy of every node (no voices), so reverb tails and filter state carry on from block to
 * block, and a knob change keeps them.
 */
export class FxGraph implements EffectiveSource, PowerSource {
  private readonly stage: RunningStage
  private readonly automation: Automation
  /** The graph's output channels (the owner's layout), in the list `process` returns. */
  private readonly out: Channels
  /** Each sink's input, one view per channel. */
  private readonly sinks: ReadonlyArray<readonly Float32Array[]>
  /** The plan's sanitizing points, one view per channel (the track's output). */
  private readonly sanitizeAt: readonly Float32Array[]
  private readonly nonFinite: NonFiniteCount
  private tempo: number

  constructor(
    /**
     * The graph's plan, compiled for `sampleRate`, for the channels its owner hands `process` (ADR-0006 rule 4: what its *Track in*
     * gives out on auto) and for its owner's layout (its *Track out* and its output, ADR-0006 rule 5). The command builder sends it
     * again when an instrument's width changes; an input of another width still plays, through *Track in*'s downmix or widening.
     * Read, never changed: two graphs may be made from one plan. Kept: the next plan is matched with it (ADR-0010 rule 4).
     */
    readonly plan: GraphPlan,
    sampleRate: number,
    samples: SampleLookup,
    tempo = DEFAULT_TEMPO,
    /** Where the frames replaced at the output are counted; the engine passes its own, so a rebuilt graph keeps counting into the same total. */
    nonFinite: NonFiniteCount,
    /** The plan's instances, built in slices or at once (`fxGraphBuild`, ready; ADR-0010 rule 2). Without it the graph builds them here, at once. */
    built?: FxGraphBuild,
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    this.input = plan.input
    const build = built ?? fxGraphBuild(plan, sampleRate, samples).complete()
    if (!build.ready || build.plan !== plan) throw new Error('an insert graph made from a build of another plan, or from one not ready')
    // Everything is made by the build (its stage, its automation, its views): the graph only takes them. Made whole, its stage is never
    // settled: what only a settle reads goes now.
    if (!build.identity) build.stage.forget()
    this.stage = build.stage.running
    this.automation = build.automation
    const { out, sanitizeAt, sinks } = build.views
    this.out = out
    this.sanitizeAt = sanitizeAt
    this.sinks = sinks
  }

  /** The channels the graph's owner hands `process`, as its plan was compiled for: one when it was compiled for none. */
  readonly input: number

  /** The channels of the owner's layout, which `process` returns (two for a stereo owner). */
  get output(): number {
    return this.out.length
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
  }

  /** What a build installed over this graph reads of it (`FxGraphBuild`): its plan, its stage and its automation. */
  running(): RunningGraph {
    return { plan: this.plan, stage: this.stage, automation: this.automation }
  }

  /**
   * The install by identity (ADR-0010 rule 3), at a block's edge once `running`, the graph `build` was built over, has played its last
   * block: the stage takes over what its kept nodes don't share with the running ones (`StageBuild.adopt`), and the automation its
   * ramps (`Automation.adopt`). A reverb kept keeps its buffers: its instance is the running one.
   */
  adopt(running: FxGraph, build: FxGraphBuild): void {
    build.stage.adopt(build.sampled, build.storedSets)
    // The ordinary dormancy walk, at the adopt: what the kept nodes' states and the new plan's lists give holds from the first block.
    build.stage.adoptDormancy(null)
    this.automation.adopt(running.automation)
  }

  clearAutomation(): void { this.automation.clear() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.automation.set(nodeId, paramId, values) }

  /** A value set from outside (`track/setParam`, `master/setParam`, an override, a lane handing its value back): ramped over the parameter's `smoothMs` (`Automation.setParam`). */
  setParam(nodeId: string, paramId: string, value: number): void {
    this.automation.setParam(nodeId, paramId, value)
  }

  /** `setParam` with the value in `values[0]`, handed on in place (a double passed to a call is boxed). */
  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.automation.setParamAt(nodeId, paramId, values)
  }

  /** A route's depth, by its wire's id (`track/setRouteDepth`, `master/setRouteDepth`): ramped as a set is. */
  setRouteDepth(wireId: string, depth: number): void {
    this.automation.setRouteDepth(wireId, depth)
  }

  /** A lane stopping inside the coming block's planning horizon hands its value back: `Automation.handBackAt`. */
  handBackAt(nodeId: string, paramId: string, values: Float64Array, carry: number): void {
    this.automation.handBackAt(nodeId, paramId, values, carry)
  }

  /** The frames a running ramp of a parameter plays in the coming block: `Automation.peekAt`. */
  peekAt(nodeId: string, paramId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.automation.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  /** `setRouteDepth` with the depth in `values[0]`. */
  setRouteDepthAt(wireId: string, values: Float64Array): void {
    this.automation.setRouteDepthAt(wireId, values)
  }

  /** What the graph's indicators show right now, by node id. */
  readouts(): Record<string, number> {
    const found: Record<string, number> = {}
    stageReadouts(this.stage, found)
    return found
  }

  setSample(nodeId: string, sampleId: string | null): void {
    setStageSample(this.stage, nodeId, sampleId)
  }

  effectiveKeys(domain: EffectiveDomain, into: string[]): void {
    stageEffectiveKeys(this.stage, domain, into)
  }

  /** The parameters a wire moves, as the last block left them (`effective.ts`). */
  readEffective(into: Float32Array, offset: number): number {
    return readStageEffective(this.stage, into, offset)
  }

  /** The layout of the parts' power states (`power.ts`) and the stage as it reads it, worked out at the first `powerKeys` (or read). */
  private power: GraphPower | null = null
  private powerStages: readonly RunningStage[] = []

  private powerLayout(): GraphPower {
    if (this.power === null) {
      this.powerStages = [this.stage]
      this.power = new GraphPower(this.powerStages, null)
    }
    return this.power
  }

  /** The keys of the parts' power states: the nodes, then the module uses (`power.ts`). */
  powerKeys(domain: EffectiveDomain, into: string[]): void {
    this.powerLayout().keys([this.stage], null, domain, into)
  }

  /** The parts' power states after the last block (`power.ts`). Allocates nothing once the keys are known. */
  readPower(into: Uint8Array, offset: number): number {
    return this.powerLayout().read(this.powerStages, NO_VOICES, -1, into, offset)
  }

  /**
   * Runs `frames` samples (<= MAX_BLOCK_FRAMES) of `input` (the graph's `input` channels) through the graph and returns its shared
   * output channels (`output` of them). Send nodes add to the return tracks through `boards.sends`, Track audio nodes read other tracks through `boards.taps`.
   */
  process(input: Channels, frames: number, boards?: { sends?: SendSink; taps?: SignalTaps }): Channels {
    const context = this.stage.context
    context.frames = frames
    context.input = input
    context.sends = boards?.sends
    context.taps = boards?.taps
    context.tempo = this.tempo
    this.automation.run(frames)
    // The graph's entry, what its owner hands it, scanned for silence once a block before its nodes run (ADR-0008 rule 9): an effect
    // whose input is quiet counts its tail, and sleeps. Only where a node of the graph can.
    const silence = this.stage.silence
    if (silence !== null && frames > 0) scanEntry(silence, 0, input, frames)
    runStage(this.stage)

    const { out, sinks } = this
    // Each sink added into each output channel, in the sinks' order (a mono sink is heard in every channel). A sink is the graph's
    // *Track out*, which has the output's own count, so the channels meet one to one.
    for (let c = 0; c < out.length; c++) {
      const target = out[c] as Float32Array
      target.fill(0)
      for (let s = 0; s < sinks.length; s++) {
        const channels = sinks[s] as readonly Float32Array[]
        const from = (channels[c] ?? channels[0]) as Float32Array
        for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + (from[i] as number)
      }
    }
    // The track's output: what reaches the channel strip (or the next stage) is finite.
    const points = this.sanitizeAt
    let replaced = 0
    for (let p = 0; p < points.length; p++) replaced += sanitizeFrames(points[p] as Float32Array, frames)
    this.nonFinite.frames += replaced
    // At the block's end, its switches read: the dormancy walk, where due (`dormancy.ts`), applied from the next block's start.
    if (frames > 0) walkGraph(this.stage)
    return this.out
  }
}
