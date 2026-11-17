import { NoteControlGraph } from '../instrument'
import { DEFAULT_TEMPO, type SendSink, type SignalTaps, type TrackExpression } from '../dsp'
import { BEND_RANGE, type ExpressionControl, clampBendRange, createTrackExpression, expressionKey, expressionRange, restTrackExpression } from '../midi'
import { FxGraph, Instrument, type NonFiniteCount, VoiceRun } from '../instrument'
import { type GraphSpan, NoteGraph, type NoteTap, type TapBoard } from '../notefx'
import { DEFAULT_BEATS_PER_BAR } from '../shared'
import { type Patch, audioSources, sendTargets, setNodeParam, setNodeSample, withRouteDepth } from '../patch'
import { PatchSets } from './patch-sets'
import { type ArrangementClip, type Clip, DEFAULT_END_LAYOUT, type EndLayout, type SendLevels, type VoiceSettings, endChannelsOf } from '../project'
import type { SampleLookup } from '../sample'
import { type BeatSpan, BeatSpanRecord, ClipLauncher, type LauncherStatus, type NoteEvent, type NoteScope } from '../session'
import { ArrangementNotes } from './arrangement-player'
import type { PlaybackMode } from './playable-track'
import { LiveNotes, clipSource, type LiveNoteAddress } from './live-notes'
import { ChannelStrip, SendKnobs } from './channel-strip'
import type { MixContext, PlayableTrack, ScheduleRange } from './playable-track'
import type { ScheduledEvents, ScheduledPayload, ScheduledTarget } from './scheduled-events'

/** How long an audition note sounds before it is released. */
const AUDITION_SECONDS = 0.3
const EMPTY_EVENTS: NoteEvent[] = []

/**
 * Each kind of control's range, minimum then maximum: the wheel's, pressure's, a CC's (which doesn't depend on its number).
 * Read once (`expressionRange` makes a record per call), into a typed array: an element is a double, where a bound read from
 * a record could be a small integer, and a value that is either would be boxed.
 */
const EXPRESSION_RANGES = Float64Array.from([expressionRange('pitchBend'), expressionRange('pressure'), expressionRange({ cc: 0 })].flatMap(({ min, max }) => [min, max]))

/** Who set a control last: one record per control, changed in place by later sets. */
interface ExpressionWriter {
  sourceId: string
  channel: number
}

/** Live, audio-thread counterpart of a project Track: voice + clip player + level. */
export class TrackRuntime implements PlayableTrack, ScheduledTarget {
  private readonly launcher: ClipLauncher
  private readonly arrangement: ArrangementNotes
  private mode: PlaybackMode = 'session'
  private readonly live = new LiveNotes()
  private cancellations: (NoteScope | undefined)[] = []
  private readonly graph = new NoteGraph()
  private noteControls?: NoteControlGraph
  readonly strip: ChannelStrip
  private layout: EndLayout
  clips: readonly (Clip | null)[]
  private instrument: Instrument
  /** Compiled for the instrument's channels (`FxGraph.input`), so it is built again when an edit of the instrument changes them. */
  private fx: FxGraph
  /**
   * The insert graph as last given (with the samples `setSample` gave its nodes since written in), and what `setParam` and
   * `setRouteDepth` gave it since: a rebuild for the instrument's width plays them.
   */
  private fxPatch: Patch
  private fxSets: PatchSets
  private targets: string[]
  private sources: string[]
  /** The send knobs, post-fader. */
  private readonly sendKnobs: SendKnobs
  private audition: { pitch: number; framesLeft: number } | null = null
  /** Kept here as well, since the instrument and the insert graph are rebuilt by edits and must start with it. */
  private tempo = DEFAULT_TEMPO
  /**
   * The keyboard's wheel, pressure and CCs on this track, handed to every instrument built for it, so a patch edit keeps
   * them. Each control remembers the source and channel that set it last, so a source's release puts back only its own.
   */
  private readonly expression: TrackExpression
  private readonly expressionWriters = new Map<string, ExpressionWriter>()
  /**
   * The run's note-on counter and where its last note's pitch is (ADR-0012 rule 1, ADR-0007 rule 2), handed to every instrument
   * built for the track as the expression is, so a rebuild keeps them; `newRun` puts them back.
   */
  private readonly run = new VoiceRun()
  /** `expressionKey` of each CC, made the first time the CC is set. */
  private readonly ccKeys: string[] = []
  /** The value `express` hands to `expressAt`. */
  private readonly expressionValue = new Float64Array(1)
  private beatOrigin = 0
  private readonly tap: NoteTap = { clip: EMPTY_EVENTS, out: EMPTY_EVENTS }
  /** The boards the insert graph sends to and reads from, handed to it in one object reused every block. */
  private readonly boards: { sends?: SendSink; taps?: SignalTaps } = { sends: undefined, taps: undefined }
  /** The transport's range handed to the clips, and the render clock's to the note graph, reused (see `BeatSpan`). */
  private readonly clipSpan: BeatSpan = new BeatSpanRecord()
  private readonly graphSpan: GraphSpan = { from: Number.NaN, to: Number.NaN, origin: 0 }
  /**
   * What `setParam` and `setRouteDepth` gave the patch since it was built, written into it when the instrument is built again.
   * Until then `patch` lags them: only `setVoices` reads it, after `applyTo`; anything else that reads it must apply them first.
   * A sample set since is written into `patch` itself (`setSample`).
   */
  private sets: PatchSets
  /** A value handed to `sets` (a double passed to a call is boxed). */
  private readonly setValue = new Float64Array(1)
  /** The helper graph's values go to the note graph through this, bound once (no closure per block). */
  private readonly setNoteParam = (nodeId: string, paramId: string, value: number): void => this.graph.setParam(nodeId, paramId, value)

  constructor(
    private readonly trackId: string,
    private patch: Patch,
    noteGraph: Patch,
    fx: Patch,
    clips: readonly (Clip | null)[],
    volume: number,
    private voices: VoiceSettings,
    private readonly sampleRate: number,
    private readonly samples: SampleLookup,
    bendRange: number = BEND_RANGE.default,
    /** The engine's running total of frames replaced at the stage boundaries; every instrument and graph built here adds to it. */
    private readonly nonFinite: NonFiniteCount,
    layout: EndLayout = DEFAULT_END_LAYOUT,
    /** The pitch each key plays (`track/setTuning`); each key itself when not given. */
    private tuning?: Float64Array,
  ) {
    this.layout = layout
    this.launcher = new ClipLauncher(DEFAULT_BEATS_PER_BAR, clipSource(trackId))
    this.arrangement = new ArrangementNotes(clipSource(trackId))
    this.expression = createTrackExpression(bendRange)
    this.instrument = this.buildInstrument(patch, DEFAULT_TEMPO)
    this.sets = new PatchSets(patch)
    this.fxPatch = fx
    this.fxSets = new PatchSets(fx)
    this.fx = new FxGraph(fx, sampleRate, samples, DEFAULT_TEMPO, nonFinite, this.instrument.output.length, this.channels)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
    this.clips = clips
    this.strip = new ChannelStrip(volume, sampleRate)
    this.sendKnobs = new SendKnobs(sampleRate)
    this.graph.sync(noteGraph)
  }

  /** Replaces the note graph. Knob changes keep running state; structural changes restart it. */
  setNoteGraph(graph: Patch): boolean {
    return this.graph.sync(graph)
  }

  noteOn(note: LiveNoteAddress, pitch: number, velocity: number): void { this.live.noteOn(note, pitch, velocity) }
  noteOff(note: LiveNoteAddress): void { this.live.noteOff(note) }
  sustain(sourceId: string, channel: number, down: boolean): void { this.live.sustain(sourceId, channel, down) }

  /** Sets one of the keyboard's controls from the next block on, clamped to its range. */
  express(sourceId: string, channel: number, control: ExpressionControl, value: number): void {
    const io = this.expressionValue
    io[0] = value
    this.expressAt(sourceId, channel, control, io)
  }

  /**
   * `express` with the value in `io[0]`: a lane sets it every frame and a keyboard every block, so it is handed on in
   * place (a double passed to a call that isn't inlined is boxed). Allocates nothing once each control has been set.
   */
  expressAt(sourceId: string, channel: number, control: ExpressionControl, io: Float64Array): void {
    const value = io[0]!
    if (!Number.isFinite(value)) return
    const at = control === 'pitchBend' ? 0 : control === 'pressure' ? 2 : 4
    const min = EXPRESSION_RANGES[at]!, max = EXPRESSION_RANGES[at + 1]!
    // `Math.min(max, Math.max(min, value))` written out (a tier that calls the builtins boxes their result); `<=` gives the
    // bound itself for a value equal to it, as `Math.max` gives +0 for −0 at a bound of 0.
    const clamped = value <= min ? min : value >= max ? max : value
    if (control === 'pitchBend') this.expression.bend = clamped
    else if (control === 'pressure') this.expression.pressure = clamped
    else this.expression.cc[control.cc] = clamped
    const key = control === 'pitchBend' || control === 'pressure' ? control : (this.ccKeys[control.cc] ??= expressionKey(control))
    const writer = this.expressionWriters.get(key)
    // Changed in place: a `set` of a key already there keeps its place in the map, so the order a release walks is the same.
    if (writer) {
      writer.sourceId = sourceId
      writer.channel = channel
    } else this.expressionWriters.set(key, { sourceId, channel })
  }

  /** Puts back at rest what `sourceId` (on `channel`, or any) set last, or everything without a source. */
  restExpression(sourceId?: string, channel?: number): void {
    if (sourceId === undefined) {
      restTrackExpression(this.expression)
      this.expressionWriters.clear()
      return
    }
    for (const [key, writer] of this.expressionWriters) {
      if (writer.sourceId !== sourceId || (channel !== undefined && writer.channel !== channel)) continue
      this.expressionWriters.delete(key)
      if (key === 'pitchBend') this.expression.bend = 0
      else if (key === 'pressure') this.expression.pressure = 0
      else this.expression.cc[Number(key.slice(3))] = 0
    }
  }

  setBendRange(range: number): void {
    this.expression.bendRange = clampBendRange(range)
  }

  /** What the keyboard is doing to this track now (tests, readouts). */
  expressionNow(): Readonly<TrackExpression> {
    return this.expression
  }

  /** Cancel ownership even when the graph has no connected source/sink. */
  cancelNotes(scope?: NoteScope): void {
    this.live.clear(scope)
    this.graph.cancel(scope)
    this.cancellations.push(scope)
    this.instrument.allNotesOff(scope)
    if (!scope) this.audition = null
  }

  setBeatsPerBar(beats: number): void {
    this.launcher.setQuantize(beats)
  }

  setTempo(bpm: number): void {
    this.tempo = bpm
    this.instrument.setTempo(bpm)
    this.fx.setTempo(bpm)
  }

  setFx(fx: Patch): void {
    this.fxPatch = fx
    this.fxSets = new PatchSets(fx)
    this.fx = new FxGraph(fx, this.sampleRate, this.samples, this.tempo, this.nonFinite, this.instrument.output.length, this.channels)
    this.targets = sendTargets(fx)
    this.sources = audioSources(fx)
  }

  /** The channels of the track's layout: its graph's output and what its strip takes. */
  get channels(): number {
    return endChannelsOf(this.layout)
  }

  /** A new layout rebuilds the insert graph at its width (ADR-0010), from `fx`, the graph as the project has it now. */
  setLayout(layout: EndLayout, fx: Patch): void {
    this.layout = layout
    this.setFx(fx)
  }

  /**
   * The insert graph's *Track in* gives out what the instrument makes (ADR-0006 rule 4), worked out when the graph is compiled: an
   * instrument of other channels than the graph was compiled for builds the graph again, with the values set on it since.
   */
  private matchFx(): void {
    if (this.fx.input === this.instrument.output.length) return
    this.fxPatch = this.fxSets.applyTo(this.fxPatch)
    this.fx = new FxGraph(this.fxPatch, this.sampleRate, this.samples, this.tempo, this.nonFinite, this.instrument.output.length, this.channels)
  }

  setSends(sends: SendLevels): void {
    this.sendKnobs.set(sends)
  }

  sameSends(sends: SendLevels): boolean {
    return this.sendKnobs.same(sends)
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

  tapSources(): string[] {
    return this.graph.tapSources()
  }

  /** An instrument of the track's voice settings, its expression and its run. */
  private buildInstrument(patch: Patch, tempo: number): Instrument {
    const instrument = new Instrument(patch, this.sampleRate, this.voices, this.samples, tempo, this.expression, this.nonFinite, this.run)
    instrument.setVoiceSettings(this.voices)
    instrument.setTuning(this.tuning)
    return instrument
  }

  /** The table of pitches the track's keys play (undefined: each key itself), kept for the instruments built after this one. */
  setTuning(table: Float64Array | undefined): void {
    this.tuning = table
    this.instrument.setTuning(table)
  }

  setPatch(patch: Patch): void {
    this.audition = null
    this.patch = patch
    this.sets = new PatchSets(patch)
    this.instrument = this.buildInstrument(patch, this.tempo)
    this.matchFx()
  }

  /**
   * A change of the count, of the unison's lanes, or, with more than one lane, of its spread across 0 is structural (ADR-0010; decision
   * 8): it rebuilds the instrument, from the patch with the values and samples set since, and returns true, so the engine ends the
   * track's notes. With one lane the spread changes nothing the instrument is built with (it sums no lanes), so it never rebuilds. Any
   * other setting (mode, priority, glide, detune, blend, spread on one side of 0) is set on the running pool, heard from the next
   * note or block, and the sounding voices go on.
   */
  setVoices(settings: VoiceSettings): boolean {
    const before = this.voices
    this.voices = settings
    const rebuilds =
      settings.count !== before.count ||
      settings.unison.lanes !== before.unison.lanes ||
      (settings.unison.lanes > 1 && (settings.unison.spread > 0) !== (before.unison.spread > 0))
    if (!rebuilds) {
      this.instrument.setVoiceSettings(settings)
      return false
    }
    this.audition = null
    // The values set since the patch was given are played by the new instrument too.
    this.patch = this.sets.applyTo(this.patch)
    this.instrument = this.buildInstrument(this.patch, this.tempo)
    this.matchFx()
    return true
  }

  /** A new run of the transport (ADR-0012 rule 1): the note-on counter at 0, and no last note to glide from. */
  newRun(): void {
    this.run.restart()
  }

  setClips(clips: readonly (Clip | null)[]): void {
    this.clips = clips
    this.launcher.syncClips(clips)
  }

  setAutomationNoteGraph(patch?: Patch): void {
    if (!patch) this.noteControls = undefined
    else if (!this.noteControls?.sync(patch)) this.noteControls = new NoteControlGraph(patch, this.sampleRate)
  }

  get hasNoteControls(): boolean { return this.noteControls?.clocked === true }

  setAutomationParam(nodeId: string, paramId: string, value: number, graph: 'patch' | 'fx' | 'notes'): void {
    if (graph === 'notes') { this.graph.setParam(nodeId, paramId, value); this.noteControls?.setParam(nodeId, paramId, value) }
    else if (graph === 'patch') this.instrument.setParam(nodeId, paramId, value)
    else this.fx.setParam(nodeId, paramId, value)
  }

  /**
   * A lane's value for a note-graph parameter, in `io[0]`, as `setAutomationParam(…, 'notes')` sets it: written every
   * frame at sample cadence, so it is handed on in place (a double passed to a call is boxed).
   */
  setNoteParamAt(nodeId: string, paramId: string, io: Float64Array): void {
    this.graph.setParamAt(nodeId, paramId, io)
    // A helper graph without nodes has nothing to set (and the call would box the value).
    if (this.noteControls?.clocked) this.noteControls.setParam(nodeId, paramId, io[0]!)
  }

  clearAutomation(): void { this.fx.clearAutomation(); this.instrument.clearAutomation() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array, graph: 'patch' | 'fx' | 'notes'): void {
    if (graph === 'patch') this.instrument.setAutomationCurve(nodeId, paramId, values)
    else if (graph === 'fx') this.fx.setAutomationCurve(nodeId, paramId, values)
    else this.graph.setParam(nodeId, paramId, values[0]!)
  }

  setParam(nodeId: string, paramId: string, value: number, graph?: 'patch' | 'fx' | 'notes'): void {
    const io = this.setValue
    io[0] = value
    this.setParamAt(nodeId, paramId, io, graph)
  }

  setParamAt(nodeId: string, paramId: string, values: Float64Array, graph?: 'patch' | 'fx' | 'notes'): void {
    if (graph === 'notes') {
      const value = values[0] as number
      this.graph.setParam(nodeId, paramId, value)
      this.noteControls?.setParam(nodeId, paramId, value)
      return
    }
    if (graph !== 'fx') {
      // Kept beside the patch (no new patch per set; `patch` lags it until `setVoices`), so a rebuild for another voice count plays it.
      if (!this.sets.setParam(nodeId, paramId, values, 0)) this.patch = setNodeParam(this.patch, nodeId, paramId, values[0] as number)
      this.instrument.setParamAt(nodeId, paramId, values)
    }
    if (graph !== 'patch') {
      // Kept beside the insert graph too, so a rebuild for another instrument width plays it (a node it doesn't have keeps nothing).
      this.fxSets.setParam(nodeId, paramId, values, 0)
      this.fx.setParamAt(nodeId, paramId, values)
    }
  }

  handBackAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', values: Float64Array, carry: number): void {
    if (graph === 'patch') this.instrument.handBackAt(nodeId, paramId, values, carry)
    else if (graph === 'fx') this.fx.handBackAt(nodeId, paramId, values, carry)
  }

  peekAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', into: Float64Array, at: number, ahead: number, count: number): boolean {
    if (graph === 'patch') return this.instrument.peekAt(nodeId, paramId, into, at, ahead, count)
    return graph === 'fx' && this.fx.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  sendHandBackAt(returnId: string, values: Float64Array, carry: number): void {
    this.sendKnobs.handBackAt(returnId, values, carry)
  }

  sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.sendKnobs.peekAt(returnId, into, at, ahead, count)
  }

  setRouteDepthAt(wireId: string, values: Float64Array, graph: 'patch' | 'fx'): void {
    if (graph === 'fx') {
      this.fxSets.setDepth(wireId, values, 0)
      this.fx.setRouteDepthAt(wireId, values)
      return
    }
    // Kept beside the patch too, so a rebuild for another voice count plays the same depth.
    if (!this.sets.setDepth(wireId, values, 0)) this.patch = withRouteDepth(this.patch, wireId, values[0] as number)
    this.instrument.setRouteDepthAt(wireId, values)
  }

  readouts(): Readonly<Record<string, number>> {
    return { ...this.instrument.readouts(), ...this.fx.readouts() }
  }

  effectivePatch(): Instrument {
    return this.instrument
  }

  effectiveFx(): FxGraph {
    return this.fx
  }

  setSample(nodeId: string, sampleId: string | null): void {
    this.instrument.setSample(nodeId, sampleId)
    this.fx.setSample(nodeId, sampleId)
    // Written into the graphs a rebuild starts from (a sample change is an edit, not a stream of sets): the patch a voice-count
    // change builds again (BACKLOG X19), and the insert graph a change of the instrument's width builds again.
    if (this.patch.nodes.some((node) => node.id === nodeId)) this.patch = setNodeSample(this.patch, nodeId, sampleId)
    if (this.fxPatch.nodes.some((node) => node.id === nodeId)) this.fxPatch = setNodeSample(this.fxPatch, nodeId, sampleId)
  }

  launchClip(clipId: string): void {
    const clip = this.clips.find((candidate) => candidate?.id === clipId)
    if (clip) this.launcher.launch(clip)
  }

  stopClip(): void {
    this.launcher.stop()
  }

  status(): LauncherStatus {
    return this.launcher.status()
  }

  setArrangement(clips: readonly ArrangementClip[]): void {
    // The command carries every track's regions; this runtime plays only its own.
    this.arrangement.setRegions(clips.filter((clip) => clip.trackId === this.trackId))
  }

  /** Switches the event source; notes of the other one are released, so nothing is left sounding. */
  setMode(mode: PlaybackMode): void {
    if (mode === this.mode) return
    this.mode = mode
    this.cancelNotes()
    if (mode === 'arrangement') this.launcher.reset()
    else this.arrangement.reset()
  }

  /**
   * Adds this range's notes to `into`. Allocates only for events: a range without any reads and passes on shared empty
   * lists.
   */
  schedule(range: ScheduleRange, board: TapBoard, into: ScheduledEvents): void {
    this.noteControls?.process(this.setNoteParam)
    const from = range.from, to = range.to
    // Clips follow transport; the graph follows a continuous render clock even while stopped.
    let sourceEvents = EMPTY_EVENTS
    if (range.playing) {
      const transportFrom = range.transportFrom
      this.beatOrigin = from - transportFrom
      const span = this.clipSpan
      span.from = transportFrom
      span.to = range.transportTo
      sourceEvents = this.mode === 'arrangement' ? this.arrangement.collect(span) : this.launcher.collect(span)
      if (sourceEvents.length) sourceEvents = onRenderClock(sourceEvents, from, transportFrom)
    }
    const clipEvents = sourceEvents
    const live = this.live.idle ? EMPTY_EVENTS : this.live.take(from)
    const input = live.length ? [...clipEvents, ...live].sort((a, b) => a.beat - b.beat) : clipEvents
    const graphSpan = this.graphSpan
    graphSpan.from = from
    graphSpan.to = to
    graphSpan.origin = this.beatOrigin
    let events = this.graph.processSpan(input, graphSpan, board)
    if (this.cancellations.length) {
      events = withCancellations(this.cancellations, from, events)
      this.cancellations.length = 0
    }
    this.tap.clip = input
    this.tap.out = events
    board.set(this.trackId, this.tap)
    for (let i = 0; i < events.length; i++) {
      const event = events[i] as NoteEvent
      into.add(this, event)
    }
  }

  /** Runs a note this track scheduled, at its sample. */
  runEvent(event: ScheduledPayload): void {
    this.apply(event as NoteEvent)
  }

  launchScene(scene: number): void {
    const clip = this.clips[scene]
    if (clip) this.launcher.launch(clip)
    else this.launcher.stop()
  }

  /** Returns to silence and an idle launcher (transport stopped). */
  reset(): void {
    this.launcher.reset()
    this.arrangement.reset()
    this.live.clear()
    this.cancellations = []
    this.graph.reset()
    this.audition = null
    this.instrument.allNotesOff()
  }

  /** Plays one short note through this track's instrument (hearing a note while editing it). */
  auditionNote(pitch: number, velocity: number): void {
    this.endAudition()
    this.instrument.noteOn(pitch, velocity)
    this.audition = { pitch, framesLeft: Math.round(AUDITION_SECONDS * this.sampleRate) }
  }

  private endAudition(): void {
    if (this.audition) this.instrument.noteOff(this.audition.pitch)
    this.audition = null
  }

  private apply(event: NoteEvent): void {
    switch (event.kind) {
      case 'noteOn':
        this.instrument.noteOn(event.pitch, event.velocity, event.identity)
        break
      case 'noteOff':
        this.instrument.noteOff(event.pitch, event.identity)
        break
      case 'allOff':
        this.instrument.allNotesOff(event.scope)
        break
    }
  }

  /** Adds `frames` samples of this track, through its insert graph and through its channel strip, into the buses (or the one a mono group bus is, at its width). */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void {
    const dry = this.instrument.render(frames)
    mix.taps.write(this.trackId, 0, dry, frames)
    const sends = this.strip.sendsTo(mix.sends)
    const boards = this.boards
    boards.sends = sends
    boards.taps = mix.taps
    const signal = this.fx.process(dry, frames, boards)
    mix.taps.write(this.trackId, 1, signal, frames)
    this.strip.mixInto(left, right, offset, frames, signal)
    this.strip.sendAll(sends, this.sendKnobs, signal, frames)
    if (this.audition) {
      this.audition.framesLeft -= frames
      if (this.audition.framesLeft <= 0) this.endAudition()
    }
  }
}

/*
 * The helpers below hold the per-event work of `schedule` out of it: a closure there that reads one of its locals would
 * make it allocate a context for them on every call, events or not.
 */

/** The clips' events moved from the transport's beats to the render clock's (`from` is `transportFrom` there). */
const onRenderClock = (events: readonly NoteEvent[], from: number, transportFrom: number): NoteEvent[] => {
  const moved: NoteEvent[] = []
  for (const event of events) moved.push({ ...event, beat: from + event.beat - transportFrom })
  return moved
}

/** An everything-off at `beat` for each pending cancellation, ahead of `events`. */
const withCancellations = (cancellations: readonly (NoteScope | undefined)[], beat: number, events: readonly NoteEvent[]): NoteEvent[] => {
  const all: NoteEvent[] = []
  for (const scope of cancellations) all.push({ beat, kind: 'allOff', ...(scope ? { scope } : {}) })
  for (const event of events) all.push(event)
  return all
}
