import type { WatchedGraph, GraphPlan } from '../instrument'
import type { TapBoard } from '../notefx'
import type { ArrangementClip, EndLayout, SendLevels } from '../project'
import type { LauncherStatus } from '../session'
import type { AudioBoard } from './audio-board'
import type { AudioTaps } from './audio-taps'
import type { ChannelStrip } from './channel-strip'
import type { ScheduledEvents } from './scheduled-events'

/**
 * The beats a `schedule` call covers, in one record the engine reuses: a double passed to a call that isn't inlined is
 * boxed, an allocation per call (see `BeatSpan`).
 */
export interface ScheduleRange {
  /** [from, to) on the clock the track follows: the render clock for an instrument track, the transport's for an audio track. */
  from: number
  to: number
  /** For an instrument track's clips, which follow the transport: whether it plays, and where the range falls on it. */
  playing: boolean
  /** Read only while `playing`. */
  transportFrom: number
  transportTo: number
}

/** Where in musical time a stretch of audio being rendered sits. */
export interface MixTiming {
  /** Transport beat at the first frame of the stretch. */
  readonly beat: number
  readonly beatsPerSample: number
}

/** What the engine hands a track to mix into: where the stretch sits in musical time, and the boards tracks share sound on. */
export interface MixContext {
  readonly timing: MixTiming
  /** Sends to return tracks go here; a return track reads its own slot as its input. */
  readonly sends: AudioBoard
  /** Members of a group bus add their output here; the bus reads its own slot as its input. */
  readonly outputs: AudioBoard
  /** Tracks write their sound here for Track audio nodes to read (the engine mixes the tracks they read from first). */
  readonly taps: AudioTaps
}

export type PlaybackMode = 'session' | 'arrangement'

/**
 * What the engine needs from any kind of track (instrument or audio): launching clips, scheduling their
 * events against the beat clock, and adding its audio to the mix. Each kind keeps its own clip type and
 * playback logic behind this.
 */
export interface PlayableTrack {
  /** Fader, pan, mute/solo and meter: everything between the insert graph and the output. */
  readonly strip: ChannelStrip
  /** The channels of its layout (ADR-0006 rule 5): what its insert graph outputs, its strip takes and, for a return or a group bus, its board slot holds. */
  readonly channels: number
  /**
   * A new layout, which rebuilds the insert graph (ADR-0010) from `fx`, its plan compiled from the graph as the project has it now at
   * the new width; the track takes the layout when the graph is installed, `onInstall` first (`setFx`).
   */
  setLayout(layout: EndLayout, fx: GraphPlan, onInstall?: () => void): void
  launchClip(clipId: string): void
  /** Launches the clip in scene slot `scene`, or stops the track if that slot is empty. */
  launchScene(scene: number): void
  /** Queues a stop at the next bar. */
  stopClip(): void
  /** Back to silence and an idle launcher (transport stopped). */
  reset(): void
  status(): LauncherStatus
  /** Replaces the track's arrangement regions (copies of session clips on the timeline). */
  setArrangement(clips: readonly ArrangementClip[]): void
  /** Which event source `schedule` follows: the session launchers or the arrangement timeline. */
  setMode(mode: PlaybackMode): void
  /**
   * Adds the events falling in `range` to `into`, each to be run at its beat's sample (`runEvent`, with the frame the engine gives it:
   * an audio track's as the engine plans the block, an instrument track's by the track itself as it renders, from its own list; I4a
   * decision 13). `board` is where tracks share the notes they produced in this range: a track writes its own and reads those of the
   * tracks it takes notes from (the engine runs those first).
   */
  schedule(range: ScheduleRange, board: TapBoard, into: ScheduledEvents): void
  /** Ids of the tracks this one takes notes from. */
  tapSources(): string[]
  /** Ids of the return tracks this one sends to, from its insert graph or its send knobs (the engine mixes it before them). */
  sendTargets(): string[]
  /** Ids of the tracks this one takes audio from with Track audio nodes (the engine mixes it after them). */
  audioSources(): string[]
  /** The project's tempo in BPM, handed on to the nodes of the track's patch and insert graph (the engine sets it when a track is added and whenever the tempo changes). */
  setTempo(bpm: number): void
  /** The beats in a bar, where a launch or a stop waits for (the engine sets it when a track is added and whenever the bar length changes). */
  setBeatsPerBar(beats: number): void
  /**
   * Replaces the insert graph with one made from its plan, built beside the running one and installed at a block's edge once built,
   * `onInstall` first (ADR-0010 rule 2; at once while the engine has no budget). Structural changes restart it (its tails are lost);
   * knob changes go through `setParam`.
   */
  setFx(fx: GraphPlan, onInstall?: () => void): void
  /** Forgets the track's pending builds: it is removed or replaced. */
  dropBuilds(): void
  /** Set by the engine: what happens when a build of a track that hasn't started fails (it is removed, as a failed add). */
  whenStartFails?: () => void
  /** Changes a parameter in the named graph (a set from outside: it ramps, ADR-0004 "Rates and smoothing" rule 4). Legacy commands without a graph visit both. */
  setParam(nodeId: string, paramId: string, value: number, graph?: 'patch' | 'fx' | 'notes'): void
  /** `setParam` with the value in `values[0]`, handed on in place: a stream of sets allocates nothing (a double passed to a call is boxed). */
  setParamAt(nodeId: string, paramId: string, values: Float64Array, graph?: 'patch' | 'fx' | 'notes'): void
  /**
   * A lane on a parameter stopping inside the coming block's planning horizon hands its value back: a ramp from `values[0]` to
   * `values[1]` after frame `values[2]`, whose frames the horizon's curve carries for its first `carry` frames (`peekAt`; up to
   * the next lane's frame or the horizon's end) and which, with no lane after it, runs on after.
   */
  handBackAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', values: Float64Array, carry: number): void
  /** The frames a parameter's running ramp plays `ahead` frames into the coming block, into `into[at, at + count)`; false when none runs. */
  peekAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', into: Float64Array, at: number, ahead: number, count: number): boolean
  /** `handBackAt` for a send knob. */
  sendHandBackAt(returnId: string, values: Float64Array, carry: number): void
  /** `peekAt` for a send knob. */
  sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean
  /** Changes a route's depth in the named graph, by its wire's id, without a rebuild (`track/setRouteDepth`), with the depth in `values[0]`; it ramps. */
  setRouteDepthAt(wireId: string, values: Float64Array, graph: 'patch' | 'fx'): void
  clearAutomation(): void
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array, graph: 'patch' | 'fx' | 'notes'): void
  setAutomationParam?(nodeId: string, paramId: string, value: number, graph: 'patch' | 'fx' | 'notes'): void
  setSample(nodeId: string, sampleId: string | null): void
  /** What the indicators in the track's patch and insert graph show right now, by node id (empty when there are none). */
  readouts(): Readonly<Record<string, number>>
  /** The instrument's patch, whose effective values and power states `engine/watchParams` reports; null for a track without an instrument. */
  effectivePatch(): WatchedGraph | null
  /** The insert graph, whose effective values and power states are reported too. */
  effectiveFx(): WatchedGraph
  /** The send knobs: how much of the track, after its fader, goes to each return track. A level set from outside ramps (`SendKnobs`). */
  setSends(sends: SendLevels): void
  /** Whether the track's send knobs are these returns, in this order, so `setSends` changes their levels in place. */
  sameSends(sends: SendLevels): boolean
  /**
   * Changes the level of one send knob the track already has to `values[index]`, in place (an automated send, every
   * stretch), and says whether it had it; when it hasn't, nothing changes and the caller goes through `setSends`.
   */
  setSendLevel(returnId: string, values: Float64Array, index: number): boolean
  /**
   * Adds `frames` samples of this track, through its insert graph and through its channel strip, into the buses, and
   * leaves its sound on the boards of `mix` for the tracks that send to or take audio from it.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void
}
