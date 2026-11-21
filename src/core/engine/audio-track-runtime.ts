import { type Channels, type SendSink, type SignalTaps } from '../dsp'
import { type EffectiveSource, type GraphPlan, MAX_BLOCK_FRAMES, type NonFiniteCount } from '../instrument'
import { type ArrangementClip, type AudioClip, DEFAULT_END_LAYOUT, type EndLayout, type SendLevels, endChannelsOf } from '../project'
import { type SampleLookup, frameCount } from '../sample'
import { AudioClipLauncher, type AudioEvent, type LauncherStatus } from '../session'
import { ArrangementAudio } from './arrangement-player'
import { CLIP_FADE_IN, CLIP_FADE_OUT, CLIP_GAIN, CLIP_LENGTH_BEATS, type Region, clipSettings, joinedPosition, readRegionAt, regionInto } from './audio-clip-playback'
import { ChannelStrip, SendKnobs } from './channel-strip'
import type { GraphBuilds } from './graph-builds'
import { InsertGraph } from './insert-graph'
import type { MixContext, MixTiming, PlayableTrack, PlaybackMode, ScheduleRange } from './playable-track'
import type { ScheduledEvents, ScheduledPayload, ScheduledTarget } from './scheduled-events'

/** A clip that stops (or is replaced) keeps sounding for this long, fading to silence, instead of cutting dead. */
const TAIL_SECONDS = 0.005

/** One clip as it is currently being read: one of two records the track reuses (`nextVoice`). */
interface Playing {
  clip: AudioClip
  /** The clip's numbers (`clipSettings`). */
  settings: Float64Array
  startBeat: number
  /**
   * Read position in sample frames, used only by clips that ignore tempo (`warp: 'off'`).
   * Negative until the first read, when it is set to the start of the clip's region, or, for an arrangement region
   * joined after its start (`joined`), to where the region is at that beat.
   */
  position: number
  /** Started after its timeline start (a seek or the loop's jump into it), so it reads from mid-region. */
  joined: boolean
}

/** What fades out after a clip stops or is replaced: one record the track reuses. */
interface Tail {
  voice: Playing
  framesLeft: number
  total: number
}

const voiceRecord = (): Playing => ({ clip: null as unknown as AudioClip, settings: new Float64Array(0), startBeat: 0, position: -1, joined: false })

/** Live, audio-thread counterpart of an audio Track: launcher plus the player that reads library samples. */
export class AudioTrackRuntime implements PlayableTrack, ScheduledTarget {
  readonly strip: ChannelStrip
  /** The layout the running insert graph is compiled for, and the one the latest graph sent is (installed with it). */
  private layout: EndLayout
  private nextLayout: EndLayout
  clips: readonly (AudioClip | null)[]
  private readonly launcher = new AudioClipLauncher()
  private readonly arrangement = new ArrangementAudio()
  private mode: PlaybackMode = 'session'
  private playing: Playing | null = null
  private tail: Tail | null = null
  /** The two records a playing clip and the one fading out are kept in, and the tail's: a start allocates nothing. */
  private readonly voices: readonly [Playing, Playing] = [voiceRecord(), voiceRecord()]
  private readonly tailRecord: Tail = { voice: this.voices[0], framesLeft: 0, total: 0 }
  private readonly tailFrames: number
  /** The region a read covers, and the position and value it reads (see `readRegionAt`), filled in place. */
  private readonly region: Region = { startPos: 0, endPos: 0 }
  private readonly read = new Float64Array(1)
  /** The insert graph, built beside the running one when a new plan comes (ADR-0010 rule 2). */
  private readonly fx: InsertGraph
  /** The send knobs, post-fader. */
  private readonly sendKnobs: SendKnobs
  /** The clip audio of the current stretch, before the insert graph: always two channels, a mono clip in both. */
  private readonly scratch: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  /** The clip audio as one signal for the track's tap (the average of its channels). */
  private readonly tapScratch: Channels = [new Float32Array(MAX_BLOCK_FRAMES)]
  /** The boards the insert graph sends to and reads from, handed to it in one object reused every block. */
  private readonly boards: { sends?: SendSink; taps?: SignalTaps } = { sends: undefined, taps: undefined }
  /** Held: no insert graph installed yet (ADR-0010 rule 2). Its clips keep their time, and nothing is heard or tapped. */
  private holding = true
  /** It rendered a block while held: a clip may be playing when it starts. Never with no budget, where the graph is there at once. */
  private heldBlocks = false
  /** Frames of the start's fade-in played; `tailFrames` when none runs. */
  private joined = 0
  /**
   * The block's clip audio is read into `scratch` as far as this frame (`playTo`): a start or a stop runs at its frame inside the
   * track's own playback (I4a decision 13), the insert graph over the whole block after it (`mixInto`).
   */
  private played = 0
  /** Where the block starts on the beat clock (the engine's, reused: `startBlock`), and where the stretch `playTo` reads starts. */
  private blockTiming: MixTiming | null = null
  private readonly partTiming = { beat: Number.NaN, beatsPerSample: Number.NaN }

  /**
   * A track with no insert graph yet: the engine builds the first one (`setFx`, its plan compiled for two channels in,
   * `AUDIO_TRACK_CHANNELS`, and the track's layout out). Until it is installed the track is held (ADR-0010 rule 2): its launches
   * and regions keep their time and its clips advance, so they start on their boundaries, but nothing is heard or tapped; at the
   * start what plays fades in over 5 ms.
   */
  constructor(
    private readonly trackId: string,
    clips: readonly (AudioClip | null)[],
    volume: number,
    private readonly samples: SampleLookup,
    private readonly sampleRate: number,
    nonFinite: NonFiniteCount,
    builds: GraphBuilds,
    layout: EndLayout = DEFAULT_END_LAYOUT,
  ) {
    this.layout = layout
    this.nextLayout = layout
    this.clips = clips
    for (const clip of clips) if (clip) clipSettings(clip)
    this.strip = new ChannelStrip(volume, sampleRate)
    this.sendKnobs = new SendKnobs(sampleRate)
    this.tailFrames = Math.max(1, Math.round(TAIL_SECONDS * sampleRate))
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

  setBeatsPerBar(beats: number): void {
    this.launcher.setQuantize(beats)
  }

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

  /** Forgets a pending build: the track is gone. */
  dropBuilds(): void {
    this.fx.dropBuild()
  }

  /** The channels of the track's layout: its graph's output and what its strip takes. */
  get channels(): number {
    return endChannelsOf(this.layout)
  }

  /** A new layout rebuilds the insert graph at its width (ADR-0010), from `fx`, its plan at the new width; the track takes the layout when the graph is installed. */
  setLayout(layout: EndLayout, fx: GraphPlan, onInstall?: () => void): void {
    this.nextLayout = layout
    this.setFx(fx, onInstall)
  }

  setSends(sends: SendLevels): void {
    this.sendKnobs.set(sends)
  }

  sameSends(sends: SendLevels): boolean {
    return this.sendKnobs.same(sends)
  }

  sendHandBackAt(returnId: string, values: Float64Array, carry: number): void {
    this.sendKnobs.handBackAt(returnId, values, carry)
  }

  sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.sendKnobs.peekAt(returnId, into, at, ahead, count)
  }

  setSendLevel(returnId: string, values: Float64Array, index: number): boolean {
    return this.sendKnobs.setLevel(returnId, values, index)
  }

  audioSources(): string[] {
    return this.fx.audioSources
  }

  sendTargets(): string[] {
    return [...new Set([...this.fx.sendTargets, ...this.sendKnobs.ids])]
  }

  clearAutomation(): void { this.fx.clearAutomation() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.fx.setAutomationCurve(nodeId, paramId, values) }

  setParam(nodeId: string, paramId: string, value: number): void {
    this.fx.setParam(nodeId, paramId, value)
  }

  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.fx.setParamAt(nodeId, paramId, values)
  }

  /** An audio track has only its insert graph. */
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

  setClips(clips: readonly (AudioClip | null)[]): void {
    this.clips = clips
    for (const clip of clips) if (clip) clipSettings(clip)
    this.launcher.syncClips(clips)
    // Edited settings (gain, trim, fades, loop…) apply to the clip that is sounding right now.
    if (this.playing) {
      const edited = clips.find((clip) => clip?.id === this.playing?.clip.id) ?? null
      if (edited) {
        this.playing.clip = edited
        this.playing.settings = clipSettings(edited)
      } else this.playing = null
    }
  }

  setArrangement(clips: readonly ArrangementClip[]): void {
    // The command carries every track's regions; this runtime plays only its own.
    this.arrangement.setRegions(clips.filter((clip) => clip.trackId === this.trackId))
  }

  /** Switches the event source; what the other one was playing fades out in a 5 ms tail. */
  setMode(mode: PlaybackMode): void {
    if (mode === this.mode) return
    this.mode = mode
    this.launcher.reset()
    this.arrangement.reset()
    this.fadeOutPlaying()
    this.playing = null
  }

  launchClip(clipId: string): void {
    const clip = this.clips.find((candidate) => candidate?.id === clipId)
    if (clip) this.launcher.launch(clip)
  }

  launchScene(scene: number): void {
    const clip = this.clips[scene]
    if (clip) this.launcher.launch(clip)
    else this.launcher.stop()
  }

  stopClip(): void {
    this.launcher.stop()
  }

  /** The arrangement's position jumped: what plays fades out, and the region under the new position starts there. */
  seekArrangement(): void {
    this.arrangement.reset()
    this.fadeOutPlaying()
    this.playing = null
  }

  reset(): void {
    this.stopped = false
    this.launcher.reset()
    this.arrangement.reset()
    this.fadeOutPlaying()
    this.playing = null
  }

  /** Exact next one-shot boundary, so automation also releases before any effect tail is mixed. */
  framesUntilEnd(timing: MixTiming): number {
    const voice = this.playing
    if (!voice || voice.clip.loop) return Infinity
    const clip = voice.clip
    const sample = this.samples.get(clip.sampleId)
    if (!sample) return Infinity
    const settings = voice.settings
    if (clip.warp === 'repitch') return Math.max(0, Math.ceil((settings[CLIP_LENGTH_BEATS]! - (timing.beat - voice.startBeat)) / timing.beatsPerSample - 1e-8))
    const region = this.region
    regionInto(settings, frameCount(sample), region)
    const position = voice.position
    const left = region.endPos - (position < 0 ? region.startPos : position)
    return Math.max(0, Math.ceil(left / (sample.sampleRate / this.sampleRate) - 1e-8))
  }
  /** Where the last clip stopped, while `stopped` (a number or undefined in one field would be boxed on every store). */
  private stopped = false
  private stoppedAt = 0
  finishClip(beat: number): void {
    this.playing = null
    this.stopped = true
    this.stoppedAt = beat
  }

  /** The clip sounding (`status().playingClipId`), without building the status. */
  playingClipId(): string | null {
    return this.playing?.clip.id ?? null
  }

  /** What is sounding (not just queued, and not a fading tail), so a finished one-shot stops showing as playing. */
  status(): LauncherStatus {
    return {
      ...(this.stopped && { stopBeat: this.stoppedAt }),
      playingClipId: this.playing?.clip.id ?? null,
      startBeat: this.playing?.startBeat ?? null,
      queued: this.launcher.queuedStatus(),
    }
  }

  tapSources(): string[] {
    return []
  }

  schedule(range: ScheduleRange, _board: unknown, into: ScheduledEvents): void {
    if (this.mode === 'arrangement') {
      const arrangement = this.arrangement
      const count = arrangement.collect(range)
      for (let i = 0; i < count; i++) into.add(this, arrangement.eventAt(i))
      return
    }
    const events = this.launcher.collect(range)
    for (let i = 0; i < events.length; i++) {
      const event = events[i] as AudioEvent
      into.add(this, event)
    }
  }

  /** Starts or stops a clip this track scheduled, at its sample: the clip audio before it is read first (`playTo`). */
  runEvent(event: ScheduledPayload, frame: number): void {
    this.playTo(frame)
    this.apply(event as AudioEvent)
  }

  /** A block starts, at `timing` (the engine's record, the same every block): its clip audio is read from its first frame (`playTo`). */
  startBlock(timing: MixTiming): void {
    this.blockTiming = timing
    this.played = 0
  }

  /**
   * Reads the clip audio of the block's frames from where it was read to (`played`) up to `frame` into `scratch`, at their place: what
   * fades out after a stop, then what plays, a one-shot ending inside them finished there. The engine calls it before a start or a stop
   * (`runEvent`) and before it asks where a one-shot ends (`framesUntilEnd`); `mixInto` reads the rest. Allocates nothing.
   */
  playTo(frame: number): void {
    const from = this.played
    const block = this.blockTiming
    if (frame <= from || block === null) return
    const frames = frame - from
    const timing = this.partTiming
    timing.beat = block.beat + from * block.beatsPerSample
    timing.beatsPerSample = block.beatsPerSample
    const scratch = this.scratch
    for (let c = 0; c < scratch.length; c++) (scratch[c] as Float32Array).fill(0, from, frame)
    if (this.tail) {
      const alive = this.mixVoice(this.tail.voice, from, frames, timing, this.tail)
      this.tail.framesLeft -= frames
      if (!alive || this.tail.framesLeft <= 0) this.tail = null
    }
    const remaining = this.framesUntilEnd(timing)
    if (this.playing && !this.mixVoice(this.playing, from, frames, timing)) this.finishClip(timing.beat + Math.min(frames, remaining) * timing.beatsPerSample)
    this.played = frame
  }

  private apply(event: AudioEvent): void {
    this.fadeOutPlaying()
    if (event.kind === 'stop') {
      this.stopped = true
      this.stoppedAt = event.beat
      this.playing = null
      return
    }
    this.stopped = false
    const voice = this.nextVoice()
    voice.clip = event.clip
    voice.settings = clipSettings(event.clip)
    // Each in its own branch: one number from either would be boxed.
    if (event.origin !== undefined) voice.startBeat = event.origin
    else voice.startBeat = event.beat
    voice.position = -1
    voice.joined = event.origin !== undefined && event.beat > event.origin
    this.playing = voice
  }

  /** The voice record a new clip can take: the one the tail isn't fading out (`playing` has just been handed to it, or is none). */
  private nextVoice(): Playing {
    const first = this.voices[0]
    return this.tail !== null && this.tail.voice === first ? this.voices[1] : first
  }

  /** Hands what is sounding over to a short fade-out, so whatever replaces it (or silence) starts without a click. */
  private fadeOutPlaying(): void {
    if (!this.playing) return
    const tail = this.tailRecord
    tail.voice = this.playing
    tail.framesLeft = this.tailFrames
    tail.total = this.tailFrames
    this.tail = tail
  }

  /**
   * The clip audio goes through the insert graph (which keeps ringing after the clip ends), then the fader, over the whole block: the
   * clip audio is read up to the block's end first (`playTo`), from where the block's starts and stops left it.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, { timing, sends, taps }: MixContext): void {
    this.blockTiming = timing
    this.playTo(frames)
    this.played = 0
    // Held until its insert graph is installed: its clips keep their time, unheard and untapped. At the start, what plays then
    // fades in over the tail's time, so the track joins it without a step from silence.
    if (this.fx.running === null) {
      this.heldBlocks = true
      return
    }
    if (this.holding) {
      this.holding = false
      this.joined = this.heldBlocks && (this.playing !== null || this.tail !== null) ? 0 : this.tailFrames
    }
    if (this.joined < this.tailFrames) this.fadeIn(frames)

    taps.write(this.trackId, 0, this.monoOfScratch(frames), frames)
    const gate = this.strip.sendsTo(sends)
    const boards = this.boards
    boards.sends = gate
    boards.taps = taps
    const signal = this.fx.process(this.scratch, frames, boards) as Channels
    taps.write(this.trackId, 1, signal, frames)
    this.strip.mixInto(left, right, offset, frames, signal)
    this.strip.sendAll(gate, this.sendKnobs, signal, frames)
  }

  /** The scratch's frames through the start's fade-in, `joined` of its `tailFrames` played. */
  private fadeIn(frames: number): void {
    const left = this.scratch[0] as Float32Array, right = this.scratch[1] as Float32Array
    const total = this.tailFrames
    let done = this.joined
    for (let i = 0; i < frames && done < total; i++, done++) {
      const gain = done / total
      left[i] = (left[i] as number) * gain
      right[i] = (right[i] as number) * gain
    }
    this.joined = done
  }

  /** The scratch as one signal, for what listens to the track's sound before its effects. */
  private monoOfScratch(frames: number): Channels {
    const left = this.scratch[0] as Float32Array, right = this.scratch[1] as Float32Array
    const tap = this.tapScratch[0] as Float32Array
    for (let i = 0; i < frames; i++) tap[i] = ((left[i] as number) + (right[i] as number)) / 2
    return this.tapScratch
  }

  /** Adds `frames` of `voice` to the scratch buffer from `offset`. Returns false once the clip has finished (a non-looping pass ended). */
  private mixVoice(voice: Playing, offset: number, frames: number, timing: MixTiming, tail?: Tail): boolean {
    const clip = voice.clip
    const sample = this.samples.get(clip.sampleId)
    if (!sample) return true // a sample that hasn't arrived yet just plays silence, then joins in phase

    const settings = voice.settings
    const region = this.region
    regionInto(settings, frameCount(sample), region)
    const startPos = region.startPos, endPos = region.endPos
    const regionLength = endPos - startPos
    const nativeSpeed = sample.sampleRate / this.sampleRate
    const loop = clip.loop
    if (voice.position < 0) voice.position = voice.joined ? joinedPosition(timing.beat - voice.startBeat, nativeSpeed / timing.beatsPerSample, region, loop) : startPos
    // Past a one-shot region's end: nothing left to play.
    if (voice.position < 0) return false

    // The fades at each end of a pass, worked out from the read position so a fade lasts the same sample time whatever the
    // tempo or warp; each capped at half the region, so they never overlap (`Math.min` written out: a tier that calls the
    // builtin boxes its result).
    const fadeInFrames = settings[CLIP_FADE_IN]! * sample.sampleRate
    const fadeOutFrames = settings[CLIP_FADE_OUT]! * sample.sampleRate
    const half = regionLength / 2
    const fadeIn = half < fadeInFrames ? half : half !== half ? half : fadeInFrames
    const fadeOut = half < fadeOutFrames ? half : half !== half ? half : fadeOutFrames
    const gain = settings[CLIP_GAIN]!
    const lengthBeats = settings[CLIP_LENGTH_BEATS]!
    const repitch = clip.warp === 'repitch'
    const beat = timing.beat, beatsPerSample = timing.beatsPerSample, startBeat = voice.startBeat
    const read = this.read
    const left = this.scratch[0] as Float32Array
    const right = this.scratch[1] as Float32Array
    for (let i = 0; i < frames; i++) {
      let position: number
      if (repitch) {
        // Derived from the beat clock rather than accumulated sample by sample, so the clip stays locked to the grid for
        // good: the played region stretched evenly over `lengthBeats`. The start frame is rounded to the nearest sample, so
        // it can be a hair early; that counts as the start (`Math.max(0, x)` written out: NaN stays NaN, −0 becomes 0).
        const since = beat + i * beatsPerSample - startBeat
        const beats = since > 0 ? since : since !== since ? since : 0
        if (!loop && beats >= lengthBeats) return false
        const phase = loop ? beats % lengthBeats : beats
        position = startPos + (phase / lengthBeats) * (endPos - startPos)
      } else {
        position = voice.position
        if (position >= endPos) {
          if (!loop) return false
          position = startPos + ((position - startPos) % regionLength)
        }
        voice.position = position + nativeSpeed
      }

      // `Math.max(0, Math.min(1, rising, falling))` written out; every result it gives, its own.
      const rising = fadeIn > 0 ? (position - startPos) / fadeIn : 1
      const falling = fadeOut > 0 ? (endPos - position) / fadeOut : 1
      let fade = 1
      if (rising < fade) fade = rising
      if (falling < fade) fade = falling
      if (rising !== rising || falling !== falling) fade = Number.NaN
      let level = gain * (fade > 0 ? fade : fade !== fade ? fade : 0)
      if (tail) {
        const remaining = tail.framesLeft - i
        if (remaining <= 0) return false
        level *= remaining / tail.total
      }
      // The position and level are worked out once and both channels read there (a mono sample's second is its first).
      read[0] = position
      readRegionAt(sample, 0, read, region, loop)
      left[offset + i] = (left[offset + i] as number) + read[0]! * level
      read[0] = position
      readRegionAt(sample, 1, read, region, loop)
      right[offset + i] = (right[offset + i] as number) + read[0]! * level
    }
    return true
  }
}
