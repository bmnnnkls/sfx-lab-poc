import { controlOwnerId, controlTargetKey, flatControlNodeId, type ControlTarget } from '../control'
import { type AutomationWrite, EngineAutomation } from './automation'
import type { Channels } from '../dsp'
import { type GraphPlan, type InstrumentPlan, LinearRamp, MAX_BLOCK_FRAMES, MIXER_SMOOTH_MS, RAMP_TO, createNonFiniteCount, sanitizeFrames, smoothingFrames } from '../instrument'
import { SampleBank } from '../sample'
import { type ExpressionControl, LANE_SOURCE, isExpressionControl } from '../midi'
import { type BeatSpan, BeatSpanRecord, type LauncherStatus, type NoteEvents, type NoteScope } from '../session'
import { Transport } from '../transport'
import { AudioBoard } from './audio-board'
import { AudioTaps } from './audio-taps'
import { AudioTrackRuntime } from './audio-track-runtime'
import { EffectiveReport, type EffectiveStatus } from './effective-report'
import { PowerReport, type PowerStatus } from './power-report'
import type { CountInStart, EngineCommand } from './commands'
import { PatchForm, defaultMasterPlan } from './patch-form'
import { type BuildCounters, GraphBuilds } from './graph-builds'
import { GroupBusRuntime } from './group-bus-runtime'
import { InsertGraph } from './insert-graph'
import { type MixChannel, mixState } from './mix-state'
import type { MixContext, PlayableTrack, PlaybackMode, ScheduleRange } from './playable-track'
import { ReturnTrackRuntime } from './return-track-runtime'
import { Metronome, type MetronomeClock } from './metronome'
import { NoteTaps } from './note-taps'
import { SamplePreview } from './sample-preview'
import { ScheduledEvents } from './scheduled-events'
import type { EngineStatus } from './status'
import { NoteSources } from './note-sources'
import { TrackRuntime } from './track-runtime'

/** How an engine is made. */
export interface EngineOptions {
  /**
   * Refuse the patch form of the structural commands (ADR-0010 rule 1): a command that names a graph by its flat patch throws, as a
   * change of voices that rebuilds the instrument without its plan does. The worklet's engine is strict, so it never compiles a
   * patch; without it the engine compiles them where it applies them (`PatchForm`), for the tests and the tools.
   */
  readonly strict?: boolean
}

/** The error a strict engine throws for a structural command in the patch form. */
const refused = (type: string): Error =>
  new Error(`${type}: a graph as a patch, which this engine does not compile; send its plan (diffProject with the engine's settings, ADR-0010 rule 1)`)

/**
 * A lane's values for one block, and what the mix needs to hand them on (worked out once, when the curve is made). The block's planning
 * horizons fill it in turn, and the mix hands it over once (I4a decision 13).
 */
interface Curve {
  readonly target: ControlTarget
  /** One value per frame of the block; NaN where nothing was written, filled forward before the mix reads it. */
  readonly values: Float64Array
  /** The graph node the target addresses, flattened through its modules (`flatControlNodeId`); empty for other targets. */
  readonly nodeId: string
  baseValue: number
  used: boolean
  /**
   * In the block being planned, filled as the lanes write (`fillCurveTo`): the frames filled so far; whether a lane has written
   * or stopped yet; a lane that stopped and the value it handed back, waiting for the next write (`pendingAt`, -1 for none); and
   * the value handed back by the last such lane when no lane wrote after it, which the target holds once its ramp is over (NaN
   * otherwise).
   */
  filled: number
  started: boolean
  pendingAt: number
  pendingTo: number
  handedTo: number
  /** The value at the last frame of the last block the curve played: where a lane stopping at a block's first frame left it. */
  last: number
  /** A send's latest level, not yet written to its owner's `automationSends` (`sendDirty`; see `flushSends`). */
  sendLevel: number
  sendDirty: boolean
}

/** A set of owner ids reused from one horizon to the next (a `Set`'s `clear` allocates a new table). */
class OwnerIds {
  private readonly ids: string[] = []
  private count = 0

  add(id: string): void {
    for (let i = 0; i < this.count; i++) if (this.ids[i] === id) return
    this.ids[this.count++] = id
  }

  has(id: string): boolean {
    for (let i = 0; i < this.count; i++) if (this.ids[i] === id) return true
    return false
  }

  clear(): void {
    this.count = 0
  }
}

/**
 * The whole audio engine behind two calls: `apply(command)` to change it and
 * `render(left, right)` to pull audio. Has no browser dependencies, so it runs the
 * same in an AudioWorklet, in Node tests, or in an offline bounce.
 */
export class Engine {
  private readonly automation = new EngineAutomation((target, write) => this.writeAutomation(target, write))
  private collecting: { frame: number; frames: number } | null = null
  /** The one `collecting` object, reused by every horizon: the frame being planned, of the block's `frames`. */
  private readonly collectingState = { frame: 0, frames: 0 }
  /** Curves live until the block they stand for has been mixed. */
  private targetMetadata = new WeakMap<ControlTarget, { key: string; nodeId: string; expression?: ExpressionControl }>()
  private readonly curves = new Map<string, Curve>()
  /** `curves` in the order they were made, walked without an iterator. */
  private curveList: Curve[] = []
  /** Send curves whose latest level `automationSends` hasn't taken yet: the first `dirtySendCount`. */
  private readonly dirtySends: Curve[] = []
  private dirtySendCount = 0
  /** Reused per horizon; a queued launch may clear overrides before its earlier samples are mixed. */
  private readonly horizonEntryOverrides = new Map<string, number>()
  private readonly automationSends = new Map<string, Record<string, number>>()
  private readonly transport: Transport
  private readonly tracks = new Map<string, PlayableTrack>()
  private readonly samples = new SampleBank()
  private readonly preview: SamplePreview
  /** Clicks the beats while the transport plays; mixed after the master, and off unless told (so a bounce never clicks). */
  private readonly metronome: Metronome
  private peak = 0
  private noteBeat = 0
  /** The master fader, applied after the master graph and before the soft clip. */
  private masterVolume = 1
  private masterVolumeCurve: Float64Array | null = null
  /**
   * The master fader's ramp after a set from outside (`master/setVolume`, an override, a lane handing its value back): 10 ms, as
   * a channel strip's (I2 decision 10); taken at once before the first block. `masterLane` holds a block of it.
   */
  private readonly masterRamp: LinearRamp
  private readonly masterLane = new Float64Array(MAX_BLOCK_FRAMES)
  private masterStarted = false
  /** A fader value handed to its ramp (a double passed to a call is boxed). */
  private readonly masterValue = new Float64Array(1)
  /** Frames of the coming blocks whose master-fader curves carry its ramp (a lane handed its value back inside them). */
  private masterCarry = 0
  /** Where a lane stopping inside a horizon left its value, the value it hands back, and the frame: handed to the target in place. */
  private readonly handBackValues = new Float64Array(3)
  /** Mute, solo and sends need working out again (a mute or solo changed, or the tracks did). */
  private mixStateStale = false
  /**
   * Two orders, because notes and sound are passed on at different times: the order the tracks' events are scheduled in
   * (a track after the tracks it takes notes from) and the order they are mixed in (a return after the tracks that send
   * to it, a track after the tracks it takes audio from). Each is rebuilt when tracks or graphs change.
   */
  private scheduleOrder: PlayableTrack[] | null = null
  private mixOrder: (readonly [string, PlayableTrack])[] | null = null
  private instrumentOrder: readonly TrackRuntime[] | null = null
  private noteComponents: readonly { tracks: readonly TrackRuntime[]; ids: readonly string[] }[] | null = null
  private readonly noteOwners = new OwnerIds()
  /** This horizon's instrument tracks at sample cadence and at interval cadence: the first `count` of each, reused. */
  private readonly sampleTracks: TrackRuntime[] = []
  private sampleCount = 0
  private readonly intervalTracks: TrackRuntime[] = []
  private intervalCount = 0
  private readonly scheduleRanks = new Map<PlayableTrack, number>()
  /** The tracks, and the audio tracks with their ids, in the map's order: rebuilt when the tracks change, walked without an iterator. */
  private trackList: PlayableTrack[] | null = null
  private audioTrackList: { readonly id: string; readonly track: AudioTrackRuntime }[] | null = null
  /** What each track's note graph produced in the current block, for other tracks to read. */
  private readonly noteTaps = new NoteTaps()
  /** The numbers of the notes' sources (I4a decision 17): each track's clips and each live source, numbered when first named. */
  private readonly sources = new NoteSources()
  /** The block's audio-clip starts and stops: records reused from block to block (each instrument track keeps its notes', `scheduled`). */
  private readonly audioEvents = new ScheduledEvents()
  /** Where the block being mixed starts, handed to the tracks in the one `MixContext` (both reused by every block). */
  private readonly mixTiming = { beat: Number.NaN, beatsPerSample: Number.NaN }
  private readonly mixContext: MixContext
  /** The range every `schedule` call covers, filled in before it (see `ScheduleRange`). */
  private readonly scheduleRange: ScheduleRange = { from: Number.NaN, to: Number.NaN, playing: false, transportFrom: Number.NaN, transportTo: Number.NaN }
  /** The beats an automation tick, or a horizon's note-owner check, covers (see `BeatSpan`). */
  private readonly tickSpan: BeatSpan = new BeatSpanRecord()
  /** The transport's beats per sample for the block being rendered, read once by `render` (the tempo can't change in a block). */
  private beatsPerSample = Number.NaN
  /** Where the transport's events of a stretch fall (`Transport.eventsInto`). */
  private readonly eventsSpan: BeatSpan = new BeatSpanRecord()
  /** Where a block starts, for the metronome. */
  private readonly clickClock: MetronomeClock = { running: false, beat: Number.NaN, beatsPerSample: Number.NaN }
  /** Where a horizon starts, for the audio tracks' one-shot ends. */
  private readonly horizonTiming = { beat: Number.NaN, beatsPerSample: Number.NaN }
  /** What the tracks sent to each return track in the stretch being mixed. */
  private readonly sends = new AudioBoard()
  /** Where members of a group bus leave their output, one slot per bus. */
  private readonly outputs = new AudioBoard()
  /** The bus each channel sums into; absent = the master. */
  private readonly routes = new Map<string, string>()
  /** What the tracks sounded like in the stretch being mixed, for Track audio nodes. */
  private readonly audioTaps = new AudioTaps()
  /** The graphs being built (ADR-0010 rule 2): at once while no budget is set, in slices once the worklet sets one. */
  private readonly builds = new GraphBuilds()
  /** Frames rendered since the builds last took a slice: they take one at the first block of every 128 frames of output. */
  private framesSinceBuild = MAX_BLOCK_FRAMES
  /** New tracks whose first build failed in a slice, removed after it, as an add that failed. */
  private readonly failedStarts: Array<readonly [string, PlayableTrack]> = []
  /** The master bus's insert graph, on the mix of all tracks (a pass-through until the project sets one). */
  private readonly master: InsertGraph
  private readonly masterInput: Channels = [new Float32Array(MAX_BLOCK_FRAMES), new Float32Array(MAX_BLOCK_FRAMES)]
  /** Which event source the tracks follow: the session launchers or the arrangement timeline. */
  private playbackMode: PlaybackMode = 'session'
  /**
   * The last place in the current `render` call where the clock jumped: a loop jump, or the transport starting after a
   * count-in. The frame it fell on and the beat it went to.
   */
  private jump: { readonly frame: number; readonly beat: number } | null = null
  /**
   * The transport's run: one more at every start (from stopped, or a count-in's start) and every seek while playing,
   * and the loop jumps within it (`lap`). Beats go back at a jump, so a recorder tells passes and runs apart by these.
   */
  private run = 0
  private lap = 0
  /** Set while a count-in's own start runs: it is part of the run the count-in began. */
  private keepRun = false
  /** A count-in running: the beats left to click, and what starts when it ends. */
  private counting: { left: number; readonly bars: number; then: CountInStart } | null = null

  /** A keyboard's expression value, handed to the track in place (see `TrackRuntime.expressAt`). */
  private readonly expressionValue = new Float64Array(1)
  /** The value a set carries (`track/setParam`, a fader, a route's depth), handed on in place: a stream of sets allocates nothing. */
  private readonly setValue = new Float64Array(1)

  /**
   * Frames replaced with 0 since this engine was made (ADR-0003 "Safety"): at the voice sums, the shared stages' inputs, the
   * instruments' mixes, the tracks' outputs, the send boards and the group buses' boards as a return or bus reads them, and the
   * master's input.
   */
  private readonly nonFinite = createNonFiniteCount()
  /** The owner whose modulated parameters the status reports (`engine/watchParams`): a track's or a bus's id, or `master`; null for none. */
  private watched: string | null = null
  private readonly effectiveReport = new EffectiveReport()
  private readonly powerReport = new PowerReport()

  /** What compiles the patch form of the structural commands into plans; null for a strict engine, which refuses it. */
  private readonly patchForm: PatchForm | null

  /** `invalidateOrder`, bound once: what an insert graph's install runs, since its sends and *Track audio* sources come with it. */
  private readonly invalidate = (): void => this.invalidateOrder()

  constructor(
    private readonly sampleRate: number,
    options: EngineOptions = {},
  ) {
    this.transport = new Transport(sampleRate)
    this.preview = new SamplePreview(sampleRate)
    this.metronome = new Metronome(sampleRate)
    // The engine's own default master, compiled once and built at once, before any block (a strict engine compiles nothing else).
    this.master = new InsertGraph(sampleRate, this.samples, this.nonFinite, this.builds)
    this.master.build(defaultMasterPlan(sampleRate))
    this.patchForm = options.strict ? null : new PatchForm(sampleRate, this.samples, (command) => this.applyPlanned(command))
    this.mixContext = { timing: this.mixTiming, sends: this.sends, outputs: this.outputs, taps: this.audioTaps }
    this.masterValue[0] = this.masterVolume
    this.masterRamp = new LinearRamp(smoothingFrames(MIXER_SMOOTH_MS, sampleRate), this.masterValue, 0)
  }

  /** The beats in a bar, which the launches, the count-in, the metronome's accents and the bounce all follow. */
  get beatsPerBar(): number {
    return this.transport.beatsPerBar
  }

  /**
   * Sets the bar length. No command carries it yet (the project has no time signature, BACKLOG G7), so it stays 4 in the
   * app; a bounce and the tests set it here. A value that is not a positive number is ignored.
   */
  setBeatsPerBar(beats: number): void {
    if (!Number.isFinite(beats) || beats <= 0) return
    this.transport.beatsPerBar = beats
    this.metronome.setBeatsPerBar(beats)
    for (const track of this.tracks.values()) track.setBeatsPerBar(beats)
  }

  /**
   * The work a block may spend on building new graphs, in units (`BUILD_UNITS_PER_BLOCK`, ADR-0010 rule 2), or null for none, the
   * default: then a structural command builds its graphs at once, inside `apply` (I4a decision 5). The worklet sets it once it has
   * prepared, so the commands before are built before the first block. A pending build is placed at the blocks' edges and installed
   * at the edge where it is ready; meanwhile the running graph plays on.
   */
  setBuildBudget(units: number | null): void {
    this.builds.setBudget(units)
  }

  /** What the builds did at the last block's edge, and how many wait (for the tests, the harness and the tools). */
  get building(): BuildCounters {
    return this.builds
  }

  /** Compile topology and empty routing boards without rendering, scheduling or advancing a clock.
   * The host can do this while suspended; subsequent topology edits retain normal invalidation.
   */
  prepareTopology(): void {
    this.noteTracks()
    this.components()
    this.mixTracks()
    if (this.mixStateStale) this.updateMixState()
  }

  /**
   * Applies a command. A structural one names its graphs by their plans (ADR-0010 rule 1); in the patch form an engine made to compile
   * compiles them first (`PatchForm`), and a strict one throws.
   */
  apply(command: EngineCommand): void {
    if (this.patchForm) this.patchForm.apply(command)
    else this.applyPlanned(command)
  }

  /**
   * `plan`, which a structural command of `type` carries, checked where the command is applied (never inside a block): absent, the
   * command came in the patch form, which this engine does not take here; compiled at another sample rate, it would play every
   * time, delay and pitch scaled by the ratio. Either throws.
   */
  private checked<P extends { readonly sampleRate: number }>(type: string, plan: P | undefined): P {
    if (plan === undefined) throw refused(type)
    if (plan.sampleRate !== this.sampleRate) throw new Error(`${type}: a plan compiled at ${plan.sampleRate} Hz, for an engine at ${this.sampleRate} Hz`)
    return plan
  }

  /** `apply` of a command in the plan form (or one that names no graph). */
  private applyPlanned(command: EngineCommand): void {
    switch (command.type) {
      case 'automation/launch':
        this.automation.launchSlot(command.owner, command.slotId)
        if (!this.transport.playing) this.newRun()
        this.transport.play()
        break
      case 'automation/configure':
        this.flushSends()
        this.curves.clear()
        this.curveList = []
        this.targetMetadata = new WeakMap()
        // Every lane's target is described now, not at its first write: a region's lanes first play when the song reaches it.
        for (const track of command.tracks) for (const clip of track.clips) for (const lane of clip?.lanes ?? []) this.metadataOf(lane.target)
        for (const entry of command.timeline?.owners ?? []) for (const lane of entry.lanes) this.metadataOf(lane.target)
        for (const region of command.timeline?.regions ?? []) for (const lane of region.lanes) this.metadataOf(lane.target)
        this.automation.configure(command.tracks, new Map([...this.tracks].map(([id, track]) => [id, track.status()])), command.timeline)
        for (const [id, track] of this.tracks) if (track instanceof TrackRuntime) track.setAutomationNoteGraph(command.tracks.find((t) => t.trackId === id)?.noteGraph ?? command.timeline?.noteGraphs?.[id])
        break
      case 'automation/overrides': this.automation.setOverrides(command.values, command.revision); break
      case 'engine/watchParams':
        this.watched = command.owner
        if (command.owner === null) {
          this.effectiveReport.clear()
          this.powerReport.clear()
        }
        break
      case 'track/noteOn':
        this.instrument(command.trackId)?.noteOn(command.note, command.pitch, command.velocity)
        break
      case 'track/noteOff':
        this.instrument(command.trackId)?.noteOff(command.note)
        break
      case 'track/expression':
        if (isExpressionControl(command.control)) {
          const io = this.expressionValue
          io[0] = command.value
          this.instrument(command.trackId)?.expressAt(command.sourceId, command.channel, command.control, io)
        }
        break
      case 'notes/sustain': {
        // Over the instrument tracks' list, kept between edits: a `Map`'s iterator would be made for every pedal.
        const tracks = this.noteTracks()
        for (let t = 0; t < tracks.length; t++) (tracks[t] as TrackRuntime).sustain(command.sourceId, command.channel, command.down)
        break
      }
      case 'notes/releaseSource':
        this.cancelNotes({ source: this.sources.live(command.sourceId), ...(command.channel === undefined ? {} : { channel: command.channel }) })
        for (const track of this.tracks.values()) if (track instanceof TrackRuntime) track.restExpression(command.sourceId, command.channel)
        break
      case 'notes/panic':
        this.cancelNotes()
        this.restExpression()
        break
      case 'transport/play':
        // During a count-in the transport is about to start.
        if (!this.counting) this.playSession()
        break
      case 'transport/countIn':
        this.countIn(command.bars, command.then)
        break
      case 'transport/stop':
        this.stopTransport()
        break
      case 'transport/metronome':
        this.metronome.set(command.on, command.level)
        break
      case 'transport/setTempo':
        this.transport.setTempo(command.bpm)
        // The nodes follow the tempo too (a Clock counting beats), so every graph is told, the master's included.
        for (const track of this.tracks.values()) track.setTempo(command.bpm)
        this.master.setTempo(command.bpm)
        break
      case 'arrangement/set':
        for (const track of this.tracks.values()) track.setArrangement(command.clips)
        break
      case 'arrangement/play':
        // During a count-in, an arrangement start becomes what it starts.
        if (this.counting) { this.counting.then = command; break }
        // A seek while the arrangement plays releases what was sounding, as the loop's jump does.
        if (this.playbackMode === 'arrangement' && this.transport.playing) {
          this.newRun()
          this.seekArrangement(command.fromBeat ?? 0)
          break
        }
        this.newRun()
        this.playbackMode = 'arrangement'
        this.automation.setArrangement(true)
        this.transport.seek(command.fromBeat ?? 0)
        this.transport.play()
        for (const track of this.tracks.values()) track.setMode('arrangement')
        break
      case 'arrangement/stop':
        this.stopTransport()
        break
      case 'arrangement/setLoop':
        this.transport.loop = command.loop
        break
      case 'track/add':
        // Both graphs of an instrument as plans (one carrying `fx` in place of `fxPlan` is refused as the patch form).
        this.checked(command.type, command.fxPlan)
        if (command.kind === 'instrument') this.checked(command.type, command.plan)
        if (this.tracks.has(command.trackId)) {
          this.cancelTrackNotes(command.trackId)
          this.tracks.get(command.trackId)?.dropBuilds()
        }
        this.invalidateOrder()
        this.tracks.set(command.trackId, this.createTrack(command))
        this.setRoute(command.trackId, command.output ?? null)
        // A track added mid-arrangement follows the timeline like the rest.
        if (this.playbackMode === 'arrangement') this.tracks.get(command.trackId)?.setMode('arrangement')
        break
      case 'track/remove':
        this.removeTrack(command.trackId)
        break
      case 'track/setOutput':
        this.setRoute(command.trackId, command.output)
        this.invalidateOrder()
        break
      case 'track/setLayout': {
        // Checked first: `?.` skips its arguments when the track is missing.
        const plan = this.checked(command.type, command.plan)
        // The graph is built again at the new width, and the boards a return or a bus reads are made again at theirs, when it is installed.
        this.tracks.get(command.trackId)?.setLayout(command.layout, plan, this.invalidate)
        this.invalidateOrder()
        break
      }
      case 'track/setPatch': {
        const plan = this.checked(command.type, command.plan)
        // Installed by identity, the notes going on (ADR-0010 rule 3); only the fallback, a whole replacement, ends the track's notes.
        this.instrument(command.trackId)?.setPatch(plan, this.notesEnder(command.trackId))
        break
      }
      case 'master/setFx':
        this.master.build(this.checked(command.type, command.plan))
        break
      case 'master/setParam':
        this.setValue[0] = command.value
        this.master.setParamAt(command.nodeId, command.paramId, this.setValue)
        break
      case 'master/setRouteDepth':
        this.setValue[0] = command.depth
        this.master.setRouteDepthAt(command.wireId, this.setValue)
        break
      case 'master/setSample':
        this.master.setSample(command.nodeId, command.sampleId)
        break
      case 'track/setFx': {
        const plan = this.checked(command.type, command.plan)
        // Which returns it sends to may have changed: the order is worked out again when the graph is installed, and now.
        this.tracks.get(command.trackId)?.setFx(plan, this.invalidate)
        this.invalidateOrder()
        break
      }
      case 'track/setNoteGraph':
        if (this.instrument(command.trackId)?.setNoteGraph(command.graph)) {
          this.cancelTrackNotes(command.trackId)
          this.invalidateOrder()
        }
        break
      case 'track/setVoices': {
        // A structural change (the count, the lanes, the spread across 0) builds the instrument from the plan it carries, by identity
        // over the running one: the notes that sound go on (ADR-0010 rule 2); the other settings are set on the running pool.
        if (command.plan !== undefined) this.checked(command.type, command.plan)
        // Only a structural one carries a plan, and only its fallback (a whole replacement) ends the notes: a set of the voices allocates
        // nothing.
        this.instrument(command.trackId)?.setVoices(command.voices, command.plan, command.plan === undefined ? undefined : this.notesEnder(command.trackId))
        break
      }
      case 'track/setBendRange':
        this.instrument(command.trackId)?.setBendRange(command.bendRange)
        break
      case 'track/setTuning':
        this.instrument(command.trackId)?.setTuning(command.tuning ?? undefined)
        break
      case 'tuning/setFile':
        this.samples.setTuning(command.tuningId, command.data)
        break
      case 'track/setClips':
        this.instrument(command.trackId)?.setClips(command.clips)
        break
      case 'track/setAudioClips':
        this.audio(command.trackId)?.setClips(command.clips)
        break
      case 'track/setVolume': {
        const track = this.tracks.get(command.trackId)
        this.setValue[0] = command.volume
        if (track) track.strip.setVolumeAt(this.setValue)
        break
      }
      case 'track/setPan': {
        const track = this.tracks.get(command.trackId)
        this.setValue[0] = command.pan
        if (track) track.strip.setPanAt(this.setValue)
        break
      }
      case 'track/setMute': {
        const track = this.tracks.get(command.trackId)
        if (track) track.strip.muted = command.muted
        this.mixStateStale = true
        break
      }
      case 'track/setSolo': {
        const track = this.tracks.get(command.trackId)
        if (track) track.strip.soloed = command.soloed
        this.mixStateStale = true
        break
      }
      case 'master/setVolume':
        this.setValue[0] = command.volume
        this.setMasterVolume(this.setValue)
        break
      case 'track/setSends':
        this.flushSends()
        if (this.setSendsInPlace(command.trackId, command.sends)) break
        this.automationSends.set(command.trackId, { ...command.sends })
        this.setSendLevels(command.trackId, command.sends)
        break
      case 'track/setParam':
        this.setValue[0] = command.value
        this.tracks.get(command.trackId)?.setParamAt(command.nodeId, command.paramId, this.setValue, command.graph)
        break
      case 'track/setRouteDepth':
        this.setValue[0] = command.depth
        this.tracks.get(command.trackId)?.setRouteDepthAt(command.wireId, this.setValue, command.graph)
        break
      case 'track/setSample':
        this.tracks.get(command.trackId)?.setSample(command.nodeId, command.sampleId)
        break
      case 'sample/add':
        this.samples.set(command.sample)
        break
      case 'sample/remove':
        this.samples.delete(command.sampleId)
        break
      case 'sample/setLoop':
        this.samples.setLoop(command.sampleId, command.loop)
        break
      case 'sample/setChannels':
        this.samples.setChannels(command.sampleId, command.channels)
        break
      case 'sample/preview': {
        const sample = this.samples.get(command.sampleId)
        if (sample) this.preview.start(sample, command)
        break
      }
      case 'sample/stopPreview':
        this.preview.stop()
        break
      case 'track/audition':
        this.instrument(command.trackId)?.auditionNote(command.pitch, command.velocity)
        break
      case 'track/stop':
        this.automation.stopTrack(command.trackId)
        this.tracks.get(command.trackId)?.stopClip()
        break
      case 'clip/launch':
      case 'scene/launch':
        // During a count-in, a launch is queued and starts with the transport.
        this.queueLaunch(command)
        if (!this.counting) this.playSession()
        break
    }
  }

  /** Queues a clip or a scene on the launchers, in session mode, without starting the transport. */
  private queueLaunch(command: Extract<CountInStart, { type: 'clip/launch' | 'scene/launch' }>): void {
    this.sessionMode()
    if (command.type === 'clip/launch') {
      this.automation.launch(command.trackId, command.clipId)
      this.tracks.get(command.trackId)?.launchClip(command.clipId)
      return
    }
    this.automation.scene(command.scene, command.trackIds)
    for (const [id, track] of this.tracks) if (!command.trackIds || command.trackIds.includes(id)) track.launchScene(command.scene)
  }

  /**
   * Starts a count-in from a stopped transport: `bars` bars of clicks, then `then` on the frame it ends. Launches are
   * queued now, so they show as waiting. While playing, or with no bars, `then` runs at once; a second count-in
   * replaces what the first starts.
   */
  private countIn(bars: number, then: CountInStart): void {
    const whole = Number.isFinite(bars) ? Math.max(0, Math.round(bars)) : 0
    if (this.transport.playing || (whole === 0 && !this.counting)) { this.apply(then); return }
    if (then.type === 'clip/launch' || then.type === 'scene/launch') this.queueLaunch(then)
    if (this.counting) { this.counting.then = then; return }
    this.newRun()
    this.counting = { left: whole * this.transport.beatsPerBar, bars: whole, then }
  }

  /** Ends the count-in on this frame: the transport starts as `then` says. */
  private endCountIn(): void {
    const then = this.counting!.then
    this.counting = null
    this.keepRun = true
    try {
      if (then.type === 'arrangement/play') this.apply(then)
      else this.playSession()
    } finally {
      this.keepRun = false
    }
  }

  /** A new run of the transport: a start or a seek. Not for a count-in's own start, which continues its run. */
  private newRun(): void {
    if (this.keepRun) return
    this.run++
    this.lap = 0
    // Each instrument's note-on counter and last note start again (ADR-0012 rule 1), so a live run and a bounce start alike.
    for (const track of this.tracks.values()) if (track instanceof TrackRuntime) track.newRun()
  }

  /** Fills `left`/`right` with audio, advancing the transport. Buffers may be any length. */
  render(left: Float32Array, right: Float32Array): void {
    left.fill(0)
    right.fill(0)
    this.jump = null
    for (let offset = 0; offset < left.length;) {
      // Note-graph automation schedules at sample boundaries; audio and mixer curves keep block processing.
      let frames = Math.min(MAX_BLOCK_FRAMES, left.length - offset)
      // A block never crosses the loop's end: it stops on the last sample before it, and the position jumps back.
      const toLoopEnd = this.playbackMode === 'arrangement' && this.transport.playing ? this.transport.framesToLoopEnd() : null
      if (toLoopEnd !== null) frames = Math.min(frames, toLoopEnd)
      const beatsPerSample = this.transport.beatsPerSample
      this.beatsPerSample = beatsPerSample
      // A count-in ends on a block's edge too: the transport starts on its first sample.
      const counting = this.counting
      if (counting) frames = Math.min(frames, Math.max(1, Math.ceil(counting.left / beatsPerSample - 1e-6)))
      const clock = this.clickClock
      clock.running = this.transport.playing || counting !== null
      if (clock.running) clock.beat = this.transport.playing ? this.transport.positionBeats : -counting!.left
      clock.beatsPerSample = beatsPerSample
      // The pending builds take their slice, and those ready are installed, at the edge of a quantum's first block (ADR-0010 rule
      // 2): once per 128 frames of output, never again in a quantum a loop's end or a count-in's split.
      if (this.framesSinceBuild >= MAX_BLOCK_FRAMES) {
        this.framesSinceBuild -= MAX_BLOCK_FRAMES
        this.builds.step()
        if (this.failedStarts.length > 0) this.removeFailedStarts()
      }
      this.renderBlock(left, right, offset, frames)
      this.framesSinceBuild += frames
      // The click is not part of the mix: it comes after the master graph and fader, as the preview does. A count-in
      // clicks whether the metronome is on or not.
      this.metronome.mixInto(left, right, offset, frames, clock, counting !== null)
      offset += frames
      if (counting && this.counting === counting) {
        counting.left -= frames * beatsPerSample
        if (counting.left <= 1e-9) {
          this.endCountIn()
          if (this.transport.playing) this.jump = { frame: offset, beat: this.transport.positionBeats }
        }
      }
      const beat = toLoopEnd === null ? null : this.transport.loopJump()
      if (beat !== null) {
        this.seekArrangement(beat, this.transport.loop!.from)
        this.lap++
        this.jump = { frame: offset, beat }
      }
    }
    // A sample being auditioned is not part of the mix, so it skips the master graph.
    this.preview.mixInto(left, right)
    softClip(left)
    softClip(right)
    this.peak = Math.max(this.peak, peakOf(left), peakOf(right))
  }

  /**
   * The last place the clock jumped in the latest `render` call (a loop jump, or the start after a count-in), `frame`
   * samples into it, or null; the recording clock anchors on it.
   */
  lastClockEdge(): { readonly frame: number; readonly beat: number } | null {
    return this.jump
  }

  /** Clock-only snapshot: no readout traversal, peak reset or audio-state mutation. */
  clock(): Pick<EngineStatus, 'tempo' | 'playing' | 'beat' | 'countIn' | 'run' | 'lap'> {
    const countIn = this.countInStatus()
    return { tempo: this.transport.tempo, playing: this.transport.playing, beat: this.transport.positionBeats, run: this.run, lap: this.lap, ...(countIn && { countIn }) }
  }

  private countInStatus(): EngineStatus['countIn'] {
    if (!this.counting) return undefined
    return { barsLeft: Math.max(1, Math.ceil(this.counting.left / this.transport.beatsPerBar - 1e-9)), beat: -this.counting.left }
  }

  /**
   * The effective values of the watched owner's graphs as the last block left them (`engine/watchParams`), or undefined while
   * nothing is watched or the owner is gone. Allocates nothing once the owner's graphs are known (see `EffectiveReport`); the record
   * is the same object every call.
   */
  effective(): EffectiveStatus | undefined {
    const watched = this.watched
    if (watched === null) return undefined
    if (watched === 'master') return this.effectiveReport.read(watched, null, this.master.effective())
    const track = this.tracks.get(watched)
    return track === undefined ? undefined : this.effectiveReport.read(watched, track.effectivePatch(), track.effectiveFx())
  }

  /**
   * The power state of each part of the watched owner's graphs as the last block left them (`engine/watchParams`, I4b decision 24),
   * or undefined while nothing is watched or the owner is gone. Read only: it changes nothing the engine renders. Allocates nothing
   * once the owner's graphs are known (see `PowerReport`); the record is the same object every call.
   */
  power(): PowerStatus | undefined {
    const watched = this.watched
    if (watched === null) return undefined
    if (watched === 'master') return this.powerReport.read(watched, null, this.master.effective())
    const track = this.tracks.get(watched)
    return track === undefined ? undefined : this.powerReport.read(watched, track.effectivePatch(), track.effectiveFx())
  }

  /** Snapshot for display. Reading it also resets the output-level peak. */
  status(): EngineStatus {
    const tracks: Record<string, LauncherStatus> = {}
    for (const [id, track] of this.tracks) tracks[id] = this.automation.slotStatus({ kind: 'track', trackId: id }) ?? track.status()
    const peaks: Record<string, number> = {}
    for (const [id, track] of this.tracks) peaks[id] = track.strip.takePeak()
    const peak = this.peak
    this.peak = 0 // each snapshot reports the level since the previous one
    const readouts: Record<string, Readonly<Record<string, number>>> = {}
    for (const [id, track] of this.tracks) {
      const found = track.readouts()
      if (Object.keys(found).length > 0) readouts[id] = found
    }
    const masterReadouts = this.master.readouts()
    if (Object.keys(masterReadouts).length > 0) readouts.master = masterReadouts
    const preview = this.preview.position()
    const countIn = this.countInStatus()
    const effective = this.effective()
    const power = effective && this.power()
    return { ...(countIn && { countIn }), ...(effective && { effective }), ...(power && { power }), tempo: this.transport.tempo, masterAutomation: this.automation.slotStatus({ kind: 'master' }), automationOverrides: this.automation.overrideValues(), automationOverrideRevision: this.automation.overrideRevision, automation: this.automation.readouts(), playing: this.transport.playing, mode: this.playbackMode, beat: this.transport.positionBeats, run: this.run, lap: this.lap, peak, peaks, nonFinite: this.nonFinite.frames, readouts, tracks, ...(preview && { preview }) }
  }

  /** Structural edits cancel the affected track and every transitive note reader, without touching unrelated tracks. */
  private cancelTrackNotes(trackId: string): void {
    const affected = new Set([trackId])
    let grew = true
    while (grew) {
      grew = false
      for (const [id, track] of this.tracks) {
        if (!affected.has(id) && track.tapSources().some((source) => affected.has(source))) {
          affected.add(id)
          grew = true
        }
      }
    }
    for (const id of affected) this.instrument(id)?.cancelNotes()
  }

  /** A track removed (`track/remove`): a removed track may have generated notes in downstream readers, which are cancelled too. */
  private removeTrack(trackId: string): void {
    this.cancelTrackNotes(trackId)
    this.invalidateOrder()
    this.tracks.get(trackId)?.dropBuilds()
    this.tracks.delete(trackId)
    this.routes.delete(trackId)
    this.noteTaps.delete(trackId)
  }

  /**
   * The new tracks whose first build failed in the last slice, removed as an add that failed is never made (the failure is counted,
   * `building.failures`); one replaced by another add since is left.
   */
  private removeFailedStarts(): void {
    for (const [trackId, track] of this.failedStarts.splice(0)) if (this.tracks.get(trackId) === track) this.removeTrack(trackId)
  }

  /**
   * What ends `trackId`'s notes at an install that replaces its instrument whole (`cancelTrackNotes`): the fallback of a `track/setPatch`
   * or of a rebuilding `track/setVoices`. Made here, not in `applyPlanned`: a closure there would make V8 allocate a context on every
   * command, the sets that stream every block among them.
   */
  private notesEnder(trackId: string): () => void {
    return () => this.cancelTrackNotes(trackId)
  }

  private cancelNotes(scope?: NoteScope): void {
    for (const track of this.tracks.values()) if (track instanceof TrackRuntime) track.cancelNotes(scope)
  }

  /**
   * Moves the playing arrangement to `beat` (events from `eventsFrom`, after a loop jump): the timeline's held notes are
   * released there, so their tails start at the jump, and audio regions fade out in 5 ms and restart in phase under
   * the new position. Live notes keep sounding.
   */
  private seekArrangement(beat: number, eventsFrom?: number): void {
    this.transport.seek(beat, eventsFrom)
    // A track's notes may come from another track's timeline through a tap: release every source it can hear.
    for (const { tracks, ids } of this.components()) for (const track of tracks) for (const id of ids) track.cancelNotes({ source: this.sources.clip(id) })
    for (const track of this.tracks.values()) if (track instanceof AudioTrackRuntime) track.seekArrangement()
  }

  private stopTransport(): void {
    this.counting = null
    this.automation.reset()
    this.transport.stop()
    for (const track of this.tracks.values()) track.reset()
    this.restExpression()
  }

  /** Puts every instrument track's wheel, pressure and CCs back at rest (Panic, ■). */
  private restExpression(): void {
    for (const track of this.tracks.values()) if (track instanceof TrackRuntime) track.restExpression()
  }

  /** Plays with the session launchers as the event source (switching back from the arrangement if needed). */
  private playSession(): void {
    if (!this.transport.playing) this.newRun()
    this.sessionMode()
    this.transport.play()
  }

  private sessionMode(): void {
    if (this.playbackMode !== 'session') {
      this.playbackMode = 'session'
      this.automation.setArrangement(false)
      for (const track of this.tracks.values()) track.setMode('session')
    }
  }

  /** Runs the mix of the block through the master graph and the master fader, in place. */
  private processMaster(left: Float32Array, right: Float32Array, offset: number, frames: number): void {
    const input = this.masterInput
    const inputLeft = input[0] as Float32Array, inputRight = input[1] as Float32Array
    for (let i = 0; i < frames; i++) {
      inputLeft[i] = left[offset + i] ?? 0
      inputRight[i] = right[offset + i] ?? 0
    }
    // The master's input board (ADR-0003 "Safety"): every track's output is finite, but faders and the sum can carry it past
    // float32's range, so it is made finite and counted before the master graph reads it.
    this.nonFinite.frames += sanitizeFrames(inputLeft, frames) + sanitizeFrames(inputRight, frames)
    const output = this.master.process(input, frames)
    // The master always runs a graph (its default is built in the constructor); were none to run, it would be silent.
    if (output === null) {
      left.fill(0, offset, offset + frames)
      right.fill(0, offset, offset + frames)
      return
    }
    const outputLeft = output[0] as Float32Array, outputRight = output[1] as Float32Array
    // A curve, or the ramp after a set from outside, or the value held; a curve ends a ramp.
    let curve = this.masterVolumeCurve
    if (curve !== null) {
      // A curve whose frames carry the ramp (a lane handed its value back in it) moves the ramp on under it.
      if (this.masterCarry >= frames) {
        this.masterRamp.skip(frames)
        this.masterCarry -= frames
        // The value set is the ramp's end, not the curve's last frame written into `masterVolume`.
        this.masterVolume = this.masterRamp.state[RAMP_TO] as number
      } else {
        // A lane writes on the fader in this block (or none carries it): the ramp is over, the value follows the curve.
        this.masterCarry = 0
        this.masterValue[0] = this.masterVolume
        this.masterRamp.hold(this.masterValue, 0)
      }
    } else {
      this.masterCarry = 0
      if (this.masterRamp.active && this.masterRamp.fill64(this.masterLane, frames)) curve = this.masterLane
    }
    this.masterStarted = true
    // The fader picked without `?.`/`??`: a number that is either a curve's element or a field would be boxed every frame.
    const knob = this.masterVolume
    for (let i = 0; i < frames; i++) {
      const volume = curve !== null ? (curve[i] as number) : knob
      left[offset + i] = (outputLeft[i] as number) * volume
      right[offset + i] = (outputRight[i] as number) * volume
    }
  }

  /**
   * One block (I4a decision 13; ADR-0005 "Blocks and events"): every track's events are collected first, each at its frame, the audio
   * tracks' starts and stops run in their own playback as they are reached, and the curves are filled for the block's frames; then
   * every track renders the block once, in the mix order (`mixBlock`), an instrument track running its own notes at their frames as
   * it renders. The planning horizons (at the audio events and the one-shots' ends) and the per-frame cadence of the tracks with note
   * controls stay as they were, for scheduling only.
   */
  private renderBlock(left: Float32Array, right: Float32Array, offset: number, frames: number): void {
    const timing = this.mixTiming
    timing.beat = this.transport.positionBeats
    timing.beatsPerSample = this.beatsPerSample
    const audioTracks = this.audioTracks()
    for (let t = 0; t < audioTracks.length; t++) audioTracks[t]!.track.startBlock(timing)
    const audioEvents = this.audioEvents
    audioEvents.clear()
    if (this.transport.playing) {
      const order = this.scheduleTracks()
      for (let t = 0; t < order.length; t++) {
        const track = order[t] as PlayableTrack
        if (track instanceof TrackRuntime) continue
        const start = audioEvents.count
        const range = this.scheduleRange
        this.transport.eventsInto(0, frames, range)
        range.playing = false
        track.schedule(range, this.noteTaps, audioEvents)
        const rank = this.scheduleRanks.get(track)!
        for (let i = start; i < audioEvents.count; i++) {
          const event = audioEvents.at(i)
          event.frame = this.eventFrame(event.beat, this.transport.positionBeats, frames)
          event.order = rank
        }
      }
    }
    audioEvents.sort(false)
    const instruments = this.noteTracks()
    if (!this.automation.configured && !hasNoteControls(instruments)) {
      // No ownership/curves/helper clock needs a planning horizon. Retain the established interval path,
      // including audio clip actions and generators, without paying automation's bookkeeping per block.
      this.collectEvents(0, frames, instruments, instruments.length)
      // Each start or stop at its frame in its track's own playback, which reads the clip audio up to it first.
      for (let i = 0; i < audioEvents.count; i++) ScheduledEvents.run(audioEvents.at(i))
      this.mixBlock(left, right, offset, frames)
      this.transport.advance(frames)
      this.noteBeat += frames * this.beatsPerSample
      return
    }
    const curves = this.curveList
    // A curve stands for the whole block (`Curve`): its frames are filled as the horizons are planned, and handed over once.
    for (let c = 0; c < curves.length; c++) curves[c]!.used = false
    const horizon = this.horizonTiming
    const collecting = this.collectingState
    collecting.frames = frames
    let cursor = 0, audioIndex = 0
    while (cursor < frames) {
      // Apply starts/stops before discovering the new state's one-shot horizon.
      while (audioIndex < audioEvents.count && audioEvents.at(audioIndex).frame === cursor) ScheduledEvents.run(audioEvents.at(audioIndex++))
      let end = audioIndex < audioEvents.count ? audioEvents.at(audioIndex).frame : frames
      for (let t = 0; t < audioTracks.length; t++) {
        const { id, track } = audioTracks[t]!
        // Where a one-shot ends is read from where the track's playback is: up to the horizon's start (the last horizon's end read it).
        horizon.beat = this.transport.positionBeats + cursor * this.beatsPerSample
        horizon.beatsPerSample = this.beatsPerSample
        const remaining = track.framesUntilEnd(horizon)
        if (remaining === 0) { track.finishClip(this.transport.positionBeats + cursor * this.beatsPerSample); this.automation.finish(id) }
        else end = Math.min(end, cursor + remaining)
      }
      // A zero-length lifecycle was committed above; every planned horizon must now advance.
      if (end <= cursor) throw new Error('Non-progressing audio planning horizon')
      this.automation.copyOverrides(this.horizonEntryOverrides)
      collecting.frame = cursor
      this.collecting = collecting
      // Commit first-sample ownership and note values before any interval scheduling. A constant-range
      // proof may then retain the established processor without observing a later sample's parameters.
      const span = this.tickSpan
      if (this.transport.playing && this.automation.configured) {
        span.from = this.transport.positionBeats + cursor * this.beatsPerSample
        span.to = this.transport.positionBeats + (cursor + 1) * this.beatsPerSample
        this.automation.tick(span)
      }
      span.from = this.transport.positionBeats + cursor * this.beatsPerSample
      span.to = this.transport.positionBeats + end * this.beatsPerSample
      this.planNoteComponents(span)
      // Disconnected components cannot read each other's taps. Fixed-parameter components retain their
      // established interval processors (including autonomous generators); affected components keep sample cadence.
      this.collectEvents(cursor, end - cursor, this.intervalTracks, this.intervalCount)
      if (this.sampleCount) {
        for (let frame = cursor; frame < end; frame++) {
          collecting.frame = frame
          if (frame > cursor && this.transport.playing && this.automation.configured) {
            span.from = this.transport.positionBeats + frame * this.beatsPerSample
            span.to = this.transport.positionBeats + (frame + 1) * this.beatsPerSample
            this.automation.tick(span)
          }
          this.collectEvents(frame, 1, this.sampleTracks, this.sampleCount)
        }
      } else if (this.transport.playing && this.automation.configured) {
        for (let frame = cursor + 1; frame < end; frame++) {
          collecting.frame = frame
          span.from = this.transport.positionBeats + frame * this.beatsPerSample
          span.to = this.transport.positionBeats + (frame + 1) * this.beatsPerSample
          this.automation.tick(span)
        }
      }
      this.collecting = null
      // The clip audio up to the horizon's end: a one-shot that ends there releases its track's lanes before the next horizon is planned.
      for (let t = 0; t < audioTracks.length; t++) {
        const { id, track } = audioTracks[t]!
        track.playTo(end)
        if (!track.playingClipId()) this.automation.finish(id)
      }
      cursor = end
    }
    for (let c = 0; c < curves.length; c++) {
      const curve = curves[c]!
      if (!curve.used) continue
      this.fillCurveTo(curve, frames, frames)
      curve.last = curve.values[frames - 1]!
    }
    this.mixBlock(left, right, offset, frames)
    this.transport.advance(frames)
    this.noteBeat += frames * this.beatsPerSample
  }

  private eventFrame(beat: number, from: number, frames: number): number {
    // `Math.max(0, Math.min(frames - 1, frame))` written out (a tier that calls the builtins boxes their result, and a frame
    // rounded to −0 is boxed); every result it gives, its own.
    const frame = Math.round((beat - from) / this.beatsPerSample)
    const last = frames - 1
    const capped = frame < last ? frame : frame !== frame ? frame : last
    return capped > 0 ? capped : capped !== capped ? capped : 0
  }

  /**
   * Schedules the first `count` of `tracks` over `frames` samples from `cursor`, each into its own list (`TrackRuntime.scheduled`), each
   * event at its frame of the block, which the track runs it at as it renders (I4a decision 13).
   */
  private collectEvents(cursor: number, frames: number, tracks: readonly TrackRuntime[], count: number): void {
    const from = this.noteBeat + cursor * this.beatsPerSample
    const to = from + frames * this.beatsPerSample
    this.noteTaps.clear()
    const range = this.scheduleRange
    for (let t = 0; t < count; t++) {
      const track = tracks[t] as TrackRuntime
      const scheduled = track.scheduled
      const start = scheduled.count
      range.from = from
      range.to = to
      range.playing = this.transport.playing
      const events = this.eventsSpan
      this.transport.eventsInto(cursor, cursor + frames, events)
      if (range.playing) range.transportFrom = events.from
      range.transportTo = events.to
      track.schedule(range, this.noteTaps)
      this.placeFrames(scheduled, start, cursor, frames)
    }
  }

  /**
   * The frames of the rows `start` on of a track's list, scheduled over `frames` samples from `cursor`: each its beat rounded to a frame of
   * the block (`eventFrame`, written out here over the list's own columns, so no beat crosses a call: a double passed to one is boxed).
   */
  private placeFrames(list: NoteEvents, start: number, cursor: number, frames: number): void {
    const from = this.noteBeat + cursor * this.beatsPerSample
    const beatsPerSample = this.beatsPerSample
    const last = frames - 1
    const beats = list.beat, placed = list.frame
    for (let i = start; i < list.count; i++) {
      const frame = Math.round(((beats[i] as number) - from) / beatsPerSample)
      const capped = frame < last ? frame : frame !== frame ? frame : last
      placed[i] = cursor + (capped > 0 ? capped : capped !== capped ? capped : 0)
    }
  }

  /**
   * Mixes the block's `frames` samples, once: every curve handed to its target, every track in the mix order (an instrument track
   * running its notes at their frames as it renders, an audio track's playback read to the block's end), the boards and the master.
   */
  private mixBlock(left: Float32Array, right: Float32Array, blockOffset: number, frames: number): void {
    this.master.clearAutomation()
    this.masterVolumeCurve = null
    const tracks = this.allTracks()
    for (let t = 0; t < tracks.length; t++) {
      const track = tracks[t] as PlayableTrack
      track.clearAutomation()
      track.strip.clearAutomation()
    }
    const curves = this.curveList
    for (let c = 0; c < curves.length; c++) {
      const curve = curves[c]!
      if (!curve.used) continue
      const { target } = curve
      const values = curve.values
      if (target.owner.kind === 'master') {
        if (target.kind === 'graph') this.master.setAutomationCurve(curve.nodeId, target.paramId, values)
        else { this.masterVolumeCurve = values; this.masterVolume = values[frames - 1]! }
        continue
      }
      // A group owner is its bus's channel, keyed by the group's id.
      const ownerId = controlOwnerId(target.owner)!
      const track = this.tracks.get(ownerId)
      if (!track) continue
      if (target.kind === 'graph') track.setAutomationCurve(curve.nodeId, target.paramId, values, target.domain)
      else if (target.kind === 'expression') continue
      else if (target.control === 'volume') { track.strip.volumeCurve = values; track.strip.volume = values[frames - 1]! }
      else if (target.control === 'pan') { track.strip.panCurve = values; track.strip.pan = values[frames - 1]! }
      else {
        track.strip.setSendCurve(target.returnId, values)
        let sends = this.automationSends.get(ownerId)
        // A send the track already has changes its level in place; a new one goes through `setSends` (and may reorder the mix).
        const known = sends !== undefined && Object.prototype.hasOwnProperty.call(sends, target.returnId)
        if (known && track.setSendLevel(target.returnId, values, frames - 1)) {
          // The owner's levels object takes the level before anything reads it (`flushSends`): stored there by key every
          // block, it would be boxed.
          // A lane that handed the level back in this block leaves the value it handed back, the ramp's end, not a frame partway.
          if (Number.isNaN(curve.handedTo)) curve.sendLevel = values[frames - 1]!
          else curve.sendLevel = curve.handedTo
          if (!curve.sendDirty) {
            curve.sendDirty = true
            this.dirtySends[this.dirtySendCount++] = curve
          }
        } else {
          this.flushSends()
          if (!sends) this.automationSends.set(ownerId, (sends = {}))
          if (Number.isNaN(curve.handedTo)) sends[target.returnId] = values[frames - 1]!
          else sends[target.returnId] = curve.handedTo
          this.setSendLevels(ownerId, sends)
        }
      }
    }
    const mix = this.mixContext
    // Tracks come after the ones they take sound from, so what they read from the boards is complete.
    if (this.mixStateStale) this.updateMixState()
    // Every strip's fades move on by the block, heard or held, before anything of it is sent or mixed (I5 step 13).
    for (let t = 0; t < tracks.length; t++) (tracks[t] as PlayableTrack).strip.startBlock(frames)
    this.sends.clear(frames)
    this.outputs.clear(frames)
    this.audioTaps.clear(frames)
    const order = this.mixTracks()
    for (let t = 0; t < order.length; t++) {
      const entry = order[t]!
      const id = entry[0], track = entry[1]
      // A member of a bus adds to the bus's slot, at its start; everything else to the master, at the block's place in the output.
      const bus = this.outputs.channels(this.routes.get(id) ?? '')
      // A mono bus has one channel: the strip, the converter slot, folds the track into it (`ChannelStrip.monoDestination`).
      track.strip.monoDestination = bus !== undefined && bus.length === 1
      if (bus) track.mixInto(bus[0] as Float32Array, (bus[1] ?? bus[0]) as Float32Array, 0, frames, mix)
      else track.mixInto(left, right, blockOffset, frames, mix)
    }
    this.processMaster(left, right, blockOffset, frames)
    const audioTracks = this.audioTracks()
    for (let t = 0; t < audioTracks.length; t++) {
      const { id, track } = audioTracks[t]!
      if (!track.playingClipId()) this.automation.finish(id)
    }
  }

  /**
   * Writes the send levels the mix changed in place into their owners' `automationSends`, as it once did every stretch;
   * called before that map is read or replaced.
   */
  private flushSends(): void {
    for (let i = 0; i < this.dirtySendCount; i++) {
      const curve = this.dirtySends[i]!
      curve.sendDirty = false
      const target = curve.target
      if (target.kind !== 'mixer' || target.control !== 'send') continue
      const sends = this.automationSends.get(controlOwnerId(target.owner)!)
      if (sends) sends[target.returnId] = curve.sendLevel
    }
    this.dirtySendCount = 0
  }

  /**
   * A change of a track's send levels only (the same returns, in the same order, as it has and as `automationSends` holds): each
   * level changes in place, ramping (`SendKnobs`), and nothing is allocated, so knobs can stream levels; false, changing
   * nothing, when the returns differ.
   */
  private setSendsInPlace(trackId: string, sends: Readonly<Record<string, number>>): boolean {
    const track = this.tracks.get(trackId)
    const levels = this.automationSends.get(trackId)
    if (!track || !levels || !sameKeys(levels, sends) || !track.sameSends(sends)) return false
    for (const id in sends) levels[id] = sends[id] as number
    track.setSends(sends)
    return true
  }

  /** Zero-valued destinations remain members: a curve may cross zero inside the next block. */
  private setSendLevels(trackId: string, sends: Readonly<Record<string, number>>): void {
    const track = this.tracks.get(trackId)
    if (!track) return
    const previous = track.sendTargets()
    track.setSends(sends)
    const next = track.sendTargets()
    if (previous.length !== next.length || previous.some(id => !next.includes(id))) this.invalidateOrder()
  }

  private invalidateOrder(): void {
    this.trackList = null
    this.audioTrackList = null
    this.scheduleOrder = null
    this.noteComponents = null
    this.instrumentOrder = null
    this.mixOrder = null
    this.mixStateStale = true // which tracks feed which returns may have changed
  }

  /** A channel's bus, or null for the master. */
  private setRoute(trackId: string, output: string | null): void {
    if (output === null) this.routes.delete(trackId)
    else this.routes.set(trackId, output)
  }

  /**
   * Works out, from every channel's mute and solo (the effective flags, through its groups), which channels are heard
   * and which sends are open (`mixState`, rules in docs/architecture/mixing-and-routing.md, "Mixer"). Done when something changes, never per
   * sample. A strip that starts or stops being heard, and a send that is blocked or unblocked, fade over the next 5 ms (`ChannelStrip`).
   */
  private updateMixState(): void {
    this.mixStateStale = false
    const channels: MixChannel[] = [...this.tracks].map(([id, track]) => ({
      id,
      kind: track instanceof ReturnTrackRuntime ? 'return' : track instanceof GroupBusRuntime ? 'bus' : 'track',
      muted: track.strip.muted,
      soloed: track.strip.soloed,
      output: this.routes.get(id) ?? null,
      sends: track.sendTargets(),
    }))
    const { heard, blocked } = mixState(channels)
    for (let c = 0; c < channels.length; c++) {
      const channel = channels[c] as MixChannel
      const strip = this.tracks.get(channel.id)!.strip
      // A change fades over 5 ms from the next block, on the strip and on each send it blocks or unblocks (I5 step 13).
      strip.audible = heard.has(channel.id)
      strip.setBlockedSends(blocked.get(channel.id)!, channel.sends)
    }
  }

  private noteTracks(): readonly TrackRuntime[] {
    return this.instrumentOrder ??= this.scheduleTracks().filter((track): track is TrackRuntime => track instanceof TrackRuntime)
  }

  /** Topology-only compilation: an undirected closure includes every upstream source and transitive reader. */
  private components(): readonly { tracks: readonly TrackRuntime[]; ids: readonly string[] }[] {
    return this.noteComponents ?? this.buildComponents()
  }

  private buildComponents(): readonly { tracks: readonly TrackRuntime[]; ids: readonly string[] }[] {
    const ordered = this.noteTracks()
    const ids = new Map([...this.tracks].map(([id, track]) => [track, id]))
    const neighbors = new Map(ordered.map(track => [track, new Set<TrackRuntime>()]))
    for (const track of ordered) for (const id of track.tapSources()) {
      const source = this.tracks.get(id)
      if (!(source instanceof TrackRuntime)) continue
      neighbors.get(track)!.add(source)
      neighbors.get(source)!.add(track)
    }
    const seen = new Set<TrackRuntime>()
    const components: { tracks: TrackRuntime[]; ids: string[] }[] = []
    for (const root of ordered) {
      if (seen.has(root)) continue
      const members = new Set<TrackRuntime>(), pending = [root]
      while (pending.length) {
        const track = pending.pop()!
        if (members.has(track)) continue
        members.add(track); seen.add(track)
        for (const neighbor of neighbors.get(track)!) pending.push(neighbor)
      }
      const tracks = ordered.filter(track => members.has(track))
      components.push({ tracks, ids: tracks.map(track => ids.get(track)!) })
    }
    return this.noteComponents = components
  }

  /** Sorts the instrument tracks into sample and interval cadence for the horizon `span` covers. */
  private planNoteComponents(span: BeatSpan): void {
    this.noteOwners.clear()
    if (this.transport.playing) this.automation.noteOwners(this.noteOwners, span)
    this.sampleCount = 0
    this.intervalCount = 0
    const components = this.components()
    for (let c = 0; c < components.length; c++) {
      const component = components[c]!
      let sample = false
      for (let i = 0; i < component.ids.length && !sample; i++) sample = this.noteOwners.has(component.ids[i]!)
      if (!sample) sample = hasNoteControls(component.tracks)
      for (let i = 0; i < component.tracks.length; i++) {
        if (sample) this.sampleTracks[this.sampleCount++] = component.tracks[i]!
        else this.intervalTracks[this.intervalCount++] = component.tracks[i]!
      }
    }
  }

  /** Every track, in the map's order. */
  private allTracks(): readonly PlayableTrack[] {
    return this.trackList ??= [...this.tracks.values()]
  }

  /** The audio tracks with their ids, in the map's order. */
  private audioTracks(): readonly { readonly id: string; readonly track: AudioTrackRuntime }[] {
    if (!this.audioTrackList) {
      this.audioTrackList = []
      for (const [id, track] of this.tracks) if (track instanceof AudioTrackRuntime) this.audioTrackList.push({ id, track })
    }
    return this.audioTrackList
  }

  /*
   * The orders below are read every block and worked out again only after a change, in a method of their own: a
   * closure that reads a method's locals (or `this`) makes it allocate a context on every call, even when the closure
   * is on a path not taken.
   */

  /** The tracks in the order their events are scheduled in: each after the tracks it takes notes from. */
  private scheduleTracks(): readonly PlayableTrack[] {
    return this.scheduleOrder ?? this.buildScheduleOrder()
  }

  private buildScheduleOrder(): readonly PlayableTrack[] {
    const order = this.sorted(new Map([...this.tracks].map(([id, track]) => [id, track.tapSources()])))
    this.scheduleOrder = order
    this.scheduleRanks.clear()
    order.forEach((track, index) => this.scheduleRanks.set(track, index))
    return order
  }

  /**
   * The tracks in the order they are mixed in: each return track after every track that sends to it, each bus after
   * the channels that sum into it, and each track after the tracks it takes audio from. Also prepares the boards that
   * carry that sound.
   */
  private mixTracks(): readonly (readonly [string, PlayableTrack])[] {
    return this.mixOrder ?? this.buildMixOrder()
  }

  private buildMixOrder(): readonly (readonly [string, PlayableTrack])[] {
    const needs = new Map<string, string[]>([...this.tracks].map(([id, track]) => [id, [...track.audioSources()]]))
    for (const [id, track] of this.tracks) {
      for (const target of track.sendTargets()) if (target !== id) needs.get(target)?.push(id)
    }
    for (const [id, bus] of this.routes) needs.get(bus)?.push(id)
    // A slot is as wide as its return's or bus's layout.
    const widthOf = (id: string): number => this.tracks.get(id)?.channels ?? 2
    this.sends.sync([...this.tracks].filter(([, track]) => track instanceof ReturnTrackRuntime).map(([id]) => id), widthOf)
    this.outputs.sync([...this.tracks].filter(([, track]) => track instanceof GroupBusRuntime).map(([id]) => id), widthOf)
    this.audioTaps.sync([...this.tracks.values()].flatMap((track) => track.audioSources()).filter((id) => this.tracks.has(id)))
    const ids = new Map([...this.tracks].map(([id, track]) => [track, id]))
    this.mixOrder = this.sorted(needs).map((track) => [ids.get(track)!, track] as const)
    return this.mixOrder
  }

  /**
   * The tracks sorted so each comes after those it `needs`. Tracks that need each other in a loop (the editor and
   * files prevent this) are put last and simply read nothing from one another.
   */
  private sorted(needs: ReadonlyMap<string, readonly string[]>): PlayableTrack[] {
    const done = new Set<string>()
    const order: PlayableTrack[] = []
    let progress = true
    while (progress) {
      progress = false
      for (const [id, track] of this.tracks) {
        if (done.has(id) || !(needs.get(id) ?? []).every((source) => done.has(source) || !this.tracks.has(source))) continue
        done.add(id)
        order.push(track)
        progress = true
      }
    }
    for (const [id, track] of this.tracks) if (!done.has(id)) order.push(track)
    return order
  }

  private createTrack(command: Extract<EngineCommand, { type: 'track/add' }>): PlayableTrack {
    const track = this.buildTrack(command)
    // A first build that fails in a slice (with a budget; without one the add throws) removes the track.
    track.whenStartFails = () => this.failedStarts.push([command.trackId, track])
    this.flushSends()
    if (command.kind !== 'return') this.automationSends.set(command.trackId, { ...command.sends })
    track.strip.pan = command.pan ?? 0
    track.strip.muted = command.muted ?? false
    track.strip.soloed = command.soloed ?? false
    // A track added after the tempo was set starts with it, not with 120.
    track.setTempo(this.transport.tempo)
    track.setBeatsPerBar(this.transport.beatsPerBar)
    return track
  }

  /** A track of the command's kind, made from the plans it carries (`applyPlanned` refused a `track/add` in the patch form). */
  private buildTrack(command: Extract<EngineCommand, { type: 'track/add' }>): PlayableTrack {
    switch (command.kind) {
      case 'return': {
        const track = new ReturnTrackRuntime(command.trackId, command.volume, this.sampleRate, this.samples, this.nonFinite, this.builds, command.layout)
        track.setFx(command.fxPlan as GraphPlan, this.invalidate)
        return track
      }
      case 'group': {
        const bus = new GroupBusRuntime(command.trackId, command.volume, this.sampleRate, this.samples, this.nonFinite, this.builds, command.layout)
        bus.setFx(command.fxPlan as GraphPlan, this.invalidate)
        bus.setSends(command.sends ?? {})
        return bus
      }
      case 'audio': {
        const track = new AudioTrackRuntime(command.trackId, command.clips, command.volume, this.samples, this.sampleRate, this.nonFinite, this.builds, command.layout)
        track.setFx(command.fxPlan as GraphPlan, this.invalidate)
        track.setSends(command.sends ?? {})
        return track
      }
      case 'instrument': {
        const track = new TrackRuntime(
          command.trackId,
          command.noteGraph,
          command.clips,
          command.volume,
          command.voices,
          this.sampleRate,
          this.samples,
          command.bendRange,
          this.nonFinite,
          this.builds,
          command.layout,
          command.tuning,
          this.sources,
        )
        // The instrument first, then its insert graph, as they have always been made; with no budget both are installed here.
        track.setPatch(command.plan as InstrumentPlan)
        track.setFx(command.fxPlan as GraphPlan, this.invalidate)
        track.setSends(command.sends ?? {})
        return track
      }
    }
  }

  /** What the mix needs to know about a target, worked out once per target object (and configuration). */
  private metadataOf(target: ControlTarget): { key: string; nodeId: string; expression?: ExpressionControl } {
    let metadata = this.targetMetadata.get(target)
    if (!metadata) {
      metadata = {
        key: controlTargetKey(target), nodeId: target.kind === 'graph' ? flatControlNodeId(target) : '',
        ...(target.kind === 'expression' && { expression: target.control === 'cc' ? { cc: target.cc } : target.control }),
      }
      this.targetMetadata.set(target, metadata)
    }
    return metadata
  }

  private writeAutomation(target: ControlTarget, write: AutomationWrite): void {
    const value = write[0]!, baseValue = write[1]!
    const metadata = this.metadataOf(target)
    // Pitch bend, pressure and CC go to the instrument at once, never into a curve: it reads them each block, as it
    // reads a keyboard's. The last value written in a block's planning is the one the block hears (every horizon is planned before the mix).
    if (target.kind === 'expression') {
      if (target.owner.kind === 'track') this.instrument(target.owner.trackId)?.expressAt(LANE_SOURCE, 0, metadata.expression!, write)
      return
    }
    if (this.collecting && !(target.kind === 'graph' && target.domain === 'notes')) {
      const key = metadata.key
      let curve = this.curves.get(key)
      if (!curve) {
        curve = { target, values: new Float64Array(MAX_BLOCK_FRAMES), nodeId: metadata.nodeId, baseValue, used: false, filled: 0, started: false, pendingAt: -1, pendingTo: Number.NaN, handedTo: Number.NaN, last: baseValue, sendLevel: Number.NaN, sendDirty: false }
        this.curves.set(key, curve)
        this.curveList.push(curve)
      }
      if (!curve.used) {
        curve.values.fill(NaN)
        // Stored apart in each branch: one value from either would be boxed.
        const entry = this.horizonEntryOverrides.get(key)
        if (entry !== undefined) curve.baseValue = entry
        else curve.baseValue = baseValue
        curve.used = true
        curve.filled = 0
        curve.started = false
        curve.pendingAt = -1
        curve.handedTo = Number.NaN
      }
      const frame = this.collecting.frame
      this.fillCurveTo(curve, frame, this.collecting.frames)
      curve.started = true
      // A lane that stopped hands its value back (ADR-0004 "Rates and smoothing" rule 4): a ramp, which the next write or the
      // block's end resolves (`fillCurveTo`).
      if (write[2] === 1) {
        curve.pendingAt = frame
        curve.pendingTo = value
        return
      }
      curve.values[frame] = value
      curve.filled = frame + 1
      return
    }
    // Outside a planning horizon (an override, a lane handing its value back) a value is a set from outside: smoothed.
    if (target.owner.kind === 'master') {
      if (target.kind === 'graph') this.master.setParamAt(metadata.nodeId, target.paramId, write)
      else this.setMasterVolume(write)
      return
    }
    const ownerId = controlOwnerId(target.owner)!
    const track = this.tracks.get(ownerId)
    if (!track) return
    if (target.kind === 'graph') {
      const nodeId = metadata.nodeId
      // A note-graph lane is set every frame at sample cadence: its value goes on in place (the same sets as `setAutomationParam`).
      if (target.domain === 'notes' && track instanceof TrackRuntime) track.setNoteParamAt(nodeId, target.paramId, write)
      else if (track.setAutomationParam) track.setAutomationParam(nodeId, target.paramId, value, target.domain)
      else track.setParam(nodeId, target.paramId, value, target.domain)
    } else if (target.control === 'volume') track.strip.setVolumeAt(write)
    else if (target.control === 'pan') track.strip.setPanAt(write)
    else {
      this.flushSends()
      const sends = this.automationSends.get(ownerId) ?? {}
      sends[target.returnId] = value
      this.automationSends.set(ownerId, sends)
      this.setSendLevels(ownerId, sends)
    }
  }

  /** The master fader set from outside, the value in `values[0]`: a ramp from where it is, from the next block on (a block with a curve ends it). */
  private setMasterVolume(values: Float64Array): void {
    const value = values[0] as number
    // A value that is not a finite number is ignored, as a track's fader's is.
    if (value - value !== 0) return
    const io = this.masterValue
    // Where the fader is: the ramp's last frame, or, with none running, the value written last (a curve's end).
    if (!this.masterRamp.active) {
      io[0] = this.masterVolume
      this.masterRamp.hold(io, 0)
    }
    io[0] = value
    this.masterVolume = value
    this.masterRamp.set(io, 0, this.masterStarted)
    this.masterCarry = 0
  }

  /**
   * Fills `curve`'s frames of this block (`horizon` long: every planning horizon of the block fills its own frames of it) up to `upto`,
   * as the lanes write, so the curve is what the target would
   * have played without it and where a render is split never matters (ADR-0004 "Rates and smoothing" rule 4):
   * - before any lane's frame in the block, a ramp the target is still running (a set from outside) carries on, else the base;
   * - after a lane that stopped, its value handed back: a ramp from where it left it, over the target's own `smoothMs` on its
   *   knob's scale, up to the next frame a lane writes or the block's end. The target starts that ramp at the lane's frame
   *   (`handBack`); the curve carries it that far, and with no lane after it the target runs it on afterwards. Each lane that stops
   *   is resolved at the next write, so a block may hold any number of them;
   * - any other frame holds the one before.
   */
  private fillCurveTo(curve: Curve, upto: number, horizon: number): void {
    const from = curve.filled
    if (upto <= from) return
    const values = curve.values
    const at = curve.pendingAt
    if (at >= 0) {
      const handed = this.handBackValues
      handed[0] = at > 0 ? values[at - 1]! : curve.last
      handed[1] = curve.pendingTo
      handed[2] = at
      this.handBack(curve, handed, upto)
      if (!this.peekRamp(curve, values, at, at, upto - at)) {
        const to = curve.pendingTo
        for (let i = at; i < upto; i++) values[i] = to
      }
      // Stored apart in each branch: one value from either would be boxed.
      if (upto === horizon) curve.handedTo = curve.pendingTo
      else curve.handedTo = Number.NaN
      curve.pendingAt = -1
    } else if (!curve.started) {
      if (!this.peekRamp(curve, values, from, from, upto - from)) {
        const base = curve.baseValue
        for (let i = from; i < upto; i++) values[i] = base
      }
    } else {
      const last = values[from - 1]!
      for (let i = from; i < upto; i++) values[i] = last
      curve.handedTo = Number.NaN
    }
    curve.filled = upto
  }

  /** A lane on `curve`'s target stopped inside this block: the target ramps as `values` says, its curves carrying the ramp for the block's first `carry` frames (`fillCurveTo`). */
  private handBack(curve: Curve, values: Float64Array, carry: number): void {
    const target = curve.target
    if (target.kind === 'expression') return
    if (target.owner.kind === 'master') {
      if (target.kind === 'graph') this.master.handBackAt(curve.nodeId, target.paramId, values, carry)
      else {
        const from = values[0]!
        const to = values[1]!
        if (from - from !== 0 || to - to !== 0) return
        this.masterVolume = to
        // After a frame of the lane's in the coming block the fader has a value to ramp from, its first block included (I4a decision 13).
        this.masterRamp.handBack(values, this.masterStarted || values[2]! > 0)
        this.masterCarry = this.masterRamp.active ? carry : 0
      }
      return
    }
    const track = this.tracks.get(controlOwnerId(target.owner)!)
    if (!track) return
    if (target.kind === 'graph') track.handBackAt(curve.nodeId, target.paramId, target.domain, values, carry)
    else if (target.control === 'volume') track.strip.handBackVolumeAt(values, carry)
    else if (target.control === 'pan') track.strip.handBackPanAt(values, carry)
    else track.sendHandBackAt(target.returnId, values, carry)
  }

  /** The frames a ramp of `curve`'s target plays `ahead` frames into the coming block, into `into[at, at + count)`; false when none runs. */
  private peekRamp(curve: Curve, into: Float64Array, at: number, ahead: number, count: number): boolean {
    const target = curve.target
    if (target.kind === 'expression') return false
    if (target.owner.kind === 'master') {
      if (target.kind === 'graph') return this.master.peekAt(curve.nodeId, target.paramId, into, at, ahead, count)
      if (!this.masterRamp.active) return false
      this.masterRamp.peek64(into, at, ahead, count)
      return true
    }
    const track = this.tracks.get(controlOwnerId(target.owner)!)
    if (!track) return false
    if (target.kind === 'graph') return track.peekAt(curve.nodeId, target.paramId, target.domain, into, at, ahead, count)
    if (target.control === 'volume') return track.strip.peekVolume(into, at, ahead, count)
    if (target.control === 'pan') return track.strip.peekPan(into, at, ahead, count)
    return track.sendPeekAt(target.returnId, into, at, ahead, count)
  }

  private instrument(trackId: string): TrackRuntime | undefined {
    const track = this.tracks.get(trackId)
    return track instanceof TrackRuntime ? track : undefined
  }

  private audio(trackId: string): AudioTrackRuntime | undefined {
    const track = this.tracks.get(trackId)
    return track instanceof AudioTrackRuntime ? track : undefined
  }
}

/** Whether two records have the same keys (in any order), without allocating. */
const sameKeys = (a: Readonly<Record<string, number>>, b: Readonly<Record<string, number>>): boolean => {
  let count = 0
  for (const id in a) {
    if (!Object.prototype.hasOwnProperty.call(b, id)) return false
    count++
  }
  for (const _ in b) count--
  return count === 0
}

/** Whether any of the tracks has a clocked helper graph for its note controls. */
const hasNoteControls = (tracks: readonly TrackRuntime[]): boolean => {
  for (let i = 0; i < tracks.length; i++) if ((tracks[i] as TrackRuntime).hasNoteControls) return true
  return false
}

const softClip = (buffer: Float32Array): void => {
  for (let i = 0; i < buffer.length; i++) buffer[i] = Math.tanh(buffer[i] ?? 0)
}

const peakOf = (buffer: Float32Array): number => {
  let peak = 0
  for (let i = 0; i < buffer.length; i++) peak = Math.max(peak, Math.abs(buffer[i] ?? 0))
  return peak
}
