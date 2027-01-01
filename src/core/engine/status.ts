import type { ControlValue } from '../control'
import type { LauncherStatus } from '../session'
import type { EffectiveStatus } from './effective-report'
import type { PowerStatus } from './power-report'
import type { PlaybackMode } from './playable-track'

export interface CountInStatus {
  readonly barsLeft: number
  readonly beat: number
}

/** Snapshot of engine state for display; produced by the engine, consumed by the UI. */
export interface EngineStatus {
  readonly tempo?: number
  readonly masterAutomation?: LauncherStatus
  readonly automationOverrides?: readonly ControlValue[]
  readonly automationOverrideRevision?: number
  readonly automation?: readonly ControlValue[]
  readonly playing: boolean
  /**
   * Set by the audio host, not the engine: the output device has fewer channels than the project's output layout asks for
   * (`maxChannelCount` is below the request, or the destination refused it), so the engine plays two channels and the destination
   * is left at its default, where the browser folds them to what the device has (ADR-0006 rule 5). Absent when the device takes it.
   */
  readonly outputDownmix?: boolean
  /**
   * While a count-in runs (the transport is stopped until it ends): the bars left to click, counting down (2, 1), and
   * where it is, from −(beats in a bar) × bars up to 0, which the recording clock runs on.
   */
  readonly countIn?: CountInStatus
  /** What the tracks follow: the session's launchers, or the arrangement's timeline. */
  readonly mode: PlaybackMode
  readonly beat: number
  /**
   * The transport's run, one more at every start and every seek while playing, and the arrangement loop's jumps within
   * it. A position on the timeline is `beat`; `beat + lap × loop length` only goes forward within a run.
   */
  readonly run?: number
  readonly lap?: number
  /** Loudest output sample (0..1) since the previous status snapshot. */
  readonly peak: number
  /**
   * Loudest sample (0..1) each track added to the output since the previous snapshot: after its fader, pan, mute and
   * solo, so it reads zero for a track that is not heard. Like `peak`, reading resets it.
   */
  readonly peaks: Readonly<Record<string, number>>
  /**
   * Samples replaced with 0 because they were NaN or infinite, at the voice sums, the shared stages' inputs, the instruments'
   * mixes, the tracks' outputs (the master's included), the send boards and the group buses' boards (as a return or a bus reads
   * its slot) and the master's input, added up since the engine was made. It counts per channel and per boundary: a
   * stereo frame counts 2, and a signal caught at two boundaries counts at both. A debug readout: reading does not
   * reset it, and rebuilding a patch or removing a track does not lose it.
   */
  readonly nonFinite: number
  /**
   * What the indicator nodes show, by track id (the master bus is `master`) and node id. A track with no indicator, and an indicator
   * in a voice while no voice sounds, are absent. Unlike peaks, reading does not reset anything: it is the latest value.
   */
  readonly readouts: Readonly<Record<string, Readonly<Record<string, number>>>>
  /**
   * While an owner is watched (`engine/watchParams`): the effective value of each of its graphs' parameters that has a binding or a
   * route, as one float array under keys the first report of each revision carries (ADR-0004 "Voices and visibility"). Absent
   * while nothing is watched. The engine hands over the same record every time, so a reader that keeps one copies it; the
   * worklet's post does.
   */
  readonly effective?: EffectiveStatus
  /** While an owner is watched (`engine/watchParams`): each of its parts' power state (I4b decision 24). Absent while nothing is watched. */
  readonly power?: PowerStatus
  readonly tracks: Readonly<Record<string, LauncherStatus>>
  /** The sample being auditioned and the frame it has reached; absent while nothing is. */
  readonly preview?: PreviewStatus
}

export interface PreviewStatus {
  readonly sampleId: string
  readonly frame: number
}
