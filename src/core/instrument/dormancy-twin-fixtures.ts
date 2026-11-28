import { ACTIVE_PARAM, type DspNode, MAX_TAIL_SECONDS, type NodeDefinition, type NodeIO, type ParamFrame, type ProcessContext, defaultNodeSetup, requireNodeDefinition } from '../dsp'
import { type UseScope, flattenScopes } from '../patch'
import { SampleBank } from '../sample'
import type { RunningNode, RunningStage } from './executor'
import { FxGraph } from './fx-graph'
import { fxGraphBuild } from './fx-graph-build'
import { Instrument } from './instrument'
import { instrumentBuild } from './instrument-build'
import type { RunningTable } from './param-table'
import { compileGraphPlan, compileInstrumentPlan } from './plan'
import type { DormancyMode } from './plan-dormancy'
import { createNonFiniteCount } from './sanitize'
import { ENTERING, FRESH, LEAVING, OFF, SWITCH_STATE, passing } from './switch'
import { type CellNode, type FlatGraph, type Nested, nest } from './use-differential-fixtures'

/*
 * The twin of I4b step 6 (REPORT-i4b-dormancy section 6, option C; ADR-0008 rules 4 to 8 and 10; the I4b Design's "Dormancy", "When a switch
 * takes effect", "Installs and switches"): an oracle for dormancy that states the rules at the one place they are simple, each node's own
 * boundary, and shares no code with the mechanism under test.
 *
 * For a cell (a patch, its versions an install adopts, a schedule of sets, notes and installs, a block length):
 *
 * * **The walked render**: the engine as it is, compiled with the walks (`dormancy: 'walk'`). Every instance's `process` is counted per
 *   block, and after every block (after an adopt, where one comes) each switch's state is read through what `switch.ts` exports (`passing`,
 *   `SWITCH_STATE` and its states), each use's as its stand-in's, each stage copy's clock, and the values of the nodes that may go forward
 *   dormant (`Snap`).
 * * **The schedule** (`predict`): a walk of this file's own, over the patch's wires and the node definitions' ports (`Structure`, from
 *   `flattenScopes`: never the plan's reader or feeder lists), reads those states block by block and says which node copies are dormant in
 *   each block (`Schedule`). The walked run's counters must agree with it exactly (`compareSchedule`).
 * * **The twin render**: the same cell compiled with `dormancy: 'off'` (nothing skipped by the engine, not even what no sink reads), in
 *   which this file wraps every instance's `process` and `reset` and every parameter table's `run`, `commit` and `blend` (`Twin`). In a
 *   block the schedule says a node copy is dormant, its tables and `process` do not run and its outputs are zeros; at the block it takes its
 *   turn again having been dormant since its last, it is reset where the rule says and its audio inputs come in over one fade.
 * * **The comparison**: the twin's outputs against the walked one's, within 1e-6 in every block (`compareAudio`).
 *
 * The rules the schedule and the twin follow are stated where they are used (`predict`, `Twin`); the readings the documents leave open are
 * listed at `READINGS`.
 */

export const RATE = 48000
const SAMPLES = new SampleBank()

/** The 110 Hz sine at −20 dBFS, coming up over its first 1024 frames on a raised cosine (`module-scopes.test.ts`'s): no step at frame 0. */
const ONSET = 1024
export const sine = (n: number): number => Math.fround(0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET)))

/**
 * The readings this oracle takes where the documents leave a timing or a case open (each in the report too):
 *
 * 1. A node whose own switch fades is never dormant: it runs to its fade's end, woken for it if it was dormant (the plan's walk
 *    condition, which option C keeps: "a node fading by its own switch ... is never taken away"). A use's fade around it does not keep it
 *    awake: that fade is at the use's boundary. The rules do not say more; the alternative (dormant at once, the fade settled) would need
 *    the twin to settle a switch of the engine's.
 * 2. Dormancy is a reason only while the node's own switch and the uses around it would let it run ("dormant: on but idle", ADR-0008's
 *    three words). A node that keeps its input wakes reset and with the wake fade when dormancy was a reason at any block since it last
 *    took its turn, whatever reason went last (its switch, a use, its readers); otherwise its wake is the switch's (rule 6 as it stands,
 *    the same engine code on both sides).
 * 3. The wake fade's gain at the k-th frame from the wake block's frame 0 is (1 − cos(π·(k + 1)/F))/2, F the node's `fadeMs` in frames
 *    (at least 1): the switch's own fade moves its level before it reads the gain, so its first frame is one frame into the fade.
 * 4. A voice that starts from silence (a copy that renders after a block it did not) has a first block, and a first block has no fade
 *    (ADR-0008 rule 1): it runs every part not switched off. A node dormant in the last block the copy rendered (in the schedule, whatever
 *    else held it then: a use's gate, its own switch) is reset there, with no fade: one that keeps its input and has an audio input wired
 *    always, any other by rule 6 as it stands with any absence counted (a tail, or `wake: 'reset'`); nothing carries "was dormant" past the
 *    start, so a later wake of such a node by its use or its switch is that reason's (rule 6 against its stop), with no dormancy wake. A fresh voice's state, but for the phase of a free-running source; the tick a free-running oscillator
 *    makes straight into a reset comb or filter is a stated limit, which the twin does not hide. A voice started twice before it renders
 *    starts once (it is one first block); a stolen voice's part dormant when its fade ended counts as dormant at that copy's next start;
 *    a forward count starts again at the voice's start. (The owner's final rule, 2026-11-28, after a DSP review measured the fade it
 *    briefly had: a reused voice's attack softened against a fresh voice's.)
 * 5. Forward dormancy does not cross the voice→shared boundary: a shared node's feeders in the voices count as feeding (the Design names
 *    only backward across it).
 * 6. A node an install made new is read as in a first block: it runs in the install's first block and counts as a reader there.
 * 7. An install's fade of the inputs of a node that does not take its turn comes to rest (as for an off node, `settleOffFade`'s rule).
 * 8. A use's bypass (its pairs passed while it is off) is not generated: whether its pass reads its input's outer sources while nothing
 *    reads its output is not stated.
 * 9. A binding (a table's or a switch's) whose source can go forward dormant is not generated: rule 5's hold and blend back are the
 *    switch's (step 2), and the twin, at the node's boundary, does not model a reader's binding.
 */
export const READINGS = 9

// ---------------------------------------------------------------------------------------------------------------------------------
// What a node type declares

/** What the walk and the twin read of a node type: its definition's ports and declarations, nothing of the plan. */
export interface Facts {
  readonly def: NodeDefinition
  readonly hasSwitch: boolean
  /** Its input ports of kind audio that carry audio (not a parameter socket): the ones forward dormancy and the wake fade read. */
  readonly audioIns: ReadonlySet<string>
  /** Each input port's index in `NodeIO.inputs`, by id. */
  readonly inputIndex: ReadonlyMap<string, number>
  /** Its outputs that carry a value, not audio. */
  readonly valueOuts: ReadonlySet<string>
  /** It keeps its input in its state: it declares a tail or a gap (ADR-0008 rule 4). */
  readonly keepsInput: boolean
  readonly pairs: ReadonlyArray<{ readonly input: string; readonly output: string }>
  /** One fade of its switch, in frames. */
  readonly fadeFrames: number
}

const factsCache = new Map<string, Facts>()

export const factsOf = (type: string): Facts => {
  let facts = factsCache.get(type)
  if (facts === undefined) {
    const def = requireNodeDefinition(type)
    facts = {
      def,
      hasSwitch: def.params.some((param) => param.id === ACTIVE_PARAM),
      audioIns: new Set(def.inputs.filter((port) => port.param === undefined && port.kind === 'audio' && port.carries === 'audio').map((port) => port.id)),
      inputIndex: new Map(def.inputs.map((port, k) => [port.id, k])),
      valueOuts: new Set(def.outputs.filter((port) => port.carries !== 'audio').map((port) => port.id)),
      keepsInput: def.tailSeconds !== undefined || def.gapSeconds !== undefined,
      pairs: def.bypass ?? [],
      fadeFrames: Math.max(1, Math.round(((def.fadeMs ?? 5) * RATE) / 1000)),
    }
    factsCache.set(type, facts)
  }
  return facts
}

/** The tail its values declare, in frames (ceil), the longest over its instances' channels; Infinity at the cap; 0 with none declared. */
export const tailFramesOf = (type: string, values: Float64Array, channels: number): number => {
  const def = factsOf(type).def
  if (def.tailSeconds === undefined) return 0
  let longest = 0
  for (let c = 0; c < Math.max(1, channels); c++) {
    const seconds = def.tailSeconds({ ...defaultNodeSetup(def, RATE), channel: c }, values)
    if (!(seconds < MAX_TAIL_SECONDS)) return Number.POSITIVE_INFINITY
    longest = Math.max(longest, seconds * RATE)
  }
  return Math.ceil(longest)
}

/** The wake fade's gain at frame `k` from its start (reading 3): one frame into the fade at its first frame. */
export const wakeGain = (k: number, total: number, before = false): number => {
  const level = before ? k : k + 1
  if (level <= 0) return 0
  if (level >= total) return 1
  return 0.5 - 0.5 * Math.cos(Math.PI * (level / total))
}

// ---------------------------------------------------------------------------------------------------------------------------------
// A patch as the walk reads it

export type WireKind = 'input' | 'binding' | 'route' | 'switch' | 'socket'

export interface Wire {
  readonly from: string
  readonly fromPort: string
  /** The reader: a node, or a use (`socket`). */
  readonly to: string
  readonly toPort: string
  readonly kind: WireKind
}

export type StageKind = 'fx' | 'global' | 'voice' | 'shared'

/** One version of a cell's patch: its flat nodes and wires, its uses, which stage each node is in, and what no sink hears. */
export interface Structure {
  readonly ids: readonly string[]
  readonly type: ReadonlyMap<string, string>
  readonly stage: ReadonlyMap<string, StageKind>
  readonly whenBypass: ReadonlySet<string>
  /** The wires out of each node (its readers). */
  readonly readers: ReadonlyMap<string, readonly Wire[]>
  /** The wires into each node's audio inputs (its feeders, for forward dormancy). */
  readonly feeders: ReadonlyMap<string, readonly Wire[]>
  /** The uses around each node, and around each use (strictly), by flat id. */
  readonly around: ReadonlyMap<string, readonly string[]>
  readonly uses: readonly UseScope[]
  readonly heard: ReadonlySet<string>
  /** The static half of rule 8: a switch, neither a generator nor `sideEffects`, a wired audio input, no value output with a reader. */
  readonly forwardStatic: ReadonlySet<string>
}

/** The uses whose id is a prefix of `id` (`u/` of `u/x`), outermost first. */
const usesAround = (id: string, uses: readonly UseScope[]): string[] => uses.filter((use) => id.startsWith(`${use.id}/`)).map((use) => use.id).sort((a, b) => a.length - b.length)

/** The walk's reading of a project form: wires by kind from the flat patch and the scopes' sockets; `stageOf` from the compiled plan's node ids. */
export const structureOf = (nested: Nested, stageOf: ReadonlyMap<string, StageKind>): Structure => {
  const scoped = flattenScopes(nested.patch, nested.modules)
  const patch = scoped.patch
  const ids = patch.nodes.map((node) => node.id)
  const type = new Map(patch.nodes.map((node) => [node.id, node.type]))
  const whenBypass = new Set(patch.nodes.filter((node) => node.whenInactive === 'bypass' && factsOf(node.type).pairs.length > 0).map((node) => node.id))
  const wires: Wire[] = patch.connections.map((c) => {
    const param = c.to.port.startsWith('param:')
    const kind: WireKind = !param ? 'input' : c.to.port === `param:${ACTIVE_PARAM}` ? 'switch' : c.role === 'route' ? 'route' : 'binding'
    return { from: c.from.node, fromPort: c.from.port, to: c.to.node, toPort: c.to.port, kind }
  })
  for (const use of scoped.scopes) for (const c of use.sockets) wires.push({ from: c.from.node, fromPort: c.from.port, to: use.id, toPort: c.to.port, kind: 'socket' })
  const readers = new Map<string, Wire[]>(ids.map((id) => [id, []]))
  const feeders = new Map<string, Wire[]>(ids.map((id) => [id, []]))
  for (const wire of wires) {
    readers.get(wire.from)?.push(wire)
    const to = type.get(wire.to)
    if (wire.kind === 'input' && to !== undefined && factsOf(to).audioIns.has(wire.toPort)) feeders.get(wire.to)?.push(wire)
  }
  const around = new Map<string, string[]>()
  for (const id of ids) around.set(id, usesAround(id, scoped.scopes))
  for (const use of scoped.scopes) around.set(use.id, usesAround(use.id, scoped.scopes))
  // Heard (rule 7's static half): a path to a sink, a `sideEffects` node or the switch of a heard part (a use is heard where a member is).
  const heard = new Set(ids.filter((id) => factsOf(type.get(id) as string).def.sink === true || factsOf(type.get(id) as string).def.sideEffects === true))
  const useHeard = (use: string): boolean => ids.some((id) => id.startsWith(`${use}/`) && heard.has(id))
  for (let changed = true; changed; ) {
    changed = false
    for (const wire of wires) {
      if (heard.has(wire.from)) continue
      if (wire.kind === 'socket' ? useHeard(wire.to) : heard.has(wire.to)) {
        heard.add(wire.from)
        changed = true
      }
    }
  }
  const forwardStatic = new Set(
    ids.filter((id) => {
      const facts = factsOf(type.get(id) as string)
      if (!facts.hasSwitch || facts.def.generator === true || facts.def.sideEffects === true) return false
      if ((feeders.get(id) as Wire[]).length === 0) return false
      return !(readers.get(id) as Wire[]).some((wire) => facts.valueOuts.has(wire.fromPort))
    }),
  )
  return { ids, type, stage: stageOf, whenBypass, readers, feeders, around, uses: scoped.scopes, heard, forwardStatic }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Cells

export type TwinEvent =
  | { readonly block: number; readonly kind: 'set'; readonly node: string; readonly param: string; readonly value: number }
  /**
   * Version `version` adopted before `block` (an insert graph's changed inputs ducked over block − 1, as the engine does); with
   * `afterEvents` (an instrument), adopted after the block's own events, before it renders: between a note-on and its voice's first render.
   */
  | { readonly block: number; readonly kind: 'install'; readonly version: number; readonly afterEvents?: boolean }
  | { readonly block: number; readonly kind: 'noteOn'; readonly pitch: number; readonly velocity: number }
  | { readonly block: number; readonly kind: 'noteOff'; readonly pitch: number }

export interface TwinCell {
  readonly family: string
  readonly name: string
  readonly graph: 'fx' | 'instrument'
  /** The project forms an install adopts; the first is the cell's start. */
  readonly versions: readonly Nested[]
  readonly frames: number
  readonly blocks: number
  readonly events: readonly TwinEvent[]
  readonly voices?: { readonly count: number; readonly lanes: number; readonly mode?: 'poly' | 'mono' }
  /** What the cell is made to reach (its kinds, for the coverage count). */
  readonly kinds: readonly string[]
  /**
   * The cell whose render this one must equal, every channel, from block `sameFrom` (0 when absent): a voice started twice as once, an
   * install over an idle voice as none, a stolen never-rendered voice or a voice's start from silence as a new instrument's note.
   */
  readonly sameAs?: string
  readonly sameFrom?: number
}

export const flatGraph = (nodes: readonly CellNode[], wires: readonly string[], uses: FlatGraph['uses'] = {}): Nested => nest({ nodes, wires, uses })

// ---------------------------------------------------------------------------------------------------------------------------------
// Hosts: one cell's render, its stage copies by key

export interface Copy {
  readonly key: string
  readonly kind: StageKind
  readonly stage: RunningStage
}

interface Host {
  copies(): readonly Copy[]
  run(frames: number, at: number): readonly Float32Array[]
  set(node: string, param: string, value: number): void
  noteOn(pitch: number, velocity: number): void
  noteOff(pitch: number): void
  installDown(version: number): void
  installAdopt(): void
  stageKinds(version: number): ReadonlyMap<string, StageKind>
}

const fxPlanOf = (nested: Nested, mode: DormancyMode) => {
  const scoped = flattenScopes(nested.patch, nested.modules)
  return compileGraphPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes, dormancy: mode }, 1, 2)
}

const instrumentPlanOf = (nested: Nested, mode: DormancyMode) => {
  const scoped = flattenScopes(nested.patch, nested.modules)
  return compileInstrumentPlan(scoped.patch, { sampleRate: RATE, scopes: scoped.scopes, dormancy: mode })
}

class FxHost implements Host {
  private graph: FxGraph
  private build: ReturnType<typeof fxGraphBuild> | null = null
  private pending: ReturnType<typeof fxPlanOf> | null = null
  private readonly input = new Float32Array(128)

  constructor(
    private readonly cell: TwinCell,
    private readonly mode: DormancyMode,
  ) {
    this.graph = new FxGraph(fxPlanOf(cell.versions[0] as Nested, mode), RATE, SAMPLES, 120, createNonFiniteCount())
  }

  copies(): readonly Copy[] {
    return [{ key: 'fx', kind: 'fx', stage: this.graph.running().stage }]
  }

  run(frames: number, at: number): readonly Float32Array[] {
    for (let i = 0; i < frames; i++) this.input[i] = sine(at + i)
    return this.graph.process([this.input.subarray(0, frames)], frames)
  }

  set(node: string, param: string, value: number): void {
    this.graph.setParam(node, param, value)
  }

  noteOn(): void {
    throw new Error('no notes in an insert graph')
  }

  noteOff(): void {
    throw new Error('no notes in an insert graph')
  }

  installDown(version: number): void {
    this.pending = fxPlanOf(this.cell.versions[version] as Nested, this.mode)
    this.build = fxGraphBuild(this.pending, RATE, SAMPLES, this.graph.running()).complete()
    this.build.stage.fadeDown()
  }

  installAdopt(): void {
    const build = this.build as NonNullable<typeof this.build>
    const next = new FxGraph(this.pending as NonNullable<typeof this.pending>, RATE, SAMPLES, 120, createNonFiniteCount(), build)
    next.adopt(this.graph, build)
    build.stage.startFades()
    this.graph = next
    this.build = null
  }

  stageKinds(version: number): ReadonlyMap<string, StageKind> {
    const plan = fxPlanOf(this.cell.versions[version] as Nested, 'off')
    return new Map(plan.stage.nodes.map((node) => [node.id, 'fx' as const]))
  }
}

class InstrumentHost implements Host {
  private instrument: Instrument
  private readonly nonFinite = createNonFiniteCount()
  private readonly voices: number | { count: number; unison: { lanes: number; detune: number; spread: number; blend: number } }
  private next: number | null = null

  constructor(
    private readonly cell: TwinCell,
    private readonly mode: DormancyMode,
  ) {
    const v = cell.voices ?? { count: 2, lanes: 1 }
    this.voices = v.lanes > 1 ? { count: v.count, unison: { lanes: v.lanes, detune: 12, spread: 0, blend: 1 } } : v.count
    this.instrument = this.make(instrumentPlanOf(cell.versions[0] as Nested, mode))
  }

  private make(plan: ReturnType<typeof instrumentPlanOf>, build?: ReturnType<ReturnType<typeof instrumentBuild>['finish']>): Instrument {
    const made = new Instrument(plan, RATE, this.voices, SAMPLES, 120, undefined, this.nonFinite, undefined, build)
    if (this.cell.voices?.mode === 'mono') made.setVoiceSettings({ mode: 'mono', priority: 'last', glide: { mode: 'off', time: 0.1, unit: 'seconds' } })
    return made
  }

  copies(): readonly Copy[] {
    const running = this.instrument.running()
    return [
      { key: 'global', kind: 'global', stage: running.global },
      { key: 'shared', kind: 'shared', stage: running.shared },
      ...running.copies.flatMap((stages, slot) => stages.map((stage, lane) => ({ key: `v${slot}/${lane}`, kind: 'voice' as const, stage }))),
    ]
  }

  run(frames: number): readonly Float32Array[] {
    return this.instrument.render(frames)
  }

  set(node: string, param: string, value: number): void {
    this.instrument.setParam(node, param, value)
  }

  noteOn(pitch: number, velocity: number): void {
    this.instrument.noteOn(pitch, velocity)
  }

  noteOff(pitch: number): void {
    this.instrument.noteOff(pitch)
  }

  installDown(version: number): void {
    this.next = version
  }

  installAdopt(): void {
    const plan = instrumentPlanOf(this.cell.versions[this.next as number] as Nested, this.mode)
    const build = instrumentBuild(plan, RATE, this.voices, SAMPLES, undefined, this.instrument.running()).finish()
    const made = this.make(plan, build)
    made.adopt(this.instrument, build)
    this.instrument = made
  }

  stageKinds(version: number): ReadonlyMap<string, StageKind> {
    const plan = instrumentPlanOf(this.cell.versions[version] as Nested, 'off')
    const kinds = new Map<string, StageKind>()
    for (const node of plan.global.nodes) kinds.set(node.id, 'global')
    for (const node of plan.voice.nodes) kinds.set(node.id, 'voice')
    for (const node of plan.shared.nodes) kinds.set(node.id, 'shared')
    return kinds
  }
}

const hostOf = (cell: TwinCell, mode: DormancyMode): Host => (cell.graph === 'fx' ? new FxHost(cell, mode) : new InstrumentHost(cell, mode))

/** The version in force in each block (an install adopted before its block). */
const versionsByBlock = (cell: TwinCell): number[] => {
  const by: number[] = []
  let version = 0
  for (let b = 0; b < cell.blocks; b++) {
    for (const event of cell.events) if (event.kind === 'install' && event.block === b) version = event.version
    by.push(version)
  }
  return by
}

// ---------------------------------------------------------------------------------------------------------------------------------
// What a render shows after each block

/** A switch's state as the next block takes it: its state (`RUNNING` to `OFF`), to be read as in a first block, passing its pairs. */
export interface SwitchSeen {
  readonly state: number
  readonly fresh: boolean
  readonly pass: boolean
}

/**
 * A stage copy at a block: its states as the block takes them (read after the block before, an adopt before it and the block's own events:
 * a note-on that starts a voice from silence marks its switches for a first read), what the walk reads; and what the block did.
 */
export interface CopySnap {
  /** The copy rendered the block (its clock moved). */
  readonly rendered: boolean
  /** Per node, `process` was called in the block. */
  readonly called: ReadonlyMap<string, boolean>
  readonly switches: ReadonlyMap<string, SwitchSeen>
  readonly uses: ReadonlyMap<string, SwitchSeen>
  /** The forward candidates' values (for their tail), as they hold them now. */
  readonly values: ReadonlyMap<string, Float64Array>
  readonly channels: ReadonlyMap<string, number>
  /** The copy's clock at the block's first frame. */
  readonly clock: number
  /** Nodes the adopt before the block made new (their instances are not the running ones), by `key|id`. */
  readonly made: ReadonlySet<string>
}

const seen = (node: RunningNode): SwitchSeen | null => {
  const sw = node.switch
  if (sw === null) return null
  const raw = sw.state[SWITCH_STATE] as number
  return { state: raw % FRESH, fresh: raw >= FRESH, pass: passing(sw) }
}

/** Counts `process` calls per instance for a copy's nodes (a wrapper, not a spy: no record kept). */
const counters = new WeakMap<DspNode, { count: number }>()
const countOf = (run: DspNode): { count: number } => {
  let counter = counters.get(run)
  if (counter === undefined) {
    const made = { count: 0 }
    const original = run.process
    run.process = function (this: DspNode, ...args: Parameters<DspNode['process']>) {
      made.count++
      return original.apply(this, args)
    }
    counters.set(run, made)
    counter = made
  }
  return counter
}

const calls = (node: RunningNode): number => node.runs.reduce((sum, run) => sum + countOf(run).count, 0)

/** What a copy did in the block just run: whether it rendered, and which nodes `process` was called for (read before any adopt). */
const ranOf = (copy: Copy, before: ReadonlyMap<string, number>, clockBefore: number): { readonly rendered: boolean; readonly called: ReadonlyMap<string, boolean> } => ({
  rendered: (copy.stage.clock[0] as number) !== clockBefore,
  called: new Map(copy.stage.nodes.map((node) => [node.id, calls(node) > (before.get(node.id) ?? 0)])),
})

const snapOf = (copy: Copy, ran: ReturnType<typeof ranOf> | undefined, structure: Structure, made: ReadonlySet<string>): CopySnap => {
  const stage = copy.stage
  const switches = new Map<string, SwitchSeen>()
  const values = new Map<string, Float64Array>()
  const channels = new Map<string, number>()
  for (const node of stage.nodes) {
    const s = seen(node)
    if (s !== null) switches.set(node.id, s)
    if (structure.forwardStatic.has(node.id) || factsOf(structure.type.get(node.id) ?? 'gain').keepsInput) {
      values.set(node.id, Float64Array.from(node.values))
      channels.set(node.id, node.runs.length)
    }
  }
  const uses = new Map<string, SwitchSeen>()
  const scopes = stage.scopes
  if (scopes !== null) {
    scopes.nodes.forEach((node) => {
      const s = seen(node)
      if (s !== null) uses.set(node.id, s)
    })
  }
  const clock = stage.clock[0] as number
  return { rendered: ran?.rendered ?? false, called: ran?.called ?? new Map(), switches, uses, values, channels, clock, made }
}

const countsOf = (copy: Copy): Map<string, number> => new Map(copy.stage.nodes.map((node) => [node.id, calls(node)]))

/** A render and what it showed: its output (every channel, end to end), and per block (and one before the first) each copy's snap. */
export interface Rendered {
  readonly out: Float32Array[]
  /** `snaps[b]`: each copy at block `b`. */
  readonly snaps: ReadonlyArray<ReadonlyMap<string, CopySnap>>
  readonly structures: readonly Structure[]
  readonly versions: readonly number[]
}

interface Watcher {
  /** Before block `b` runs on `copies` (after its events). */
  before?(b: number, copies: readonly Copy[]): void
  /** After block `b` ran on `copies` (before an adopt that follows it). */
  after?(b: number, copies: readonly Copy[]): void
}

const render = (cell: TwinCell, mode: DormancyMode, watcher?: Watcher): Rendered => {
  const host = hostOf(cell, mode)
  const structures = cell.versions.map((nested, v) => structureOf(nested, host.stageKinds(v)))
  const versions = versionsByBlock(cell)
  const total = cell.blocks * cell.frames
  const out: Float32Array[] = []
  const snaps: Array<Map<string, CopySnap>> = []
  const counts = (): Map<string, Map<string, number>> => new Map(host.copies().map((copy) => [copy.key, countsOf(copy)]))
  const clocksNow = (): Map<string, number> => new Map(host.copies().map((copy) => [copy.key, copy.stage.clock[0] as number]))
  let made: Set<string> = new Set()
  for (let b = 0; b < cell.blocks; b++) {
    const at = b * cell.frames
    for (const event of cell.events) {
      if (event.block !== b) continue
      if (event.kind === 'set') host.set(event.node, event.param, event.value)
      if (event.kind === 'noteOn') host.noteOn(event.pitch, event.velocity)
      if (event.kind === 'noteOff') host.noteOff(event.pitch)
    }
    // An install adopted before block b + 1 ducks over this block; one adopted after this block's events, before it renders, lands now.
    for (const event of cell.events) if (event.kind === 'install' && event.afterEvents !== true && event.block === b + 1) host.installDown(event.version)
    for (const event of cell.events) {
      if (event.kind !== 'install' || event.afterEvents !== true || event.block !== b) continue
      const old = new Map(host.copies().map((copy) => [copy.key, new Map(copy.stage.nodes.map((node) => [node.id, node.runs[0]]))]))
      host.installDown(event.version)
      host.installAdopt()
      made = new Set()
      for (const copy of host.copies()) {
        const was = old.get(copy.key)
        for (const node of copy.stage.nodes) if (was?.get(node.id) !== node.runs[0]) made.add(`${copy.key}|${node.id}`)
      }
    }
    const copies = host.copies()
    watcher?.before?.(b, copies)
    const structure = structures[versions[b] as number] as Structure
    const states = copies.map((copy) => [copy, snapOf(copy, undefined, structure, made)] as const)
    const before = counts()
    const clocks = clocksNow()
    const channels = host.run(cell.frames, at)
    channels.forEach((channel, c) => {
      if (out[c] === undefined) out[c] = new Float32Array(total)
      ;(out[c] as Float32Array).set(channel.subarray(0, cell.frames), at)
    })
    snaps.push(new Map(states.map(([copy, state]) => [copy.key, { ...state, ...ranOf(copy, before.get(copy.key) ?? new Map(), clocks.get(copy.key) ?? Number.NaN) }])))
    watcher?.after?.(b, copies)
    made = new Set()
    if (cell.events.some((event) => event.kind === 'install' && event.afterEvents !== true && event.block === b + 1)) {
      const old = new Map(host.copies().map((copy) => [copy.key, new Map(copy.stage.nodes.map((node) => [node.id, node.runs[0]]))]))
      host.installAdopt()
      made = new Set()
      for (const copy of host.copies()) {
        const was = old.get(copy.key)
        for (const node of copy.stage.nodes) if (was?.get(node.id) !== node.runs[0]) made.add(`${copy.key}|${node.id}`)
      }
    }
  }
  return { out, snaps, structures, versions }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The schedule (the walk of this file)

/** Per block, per copy key, the node copies dormant in it (static and walked), and which of them a walk took away (not unheard). */
export interface Schedule {
  readonly dormant: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
  /** Per block, per copy key, the forward-dormant ones (diagnostics and coverage). */
  readonly forward: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
}

interface ForwardCount {
  /** The copy clock at the end of the last block a feeder fed in. */
  fedEnd: number
  /** The values after that block (the tail is worked out from them). */
  values: Float64Array | undefined
  channels: number
  /** The tail at `fedEnd`, in frames, once worked out. */
  tail: number | undefined
}

/**
 * The walk (ADR-0008 rules 7, 8 and 10; the Design's "Dormancy"; the brief's sentences on timing), for every block from the states the
 * walked render showed after the block before:
 *
 * * Static: a node no sink, `sideEffects` node or switch of a heard part reads (`Structure.heard`) is dormant in every block and stage.
 * * A node takes its turn by its switch (no switch, or running or fading either way) and its uses (none around it off); it passes when it
 *   is off, bypassed and passing; a switch or a use to be read as in a first block counts as running (reading 6).
 * * Backward: dormant when no wire out of it is read. A wire into an input, a sum, a binding or a route is read while its reader is heard,
 *   not dormant and takes its turn, or passes and the wire is into a pair's input; a switch's binding while the uses around the switched
 *   node run (not off), and a use's socket while the uses around the use do, whatever the switched part's own state. A voice node read by a
 *   shared node is read in every copy while the shared node reads.
 * * Forward: a node of `Structure.forwardStatic` is dormant when none of its audio inputs' feeders feeds (dormant, or neither taking its
 *   turn nor passing a fed pair; reading 5 across stages) and the time since the end of the last block one fed is at least its tail, from
 *   its values after that block, under the cap.
 * * Never dormant: a sink or a `sideEffects` node, a node to be read as in a first block (or inside a use to be read so) or made new by
 *   the install before the block, a node whose own switch fades (reading 1).
 * * The walk starts from nothing taken away and takes away until nothing changes; the shared stage before its voices.
 * * A copy's first block (one it renders after a block it did not: a voice from silence, the render's first) has only the static nodes
 *   dormant; the walk at its end applies from the second. An install's first block is not one for the nodes it keeps: the walk runs there
 *   from their states (reading 6 for the new ones).
 * * The global stage has only the static ones.
 */
export const predict = (cell: TwinCell, walked: Rendered): Schedule => {
  const dormant: Array<Map<string, Set<string>>> = []
  const forwardOut: Array<Map<string, Set<string>>> = []
  const counts = new Map<string, ForwardCount>()
  for (let b = 0; b < cell.blocks; b++) {
    const structure = walked.structures[walked.versions[b] as number] as Structure
    const snaps = walked.snaps[b] as ReadonlyMap<string, CopySnap>
    const next = walked.snaps[b + 1]
    const blockDormant = new Map<string, Set<string>>()
    const blockForward = new Map<string, Set<string>>()
    const keys = [...snaps.keys()].sort((a, c) => order(a) - order(c))
    for (const key of keys) {
      const snap = snaps.get(key) as CopySnap
      const kind: StageKind = key === 'fx' ? 'fx' : key === 'global' ? 'global' : key === 'shared' ? 'shared' : 'voice'
      const ids = structure.ids.filter((id) => (structure.stage.get(id) ?? 'fx') === kind)
      const D = new Set(ids.filter((id) => !structure.heard.has(id)))
      const F = new Set<string>()
      blockDormant.set(key, D)
      blockForward.set(key, F)
      if (kind === 'global') continue
      // The copy's first block: it renders now and did not in the block before (a voice from silence: slots are stable, a steal starts its
      // note in an idle spare), or the render's first block. A switch at rest is not marked for a first read at a voice's restart
      // (`freshSwitches`), so the marks cannot tell.
      const first = snap.rendered && (b === 0 || walked.snaps[b - 1]?.get(key)?.rendered !== true)
      const countOfNode = (id: string): ForwardCount => {
        const k = `${key}|${id}`
        let count = counts.get(k)
        if (count === undefined) {
          count = { fedEnd: snap.clock, values: undefined, channels: 1, tail: undefined }
          counts.set(k, count)
        }
        return count
      }
      // A copy's first block, or a node an install made new: its count starts there (a node never fed waits its tail from its start).
      for (const id of ids) if (first || snap.made.has(`${key}|${id}`)) counts.delete(`${key}|${id}`)
      for (const id of ids) countOfNode(id)
      if (!first) {
        const view = viewOf(structure, snap, key, blockDormant, snaps)
        for (let changed = true; changed; ) {
          changed = false
          for (const id of ids) {
            if (D.has(id) || !view.mayBeDormant(id)) continue
            let away = view.unread(id)
            if (!away && structure.forwardStatic.has(id) && view.unfed(id)) {
              const count = countOfNode(id)
              if (count.tail === undefined) {
                const values = count.values ?? snap.values.get(id)
                count.tail = values === undefined ? 0 : tailFramesOf(structure.type.get(id) as string, values, count.channels)
              }
              if (snap.clock - count.fedEnd >= count.tail) {
                away = true
                F.add(id)
              }
            }
            if (away) {
              D.add(id)
              changed = true
            }
          }
        }
      }
      // After the block: which forward candidates were fed in it (its feeders' last running frame), and their values then.
      if (snap.rendered) {
        const view = viewOf(structure, snap, key, blockDormant, snaps)
        const later = next?.get(key) ?? snap
        for (const id of ids) {
          if (!structure.forwardStatic.has(id)) continue
          if (!view.unfed(id)) {
            const count = countOfNode(id)
            count.fedEnd = snap.clock + cell.frames
            count.values = later.values.get(id) ?? snap.values.get(id)
            count.channels = later.channels.get(id) ?? snap.channels.get(id) ?? 1
            count.tail = undefined
          }
        }
      }
    }
    dormant.push(blockDormant)
    forwardOut.push(blockForward)
  }
  return { dormant, forward: forwardOut }
}

const order = (key: string): number => (key === 'global' ? 0 : key === 'shared' ? 1 : key === 'fx' ? 1 : 2)

/** The walk's questions about one copy in one block, from the states before it. */
const viewOf = (structure: Structure, snap: CopySnap, key: string, dormant: ReadonlyMap<string, ReadonlySet<string>>, snaps: ReadonlyMap<string, CopySnap>) => {
  const kindOfKey = (k: string): StageKind => (k === 'fx' ? 'fx' : k === 'global' ? 'global' : k === 'shared' ? 'shared' : 'voice')
  const ownKind = kindOfKey(key)
  const copyOf = (id: string): string => {
    const kind = structure.stage.get(id) ?? 'fx'
    return kind === ownKind ? key : kind
  }
  const snapFor = (id: string): CopySnap | undefined => (copyOf(id) === key ? snap : snaps.get(copyOf(id)))
  const useOff = (s: CopySnap, use: string): boolean => {
    const u = s.uses.get(use)
    return u !== undefined && !u.fresh && u.state === OFF
  }
  const gated = (id: string): boolean => {
    const s = snapFor(id)
    return s !== undefined && (structure.around.get(id) ?? []).some((use) => useOff(s, use))
  }
  /** Takes its turn by its switch and its uses (heard or not). */
  const turns = (id: string): boolean => {
    const s = snapFor(id)
    if (s === undefined || gated(id)) return false
    const sw = s.switches.get(id)
    return sw === undefined || sw.fresh || sw.state !== OFF
  }
  const passes = (id: string): boolean => {
    const s = snapFor(id)
    if (s === undefined || gated(id)) return false
    const sw = s.switches.get(id)
    return sw !== undefined && !sw.fresh && sw.state === OFF && sw.pass
  }
  const isDormant = (id: string): boolean => dormant.get(copyOf(id))?.has(id) === true
  const pairInputs = (id: string): Set<string> => new Set(factsOf(structure.type.get(id) as string).pairs.map((pair) => pair.input))
  const pairOutputs = (id: string): Set<string> => new Set(factsOf(structure.type.get(id) as string).pairs.map((pair) => pair.output))
  const reads = (wire: Wire): boolean => {
    if (wire.kind === 'switch') return structure.heard.has(wire.to) && !gated(wire.to)
    if (wire.kind === 'socket') {
      const s = snapFor(wire.from)
      const heardUse = structure.ids.some((id) => id.startsWith(`${wire.to}/`) && structure.heard.has(id))
      return heardUse && s !== undefined && !(structure.around.get(wire.to) ?? []).some((use) => useOff(s, use))
    }
    const r = wire.to
    if (!structure.heard.has(r) || isDormant(r)) return false
    if (turns(r)) return true
    return passes(r) && wire.kind === 'input' && pairInputs(r).has(wire.toPort)
  }
  const feeds = (wire: Wire): boolean => {
    const f = wire.from
    if ((structure.stage.get(f) ?? 'fx') !== (structure.stage.get(wire.to) ?? 'fx')) return true
    if (isDormant(f)) return false
    if (turns(f)) return true
    if (!passes(f) || !pairOutputs(f).has(wire.fromPort)) return false
    const inputs = pairInputs(f)
    return (structure.feeders.get(f) ?? []).some((into) => inputs.has(into.toPort) && feeds(into))
  }
  return {
    turns,
    passes,
    /**
     * A walk may take it away: heard, neither a sink nor `sideEffects`, not to be read as in a first block nor made new (nor inside a use to
     * be read so), not fading by its own switch (reading 1).
     */
    mayBeDormant: (id: string): boolean => {
      const def = factsOf(structure.type.get(id) as string).def
      if (def.sink === true || def.sideEffects === true || snap.made.has(`${key}|${id}`)) return false
      const sw = snap.switches.get(id)
      if (sw?.fresh === true || (structure.around.get(id) ?? []).some((use) => snap.uses.get(use)?.fresh === true)) return false
      return !(sw !== undefined && (sw.state === ENTERING || sw.state === LEAVING))
    },
    unread: (id: string): boolean => !(structure.readers.get(id) ?? []).some(reads),
    unfed: (id: string): boolean => !(structure.feeders.get(id) ?? []).some(feeds),
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The twin

/** The twin's model, and the mutations its own check makes of it. */
export interface TwinModel {
  /** No reset at a wake. */
  readonly noReset?: boolean
  /** No wake fade. */
  readonly noFade?: boolean
  /** The wake fade from the block after the wake. */
  readonly fadeLate?: boolean
  /** The wake fade's gain at a frame read before its level moves (0 at its first frame). */
  readonly fadeBefore?: boolean
  /** A voice's start from silence fades what it resets (the reading reversed on 2026-11-28): for the twin's own check only. */
  readonly firstFade?: boolean
  /** Each dormant stretch starts a block early, or a block late; each wake a block early, or a block late. */
  readonly shift?: 'startEarly' | 'startLate' | 'wakeEarly' | 'wakeLate'
}

/** What the twin did in a render: its engine calls (`would`) per block per copy, and what happened at its wakes. */
export interface TwinRun {
  readonly rendered: Rendered
  /** Per block, per copy, the nodes the engine called (`process` reached the wrapper). */
  readonly would: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
  readonly wakes: readonly TwinWake[]
}

export interface TwinWake {
  readonly block: number
  readonly key: string
  readonly id: string
  readonly type: string
  readonly reset: boolean
  readonly fade: boolean
  /** It woke at a copy's first block from silence, having been dormant at its last note's end (reading 4: reset, no fade). */
  readonly first: boolean
}

interface Book {
  /** The copy clock at the end of the last block it took its turn in (−Infinity: never). */
  lastEnd: number
  /** Dormancy was a reason at a block since it last took its turn (reading 2). */
  dormantSince: boolean
  /** The copy clock at the wake fade's first frame, or null. */
  fadeFrom: number | null
  /** The block it was last called in, and whether it is dormant there. */
  calledIn: number
  dormantNow: boolean
}

interface Slot {
  key: string
  id: string
  type: string
  node: RunningNode
  stage: RunningStage
  wired: boolean
}

/** Whether `other` takes a different turn from `schedule` for a node copy the engine calls in a block the copy renders: a mutation that changes anything. */
export const scheduleMoves = (run: TwinRun, schedule: Schedule['dormant'], other: Schedule['dormant']): boolean =>
  run.would.some((block, b) => [...block].some(([key, ids]) => run.rendered.snaps[b]?.get(key)?.rendered === true && [...ids].some((id) => (schedule[b]?.get(key)?.has(id) === true) !== (other[b]?.get(key)?.has(id) === true))))

/** The schedule with each dormant stretch moved a block at one end (a mutation of the model). */
export const shifted = (schedule: Schedule, shift: TwinModel['shift']): Schedule['dormant'] => {
  if (shift === undefined) return schedule.dormant
  const d = schedule.dormant
  return d.map((block, b) => {
    const prev = d[b - 1]
    const next = d[b + 1]
    return new Map(
      [...block.entries()].map(([key, set]) => {
        const out = new Set(set)
        const p = prev?.get(key) ?? new Set<string>()
        const n = next?.get(key) ?? new Set<string>()
        if (shift === 'startEarly') for (const id of n) if (!set.has(id)) out.add(id)
        if (shift === 'startLate') for (const id of set) if (!p.has(id)) out.delete(id)
        if (shift === 'wakeEarly') for (const id of set) if (!n.has(id)) out.delete(id)
        if (shift === 'wakeLate') for (const id of p) if (!set.has(id)) out.add(id)
        return [key, out] as const
      }),
    )
  })
}

/**
 * The twin render: `cell` compiled with no dormancy at all (`'off'`), each node copy taking or skipping its turn by `schedule`:
 *
 * * In a block it is dormant: its tables do not run, `process` is not called, its outputs are zeros; an install's fade of its inputs comes
 *   to rest (reading 7).
 * * At the first block it takes its turn having been dormant since it last did (reading 2): a node that keeps its input and has an audio
 *   input wired is `reset()` and its audio inputs are scaled by the wake fade (reading 3), on top of whatever the engine already applies
 *   (an install's fade, a use's, its switch's: one product); any other node is reset by rule 6 as it stands (`wake: 'reset'`, or a tail
 *   from its held values and an absence longer than it).
 * * At a copy's first block from silence (reading 4), every node the schedule had dormant in the last block the copy rendered is reset,
 *   with no fade, whatever else held it (a use's gate, its own switch): a node that keeps its input and has an audio input wired always,
 *   any other by rule 6 (a tail, or `wake: 'reset'`). Found at the first call into the copy, not from an engine flag.
 *
 * Its limits: a dormant node's latch counts are cleared after its skipped turn (the engine's loop does it whether `process` ran), where the
 * rule keeps them for its wake (no latched parameter is generated); a reader's binding of a node that is not running is the engine's on
 * both sides (reading 9).
 */
export const renderTwin = (cell: TwinCell, schedule: Schedule, model: TwinModel = {}, after?: (block: number, copies: readonly Copy[]) => void): TwinRun => {
  const plan = shifted(schedule, model.shift)
  const slots = new WeakMap<DspNode, Slot>()
  const tables = new WeakMap<RunningTable, Slot>()
  const books = new Map<string, Book>()
  const would: Array<Map<string, Set<string>>> = []
  const wakes: TwinWake[] = []
  let block = -1
  let structure: Structure | null = null
  const structures = cell.versions.map((nested, v) => structureOf(nested, structureKinds(cell, v)))
  const bookOf = (slot: Slot): Book => {
    const k = `${slot.key}|${slot.id}`
    let book = books.get(k)
    if (book === undefined) {
      book = { lastEnd: Number.NEGATIVE_INFINITY, dormantSince: false, fadeFrom: null, calledIn: -1, dormantNow: false }
      books.set(k, book)
    }
    return book
  }
  const isDormant = (slot: Slot): boolean => plan[block]?.get(slot.key)?.has(slot.id) === true
  const resetAll = (slot: Slot): void => {
    for (const run of slot.node.runs) (originalReset.get(run) as () => void).call(run)
  }
  const originalReset = new WeakMap<DspNode, () => void>()
  const scratch = new WeakMap<NodeIO, NodeIO>()

  /** Per copy, the block it was last seen rendering in (a call into it), and the block its start step last ran in. */
  const lastRendered = new Map<string, number>()
  /**
   * A copy's start from silence (reading 4), at the first call into it in a block it renders after a block it did not (the render's
   * first block included): a first block, no fade. Every node the schedule had dormant in the last block the copy rendered is reset,
   * whatever else held it (a use's gate, its own switch): one that keeps its input and has an audio input wired always, any other by
   * rule 6 with any absence counted (a tail, or `wake: 'reset'`). Nothing carries "was dormant" past the start.
   */
  const startCopy = (slot: Slot): void => {
    const last = lastRendered.get(slot.key)
    if (last === block) return
    lastRendered.set(slot.key, block)
    if (last !== undefined && last === block - 1) return
    const away = last === undefined ? undefined : plan[last]?.get(slot.key)
    const start = slot.stage.clock[0] as number
    for (const node of slot.stage.nodes) {
      const other = slots.get(node.runs[0] as DspNode)
      if (other === undefined || other.key !== slot.key) continue
      const book = bookOf(other)
      const was = away?.has(other.id) === true
      book.fadeFrom = model.firstFade === true && was && factsOf(other.type).keepsInput && other.wired ? start : null
      if (was) {
        const facts = factsOf(other.type)
        const tail = tailFramesOf(other.type, node.values, node.runs.length)
        const reset = (facts.keepsInput && other.wired) || facts.def.wake === 'reset' || tail > 0
        if (reset && !model.noReset) resetAll(other)
        wakes.push({ block, key: other.key, id: other.id, type: other.type, reset, fade: false, first: true })
      }
      book.dormantSince = false
      book.lastEnd = start
    }
  }

  const turn = (slot: Slot, frames: number): Book => {
    startCopy(slot)
    const book = bookOf(slot)
    if (book.calledIn === block) return book
    book.calledIn = block
    ;(would[block] as Map<string, Set<string>>).get(slot.key)?.add(slot.id) ?? (would[block] as Map<string, Set<string>>).set(slot.key, new Set([slot.id]))
    const start = slot.stage.clock[0] as number
    if (isDormant(slot)) {
      book.dormantNow = true
      book.dormantSince = true
      return book
    }
    book.dormantNow = false
    if (book.dormantSince && book.lastEnd !== start) {
      const facts = factsOf(slot.type)
      const keeps = facts.keepsInput && slot.wired
      let reset = false
      if (keeps) reset = true
      else {
        const tail = tailFramesOf(slot.type, slot.node.values, slot.node.runs.length)
        reset = facts.def.wake === 'reset' || (tail > 0 && start - book.lastEnd > tail)
      }
      if (reset && !model.noReset) resetAll(slot)
      if (keeps && !model.noFade) book.fadeFrom = model.fadeLate ? start + frames : start
      wakes.push({ block, key: slot.key, id: slot.id, type: slot.type, reset, fade: keeps, first: false })
    }
    book.dormantSince = false
    book.lastEnd = start + frames
    return book
  }

  const wrapProcess = (run: DspNode): void => {
    if (originalReset.has(run)) return
    originalReset.set(run, run.reset)
    const original = run.process
    run.process = function (this: DspNode, context: ProcessContext, io: NodeIO, frame: ParamFrame) {
      const slot = slots.get(run) as Slot
      const frames = slot.stage.context.frames
      const book = turn(slot, frames)
      if (book.dormantNow) {
        for (const views of io.outputs) for (const view of views) view.fill(0)
        return
      }
      const total = factsOf(slot.type).fadeFrames
      const start = slot.stage.clock[0] as number
      if (book.fadeFrom !== null && start - book.fadeFrom < total) {
        const facts = factsOf(slot.type)
        let faded = scratch.get(io)
        if (faded === undefined) {
          const ports = [...facts.inputIndex].filter(([port]) => facts.audioIns.has(port)).map(([, k]) => k)
          faded = { inputs: io.inputs.map((views, k) => (views === null || !ports.includes(k) ? views : views.map(() => new Float32Array(128)))), outputs: io.outputs }
          scratch.set(io, faded)
        }
        for (const [port, k] of facts.inputIndex) {
          const views = io.inputs[k]
          const into = faded.inputs[k]
          if (!facts.audioIns.has(port) || views === null || views === undefined || into === null || into === undefined) continue
          views.forEach((view, c) => {
            const target = into[c] as Float32Array
            for (let i = 0; i < context.frames; i++) target[i] = (view[i] as number) * wakeGain(start + i - (book.fadeFrom as number), total, model.fadeBefore)
          })
        }
        return original.call(this, context, faded, frame)
      }
      if (book.fadeFrom !== null && start - book.fadeFrom >= total) book.fadeFrom = null
      return original.call(this, context, io, frame)
    }
  }

  const wrapTable = (table: RunningTable, slot: Slot): void => {
    if (tables.has(table)) {
      tables.set(table, slot)
      return
    }
    tables.set(table, slot)
    const run = table.run
    const commit = table.commit
    const blend = table.blend
    const away = (): boolean => {
      const s = tables.get(table) as Slot
      return isDormant(s)
    }
    table.run = function (this: RunningTable, ...args: Parameters<RunningTable['run']>) {
      if (away()) return
      return run.apply(this, args)
    }
    table.commit = function (this: RunningTable, ...args: Parameters<RunningTable['commit']>) {
      if (away()) return
      return commit.apply(this, args)
    }
    table.blend = function (this: RunningTable, ...args: Parameters<RunningTable['blend']>) {
      if (away()) return
      return blend.apply(this, args)
    }
  }

  const refresh = (copies: readonly Copy[]): void => {
    for (const copy of copies) {
      for (const node of copy.stage.nodes) {
        const type = structure?.type.get(node.id) ?? 'gain'
        const wired = (structure?.feeders.get(node.id) ?? []).length > 0
        const slot: Slot = { key: copy.key, id: node.id, type, node, stage: copy.stage, wired }
        // Instances not seen before (the cell's start, or a node an install made new): a book of their own.
        if (node.runs.length > 0 && !originalReset.has(node.runs[0] as DspNode)) books.delete(`${copy.key}|${node.id}`)
        for (const run of node.runs) {
          wrapProcess(run)
          slots.set(run, slot)
        }
        for (const table of node.tables) wrapTable(table, slot)
      }
    }
  }

  const rendered = render(cell, 'off', {
    after,
    before(b, copies) {
      block = b
      would.push(new Map())
      // The structure in force: the version adopted before this block.
      let version = 0
      for (const event of cell.events) if (event.kind === 'install' && event.block <= b) version = event.version
      structure = structures[version] as Structure
      refresh(copies)
      for (const copy of copies) {
        for (const node of copy.stage.nodes) {
          const slot = slots.get(node.runs[0] as DspNode)
          if (slot === undefined) continue
          // An install's fade of the inputs of a node that does not take its turn comes to rest (reading 7).
          if (isDormant(slot) && node.fadeDir !== 0) {
            if (node.fadeDir < 0) node.fadeLevel = 0
            else {
              node.fadeLevel = node.fadeTotal
              node.fadeDir = 0
              copy.stage.fading--
            }
          }
        }
      }
    },
  })
  return { rendered, would, wakes }
}

const kindsCache = new WeakMap<Nested, ReadonlyMap<string, StageKind>>()
const structureKinds = (cell: TwinCell, version: number): ReadonlyMap<string, StageKind> => {
  const nested = cell.versions[version] as Nested
  let kinds = kindsCache.get(nested)
  if (kinds === undefined) {
    kinds = hostKinds(cell, version)
    kindsCache.set(nested, kinds)
  }
  return kinds
}
const hostKinds = (cell: TwinCell, version: number): ReadonlyMap<string, StageKind> => {
  const nested = cell.versions[version] as Nested
  if (cell.graph === 'fx') return new Map(fxPlanOf(nested, 'off').stage.nodes.map((node) => [node.id, 'fx' as const]))
  const plan = instrumentPlanOf(nested, 'off')
  const kinds = new Map<string, StageKind>()
  for (const node of plan.global.nodes) kinds.set(node.id, 'global')
  for (const node of plan.voice.nodes) kinds.set(node.id, 'voice')
  for (const node of plan.shared.nodes) kinds.set(node.id, 'shared')
  return kinds
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The comparisons

export const renderWalked = (cell: TwinCell): Rendered => render(cell, 'walk')

/** A plain render of `cell` with dormancy `mode`, `before` called before each block with its stage copies (a hand-built check's resets). */
export const renderPlain = (cell: TwinCell, mode: DormancyMode, before?: (block: number, copies: readonly Copy[]) => void): Float32Array[] => render(cell, mode, before === undefined ? undefined : { before }).out

/** Calls `reset()` on every instance of node `id` in `copies`. */
export const resetNode = (copies: readonly Copy[], id: string): void => {
  for (const copy of copies) for (const run of copy.stage.byId.get(id)?.runs ?? []) run.reset()
}

/** Whether a cell has a part that keeps its input in its state, or an install: the two places option C and the first build part. */
export const partsFromFirstBuild = (cell: TwinCell): boolean =>
  cell.events.some((event) => event.kind === 'install') || cell.versions.some((nested) => flattenScopes(nested.patch, nested.modules).patch.nodes.some((each) => factsOf(each.type).keepsInput && each.type !== 'envelope'))

/** Where the walked render's counters part from the schedule, the first few, and how the twin's engine calls read against the switch states. */
export const compareSchedule = (cell: TwinCell, walked: Rendered, schedule: Schedule, twin: TwinRun): { readonly engine: string[]; readonly model: string[]; readonly switches: string[]; readonly ranges: string[] } => {
  const engine: string[] = []
  /** Per copy and node, the blocks the walked run parts from the schedule in: `+` ran while dormant, `-` did not run while it should. */
  const parted = new Map<string, Array<readonly [number, string]>>()
  const model: string[] = []
  const switches: string[] = []
  for (let b = 0; b < cell.blocks; b++) {
    const structure = walked.structures[walked.versions[b] as number] as Structure
    const walkedAt = walked.snaps[b] as ReadonlyMap<string, CopySnap>
    const twinAt = twin.rendered.snaps[b] as ReadonlyMap<string, CopySnap>
    for (const [key, snap] of walkedAt) {
      if (!snap.rendered) continue
      const prior = snap
      const twinPrior = twinAt.get(key)
      const D = schedule.dormant[b]?.get(key) ?? new Set<string>()
      const calledByTwinEngine = twin.would[b]?.get(key) ?? new Set<string>()
      for (const [id, called] of snap.called) {
        const sw = prior.switches.get(id)
        const fresh = sw?.fresh === true || [...(structure.around.get(id) ?? [])].some((use) => prior.uses.get(use)?.fresh === true)
        const engineWould = calledByTwinEngine.has(id)
        const expected = engineWould && !D.has(id)
        if (called !== expected) {
          const k = `${key} ${id}`
          if (!parted.has(k)) parted.set(k, [])
          ;(parted.get(k) as Array<readonly [number, string]>).push([b, called ? '+' : '-'])
        }
        if (called !== expected && engine.length < 6) engine.push(`block ${b} ${key} ${id}: ${called ? 'ran' : 'did not run'}, the schedule says ${expected ? 'runs' : D.has(id) ? 'dormant' : 'off'}`)
        if (!fresh) {
          const turns = turnsFrom(structure, prior, id)
          if (turns !== engineWould && model.length < 6) model.push(`block ${b} ${key} ${id}: the switch states say ${turns ? 'it takes its turn' : 'off'}, the twin's engine ${engineWould ? 'called' : 'skipped'} it`)
        }
        const mine = twinPrior?.switches.get(id)
        // A switch still to be read as in a first block on either side is not compared: the walked run never reaches an unheard node, so
        // one an install makes heard is still to be read there where the twin (which runs it) read it.
        if (structure.heard.has(id) && sw !== undefined && mine !== undefined && !sw.fresh && !mine.fresh && sw.state !== mine.state && switches.length < 6) switches.push(`block ${b} ${key} ${id}: walked ${sw.state}${sw.fresh ? '+fresh' : ''}, twin ${mine.state}${mine.fresh ? '+fresh' : ''}`)
      }
      if (twinPrior?.rendered !== true && engine.length < 6) engine.push(`block ${b} ${key}: rendered walked, not in the twin`)
    }
  }
  const ranges = [...parted].map(([k, list]) => {
    const parts: string[] = []
    let from = list[0] as readonly [number, string]
    let last = from
    for (const entry of [...list.slice(1), [Number.NaN, ''] as const]) {
      if (entry[0] === last[0] + 1 && entry[1] === last[1]) {
        last = entry
        continue
      }
      parts.push(`${from[1]}${from[0]}${last[0] === from[0] ? '' : `–${last[0]}`}`)
      from = entry
      last = entry
    }
    return `${k}: ${parts.join(' ')}`
  })
  return { engine, model, switches, ranges }
}

const turnsFrom = (structure: Structure, snap: CopySnap, id: string): boolean => {
  if ((structure.around.get(id) ?? []).some((use) => {
    const u = snap.uses.get(use)
    return u !== undefined && !u.fresh && u.state === OFF
  })) return false
  const sw = snap.switches.get(id)
  return sw === undefined || sw.fresh || sw.state !== OFF
}

/** The largest |walked − twin| over every channel and frame, and where. */
export const compareAudio = (a: readonly Float32Array[], b: readonly Float32Array[], frames: number): { readonly value: number; readonly block: number } => {
  let value = 0
  let at = -1
  for (let c = 0; c < Math.max(a.length, b.length); c++) {
    const x = a[c]
    const y = b[c]
    if (x === undefined || y === undefined) return { value: Number.POSITIVE_INFINITY, block: 0 }
    for (let i = 0; i < x.length; i++) {
      const d = Math.abs((x[i] as number) - (y[i] as number))
      if (d > value || Number.isNaN(d)) {
        value = Number.isNaN(d) ? Number.POSITIVE_INFINITY : d
        at = i
      }
    }
  }
  return { value, block: at < 0 ? -1 : Math.floor(at / frames) }
}

/** One cell through the whole oracle: the walked render, the schedule, the twin, and what parts. */
export interface Verdict {
  readonly cell: TwinCell
  readonly walked: Rendered
  readonly schedule: Schedule
  readonly twin: TwinRun
  readonly audio: { readonly value: number; readonly block: number }
  readonly engine: readonly string[]
  readonly model: readonly string[]
  readonly switches: readonly string[]
  /** Per node copy, the blocks the walked run ran while the schedule has it dormant (+) or did not run where it runs (−). */
  readonly ranges: readonly string[]
}

/** The verdict holds: the schedule agrees, the twin's engine calls and switch states read as the walked ones, the audio within 1e-6. */
export const holds = (verdict: Verdict, tolerance = 1e-6): boolean => verdict.audio.value <= tolerance && verdict.engine.length === 0 && verdict.model.length === 0 && verdict.switches.length === 0

export const judge = (cell: TwinCell, model: TwinModel = {}): Verdict => {
  const walked = renderWalked(cell)
  const schedule = predict(cell, walked)
  const twin = renderTwin(cell, schedule, model)
  const audio = compareAudio(walked.out, twin.rendered.out, cell.frames)
  const { engine, model: reading, switches, ranges } = compareSchedule(cell, walked, schedule, twin)
  return { cell, walked, schedule, twin, audio, engine, model: reading, switches, ranges }
}

/** What a verdict reached: dormant node-blocks, and wakes by what woke (a node that keeps its input, reset, faded, at an install). */
export const reachOf = (verdict: Verdict): { readonly dormant: number; readonly keptWakes: number; readonly otherWakes: number; readonly firstWakes: number; readonly forward: number; readonly installWakes: number } => {
  let dormant = 0
  let forward = 0
  const everHeard = new Set(verdict.walked.structures.flatMap((structure) => [...structure.heard]))
  verdict.schedule.dormant.forEach((block, b) => {
    for (const [key, set] of block) {
      const rendered = verdict.walked.snaps[b]?.get(key)?.rendered === true
      if (rendered) for (const id of set) if (everHeard.has(id)) dormant++
    }
    for (const set of verdict.schedule.forward[b]?.values() ?? []) forward += set.size
  })
  const installs = new Set(verdict.cell.events.filter((event) => event.kind === 'install').map((event) => event.block))
  const keptWakes = verdict.twin.wakes.filter((wake) => wake.fade && !wake.first).length
  return {
    dormant,
    forward,
    keptWakes,
    otherWakes: verdict.twin.wakes.filter((wake) => !wake.fade && !wake.first).length,
    firstWakes: verdict.twin.wakes.filter((wake) => wake.first).length,
    installWakes: verdict.twin.wakes.filter((wake) => installs.has(wake.block)).length,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The cells

const node = (id: string, type: string, params?: Record<string, number>, whenInactive?: 'bypass'): CellNode => ({ id, type, ...(params === undefined ? {} : { params }), ...(whenInactive === undefined ? {} : { whenInactive }) })

/** The parts that keep their input in their state (and the compressor, which keeps an envelope and declares no tail). */
export const STATEFUL: ReadonlyArray<readonly [string, string, Record<string, number>]> = [
  ['a delay of 3 ms, feedback 0', 'delay', { time: 0.003, feedback: 0, mix: 1 }],
  ['a delay of 3 ms, feedback 0.5', 'delay', { time: 0.003, feedback: 0.5, mix: 1 }],
  ['a delay of 3 ms, feedback 0.95', 'delay', { time: 0.003, feedback: 0.95, mix: 1 }],
  ['a delay of 50 ms, feedback 0', 'delay', { time: 0.05, feedback: 0, mix: 1 }],
  ['a delay of 50 ms, feedback 0.5', 'delay', { time: 0.05, feedback: 0.5, mix: 1 }],
  ['a delay of 50 ms, feedback 0.95', 'delay', { time: 0.05, feedback: 0.95, mix: 1 }],
  ['a resonant filter', 'filter', { cutoff: 800, resonance: 12 }],
  ['a reverb', 'reverb', {}],
  ['a comb', 'comb', { feedback: 0.9 }],
  ['a compressor', 'compressor', { threshold: -40, ratio: 10 }],
]

/** A part that keeps nothing of its input (a gain): where option C and the first build agree, so the twin is checked against the engine. */
const GAIN: (typeof STATEFUL)[number] = ['a gain', 'gain', { gain: 0.8 }]

/** Block `t` of 128 frames as a block of `frames` (the first at or after it). */
const at = (t: number, frames: number): number => Math.ceil((t * 128) / frames)

const setAt = (block: number, id: string, value: number, param = ACTIVE_PARAM): TwinEvent => ({ block, kind: 'set', node: id, param, value })

/** One fade of 5 ms, in blocks of `frames`, rounded up. */
const fadeBlocks = (frames: number): number => Math.ceil(240 / frames)

/**
 * Backward: a part read only by a switched gain `g` while its source (the input) runs on: `g` off, then on again at every block across its
 * fade and the part's going dormant, then later and long after (past the longest tail here); and back off at every block of the wake.
 */
export const backwardCells = (frames: number, all = true): TwinCell[] => {
  const cells: TwinCell[] = []
  const parts = all ? STATEFUL : STATEFUL.filter(([, type, params]) => type === 'comb' || (type === 'delay' && params.time === 0.003 && params.feedback === 0.5))
  for (const [label, type, params] of parts) {
    const patch = flatGraph([node('in', 'trackIn'), node('x', type, params), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>x.in', 'x.out>g.in', 'g.out>o.in'])
    const off = at(8, frames)
    const backs = [...Array.from({ length: fadeBlocks(frames) + 3 }, (_, j) => off + 1 + j), ...(all ? [off + at(20, frames), off + at(330, frames)] : [off + at(20, frames)])]
    for (const back of backs) {
      cells.push({ family: 'backward', name: `${label}, g off at block ${off}, on at ${back}, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: back + at(30, frames), events: [setAt(off, 'g', 0), setAt(back, 'g', 1)], kinds: ['stateful backward', type] })
    }
    if (!all) continue
    // Off again at every block of the wake.
    const back = off + at(20, frames)
    for (let k = 1; k <= fadeBlocks(frames) + 1; k++) {
      cells.push({ family: 'backward', name: `${label}, g off at ${off}, on at ${back}, off again at ${back + k}, on at ${back + k + at(12, frames)}, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: back + k + at(40, frames), events: [setAt(off, 'g', 0), setAt(back, 'g', 1), setAt(back + k, 'g', 0), setAt(back + k + at(12, frames), 'g', 1)], kinds: ['stateful backward', 'back at every block of a wake', type] })
    }
    // Its own switch while it is dormant: off, then the reader back, then itself on; and itself off and on before the reader comes back.
    cells.push({ family: 'backward', name: `${label}, dormant, its own switch off, g back, its switch on, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: at(70, frames), events: [setAt(off, 'g', 0), setAt(at(16, frames), 'x', 0), setAt(at(28, frames), 'g', 1), setAt(at(40, frames), 'x', 1)], kinds: ['stateful backward', 'own switch while dormant', type] })
    cells.push({ family: 'backward', name: `${label}, dormant, its own switch off and on, then g back, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: at(70, frames), events: [setAt(off, 'g', 0), setAt(at(16, frames), 'x', 0), setAt(at(24, frames), 'x', 1), setAt(at(40, frames), 'g', 1)], kinds: ['stateful backward', 'own switch while dormant', type] })
  }
  return cells
}

/** Chains and diamonds of parts that keep their input, read by switched gains. */
export const chainCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const pairs: ReadonlyArray<readonly [number, number]> = [[4, 6], [1, 9], [8, 3], [6, 7], [5, 0], [9, -1], [-1, -1]]
  for (const [i, j] of pairs) {
    const [la, ta, pa] = (STATEFUL[i] ?? GAIN) as (typeof STATEFUL)[number]
    const [lb, tb, pb] = (STATEFUL[j] ?? GAIN) as (typeof STATEFUL)[number]
    const chain = flatGraph([node('in', 'trackIn'), node('x1', ta, pa), node('x2', tb, pb), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>x1.in', 'x1.out>x2.in', 'x2.out>g.in', 'g.out>o.in'])
    const diamond = flatGraph(
      [node('in', 'trackIn'), node('x1', ta, pa), node('x2', tb, pb), node('y', 'gain', { gain: 0.5 }), node('g', 'gain'), node('h', 'gain', { gain: 0.3 }), node('o', 'trackOut')],
      ['in.out>o.in', 'in.out>x1.in', 'x1.out>x2.in', 'x1.out>y.in', 'x2.out>g.in', 'y.out>g.in', 'g.out>o.in', 'x1.out>h.in', 'h.out>o.in'],
    )
    const off = at(8, frames)
    cells.push({ family: 'chain', name: `${la} into ${lb}, g off and on, blocks of ${frames}`, graph: 'fx', versions: [chain], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(at(30, frames), 'g', 1)], kinds: ['chain', 'stateful backward'] })
    cells.push({ family: 'chain', name: `${la} into ${lb}, g off, back at once, blocks of ${frames}`, graph: 'fx', versions: [chain], frames, blocks: at(50, frames), events: [setAt(off, 'g', 0), setAt(off + fadeBlocks(frames) + 1, 'g', 1)], kinds: ['chain', 'stateful backward'] })
    cells.push({ family: 'chain', name: `a diamond from ${la} through ${lb}, g and h off, h back, g back, blocks of ${frames}`, graph: 'fx', versions: [diamond], frames, blocks: at(70, frames), events: [setAt(off, 'g', 0), setAt(off, 'h', 0), setAt(at(24, frames), 'h', 1), setAt(at(40, frames), 'g', 1)], kinds: ['diamond', 'stateful backward'] })
    cells.push({ family: 'chain', name: `a diamond from ${la} through ${lb}, g off and on while h runs, blocks of ${frames}`, graph: 'fx', versions: [diamond], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(at(30, frames), 'g', 1)], kinds: ['diamond', 'stateful backward'] })
  }
  return cells
}

/** A part inside a use, its reader inside or outside, the use switched too (N1, N5's shapes). */
export const useCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  for (const index of [1, 4, 6, 8, -1]) {
    const [label, type, params] = (STATEFUL[index] ?? GAIN) as (typeof STATEFUL)[number]
    // Both inside: the use off around the part's going dormant, both on again together, or one after the other.
    const inside = flatGraph([node('in', 'trackIn'), node('u/x', type, params), node('u/g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>u/x.in', 'u/x.out>u/g.in', 'u/g.out>o.in'])
    const off = at(8, frames)
    for (let j = 0; j <= fadeBlocks(frames) + 2; j++) {
      for (const [order, gBack, uBack] of [['together', 30, 30], ['the use first', 34, 30], ['the gain first', 30, 34]] as const) {
        if (order !== 'together' && j % 2 === 1) continue
        cells.push({ family: 'use', name: `${label} and its reader in a use, the reader off at ${off}, the use off ${j} blocks later, back ${order}, blocks of ${frames}`, graph: 'fx', versions: [inside], frames, blocks: at(60, frames), events: [setAt(off, 'u/g', 0), setAt(off + j, 'u', 0), setAt(at(gBack, frames), 'u/g', 1), setAt(at(uBack, frames), 'u', 1)], kinds: ['in a use', 'use switched', 'stateful backward'] })
      }
    }
    // The reader outside: dormant past its tail, then the use off and on, then the reader on.
    const outside = flatGraph([node('in', 'trackIn'), node('u/x', type, params), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>u/x.in', 'u/x.out>g.in', 'g.out>o.in'])
    for (const away of [12, 60]) {
      cells.push({ family: 'use', name: `${label} in a use read by a gain outside, dormant ${away} blocks, the use off and on, then the gain on, blocks of ${frames}`, graph: 'fx', versions: [outside], frames, blocks: at(30 + away + 30, frames), events: [setAt(off, 'g', 0), setAt(at(8 + away, frames), 'u', 0), setAt(at(16 + away, frames), 'u', 1), setAt(at(24 + away, frames), 'g', 1)], kinds: ['in a use', 'use switched', 'stateful backward'] })
    }
    // The use alone switched, by a compare node on a control wired into its socket.
    const socket = flatGraph([node('in', 'trackIn'), node('k', 'control', { value: 1 }), node('c', 'compare'), node('u/x', type, params), node('u/g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>u/x.in', 'u/x.out>u/g.in', 'u/g.out>o.in', 'k.out>c.a', 'c.out>u.param:active'])
    cells.push({ family: 'use', name: `${label} in a use switched by its socket, its reader in it switched too, blocks of ${frames}`, graph: 'fx', versions: [socket], frames, blocks: at(70, frames), events: [setAt(off, 'u/g', 0), setAt(at(20, frames), 'k', 0, 'value'), setAt(at(32, frames), 'k', 1, 'value'), setAt(at(44, frames), 'u/g', 1)], kinds: ['in a use', 'use socket', 'stateful backward'] })
  }
  return cells
}

/** A bypassed node feeding a part that keeps its input: stored off and bypassed, and switched into bypass while the part sleeps. */
export const bypassCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  for (const index of [4, 1, 8, -1]) {
    const [label, type, params] = (STATEFUL[index] ?? GAIN) as (typeof STATEFUL)[number]
    // The bypassed node: a filter, or with a part that keeps nothing a gain (so the cell is checked against the first build too).
    const [bType, bParams] = type === 'gain' ? (['gain', { gain: 0.6 }] as const) : (['filter', { cutoff: 3000 }] as const)
    const stored = flatGraph([node('in', 'trackIn'), node('b', bType, { ...bParams, [ACTIVE_PARAM]: 0 }, 'bypass'), node('x', type, params), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>b.in', 'b.out>x.in', 'x.out>g.in', 'g.out>o.in'])
    const live = flatGraph([node('in', 'trackIn'), node('b', bType, { ...bParams }, 'bypass'), node('x', type, params), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>b.in', 'b.out>x.in', 'x.out>g.in', 'g.out>o.in'])
    const off = at(8, frames)
    cells.push({ family: 'bypass', name: `${label} fed through a filter stored off and bypassed, g off and on, blocks of ${frames}`, graph: 'fx', versions: [stored], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(at(30, frames), 'g', 1)], kinds: ['bypassed feeder', 'stateful backward'] })
    cells.push({ family: 'bypass', name: `${label} fed through a filter bypassed while it sleeps, g off and on, blocks of ${frames}`, graph: 'fx', versions: [live], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(at(18, frames), 'b', 0), setAt(at(30, frames), 'g', 1)], kinds: ['bypassed feeder', 'stateful backward'] })
    cells.push({ family: 'bypass', name: `${label} fed through a filter bypassed and back while it sleeps, g off and on, blocks of ${frames}`, graph: 'fx', versions: [live], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(at(14, frames), 'b', 0), setAt(at(20, frames), 'b', 1), setAt(at(30, frames), 'g', 1)], kinds: ['bypassed feeder', 'stateful backward'] })
  }
  return cells
}

/** Forward: an oscillator switched off before a part (and a gain after it), back after the part's tail and inside it; an LFO routed in. */
export const forwardCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const parts: ReadonlyArray<readonly [string, string, Record<string, number>]> = [
    ['a filter', 'filter', { cutoff: 800, resonance: 4 }],
    ['a delay of 3 ms, feedback 0.5', 'delay', { time: 0.003, feedback: 0.5, mix: 1 }],
    ['a compressor, its gr unread', 'compressor', { threshold: -40, ratio: 10 }],
    ['a gain', 'gain', { gain: 0.5 }],
  ]
  for (const [label, type, params] of parts) {
    const patch = flatGraph(
      [node('in', 'trackIn'), node('osc', 'oscillator', { waveform: 0, pitch: 57 }), node('pre', 'gain', { gain: 0.1 }), node('x', type, params), node('y', 'gain', { gain: 0.8 }), node('l', 'lfo', { rate: 2 }), node('o', 'trackOut')],
      ['in.out>o.in', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>y.in', 'y.out>o.in', ...(type === 'filter' ? ['l.out>x.param:cutoff@0.05'] : ['l.out>y.param:gain@0.1'])],
    )
    for (const back of [12, 30, 120]) {
      cells.push({ family: 'forward', name: `${label} after an oscillator off at 8, on at ${back}, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: at(back + 30, frames), events: [setAt(at(8, frames), 'osc', 0), setAt(at(back, frames), 'osc', 1)], kinds: ['forward', type] })
    }
  }
  return cells
}

/** Analysis nodes and a compressor's `gr` read by a binding or a route (never forward dormant), their source off; then their reader off. */
export const analysisCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const shapes: ReadonlyArray<readonly [string, CellNode[], string[]]> = [
    ['a level meter bound to a gain', [node('a', 'level', { mode: 1, time: 10 }), node('m', 'mapRange', { inMin: -60, inMax: 0, outMin: 0, outMax: 1 })], ['pre.out>a.in', 'a.out>m.in', 'm.out>g.param:gain']],
    ['a follower routed to a gain', [node('a', 'follower', { release: 20 })], ['pre.out>a.in', 'a.out>g.param:gain@0.5']],
    ['a pitch detector into a second oscillator', [node('a', 'pitch'), node('h', 'hzToMidi'), node('o2', 'oscillator', { waveform: 0 }), node('g2', 'gain', { gain: 0.1 })], ['pre.out>a.in', 'a.out>h.hz', 'h.out>o2.param:pitch', 'o2.out>g2.in', 'g2.out>o.in', 'a.confidence>g.param:gain@0.5']],
    ['a compressor whose gr is bound to a gain', [node('a', 'compressor', { threshold: -40, ratio: 10 })], ['pre.out>a.in', 'a.out>o.in', 'a.gr>g.param:gain']],
  ]
  for (const [label, extra, wires] of shapes) {
    const patch = flatGraph(
      [node('in', 'trackIn'), node('osc', 'oscillator', { waveform: 0, pitch: 57 }), node('pre', 'gain', { gain: 0.1 }), node('g', 'gain', { gain: 0.5 }), node('o', 'trackOut'), ...extra],
      ['in.out>g.in', 'g.out>o.in', 'osc.out>pre.in', ...wires],
    )
    cells.push({ family: 'analysis', name: `${label}, its source off and on, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: at(70, frames), events: [setAt(at(8, frames), 'osc', 0), setAt(at(50, frames), 'osc', 1)], kinds: ['analysis'] })
    cells.push({ family: 'analysis', name: `${label}, its reader off and on, blocks of ${frames}`, graph: 'fx', versions: [patch], frames, blocks: at(60, frames), events: [setAt(at(8, frames), 'g', 0), setAt(at(30, frames), 'g', 1)], kinds: ['analysis', 'backward'] })
  }
  return cells
}

/** Stateless chains: gains, pans, math and controls, an oscillator and an LFO (they resume where they froze), switched at random. */
export const statelessCells = (frames: number, seeds: number, blocks = 48): TwinCell[] => {
  const cells: TwinCell[] = []
  for (let seed = 0; seed < seeds; seed++) {
    const random = rngOf(seed * 7919 + frames)
    const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T
    const nodes: CellNode[] = [node('in', 'trackIn')]
    const wires: string[] = []
    const audio = ['in.out']
    const values: string[] = []
    const switchable: string[] = []
    const gates: string[] = []
    const count = 4 + Math.floor(random() * 6)
    for (let k = 0; k < count; k++) {
      const id = `n${k}`
      const kind = random()
      if (kind < 0.15) {
        nodes.push(node(id, 'oscillator', { waveform: 0, pitch: 45 + Math.floor(random() * 24) }))
        nodes.push(node(`${id}p`, 'gain', { gain: 0.1 }))
        wires.push(`${id}.out>${id}p.in`)
        audio.push(`${id}p.out`)
        switchable.push(id, `${id}p`)
      } else if (kind < 0.25) {
        nodes.push(node(id, 'lfo', { rate: 1 + Math.floor(random() * 6) }))
        values.push(`${id}.out`)
        switchable.push(id)
      } else if (kind < 0.33) {
        nodes.push(node(id, 'control', { value: random() < 0.5 ? 0 : 1 }), node(`${id}c`, 'compare'))
        wires.push(`${id}.out>${id}c.a`)
        gates.push(`${id}c.out`)
      } else {
        const type = kind < 0.85 ? 'gain' : 'pan'
        nodes.push(node(id, type, type === 'gain' ? { gain: 0.3 + 0.5 * random() } : { pan: random() - 0.5 }))
        for (let s = 0; s < 1 + (random() < 0.3 ? 1 : 0); s++) wires.push(`${pick(audio)}>${id}.in`)
        if (values.length > 0 && random() < 0.4) wires.push(type === 'gain' && random() < 0.5 ? `${pick(values)}>${id}.cv` : `${pick(values)}>${id}.param:${type === 'gain' ? 'gain' : 'pan'}${random() < 0.5 ? '@0.1' : ''}`)
        audio.push(`${id}.out`)
        switchable.push(id)
      }
      const last = nodes[nodes.length - 1] as CellNode
      if (switchable.includes(last.id) && gates.length > 0 && random() < 0.3) wires.push(`${pick(gates)}>${last.id}.param:active`)
    }
    nodes.push(node('o', 'trackOut'))
    const heard = audio.filter(() => random() < 0.5)
    for (const source of heard.length > 0 ? heard : [pick(audio)]) wires.push(`${source}>o.in`)
    const events: TwinEvent[] = []
    for (let block = 2; block < blocks; block++) {
      if (random() < 0.15) events.push(setAt(at(block, frames), pick(switchable), random() < 0.5 ? 0 : 1))
      const controls = nodes.filter((each) => each.type === 'control')
      if (controls.length > 0 && random() < 0.08) events.push(setAt(at(block, frames), pick(controls).id, random() < 0.5 ? 0 : 1, 'value'))
    }
    cells.push({ family: 'stateless', name: `seed ${seed}, blocks of ${frames}`, graph: 'fx', versions: [flatGraph(nodes, wires)], frames, blocks: at(blocks, frames), events, kinds: ['stateless'] })
  }
  return cells
}

/** A seeded generator (mulberry32). */
export const rngOf = (seed: number): (() => number) => {
  let t = seed >>> 0
  return () => {
    t = (t + 0x6d2b79f5) >>> 0
    let r = Math.imul(t ^ (t >>> 15), 1 | t)
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Installs: at every block of the reader's fade off and of its fade on (a loose LFO added, nothing heard changed); one that rewires the
 * dormant part's input (N2); one that stops hearing a running part and one that hears it again (N4); the part's own switch going off while
 * it is dormant with an install in that fade (N3); one and three installs that change nothing of a dormant part (N7).
 */
export const installCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  for (const index of [4, 1, 8, 6, -1]) {
    const [label, type, params] = (STATEFUL[index] ?? GAIN) as (typeof STATEFUL)[number]
    const base: CellNode[] = [node('in', 'trackIn'), node('x', type, params), node('g', 'gain'), node('o', 'trackOut')]
    const wires = ['in.out>o.in', 'in.out>x.in', 'x.out>g.in', 'g.out>o.in']
    const v0 = flatGraph(base, wires)
    const loose = (n: number): Nested => flatGraph([...base, ...Array.from({ length: n }, (_, k) => node(`loose${k}`, 'lfo'))], wires)
    const rewired = flatGraph([...base, node('n', 'gain', { gain: 0.7 })], ['in.out>o.in', 'in.out>n.in', 'n.out>x.in', 'x.out>g.in', 'g.out>o.in'])
    const unheard = flatGraph(base, ['in.out>o.in', 'in.out>x.in', 'x.out>g.in'])
    const off = at(8, frames)
    const fade = fadeBlocks(frames)
    // At every block of g's fade off (and around it), and of its fade on.
    for (let k = 1; k <= fade + 2; k++) {
      cells.push({ family: 'install', name: `${label}: an install at ${off + k}, g off at ${off}, on at ${at(30, frames)}, blocks of ${frames}`, graph: 'fx', versions: [v0, loose(1)], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), { block: off + k, kind: 'install', version: 1 }, setAt(at(30, frames), 'g', 1)], kinds: ['install', 'install during a fade', 'stateful backward'] })
      const back = at(30, frames)
      cells.push({ family: 'install', name: `${label}: g off at ${off}, on at ${back}, an install at ${back + k}, blocks of ${frames}`, graph: 'fx', versions: [v0, loose(1)], frames, blocks: at(60, frames), events: [setAt(off, 'g', 0), setAt(back, 'g', 1), { block: back + k, kind: 'install', version: 1 }], kinds: ['install', 'install during a wake', 'stateful backward'] })
    }
    // An install rewiring the dormant part's input; the reader back soon or later.
    for (const later of [3, 19]) {
      cells.push({ family: 'install', name: `${label}: dormant, an install rewires its input, g back ${later} blocks later, blocks of ${frames}`, graph: 'fx', versions: [v0, rewired], frames, blocks: at(80, frames), events: [setAt(off, 'g', 0), { block: at(40, frames), kind: 'install', version: 1 }, setAt(at(40 + later, frames), 'g', 1)], kinds: ['install', 'install rewires a dormant input', 'stateful backward'] })
    }
    // A running part an install stops hearing, heard again by the next after a gap.
    for (const gap of [3, 10, 40]) {
      cells.push({ family: 'install', name: `${label}: running, unheard by an install, heard again ${gap} blocks later, blocks of ${frames}`, graph: 'fx', versions: [v0, unheard, v0], frames, blocks: at(20 + gap + 30, frames), events: [{ block: at(20, frames), kind: 'install', version: 1 }, { block: at(20 + gap, frames), kind: 'install', version: 2 }], kinds: ['install', 'unheard and heard again'] })
    }
    // Its own switch off while it is dormant, an install in that fade, then the reader and its switch back.
    for (let k = 1; k <= fade + 1; k++) {
      cells.push({ family: 'install', name: `${label}: dormant, its switch off at ${at(16, frames)}, an install ${k} blocks on, g back, its switch on, blocks of ${frames}`, graph: 'fx', versions: [v0, loose(1)], frames, blocks: at(70, frames), events: [setAt(off, 'g', 0), setAt(at(16, frames), 'x', 0), { block: at(16, frames) + k, kind: 'install', version: 1 }, setAt(at(30, frames), 'g', 1), setAt(at(40, frames), 'x', 1)], kinds: ['install', 'own switch while dormant', 'stateful backward'] })
    }
    // One or three installs that change nothing of a dormant part.
    for (const n of [1, 3]) {
      const events: TwinEvent[] = [setAt(off, 'g', 0), ...Array.from({ length: n }, (_, k): TwinEvent => ({ block: at(30 + 6 * k, frames), kind: 'install', version: k + 1 })), setAt(at(60, frames), 'g', 1)]
      cells.push({ family: 'install', name: `${label}: dormant through ${n} install${n > 1 ? 's' : ''}, then g back, blocks of ${frames}`, graph: 'fx', versions: [v0, ...Array.from({ length: n }, (_, k) => loose(k + 1))], frames, blocks: at(90, frames), events, kinds: ['install', 'dormant through installs', 'stateful backward'] })
    }
  }
  return cells
}

/**
 * Instruments: voices with unison lanes and a shared stage (a voice gain read only by a shared delay whose reader is switched), velocity
 * layers by `active` bound to velocity, a switch by lane, a filter and a comb in the voice read by a switched gain, mono note changes, steals,
 * and a comb dormant when its voice ended, the voice idle, an install, the next note (N6).
 */
export const instrumentCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const voice = (x: readonly [string, Record<string, number>], extra: CellNode[] = [], wires: string[] = []): Nested => {
    // The shared stage's node: a delay, or with a part that keeps nothing a compressor (shared too, keeping no input), so the voices of a
    // cell with no part that keeps its input are checked against the first build.
    const shared = x[0] === 'gain' ? node('d', 'compressor', { threshold: -30, ratio: 4 }) : node('d', 'delay', { time: 0.01, feedback: 0, mix: 0.5 })
    return flatGraph(
      [
        node('note', 'note'),
        node('osc', 'oscillator', { waveform: 0 }),
        node('pre', 'gain', { gain: 0.1 }),
        node('x', x[0], x[1]),
        node('g', 'gain'),
        node('env', 'envelope', { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 }),
        node('amp', 'gain'),
        node('out', 'output'),
        node('snd', 'gain', { gain: 0.5 }),
        shared,
        node('after', 'gain', { gain: 0.5 }),
        node('outShared', 'output'),
        ...extra,
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>pre.in', 'pre.out>x.in', 'x.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in', 'amp.out>snd.in', 'snd.out>d.in', 'd.out>after.in', 'after.out>outShared.in', ...wires],
    )
  }
  const notes = (blocks: Array<readonly [number, number, number?]>): TwinEvent[] => blocks.map(([block, pitch, velocity]) => (velocity === undefined ? { block, kind: 'noteOff', pitch } : { block, kind: 'noteOn', pitch, velocity }))
  for (const [label, x] of [['a resonant filter', ['filter', { cutoff: 1200, resonance: 8 }]], ['a comb', ['comb', { feedback: 0.9 }]], ['a gain', ['gain', { gain: 0.8 }]]] as const) {
    const patch = voice(x)
    // Two notes, two lanes; the voice gain off and on; the shared delay's reader off and on (the voice send dormant in every copy).
    cells.push({
      family: 'instrument',
      name: `${label} in two voices of two lanes, g and the shared reader switched, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: at(90, frames),
      voices: { count: 3, lanes: 2 },
      events: [...notes([[at(1, frames), 45, 0.8], [at(4, frames), 52, 0.5]]), setAt(at(10, frames), 'g', 0), setAt(at(14, frames), 'after', 0), setAt(at(30, frames), 'g', 1), setAt(at(40, frames), 'after', 1), ...notes([[at(60, frames), 45], [at(62, frames), 52]])],
      kinds: ['instrument', 'voices', 'lanes', 'shared', 'stateful backward'],
    })
    // Mono: note changes while g is off and when it comes back.
    cells.push({
      family: 'instrument',
      name: `${label}, mono note changes around g off and on, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: at(80, frames),
      voices: { count: 1, lanes: 1, mode: 'mono' },
      events: [...notes([[at(1, frames), 45, 0.8], [at(12, frames), 48, 0.8], [at(22, frames), 52, 0.8], [at(31, frames), 55, 0.8], [at(70, frames), 55]]), setAt(at(8, frames), 'g', 0), setAt(at(30, frames), 'g', 1)],
      kinds: ['instrument', 'mono', 'stateful backward'],
    })
    // Steals: three notes on two voices, g off before the third.
    cells.push({
      family: 'instrument',
      name: `${label}, three notes on two voices (a steal), g off and on, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: at(70, frames),
      voices: { count: 2, lanes: 1 },
      events: [...notes([[at(1, frames), 45, 0.8], [at(3, frames), 52, 0.8], [at(20, frames), 57, 0.8]]), setAt(at(10, frames), 'g', 0), setAt(at(30, frames), 'g', 1)],
      kinds: ['instrument', 'steal', 'stateful backward'],
    })
    // A part dormant when its voice ends, the voice idle (an install meanwhile, or not), the next note from silence.
    for (const install of [false, true]) {
      const loose = voice(x, [node('loose', 'lfo')], ['note.pitch>loose.param:rate'])
      cells.push({
        family: 'instrument',
        name: `${label} dormant at its voice's end, the voice idle${install ? ', an install' : ''}, the next note, blocks of ${frames}`,
        graph: 'instrument',
        versions: install ? [patch, loose] : [patch],
        frames,
        blocks: at(140, frames),
        voices: { count: 1, lanes: 1 },
        events: [...notes([[at(1, frames), 45, 0.8], [at(30, frames), 45]]), setAt(at(10, frames), 'g', 0), ...(install ? [{ block: at(90, frames), kind: 'install' as const, version: 1 }] : []), setAt(at(96, frames), 'g', 1), ...notes([[at(100, frames), 45, 0.8]])],
        kinds: ['instrument', 'voice from silence', ...(install ? ['install'] : []), 'stateful backward'],
      })
    }
  }
  // Velocity layers by `active` bound to velocity, each a filter (or a gain) on its oscillator, an LFO of its layer on the filter's cutoff
  // (the gain's level); a lane switch.
  for (const layered of ['filter', 'gain'] as const) {
  const part = (cutoff: number): [string, Record<string, number>] => (layered === 'filter' ? ['filter', { cutoff, resonance: 4 }] : ['gain', { gain: 0.8 }])
  const param = layered === 'filter' ? 'cutoff' : 'gain'
  const layers = flatGraph(
    [
      node('note', 'note'),
      node('cA', 'compare'),
      node('cB', 'compare', { a: 0.5 }),
      node('cL', 'compare', { b: 0 }),
      node('oscA', 'oscillator', { waveform: 0 }),
      node('fA', ...part(1200)),
      node('lA', 'lfo', { rate: 3 }),
      node('oscB', 'oscillator', { waveform: 0 }),
      node('fB', ...part(800)),
      node('lB', 'lfo', { rate: 5 }),
      node('lane', 'gain', { gain: 0.5 }),
      node('env', 'envelope', { attack: 0.005, decay: 0.05, sustain: 0.8, release: 0.05 }),
      node('amp', 'gain', { gain: 0.1 }),
      node('out', 'output'),
    ],
    [
      'note.velocity>cA.a',
      'note.velocity>cB.param:b',
      'note.lane>cL.a',
      'note.pitch>oscA.param:pitch',
      'oscA.out>fA.in',
      'fA.out>amp.in',
      `lA.out>fA.param:${param}@0.05`,
      'cA.out>oscA.param:active',
      'cA.out>fA.param:active',
      'note.pitch>oscB.param:pitch',
      'oscB.out>fB.in',
      'fB.out>amp.in',
      `lB.out>fB.param:${param}@0.05`,
      'cB.out>oscB.param:active',
      'cB.out>fB.param:active',
      'fA.out>lane.in',
      'lane.out>amp.in',
      'cL.out>lane.param:active',
      'note.gate>env.gate',
      'env.out>amp.cv',
      'amp.out>out.in',
    ],
  )
  cells.push({
    family: 'instrument',
    name: `velocity layers (a ${layered} each) by active bound to velocity, a lane switch, two notes on two layers, blocks of ${frames}`,
    graph: 'instrument',
    versions: [layers],
    frames,
    blocks: at(60, frames),
    voices: { count: 2, lanes: 2 },
    events: [...notes([[0, 45, 0.8], [0, 52, 0.3], [at(40, frames), 45], [at(40, frames), 52]])],
    kinds: ['instrument', 'velocity layers', 'lanes'],
  })
  }
  return cells
}

/**
 * A voice reused from silence whose part was dormant when its last note ended, behind a free-running saw (no tail, not reset: it runs on
 * from its old phase, its first frame near full scale): a comb and a resonant filter in the voice (a delay is `shared`, so it is never in
 * a voice: the shared stage does not start from silence). The part's reader off while the note sounds, the note ended, the voice idle, the
 * reader on, the next note; and the same with the reader on again before the note ended (the part ran to the end: no wake, no fade), and
 * a voice that never played taking the next note. In timings of 128 frames, scaled for the block length (`at`).
 */
export const voiceStartCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const parts: ReadonlyArray<readonly [string, string, Record<string, number>]> = [
    ['a comb', 'comb', { feedback: 0.9 }],
    ['a resonant filter', 'filter', { cutoff: 1200, resonance: 12 }],
  ]
  const short = frames === 1
  for (const [label, type, params] of parts) {
    const patch = flatGraph(
      [
        node('note', 'note'),
        node('osc', 'oscillator', { waveform: 1 }),
        node('x', type, params),
        node('g', 'gain', { gain: 0.1 }),
        node('env', 'envelope', { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 }),
        node('amp', 'gain'),
        node('out', 'output'),
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'x.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    // Blocks of 128 frames: the note at 1, the reader off at 6 (the part dormant from about 9), the note off at 12, the voice idle by
    // about 20 (its release and 50 ms under −80 dB), the reader on at 40, the next note at 44. At blocks of one frame, the same in frames.
    const t = (blocks128: number): number => (short ? blocks128 * 128 : at(blocks128, frames))
    const notes = (on: number, off: number, again: number): TwinEvent[] => [
      { block: t(on), kind: 'noteOn', pitch: 45, velocity: 0.8 },
      { block: t(off), kind: 'noteOff', pitch: 45 },
      { block: t(again), kind: 'noteOn', pitch: 45, velocity: 0.8 },
    ]
    const length = t(56)
    cells.push({
      family: 'instrument',
      name: `${label} dormant at its voice's end behind a free-running saw, the voice reused from silence, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: length,
      voices: { count: 1, lanes: 1 },
      events: [...notes(1, 12, 44), setAt(t(6), 'g', 0), setAt(t(40), 'g', 1)],
      kinds: ['instrument', 'voice from silence', 'voice start after dormancy', 'stateful backward', ...(short ? ['blocks of 1'] : [])],
    })
    if (short) continue
    cells.push({
      family: 'instrument',
      name: `${label} awake at its voice's end (its reader back before the note ended), the voice reused, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: length,
      voices: { count: 1, lanes: 1 },
      events: [...notes(1, 14, 44), setAt(t(4), 'g', 0), setAt(t(10), 'g', 1)],
      kinds: ['instrument', 'voice from silence', 'stateful backward'],
    })
    cells.push({
      family: 'instrument',
      name: `${label} dormant at one voice's end, a voice that never played takes the next note, blocks of ${frames}`,
      graph: 'instrument',
      versions: [patch],
      frames,
      blocks: length,
      voices: { count: 2, lanes: 2 },
      events: [{ block: t(1), kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: t(2), kind: 'noteOn', pitch: 52, velocity: 0.8 }, setAt(t(6), 'g', 0), { block: t(12), kind: 'noteOff', pitch: 45 }, { block: t(12), kind: 'noteOff', pitch: 52 }, setAt(t(40), 'g', 1), { block: t(44), kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: t(44), kind: 'noteOn', pitch: 52, velocity: 0.8 }, { block: t(46), kind: 'noteOn', pitch: 57, velocity: 0.8 }],
      kinds: ['instrument', 'voice from silence', 'voice start after dormancy', 'lanes', 'stateful backward'],
    })
  }
  return cells
}

/**
 * A voice started twice before its first render, a part dormant at the voice's last end: two note-ons of one key at one frame on a mono
 * voice, and a chord that steals a voice which never rendered (one voice and its spares: the chord's second note cuts the first, whose
 * voice has rendered nothing). Each must render as the same cell started once (`sameAs`).
 */
export const doubleStartCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  for (const [label, type, params] of [['a comb', 'comb', { feedback: 0.9 }], ['a resonant filter', 'filter', { cutoff: 1200, resonance: 12 }]] as const) {
    const patch = flatGraph(
      [
        node('note', 'note'),
        node('osc', 'oscillator', { waveform: 1 }),
        node('x', type, { ...params }),
        node('g', 'gain', { gain: 0.1 }),
        node('env', 'envelope', { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 }),
        node('amp', 'gain'),
        node('out', 'output'),
      ],
      ['note.pitch>osc.param:pitch', 'osc.out>x.in', 'x.out>g.in', 'g.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in'],
    )
    const t = (blocks128: number): number => at(blocks128, frames)
    const before: TwinEvent[] = [{ block: t(1), kind: 'noteOn', pitch: 45, velocity: 0.8 }, setAt(t(6), 'g', 0), { block: t(12), kind: 'noteOff', pitch: 45 }, setAt(t(40), 'g', 1)]
    const shapes: ReadonlyArray<readonly [string, 'mono' | 'poly', TwinEvent[], TwinEvent[]]> = [
      ['a mono voice, one key struck twice at one frame', 'mono', [{ block: t(44), kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: t(44), kind: 'noteOn', pitch: 45, velocity: 0.8 }], [{ block: t(44), kind: 'noteOn', pitch: 45, velocity: 0.8 }]],
      ['a chord stealing a voice that never rendered', 'poly', [{ block: t(44), kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: t(44), kind: 'noteOn', pitch: 52, velocity: 0.8 }], [{ block: t(44), kind: 'noteOn', pitch: 52, velocity: 0.8 }]],
    ]
    for (const [shape, mode, twice, once] of shapes) {
      const base = `${label} dormant at its voice's end, ${shape}`
      const common = { family: 'instrument', graph: 'instrument' as const, versions: [patch], frames, blocks: t(60), voices: { count: 1, lanes: 1, mode } }
      // The mono voice struck twice equals the same voice struck once (its saw runs on from its phase in both). A steal of a voice that
      // never rendered resets the copy, its oscillator included: it equals a new instrument's single note, from that note on.
      const partner = mode === 'mono' ? `${base}: started once, blocks of ${frames}` : `${base}: a new instrument's single note, blocks of ${frames}`
      cells.push({ ...common, name: partner, events: mode === 'mono' ? [...before, ...once] : once, kinds: ['instrument', 'voice from silence', ...(mode === 'mono' ? ['voice start after dormancy', 'stateful backward'] : ['a new instrument\'s note'])] })
      cells.push({ ...common, name: `${base}: started twice before its first render, blocks of ${frames}`, events: [...before, ...twice], kinds: ['instrument', 'voice from silence', 'started twice before rendering', 'stateful backward'], sameAs: partner, sameFrom: mode === 'mono' ? 0 : t(44) })
    }
  }
  return cells
}

/**
 * An install over an idle voice whose kept filter had a forward count running: a filter (a tail of about 110 blocks) after an oscillator
 * stored off, never fed, so it counts from its voice's start; the note short, the voice idle before the count ends; an install of the same
 * patch, of the patch with a loose node, or none; the next note, the oscillator switched on 80 blocks into it (inside a count from the new
 * note, past one carried from the last). Each install must render as none (`sameAs`).
 */
export const idleInstallCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const nodes = [
    node('note', 'note'),
    node('osc', 'oscillator', { waveform: 1, [ACTIVE_PARAM]: 0 }),
    node('f', 'filter', { cutoff: 200, resonance: 20 }),
    node('env', 'envelope', { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 }),
    node('amp', 'gain', { gain: 0.1 }),
    node('out', 'output'),
  ]
  const wires = ['note.pitch>osc.param:pitch', 'osc.out>f.in', 'f.out>amp.in', 'note.gate>env.gate', 'env.out>amp.cv', 'amp.out>out.in']
  const patch = flatGraph(nodes, wires)
  const loose = flatGraph([...nodes, node('loose', 'lfo')], wires)
  const t = (blocks128: number): number => at(blocks128, frames)
  const events: TwinEvent[] = [{ block: t(1), kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: t(4), kind: 'noteOff', pitch: 45 }, { block: t(70), kind: 'noteOn', pitch: 45, velocity: 0.8 }, setAt(t(150), 'osc', 1)]
  const noneName = `a filter counting forward when its voice ended, no install, the next note, blocks of ${frames}`
  const common = { family: 'instrument', graph: 'instrument' as const, frames, blocks: t(180), voices: { count: 1, lanes: 1 } }
  cells.push({ ...common, name: noneName, versions: [patch], events, kinds: ['instrument', 'forward', 'voice from silence', 'forward count at a voice start'] })
  for (const [label, version] of [['the same patch', patch], ['the patch with a loose node', loose]] as const) {
    cells.push({ ...common, name: `a filter counting forward when its voice ended, an install of ${label} while the voice is idle, the next note, blocks of ${frames}`, versions: [patch, version], events: [...events, { block: t(60), kind: 'install', version: 1 }], kinds: ['instrument', 'forward', 'install', 'voice from silence', 'forward count at a voice start', 'install over an idle voice'], sameAs: noneName })
  }
  return cells
}

/** The voice of the "as a new voice" cells: the note's envelope is the source (no free-running phase), into `x` (inside a use `u` where asked), into a gain. */
const enveloped = (x: readonly [string, Record<string, number>], options: { readonly inUse?: boolean; readonly xOff?: boolean; readonly useOff?: boolean; readonly gOff?: boolean; readonly readers?: 'g' | 'g2' | 'both' } = {}): Nested => {
  const id = options.inUse === true ? 'u/x' : 'x'
  const readers = options.readers ?? 'g'
  return flatGraph(
    [
      node('note', 'note'),
      node('env', 'envelope', { attack: 0.002, decay: 0.05, sustain: 0.8, release: 0.02 }),
      node(id, x[0], { ...x[1], ...(options.xOff === true ? { [ACTIVE_PARAM]: 0 } : {}) }),
      node('g', 'gain', { gain: 0.1, ...(options.gOff === true ? { [ACTIVE_PARAM]: 0 } : {}) }),
      node('g2', 'gain', { gain: 0.1, [ACTIVE_PARAM]: 0 }),
      node('d', 'gain', { gain: 0.05 }),
      node('out', 'output'),
    ],
    [
      'note.gate>env.gate',
      `env.out>${id}.in`,
      'env.out>d.in',
      'd.out>out.in',
      ...(readers === 'g' || readers === 'both' ? [`${id}.out>g.in`, 'g.out>out.in'] : []),
      ...(readers === 'g2' || readers === 'both' ? [`${id}.out>g2.in`, 'g2.out>out.in'] : []),
    ],
    options.inUse === true && options.useOff === true ? { u: { active: 0 } } : {},
  )
}

const ENVELOPED_PARTS: ReadonlyArray<readonly [string, readonly [string, Record<string, number>]]> = [
  ['a resonant filter', ['filter', { cutoff: 1200, resonance: 12 }]],
  ['a comb', ['comb', { feedback: 0.9 }]],
]

/**
 * Dormant, then gated, at a voice's end: `x` (a resonant filter, a comb), its reader `g` off while the note sounds (x dormant), then the use
 * around it (or x's own switch) off, the note off, the voice idle; `g` on, and the use (or the switch) on before the next note (read on in
 * its first block) or some blocks into it. At the start from silence x is reset with no fade (it was dormant in the last block the copy
 * rendered, whatever else held it); a later wake by the use or the switch is that reason's, with no dormancy wake. The note's envelope is
 * the source, so each equals a new instrument's note with the same switches from the note on (`sameAs`).
 */
export const gatedStartCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const t = (blocks128: number): number => at(blocks128, frames)
  for (const [label, x] of ENVELOPED_PARTS) {
    for (const by of ['use', 'own switch'] as const) {
      const target = by === 'use' ? 'u' : 'u/x'
      for (const when of ['in its first block', 'some blocks into the note'] as const) {
        const late = when === 'some blocks into the note'
        const name = `${label} dormant, then off by its ${by}, at its voice's end; the ${by} on ${when}, blocks of ${frames}`
        const partner = `${name}: a new instrument's note`
        const events: TwinEvent[] = [
          { block: t(1), kind: 'noteOn', pitch: 45, velocity: 0.8 },
          setAt(t(6), 'g', 0),
          setAt(t(12), target, 0),
          { block: t(16), kind: 'noteOff', pitch: 45 },
          setAt(t(50), 'g', 1),
          ...(late ? [] : [setAt(t(50), target, 1)]),
          { block: t(54), kind: 'noteOn', pitch: 45, velocity: 0.8 },
          ...(late ? [setAt(t(62), target, 1)] : []),
          { block: t(70), kind: 'noteOff', pitch: 45 },
        ]
        const common = { family: 'instrument', graph: 'instrument' as const, frames, blocks: t(80), voices: { count: 1, lanes: 1 } }
        cells.push({ ...common, name: partner, versions: [enveloped(x, { inUse: true, ...(late ? (by === 'use' ? { useOff: true } : { xOff: true }) : {}) })], events: [{ block: t(54), kind: 'noteOn', pitch: 45, velocity: 0.8 }, ...(late ? [setAt(t(62), target, 1)] : []), { block: t(70), kind: 'noteOff', pitch: 45 }], kinds: ['instrument', 'a new instrument\'s note'] })
        cells.push({ ...common, name, versions: [enveloped(x, { inUse: true })], events, kinds: ['instrument', 'voice from silence', 'dormant then gated at a voice\'s end', 'stateful backward'], sameAs: partner, sameFrom: t(54) })
      }
    }
  }
  return cells
}

/**
 * An install between a note-on and that voice's first render (`afterEvents`): patch A has `x` unheard (or read only by `g2`, off), B hears
 * it through `g`; a voice that never played and one that played before with `x` dormant at its end; an install that takes away the use
 * around a node dormant at the voice's end; one that changes nothing of the copy. Each equals a new instrument of the installed patch given
 * the same note, from the note on (`sameAs`; the envelope is the source).
 */
export const installAtStartCells = (frames: number): TwinCell[] => {
  const cells: TwinCell[] = []
  const t = (blocks128: number): number => at(blocks128, frames)
  const common = { family: 'instrument', graph: 'instrument' as const, frames, voices: { count: 1, lanes: 1 } }
  const played: TwinEvent[] = [{ block: t(1), kind: 'noteOn', pitch: 45, velocity: 0.8 }, setAt(t(6), 'g', 0), { block: t(12), kind: 'noteOff', pitch: 45 }, setAt(t(46), 'g', 1)]
  const pair = (name: string, a: Nested, b: Nested, history: readonly TwinEvent[], note: number, partnerB: Nested = b): void => {
    const partner = `${name}: a new instrument of the installed patch`
    const tail: TwinEvent[] = [{ block: note, kind: 'noteOff', pitch: 45 }]
    cells.push({ ...common, name: partner, versions: [partnerB], blocks: note + t(24), events: [{ block: note, kind: 'noteOn', pitch: 45, velocity: 0.8 }, ...tail.map((event) => ({ ...event, block: note + t(14) }))], kinds: ['instrument', 'a new instrument\'s note'] })
    cells.push({
      ...common,
      name,
      versions: [a, b],
      blocks: note + t(24),
      events: [...history, { block: note, kind: 'noteOn', pitch: 45, velocity: 0.8 }, { block: note, kind: 'install', version: 1, afterEvents: true }, ...tail.map((event) => ({ ...event, block: note + t(14) }))],
      kinds: ['instrument', 'install', 'install between a note-on and its first render', ...(history.length > 0 ? ['voice from silence', 'stateful backward'] : [])],
      sameAs: partner,
      sameFrom: note,
    })
  }
  for (const [label, x] of ENVELOPED_PARTS) {
    // A never played, x unheard; B hears it.
    pair(`${label} unheard, a note, an install hearing it before the voice renders, a voice that never played, blocks of ${frames}`, enveloped(x, { readers: 'g2' }), enveloped(x, { readers: 'both' }), [], t(2))
    // Played before, x dormant at its end (read only by g, off then); B hears it through g2 too (stored off, so the same).
    pair(`${label} dormant at its voice's end, a note, an install before the voice renders, blocks of ${frames}`, enveloped(x, { readers: 'g' }), enveloped(x, { readers: 'both' }), played, t(50))
  }
  const [label, x] = ENVELOPED_PARTS[1] as (typeof ENVELOPED_PARTS)[number]
  // An install that takes away the use around x, dormant at the voice's end (x a new node in the new patch: its flat id changes).
  pair(`${label} in a use, dormant at its voice's end, a note, an install taking the use away before the voice renders, blocks of ${frames}`, enveloped(x, { inUse: true }), enveloped(x), played, t(50))
  // One that changes nothing of the copy (a loose node added), the voice played before and never played.
  const loose = (nested: Nested): Nested => ({ patch: { ...nested.patch, nodes: [...nested.patch.nodes, { id: 'loose', type: 'lfo', x: 0, y: 0, params: {} }] }, modules: nested.modules })
  pair(`${label} dormant at its voice's end, a note, an install changing nothing of the voice before it renders, blocks of ${frames}`, enveloped(x), loose(enveloped(x)), played, t(50))
  pair(`${label}, a note on a voice that never played, an install changing nothing of the voice before it renders, blocks of ${frames}`, enveloped(x), loose(enveloped(x)), [], t(2))
  return cells
}

/** Every family at blocks of 128 and 37, and a few at blocks of 1 (a frame a block: every frame of a fade is a block edge). */
export const allCells = (): TwinCell[] => [
  ...[128, 37].flatMap((frames) => [...backwardCells(frames), ...chainCells(frames), ...useCells(frames), ...bypassCells(frames), ...forwardCells(frames), ...analysisCells(frames), ...installCells(frames), ...instrumentCells(frames), ...voiceStartCells(frames), ...doubleStartCells(frames), ...idleInstallCells(frames), ...gatedStartCells(frames), ...installAtStartCells(frames), ...statelessCells(frames, 20)]),
  ...shortCells(),
  ...voiceStartCells(1),
]

/** Blocks of one frame: a short part read by a switched gain, back at every few frames of its reader's fade; stateless graphs. */
export const shortCells = (): TwinCell[] => {
  const cells: TwinCell[] = []
  for (const [label, type, params] of STATEFUL.filter(([, t, p]) => t === 'comb' || (t === 'delay' && p.time === 0.003 && p.feedback === 0.5))) {
    const patch = flatGraph([node('in', 'trackIn'), node('x', type, params), node('g', 'gain'), node('o', 'trackOut')], ['in.out>o.in', 'in.out>x.in', 'x.out>g.in', 'g.out>o.in'])
    for (const back of [60, 239, 240, 241, 400]) {
      cells.push({ family: 'backward', name: `${label}, g off at frame 1100, on ${back} frames later, blocks of 1`, graph: 'fx', versions: [patch], frames: 1, blocks: 1100 + back + 900, events: [setAt(1100, 'g', 0), setAt(1100 + back, 'g', 1)], kinds: ['stateful backward', 'blocks of 1', type] })
    }
  }
  cells.push(...statelessCells(1, 3, 12))
  return cells
}
