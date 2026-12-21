import type { NoteEvents, NoteIdentity, NoteScope } from '../session'
import { type Channels, DEFAULT_TEMPO, type DownmixMatrix, type TrackExpression, downmixInto } from '../dsp'
import { createTrackExpression } from '../midi'
import type { EffectiveDomain } from '../patch'
import type { SampleLookup } from '../sample'
import { Automation } from './automation'
import { type EffectiveSource, fillNoVoice, readStageEffective, stageEffectiveKeys } from './effective'
import { walkCopy, walkShared } from './dormancy'
import { type RunningStage, runStage, setStageSample, stageReadouts } from './executor'
import { type InstrumentBuild, type InstrumentVoices, type RunningInstrument, instrumentBuild, poolVoices, voicesOf } from './instrument-build'
import { type Lanes, type UnisonSettings, laneCount } from './lanes'
import type { InstrumentPlan, PlanBoundary } from './plan'
import { scanEntry } from './silence'
import { type BoundaryHold, followBoundary } from './switch'
import { GraphPower, type PowerSource } from './power'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'
import { createTuneTable, setTuneTable } from './tune-table'
import { Voice } from './voice'
import { type PoolSettings, SPARE_VOICES, VoicePool } from './voice-pool'
import { VoiceRun } from './voice-run'

export type { InstrumentVoices } from './instrument-build'

/** The settings set on a running instrument: the pool's, and the unison's detune, blend and spread (decision 8). */
export interface InstrumentSettings extends PoolSettings {
  readonly unison?: UnisonSettings
}

/**
 * A polyphonic synth built from a patch's plan (`compileInstrumentPlan`, compiled where its command is built, ADR-0010 rule 1;
 * `instrumentFromPatch` compiles one for the tests and the harness). The patch is split in three (see `planStages`):
 * voice nodes are instantiated once per voice, shared nodes (effects) once, fed by the
 * sum of all voices (a voice signal wired to a shared node's parameter, by the newest sounding voice: ADR-0004 "Voices and
 * visibility"), and global nodes (controls and the math on them) once per block, read by both.
 * Renders what its patch makes (ADR-0006 rule 4): one channel for a mono patch, heard in every channel only at the track's end;
 * two for a voice with a *Pan* inside, each voice's placement summed per channel at the boundaries and in the mix.
 *
 * The plan (`plan.ts`) is run by the executor (`executor.ts`) over one buffer pool: the global
 * and shared stages' buffers, then per voice one region per unison lane and, with more than one lane, the voice's sums of its lanes
 * (`lanes.ts`, ADR-0007 rule 3): `(count + SPARE_VOICES) × lanes` copies of the voice stage. A spread unison (more than one lane, `spread`
 * above 0) makes the voice sum, the `sum` boundaries and the shared nodes behind them two channels at least (decision 8).
 *
 * Made from a build in slices, it is installed once its stages, the voices that sound, a voice a note takes and a spare are built
 * (ADR-0010 rule 2, I4a decision 11): its other voices are built after, into it (`place`), and until a voice is built the pool does not
 * hand it out (`VoicePool.built`).
 */
export class Instrument implements EffectiveSource, PowerSource {
  private readonly pool: VoicePool<Voice>
  /**
   * The voices, the pool's: `voiceCount` of them and `SPARE_VOICES` more. A slot whose voice is not built yet holds an empty voice
   * that never sounds; the build puts the voice there when it is (`place`).
   */
  private readonly voices: Voice[]
  /** 1 for a slot whose voice is built (`place`). */
  private readonly placed: Uint8Array
  /** A built voice, the first: what the effective values of the voice stage are read from while no voice sounds. */
  private readonly template: Voice
  /** The unison's lanes: their positions, detunes and gains, shared by every voice. */
  private readonly lanes: Lanes
  /** The track's run: its note-on counter and its last note's glide, moved on with every render. */
  private readonly run: VoiceRun
  /**
   * The pitch each key plays (`tune-table.ts`), looked up by the pool at every note-on: each key itself until `setTuning` fills
   * it (ADR-0003 "Pitch"), so a voice's pitch, and `Note.frequency`, are what they were.
   */
  private readonly tune = createTuneTable()
  private readonly global: RunningStage
  private readonly shared: RunningStage
  private readonly automation: Automation
  /** The voice sum's channel each of a voice's `Voice.outputSources` is added into, in the same order. */
  private readonly voiceTargets: readonly Float32Array[]
  /** The `sum` boundaries' target channel each of a voice's `Voice.boundarySources` is added into, in the same order. */
  private readonly crossTargets: readonly Float32Array[]
  /** Every channel of every `sum` boundary's target, emptied before the voices add into them. */
  private readonly crossChannels: readonly Float32Array[]
  /** Each `sum` boundary's target, its channels in a list: the shared stage's entries, scanned for silence before it runs. */
  private readonly entryChannels: ReadonlyArray<readonly Float32Array[]>
  /** The `newest` boundaries' targets, one channel each, in the plan's order; each voice's own buffers are `Voice.newestSources`. */
  private readonly newestTargets: readonly Float32Array[]
  /** Each `newest` target in a list of its own, as `downmixInto` writes it. */
  private readonly newestLists: ReadonlyArray<readonly Float32Array[]>
  /** Per `newest` boundary, the table's downmix of a wider voice output into its one channel (ADR-0006 rule 3); null for a one-channel one, copied. */
  private readonly newestMatrices: ReadonlyArray<DownmixMatrix | null>
  /** Each `newest` target's last frame after the last render, which it holds while no voice sounds (0 before any voice has). */
  private readonly held: Float32Array
  /**
   * The `newest` boundaries whose voice output a node with a switch writes (`BoundaryHold`, ADR-0008 rule 5): before the shared stage
   * runs, their shared readers' bindings are settled by that node in the newest voice (`followBoundary`). `lastRead` is each target's
   * last frame as the shared stage read it in its last block, what a following binding holds when the node has begun leaving (the voices
   * have written the target's next block since).
   */
  private readonly boundaryHolds: readonly BoundaryHold[]
  private readonly lastRead: Float64Array
  /**
   * The segment the global and voice stages render now is not the block's last (a block its track splits, `renderPart`): their switches
   * are read at the block's end (I4b decision 2), after its last segment.
   */
  private midBlock = false
  /** One channel of a shared sink's input each, added into the mix's channel at the same place of `sinkTargets`. */
  private readonly sinkSources: readonly Float32Array[]
  private readonly sinkTargets: readonly Float32Array[]
  private readonly voiceSum: readonly Float32Array[]
  /** Per channel of the mix, the voice sum's channel it starts from (one channel heard in every channel), or null: 0. */
  private readonly mixFrom: ReadonlyArray<Float32Array | null>
  /** The instrument's output, its channels in a list made once (`Channels`): one for a mono patch. */
  readonly output: Channels
  /** The plan's sanitizing points before the shared stage, every channel: the voice sum, then each shared stage input (both kinds of boundary). */
  private readonly sanitizeAt: readonly Float32Array[]
  /** The plan's sanitizing point after it: the instrument's mix, before the track's insert graph reads it; none without a shared sink. */
  private readonly sanitizeMix: readonly Float32Array[]
  /** The global outputs the shared stage reads, and their frames kept through a split block (`InstrumentMix.globalReads`). */
  private readonly globalReads: readonly Float32Array[]
  private readonly globalBlocks: readonly Float32Array[]
  /** The frames of the block a split render is in (`beginBlock`). */
  private blockFrames = 0
  private readonly nonFinite: NonFiniteCount
  private tempo: number

  constructor(
    /**
     * The patch's plan, compiled for these voices (`PlanSettings.voiceWidth`: `voiceWidthOf`) and `sampleRate`. Read, never changed:
     * two instruments may be made from one plan. Kept: the next plan is matched with it (ADR-0010 rule 4).
     */
    readonly plan: InstrumentPlan,
    sampleRate: number,
    /** The voices (a count, one lane each), or the count and the unison (`VoiceSettings` is one). */
    voiceSettings: number | InstrumentVoices,
    samples: SampleLookup,
    tempo = DEFAULT_TEMPO,
    /**
     * The track's wheel, pressure and CCs. The engine owns it and hands the same object to every instrument it builds for
     * the track, so a patch edit doesn't drop what the keyboard is doing.
     */
    readonly expression: TrackExpression = createTrackExpression(),
    /** Where the frames replaced at the voice sum, the shared stage's inputs and the mix are counted; the engine passes its own, so a rebuilt instrument keeps counting into the same total. */
    nonFinite: NonFiniteCount,
    /**
     * The track's run (`VoiceRun`: the note-on counter and where the last note's pitch is). The engine owns it and hands the same
     * one to every instrument it builds for the track, so a rebuild keeps them; `newRun()` puts them back.
     */
    run: VoiceRun = new VoiceRun(),
    /**
     * The plan's instances, built for the same count, lanes and spread across 0 (`instrumentBuild`, ready; ADR-0010 rule 2), in slices
     * or at once. Without it the instrument builds them here, at once.
     */
    built?: InstrumentBuild,
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    this.run = run
    // The global stage first: its buffers are what the other two stages read, shared by all voices; then the shared stage and every
    // copy of the voice stage, each voice put together after its lanes (`InstrumentBuild`).
    const build = built ?? instrumentBuild(plan, sampleRate, voiceSettings, samples, expression).finish()
    const lanes = build.recipe.lanes
    const settings = voicesOf(voiceSettings)
    if (!build.ready || build.plan !== plan || build.pool.voices !== poolVoices(settings.count) || lanes.count !== laneCount(settings.unison.lanes)) {
      throw new Error('an instrument made from a build of another plan or for other voices, or from one not ready')
    }
    // Everything that grows with the plan or the copies is made by the build (its stages, voices, automation and mix): the install
    // only takes them, makes the pool over the voices, and settles the lanes at the unison set now, which a build made over several
    // blocks may have been given after it started (a set of the blend or the spread: a new instrument has no voice to ramp).
    lanes.settle(settings.unison)
    this.lanes = lanes
    this.global = build.global.running
    this.shared = build.shared.running
    const voices = build.voices()
    this.template = voices.find((voice) => voice !== null) as Voice
    // The slots not built yet hold one empty voice, made only when there are some: an instrument built at once has none.
    const unbuilt = voices.some((voice) => voice === null) ? new Voice([], [], [], [], sampleRate) : null
    this.voices = voices.map((voice) => voice ?? (unbuilt as Voice))
    this.placed = Uint8Array.from(voices, (voice) => (voice === null ? 0 : 1))
    this.pool = new VoicePool(this.voices, { spares: SPARE_VOICES, run, sampleRate, tune: this.tune })
    this.pool.built.set(this.placed)
    build.attach(this)
    this.automation = build.automation
    const mix = build.mix
    this.voiceTargets = mix.voiceTargets
    this.crossTargets = mix.crossTargets
    this.crossChannels = mix.crossChannels
    this.entryChannels = mix.entryChannels
    this.newestTargets = mix.newestTargets
    this.newestLists = mix.newestLists
    this.newestMatrices = mix.newestMatrices
    this.held = new Float32Array(mix.newestTargets.length)
    this.boundaryHolds = build.boundaryHolds
    this.lastRead = new Float64Array(mix.newestTargets.length)
    this.sinkSources = mix.sinkSources
    this.sinkTargets = mix.sinkTargets
    this.voiceSum = mix.voiceSum
    this.mixFrom = mix.mixFrom
    this.output = mix.output
    this.sanitizeAt = mix.sanitizeAt
    this.sanitizeMix = mix.sanitizeMix
    this.globalReads = mix.globalReads
    this.globalBlocks = mix.globalBlocks
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
  }

  /**
   * What a build installed over this instrument reads of it (`InstrumentBuild`): its plan, its stages, its voices, its automation and its
   * lanes; and what the build asks of it while its install waits (ADR-0010 rule 2): to hand out only the voices built (`restrict`), and
   * to let go of what the new layout leaves (`retire`).
   */
  running(): RunningInstrument {
    return {
      plan: this.plan,
      global: this.global,
      shared: this.shared,
      copies: this.voices.map((voice, slot) => (this.placed[slot] === 1 ? voice.laneStages : [])),
      sounding: (slot) => this.voices[slot]?.active === true,
      voice: (slot) => (this.placed[slot] === 1 ? (this.voices[slot] as Voice) : null),
      spares: (into) => this.pool.sparesAfterAdopt(into),
      automation: this.automation,
      lanes: this.lanes,
      restrict: (built) => this.restrict(built),
      retire: (count, lanes) => {
        this.pool.retire(count)
        this.lanes.retire(lanes)
      },
      retired: (count) => !this.pool.retiring(count) && this.lanes.retired,
      restore: () => {
        this.lanes.restore()
        this.pool.layoutSpares()
      },
    }
  }

  /** The pool hands out the built voices that `built` marks too (none past its length), or, with null, every built voice. */
  private restrict(built: Uint8Array | null): void {
    const allowed = this.pool.built
    for (let v = 0; v < allowed.length; v++) allowed[v] = this.placed[v] === 1 && (built === null || built[v] === 1) ? 1 : 0
  }

  /**
   * A voice built after the install (ADR-0010 rule 2) takes its slot, and the state of the voice that ran there (`running`: its note
   * and its facts, `Voice.adopt`), and the pool may hand it out. Allocates nothing; runs at a build's step.
   */
  place(slot: number, voice: Voice, running: Voice | null): void {
    if (running !== null) voice.adopt(running)
    this.voices[slot] = voice
    this.placed[slot] = 1
    this.pool.built[slot] = 1
    // A note that found no voice to steal took a spare (`VoicePool.allocate`): the spares are made `SPARE_VOICES` again.
    this.pool.layoutSpares()
  }

  /** The pool holds the voice in `slot` back as a spare (the order the voices left after an install are built in). */
  spareSlot(slot: number): boolean {
    return this.pool.isSpare(slot)
  }

  /**
   * The install by identity (ADR-0010 rule 3, the I4a plan's "Installing by identity"), at a block's edge once `running`, the
   * instrument `build` was built over, has played its last block: each stage takes over what its kept nodes don't share with the
   * running ones (`InstrumentBuild.adoptStages`), the automation its ramps (`Automation.adopt`), and every voice its note, facts,
   * glide, age, fade and level, the pool its owners, spares, held notes and clock, the lanes their gains, and each `newest` boundary
   * its held frame. The run, the expression and the kept instances are the same objects already.
   */
  adopt(running: Instrument, build: InstrumentBuild): void {
    build.adoptStages()
    this.automation.adopt(running.automation)
    // The voices built, from the running ones of their slots (a voice built after the install takes its own when it is, `place`); then
    // the pool, which, laid out for another count, may let a voice above it go (`VoicePool.layoutSpares`).
    const voices = this.voices
    const both = Math.min(voices.length, running.voices.length)
    for (let v = 0; v < both; v++) if (this.placed[v] === 1 && running.placed[v] === 1) (voices[v] as Voice).adopt(running.voices[v] as Voice)
    this.pool.adopt(running.pool)
    this.lanes.adopt(running.lanes)
    // Each `newest` boundary holds the running one's of the same voice output (`held` is in the order of the `newest` boundaries).
    const boundaries = this.plan.boundaries
    const before = running.plan.boundaries
    let b = 0
    for (let k = 0; k < boundaries.length; k++) {
      const boundary = boundaries[k] as PlanBoundary
      if (boundary.kind !== 'newest') continue
      let at = 0
      for (let j = 0; j < before.length; j++) {
        const other = before[j] as PlanBoundary
        if (other.kind !== 'newest') continue
        if (other.key === boundary.key) {
          this.held[b] = running.held[at] as number
          this.lastRead[b] = running.lastRead[at] as number
          // A boundary's readers go on with the voice they were settled by (a kept one keeps its hold or its blend), settled again at
          // the first block as that voice's node is then (a binding the build made new as in a first block).
          for (const hold of this.boundaryHolds) {
            if (hold.boundary !== b) continue
            const was = running.boundaryHolds.find((other) => other.boundary === at)
            if (was === undefined) continue
            hold.slot = was.slot
            hold.starts = was.starts
          }
          break
        }
        at++
      }
      b++
    }
  }

  get activeVoiceCount(): number {
    return this.pool.activeCount
  }

  /**
   * Mode, priority and glide, and the unison's detune, blend and spread (`VoiceSettings` but the count, the lanes and a spread across
   * 0, which rebuild; decision 8), heard from the next note or block: the detune through each lane's pitch ramp, the blend and the
   * spread through the gains' ramp (`Lanes.configure`).
   */
  setVoiceSettings(settings: InstrumentSettings): void {
    this.pool.configure(settings)
    if (settings.unison !== undefined) this.lanes.configure(settings.unison)
  }

  /**
   * The tuning the track plays by (`track/setTuning`): the table of 128 pitches, or none for each key itself. It is copied into the
   * pool's table in place, so the notes that sound keep their pitch and a change is heard from the next note (ADR-0007 rule 6).
   */
  setTuning(table?: Float64Array): void {
    setTuneTable(this.tune, table)
  }

  /** Each lane's facts of the voice in `slot`, copies (for tests and tools; allocates). */
  laneFacts(slot: number): Float64Array[] {
    return (this.voices[slot]?.laneFacts ?? []).map((facts) => Float64Array.from(facts))
  }

  /** Each sounding voice's key, note number and slot, a fading one included (for tests and tools; allocates). */
  voiceNotes(): Array<{ readonly slot: number; readonly pitch: number; readonly number: number; readonly fading: boolean; readonly released: boolean }> {
    return this.voices.flatMap((voice, slot) => (voice.active ? [{ slot, pitch: voice.pitch, number: voice.number, fading: voice.fading, released: voice.released }] : []))
  }

  /** A note given as values (tests, tools, the audition); the engine's notes come as rows (`noteOnAt`). */
  noteOn(pitch: number, velocity = 1, identity?: NoteIdentity): void {
    this.pool.noteOn(pitch, velocity, identity)
  }

  noteOff(pitch: number, identity?: NoteIdentity): void {
    this.pool.noteOff(pitch, identity)
  }

  /** The note-on at row `row` of `list` (I4a decision 16): its pitch, velocity and identity read there. */
  noteOnAt(list: NoteEvents, row: number): void {
    this.pool.noteOnAt(list, row)
  }

  noteOffAt(list: NoteEvents, row: number): void {
    this.pool.noteOffAt(list, row)
  }

  /** Releases every held note in `scope`, every one without (their envelopes still fade out naturally). */
  allNotesOff(scope?: NoteScope): void {
    this.pool.releaseAll(scope)
  }

  /** `allNotesOff` with the scope as numbers (`inScope`'s kind, source and channel), as an everything-off row carries it. */
  allNotesOffIn(scope: number, source: number, channel: number): void {
    this.pool.releaseIn(scope, source, channel)
  }

  clearAutomation(): void { this.automation.clear() }
  /** A per-frame curve for a parameter until `clearAutomation`, in every stage and voice that has the node; a wired parameter takes none. */
  setAutomationCurve(nodeId: string, paramId: string, values: Float64Array): void { this.automation.set(nodeId, paramId, values) }

  /**
   * A value set from outside (`track/setParam`, an override, a lane handing its value back), in every stage and voice that has
   * the node: ramped over the parameter's `smoothMs` from the next block on, once for every voice (`Automation.setParam`).
   */
  setParam(nodeId: string, paramId: string, value: number): void {
    this.automation.setParam(nodeId, paramId, value)
  }

  /** `setParam` with the value in `values[0]`, handed on in place (a double passed to a call is boxed). */
  setParamAt(nodeId: string, paramId: string, values: Float64Array): void {
    this.automation.setParamAt(nodeId, paramId, values)
  }

  /** A route's depth, by its wire's id (`track/setRouteDepth`), in every stage and voice that has it: ramped as a set is. */
  setRouteDepth(wireId: string, depth: number): void {
    this.automation.setRouteDepth(wireId, depth)
  }

  /** A lane stopping inside the coming block's planning horizon hands its value back: `Automation.handBackAt`. */
  handBackAt(nodeId: string, paramId: string, values: Float64Array, carry: number): void {
    this.automation.handBackAt(nodeId, paramId, values, carry)
  }

  /** The frames a running ramp of a parameter plays in the coming block: `Automation.peekAt`. */
  peekAt(nodeId: string, paramId: string, into: Float64Array, at: number, ahead: number, count: number): boolean {
    return this.automation.peekAt(nodeId, paramId, into, at, ahead, count)
  }

  /** `setRouteDepth` with the depth in `values[0]`. */
  setRouteDepthAt(wireId: string, values: Float64Array): void {
    this.automation.setRouteDepthAt(wireId, values)
  }

  /**
   * Sets a sample on the voices and the shared stage: no node that plays a sample can be in the global stage (no `usesSample`
   * definition is `global`; held by `stages.test.ts`).
   */
  setSample(nodeId: string, sampleId: string | null): void {
    for (const voice of this.voices) voice.setSample(nodeId, sampleId)
    setStageSample(this.shared, nodeId, sampleId)
  }

  /**
   * What the patch's indicators show right now, by node id: the global and shared ones always, those in the voices only while a voice
   * sounds (the newest sounding voice's, `VoicePool.newest`), so an indicator in a silent instrument is absent rather than stale.
   */
  readouts(): Record<string, number> {
    const found: Record<string, number> = {}
    stageReadouts(this.global, found)
    stageReadouts(this.shared, found)
    const newest = this.pool.newest()
    if (newest >= 0) (this.voices[newest] as Voice).readouts(found)
    return found
  }

  /** The keys of the parameters a wire moves: the global stage's, the shared stage's, then the voice stage's. */
  effectiveKeys(domain: EffectiveDomain, into: string[]): void {
    stageEffectiveKeys(this.global, domain, into)
    stageEffectiveKeys(this.shared, domain, into)
    this.template.effectiveKeys(domain, into)
  }

  /**
   * Those parameters as the last block left them (`effective.ts`); the voice stage's from the newest sounding voice
   * (`VoicePool.newest`, ADR-0004 "Voices and visibility"), NaN while none sounds. Allocates nothing.
   */
  readEffective(into: Float32Array, offset: number): number {
    let at = readStageEffective(this.global, into, offset)
    at = readStageEffective(this.shared, into, at)
    const newest = this.pool.newest()
    const voices = this.voices
    if (newest >= 0) return (voices[newest] as Voice).readEffective(into, at)
    return fillNoVoice(into, at, this.template.effectiveCount())
  }

  /** The layout of the parts' power states (`power.ts`), worked out at the first `powerKeys` (or read). */
  private power: GraphPower | null = null
  /** The global and shared stages, as the power states read them. */
  private powerStages: readonly RunningStage[] | null = null

  private powerLayout(): GraphPower {
    if (this.power === null) {
      this.powerStages = [this.global, this.shared]
      this.power = new GraphPower(this.powerStages, this.template.laneStages[0] ?? null)
    }
    return this.power
  }

  /** The keys of the parts' power states: the global stage's nodes, the shared stage's, the voice stage's, then the module uses (`power.ts`). */
  powerKeys(domain: EffectiveDomain, into: string[]): void {
    this.powerLayout().keys([this.global, this.shared], this.template.laneStages[0] ?? null, domain, into)
  }

  /**
   * The parts' power states after the last block (`power.ts`); the voice stage's by the newest sounding voice and every sounding copy
   * (I4b decision 24), `PART_IDLE` while none sounds. Allocates nothing once the keys are known.
   */
  readPower(into: Uint8Array, offset: number): number {
    const power = this.powerLayout()
    return power.read(this.powerStages as readonly RunningStage[], this.voices, this.pool.newest(), into, offset)
  }

  /**
   * Renders `frames` samples (<= MAX_BLOCK_FRAMES) and returns the instrument's channels (`output`, one for a mono patch): a block with no
   * event of its own, every stage over the whole block. A block the track's own events split goes through `beginBlock`, `renderPart`
   * and `endBlock`, which give the same voice sum as a `render` per segment would.
   */
  render(frames: number): Channels {
    this.clearSums(frames)
    // The ramps of values set from outside, once for every voice, before anything reads them.
    this.automation.run(frames)
    this.renderVoices(0, frames)
    return this.renderShared(frames)
  }

  /**
   * A block the track's own events split (I4a decision 13): its global and voice stages render a segment at a time (`renderPart`, the
   * events run between them), the shared stage, the insert graph and the mix the whole block (`endBlock`). Here the sums are emptied
   * and the shared stage's ramps run the block (`Automation.runWhole`). Allocates nothing.
   */
  beginBlock(frames: number): void {
    this.blockFrames = frames
    this.clearSums(frames)
    this.automation.runWhole(frames)
  }

  /**
   * The global stage and the voices for the `frames` frames of the block from `offset`, each stage from index 0 of its own buffers as a
   * render of that segment alone: the voices added into the voice sum and the `sum` boundaries at `offset`, the newest voice copied
   * into the `newest` boundaries there, and the global outputs the shared stage reads kept at their place in the block.
   */
  renderPart(offset: number, frames: number): void {
    if (frames <= 0) return
    this.automation.runSegment(offset, frames)
    this.midBlock = offset + frames < this.blockFrames
    this.renderVoices(offset, frames)
    this.midBlock = false
    // Each `newest` target's last frame so far, made finite as the sanitizing will: what it holds through a later segment no voice sounds in.
    const held = this.held
    const newestTargets = this.newestTargets
    const last = offset + frames - 1
    for (let b = 0; b < newestTargets.length; b++) {
      const value = (newestTargets[b] as Float32Array)[last] as number
      held[b] = value - value === 0 ? value : 0
    }
    const reads = this.globalReads
    const blocks = this.globalBlocks
    for (let k = 0; k < reads.length; k++) {
      const read = reads[k] as Float32Array
      const block = blocks[k] as Float32Array
      for (let i = 0; i < frames; i++) block[offset + i] = read[i] as number
    }
  }

  /** After the last segment: the global outputs the shared stage reads put back whole, then the shared stage and the mix over the block. */
  endBlock(): Channels {
    const frames = this.blockFrames
    const reads = this.globalReads
    const blocks = this.globalBlocks
    for (let k = 0; k < reads.length; k++) {
      const read = reads[k] as Float32Array
      const block = blocks[k] as Float32Array
      for (let i = 0; i < frames; i++) read[i] = block[i] as number
    }
    return this.renderShared(frames)
  }

  /** The voice sum's and the `sum` boundaries' frames of the block emptied, before the voices add into them. */
  private clearSums(frames: number): void {
    const voiceSum = this.voiceSum
    for (let c = 0; c < voiceSum.length; c++) (voiceSum[c] as Float32Array).fill(0, 0, frames)
    const crossChannels = this.crossChannels
    for (let b = 0; b < crossChannels.length; b++) (crossChannels[b] as Float32Array).fill(0, 0, frames)
  }

  /** The global stage, then every voice that sounds, for `frames` frames, added into the sums and copied into the boundaries at `offset`. */
  private renderVoices(offset: number, frames: number): void {
    // The run's last note glides on as its voice does.
    this.run.advance(frames)
    // Every block, voices or not: a smoothing node keeps its state, and the voices read the buffers it fills. A voice's first block
    // ramps its parameters from frame 0 of the sources it reads (ADR-0004 "Rates and smoothing" rule 1), so while one starts the
    // global stage renders every node's whole block, block mode or not.
    if (this.pool.started) {
      this.global.fullRate = true
      this.pool.started = false
    }
    const global = this.global.context
    global.frames = frames
    global.tempo = this.tempo
    this.global.deferScan = this.midBlock
    runStage(this.global)
    // The newest sounding voice among those that render now: no note starts inside a segment (the track splits its block at its events).
    const newest = this.pool.newest()
    const voices = this.voices
    const voiceTargets = this.voiceTargets
    const crossTargets = this.crossTargets
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as Voice
      if (!voice.active) continue
      voice.render(frames, this.tempo, this.midBlock)
      // A stolen voice fading out: added through its ramp, a path of its own, so every other voice is added as it always was.
      if (voice.fading) {
        addFading(voice, voiceTargets, crossTargets, offset, frames)
        if (voice.fadeLeft === 0) this.pool.fadeEnded(v)
        continue
      }
      // Each voice's channels into the voice sum's and the boundaries' targets, channel by channel (ADR-0006 rule 4).
      const sources = voice.outputSources
      for (let s = 0; s < sources.length; s++) accumulate(voiceTargets[s] as Float32Array, sources[s] as Float32Array, offset, frames)
      const crossing = voice.boundarySources
      const silence = voice.silence
      const crossed = voice.boundaryBuffers
      for (let b = 0; b < crossing.length; b++) {
        // Zeros: the node that writes it does not run (`VoiceSilence`).
        if (silence.some === 1 && (crossed[b] as number) >= 0 && silence.whole[crossed[b] as number] === 1) continue
        accumulate(crossTargets[b] as Float32Array, crossing[b] as Float32Array, offset, frames)
      }
    }
    // Every voice has summed its lanes at the gains' ramp as it stood: it moves on.
    this.lanes.advance(frames)
    if (newest >= 0) copyNewest((voices[newest] as Voice).newestSources, this.newestTargets, this.newestLists, this.newestMatrices, offset, frames)
    else holdNewest(this.held, this.newestTargets, offset, frames)
  }

  /** The shared stage over the block's `frames`, after the boundaries are made finite, and the instrument's mix: its channels. */
  private renderShared(frames: number): Channels {
    // The shared stage reads the voice sum's sources and the boundaries' targets, so a non-finite frame is zeroed before it can run
    // through its state.
    const points = this.sanitizeAt
    let replaced = 0
    for (let p = 0; p < points.length; p++) replaced += sanitizeFrames(points[p] as Float32Array, frames)
    if (frames > 0) keepLastFrames(this.held, this.newestTargets, frames)

    // A shared binding of a voice node settled by that node in the newest voice (ADR-0008 rule 5); with no voice sounding, the targets
    // hold their last frame, and so do the bindings.
    const holds = this.boundaryHolds
    if (holds.length > 0 && frames > 0) {
      const newest = this.pool.newest()
      if (newest >= 0) {
        const voice = this.voices[newest] as Voice
        const stage = voice.laneStages[0] as RunningStage
        for (let h = 0; h < holds.length; h++) followBoundary(holds[h] as BoundaryHold, stage, frames, newest, voice.starts, this.lastRead)
      }
    }
    const shared = this.shared.context
    shared.frames = frames
    shared.tempo = this.tempo
    // The shared stage's entries, the `sum` boundaries' targets as the voices and the sanitizing left them, scanned for silence once a
    // block before its nodes run (ADR-0008 rule 9): a shared effect whose input is quiet counts its tail, and sleeps.
    const silence = this.shared.silence
    if (silence !== null && frames > 0) {
      const entries = this.entryChannels
      for (let e = 0; e < entries.length; e++) scanEntry(silence, e, entries[e] as readonly Float32Array[], frames)
    }
    runStage(this.shared)
    if (holds.length > 0 && frames > 0) {
      const targets = this.newestTargets
      const lastRead = this.lastRead
      for (let b = 0; b < targets.length; b++) lastRead[b] = (targets[b] as Float32Array)[frames - 1] as number
    }
    // The output is the voice sum with the shared sinks added: the same additions, in the same order, as one buffer had, channel by
    // channel. A shared sink is not checked on its way out, so the mix is, before the track's insert graph and its taps read it.
    const mix = this.output
    const mixFrom = this.mixFrom
    for (let c = 0; c < mix.length; c++) {
      const target = mix[c] as Float32Array
      const from = mixFrom[c]
      if (from) for (let i = 0; i < frames; i++) target[i] = from[i] as number
      else target.fill(0, 0, frames)
    }
    const sinkSources = this.sinkSources
    const sinkTargets = this.sinkTargets
    for (let s = 0; s < sinkSources.length; s++) accumulate(sinkTargets[s] as Float32Array, sinkSources[s] as Float32Array, 0, frames)
    const after = this.sanitizeMix
    for (let p = 0; p < after.length; p++) replaced += sanitizeFrames(after[p] as Float32Array, frames)
    this.nonFinite.frames += replaced
    if (frames > 0) this.walk()
    return mix
  }

  /**
   * At the block's end, every stage rendered and its switches read (I4b decision 2): the dormancy walks that are due (`dormancy.ts`), the
   * shared stage's first, then each sounding voice's copies', applied from the next block's start. The global stage only skips what no
   * sink reads (decision 5). At rest, a check of a counter per stage copy. Allocates nothing.
   */
  private walk(): void {
    const global = this.global
    const shared = this.shared
    const across = walkShared(global, shared)
    const voices = this.voices
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as Voice
      if (!voice.active) continue
      const stages = voice.laneStages
      for (let lane = 0; lane < stages.length; lane++) walkCopy(stages[lane] as RunningStage, shared, across)
    }
  }
}

const accumulate = (target: Float32Array, source: Float32Array, offset: number, frames: number): void => {
  for (let i = 0; i < frames; i++) target[offset + i] = (target[offset + i] as number) + (source[i] as number)
}

/**
 * A fading voice's channels added through a linear ramp to 0 (ADR-0007 rule 4), at `offset`: its gain is `left / fadeFrames` at the
 * render's first frame, one step of `1 / fadeFrames` less each frame, and 0 from the fade's end on, which this render moves `fadeLeft` to.
 */
const addFading = (voice: Voice, voiceTargets: readonly Float32Array[], crossTargets: readonly Float32Array[], offset: number, frames: number): void => {
  const left = voice.fadeLeft
  const end = frames < left ? frames : left
  const sources = voice.outputSources
  for (let s = 0; s < sources.length; s++) accumulateFading(voiceTargets[s] as Float32Array, sources[s] as Float32Array, offset, end, left, voice.fadeFrames)
  const crossing = voice.boundarySources
  for (let b = 0; b < crossing.length; b++) accumulateFading(crossTargets[b] as Float32Array, crossing[b] as Float32Array, offset, end, left, voice.fadeFrames)
  voice.fadeLeft = left - end
}

const accumulateFading = (target: Float32Array, source: Float32Array, offset: number, end: number, left: number, total: number): void => {
  const step = 1 / total
  for (let i = 0; i < end; i++) target[offset + i] = (target[offset + i] as number) + (source[i] as number) * ((left - i) * step)
}

/**
 * Each `newest` target takes the newest voice's frames at `offset` (a port the voice doesn't have leaves its target as it was): a
 * one-channel output copied, a wider one through the table's downmix (`matrices`, ADR-0006 rule 3), as a parameter socket hears it.
 */
const copyNewest = (
  sources: ReadonlyArray<readonly Float32Array[] | null>,
  targets: readonly Float32Array[],
  lists: ReadonlyArray<readonly Float32Array[]>,
  matrices: ReadonlyArray<DownmixMatrix | null>,
  offset: number,
  frames: number,
): void => {
  for (let b = 0; b < targets.length; b++) {
    const source = sources[b]
    if (!source) continue
    const matrix = matrices[b]
    const target = targets[b] as Float32Array
    if (matrix) {
      if (offset === 0) downmixInto(matrix, source, lists[b] as readonly Float32Array[], frames)
      else downmixAt(matrix, source, target, offset, frames)
      continue
    }
    const from = source[0] as Float32Array
    for (let i = 0; i < frames; i++) target[offset + i] = from[i] as number
  }
}

/** `downmixInto` into one channel at `offset`, its taps and arithmetic as they are (a `newest` target is one channel). */
const downmixAt = (matrix: DownmixMatrix, inputs: readonly Float32Array[], out: Float32Array, offset: number, frames: number): void => {
  if (matrix.average) {
    const left = inputs[0] as Float32Array, right = inputs[1] as Float32Array
    for (let i = 0; i < frames; i++) out[offset + i] = ((left[i] as number) + (right[i] as number)) * 0.5
    return
  }
  const { tapStart, tapInput, tapGain } = matrix
  const first = tapStart[0] as number, end = tapStart[1] as number
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let t = first; t < end; t++) sum += (tapGain[t] as number) * ((inputs[tapInput[t] as number] as Float32Array)[i] as number)
    out[offset + i] = sum
  }
}

/**
 * While no voice sounds each `newest` target holds its last frame through the render's frames at `offset` (ADR-0004 "Voices and
 * visibility"), so a block-rate table reading the last frame and an audio-rate one reading every frame both read it. The value is
 * read from the typed array inside the loop: passed in, a double would be boxed.
 */
const holdNewest = (held: Float32Array, targets: readonly Float32Array[], offset: number, frames: number): void => {
  for (let b = 0; b < targets.length; b++) {
    const target = targets[b] as Float32Array
    const value = held[b] as number
    for (let i = 0; i < frames; i++) target[offset + i] = value
  }
}

/** After the sanitizing, what each `newest` target holds next while no voice sounds: its last frame, as the shared stage reads it. */
const keepLastFrames = (held: Float32Array, targets: readonly Float32Array[], frames: number): void => {
  for (let b = 0; b < targets.length; b++) held[b] = (targets[b] as Float32Array)[frames - 1] as number
}
