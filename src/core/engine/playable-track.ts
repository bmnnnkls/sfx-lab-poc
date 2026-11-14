import type { TapBoard } from '../notefx'
import type { Patch } from '../patch'
import type { ArrangementClip, SendLevels } from '../project'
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
   * Adds the events falling in `range` to `into`, each to be run at its beat's sample (the engine calls the track's
   * `runEvent` with it there). `board` is where tracks share the notes they produced in this range: a track writes its
   * own and reads those of the tracks it takes notes from (the engine runs those first).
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
  /** Replaces the insert graph. Structural changes restart it (its tails are lost); knob changes go through `setParam`. */
  setFx(fx: Patch): void
  /** Changes a parameter in the named graph. Legacy commands without a graph visit both. */
  setParam(nodeId: string, paramId: string, value: number, graph?: 'patch' | 'fx' | 'notes'): void
  /** Changes a route's depth in the named graph, by its wire's id, without a rebuild (`track/setRouteDepth`). */
  setRouteDepth(wireId: string, depth: number, graph: 'patch' | 'fx'): void
  clearAutomation(): void
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array, graph: 'patch' | 'fx' | 'notes'): void
  setAutomationParam?(nodeId: string, paramId: string, value: number, graph: 'patch' | 'fx' | 'notes'): void
  setSample(nodeId: string, sampleId: string | null): void
  /** What the indicators in the track's patch and insert graph show right now, by node id (empty when there are none). */
  readouts(): Readonly<Record<string, number>>
  /** The send knobs: how much of the track, after its fader, goes to each return track. */
  setSends(sends: SendLevels): void
  /**
   * Changes the level of one send knob the track already has to `values[index]`, in place (an automated send, every
   * stretch), and says whether it had it; when it hasn't, nothing changes and the caller goes through `setSends`.
   */
  setSendLevel(returnId: string, values: Float64Array, index: number): boolean
  /**
   * Adds `frames` samples of this track, through its insert graph and through its channel strip, into the stereo buses, and
   * leaves its sound on the boards of `mix` for the tracks that send to or take audio from it.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void
}
