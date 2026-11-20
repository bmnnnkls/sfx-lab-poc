import { type Channels, MAX_BLOCK_FRAMES, type SendSink, type SignalTaps } from '../dsp'
import type { EffectiveSource, GraphPlan, NonFiniteCount } from '../instrument'
import { DEFAULT_END_LAYOUT, type EndLayout, endChannelsOf } from '../project'
import type { SampleLookup } from '../sample'
import type { LauncherStatus } from '../session'
import { ChannelStrip } from './channel-strip'
import type { GraphBuilds } from './graph-builds'
import { InsertGraph } from './insert-graph'
import type { MixContext, PlayableTrack, PlaybackMode } from './playable-track'

const IDLE: LauncherStatus = { playingClipId: null, startBeat: null, queued: null }

/**
 * What a return track and a group bus share: no clips, an input the engine sums for them (as wide as the bus's layout: its
 * board slot), an insert graph on it at that layout, its taps, and a strip. Each kind says where its input comes from and what
 * its send knobs do.
 */
export abstract class StereoBus implements PlayableTrack {
  readonly strip: ChannelStrip
  /** The insert graph, built beside the running one when a new plan comes (ADR-0010 rule 2). */
  private readonly fx: InsertGraph
  /** Used when nothing was summed (no board slot): the graph then runs on silence and its tail rings out, at the bus's channels. */
  private readonly silence: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  private readonly silenceMono: Channels = [this.silence[0] as Float32Array]
  /** The layout the running graph is compiled for, and the one the latest graph sent is (installed with it). */
  private layout: EndLayout
  private nextLayout: EndLayout
  /** The boards the insert graph sends to and reads from, handed to it in one object reused every block. */
  private readonly boards: { sends?: SendSink; taps?: SignalTaps } = { sends: undefined, taps: undefined }

  /** A bus with no insert graph yet: the engine builds the first one (`setFx`), and the bus is silent until it is installed. */
  constructor(
    protected readonly trackId: string,
    volume: number,
    protected readonly sampleRate: number,
    samples: SampleLookup,
    protected readonly nonFinite: NonFiniteCount,
    builds: GraphBuilds,
    layout: EndLayout = DEFAULT_END_LAYOUT,
  ) {
    this.layout = layout
    this.nextLayout = layout
    this.strip = new ChannelStrip(volume, sampleRate)
    this.fx = new InsertGraph(sampleRate, samples, nonFinite, builds)
  }

  readouts(): Readonly<Record<string, number>> {
    return this.fx.readouts()
  }

  effectivePatch(): null {
    return null
  }

  effectiveFx(): EffectiveSource {
    return this.fx.effective()
  }

  /** A bus has no clips to launch, so the bar length means nothing to it. */
  setBeatsPerBar(): void {}

  setTempo(bpm: number): void {
    this.fx.setTempo(bpm)
  }

  /** Builds the insert graph from `fx`, compiled for the latest layout, and installs it with that layout once built: `onInstall` first. */
  setFx(fx: GraphPlan, onInstall?: () => void): void {
    this.fx.build(
      fx,
      () => {
        this.layout = this.nextLayout
        onInstall?.()
      },
      undefined,
      // A track whose first graph fails can't start.
      () => {
        if (this.fx.running === null) this.whenStartFails?.()
      },
    )
  }

  /** What the engine does when the build of the first insert graph fails: the track can't start (it is removed). */
  whenStartFails?: () => void

  /** Forgets a pending build: the bus is gone. */
  dropBuilds(): void {
    this.fx.dropBuild()
  }

  /** The channels of the bus's layout: its board slot, its graph's input and output, and what its strip takes. */
  get channels(): number {
    return endChannelsOf(this.layout)
  }

  /** A new layout rebuilds the insert graph at its width (ADR-0010), from `fx`, its plan at the new width; the bus takes the layout when the graph is installed. */
  setLayout(layout: EndLayout, fx: GraphPlan, onInstall?: () => void): void {
    this.nextLayout = layout
    this.setFx(fx, onInstall)
  }

  clearAutomation(): void { this.fx.clearAutomation() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.fx.setAutomationCurve(nodeId, paramId, values) }

  setParam(nodeId: string, paramId: string, value: number): void {
    this.fx.setParam(nodeId, paramId, value)
  }

  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.fx.setParamAt(nodeId, paramId, values)
  }

  /** A bus has only its insert graph. */
  /** Only the insert graph has parameters. */
  handBackAt(nodeId: string, paramId: string, _graph: 'patch' | 'fx' | 'notes', values: Float64Array, carry: number): void {
    this.fx.handBackAt(nodeId, paramId, values, carry)
  }

  peekAt(nodeId: string, paramId: string, _graph: 'patch' | 'fx' | 'notes', into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.fx.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  setRouteDepthAt(wireId: string, values: Float64Array): void {
    this.fx.setRouteDepthAt(wireId, values)
  }

  setSample(nodeId: string, sampleId: string | null): void {
    this.fx.setSample(nodeId, sampleId)
  }

  abstract setSends(sends: Readonly<Record<string, number>>): void
  abstract sameSends(sends: Readonly<Record<string, number>>): boolean
  abstract sendHandBackAt(returnId: string, values: Float64Array, carry: number): void
  abstract sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean
  abstract setSendLevel(returnId: string, values: Float64Array, index: number): boolean

  launchClip(): void {}
  launchScene(): void {}
  stopClip(): void {}
  reset(): void {}

  /** Buses have no clips; the arrangement only touches the tracks that do. */
  setArrangement(_clips: readonly never[]): void {}
  setMode(_mode: PlaybackMode): void {}

  status(): LauncherStatus {
    return IDLE
  }

  /** A bus schedules nothing. */
  schedule(): void {}

  tapSources(): string[] {
    return []
  }

  sendTargets(): string[] {
    return this.fx.sendTargets
  }

  audioSources(): string[] {
    return this.fx.audioSources
  }

  /** What was summed for this bus in the `frames` of the stretch being mixed, if anything. */
  protected abstract input(mix: MixContext, frames: number): Channels | undefined

  /** Runs the input through the graph, writing the taps before and after it, and returns the result (its layout's channels); null while no graph runs. */
  protected process(frames: number, mix: MixContext): Channels | null {
    // Held whole until its insert graph is installed: no tap, no sound.
    if (this.fx.running === null) return null
    const input = this.input(mix, frames) ?? (this.channels === 1 ? this.silenceMono : this.silence)
    mix.taps.write(this.trackId, 0, input, frames)
    const boards = this.boards
    boards.sends = this.strip.sendsTo(mix.sends)
    boards.taps = mix.taps
    const signal = this.fx.process(input, frames, boards)
    if (signal === null) return null
    mix.taps.write(this.trackId, 1, signal, frames)
    return signal
  }

  abstract mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void
}
