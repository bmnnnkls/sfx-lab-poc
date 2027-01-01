import { NoteControlGraph } from '../instrument'
import { type Channels, DEFAULT_TEMPO, type SendSink, type SignalTaps, type TrackExpression } from '../dsp'
import { BEND_RANGE, type ExpressionControl, clampBendRange, createTrackExpression, expressionKey, expressionRange, restTrackExpression } from '../midi'
import { type WatchedGraph, type GraphPlan, Instrument, type InstrumentBuild, type InstrumentPlan, type NonFiniteCount, VoiceRun, instrumentBuild, rebuildsInstrument } from '../instrument'
import { type GraphSpan, NoteGraph, type NoteGraphSpec, type NoteTap, type TapBoard } from '../notefx'
import { DEFAULT_BEATS_PER_BAR } from '../shared'
import type { Patch } from '../patch'
import { type ArrangementClip, type Clip, DEFAULT_END_LAYOUT, type EndLayout, type SendLevels, type VoiceSettings, endChannelsOf } from '../project'
import type { SampleLookup } from '../sample'
import { ALL_OFF, type BeatSpan, BeatSpanRecord, BY_BEAT, BY_FRAME, CHANNEL_SCOPE, ClipLauncher, type LauncherStatus, NO_NOTES, NOTE_OFF, NOTE_ON, NoteEvents, type NoteScope, SOURCE_SCOPE } from '../session'
import { ArrangementNotes } from './arrangement-player'
import type { PlaybackMode } from './playable-track'
import { LiveNotes, type LiveNoteAddress } from './live-notes'
import { NoteSources } from './note-sources'
import { ChannelStrip, SendKnobs } from './channel-strip'
import { Duck } from './duck'
import type { GraphBuilds } from './graph-builds'
import { InsertGraph } from './insert-graph'
import { KeptSets } from './kept-sets'
import { PendingGraph } from './pending-graph'
import type { MixContext, PlayableTrack, ScheduleRange } from './playable-track'

/** The rows a track's list of a block's notes starts with (`scheduled`): a block of a dense arpeggio holds a few. */
const TRACK_EVENTS = 16

/** How long an audition note sounds before it is released. */
const AUDITION_SECONDS = 0.3
const EMPTY_EVENTS = NO_NOTES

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
export class TrackRuntime implements PlayableTrack {
  private readonly launcher: ClipLauncher
  private readonly arrangement: ArrangementNotes
  private mode: PlaybackMode = 'session'
  private readonly live: LiveNotes
  /**
   * The cancellations not yet scheduled, as everything-off rows (their scopes; the beat is the next range's start), and the graph's output
   * with them in front: made with the track, since a cancellation can come from inside a render (a loop jump's), reused after.
   */
  private readonly cancellations = new NoteEvents(4)
  private readonly cancelled = new NoteEvents(16)
  /** A range's clip and live notes together: made at the first live note (command time), reused every range after. */
  private input: NoteEvents | null = null
  /**
   * The note graph, numbered with the track's clips' source (`NoteGraph.owner`): the routes out of its effects name this track, so a note
   * that two tracks' effects both pass on is two notes where a third track hears both. Made once, so an edit keeps the number.
   */
  private readonly graph: NoteGraph
  private noteControls?: NoteControlGraph
  readonly strip: ChannelStrip
  /** The layout the running insert graph is compiled for, and the one the latest graph sent is (installed with it). */
  private layout: EndLayout
  private nextLayout: EndLayout
  clips: readonly (Clip | null)[]
  /**
   * The instrument that plays, null until the first one built is installed (ADR-0010 rule 2): notes that reach the track before then
   * are not played. A new plan is built beside it (`pendingInstrument`), and the sets made meanwhile are kept for the new one.
   */
  private instrument: Instrument | null = null
  /**
   * A new track is held whole until its instrument and its insert graph are both installed (ADR-0010 rule 2). Its clips, its note
   * graph and its keyboard keep their time, so a launch starts on its boundary, but none of their notes is played or tapped and
   * nothing is rendered: a note held over the start is not heard, the notes that start from the block it starts in are. A live
   * note sent while it is held is taken by the next block, held or not.
   */
  private holding = true
  private pendingInstrument: PendingGraph | null = null
  /**
   * The build of the instrument that plays, after its install, while its other voices are built (ADR-0010 rule 2, I4a decision 11):
   * the next build replaces it (the voices it has not built yet are new in that one), as a pending build is replaced.
   */
  private instrumentTail: PendingGraph | null = null
  private readonly keptPatch = new KeptSets()
  /**
   * The dip on the instrument's mix, before its insert graph and its tap (ADR-0010 rule 3, I4a decision 7), over an install whose
   * edit is heard: the insert graph has its own (`InsertGraph`).
   */
  private readonly duck: Duck
  /** The running instrument has played a block: an install that changes what is heard ducks. */
  private played = false
  /**
   * Holds an install of the instrument until the inputs of kept nodes it changes have faded down, and, when it ducks, its mix with them
   * (`GraphBuild.gate`): both start when the gate is first asked. An install that neither ducks nor changes such an input goes at once.
   * An instrument that hasn't played a block has nothing to duck or fade.
   */
  private gate(build: InstrumentBuild): boolean {
    if (!this.played) return true
    build.fadeDown()
    if (!build.ducks) return build.fadedDown
    if (this.duck.silent && build.fadedDown) return true
    this.duck.down()
    return false
  }
  /**
   * Compiled for the instrument's channels; the command builder sends it again, at the new width, when an edit of the instrument
   * changes them (ADR-0010 rule 1). The track keeps no patch: every plan it is given carries the values set until then.
   */
  private readonly fx: InsertGraph
  /** The send knobs, post-fader. */
  private readonly sendKnobs: SendKnobs
  private audition: { pitch: number; framesLeft: number } | null = null
  /** Kept here as well, since the instrument is rebuilt by edits and must start with it. */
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
  /** A value `setParam` hands on in place (a double passed to a call is boxed). */
  private readonly setValue = new Float64Array(1)
  /**
   * The block's notes for this track (I4a decision 16), each at its frame (`schedule` adds them, the engine sets their frames), which the
   * track runs as its instrument renders (`mixInto`, I4a decision 13): reused every block. It starts with `TRACK_EVENTS` rows and doubles
   * the first time a block needs more, outside the steady state.
   */
  readonly scheduled = new NoteEvents(TRACK_EVENTS)
  /** The helper graph's values go to the note graph through this, bound once (no closure per block). */
  private readonly setNoteParam = (nodeId: string, paramId: string, value: number): void => this.graph.setParam(nodeId, paramId, value)

  /**
   * A track with no instrument and no insert graph yet: the engine builds the first ones (`setPatch`, its plan compiled for `voices`;
   * `setFx`, compiled for the instrument's width and `layout`), and the track is silent until they are installed.
   */
  constructor(
    private readonly trackId: string,
    noteGraph: NoteGraphSpec,
    clips: readonly (Clip | null)[],
    volume: number,
    private voices: VoiceSettings,
    private readonly sampleRate: number,
    private readonly samples: SampleLookup,
    bendRange: number = BEND_RANGE.default,
    /** The engine's running total of frames replaced at the stage boundaries; every instrument and graph built here adds to it. */
    private readonly nonFinite: NonFiniteCount,
    /** The engine's builds, where this track's graphs are built (ADR-0010 rule 2). */
    private readonly builds: GraphBuilds,
    layout: EndLayout = DEFAULT_END_LAYOUT,
    /** The pitch each key plays (`track/setTuning`); each key itself when not given. */
    private tuning?: Float64Array,
    /** The engine's numbers of the notes' sources (I4a decision 17): this track's clips', and every live source's. */
    sources: NoteSources = new NoteSources(),
  ) {
    this.layout = layout
    this.nextLayout = layout
    const source = sources.clip(trackId)
    this.graph = new NoteGraph(source)
    this.launcher = new ClipLauncher(DEFAULT_BEATS_PER_BAR, source)
    this.arrangement = new ArrangementNotes(source)
    this.live = new LiveNotes(sources)
    this.expression = createTrackExpression(bendRange)
    this.fx = new InsertGraph(sampleRate, samples, nonFinite, builds)
    this.duck = new Duck(sampleRate)
    // The insert graph's input is the instrument's mix: silent at the bottom of the instrument's duck.
    this.fx.inputSilent = () => this.duck.silent
    this.clips = clips
    this.strip = new ChannelStrip(volume, sampleRate)
    this.sendKnobs = new SendKnobs(sampleRate)
    this.graph.sync(noteGraph)
  }

  /** Replaces the note graph. Knob changes and switches keep running state; structural changes restart it. */
  setNoteGraph(graph: NoteGraphSpec): boolean {
    return this.graph.sync(graph)
  }

  noteOn(note: LiveNoteAddress, pitch: number, velocity: number): void {
    this.input ??= new NoteEvents(16)
    this.live.noteOn(note, pitch, velocity)
  }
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

  /**
   * Cancel ownership even when the graph has no connected source/sink. A command, or a loop jump inside a render: it allocates only when
   * more cancellations wait than ever before (the list doubles).
   */
  cancelNotes(scope?: NoteScope): void {
    this.live.clear(scope)
    this.graph.cancel(scope)
    const cancellations = this.cancellations
    const row = cancellations.add(ALL_OFF)
    if (scope) {
      cancellations.identified[row] = scope.channel === undefined ? SOURCE_SCOPE : CHANNEL_SCOPE
      cancellations.source[row] = scope.source
      cancellations.channel[row] = scope.channel ?? 0
    }
    this.instrument?.allNotesOff(scope)
    if (!scope) this.audition = null
  }

  setBeatsPerBar(beats: number): void {
    this.launcher.setQuantize(beats)
  }

  setTempo(bpm: number): void {
    this.tempo = bpm
    this.instrument?.setTempo(bpm)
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
      () => this.started(),
      () => this.buildFailed(),
    )
  }

  /** Once its instrument and its insert graph are both installed, a new track starts, from the block at whose edge they were. */
  private started(): void {
    if (!this.holding || this.instrument === null || this.fx.running === null) return
    this.holding = false
  }

  /** What the engine does when the build of a graph of a held track fails: the track can't start (it is removed). */
  whenStartFails?: () => void

  private buildFailed(): void {
    if (this.holding) this.whenStartFails?.()
  }

  /** Forgets the pending builds: the track is gone. */
  dropBuilds(): void {
    if (this.pendingInstrument !== null) this.builds.remove(this.pendingInstrument)
    if (this.instrumentTail !== null) this.builds.remove(this.instrumentTail)
    this.fx.dropBuild()
  }

  /** The channels of the track's layout: its graph's output and what its strip takes. */
  get channels(): number {
    return endChannelsOf(this.layout)
  }

  /**
   * A new layout rebuilds the insert graph at its width (ADR-0010), from `fx`, its plan compiled from the graph as the project has it
   * now; the track takes the layout when the graph is installed.
   */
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

  setSendLevel(returnId: string, values: Float64Array, index: number): boolean {
    return this.sendKnobs.setLevel(returnId, values, index)
  }

  audioSources(): string[] {
    return this.fx.audioSources
  }

  sendTargets(): string[] {
    return [...new Set([...this.fx.sendTargets, ...this.sendKnobs.ids])]
  }

  tapSources(): string[] {
    return this.graph.tapSources()
  }

  /**
   * Builds an instrument from `plan` for the track's voices (`instrumentBuild`) in place of a pending build, if any (the latest
   * command wins; and in place of the running instrument's build of its other voices, if it is still under way), over the running one
   * (ADR-0010 rule 3), and installs it once its stages, its sounding voices, a voice a note takes and a spare are built, after the duck
   * when its edit is heard: the instrument, made with the track's expression and run, the sets made since the build started, the
   * running instrument's state moved over (its voices and their notes, every kept node's instances and values: `Instrument.adopt`), what is set on the track then (the
   * voices' other settings, the tuning, the tempo), then the swap, and the mix back up. The running instrument plays on until then. Its
   * other voices are built after (`instrumentTail`), into it. Installed whole (the fallback: plans whose ids can't be matched, counted),
   * the running instrument is dropped with its notes, and `endNotes` runs first: the engine ends the track's notes there, as before I4a.
   */
  private buildInstrument(plan: InstrumentPlan, endNotes?: () => void): void {
    const replaced = this.pendingInstrument ?? this.instrumentTail
    this.instrumentTail = null
    this.keptPatch.clear()
    const running = this.instrument
    const build = instrumentBuild(plan, this.sampleRate, this.voices, this.samples, this.expression, running === null ? null : running.running())
    // The sets kept meanwhile are played onto what the build makes, a set a step, and those kept after at the install.
    build.replayFrom(this.keptPatch)
    // Installed by identity, it may change a kept node's input, which fades down first whether or not the install ducks.
    if (build.ducks || build.identity) build.gate = () => this.gate(build)
    // The new instrument has taken the running one's place: from here a drop is of its other voices' build, not of the install.
    let swapped = false
    const pending: PendingGraph = new PendingGraph(
      build,
      () => {
        const instrument = new Instrument(plan, this.sampleRate, this.voices, this.samples, this.tempo, this.expression, this.nonFinite, this.run, build)
        this.keptPatch.playOnto(build.setTarget)
        const kept = running !== null && build.identity
        if (kept) instrument.adopt(running, build)
        // A node made new over a running instrument that has played fades its audio inputs in: what sounds enters no new state as a
        // step. Before the first block nothing sounds: nothing fades.
        if (running !== null && this.played) build.startFades()
        instrument.setVoiceSettings(this.voices)
        instrument.setTuning(this.tuning)
        if (build.contradicted) this.builds.fallback()
        this.keptPatch.clear()
        if (!kept) {
          endNotes?.()
          this.audition = null
        }
        // Everything that can throw is done: an install that threw before here is dropped as a build that failed, and the running
        // instrument plays on.
        this.pendingInstrument = null
        this.instrument = instrument
        swapped = true
        // Its other voices are built from the next step on, into it (a set reaches them from the voices built: `Automation.joinStage`).
        if (!build.finished) this.instrumentTail = pending
        this.duck.up()
        this.started()
      },
      (failed) => {
        // Dropped after its install, while its other voices were built: the instrument keeps the voices built (a replacing build builds
        // the others; one that threw is counted). An install that threw is not this (`build.installed` is set as the instrument is made).
        if (swapped) {
          if (this.instrumentTail === pending) this.instrumentTail = null
          return
        }
        // The running instrument's targets forget this build's (a replacing build has already pointed its kept ones at its own), and
        // the inputs it faded down come back up, as do the voices and lanes it held back.
        build.automation.detach()
        build.fadeBack()
        if (this.pendingInstrument !== pending) return
        this.pendingInstrument = null
        this.keptPatch.clear()
        this.duck.up()
        if (failed) this.buildFailed()
      },
      // Every voice built.
      () => {
        if (this.instrumentTail === pending) this.instrumentTail = null
      },
    )
    this.pendingInstrument = pending
    // A build replaced while the mix fades lets it come back up; this one turns it down again when it is ready.
    if (replaced !== null) this.duck.up()
    this.builds.start(pending, replaced)
  }

  /** The table of pitches the track's keys play (undefined: each key itself), kept for the instruments built after this one. */
  setTuning(table: Float64Array | undefined): void {
    this.tuning = table
    this.instrument?.setTuning(table)
  }

  /**
   * A new instrument from `plan`, compiled for the track's voices; its insert graph's plan follows when its width changed. It is
   * installed once built, by identity over the running one: the notes that sound go on (ADR-0010 rule 3). Only a whole replacement
   * (the fallback) ends them, through `endNotes`.
   */
  setPatch(plan: InstrumentPlan, endNotes?: () => void): void {
    this.buildInstrument(plan, endNotes)
  }

  /**
   * A change of the count, of the unison's lanes, or, with more than one lane, of its spread across 0 is structural (ADR-0010; I3b
   * decision 8; `rebuildsInstrument`): it builds the instrument from `plan`, compiled for the new settings from the patch as the project
   * has it now, as any structural edit is built (ADR-0010 rule 2): by identity over the running one, every copy kept that both layouts
   * have, so the notes that sound go on; a voice past the new count lets its note go and fades over 3 ms, as a stolen voice (I4a decision
   * 12). Only the fallback ends the track's notes (`endNotes`). Returns true; without a plan it throws. With one lane the spread changes
   * nothing the instrument is built with (it sums no lanes), so it never rebuilds. Any other setting (mode, priority, glide, detune,
   * blend, spread on one side of 0) is set on the running pool, heard from the next note or block, and the sounding voices go on; an
   * instrument being built takes it at its install. The settings compared are the latest the track was sent, which a pending build is
   * built for.
   */
  setVoices(settings: VoiceSettings, plan?: InstrumentPlan, endNotes?: () => void): boolean {
    const before = this.voices
    if (!rebuildsInstrument(before, settings)) {
      this.voices = settings
      this.instrument?.setVoiceSettings(settings)
      return false
    }
    if (plan === undefined) throw new Error(`track/setVoices on ${this.trackId}: a change that rebuilds the instrument needs its plan (ADR-0010 rule 1)`)
    this.voices = settings
    this.buildInstrument(plan, endNotes)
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
    else if (graph === 'patch') {
      const io = this.setValue
      io[0] = value
      this.setPatchParamAt(nodeId, paramId, io)
    } else this.fx.setParam(nodeId, paramId, value)
  }

  /** A set of the instrument's parameter, `values[0]`: on the running instrument, and kept for one being built. */
  private setPatchParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.instrument?.setParamAt(nodeId, paramId, values)
    if (this.pendingInstrument !== null) this.keptPatch.param(nodeId, paramId, values)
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

  clearAutomation(): void { this.fx.clearAutomation(); this.instrument?.clearAutomation() }
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array, graph: 'patch' | 'fx' | 'notes'): void {
    if (graph === 'patch') this.instrument?.setAutomationCurve(nodeId, paramId, values)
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
    if (graph !== 'fx') this.setPatchParamAt(nodeId, paramId, values)
    if (graph !== 'patch') this.fx.setParamAt(nodeId, paramId, values)
  }

  /** A lane handing its value back (`values` from, to, frame): an instrument being built takes the value it hands back. */
  handBackAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', values: Float64Array, carry: number): void {
    if (graph === 'patch') {
      this.instrument?.handBackAt(nodeId, paramId, values, carry)
      if (this.pendingInstrument !== null) this.keptPatch.param(nodeId, paramId, values, 1)
    } else if (graph === 'fx') this.fx.handBackAt(nodeId, paramId, values, carry)
  }

  peekAt(nodeId: string, paramId: string, graph: 'patch' | 'fx' | 'notes', into: Float64Array, at: number, ahead: number, count: number): boolean {
    if (graph === 'patch') {
      const instrument = this.instrument
      return instrument !== null && instrument.peekAt(nodeId, paramId, into, at, ahead, count)
    }
    return graph === 'fx' && this.fx.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  sendHandBackAt(returnId: string, values: Float64Array, carry: number): void {
    this.sendKnobs.handBackAt(returnId, values, carry)
  }

  sendPeekAt(returnId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.sendKnobs.peekAt(returnId, into, at, ahead, count)
  }

  setRouteDepthAt(wireId: string, values: Float64Array, graph: 'patch' | 'fx'): void {
    if (graph === 'fx') this.fx.setRouteDepthAt(wireId, values)
    else {
      this.instrument?.setRouteDepthAt(wireId, values)
      if (this.pendingInstrument !== null) this.keptPatch.depth(wireId, values)
    }
  }

  readouts(): Readonly<Record<string, number>> {
    return { ...this.instrument?.readouts(), ...this.fx.readouts() }
  }

  /** The running instrument, null until the first one is installed. */
  effectivePatch(): Instrument | null {
    return this.instrument
  }

  effectiveFx(): WatchedGraph {
    return this.fx.effective()
  }

  setSample(nodeId: string, sampleId: string | null): void {
    this.instrument?.setSample(nodeId, sampleId)
    if (this.pendingInstrument !== null) this.keptPatch.sample(nodeId, sampleId)
    this.fx.setSample(nodeId, sampleId)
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
   * Adds this range's notes to `scheduled` (the engine sets their frames). Allocates nothing once the lists have grown to the most a
   * range has held: the notes are rows copied from list to list (I4a decision 16).
   */
  schedule(range: ScheduleRange, board: TapBoard): void {
    this.noteControls?.process(this.setNoteParam)
    const from = range.from, to = range.to
    // Clips follow transport; the graph follows a continuous render clock even while stopped.
    let clipEvents = EMPTY_EVENTS
    if (range.playing) {
      const transportFrom = range.transportFrom
      this.beatOrigin = from - transportFrom
      const span = this.clipSpan
      span.from = transportFrom
      span.to = range.transportTo
      clipEvents = this.mode === 'arrangement' ? this.arrangement.collect(span) : this.launcher.collect(span)
      // Moved from the transport's beats to the render clock's, in the clips' own list (reused, read only here).
      for (let row = 0; row < clipEvents.count; row++) clipEvents.beat[row] = from + (clipEvents.beat[row] as number) - transportFrom
    }
    let input = clipEvents
    const live = this.live
    if (!live.idle) {
      // The keyboard's notes at the range's start, after the clips' notes at that beat: the stable sort by beat the arrays had.
      input = this.input as NoteEvents
      input.clear()
      input.append(clipEvents)
      const pending = live.pending
      for (let row = 0; row < pending.count; row++) {
        // The index first: `copy` may grow the list, and `input.beat` read before it would be the old array.
        const copied = input.copy(pending, row)
        input.beat[copied] = from
      }
      live.taken()
      input.sort(BY_BEAT)
    }
    const graphSpan = this.graphSpan
    graphSpan.from = from
    graphSpan.to = to
    graphSpan.origin = this.beatOrigin
    let events = this.graph.processSpan(input, graphSpan, board)
    const cancellations = this.cancellations
    if (cancellations.count) {
      const cancelled = this.cancelled
      cancelled.clear()
      for (let row = 0; row < cancellations.count; row++) {
        const copied = cancelled.copy(cancellations, row)
        cancelled.beat[copied] = from
      }
      cancelled.append(events)
      cancellations.clear()
      events = cancelled
    }
    // Held, the track keeps its clips', its note graph's and its keyboard's time, and plays, taps and keeps none of their notes.
    if (this.holding) return
    this.tap.clip = input
    this.tap.out = events
    board.set(this.trackId, this.tap)
    this.scheduled.append(events)
  }

  /** Runs the note at row `row` of `events` (this track's schedule), at its sample (`mixInto` renders up to its frame first). */
  apply(events: NoteEvents, row: number): void {
    const instrument = this.instrument
    if (instrument === null) return
    const kind = events.kind[row] as number
    if (kind === NOTE_ON) instrument.noteOnAt(events, row)
    else if (kind === NOTE_OFF) instrument.noteOffAt(events, row)
    else instrument.allNotesOffIn(events.identified[row] as number, events.source[row] as number, events.channel[row] as number)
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
    this.cancellations.clear()
    this.graph.reset()
    this.audition = null
    this.instrument?.allNotesOff()
  }

  /** Plays one short note through this track's instrument (hearing a note while editing it); none before the first is installed. */
  auditionNote(pitch: number, velocity: number): void {
    this.endAudition()
    const instrument = this.instrument
    // A key that is not a whole number in 0..127 plays nothing, as a live note's (`LiveNotes.noteOn`): a command never throws.
    if (instrument === null || !Number.isInteger(pitch) || pitch < 0 || pitch > 127) return
    instrument.noteOn(pitch, velocity)
    this.audition = { pitch, framesLeft: Math.round(AUDITION_SECONDS * this.sampleRate) }
  }

  private endAudition(): void {
    if (this.audition) this.instrument?.noteOff(this.audition.pitch)
    this.audition = null
  }

  /**
   * Adds `frames` samples of this track, through its insert graph and through its channel strip, into the buses (or the one a mono
   * group bus is, at its width). Nothing while the track is held, until its instrument and its insert graph are installed. The block's
   * notes (`scheduled`) run at their frames as the instrument renders (I4a decision 13): its global and voice stages up to a note, the
   * note, and on; then its shared stage, the duck, the insert graph and the strip over the whole block. A block with no note after its
   * first frame is one render.
   */
  mixInto(left: Float32Array, right: Float32Array, offset: number, frames: number, mix: MixContext): void {
    const instrument = this.instrument
    const events = this.scheduled
    events.sort(BY_FRAME)
    const count = events.count
    const eventFrames = events.frame
    let next = 0
    while (next < count && (events.frame[next] as number) <= 0) this.apply(events, next++)
    if (this.holding || instrument === null) {
      while (next < count) this.apply(events, next++)
      events.clear()
      return
    }
    let dry: Channels
    if (next === count) dry = instrument.render(frames)
    else {
      instrument.beginBlock(frames)
      let cursor = 0
      while (next < count) {
        const at = eventFrames[next] as number
        if (at > cursor) {
          instrument.renderPart(cursor, at - cursor)
          cursor = at
        }
        this.apply(events, next++)
      }
      instrument.renderPart(cursor, frames - cursor)
      dry = instrument.endBlock()
    }
    events.clear()
    this.duck.apply(dry, frames)
    this.played = true
    mix.taps.write(this.trackId, 0, dry, frames)
    const sends = this.strip.sendsTo(mix.sends)
    const boards = this.boards
    boards.sends = sends
    boards.taps = mix.taps
    const signal = this.fx.process(dry, frames, boards)
    if (signal === null) return
    mix.taps.write(this.trackId, 1, signal, frames)
    this.strip.mixInto(left, right, offset, frames, signal)
    this.strip.sendAll(sends, this.sendKnobs, signal, frames)
    if (this.audition) {
      this.audition.framesLeft -= frames
      if (this.audition.framesLeft <= 0) this.endAudition()
    }
  }
}
