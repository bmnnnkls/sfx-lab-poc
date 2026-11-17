import type { AutomationTrack, TimelineAutomation } from '../automation'
import type { ControlValue } from '../control'
import type { LiveNoteAddress } from './live-notes'
import type { ExpressionControl } from '../midi'
import type { Patch } from '../patch'
import type { TuningData } from '../tuning'
import type { ArrangementClip, AudioClip, Clip, EndLayout, SendLevels, VoiceSettings } from '../project'
import type { SampleData, SampleLoop } from '../sample'

/** What a count-in starts when it ends. */
export type CountInStart =
  | { readonly type: 'transport/play' }
  | { readonly type: 'clip/launch'; readonly trackId: string; readonly clipId: string }
  | { readonly type: 'scene/launch'; readonly scene: number; readonly trackIds?: readonly string[] }
  | { readonly type: 'arrangement/play'; readonly fromBeat?: number }

/** Everything the outside world can ask the engine to do. Plain data, safe to post across threads. */
export type EngineCommand =
  | { readonly type: 'automation/launch'; readonly owner: import('../control').ControlOwner; readonly slotId: string | null }
  /** `timeline`: what plays while the arrangement plays (absent: nothing). */
  | { readonly type: 'automation/configure'; readonly tracks: readonly AutomationTrack[]; readonly timeline?: TimelineAutomation }
  | { readonly type: 'automation/overrides'; readonly values: readonly ControlValue[]; readonly revision?: number }
  | { readonly type: 'track/noteOn'; readonly trackId: string; readonly note: LiveNoteAddress; readonly pitch: number; readonly velocity: number }
  | { readonly type: 'track/noteOff'; readonly trackId: string; readonly note: LiveNoteAddress }
  /** The keyboard's wheel, pressure or an unmapped CC on an instrument track, from `sourceId` on `channel` (0 to 15). */
  | { readonly type: 'track/expression'; readonly trackId: string; readonly sourceId: string; readonly channel: number; readonly control: ExpressionControl; readonly value: number }
  | { readonly type: 'notes/sustain'; readonly sourceId: string; readonly channel: number; readonly down: boolean }
  /** Disconnect, disable or destination change: cancels this source everywhere, including delayed notes. */
  | { readonly type: 'notes/releaseSource'; readonly sourceId: string; readonly channel?: number }
  /** Releases voices and cancels pending note events, retaining effect/envelope tails and clip playback. */
  | { readonly type: 'notes/panic' }
  /**
   * Which owner's modulated parameters the status reports (`EngineStatus.effective`): a track's, a group bus's or `master`'s,
   * or null for none. Not part of the project: a view that shows them asks while it is open.
   */
  | { readonly type: 'engine/watchParams'; readonly owner: string | null }
  | { readonly type: 'transport/play' }
  | { readonly type: 'transport/stop' }
  | { readonly type: 'transport/setTempo'; readonly bpm: number }
  /** Turns the click on or off, at `level` dB (−40 to 0). Not part of the project, so a bounce never has it. */
  | { readonly type: 'transport/metronome'; readonly on: boolean; readonly level: number }
  /**
   * From a stopped transport: clicks `bars` bars at the tempo, then runs `then` on the frame the count-in ends.
   * Launches in `then` are queued at once, so they show as waiting. While playing, or with 0 bars, `then` runs at once.
   */
  | { readonly type: 'transport/countIn'; readonly bars: number; readonly then: CountInStart }
  | { readonly type: 'arrangement/set'; readonly clips: readonly ArrangementClip[] }
  | { readonly type: 'arrangement/play'; readonly fromBeat?: number }
  | { readonly type: 'arrangement/stop' }
  /** The range arrangement playback repeats, or null for none; session playback ignores it. */
  | { readonly type: 'arrangement/setLoop'; readonly loop: { readonly from: number; readonly to: number } | null }
  | {
      readonly type: 'track/add'
      readonly kind: 'instrument'
      readonly trackId: string
      readonly patch: Patch
      readonly noteGraph: Patch
      readonly fx: Patch
      readonly clips: readonly (Clip | null)[]
      readonly volume: number
      readonly pan?: number
      /** The width of its graph's end, its strip and its board slot (ADR-0006 rule 5); absent is stereo. */
      readonly layout?: EndLayout
      readonly muted?: boolean
      readonly soloed?: boolean
      readonly voices: VoiceSettings
      /** How far the pitch wheel bends, in semitones either way; absent is 2. */
      readonly bendRange?: number
      /** The pitch each key plays (`core/tuning`: 128 entries, NaN for a key that plays nothing); absent is each key itself. */
      readonly tuning?: Float64Array
      /** Absent means nothing is sent. */
      readonly sends?: SendLevels
      /** The bus it sums into; absent = the master. */
      readonly output?: string
    }
  | {
      readonly type: 'track/add'
      readonly kind: 'audio'
      readonly trackId: string
      readonly fx: Patch
      /** Absent means nothing is sent. */
      readonly sends?: SendLevels
      readonly clips: readonly (AudioClip | null)[]
      readonly volume: number
      readonly pan?: number
      /** The width of its graph's end, its strip and its board slot (ADR-0006 rule 5); absent is stereo. */
      readonly layout?: EndLayout
      readonly muted?: boolean
      readonly soloed?: boolean
      readonly output?: string
    }
  | {
      readonly type: 'track/add'
      readonly kind: 'return'
      readonly trackId: string
      readonly fx: Patch
      readonly volume: number
      readonly pan?: number
      /** The width of its graph's end, its strip and its board slot (ADR-0006 rule 5); absent is stereo. */
      readonly layout?: EndLayout
      readonly muted?: boolean
      readonly soloed?: boolean
      readonly output?: string
    }
  | {
      /** A group's bus; `trackId` is the group's id. */
      readonly type: 'track/add'
      readonly kind: 'group'
      readonly trackId: string
      readonly fx: Patch
      readonly volume: number
      readonly pan?: number
      /** The width of its graph's end, its strip and its board slot (ADR-0006 rule 5); absent is stereo. */
      readonly layout?: EndLayout
      readonly muted?: boolean
      readonly soloed?: boolean
      /** Absent means nothing is sent. */
      readonly sends?: SendLevels
      /** The bus it sums into; absent = the master. */
      readonly output?: string
    }
  | { readonly type: 'track/remove'; readonly trackId: string }
  /** Where a track or a bus sums into: a bus (a group's id), or null for the master. */
  | { readonly type: 'track/setOutput'; readonly trackId: string; readonly output: string | null }
  | { readonly type: 'track/setPatch'; readonly trackId: string; readonly patch: Patch }
  | { readonly type: 'track/setFx'; readonly trackId: string; readonly graph: Patch }
  /** A new layout for a track, a return or a group's bus: its insert graph is built again at the new width, from `graph` (its graph as the project has it now). */
  | { readonly type: 'track/setLayout'; readonly trackId: string; readonly layout: EndLayout; readonly graph: Patch }
  | { readonly type: 'master/setFx'; readonly graph: Patch }
  | { readonly type: 'master/setParam'; readonly nodeId: string; readonly paramId: string; readonly value: number }
  | { readonly type: 'master/setSample'; readonly nodeId: string; readonly sampleId: string | null }
  /** A route's depth in the master graph, by its wire's id: written into its table in place, no rebuild (I2 decision 9). */
  | { readonly type: 'master/setRouteDepth'; readonly wireId: string; readonly depth: number }
  | { readonly type: 'track/setNoteGraph'; readonly trackId: string; readonly graph: Patch }
  | { readonly type: 'track/setVoices'; readonly trackId: string; readonly voices: VoiceSettings }
  | { readonly type: 'track/setBendRange'; readonly trackId: string; readonly bendRange: number }
  /** The track's table of pitches (`core/tuning`), or null for each key itself: heard from the next note, the notes that sound keep their pitch. */
  | { readonly type: 'track/setTuning'; readonly trackId: string; readonly tuning: Float64Array | null }
  /** A tuning file of the project, as `tuningDataOf` worked it out (`core/tuning`; its sorts and arrays are made by the sender), for the *Tuning* node; null forgets it. */
  | { readonly type: 'tuning/setFile'; readonly tuningId: string; readonly data: TuningData | null }
  | { readonly type: 'track/setClips'; readonly trackId: string; readonly clips: readonly (Clip | null)[] }
  | { readonly type: 'track/setAudioClips'; readonly trackId: string; readonly clips: readonly (AudioClip | null)[] }
  | { readonly type: 'track/setVolume'; readonly trackId: string; readonly volume: number }
  | { readonly type: 'track/setPan'; readonly trackId: string; readonly pan: number }
  | { readonly type: 'track/setMute'; readonly trackId: string; readonly muted: boolean }
  | { readonly type: 'track/setSolo'; readonly trackId: string; readonly soloed: boolean }
  | { readonly type: 'master/setVolume'; readonly volume: number }
  | { readonly type: 'track/setSends'; readonly trackId: string; readonly sends: SendLevels }
  | {
      readonly type: 'track/setParam'
      readonly graph?: 'patch' | 'fx' | 'notes'
      readonly trackId: string
      readonly nodeId: string
      readonly paramId: string
      readonly value: number
    }
  /** A route's depth in a track's patch or insert graph, by its wire's id: written into its table in place, no rebuild (I2 decision 9). */
  | { readonly type: 'track/setRouteDepth'; readonly graph: 'patch' | 'fx'; readonly trackId: string; readonly wireId: string; readonly depth: number }
  | {
      readonly type: 'track/setSample'
      readonly trackId: string
      readonly nodeId: string
      readonly sampleId: string | null
    }
  | { readonly type: 'track/stop'; readonly trackId: string }
  | {
      readonly type: 'track/audition'
      readonly trackId: string
      readonly pitch: number
      readonly velocity: number
    }
  | { readonly type: 'sample/add'; readonly sample: SampleData }
  | { readonly type: 'sample/remove'; readonly sampleId: string }
  /** Sets or clears a sample's loop (`SampleInfo.loop`); it may come before the sample's audio, and outlives it. */
  | { readonly type: 'sample/setLoop'; readonly sampleId: string; readonly loop: SampleLoop | null }
  /**
   * Sets a sample's file channel count (`SampleInfo.channels`), or forgets it (null) when the project no longer lists it: a
   * sampler's output has its sample's played count, worked out when a graph is compiled (ADR-0006), so it comes before the
   * graphs that play it and may come before the sample's audio. A sample the engine has no count for plays one channel.
   */
  | { readonly type: 'sample/setChannels'; readonly sampleId: string; readonly channels: number | null }
  /**
   * Auditions a sample straight to the master: the whole sample, or frames `from` up to `to`, once or (`loop`) until
   * stopped. Its position is reported in `EngineStatus.preview`.
   */
  | { readonly type: 'sample/preview'; readonly sampleId: string; readonly from?: number; readonly to?: number; readonly loop?: boolean }
  | { readonly type: 'sample/stopPreview' }
  | { readonly type: 'clip/launch'; readonly trackId: string; readonly clipId: string }
  /** Every track's clip in that scene; with `trackIds`, only those tracks' (a collapsed group's cell). */
  | { readonly type: 'scene/launch'; readonly scene: number; readonly trackIds?: readonly string[] }
