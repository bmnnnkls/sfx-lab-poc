import type { NoteIdentity, NoteScope } from '../session'
import { type Channels, DEFAULT_TEMPO, MAX_BLOCK_FRAMES, type TrackExpression, downmixMatrix, layoutOf } from '../dsp'
import { createTrackExpression } from '../midi'
import type { EffectiveDomain, Patch } from '../patch'
import type { SampleLookup } from '../sample'
import { Automation } from './automation'
import { type EffectiveSource, fillNoVoice, readStageEffective, stageEffectiveKeys } from './effective'
import { type RunningStage, instantiateStage, runStage, setStageSample, stageContext, stageReadouts } from './executor'
import { compileInstrumentPlan } from './plan'
import { BufferPool, type PlanBuffer } from './pool'
import { type NonFiniteCount, sanitizeFrames } from './sanitize'
import { type BoundaryDownmix, Voice } from './voice'
import { VoicePool } from './voice-pool'

/**
 * A polyphonic synth built from a patch. The patch is split in three (see `planStages`):
 * voice nodes are instantiated once per voice, shared nodes (effects) once, fed by the
 * sum of all voices (a voice signal wired to a shared node's parameter, by the newest sounding voice: ADR-0004 "Voices and
 * visibility"), and global nodes (controls and the math on them) once per block, read by both.
 * Renders a mono signal; the mixer decides placement.
 *
 * The patch is compiled to a plan (`plan.ts`) and run by the executor (`executor.ts`) over one buffer pool: the global
 * and shared stages' buffers, then one region per voice.
 */
export class Instrument implements EffectiveSource {
  private readonly pool: VoicePool
  private readonly global: RunningStage
  private readonly shared: RunningStage
  private readonly automation: Automation
  /** The `sum` voice→shared boundaries' targets, in the plan's order; each voice's own buffers are `Voice.boundarySources`. */
  private readonly boundaries: readonly Float32Array[]
  /** The `newest` boundaries' targets, in the plan's order; each voice's own buffers are `Voice.newestSources`. */
  private readonly newestTargets: readonly Float32Array[]
  /** Each `newest` target's last frame after the last render, which it holds while no voice sounds (0 before any voice has). */
  private readonly held: Float32Array
  private readonly sharedSinks: readonly Float32Array[]
  private readonly voiceSum: Float32Array
  private readonly mix: Float32Array
  /** `mix` as the mixing boundary takes a signal: its one channel, in a list made once (`Channels`). */
  readonly output: Channels
  /** The plan's sanitizing points before the shared stage: the voice sum, then each shared stage input (both kinds of boundary). All mono. */
  private readonly sanitizeAt: readonly Float32Array[]
  /** The plan's sanitizing point after it: the instrument's mix, before the track's insert graph reads it; none without a shared sink. */
  private readonly sanitizeMix: readonly Float32Array[]
  private readonly nonFinite: NonFiniteCount
  private tempo: number

  constructor(
    patch: Patch,
    sampleRate: number,
    voiceCount: number,
    samples: SampleLookup,
    tempo = DEFAULT_TEMPO,
    /**
     * The track's wheel, pressure and CCs. The engine owns it and hands the same object to every instrument it builds for
     * the track, so a patch edit doesn't drop what the keyboard is doing.
     */
    readonly expression: TrackExpression = createTrackExpression(),
    /** Where the frames replaced at the voice sum, the shared stage's inputs and the mix are counted; the engine passes its own, so a rebuilt instrument keeps counting into the same total. */
    nonFinite: NonFiniteCount,
  ) {
    this.tempo = tempo
    this.nonFinite = nonFinite
    const plan = compileInstrumentPlan(patch, { sampleRate })
    const voices = Math.max(1, Math.floor(voiceCount))
    const buffers = new BufferPool(plan.graphFrames, plan.voiceFrames, voices)
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer

    // The global stage first: its buffers are what the other two stages read, shared by all voices.
    this.global = instantiateStage(plan.global, plan.buffers, buffers, stageContext(sampleRate, samples, expression))
    this.shared = instantiateStage(plan.shared, plan.buffers, buffers, stageContext(sampleRate, samples, expression))
    // The slot is the voice's salt: it depends only on the order of the notes, so a render is still the same every time.
    const voiceStages = Array.from({ length: voices }, (_, slot) =>
      instantiateStage(plan.voice, plan.buffers, buffers, stageContext(sampleRate, samples, expression), slot),
    )
    const sinks = (stage: typeof plan.voice) => stage.nodes.filter((node) => node.sink >= 0).map((node) => node.sink)
    const sums = plan.boundaries.filter(({ kind }) => kind === 'sum')
    const newest = plan.boundaries.filter(({ kind }) => kind === 'newest')
    // A boundary is one channel until I3a step 4. A voice output of one channel crosses it as it is; a wider one is downmixed by
    // the table into a buffer of the voice's own first (ADR-0006 rule 3), made here, so the shared stage never hears only its
    // first channel.
    const sources = (boundaries: typeof plan.boundaries, slot: number, downmixes: BoundaryDownmix[]) =>
      boundaries.map(({ source }) => {
        if (source < 0) return null
        const buffer = at(source)
        if (buffer.channels === 1) return buffers.channel(buffer, 0, slot)
        const output = new Float32Array(MAX_BLOCK_FRAMES)
        const inputs = Array.from({ length: buffer.channels }, (_, channel) => buffers.channel(buffer, channel, slot))
        downmixes.push({ matrix: downmixMatrix(layoutOf(buffer.channels), 'mono'), inputs, outputs: [output] })
        return output
      })
    this.pool = new VoicePool(
      voiceStages.map((stage, slot) => {
        const downmixes: BoundaryDownmix[] = []
        return new Voice(
          stage,
          sinks(plan.voice).map((index) => buffers.channel(at(index), 0, slot)),
          sources(sums, slot, downmixes),
          sources(newest, slot, downmixes),
          sampleRate,
          expression,
          downmixes,
        )
      }),
    )
    this.automation = new Automation(
      [
        [plan.global, [this.global]],
        [plan.shared, [this.shared]],
        [plan.voice, voiceStages],
      ],
      plan.buffers,
      buffers,
    )
    this.boundaries = sums.map(({ target }) => buffers.channel(at(target), 0))
    this.newestTargets = newest.map(({ target }) => buffers.channel(at(target), 0))
    this.held = new Float32Array(newest.length)
    this.sharedSinks = sinks(plan.shared).map((index) => buffers.channel(at(index), 0))
    this.voiceSum = buffers.channel(at(plan.voiceSum), 0)
    this.mix = buffers.channel(at(plan.mix), 0)
    this.output = [this.mix]
    this.sanitizeAt = plan.sanitize.filter(({ kind }) => kind !== 'mix').map(({ buffer }) => buffers.channel(at(buffer), 0))
    // With no shared sink the mix is a copy of the voice sum, already made finite: nothing to scan.
    this.sanitizeMix = this.sharedSinks.length === 0 ? [] : plan.sanitize.filter(({ kind }) => kind === 'mix').map(({ buffer }) => buffers.channel(at(buffer), 0))
  }

  /** The project's tempo in BPM, handed to every node as `ProcessContext.tempo` from the next block on. */
  setTempo(bpm: number): void {
    this.tempo = bpm
  }

  get activeVoiceCount(): number {
    return this.pool.activeCount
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
    for (const voice of this.pool.voices) voice.setSample(nodeId, sampleId)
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
    if (newest >= 0) (this.pool.voices[newest] as Voice).readouts(found)
    return found
  }

  /** The keys of the parameters a wire moves: the global stage's, the shared stage's, then the voice stage's. */
  effectiveKeys(domain: EffectiveDomain, into: string[]): void {
    stageEffectiveKeys(this.global, domain, into)
    stageEffectiveKeys(this.shared, domain, into)
    ;(this.pool.voices[0] as Voice).effectiveKeys(domain, into)
  }

  /**
   * Those parameters as the last block left them (`effective.ts`); the voice stage's from the newest sounding voice
   * (`VoicePool.newest`, ADR-0004 "Voices and visibility"), NaN while none sounds. Allocates nothing.
   */
  readEffective(into: Float32Array, offset: number): number {
    let at = readStageEffective(this.global, into, offset)
    at = readStageEffective(this.shared, into, at)
    const newest = this.pool.newest()
    const voices = this.pool.voices
    if (newest >= 0) return (voices[newest] as Voice).readEffective(into, at)
    return fillNoVoice(into, at, (voices[0] as Voice).effectiveCount())
  }

  /** Renders `frames` samples (<= MAX_BLOCK_FRAMES) and returns the shared mono buffer. */
  render(frames: number): Float32Array {
    const { voiceSum, mix, boundaries } = this
    voiceSum.fill(0, 0, frames)
    for (let b = 0; b < boundaries.length; b++) (boundaries[b] as Float32Array).fill(0, 0, frames)

    // The ramps of values set from outside, once for every voice, before anything reads them.
    this.automation.run(frames)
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
    const voices = this.pool.voices
    for (let v = 0; v < voices.length; v++) {
      const voice = voices[v] as Voice
      if (!voice.active) continue
      voice.render(frames, this.tempo)
      const sources = voice.outputSources
      for (let s = 0; s < sources.length; s++) accumulate(voiceSum, sources[s] as Float32Array, frames)
      const crossing = voice.boundarySources
      for (let b = 0; b < crossing.length; b++) {
        const signal = crossing[b]
        if (signal) accumulate(boundaries[b] as Float32Array, signal, frames)
      }
    }
    if (newest >= 0) copyNewest((voices[newest] as Voice).newestSources, this.newestTargets, frames)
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
    // The output is the voice sum with the shared sinks added: the same additions, in the same order, as one buffer had. A shared
    // sink is not checked on its way out, so the mix is, before the track's insert graph and its taps read it.
    for (let i = 0; i < frames; i++) mix[i] = voiceSum[i] as number
    const sinks = this.sharedSinks
    for (let s = 0; s < sinks.length; s++) accumulate(mix, sinks[s] as Float32Array, frames)
    const after = this.sanitizeMix
    for (let p = 0; p < after.length; p++) replaced += sanitizeFrames(after[p] as Float32Array, frames)
    this.nonFinite.frames += replaced
    return mix
  }
}

const accumulate = (target: Float32Array, source: Float32Array, frames: number): void => {
  for (let i = 0; i < frames; i++) target[i] = (target[i] as number) + (source[i] as number)
}

/** Each `newest` target takes the newest voice's frames (a port the voice doesn't have leaves its target as it was). */
const copyNewest = (sources: ReadonlyArray<Float32Array | null>, targets: readonly Float32Array[], frames: number): void => {
  for (let b = 0; b < targets.length; b++) {
    const source = sources[b]
    if (!source) continue
    const target = targets[b] as Float32Array
    for (let i = 0; i < frames; i++) target[i] = source[i] as number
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
