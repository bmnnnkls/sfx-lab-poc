import type { TrackExpression } from '../dsp'
import type { SampleLookup } from '../sample'
import type { RunningNode, RunningStage } from './executor'
import { insideOff } from './scope'
import { type BoundaryHold, type RunningSwitch, boundaryHold, switchedOff } from './switch'
import type { Automation } from './automation'
import { atRest } from './dormancy'
import { setStageSample } from './executor'
import { AutomationPart, type BuildPart, CallPart, GraphBuild, INSTANCES_PER_UNIT, openAutomation, setUnits } from './graph-build'
import { type PlanMatch, anyHeard, matchPlans, steadyBuffers } from './install-match'
import { LaneSum, Lanes, NO_UNISON, type UnisonSettings, sumTaps, sumWidth } from './lanes'
import { type InstrumentPlan, pointsOn, sinkBufferOf } from './plan'
import { BufferPool, BufferTable, type PlanBuffer } from './pool'
import { type InstrumentMix, channelPairs, instrumentMix } from './instrument-mix'
import { StageBuild, followPlaying, playingNow, stageContext, stageUnits, storedKey } from './stage-build'
import { VoiceSilence } from './voice-silence'
import { Voice } from './voice'
import { SPARE_VOICES } from './voice-pool'
import type { Instrument } from './instrument'

/** What an instrument is built for: its voices and their unison (`VoiceSettings` but what the pool sets live, ADR-0007 rule 1). */
export interface InstrumentVoices {
  readonly count: number
  readonly unison: UnisonSettings
}

/** The voices of an instrument built for `voiceCount`: the count, and `SPARE_VOICES` spares a stolen voice fades out in while its stealer starts (ADR-0007 rule 4). */
export const poolVoices = (voiceCount: number): number => Math.max(1, Math.floor(voiceCount)) + SPARE_VOICES

/** The count and the unison of an instrument's voice settings (a count alone is one lane). */
export const voicesOf = (voiceSettings: number | InstrumentVoices): InstrumentVoices =>
  typeof voiceSettings === 'number' ? { count: voiceSettings, unison: NO_UNISON } : voiceSettings

/** The work of putting one voice together from its lanes' stages (its views, its lanes' sums), per lane, in build units. */
export const VOICE_UNITS_PER_LANE = 1

/** What a build installed by identity reads of the running instrument, and asks of it while its install waits (`Instrument.running`, ADR-0010 rules 2 and 3). */
export interface RunningInstrument {
  readonly plan: InstrumentPlan
  readonly global: RunningStage
  readonly shared: RunningStage
  /** Per voice of the pool, its lanes' stages; none for a voice not built (its build was replaced before it was). */
  readonly copies: readonly (readonly RunningStage[])[]
  /** Whether the voice in `slot` runs its stages now (it plays a note, or its release or fade): a silent voice's stages do not run. */
  readonly sounding: (slot: number) => boolean
  /** The voice in `slot`, null for none built: a voice built after the install takes over its state (`Voice.adopt`). */
  readonly voice: (slot: number) => Voice | null
  /**
   * The slots the pool installed by identity will hold back as spares, 1 for a spare, into `into` (one per slot of the build's pool):
   * the running pool's spares as `VoicePool.adopt` takes them (`VoicePool.sparesAfterAdopt`), as they are now. What a build reads to
   * build, before the install, a voice a note takes and a spare (I4a decision 11).
   */
  readonly spares: (into: Uint8Array) => void
  readonly automation: Automation
  readonly lanes: Lanes
  /** While the install waits: the pool hands out only the voices `built` marks (none past its length); null: every voice it has, again. */
  readonly restrict: (built: Uint8Array | null) => void
  /**
   * While the install waits, what a layout of `count` voices and `lanes` leaves goes (I4a decision 12): every voice from slot `count` on
   * lets its note go, fading over 3 ms as a stolen voice does, and lanes taken away go down (`Lanes.retire`).
   */
  readonly retire: (count: number, lanes: Lanes) => void
  /** What `retire` let go is silent. */
  readonly retired: (count: number) => boolean
  /** The install that retired was called off: the lanes come back, and the spares are laid out again (`VoicePool.layoutSpares`). */
  readonly restore: () => void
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
  /** The voice buffers a voice may leave out while they hold zeros (`VoiceSilence`): the `sum` boundaries' sources, each once, and the node that writes each, −1 for one never left out. */
  private readonly crossed: readonly number[]
  private readonly crossedNodes: Int32Array
  /** Per channel added into a `sum` boundary (`crossPairs`), its source's place in `crossed`. */
  private readonly boundaryBuffers: Int32Array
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
      const read = [...plan.voice.nodes.flatMap((node, n) => (node.sink >= 0 ? [sinkBufferOf(plan.voice, n)] : [])), ...this.sums.map(({ source }) => source).filter((source) => source >= 0)]
      for (const buffer of read) if (!this.sumOf.has(buffer)) this.sumOf.set(buffer, this.summed.add('lanes', sumWidth(lanes, at(buffer).channels)))
    }
    this.sinkSlots = plan.voice.nodes.flatMap((node, n) => (node.sink >= 0 ? [sinkBufferOf(plan.voice, n)] : []))
    this.crossed = [...new Set(this.sums.map(({ source }) => source).filter((source) => source >= 0))]
    // Not a buffer that is a use's boundary point: the use may write into it after its node's turn. (`outputSilent` says no, too, in a block
    // that stopped the node; either guard alone keeps the renders right in the cases tested.)
    const pointed = new Set((plan.voice.scopes ?? []).flatMap((scope) => scope.points.map((point) => point.buffer)))
    this.crossedNodes = Int32Array.from(this.crossed, (buffer) => (pointed.has(buffer) ? -1 : plan.voice.nodes.findIndex((node) => node.outputs.includes(buffer))))
    const voiceSum = at(plan.voiceSum).channels
    // Each voice-stage sink's channels (or its sum of the lanes') into the voice sum's, sink by sink: per channel the voices' sinks add
    // up in the patch's order.
    this.outputPairs = this.sinkSlots.flatMap((buffer, sink) => channelPairs(this.added(buffer).channels, voiceSum).map(([source, target]) => ({ sink, source, target })))
    // Each `sum` boundary channel by channel into its target, which has the voice output's channels (or more, a spread unison's).
    this.crossPairs = this.sums.flatMap(({ source, target }, boundary) =>
      source < 0 ? [] : channelPairs(this.added(source).channels, at(target).channels).map(([from, to]) => ({ boundary, from, to })),
    )
    this.boundaryBuffers = Int32Array.from(this.crossPairs, ({ boundary }) => this.crossed.indexOf((this.sums[boundary] as InstrumentPlan['boundaries'][number]).source))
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
    const silence = new VoiceSilence(stages, this.crossedNodes)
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
        crossed: this.crossed.indexOf(buffer),
        target: pool.channels(this.summed.buffers[sum] as PlanBuffer, slot),
        sources: stages.map((_, lane) => pool.channels(this.at(buffer), slot * lanes.count + lane)),
      }))) : null,
      silence,
      this.boundaryBuffers,
    )
  }
}

/**
 * A voice's `LaneSum`: each of its sum buffers (`target`, every channel) fed by each lane's channels of the buffer it sums (`sources`, lane
 * by lane), and that buffer's place in the voice's `VoiceSilence` (`crossed`, −1 for none).
 */
const laneSumOf = (lanes: Lanes, sums: ReadonlyArray<{ readonly crossed: number; readonly target: readonly Float32Array[]; readonly sources: ReadonlyArray<readonly Float32Array[]> }>): LaneSum => {
  const targets: Float32Array[] = []
  const sources: Float32Array[] = []
  const gains: number[] = []
  const copies: number[] = []
  for (const sum of sums) {
    const taps = sumTaps(lanes, sum.target, sum.sources)
    targets.push(...taps.targets)
    sources.push(...taps.sources)
    gains.push(...taps.gains)
    copies.push(...taps.lanes.map((lane) => (sum.crossed < 0 ? -1 : sum.crossed * lanes.count + lane)))
  }
  return new LaneSum(lanes, sums.flatMap((sum) => [...sum.target]), targets, sources, Int32Array.from(gains), Int32Array.from(copies))
}

/**
 * The work of joining a voice built after its build's automation was wired (`Automation.joinStage`, its copies' nodes into their
 * targets) and, after the install, of placing it in the instrument (`Instrument.place`: the running voice's state taken over, about ten
 * small arrays), in build units: a unit per `INSTANCES_PER_UNIT` instances, as the automation counts them.
 */
export const joinUnits = (nodes: number, lanes: number): number => Math.max(1, Math.ceil((nodes * lanes + 10 + lanes) / INSTANCES_PER_UNIT))

/**
 * One voice of a build: its lanes' copies of the voice stage, made node by node, then the voice put together from them, then joined.
 * The copies' builds (`StageBuild`) are made when its building begins (`stages`), in the build's counted steps, not where the command
 * is applied: a structural command does only the work that decides the build (the match), and the voices' share of it waits for their
 * turn.
 */
class SlotBuild {
  voice: Voice | null = null
  /** Its copies' nodes are in the automation's targets (the first voice's are wired with the automation), and its slot is `built`. */
  joined = false
  private made_: readonly StageBuild[] | null = null

  constructor(
    readonly slot: number,
    /** Its lanes' copies, made once, at the first step. */
    private readonly makeStages: () => readonly StageBuild[],
    private readonly make: (stages: readonly StageBuild[]) => Voice,
    private readonly voiceUnits: number,
    /** Its copies' units, known before they are made. */
    private readonly stageUnits: number,
  ) {}

  /** Its lanes' copies: made on the first call. */
  get stages(): readonly StageBuild[] {
    return (this.made_ ??= this.makeStages())
  }

  /** Its copies are made: its building has begun. */
  get begun(): boolean {
    return this.made_ !== null
  }

  /** The copies made so far, none before its building begins. */
  get begunStages(): readonly StageBuild[] {
    return this.made_ ?? []
  }

  /** Its copies' units and its assembly's. */
  get units(): number {
    return this.voiceUnits + this.stageUnits
  }

  get made(): boolean {
    return this.voice !== null
  }

  /** The units of its next step: a node of a lane's copy, or the voice put together. */
  get nextUnits(): number {
    const stages = this.stages
    for (let lane = 0; lane < stages.length; lane++) if (!(stages[lane] as StageBuild).done) return (stages[lane] as StageBuild).nextUnits
    return this.voiceUnits
  }

  step(): void {
    const stages = this.stages
    for (let lane = 0; lane < stages.length; lane++) {
      const stage = stages[lane] as StageBuild
      if (stage.done) continue
      stage.step()
      return
    }
    this.voice = this.make(stages)
  }
}

/**
 * An instrument build's voices and the order they are built in (the I4a plan's "Voices in the background", decision 11): the copies of
 * every voice that sounds in the running instrument, or of the first when none does; then, if the first is not one, the voice a note
 * takes after the install (the lowest slot that does not sound and that the installed pool will not hold back as a spare, as
 * `VoicePool` hands out its voices), and one spare, so that the first note after the install takes a free voice and the first steal
 * fades its victim (ADR-0007 rule 4); then the install; then the other spares and the other voices in slot order, after it, into the
 * instrument that runs. Its three parts (`FirstVoicePart`, `VoicesBeforeInstallPart`, `RestVoicesPart`) each take one step of one voice
 * at a time: a node of one of its lanes' copies, its assembly, or its join. What the install needs is asked again until its wait begins
 * (the build's `before`): a voice that starts to sound is built before it, and a note or a steal that takes the free voice or the spare
 * has another built. Once the wait has begun (its duck, its inputs' fades down, the voices and lanes letting go) the running pool hands
 * out only the voices built (`RunningInstrument.restrict`), and nothing a note does holds the install (`freeze`): the dip keeps its
 * length. The order depends only on the notes, so it is the same in every run.
 */
class VoiceSlots {
  /** The slots in the order their building began. */
  readonly order: number[] = []
  /** Per slot, 1 once its voice is made and joined: the voices an instrument made from the build has (`Instrument.place`). */
  readonly built: Uint8Array
  /** The voice built first, over whose lanes the automation is wired. */
  first: SlotBuild | null = null
  /** The voice being built by the part that runs. */
  private current: SlotBuild | null = null
  /** After the install, the slots left, in their order: made when the rest begins. */
  private queue: number[] | null = null
  /** Per slot, 1 for a spare of the installed pool as it would be laid out now (`layout`), filled where it is read. */
  private readonly spareAtInstall: Uint8Array
  /**
   * The install's wait has begun (`freeze`): the voice a note takes and the spare are what was built before it; a note or a steal that
   * takes one of them meanwhile has no other built, so nothing a note does holds the install (ADR-0010 rule 2: a dip lasts 10 ms and at
   * most a block more).
   */
  private frozen = false

  constructor(
    readonly slots: readonly SlotBuild[],
    /** The voice in the slot sounds in the running instrument (false for every slot with none, or a whole replacement). */
    private readonly sounds: (slot: number) => boolean,
    /** The running instrument has a copy of the voice in the slot (a build over it keeps its instances). */
    private readonly runs: (slot: number) => boolean,
    /** Fills, per slot, 1 for one the installed pool will hold back as a spare, as the running pool stands now. */
    private readonly layout: (into: Uint8Array) => void,
    readonly join: (slot: SlotBuild) => void,
    readonly joinUnits: number,
    /** Whether a slot is a spare, once the pool is laid out: the instrument's, after the install. */
    private readonly spares: () => (slot: number) => boolean,
  ) {
    this.built = new Uint8Array(slots.length)
    this.spareAtInstall = new Uint8Array(slots.length)
  }

  /** Every voice's units, and every join but the first voice's. */
  get units(): number {
    let units = 0
    for (const slot of this.slots) units += slot.units
    return units + (this.slots.length - 1) * this.joinUnits
  }

  /**
   * The first voice: the lowest slot that sounds; else the lowest the running instrument has a copy of and the installed pool will not
   * hold back as a spare (by identity the install keeps the running spares, laid out again for another count; a whole replacement's
   * pool has its own in its last slots; a spare first would leave no voice a note could take); else the lowest that will not be a
   * spare; else slot 0.
   */
  firstSlot(): SlotBuild {
    if (this.first !== null) return this.first
    const slots = this.slots
    const held = this.spareAtInstall
    this.layout(held)
    let at = -1
    for (let s = 0; s < slots.length && at < 0; s++) if (this.sounds(s)) at = s
    for (let s = 0; s < slots.length && at < 0; s++) if (this.runs(s) && held[s] === 0) at = s
    for (let s = 0; s < slots.length && at < 0; s++) if (held[s] === 0) at = s
    const first = slots[at < 0 ? 0 : at] as SlotBuild
    this.first = first
    this.order.push(first.slot)
    return first
  }

  /** The install's wait has begun: from here only a voice that sounds is built before it (none can be that is not, `restrict`). */
  freeze(): void {
    this.frozen = true
  }

  /**
   * The next voice the install needs that is not built, null for none: the lowest that sounds; else, until the install's wait begins
   * (`freeze`), the voice a note takes after the install, when it is not built (the lowest slot that does not sound and is not a spare
   * of the installed pool; none when every such slot sounds); else a spare, when the installed pool will have none built (the lowest;
   * none when it will have no spare at all, its voices all sounding: a voice fading then becomes one, built).
   */
  private neededLeft(): SlotBuild | null {
    const slots = this.slots
    for (let s = 0; s < slots.length; s++) if (!(slots[s] as SlotBuild).joined && slots[s] !== this.first && this.sounds(s)) return slots[s] as SlotBuild
    if (this.frozen) return null
    const held = this.spareAtInstall
    this.layout(held)
    for (let s = 0; s < slots.length; s++) {
      if (this.sounds(s) || held[s] === 1) continue
      if (!(slots[s] as SlotBuild).joined) return slots[s] as SlotBuild
      break
    }
    let spare: SlotBuild | null = null
    for (let s = 0; s < slots.length; s++) {
      if (held[s] === 0) continue
      if ((slots[s] as SlotBuild).joined) return null
      spare ??= slots[s] as SlotBuild
    }
    return spare
  }

  /** The voice the part before the install builds: the one under way, else the next it needs; null for none. */
  beforeInstall(): SlotBuild | null {
    if (this.current === null) {
      const next = this.neededLeft()
      if (next !== null) this.begin(next)
    }
    return this.current
  }

  /** The voice the rest builds: the one under way, else the next of the spares, then the others in slot order; null when all are built. */
  rest(): SlotBuild | null {
    if (this.current !== null) return this.current
    if (this.queue === null) {
      const spare = this.spares()
      const left = this.slots.filter((slot) => !slot.joined)
      this.queue = [...left.filter((slot) => spare(slot.slot)), ...left.filter((slot) => !spare(slot.slot))].map((slot) => slot.slot)
    }
    while (this.queue.length > 0) {
      const next = this.slots[this.queue.shift() as number] as SlotBuild
      if (next.joined) continue
      this.begin(next)
      return next
    }
    return null
  }

  private begin(slot: SlotBuild): void {
    this.current = slot
    this.order.push(slot.slot)
  }

  /** The units of a voice's next step: its join once it is made. */
  unitsOf(slot: SlotBuild): number {
    return slot.made ? this.joinUnits : slot.nextUnits
  }

  /** A step of a voice: a node, its assembly, or its join, after which it is built and the next is begun. */
  stepOf(slot: SlotBuild): void {
    if (!slot.made) {
      slot.step()
      return
    }
    this.join(slot)
    this.settle(slot)
  }

  /** The voice is built: made and joined. */
  settle(slot: SlotBuild): void {
    slot.joined = true
    this.built[slot.slot] = 1
    if (this.current === slot) this.current = null
  }
}

/** The first voice (`VoiceSlots.firstSlot`): built before the automation, which is wired over its lanes, so it needs no join. Carries every voice's units. */
class FirstVoicePart implements BuildPart {
  constructor(private readonly slots: VoiceSlots) {}

  get units(): number {
    return this.slots.units
  }

  get done(): boolean {
    return this.slots.first !== null && this.slots.first.joined
  }

  get nextUnits(): number {
    return this.slots.firstSlot().nextUnits
  }

  step(): void {
    const first = this.slots.firstSlot()
    first.step()
    if (first.made) this.slots.settle(first)
  }
}

/**
 * The voices the install needs, before it (`VoiceSlots.beforeInstall`): the other voices that sound in the running instrument, the voice
 * a note takes after the install and a spare. Also what the install waits for when one of them is wanted again.
 */
class VoicesBeforeInstallPart implements BuildPart {
  readonly units = 0

  constructor(private readonly slots: VoiceSlots) {}

  get done(): boolean {
    return this.slots.beforeInstall() === null
  }

  get nextUnits(): number {
    return this.slots.unitsOf(this.slots.beforeInstall() as SlotBuild)
  }

  step(): void {
    this.slots.stepOf(this.slots.beforeInstall() as SlotBuild)
  }
}

/** The voices left after the install: the spares first, then the others in slot order, each placed in the instrument once built. */
class RestVoicesPart implements BuildPart {
  readonly units = 0

  constructor(private readonly slots: VoiceSlots) {}

  get done(): boolean {
    return this.slots.rest() === null
  }

  get nextUnits(): number {
    return this.slots.unitsOf(this.slots.rest() as SlotBuild)
  }

  step(): void {
    this.slots.stepOf(this.slots.rest() as SlotBuild)
  }
}

/**
 * The build of an instrument's plan (ADR-0010 rule 2): its buffer pool, sized for its voices and lanes (`BufferPool`), its lanes, and
 * its parts: the global stage (what the other two read), the shared stage, the first voice's copies of the voice stage (lane by lane,
 * then the voice put together), the automation over those, the other voices that sound now, a voice a note takes and a spare, the mix,
 * the replay and the install; then, after the install, the other voices (`VoiceSlots`, I4a decision 11): `(count + SPARE_VOICES) × lanes` copies
 * in all. A copy's salt is its slot and its lane: they depend only on the order of the notes, so a render is the same every time. Only
 * the count, the lanes and whether they spread decide what is built; the instrument made from the build takes the rest of the voice
 * settings when it is installed (`Instrument.setVoiceSettings`).
 *
 * Built over a running instrument, its plan is matched with the running one's (`matchPlans`, ADR-0010 rules 3 and 4): every copy of a
 * kept node takes the running copy's instances in the same voice slot and lane, and the install moves the rest of the running state
 * over (`Instrument.adopt`). Laid out otherwise (a change of the count, the lanes or the spread, ADR-0010 rule 2), the slots and lanes
 * both have are kept the same way and the others are new: the running voices past the new count let their notes go and the lanes taken
 * away go down before the install (`fadeDown`, I4a decision 12), and the pool is laid out again at it. Over plans whose ids can't be
 * matched (`contradicted`, the fallback) it is a whole replacement.
 */
export class InstrumentBuild extends GraphBuild {
  /** How its voices are put together, and its lanes. */
  readonly recipe: VoiceRecipe
  readonly global: StageBuild
  readonly shared: StageBuild
  /** The automation over every instance, wired by the build's parts. */
  readonly automation: Automation
  private readonly slots: VoiceSlots
  private readonly made: { mix: InstrumentMix | null }
  /** Installed by identity over the running instrument it was built over (`Instrument.adopt`). */
  readonly identity: boolean
  /** Built over a running instrument whose plan's ids and this one's can't be matched: the fallback. */
  readonly contradicted: boolean
  /** Its install ducks the instrument's output (I4a decisions 7 and 9): a node it changes is heard; false with nothing running. */
  readonly ducks: boolean
  /** The `newest` boundaries whose shared readers' bindings follow the newest voice's switched node (`BoundaryHold`). */
  readonly boundaryHolds: readonly BoundaryHold[]
  /** The kept nodes whose sample was set while the build was pending: the running nodes took it (`StageBuild.adopt`). */
  private readonly sampled: Set<string>
  /** The kept nodes' parameters set while the build was pending (`storedKey`): their stored value is not the plan's at the install. */
  private readonly storedSets: Set<string>
  /** The running instrument it was built over; null when none runs. */
  private readonly over: RunningInstrument | null
  /** The instrument made from it (`attach`), which the voices built after the install go into. */
  private attached: Instrument | null = null
  /** Its install's wait began (`fadeDown`): the running pool hands out only the voices built, and what the new layout leaves goes. */
  private waits = false

  constructor(
    readonly plan: InstrumentPlan,
    sampleRate: number,
    voiceSettings: number | InstrumentVoices,
    samples: SampleLookup,
    expression?: Readonly<TrackExpression>,
    /** The instrument that runs, which the build is installed over (ADR-0010 rule 3); null when none runs. */
    running: RunningInstrument | null = null,
  ) {
    const recipe = new VoiceRecipe(plan, new Lanes(voicesOf(voiceSettings).unison, sampleRate))
    const voiceCount = poolVoices(voicesOf(voiceSettings).count)
    const lanes = recipe.lanes.count
    const pool = new BufferPool(plan.graphFrames, plan.voiceFrames, voiceCount, lanes, recipe.summed.laneSumFrames)
    const context = () => stageContext(sampleRate, samples, expression)
    const stagesOf = (of: InstrumentPlan) => [of.global, of.shared, of.voice]
    // The running instrument's copy of a voice's lane, when it has one (a voice it built, with that lane).
    const runningCopy = (slot: number, lane: number): RunningStage | null => {
      const stages = running === null ? undefined : running.copies[slot]
      return stages !== undefined && lane < stages.length ? (stages[lane] as RunningStage) : null
    }
    // Matched with the running instrument as it plays now (`playingNow`): a sample set on it since its plan counts. Every copy of the
    // voice stage is set alike (`Voice.setSample`), so the first one built stands for all.
    const playing = (of: RunningInstrument) => {
      const copy = of.copies.find((stages) => stages.length > 0)?.[0] as RunningStage
      return [playingNow(of.plan.global, of.global), playingNow(of.plan.shared, of.shared), playingNow(of.plan.voice, copy)]
    }
    // A running node switched off by its value, in every copy that has it (the voice stage's every built voice): a change to it is not
    // heard when the new plan keeps it off (no duck).
    const offNow = (of: RunningInstrument) => (stage: number, index: number): boolean => {
      const copies = stage === 0 ? [of.global] : stage === 1 ? [of.shared] : of.copies.flatMap((stages) => stages)
      return copies.length > 0 && copies.every((copy) => switchedOff(copy.nodes[index] as RunningNode))
    }
    // And a running node inside a use switched off by its value, in every copy: a change to it is not heard either.
    const insideOffNow = (of: RunningInstrument) => (stage: number, index: number): boolean => {
      const copies = stage === 0 ? [of.global] : stage === 1 ? [of.shared] : of.copies.flatMap((stages) => stages)
      return copies.length > 0 && copies.every((copy) => insideOff(copy, index))
    }
    const match: PlanMatch | null = running === null ? null : matchPlans(playing(running), stagesOf(plan), offNow(running), insideOffNow(running))
    // Each stage over the running one of the same copy, when the plans match.
    const was = running as RunningInstrument
    const keep = (stage: number, at: RunningStage | null) => (match === null || at === null ? null : { match: match.stages[stage]!, stage: at })
    // Over a running instrument: the signals that go on through the install, against which a kept node's changed inputs are told
    // (`StageBuild`'s fades). Matched, `steadyBuffers` over the stages in the order they run (the global, the voice, the boundaries into
    // the shared); replaced whole, nothing (its notes end).
    const steady =
      match === null
        ? new Set<number>()
        : steadyBuffers([{ plan: plan.global, match: match.stages[0]! }, { plan: plan.voice, match: match.stages[2]! }, { plan: plan.shared, match: match.stages[1]! }], plan.boundaries)
    const over = running === null ? null : { steady, inputOnly: new Set<number>() }
    const global = new StageBuild(plan.global, plan.buffers, pool, context(), stageUnits(plan.global, match?.stages[0]), -1, 0, keep(0, running === null ? null : was.global), over)
    // The voice and shared stages read the global stage's buffers: a binding from a global node with a switch holds while it is off.
    const outer = (buffer: number): RunningSwitch | null => global.switchOf(buffer)
    // A `newest` boundary whose voice output a node with a switch writes: the shared stage's bindings of its target hold by that node in
    // the newest voice (`BoundaryHold`, ADR-0008 rule 5), settled by the instrument before the shared stage runs (`followBoundary`).
    const newest = plan.boundaries.filter((boundary) => boundary.kind === 'newest')
    const boundaryHolds: BoundaryHold[] = []
    const byTarget = new Map<number, BoundaryHold>()
    newest.forEach((boundary, index) => {
      const node = boundary.source < 0 ? -1 : plan.voice.nodes.findIndex((candidate) => candidate.outputs.includes(boundary.source))
      // A use's output (a point of the voice stage): its shared readers hold by the uses whose points it is too (ADR-0008 rule 15),
      // outermost first.
      const points = boundary.source < 0 ? [] : pointsOn(plan.voice, boundary.source)
      if (node < 0 || (plan.voice.nodes[node]?.switch === undefined && points.length === 0)) return
      // A paired output of a node that can be bypassed runs while it is bypassed: its shared readers' bindings follow it then.
      const hold = boundaryHold(
        index,
        node,
        plan.voice.nodes[node]?.switch?.bypass?.pairs.some((pair) => pair.output === boundary.source) === true,
        Int32Array.from(points, ([s]) => s),
        Uint8Array.from(points, ([s, p]) => (plan.voice.scopes?.[s]?.points[p]?.paired === true ? 1 : 0)),
      )
      byTarget.set(boundary.target, hold)
      boundaryHolds.push(hold)
    })
    const sharedOuter = (buffer: number): RunningSwitch | BoundaryHold | null => global.switchOf(buffer) ?? byTarget.get(buffer) ?? null
    const shared = new StageBuild(plan.shared, plan.buffers, pool, context(), stageUnits(plan.shared, match?.stages[1]), -1, 0, keep(1, running === null ? null : was.shared), over, sharedOuter)
    // The silent state of the buffers a shared or a voice node's audio inputs read (ADR-0008 rules 8 and 9, `silence.ts`): a global
    // node's is that node's, in the global stage; a `sum` boundary's target is an entry of the shared stage, scanned before it runs
    // (`Instrument.renderShared`), in the order of the plan's `sum` boundaries (`InstrumentMix.entryChannels`).
    const sumTargets = plan.boundaries.filter((boundary) => boundary.kind === 'sum').map((boundary) => boundary.target)
    shared.upstream = global
    shared.entryOf = placeIn(sumTargets)
    shared.entryCount = sumTargets.length
    // A binding of a global buffer read across a use's boundary holds by that use's part in the global stage (ADR-0008 rule 15).
    const outerScopes = (reader: string, buffer: number) => global.scopeChain(reader, buffer)
    shared.outerScopes = outerScopes
    // A copy over a running one places its kept nodes' views; a copy the running instrument has none of creates every node (its units
    // worked out once, when a copy needs them).
    const keptUnits = stageUnits(plan.voice, match?.stages[2])
    let fresh: Int32Array | null = match === null ? keptUnits : null
    const newUnits = (): Int32Array => (fresh ??= stageUnits(plan.voice))
    const sum = (units: Int32Array): number => units.reduce((total, unit) => total + unit, 0)
    const keptSum = sum(keptUnits)
    let newSum = -1
    const self: { build: InstrumentBuild | null } = { build: null }
    const slotBuilds = Array.from({ length: voiceCount }, (_, slot) => {
      let units = 0
      for (let lane = 0; lane < lanes; lane++) units += match !== null && runningCopy(slot, lane) !== null ? keptSum : newSum < 0 ? (newSum = sum(newUnits())) : newSum
      return new SlotBuild(
        slot,
        () =>
          Array.from({ length: lanes }, (_, lane) => {
            const at = match === null ? null : runningCopy(slot, lane)
            const copy = new StageBuild(plan.voice, plan.buffers, pool, context(), at === null ? newUnits() : keptUnits, slot, lane, keep(2, at), over, outer)
            copy.outerScopes = outerScopes
            copy.upstream = global
            copy.across = shared
            return copy
          }),
        (stages) => recipe.voice(slot, stages.map((stage) => stage.running), pool, sampleRate, expression),
        VOICE_UNITS_PER_LANE * lanes,
        units,
      )
    })
    const slots = new VoiceSlots(
      slotBuilds,
      // Only an install by identity keeps a sounding voice's notes; a whole replacement ends them.
      match === null ? () => false : (slot) => was.sounding(slot),
      // A whole replacement keeps nothing of the running instrument: its pool is new, its spares the last slots.
      match === null ? () => false : (slot) => runningCopy(slot, 0) !== null,
      match === null
        ? (into) => {
            for (let slot = 0; slot < into.length; slot++) into[slot] = slot >= voiceCount - SPARE_VOICES ? 1 : 0
          }
        : (into) => was.spares(into),
      (slot) => (self.build as InstrumentBuild).joinSlot(slot),
      joinUnits(plan.voice.nodes.length, lanes),
      () => (self.build as InstrumentBuild).spareOf(),
    )
    // The automation over the global, the shared and the first voice's lanes, in the order an instrument always wired it; every other
    // voice's copies join it when they are built (`Automation.joinStage`).
    const automation = openAutomation()
    const kept = (stage: number) => (match === null ? null : { previous: was.automation, match: match.stages[stage]! })
    const wiring = new AutomationPart(
      automation,
      [
        { plan: plan.global, copies: 1, running: () => [global.running], keep: kept(0) },
        { plan: plan.shared, copies: 1, running: () => [shared.running], keep: kept(1), whole: true },
        { plan: plan.voice, copies: lanes, running: () => slots.firstSlot().stages.map((stage) => stage.running), keep: kept(2) },
      ],
      plan.buffers,
      pool,
    )
    const made: { mix: InstrumentMix | null } = { mix: null }
    const mix = new CallPart(2, () => {
      wiring.seal()
      made.mix = instrumentMix(plan, pool, recipe)
    })
    const before = new VoicesBeforeInstallPart(slots)
    // A set kept during the build goes where the instrument would put it: its automation, every voice's and the shared stage's samples
    // (no node that plays a sample can be in the global stage: no `usesSample` definition is `global`, held by `stages.test.ts`). A
    // kept node took it on the running instrument, whose instances and state are its own (`Automation` leaves their parameters).
    const sampled = new Set<string>()
    // And the kept nodes' parameters set while it builds: a bound one's stored value set then is newer than the plan's (`StageBuild.adopt`).
    const storedSets = new Set<string>()
    const target = {
      setParamAt: (nodeId: string, paramId: string, values: Float64Array) => {
        if (match?.kept.has(nodeId) === true) storedSets.add(storedKey(nodeId, paramId))
        automation.setParamAt(nodeId, paramId, values)
      },
      setRouteDepthAt: (wireId: string, values: Float64Array) => automation.setRouteDepthAt(wireId, values),
      setSample: (nodeId: string, sampleId: string | null) => {
        if (match?.kept.has(nodeId) === true) {
          sampled.add(nodeId)
          return
        }
        for (const slot of slotBuilds) if (slot.joined) slot.voice?.setSample(nodeId, sampleId)
        setStageSample(shared.running, nodeId, sampleId)
      },
    }
    // The install makes the voice pool over the voices and settles the lanes, or, by identity, moves the running state over: each
    // stage's own (`StageBuild.adopt`, a few fields a copy), and each voice's (`Voice.adopt`: about ten small arrays and its lanes'
    // facts copied), counted as `INSTANCES_PER_UNIT` copies a unit. About 23 units for the flagship at 32 × 4.
    const adopt = match === null ? 0 : Math.ceil((voiceCount * lanes + voiceCount * (10 + lanes)) / INSTANCES_PER_UNIT)
    const install = 1 + Math.ceil(voiceCount / INSTANCES_PER_UNIT) + adopt
    super(pool, [global, shared, new FirstVoicePart(slots), wiring, before, mix], install, target, setUnits(voiceCount * lanes), [new RestVoicesPart(slots)], before)
    self.build = this
    this.sampled = sampled
    this.storedSets = storedSets
    this.identity = match !== null
    this.contradicted = running !== null && match === null
    this.boundaryHolds = boundaryHolds
    this.ducks = running === null ? false : match !== null ? match.ducks : anyHeard(stagesOf(plan)) || anyHeard(stagesOf(running.plan))
    this.recipe = recipe
    this.global = global
    this.shared = shared
    this.automation = automation
    this.slots = slots
    this.made = made
    this.over = running
  }

  /** The slots in the order their voices began to be built (for the tests and the harness). */
  get order(): readonly number[] {
    return this.slots.order
  }

  /** The voices whose copies are made so far: their building has begun (for the tests). */
  get copiesBegun(): number {
    let begun = 0
    for (const slot of this.slots.slots) if (slot.begun) begun++
    return begun
  }

  /** Per slot, 1 once its voice is built (for the tests and the harness). */
  get built(): Uint8Array {
    return this.slots.built
  }

  /** The built copies' stages, voice by voice. */
  private *builtStages(): Generator<StageBuild> {
    for (const slot of this.slots.slots) if (slot.joined) yield* slot.stages
  }

  /**
   * The instrument made from the build, at its install (`Instrument`'s constructor): the voices built after it are placed in it
   * (`joinSlot`). The build is installed.
   */
  attach(instrument: Instrument): void {
    this.attached = instrument
    this.installed = true
    // Made whole, its stages are never settled (`StageBuild.adopt`): what only a settle reads goes now.
    if (!this.identity) {
      this.global.forget()
      this.shared.forget()
      for (const stage of this.builtStages()) stage.forget()
    }
  }

  /** Whether a slot is a spare: the instrument's pool's, once installed; else the last `SPARE_VOICES`, as a new pool's. */
  private spareOf(): (slot: number) => boolean {
    const attached = this.attached
    if (attached !== null) return (slot) => attached.spareSlot(slot)
    const count = this.slots.slots.length - SPARE_VOICES
    return (slot) => slot >= count
  }

  /**
   * A voice built after the automation was wired joins it (`Automation.joinStage`), playing what the first voice plays (`followPlaying`:
   * a sample set since reached only the voices built then); after the install it is placed in the instrument too, as the install placed
   * the others: its stages take what the install moves over (`StageBuild.adopt`), its nodes their running values from the first voice's
   * (the join), and it the running voice's state (`Instrument.place`). Before the install a kept node's values are the running copy's,
   * which plays on: they stay.
   */
  private joinSlot(slot: SlotBuild): void {
    const attached = this.attached
    const stages = slot.stages
    if (attached !== null) {
      for (let lane = 0; lane < stages.length; lane++) {
        const stage = stages[lane] as StageBuild
        // Built after the install, its voice does not sound: its next start from silence settles its nodes (`RunningStage.unsettled`).
        stage.adopt(this.sampled, this.storedSets)
      }
    }
    const first = this.slots.first as SlotBuild
    for (let lane = 0; lane < stages.length; lane++) followPlaying((stages[lane] as StageBuild).running, (first.stages[lane] as StageBuild).running)
    for (let lane = 0; lane < stages.length; lane++) {
      const stage = stages[lane] as StageBuild
      this.automation.joinStage(stage.running, attached === null ? stage.sharesValues : null)
    }
    if (attached !== null) attached.place(slot.slot, slot.voice as Voice, this.over?.voice(slot.slot) ?? null)
  }

  /** Each built stage's own part of an install by identity (`StageBuild.adopt`): the global, the shared and every built copy of the voice stage. */
  adoptStages(): void {
    const sampled = this.sampled
    const storedSets = this.storedSets
    this.global.adopt(sampled, storedSets)
    this.shared.adopt(sampled, storedSets)
    for (const stage of this.builtStages()) stage.adopt(sampled, storedSets)
    // The ordinary dormancy walks, at the adopt (`StageBuild.adoptDormancy`): the global stage's reasons, the shared stage's walk, then
    // each built copy's whose voice sounds, which reads the shared stage's. A voice that does not sound is settled at its next start
    // from silence, before it renders: the install walks nothing for it.
    const global = this.global.running
    const shared = this.shared.running
    this.global.adoptDormancy(null)
    const globalStill = atRest(global)
    this.shared.adoptDormancy(null, globalStill)
    const still = globalStill && atRest(shared)
    const over = this.over
    if (over === null) return
    for (const slot of this.slots.slots) {
      if (!slot.joined || over.voice(slot.slot)?.active !== true) continue
      for (const stage of slot.stages) stage.adoptDormancy(shared, still)
    }
  }

  /**
   * At an install over a running instrument that has played: every built stage's fades around the install (`StageBuild.startFades`).
   * A voice built after it is silent: its fades rest.
   */
  startFades(): void {
    this.global.startFades()
    this.shared.startFades()
    for (const stage of this.builtStages()) stage.startFades()
  }

  /**
   * When the install's wait starts (its gate first says no): the voices built before the install are those it has (`VoiceSlots.freeze`);
   * the running nodes' changed inputs fade down with it (`StageBuild.fadeDown`), in every stage; and, installed by identity, the running
   * pool hands out only the voices built (so none sounds at the install that is not), the running voices past the new count let their
   * notes go, and the lanes taken away go down (`RunningInstrument.retire`).
   */
  fadeDown(): void {
    this.slots.freeze()
    this.global.fadeDown()
    this.shared.fadeDown()
    // A voice whose building has not begun has no copy yet, and nothing of it sounds before the install.
    for (const slot of this.slots.slots) for (const stage of slot.begunStages) stage.fadeDown()
    const over = this.over
    if (over === null || !this.identity || this.waits) return
    this.waits = true
    over.restrict(this.slots.built)
    over.retire(this.slots.slots.length, this.recipe.lanes)
  }

  /** The build is dropped: what it faded down comes back up (`StageBuild.fadeBack`), and the running pool and lanes are its own again. */
  fadeBack(): void {
    this.global.fadeBack()
    this.shared.fadeBack()
    for (const slot of this.slots.slots) for (const stage of slot.begunStages) stage.fadeBack()
    if (!this.waits) return
    this.waits = false
    const over = this.over as RunningInstrument
    over.restrict(null)
    over.restore()
  }

  /**
   * Every running node this build faded down is at 0 (`StageBuild.fadedDown`), in the voices that run: a silent voice's stages do not
   * run, so its fade does not move, and nothing sounds into its state (a note it starts begins with them down, `restartStage`). And what
   * the new layout leaves is silent: the voices past its count and the lanes it takes away (`RunningInstrument.retired`).
   */
  get fadedDown(): boolean {
    if (!this.global.fadedDown || !this.shared.fadedDown) return false
    const over = this.over
    const slots = this.slots.slots
    for (let s = 0; s < slots.length; s++) {
      const stages = (slots[s] as SlotBuild).begunStages
      for (let lane = 0; lane < stages.length; lane++) if (!(stages[lane] as StageBuild).fadedDown && (over === null || over.sounding(s))) return false
    }
    return over === null || !this.waits || over.retired(slots.length)
  }

  /** The voices, once the build is ready: per slot, its voice, or null for one built after the install. */
  voices(): Array<Voice | null> {
    if (this.slots.first === null) throw new Error('an instrument build is read before its voices are made')
    return this.slots.slots.map((slot) => (slot.joined ? slot.voice : null))
  }

  /** The instrument's mix, once the build is ready. */
  get mix(): InstrumentMix {
    const mix = this.made.mix
    if (mix === null) throw new Error('an instrument build is read before its mix is made')
    return mix
  }
}

/**
 * The place of a value in `list`, −1 for none. Made here and not in `InstrumentBuild`'s constructor: a function made there keeps the
 * constructor's whole scope alive, and a dropped build then outlived V8's young collections (docs/dev/gotchas.md).
 */
const placeIn = (list: readonly number[]) => (value: number): number => list.indexOf(value)

/** The build of an instrument's plan for `voiceSettings` (`InstrumentBuild`). */
export const instrumentBuild = (
  plan: InstrumentPlan,
  sampleRate: number,
  voiceSettings: number | InstrumentVoices,
  samples: SampleLookup,
  expression?: Readonly<TrackExpression>,
  running: RunningInstrument | null = null,
): InstrumentBuild => new InstrumentBuild(plan, sampleRate, voiceSettings, samples, expression, running)
