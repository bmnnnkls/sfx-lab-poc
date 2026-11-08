import { DEFAULT_TEMPO, type SendSink, type SignalTaps } from '../dsp'
import type { Patch } from '../patch'
import type { SampleLookup } from '../sample'
import { Automation, type RunningStage, instantiateStage, runStage, setStageParam, setStageSample, stageContext, stageReadouts } from './executor'
import { compileGraphPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'

/**
 * A track's insert graph, running: the track's sound goes in at `Track in` (mono; a return track's stereo sum at
 * `Return in`), through whatever is wired up, and
 * what reaches `Track out` comes back as a stereo buffer (a mono signal is heard in both channels). Unlike an
 * instrument it keeps one copy of every node (no voices), so reverb tails and filter state carry on from block to
 * block, and a knob change keeps them.
 */
export class FxGraph {
  private readonly stage: RunningStage
  private readonly automation: Automation
  /** The graph's two-channel output buffer, whole: left first, then right (see `dsp/stereo.ts`). */
  private readonly out: Float32Array
  private readonly left: Float32Array
  private readonly right: Float32Array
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
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    const plan = compileGraphPlan(patch, { sampleRate })
    const buffers = new BufferPool(plan.graphFrames, 0, 0)
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    this.stage = instantiateStage(plan.stage, plan.buffers, buffers, new Uint8Array(plan.buffers.length), stageContext(sampleRate, samples))
    this.automation = new Automation([[plan.stage, [this.stage]]], plan.buffers, buffers)
    this.out = buffers.planar(at(plan.out))
    this.left = buffers.channel(at(plan.out), 0)
    this.right = buffers.channel(at(plan.out), 1)
    this.sanitizeAt = plan.sanitize.flatMap(({ buffer }) => buffers.channels(at(buffer)))
    this.sinks = plan.stage.nodes.filter((node) => node.sink >= 0).map((node) => buffers.channels(at(node.sink)))
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
  }

  clearAutomation(): void { this.automation.clear() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.automation.set(nodeId, paramId, values) }

  setParam(nodeId: string, paramId: string, value: number): void {
    setStageParam(this.stage, nodeId, paramId, value)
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

  /**
   * Runs `frames` samples (<= MAX_BLOCK_FRAMES) of `input` through the graph and returns the shared stereo output
   * buffer (left channel first, then right; see `dsp/stereo.ts`). Send nodes add to the return tracks through `boards.sends`, Track audio nodes read other tracks through `boards.taps`.
   */
  process(input: Float32Array, frames: number, boards?: { sends?: SendSink; taps?: SignalTaps }): Float32Array {
    const context = this.stage.context
    context.frames = frames
    context.input = input
    context.sends = boards?.sends
    context.taps = boards?.taps
    context.tempo = this.tempo
    runStage(this.stage)

    const { left, right, sinks } = this
    this.out.fill(0)
    // A mono sink is heard in both channels.
    for (let s = 0; s < sinks.length; s++) {
      const channels = sinks[s] as readonly Float32Array[]
      const l = channels[0] as Float32Array
      const r = (channels[1] ?? l) as Float32Array
      for (let i = 0; i < frames; i++) {
        left[i] = (left[i] as number) + (l[i] as number)
        right[i] = (right[i] as number) + (r[i] as number)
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
