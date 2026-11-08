import { DEFAULT_TEMPO, RIGHT, STEREO_FRAMES, type SendSink, type SignalTaps } from '../dsp'
import { FxGraph, MAX_BLOCK_FRAMES, type NonFiniteCount } from '../instrument'
import { type Patch, audioSources, sendTargets, trackInIsStereo } from '../patch'
import type { ArrangementClip, AudioClip, SendLevels } from '../project'
import { type SampleLookup, frameCount } from '../sample'
import { AudioClipLauncher, type AudioEvent, type LauncherStatus } from '../session'
import { ArrangementAudio } from './arrangement-player'
import { fadeGain, joinedPosition, readRegion, regionOf, repitchPosition } from './audio-clip-playback'
import { ChannelStrip, SendKnobs } from './channel-strip'
import type { MixContext, MixTiming, PlayableTrack, PlaybackMode, ScheduleRange } from './playable-track'
import type { ScheduledEvents, ScheduledPayload, ScheduledTarget } from './scheduled-events'

/** A clip that stops (or is replaced) keeps sounding for this long, fading to silence, instead of cutting dead. */
const TAIL_SECONDS = 0.005

/** One clip as it is currently being read. */
interface Playing {
  clip: AudioClip
  startBeat: number
  /**
   * Read position in sample frames, used only by clips that ignore tempo (`warp: 'off'`).
   * Negative until the first read, when it is set to the start of the clip's region, or, for an arrangement region
   * joined after its start (`joined`), to where the region is at that beat.
   */
  position: number
  /** Started after its timeline start (a seek or the loop's jump into it), so it reads from mid-region. */
  joined?: boolean
}

interface Tail {
  readonly voice: Playing
  framesLeft: number
  readonly total: number
}

/** Live, audio-thread counterpart of an audio Track: launcher plus the player that reads library samples. */
export class AudioTrackRuntime implements PlayableTrack, ScheduledTarget {
  readonly strip: ChannelStrip
  clips: readonly (AudioClip | null)[]
  private readonly launcher = new AudioClipLauncher()
  private readonly arrangement = new ArrangementAudio()
  private mode: PlaybackMode = 'session'
  private playing: Playing | null = null
  private tail: Tail | null = null
  private readonly tailFrames: number
  private fx: FxGraph
  private targets: string[]
  private sources: string[]
  /** The send knobs, post-fader. */
  private readonly sendKnobs = new SendKnobs()
  /**
   * The clip audio of the current stretch, before the insert graph. Mono (today's math, bit for bit) while the graph's
   * `Track in` is mono; planar stereo (`STEREO_FRAMES`, left then right) once it runs in stereo.
   */
  private scratch: Float32Array
  private stereo: boolean
  /** The stereo path's audio as one signal for the track's tap (the average of its channels). */
  private readonly tapScratch = new Float32Array(MAX_BLOCK_FRAMES)
  /** The boards the insert graph sends to and reads from, handed to it in one object reused every block. */
  private readonly boards: { sends?: SendSink; taps?: SignalTaps } = { sends: undefined, taps: undefined }
  private tempo = DEFAULT_TEMPO

  constructor(
    private readonly trackId: string,
    fx: Patch,
    clips: readonly (AudioClip | null)[],
    volume: number,
    private readonly samples: SampleLookup,
    private readonly sampleRate: number,
    private readonly nonFinite: NonFiniteCount,
  ) {
    this.clips = clips
    this.strip = new ChannelStrip(volume)
    this.tailFrames = Math.max(1, Math.round(TAIL_SECONDS * sampleRate))
    this.fx = new FxGraph(fx, sampleRate, samples, DEFAULT_TEMPO, nonFinite)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
    this.stereo = trackInIsStereo(fx)
    this.scratch = new Float32Array(this.stereo ? STEREO_FRAMES : MAX_BLOCK_FRAMES)
  }

  readouts(): Readonly<Record<string, number>> {
    return this.fx.readouts()
  }

  setBeatsPerBar(beats: number): void {
    this.launcher.setQuantize(beats)
  }

  setTempo(bpm: number): void {
    this.tempo = bpm
    this.fx.setTempo(bpm)
  }

  setFx(fx: Patch): void {
    this.fx = new FxGraph(fx, this.sampleRate, this.samples, this.tempo, this.nonFinite)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
    const stereo = trackInIsStereo(fx)
    if (stereo !== this.stereo) {
      this.stereo = stereo
      this.scratch = new Float32Array(stereo ? STEREO_FRAMES : MAX_BLOCK_FRAMES)
    }
  }

  setSends(sends: SendLevels): void {
    this.sendKnobs.set(sends)
  }

  setSendLevel(returnId: string, values: Float64Array, index: number): boolean {
    return this.sendKnobs.setLevel(returnId, values, index)
  }

  audioSources(): string[] {
    return this.sources
  }

  sendTargets(): string[] {
    return [...new Set([...this.targets, ...this.sendKnobs.ids])]
  }

  clearAutomation(): void { this.fx.clearAutomation() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.fx.setAutomationCurve(nodeId, paramId, values) }

  setParam(nodeId: string, paramId: string, value: number): void {
    this.fx.setParam(nodeId, paramId, value)
  }

  setSample(nodeId: string, sampleId: string | null): void {
    this.fx.setSample(nodeId, sampleId)
  }

  setClips(clips: readonly (AudioClip | null)[]): void {
    this.clips = clips
    this.launcher.syncClips(clips)
    // Edited settings (gain, trim, fades, loop…) apply to the clip that is sounding right now.
    if (this.playing) {
      const edited = clips.find((clip) => clip?.id === this.playing?.clip.id) ?? null
      this.playing = edited ? { ...this.playing, clip: edited } : null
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
    this.stoppedAt = undefined
    this.launcher.reset()
    this.arrangement.reset()
    this.fadeOutPlaying()
    this.playing = null
  }

  /** Exact next one-shot boundary, so automation also releases before any effect tail is mixed. */
  framesUntilEnd(timing: MixTiming): number {
    if (!this.playing || this.playing.clip.loop) return Infinity
    const { clip, startBeat, position } = this.playing
    const sample = this.samples.get(clip.sampleId)
    if (!sample) return Infinity
    if (clip.warp === 'repitch') return Math.max(0, Math.ceil((clip.lengthBeats - (timing.beat - startBeat)) / timing.beatsPerSample - 1e-8))
    const region = regionOf(clip.start, clip.end, frameCount(sample))
    const left = region.endPos - (position < 0 ? region.startPos : position)
    return Math.max(0, Math.ceil(left / (sample.sampleRate / this.sampleRate) - 1e-8))
  }
  private stoppedAt: number | undefined
  finishClip(beat: number): void { this.playing = null; this.stoppedAt = beat }

  /** The clip sounding (`status().playingClipId`), without building the status. */
  playingClipId(): string | null {
    return this.playing?.clip.id ?? null
  }

  /** What is sounding (not just queued, and not a fading tail), so a finished one-shot stops showing as playing. */
  status(): LauncherStatus {
    return {
      ...(this.stoppedAt !== undefined && { stopBeat: this.stoppedAt }),
      playingClipId: this.playing?.clip.id ?? null,
      startBeat: this.playing?.startBeat ?? null,
      queued: this.launcher.queuedStatus(),
    }
  }

  tapSources(): string[] {
    return []
  }

  schedule(range: ScheduleRange, _board: unknown, into: ScheduledEvents): void {
    const from = range.from, to = range.to
    const events = this.mode === 'arrangement' ? this.arrangement.collectEvents(from, to) : this.launcher.collectEvents(from, to)
    for (let i = 0; i < events.length; i++) {
      const event = events[i] as AudioEvent
      into.add(this, event)
    }
  }

  /** Starts or stops a clip this track scheduled, at its sample. */
  runEvent(event: ScheduledPayload): void {
    this.apply(event as AudioEvent)
  }

  private apply(event: AudioEvent): void {
    this.fadeOutPlaying()
    this.stoppedAt = event.kind === 'stop' ? event.beat : undefined
    this.playing = event.kind === 'start'
      ? { clip: event.clip, startBeat: event.origin ?? event.beat, position: -1, ...(event.origin !== undefined && event.beat > event.origin && { joined: true }) }
      : null
  }

  /** Hands what is sounding over to a short fade-out, so whatever replaces it (or silence) starts without a click. */
  private fadeOutPlaying(): void {
    if (this.playing) this.tail = { voice: this.playing, framesLeft: this.tailFrames, total: this.tailFrames }
  }

  /** The clip audio goes through the insert graph (which keeps ringing after the clip ends), then the fader. */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, { timing, sends, taps }: MixContext): void {
    this.scratch.fill(0, 0, frames)
    if (this.stereo) this.scratch.fill(0, RIGHT, RIGHT + frames)
    if (this.tail) {
      const alive = this.mixVoice(this.tail.voice, frames, timing, this.tail)
      this.tail.framesLeft -= frames
      if (!alive || this.tail.framesLeft <= 0) this.tail = null
    }
    const remaining = this.framesUntilEnd(timing)
    if (this.playing && !this.mixVoice(this.playing, frames, timing)) this.finishClip(timing.beat + Math.min(frames, remaining) * timing.beatsPerSample)

    taps.write(this.trackId, 0, this.stereo ? this.monoOfScratch(frames) : this.scratch, frames)
    const gate = this.strip.sendsTo(sends)
    const boards = this.boards
    boards.sends = gate
    boards.taps = taps
    const signal = this.fx.process(this.scratch, frames, boards)
    taps.write(this.trackId, 1, signal, frames)
    this.strip.mixInto(left, right, offset, frames, signal)
    this.strip.sendAll(gate, this.sendKnobs, signal, frames)
  }

  /** The stereo scratch as one signal, for what listens to the track's sound before its effects. */
  private monoOfScratch(frames: number): Float32Array {
    const { scratch, tapScratch } = this
    for (let i = 0; i < frames; i++) tapScratch[i] = ((scratch[i] ?? 0) + (scratch[RIGHT + i] ?? 0)) / 2
    return tapScratch
  }

  /** Adds `frames` of `voice` to the scratch buffer. Returns false once the clip has finished (a non-looping pass ended). */
  private mixVoice(voice: Playing, frames: number, timing: MixTiming, tail?: Tail): boolean {
    const sample = this.samples.get(voice.clip.sampleId)
    if (!sample) return true // a sample that hasn't arrived yet just plays silence, then joins in phase

    const { clip } = voice
    const region = regionOf(clip.start, clip.end, frameCount(sample))
    const regionLength = region.endPos - region.startPos
    const fadeInFrames = clip.fadeIn * sample.sampleRate
    const fadeOutFrames = clip.fadeOut * sample.sampleRate
    const gain = clip.gain
    const nativeSpeed = sample.sampleRate / this.sampleRate
    if (voice.position < 0) voice.position = voice.joined ? joinedPosition(timing.beat - voice.startBeat, nativeSpeed / timing.beatsPerSample, region, clip.loop) : region.startPos
    // Past a one-shot region's end: nothing left to play.
    if (voice.position < 0) return false

    for (let i = 0; i < frames; i++) {
      let position: number | null
      if (clip.warp === 'repitch') {
        position = repitchPosition(
          timing.beat + i * timing.beatsPerSample - voice.startBeat,
          clip.lengthBeats,
          clip.loop,
          region,
        )
      } else {
        position = voice.position
        if (position >= region.endPos) {
          position = clip.loop ? region.startPos + ((position - region.startPos) % regionLength) : null
        }
        if (position !== null) voice.position = position + nativeSpeed
      }
      if (position === null) return false

      let level = gain * fadeGain(position, region, fadeInFrames, fadeOutFrames)
      if (tail) {
        const remaining = tail.framesLeft - i
        if (remaining <= 0) return false
        level *= remaining / tail.total
      }
      // The position and level are worked out once; the stereo path reads both channels there.
      if (this.stereo) {
        this.scratch[i] = (this.scratch[i] ?? 0) + readRegion(sample, 0, position, region, clip.loop) * level
        this.scratch[RIGHT + i] = (this.scratch[RIGHT + i] ?? 0) + readRegion(sample, 1, position, region, clip.loop) * level
      } else {
        this.scratch[i] = (this.scratch[i] ?? 0) + readRegion(sample, 'mono', position, region, clip.loop) * level
      }
    }
    return true
  }
}
