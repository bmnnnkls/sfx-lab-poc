import type { TrackExpression } from '../dsp'
import type { SampleLookup } from '../sample'
import type { RunningStage } from './executor'
import type { Automation } from './automation'
import { setStageSample } from './executor'
import { AutomationPart, type BuildPart, CallPart, GraphBuild, INSTANCES_PER_UNIT, openAutomation, setUnits } from './graph-build'
import { LaneSum, Lanes, NO_UNISON, type UnisonSettings, sumTaps, sumWidth } from './lanes'
import type { InstrumentPlan } from './plan'
import { BufferPool, BufferTable, type PlanBuffer } from './pool'
import { type InstrumentMix, channelPairs, instrumentMix } from './instrument-mix'
import { StageBuild, stageContext, stageUnits } from './stage-build'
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

  constructor(
    readonly plan: InstrumentPlan,
    sampleRate: number,
    voiceSettings: number | InstrumentVoices,
    samples: SampleLookup,
    expression?: Readonly<TrackExpression>,
  ) {
    const recipe = new VoiceRecipe(plan, new Lanes(voicesOf(voiceSettings).unison, sampleRate))
    const voiceCount = poolVoices(voicesOf(voiceSettings).count)
    const lanes = recipe.lanes.count
    const pool = new BufferPool(plan.graphFrames, plan.voiceFrames, voiceCount, lanes, recipe.summed.laneSumFrames)
    const context = () => stageContext(sampleRate, samples, expression)
    const global = new StageBuild(plan.global, plan.buffers, pool, context(), stageUnits(plan.global))
    const shared = new StageBuild(plan.shared, plan.buffers, pool, context(), stageUnits(plan.shared))
    const voiceUnits = stageUnits(plan.voice)
    const parts: BuildPart[] = [global, shared]
    const copies: StageBuild[][] = []
    const voiceParts: VoicePart[] = []
    for (let slot = 0; slot < voiceCount; slot++) {
      const stages = Array.from({ length: lanes }, (_, lane) => new StageBuild(plan.voice, plan.buffers, pool, context(), voiceUnits, slot, lane))
      const voice = new VoicePart(() => recipe.voice(slot, stages.map((stage) => stage.running), pool, sampleRate, expression), VOICE_UNITS_PER_LANE * lanes)
      copies.push(stages)
      voiceParts.push(voice)
      parts.push(...stages, voice)
    }
    // The automation over the global, the shared and every copy of the voice stage, in the order an instrument always wired it.
    const automation = openAutomation()
    const wiring = new AutomationPart(
      automation,
      [
        { plan: plan.global, copies: 1, running: () => [global.running] },
        { plan: plan.shared, copies: 1, running: () => [shared.running] },
        { plan: plan.voice, copies: voiceCount * lanes, running: () => copies.flat().map((stage) => stage.running) },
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
    // A set kept during the build goes where the instrument would put it: its automation, every voice's and the shared stage's samples.
    const target = {
      setParamAt: (nodeId: string, paramId: string, values: Float64Array) => automation.setParamAt(nodeId, paramId, values),
      setRouteDepthAt: (wireId: string, values: Float64Array) => automation.setRouteDepthAt(wireId, values),
      setSample: (nodeId: string, sampleId: string | null) => {
        for (const part of voiceParts) part.voice?.setSample(nodeId, sampleId)
        setStageSample(shared.running, nodeId, sampleId)
      },
    }
    // The install makes the voice pool over the voices, and settles the lanes.
    super(pool, parts, 1 + Math.ceil(voiceCount / INSTANCES_PER_UNIT), target, setUnits(voiceCount * lanes))
    this.recipe = recipe
    this.global = global
    this.shared = shared
    this.copies = copies
    this.automation = automation
    this.voiceParts = voiceParts
    this.made = made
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
): InstrumentBuild => new InstrumentBuild(plan, sampleRate, voiceSettings, samples, expression)
