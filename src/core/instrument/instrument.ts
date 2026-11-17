import type { NoteIdentity, NoteScope } from '../session'
import { type Channels, DEFAULT_TEMPO, type DownmixMatrix, type TrackExpression, downmixInto, downmixMatrix, layoutOf } from '../dsp'
import { createTrackExpression } from '../midi'
import type { EffectiveDomain } from '../patch'
import type { SampleLookup } from '../sample'
import { Automation } from './automation'
import { type EffectiveSource, fillNoVoice, readStageEffective, stageEffectiveKeys } from './effective'
import { type RunningStage, instantiateStage, runStage, setStageSample, stageContext, stageReadouts } from './executor'
import { LaneSum, Lanes, NO_UNISON, type UnisonSettings, sumTaps, sumWidth } from './lanes'
import type { InstrumentPlan } from './plan'
import { BufferPool, BufferTable, type PlanBuffer } from './pool'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'
import { createTuneTable, setTuneTable } from './tune-table'
import { Voice } from './voice'
import { type PoolSettings, SPARE_VOICES, VoicePool } from './voice-pool'
import { VoiceRun } from './voice-run'

/** What an instrument is built for: its voices and their unison (`VoiceSettings` but what the pool sets live, ADR-0007 rule 1). */
export interface InstrumentVoices {
  readonly count: number
  readonly unison: UnisonSettings
}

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
 * (`lanes.ts`, ADR-0007 rule 3): `(count + 2) × lanes` copies of the voice stage. A spread unison (more than one lane, `spread`
 * above 0) makes the voice sum, the `sum` boundaries and the shared nodes behind them two channels at least (decision 8).
 */
export class Instrument implements EffectiveSource {
  private readonly pool: VoicePool<Voice>
  /** The voices, the pool's: `voiceCount` of them and `SPARE_VOICES` more. */
  private readonly voices: readonly Voice[]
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
  /** The `newest` boundaries' targets, one channel each, in the plan's order; each voice's own buffers are `Voice.newestSources`. */
  private readonly newestTargets: readonly Float32Array[]
  /** Each `newest` target in a list of its own, as `downmixInto` writes it. */
  private readonly newestLists: ReadonlyArray<readonly Float32Array[]>
  /** Per `newest` boundary, the table's downmix of a wider voice output into its one channel (ADR-0006 rule 3); null for a one-channel one, copied. */
  private readonly newestMatrices: ReadonlyArray<DownmixMatrix | null>
  /** Each `newest` target's last frame after the last render, which it holds while no voice sounds (0 before any voice has). */
  private readonly held: Float32Array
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
  private readonly nonFinite: NonFiniteCount
  private tempo: number

  constructor(
    /**
     * The patch's plan, compiled for these voices (`PlanSettings.voiceWidth`: `voiceWidthOf`) and `sampleRate`. Read, never changed:
     * two instruments may be made from one plan.
     */
    plan: InstrumentPlan,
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
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    this.run = run
    const voiceCount = typeof voiceSettings === 'number' ? voiceSettings : voiceSettings.count
    const lanes = new Lanes(typeof voiceSettings === 'number' ? NO_UNISON : voiceSettings.unison, sampleRate)
    this.lanes = lanes
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    const sinks = (stage: typeof plan.voice) => stage.nodes.filter((node) => node.sink >= 0).map((node) => at(node.sink))
    const sums = plan.boundaries.filter(({ kind }) => kind === 'sum')
    // With more than one lane, each voice sums its lanes into buffers of its own beside them: one per voice buffer a sink or a `sum`
    // boundary reads, two channels at least when the lanes are spread (`sumWidth`).
    const summed = new BufferTable()
    const sumOf = new Map<number, number>()
    if (lanes.count > 1) {
      const read = [...plan.voice.nodes.filter((node) => node.sink >= 0).map((node) => node.sink), ...sums.map(({ source }) => source).filter((source) => source >= 0)]
      for (const buffer of read) if (!sumOf.has(buffer)) sumOf.set(buffer, summed.add('lanes', sumWidth(lanes, at(buffer).channels)))
    }
    /** What a voice adds of a voice buffer: its own with one lane, its sum of its lanes with more. */
    const added = (buffer: number): PlanBuffer => {
      const sum = sumOf.get(buffer)
      return sum === undefined ? at(buffer) : (summed.buffers[sum] as PlanBuffer)
    }
    // The count, and two spares a stolen voice fades out in while its stealer starts (ADR-0007 rule 4).
    const voices = Math.max(1, Math.floor(voiceCount)) + SPARE_VOICES
    const buffers = new BufferPool(plan.graphFrames, plan.voiceFrames, voices, lanes.count, summed.laneSumFrames)

    // The global stage first: its buffers are what the other two stages read, shared by all voices.
    this.global = instantiateStage(plan.global, plan.buffers, buffers, stageContext(sampleRate, samples, expression))
    this.shared = instantiateStage(plan.shared, plan.buffers, buffers, stageContext(sampleRate, samples, expression))
    // The slot and the lane are the stage's salt: they depend only on the order of the notes, so a render is still the same every time.
    const voiceStages = Array.from({ length: voices }, (_, slot) =>
      Array.from({ length: lanes.count }, (_, lane) => instantiateStage(plan.voice, plan.buffers, buffers, stageContext(sampleRate, samples, expression), slot, lane)),
    )
    const newest = plan.boundaries.filter(({ kind }) => kind === 'newest')
    const voiceSum = buffers.channels(at(plan.voiceSum))
    const mix = buffers.channels(at(plan.mix))
    // Which channel of a source of `from` channels a target channel adds: mono is heard in every channel, a narrower wider one
    // keeps its own channels (the table's discrete rule, L, R, 0, 0; ADR-0006 rule 3). Every target here is at least as wide as
    // what is added into it (the plan makes the voice sum, the boundaries and the mix as wide as their widest source).
    const pairs = (from: number, to: number): Array<[number, number]> =>
      Array.from({ length: to }, (_, target) => [from === 1 ? 0 : target < from ? target : -1, target] as [number, number]).filter(([source]) => source >= 0)
    const sinkSlots = plan.voice.nodes.filter((node) => node.sink >= 0).map((node) => node.sink)
    // Each voice-stage sink's channels (or its sum of the lanes') into the voice sum's, sink by sink: per channel the voices' sinks add
    // up in the patch's order.
    const outputPairs = sinkSlots.flatMap((buffer, sink) => pairs(added(buffer).channels, voiceSum.length).map(([source, target]) => ({ sink, source, target })))
    // Each `sum` boundary channel by channel into its target, which has the voice output's channels (or more, a spread unison's).
    const crossPairs = sums.flatMap(({ source, target }, boundary) =>
      source < 0 ? [] : pairs(added(source).channels, at(target).channels).map(([from, to]) => ({ boundary, from, to })),
    )
    /** A voice's channels of a voice buffer as it adds them: lane 0's with one lane, its sum's with more. */
    const viewsOf = (buffer: number, slot: number): Float32Array[] => (sumOf.has(buffer) ? buffers.channels(added(buffer), slot) : buffers.channels(at(buffer), slot * lanes.count))
    this.voices = voiceStages.map((stages, slot) => {
      const sinkViews = sinkSlots.map((buffer) => viewsOf(buffer, slot))
      const crossViews = sums.map(({ source }) => (source < 0 ? [] : viewsOf(source, slot)))
      return new Voice(
        stages,
        outputPairs.map(({ sink, source }) => (sinkViews[sink] as Float32Array[])[source] as Float32Array),
        crossPairs.map(({ boundary, from }) => (crossViews[boundary] as Float32Array[])[from] as Float32Array),
        // Lane 0's: what a `newest` boundary reads (ADR-0004 "Voices and visibility").
        newest.map(({ source }) => (source < 0 ? null : buffers.channels(at(source), slot * lanes.count))),
        sampleRate,
        expression,
        lanes,
        lanes.count > 1 ? laneSumOf(lanes, [...sumOf.entries()].map(([buffer, sum]) => ({
          target: buffers.channels(summed.buffers[sum] as PlanBuffer, slot),
          sources: stages.map((_, lane) => buffers.channels(at(buffer), slot * lanes.count + lane)),
        }))) : null,
      )
    })
    this.pool = new VoicePool(this.voices, { spares: SPARE_VOICES, run, sampleRate, tune: this.tune })
    this.voiceTargets = outputPairs.map(({ target }) => voiceSum[target] as Float32Array)
    const crossTargets = sums.map(({ target }) => buffers.channels(at(target)))
    this.crossTargets = crossPairs.map(({ boundary, to }) => (crossTargets[boundary] as Float32Array[])[to] as Float32Array)
    this.crossChannels = crossTargets.flat()
    this.newestTargets = newest.map(({ target }) => buffers.channel(at(target), 0))
    this.newestLists = this.newestTargets.map((target) => [target])
    this.newestMatrices = newest.map(({ source }) => (source < 0 || at(source).channels === 1 ? null : downmixMatrix(layoutOf(at(source).channels), 'mono')))
    this.held = new Float32Array(newest.length)
    const sharedPairs = sinks(plan.shared).flatMap((buffer) => {
      const views = buffers.channels(buffer)
      return pairs(buffer.channels, mix.length).map(([source, target]) => ({ view: views[source] as Float32Array, target: mix[target] as Float32Array }))
    })
    this.sinkSources = sharedPairs.map(({ view }) => view)
    this.sinkTargets = sharedPairs.map(({ target }) => target)
    this.voiceSum = voiceSum
    this.mixFrom = pairs(voiceSum.length, mix.length).reduce<Array<Float32Array | null>>((from, [source, target]) => {
      from[target] = voiceSum[source] as Float32Array
      return from
    }, mix.map(() => null))
    this.output = mix
    this.sanitizeAt = plan.sanitize.filter(({ kind }) => kind !== 'mix').flatMap(({ buffer }) => buffers.channels(at(buffer)))
    // With no shared sink the mix is a copy of the voice sum, already made finite: nothing to scan.
    this.sanitizeMix = this.sinkSources.length === 0 ? [] : plan.sanitize.filter(({ kind }) => kind === 'mix').flatMap(({ buffer }) => buffers.channels(at(buffer)))
    this.automation = new Automation(
      [
        [plan.global, [this.global]],
        [plan.shared, [this.shared]],
        [plan.voice, voiceStages.flat()],
      ],
      plan.buffers,
      buffers,
    )
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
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

  noteOn(pitch: number, velocity = 1, identity?: NoteIdentity): void {
    this.pool.noteOn(pitch, velocity, identity)
  }

  noteOff(pitch: number, identity?: NoteIdentity): void {
    this.pool.noteOff(pitch, identity)
  }

  /** Releases every held note (their envelopes still fade out naturally). */
  allNotesOff(scope?: NoteScope): void {
    this.pool.releaseAll(scope)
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
    ;(this.voices[0] as Voice).effectiveKeys(domain, into)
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
    return fillNoVoice(into, at, (voices[0] as Voice).effectiveCount())
  }

  /** Renders `frames` samples (<= MAX_BLOCK_FRAMES) and returns the instrument's channels (`output`, one for a mono patch). */
  render(frames: number): Channels {
    const voiceSum = this.voiceSum
    for (let c = 0; c < voiceSum.length; c++) (voiceSum[c] as Float32Array).fill(0, 0, frames)
    const crossChannels = this.crossChannels
    for (let b = 0; b < crossChannels.length; b++) (crossChannels[b] as Float32Array).fill(0, 0, frames)

    // The ramps of values set from outside, once for every voice, before anything reads them.
    this.automation.run(frames)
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
    runStage(this.global)
    // The newest sounding voice among those that render now: no note starts inside a render (the engine splits at note events).
    const newest = this.pool.newest()
    const voices = this.voices
    const voiceTargets = this.voiceTargets
    const crossTargets = this.crossTargets
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as Voice
      if (!voice.active) continue
      voice.render(frames, this.tempo)
      // A stolen voice fading out: added through its ramp, a path of its own, so every other voice is added as it always was.
      if (voice.fading) {
        addFading(voice, voiceTargets, crossTargets, frames)
        if (voice.fadeLeft === 0) this.pool.fadeEnded(v)
        continue
      }
      // Each voice's channels into the voice sum's and the boundaries' targets, channel by channel (ADR-0006 rule 4).
      const sources = voice.outputSources
      for (let s = 0; s < sources.length; s++) accumulate(voiceTargets[s] as Float32Array, sources[s] as Float32Array, frames)
      const crossing = voice.boundarySources
      for (let b = 0; b < crossing.length; b++) accumulate(crossTargets[b] as Float32Array, crossing[b] as Float32Array, frames)
    }
    // Every voice has summed its lanes at the gains' ramp as it stood: it moves on.
    this.lanes.advance(frames)
    if (newest >= 0) copyNewest((voices[newest] as Voice).newestSources, this.newestTargets, this.newestLists, this.newestMatrices, frames)
    else holdNewest(this.held, this.newestTargets, frames)

    // The shared stage reads the voice sum's sources and the boundaries' targets, so a non-finite frame is zeroed before it can run
    // through its state.
    const points = this.sanitizeAt
    let replaced = 0
    for (let p = 0; p < points.length; p++) replaced += sanitizeFrames(points[p] as Float32Array, frames)
    if (frames > 0) keepLastFrames(this.held, this.newestTargets, frames)

    const shared = this.shared.context
    shared.frames = frames
    shared.tempo = this.tempo
    runStage(this.shared)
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
    for (let s = 0; s < sinkSources.length; s++) accumulate(sinkTargets[s] as Float32Array, sinkSources[s] as Float32Array, frames)
    const after = this.sanitizeMix
    for (let p = 0; p < after.length; p++) replaced += sanitizeFrames(after[p] as Float32Array, frames)
    this.nonFinite.frames += replaced
    return mix
  }
}

/** A voice's `LaneSum`: each of its sum buffers (`target`, every channel) fed by each lane's channels of the buffer it sums (`sources`, lane by lane). */
const laneSumOf = (lanes: Lanes, sums: ReadonlyArray<{ readonly target: readonly Float32Array[]; readonly sources: ReadonlyArray<readonly Float32Array[]> }>): LaneSum => {
  const targets: Float32Array[] = []
  const sources: Float32Array[] = []
  const gains: number[] = []
  for (const sum of sums) {
    const taps = sumTaps(lanes, sum.target, sum.sources)
    targets.push(...taps.targets)
    sources.push(...taps.sources)
    gains.push(...taps.gains)
  }
  return new LaneSum(lanes, sums.flatMap((sum) => [...sum.target]), targets, sources, Int32Array.from(gains))
}

const accumulate = (target: Float32Array, source: Float32Array, frames: number): void => {
  for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + (source[i] as number)
}

/**
 * A fading voice's channels added through a linear ramp to 0 (ADR-0007 rule 4): its gain is `left / fadeFrames` at the render's first
 * frame, one step of `1 / fadeFrames` less each frame, and 0 from the fade's end on, which this render moves `fadeLeft` to.
 */
const addFading = (voice: Voice, voiceTargets: readonly Float32Array[], crossTargets: readonly Float32Array[], frames: number): void => {
  const left = voice.fadeLeft
  const end = frames < left ? frames : left
  const sources = voice.outputSources
  for (let s = 0; s < sources.length; s++) accumulateFading(voiceTargets[s] as Float32Array, sources[s] as Float32Array, end, left, voice.fadeFrames)
  const crossing = voice.boundarySources
  for (let b = 0; b < crossing.length; b++) accumulateFading(crossTargets[b] as Float32Array, crossing[b] as Float32Array, end, left, voice.fadeFrames)
  voice.fadeLeft = left - end
}

const accumulateFading = (target: Float32Array, source: Float32Array, end: number, left: number, total: number): void => {
  const step = 1 / total
  for (let i = 0; i < end; i++) target[i] = (target[i] as number) + (source[i] as number) * ((left - i) * step)
}

/**
 * Each `newest` target takes the newest voice's frames (a port the voice doesn't have leaves its target as it was): a one-channel
 * output copied, a wider one through the table's downmix (`matrices`, ADR-0006 rule 3), as a parameter socket hears it.
 */
const copyNewest = (
  sources: ReadonlyArray<readonly Float32Array[] | null>,
  targets: readonly Float32Array[],
  lists: ReadonlyArray<readonly Float32Array[]>,
  matrices: ReadonlyArray<DownmixMatrix | null>,
  frames: number,
): void => {
  for (let b = 0; b < targets.length; b++) {
    const source = sources[b]
    if (!source) continue
    const matrix = matrices[b]
    if (matrix) {
      downmixInto(matrix, source, lists[b] as readonly Float32Array[], frames)
      continue
    }
    const from = source[0] as Float32Array
    const target = targets[b] as Float32Array
    for (let i = 0; i < frames; i++) target[i] = from[i] as number
  }
}

/**
 * While no voice sounds each `newest` target holds its last frame through the whole render (ADR-0004 "Voices and visibility"), so a block-rate table reading the last frame and an audio-rate one reading every frame both read it. The value is
 * read from the typed array inside the loop: passed in, a double would be boxed.
 */
const holdNewest = (held: Float32Array, targets: readonly Float32Array[], frames: number): void => {
  for (let b = 0; b < targets.length; b++) {
    const target = targets[b] as Float32Array
    const value = held[b] as number
    for (let i = 0; i < frames; i++) target[i] = value
  }
}

/** After the sanitizing, what each `newest` target holds next while no voice sounds: its last frame, as the shared stage reads it. */
const keepLastFrames = (held: Float32Array, targets: readonly Float32Array[], frames: number): void => {
  for (let b = 0; b < targets.length; b++) held[b] = (targets[b] as Float32Array)[frames - 1] as number
}
