import { type Channels, DEFAULT_TEMPO, type SendSink, type SignalTaps } from '../dsp'
import type { EffectiveDomain, Patch } from '../patch'
import type { SampleLookup } from '../sample'
import { Automation } from './automation'
import { type EffectiveSource, readStageEffective, stageEffectiveKeys } from './effective'
import { type RunningStage, instantiateStage, runStage, setStageSample, stageContext, stageReadouts } from './executor'
import { compileGraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'

/**
 * A track's insert graph, running: the track's sound goes in at `Track in` (what the track hands it: an instrument's channels,
 * one for a mono patch; an audio track's two), or a return track's sum at `Return in`, through whatever is wired up, and
 * what reaches `Track out` comes back at its owner's layout (`output` channels, two for a stereo one: a mono signal is heard in
 * both, a wider one is downmixed at `Track out`). Unlike an
 * instrument it keeps one copy of every node (no voices), so reverb tails and filter state carry on from block to
 * block, and a knob change keeps them.
 */
export class FxGraph implements EffectiveSource {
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
    patch: Patch,
    sampleRate: number,
    samples: SampleLookup,
    tempo = DEFAULT_TEMPO,
    /** Where the frames replaced at the output are counted; the engine passes its own, so a rebuilt graph keeps counting into the same total. */
    nonFinite: NonFiniteCount,
    /**
     * The channels the graph's owner hands `process` (ADR-0006 rule 4): what its *Track in* gives out on auto, worked out when the
     * graph is compiled. A track rebuilds its graph when its instrument's width changes; an input of another width still plays,
     * through *Track in*'s downmix or widening. Absent: one channel at a *Track in*, and a *Return in*, *Group in* or *Master in* of two.
     */
    private readonly handed?: number,
    /** The channels of the owner's layout: the graph's *Track out* and its output (ADR-0006 rule 5); two for a stereo owner. */
    readonly output = 2,
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    const plan = compileGraphPlan(patch, { sampleRate, ...(samples.infos ? { samples: samples.infos } : {}) }, handed, output)
    const buffers = new BufferPool(plan.graphFrames, 0, 0)
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    this.stage = instantiateStage(plan.stage, plan.buffers, buffers, stageContext(sampleRate, samples))
    this.automation = new Automation([[plan.stage, [this.stage]]], plan.buffers, buffers)
    this.out = buffers.channels(at(plan.out))
    this.sanitizeAt = plan.sanitize.flatMap(({ buffer }) => buffers.channels(at(buffer)))
    this.sinks = plan.stage.nodes.filter((node) => node.sink >= 0).map((node) => buffers.channels(at(node.sink)))
  }

  /** The channels the graph's owner hands `process`: one when it handed none. */
  get input(): number {
    return this.handed ?? 1
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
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
    return this.out
  }
}
