import type { TrackExpression } from '../dsp'
import type { SampleLookup } from '../sample'
import type { RunningStage } from './executor'
import type { Automation } from './automation'
import { setStageSample } from './executor'
import { AutomationPart, type BuildPart, CallPart, GraphBuild, INSTANCES_PER_UNIT, openAutomation, setUnits } from './graph-build'
import { type PlanMatch, anyHeard, matchPlans, steadyBuffers } from './install-match'
import { LaneSum, Lanes, NO_UNISON, type UnisonSettings, sumTaps, sumWidth } from './lanes'
import type { InstrumentPlan } from './plan'
import { BufferPool, BufferTable, type PlanBuffer } from './pool'
import { type InstrumentMix, channelPairs, instrumentMix } from './instrument-mix'
import { StageBuild, playingNow, stageContext, stageUnits } from './stage-build'
import { Voice } from './voice'
import { SPARE_VOICES } from './voice-pool'

/** What an instrument is built for: its voices and their unison (`VoiceSettings` but what the pool sets live, ADR-0007 rule 1). */
export interface InstrumentVoices {
  readonly count: number
  readonly unison: UnisonSettings
}

/** The voices of an instrument built for `voiceCount`: the count, and two spares a stolen voice fades out in while its stealer starts (ADR-0007 rule 4). */
export const poolVoices = (voiceCount: number): number => Math.max(1, Math.floor(voiceCount)) + SPARE_VOICES

/** The count and the unison of an instrument's voice settings (a count alone is one lane). */
export const voicesOf = (voiceSettings: number | InstrumentVoices): InstrumentVoices =>
  typeof voiceSettings === 'number' ? { count: voiceSettings, unison: NO_UNISON } : voiceSettings

/** The work of putting one voice together from its lanes' stages (its views, its lanes' sums), per lane, in build units. */
export const VOICE_UNITS_PER_LANE = 1

/** What a build installed by identity reads of the running instrument (`Instrument.running`, ADR-0010 rule 3). */
export interface RunningInstrument {
  readonly plan: InstrumentPlan
  readonly global: RunningStage
  readonly shared: RunningStage
  /** Per voice of the pool, its lanes' stages. */
  readonly copies: readonly (readonly RunningStage[])[]
  /** Whether the voice in `slot` runs its stages now (it plays a note, or its release or fade): a silent voice's stages do not run. */
  readonly sounding: (slot: number) => boolean
  readonly automation: Automation
  readonly lanes: Lanes
}

/**
 * How an instrument's voices are put together from their stages (ADR-0006 rule 4, ADR-0007 rule 3), worked out once per build: which
 * channels of each voice's sinks and `sum` boundary sources add into which channels of the voice sum and the boundaries' targets, and,
 * with more than one lane, the voice's sums of its lanes (one per voice buffer a sink or a `sum` boundary reads, two channels at least
 * when the lanes are spread, `sumWidth`), placed in each voice's `lanes` region.
 */
export class VoiceRecipe {
  readonly summed = new BufferTable()
  readonly sumOf = new Map<number, number>()
  /** Per channel added into the voice sum: its sink (in the voice stage's order of sinks), the source channel and the voice sum's channel. */
  readonly outputPairs: ReadonlyArray<{ readonly sink: number; readonly source: number; readonly target: number }>
  /** Per channel added into a `sum` boundary: the boundary (in the plan's order of `sum` boundaries), and its source's and target's channels. */
  readonly crossPairs: ReadonlyArray<{ readonly boundary: number; readonly from: number; readonly to: number }>
  private readonly sinkSlots: readonly number[]
  private readonly sums: InstrumentPlan['boundaries']
  private readonly newest: InstrumentPlan['boundaries']

  constructor(
    private readonly plan: InstrumentPlan,
    readonly lanes: Lanes,
  ) {
    const at = (index: number): PlanBuffer => plan.buffers[index] as PlanBuffer
    this.sums = plan.boundaries.filter(({ kind }) => kind === 'sum')
    this.newest = plan.boundaries.filter(({ kind }) => kind === 'newest')
    if (lanes.count > 1) {
      const read = [...plan.voice.nodes.filter((node) => node.sink >= 0).map((node) => node.sink), ...this.sums.map(({ source }) => source).filter((source) => source >= 0)]
      for (const buffer of read) if (!this.sumOf.has(buffer)) this.sumOf.set(buffer, this.summed.add('lanes', sumWidth(lanes, at(buffer).channels)))
    }
    this.sinkSlots = plan.voice.nodes.filter((node) => node.sink >= 0).map((node) => node.sink)
    const voiceSum = at(plan.voiceSum).channels
    // Each voice-stage sink's channels (or its sum of the lanes') into the voice sum's, sink by sink: per channel the voices' sinks add
    // up in the patch's order.
    this.outputPairs = this.sinkSlots.flatMap((buffer, sink) => channelPairs(this.added(buffer).channels, voiceSum).map(([source, target]) => ({ sink, source, target })))
    // Each `sum` boundary channel by channel into its target, which has the voice output's channels (or more, a spread unison's).
    this.crossPairs = this.sums.flatMap(({ source, target }, boundary) =>
      source < 0 ? [] : channelPairs(this.added(source).channels, at(target).channels).map(([from, to]) => ({ boundary, from, to })),
    )
  }

  private at(index: number): PlanBuffer {
    return this.plan.buffers[index] as PlanBuffer
  }

  /** What a voice adds of a voice buffer: its own with one lane, its sum of its lanes with more. */
  private added(buffer: number): PlanBuffer {
    const sum = this.sumOf.get(buffer)
    return sum === undefined ? this.at(buffer) : (this.summed.buffers[sum] as PlanBuffer)
  }

  /** The voice in `slot`, its lanes' `stages` made, its views into `pool`. */
  voice(slot: number, stages: readonly RunningStage[], pool: BufferPool, sampleRate: number, expression?: Readonly<TrackExpression>): Voice {
    const lanes = this.lanes
    /** A voice's channels of a voice buffer as it adds them: lane 0's with one lane, its sum's with more. */
    const viewsOf = (buffer: number): Float32Array[] => (this.sumOf.has(buffer) ? pool.channels(this.added(buffer), slot) : pool.channels(this.at(buffer), slot * lanes.count))
    const sinkViews = this.sinkSlots.map((buffer) => viewsOf(buffer))
    const crossViews = this.sums.map(({ source }) => (source < 0 ? [] : viewsOf(source)))
    return new Voice(
      stages,
      this.outputPairs.map(({ sink, source }) => (sinkViews[sink] as Float32Array[])[source] as Float32Array),
      this.crossPairs.map(({ boundary, from }) => (crossViews[boundary] as Float32Array[])[from] as Float32Array),
      // Lane 0's: what a `newest` boundary reads (ADR-0004 "Voices and visibility").
      this.newest.map(({ source }) => (source < 0 ? null : pool.channels(this.at(source), slot * lanes.count))),
      sampleRate,
      expression,
      lanes,
      lanes.count > 1 ? laneSumOf(lanes, [...this.sumOf.entries()].map(([buffer, sum]) => ({
        target: pool.channels(this.summed.buffers[sum] as PlanBuffer, slot),
        sources: stages.map((_, lane) => pool.channels(this.at(buffer), slot * lanes.count + lane)),
      }))) : null,
    )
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

/** One voice put together once its lanes' stages are made: a part of an instrument's build. */
class VoicePart implements BuildPart {
  voice: Voice | null = null

  constructor(
    private readonly make: () => Voice,
    readonly units: number,
  ) {}

  get done(): boolean {
    return this.voice !== null
  }

  get nextUnits(): number {
    return this.units
  }

  step(): void {
    this.voice = this.make()
  }
}

/**
 * The build of an instrument's plan (ADR-0010 rule 2): its buffer pool, sized for its voices and lanes (`BufferPool`), its lanes, and
 * its parts in the order an instrument has always made them: the global stage (what the other two read), the shared stage, then
 * voice by voice the copies of the voice stage, lane by lane, `(count + 2) × lanes` of them, each voice put together after its lanes.
 * A copy's salt is its slot and its lane: they depend only on the order of the notes, so a render is the same every time. Only the
 * count, the lanes and whether they spread decide what is built; the instrument made from the build takes the rest of the voice
 * settings when it is installed (`Instrument.setVoiceSettings`).
 *
 * Built over a running instrument laid out the same (the count, the lanes, the spread), its plan is matched with the running one's
 * (`matchPlans`, ADR-0010 rules 3 and 4): every copy of a kept node takes the running copy's instances in the same voice slot and
 * lane, and the install moves the rest of the running state over (`Instrument.adopt`). Laid out otherwise (the voices changed:
 * I4a's step 4 builds that by identity too), or over plans whose ids can't be matched (`contradicted`, the fallback), it is a whole
 * replacement.
 */
export class InstrumentBuild extends GraphBuild {
  /** How its voices are put together, and its lanes. */
  readonly recipe: VoiceRecipe
  readonly global: StageBuild
  readonly shared: StageBuild
  /** Per voice, its lanes' stages. */
  readonly copies: readonly (readonly StageBuild[])[]
  /** The automation over every instance, wired by the build's parts. */
  readonly automation: Automation
  private readonly voiceParts: readonly VoicePart[]
  private readonly made: { mix: InstrumentMix | null }
  /** Installed by identity over the running instrument it was built over (`Instrument.adopt`). */
  readonly identity: boolean
  /** Built over a running instrument laid out the same, whose plan's ids and this one's can't be matched: the fallback. */
  readonly contradicted: boolean
  /** Its install ducks the instrument's output (I4a decisions 7 and 9): a node it changes is heard; false with nothing running. */
  readonly ducks: boolean
  /** The kept nodes whose sample was set while the build was pending: the running nodes took it (`StageBuild.adopt`). */
  private readonly sampled: Set<string>
  /** The running instrument it was built over; null when none runs. */
  private readonly over: RunningInstrument | null

  constructor(
    readonly plan: InstrumentPlan,
    sampleRate: number,
    voiceSettings: number | InstrumentVoices,
    samples: SampleLookup,
    expression?: Readonly<TrackExpression>,
    /** The instrument that runs, which the build is installed over (ADR-0010 rule 3); null when none runs. */
    running: RunningInstrument | null = null,
    /** Replace the running instrument whole (a rebuilding `track/setVoices`, until I4a's step 4), not by identity. */
    whole = false,
  ) {
    const recipe = new VoiceRecipe(plan, new Lanes(voicesOf(voiceSettings).unison, sampleRate))
    const voiceCount = poolVoices(voicesOf(voiceSettings).count)
    const lanes = recipe.lanes.count
    const pool = new BufferPool(plan.graphFrames, plan.voiceFrames, voiceCount, lanes, recipe.summed.laneSumFrames)
    const context = () => stageContext(sampleRate, samples, expression)
    const sameLayout = !whole && running !== null && running.copies.length === voiceCount && running.lanes.count === lanes && running.lanes.spreads === recipe.lanes.spreads
    const stagesOf = (of: InstrumentPlan) => [of.global, of.shared, of.voice]
    // Matched with the running instrument as it plays now (`playingNow`): a sample set on it since its plan counts. Every copy of the
    // voice stage is set alike (`Voice.setSample`), so the first one stands for all.
    const playing = (of: RunningInstrument) => [playingNow(of.plan.global, of.global), playingNow(of.plan.shared, of.shared), playingNow(of.plan.voice, (of.copies[0] as readonly RunningStage[])[0] as RunningStage)]
    const match: PlanMatch | null = sameLayout ? matchPlans(playing(running as RunningInstrument), stagesOf(plan)) : null
    // Each stage over the running one of the same copy, when the plans match.
    const was = running as RunningInstrument
    const keep = (stage: number, at: () => RunningStage) => (match === null ? null : { match: match.stages[stage]!, stage: at() })
    // Over a running instrument: the signals that go on through the install, against which a kept node's changed inputs are told
    // (`StageBuild`'s fades). Matched, `steadyBuffers` over the stages in the order they run (the global, the voice, the boundaries into
    // the shared); replaced whole, nothing (its notes end).
    const steady =
      match === null
        ? new Set<number>()
        : steadyBuffers([{ plan: plan.global, match: match.stages[0]! }, { plan: plan.voice, match: match.stages[2]! }, { plan: plan.shared, match: match.stages[1]! }], plan.boundaries)
    const over = running === null ? null : { steady, inputOnly: new Set<number>() }
    const global = new StageBuild(plan.global, plan.buffers, pool, context(), stageUnits(plan.global, match?.stages[0]), -1, 0, keep(0, () => was.global), over)
    const shared = new StageBuild(plan.shared, plan.buffers, pool, context(), stageUnits(plan.shared, match?.stages[1]), -1, 0, keep(1, () => was.shared), over)
    const voiceUnits = stageUnits(plan.voice, match?.stages[2])
    const parts: BuildPart[] = [global, shared]
    const copies: StageBuild[][] = []
    const voiceParts: VoicePart[] = []
    for (let slot = 0; slot < voiceCount; slot++) {
      const stages = Array.from({ length: lanes }, (_, lane) =>
        new StageBuild(plan.voice, plan.buffers, pool, context(), voiceUnits, slot, lane, keep(2, () => (was.copies[slot] as readonly RunningStage[])[lane] as RunningStage), over),
      )
      const voice = new VoicePart(() => recipe.voice(slot, stages.map((stage) => stage.running), pool, sampleRate, expression), VOICE_UNITS_PER_LANE * lanes)
      copies.push(stages)
      voiceParts.push(voice)
      parts.push(...stages, voice)
    }
    // The automation over the global, the shared and every copy of the voice stage, in the order an instrument always wired it.
    const automation = openAutomation()
    const kept = (stage: number) => (match === null ? null : { previous: was.automation, match: match.stages[stage]! })
    const wiring = new AutomationPart(
      automation,
      [
        { plan: plan.global, copies: 1, running: () => [global.running], keep: kept(0) },
        { plan: plan.shared, copies: 1, running: () => [shared.running], keep: kept(1) },
        { plan: plan.voice, copies: voiceCount * lanes, running: () => copies.flat().map((stage) => stage.running), keep: kept(2) },
      ],
      plan.buffers,
      pool,
    )
    const made: { mix: InstrumentMix | null } = { mix: null }
    const mix = new CallPart(2, () => {
      wiring.seal()
      made.mix = instrumentMix(plan, pool, recipe)
    })
    parts.push(wiring, mix)
    // A set kept during the build goes where the instrument would put it: its automation, every voice's and the shared stage's samples
    // (no node that plays a sample can be in the global stage: no `usesSample` definition is `global`, held by `stages.test.ts`). A
    // kept node took it on the running instrument, whose instances and state are its own (`Automation` leaves their parameters).
    const sampled = new Set<string>()
    const target = {
      setParamAt: (nodeId: string, paramId: string, values: Float64Array) => automation.setParamAt(nodeId, paramId, values),
      setRouteDepthAt: (wireId: string, values: Float64Array) => automation.setRouteDepthAt(wireId, values),
      setSample: (nodeId: string, sampleId: string | null) => {
        if (match?.kept.has(nodeId) === true) {
          sampled.add(nodeId)
          return
        }
        for (const part of voiceParts) part.voice?.setSample(nodeId, sampleId)
        setStageSample(shared.running, nodeId, sampleId)
      },
    }
    // The install makes the voice pool over the voices and settles the lanes, or, by identity, moves the running state over: each
    // stage's own (`StageBuild.adopt`, a few fields a copy), and each voice's (`Voice.adopt`: about ten small arrays and its lanes'
    // facts copied), counted as `INSTANCES_PER_UNIT` copies a unit. About 23 units for the flagship at 32 × 4.
    const adopt = match === null ? 0 : Math.ceil((voiceCount * lanes + voiceCount * (10 + lanes)) / INSTANCES_PER_UNIT)
    const install = 1 + Math.ceil(voiceCount / INSTANCES_PER_UNIT) + adopt
    super(pool, parts, install, target, setUnits(voiceCount * lanes))
    this.sampled = sampled
    this.identity = match !== null
    this.contradicted = sameLayout && match === null
    this.ducks = running === null ? false : match !== null ? match.ducks : anyHeard(stagesOf(plan)) || anyHeard(stagesOf(running.plan))
    this.recipe = recipe
    this.global = global
    this.shared = shared
    this.copies = copies
    this.automation = automation
    this.voiceParts = voiceParts
    this.made = made
    this.over = running
  }

  /** Each stage's own part of an install by identity (`StageBuild.adopt`): the global, the shared and every copy of the voice stage. */
  adoptStages(): void {
    const sampled = this.sampled
    this.global.adopt(sampled)
    this.shared.adopt(sampled)
    for (const stages of this.copies) for (const stage of stages) stage.adopt(sampled)
  }

  /** At an install over a running instrument that has played: every stage's fades around the install (`StageBuild.startFades`). */
  startFades(): void {
    this.global.startFades()
    this.shared.startFades()
    for (const stages of this.copies) for (const stage of stages) stage.startFades()
  }

  /** When the install's duck starts: the running nodes' changed inputs fade down with it (`StageBuild.fadeDown`), in every stage. */
  fadeDown(): void {
    this.global.fadeDown()
    this.shared.fadeDown()
    for (const stages of this.copies) for (const stage of stages) stage.fadeDown()
  }

  /** The build is dropped: what it faded down comes back up (`StageBuild.fadeBack`). */
  fadeBack(): void {
    this.global.fadeBack()
    this.shared.fadeBack()
    for (const stages of this.copies) for (const stage of stages) stage.fadeBack()
  }

  /**
   * Every running node this build faded down is at 0 (`StageBuild.fadedDown`), in the voices that run: a silent voice's stages do not
   * run, so its fade does not move, and nothing sounds into its state (a note it starts begins with them down, `restartStage`).
   */
  get fadedDown(): boolean {
    if (!this.global.fadedDown || !this.shared.fadedDown) return false
    const over = this.over
    const copies = this.copies
    for (let slot = 0; slot < copies.length; slot++) {
      const stages = copies[slot] as readonly StageBuild[]
      for (let lane = 0; lane < stages.length; lane++) if (!(stages[lane] as StageBuild).fadedDown && (over === null || over.sounding(slot))) return false
    }
    return true
  }

  /** The voices, once the build is ready. */
  voices(): Voice[] {
    return this.voiceParts.map((part) => {
      if (part.voice === null) throw new Error('an instrument build is read before its voices are made')
      return part.voice
    })
  }

  /** The instrument's mix, once the build is ready. */
  get mix(): InstrumentMix {
    const mix = this.made.mix
    if (mix === null) throw new Error('an instrument build is read before its mix is made')
    return mix
  }
}

/** The build of an instrument's plan for `voiceSettings` (`InstrumentBuild`). */
export const instrumentBuild = (
  plan: InstrumentPlan,
  sampleRate: number,
  voiceSettings: number | InstrumentVoices,
  samples: SampleLookup,
  expression?: Readonly<TrackExpression>,
  running: RunningInstrument | null = null,
  whole = false,
): InstrumentBuild => new InstrumentBuild(plan, sampleRate, voiceSettings, samples, expression, running, whole)
