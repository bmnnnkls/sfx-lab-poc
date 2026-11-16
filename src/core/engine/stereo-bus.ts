import { type Channels, DEFAULT_TEMPO, MAX_BLOCK_FRAMES, type SendSink, type SignalTaps } from '../dsp'
import { FxGraph, type NonFiniteCount } from '../instrument'
import { type Patch, audioSources, sendTargets } from '../patch'
import { DEFAULT_END_LAYOUT, type EndLayout, endChannelsOf } from '../project'
import type { SampleLookup } from '../sample'
import type { LauncherStatus } from '../session'
import { ChannelStrip } from './channel-strip'
import type { MixContext, PlayableTrack, PlaybackMode } from './playable-track'

const IDLE: LauncherStatus = { playingClipId: null, startBeat: null, queued: null }

/**
 * What a return track and a group bus share: no clips, an input the engine sums for them (as wide as the bus's layout: its
 * board slot), an insert graph on it at that layout, its taps, and a strip. Each kind says where its input comes from and what
 * its send knobs do.
 */
export abstract class StereoBus implements PlayableTrack {
  readonly strip: ChannelStrip
  private fx: FxGraph
  protected targets: string[]
  private sources: string[]
  /** Used when nothing was summed (no board slot): the graph then runs on silence and its tail rings out, at the bus's channels. */
  private readonly silence: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  private readonly silenceMono: Channels = [this.silence[0] as Float32Array]
  private layout: EndLayout
  private tempo = DEFAULT_TEMPO
  /** The boards the insert graph sends to and reads from, handed to it in one object reused every block. */
  private readonly boards: { sends?: SendSink; taps?: SignalTaps } = { sends: undefined, taps: undefined }

  constructor(
    protected readonly trackId: string,
    fx: Patch,
    volume: number,
    protected readonly sampleRate: number,
    private readonly samples: SampleLookup,
    protected readonly nonFinite: NonFiniteCount,
    layout: EndLayout = DEFAULT_END_LAYOUT,
  ) {
    this.layout = layout
    this.strip = new ChannelStrip(volume, sampleRate)
    this.fx = new FxGraph(fx, sampleRate, samples, DEFAULT_TEMPO, nonFinite, this.channels, this.channels)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
  }

  readouts(): Readonly<Record<string, number>> {
    return this.fx.readouts()
  }

  effectivePatch(): null {
    return null
  }

  effectiveFx(): FxGraph {
    return this.fx
  }

  /** A bus has no clips to launch, so the bar length means nothing to it. */
  setBeatsPerBar(): void {}

  setTempo(bpm: number): void {
    this.tempo = bpm
    this.fx.setTempo(bpm)
  }

  setFx(fx: Patch): void {
    this.fx = new FxGraph(fx, this.sampleRate, this.samples, this.tempo, this.nonFinite, this.channels, this.channels)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
  }

  /** The channels of the bus's layout: its board slot, its graph's input and output, and what its strip takes. */
  get channels(): number {
    return endChannelsOf(this.layout)
  }

  /** A new layout rebuilds the insert graph at its width (ADR-0010), from `fx`, the graph as the project has it now. */
  setLayout(layout: EndLayout, fx: Patch): void {
    this.layout = layout
    this.setFx(fx)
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
    return this.targets
  }

  audioSources(): string[] {
    return this.sources
  }

  /** What was summed for this bus in the `frames` of the stretch being mixed, if anything. */
  protected abstract input(mix: MixContext, frames: number): Channels | undefined

  /** Runs the input through the graph, writing the taps before and after it, and returns the result (its layout's channels). */
  protected process(frames: number, mix: MixContext): Channels {
    const input = this.input(mix, frames) ?? (this.channels === 1 ? this.silenceMono : this.silence)
    mix.taps.write(this.trackId, 0, input, frames)
    const boards = this.boards
    boards.sends = this.strip.sendsTo(mix.sends)
    boards.taps = mix.taps
    const signal = this.fx.process(input, frames, boards)
    mix.taps.write(this.trackId, 1, signal, frames)
    return signal
  }

  abstract mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void
}
