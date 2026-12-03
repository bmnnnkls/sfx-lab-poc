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
 * The twin of I4b steps 6 and 7 (REPORT-i4b-dormancy section 6, option C; ADR-0008 rules 4 to 10; the I4b Design's "Dormancy", "Sleep",
 * "When a switch takes effect", "What a part that is not running leaves behind", "Installs and switches"): an oracle for dormancy and for
 * the stop by silence (forward dormancy and sleep, one mechanism from step 7) that states the rules at the one place they are simple, each
 * node's own boundary, and shares no code with the mechanism under test.
 *
 * For a cell (a patch, its versions an install adopts, a schedule of sets, curves, notes and installs, a block length, and for an insert
 * graph the input it is fed):
 *
 * * **The walked render**: the engine as it is, compiled with the walks (`dormancy: 'walk'`). Every instance's `process` is counted per
 *   block, and after every block (after an adopt, where one comes) each switch's state is read through what `switch.ts` exports (`passing`,
 *   `SWITCH_STATE` and its states), each use's as its stand-in's, and each stage copy's clock (`Snap`).
 * * **The schedule** (`Schedule`), in two halves. *Backward* (`backwardBlock`): a walk of this file's own, over the patch's wires and the
 *   node definitions' ports (`Structure`, from `flattenScopes`: never the plan's lists), reads the walked run's switch states block by
 *   block and says which node copies no running reader reads. *By silence* (`silenceTurn`): as the stage's order reaches a node in the
 *   twin's own render, the state of each buffer it reads (running, or silent and why: stopped or quiet) is worked out from what its
 *   producer did in that block and from the entries' levels (the input the cell feeds an insert graph; a voice→shared boundary's frames as
 *   the twin's own voices wrote them), and the node's count against its tail, from the definition's `tailSeconds` at the values the
 *   twin's node holds, says whether it takes its turn. The walked run's counters must agree with the whole schedule exactly
 *   (`compareSchedule`).
 * * **The twin render**: the same cell compiled with `dormancy: 'off'` (nothing skipped by the engine, not even what no sink reads, no
 *   scan), in which this file wraps every instance's `process` and `reset` and every parameter table's `run`, `commit` and `blend`
 *   (`twinRender`). In a block the schedule says a node copy does not take its turn, its tables and `process` do not run and its outputs
 *   are zeros; at the block it takes its turn again it is reset where the rule says, its tables start from their sources' frame 0, and
 *   after a backward dormancy its audio inputs come in over one fade.
 * * **The comparison**: the twin's outputs against the walked one's, within 1e-6 in every block (`compareAudio`).
 *
 * The backward half is settled for a block before it runs; the half by silence is settled inside the block, in the stage's order, so the
 * schedule is made while the twin renders (`oracle`); `renderTwin` renders a schedule already made, for the twin's own mutations.
 *
 * The rules the schedule and the twin follow are stated where they are used (`backwardBlock`, `silenceTurn`, `twinRender`); the readings
 * the documents leave open are listed at `READINGS`.
 */

export const RATE = 48000
const SAMPLES = new SampleBank()

/** The 110 Hz sine at −20 dBFS, coming up over its first 1024 frames on a raised cosine (`module-scopes.test.ts`'s): no step at frame 0. */
const ONSET = 1024
export const sine = (n: number): number => Math.fround(0.1 * Math.sin((2 * Math.PI * 110 * n) / RATE) * (n >= ONSET ? 1 : 0.5 - 0.5 * Math.cos((Math.PI * n) / ONSET)))

/**
 * The readings this oracle takes where the documents leave a timing or a case open (each in the report too). "Block f" is the block whose
 * first frame is at the stage copy's clock f; "its turn" is the node's sums, tables and `process` in a block.
 *
 * 1. A node whose own switch fades (entering or leaving) is never taken away by the backward walk and is not stopped by silence: it runs
 *    to its fade's end, woken for it if it was dormant (the plan's walk condition, which option C keeps). A use's fade around it does not
 *    keep it awake: that fade is at the use's boundary. The count of rule 12 runs on meanwhile. The alternative (stopped at once, the
 *    fade settled) would need the twin to settle a switch of the engine's.
 * 2. Dormancy and the stop by silence are reasons only while the node's own switch and the uses around it would let it run ("dormant: on
 *    but idle"). A wake is judged once, at the block w the node next takes its turn (the coordinator's rulings of 2026-11-28 on the fade):
 *    * **The reset.** A node that keeps its input and has an audio input wired is reset if backward dormancy or silence kept it from a
 *      turn at any block since its last one, whatever else held and whatever went last. Any other node: rule 6 as it stands where
 *      backward dormancy held (`wake: 'reset'`, or a tail and an absence longer than it), reading 17 where only silence did.
 *    * **The fade.** Such a node takes rule 4's input fade, from block w's first frame, when backward dormancy kept it from its turn in
 *      block w − 1 (it was reached there, its switch and its uses letting it run, and no running reader read it), whatever its inputs'
 *      buffers were in that block: its input may have run on, and a feeder that was dormant with it resumes mid-signal. It has no fade
 *      when only silence kept it from its turn in block w − 1, though backward dormancy held at a block before: what arrives then
 *      starts from silence. So a wake by silence alone has none; nor has a wake in a block its own switch or a use brings it back in
 *      after dormancy has ended (that fade is the switch's).
 * 3. The wake fade's gain at the k-th frame from the wake block's frame 0 is (1 − cos(π·(k + 1)/F))/2, F the node's `fadeMs` in frames
 *    (at least 1): the switch's own fade moves its level before it reads the gain, so its first frame is one frame into the fade.
 * 4. A voice that starts from silence (a copy that renders after a block it did not) has a first block, and a first block has no fade
 *    (ADR-0008 rule 1): it runs every part not switched off. A node that did not take its turn in the last block the copy rendered by
 *    dormancy or by silence (in the schedule, whatever else held it then: a use's gate, its own switch) is reset there, with no fade: one
 *    that keeps its input and has an audio input wired always, any other by rule 6 as it stands with any absence counted (a tail, or
 *    `wake: 'reset'`); nothing carries "was dormant" or "was stopped by silence" past the start, so a later wake of such a node by its
 *    use or its switch is that reason's. A voice started twice before it renders starts once; a stolen voice's part dormant when its
 *    fade ended counts as dormant at that copy's next start. A count of rule 12 does not run through the start: it starts again at the
 *    start's first block if the inputs are silent there, and "a table moved in its last turn" is forgotten. Every node of the copy is
 *    no longer fed there (reading 13), reset or not: the voice ended below −80 dB, so nothing is left to ring out, and a node fed in the
 *    last note (the other velocity layer's switchless filter, still counting when the voice ended) runs the first block and no other.
 *    (The owner's rule of 2026-11-28 for dormancy, taken for silence as it stands.)
 * 5. A voice→shared boundary's target is an entry (decision 12): a shared node's wire from a voice node is quiet in a block the scan finds
 *    the target quiet, and running in any other, whatever the voice producers' own states (a voice whose every part is stopped, or no
 *    voice at all, leaves a quiet target, never a stopped one: rule 9, not rule 8, in the shared stage). The twin reads the target's
 *    frames at its reader's own unfaded input views, in its own render (the voices written, the sanitizing done, before the shared
 *    stage's nodes), so only a boundary that is its reader's port's one source is generated. A `newest` boundary into an audio input is
 *    not generated.
 * 6. A node an install made new is read as in a first block: it runs in the install's first block and counts as a reader there.
 * 7. An install's fade of the inputs of a node that does not take its turn (dormant, or stopped by silence) comes to rest (as for an off
 *    node, `settleOffFade`'s rule).
 * 8. A use's bypass (its pairs passed while it is off) is not generated: whether its pass reads its input's outer sources while nothing
 *    reads its output is not stated; nor which state its paired output has before the twin can see the use's pass.
 * 9. A binding whose source can stop while its reader runs is not generated (a binding from a node that can stop by silence): rule 5's
 *    hold and blend back are the switch's (step 2), and the twin, at the node's boundary, does not model a reader's binding. A modulator
 *    only a node that can stop by silence reads never stops for it (reading 10), so it is generated on a binding as on a route or a `cv`
 *    input.
 * 10. **The backward walk and a node stopped by silence** (the owner's rule of 2026-11-29). Such a node keeps listening on everything it
 *    reads: for the walk it is a reader like a running one, at its audio inputs and at its parameters (a binding, a route, a `cv`, gate
 *    or pitch input) alike. Nothing upstream goes dormant because of it, so an LFO or an envelope only it reads runs on while it is
 *    stopped, an entry node (*Track in*) whose only reader sleeps runs on, a feeder that is itself stopped by silence is not made
 *    dormant as well, and a voice node read through a boundary by a sleeping shared node runs on in every copy. No walk follows a stop
 *    or a wake by silence: the walk reads the switches and the uses alone.
 * 11. **First blocks.** In a copy's first block (the render's first, a voice's from silence) and in the block a node is made new by an
 *    install (and, for the nodes it keeps, reading 24), nothing is stopped by silence (ADR-0008 rule 10: every part not switched off
 *    runs there). The buffers' states, the count and "fed" (reading 13) are kept there as in any block: a count can start in a first
 *    block, and the first stop is in the second.
 * 12. **The count, block-exact, against a deadline.** As the order reaches N in block f: if every wired audio input is silent and no
 *    count runs, the count starts at s = f. Its deadline is D = s + T_max, T_max the longest tail over the count: T at its start, and
 *    after any turn whose held values changed (a set, a curve or a table alike; each parameter's value at that turn's last frame; its
 *    switch's own `active` excluded), the larger of T_max and T from the values then. A longer tail moves D out, a shorter one never
 *    pulls it in, and D is always measured from s. N takes its turn while f < D, and past D while reading 23's check finds its last
 *    turn loud. T is the node's `tailSeconds` in frames, rounded up, the longest over its channels' instances, the gap not added (a
 *    delay's tail already holds its first return), from the values N holds;
 *    at or over the cap (`MAX_TAIL_SECONDS`, read from the current values) it never stops. A node with no `tailSeconds` has T = 0: its
 *    first all-silent block is the first it does not run. The count is cleared in a block one input is not silent, at a voice's start
 *    (reading 4), in a block the node is kept from its turn by another reason (its own switch, a use, backward dormancy: the owner's rule
 *    of 2026-11-29), and under a quiet cause by a turn in which a table moved (reading 14); it starts again at the node's next all-silent
 *    turn. Frozen time rings nothing out: a delay whose input stopped, then switched off for less than its tail (so its switch does not
 *    reset it) and on again, resumes its line and rings it out in full from its first turn back. An install keeps a kept node's count.
 * 23. **Verify before stopping** (the owner's rule of 2026-11-29; numbered last, read beside 12). As the order reaches N in a block f in
 *    which it would stop at its deadline (reading 12: fed, f ≥ D), it stops only if its last turn was a counted one (taken inside the
 *    running count, so with every wired audio input silent) and that turn's output was under −80 dBFS: |x| < 1e-4 at every frame of
 *    every channel of every output it writes (`STOP_CHECK`), read from the twin's own render as its `process` left them, never from the
 *    engine's. Otherwise it takes its turn in f and asks again at its next. A node with no counted turn behind it stops as reading 12
 *    says: never fed (reading 13), a tail of 0, or a deadline already passed in the count's first block. A node silence has stopped
 *    stays stopped (reading 15): the check is asked only of one still taking its turns.
 * 25. **At rest** (the owner's rule of 2026-12-03; numbered last, read beside 12 and 23). Where N would stop in block f by readings 12, 13
 *    and 23 (fed or not, its first all-silent block included), it stops only if every instance of it that answers `atRest` says it is, as
 *    the twin's own render left it; an instance without the question is. Otherwise it takes its turn in f, a counted one, and is asked
 *    again at its next. Asked of no other absence (a switch, a use, backward dormancy), nor of a node silence has stopped.
 * 24. **The block after an install's adopt** (the owner's rule of 2026-11-29; numbered last, read beside 11, which it extends from a
 *    node an install made new to the nodes it keeps). In the first block an install's version renders in, nothing stops by silence in
 *    that stage copy: a node that counts only counts there (its count starts there if none runs, and a running one is not restarted,
 *    only not ended); its deadline, reading 23's check and the stop are asked again from the next block. A node silence had stopped
 *    before stays stopped. (The engine hands the kept nodes new, zeroed buffers at the adopt: read as quiet, they let the check stop a
 *    filter still ringing at −64.4 dBFS.)
 * 13. **Never fed.** N is "fed" from a turn in which one of its wired audio inputs is not silent, until its state is next reset (when it
 *    is built, and whenever `reset()` is called on an instance of it: a wake's, a voice's start, the switch's own rule 6, a stolen
 *    voice's reset) or its copy next starts from silence (reading 4), reset there or not. Not fed, N stops in the first block (not a
 *    first block, reading 11) all its inputs are silent, whatever T below the cap. A tail at the cap never stops, fed or not; under a
 *    quiet cause a table that moved keeps a node that was never fed awake too.
 * 14. **"A table moved in its last turn"**: in that turn one of N's tables of a parameter declared at audio rate handed the node a
 *    buffer for the block, pinned at its range's end or not (the engine hands one wherever a source moves in the block), or one of a
 *    block-rate parameter left a held value after the turn that differs from the one before it (a jump at a wake's start from frame 0
 *    included). An audio-rate table that hands no buffer has not moved, whatever its value did (no such step is generated). A bound
 *    knob held still, a set or a curve on a parameter with no table, a `cv` input: none is a table that moves. Under a quiet cause
 *    (rule 9) a turn in which a table moved keeps N awake for its next turn and no tail is worked out for it: the count is cleared, and
 *    at the first turn after that ends with its tables still the count starts again, s = that block, D = s + T(the values after that
 *    turn). Under rule 8 a moving table moves T_max (reading 12) but not s. A set or a curve on a parameter that also has a table is
 *    not generated (decision 20 does not say whether its ramp is a table that moved).
 * 15. **The cause, carried.** A buffer's state is read in each block from what its producer did in that block: written by a producer that
 *    took its turn, running (leaving included; a switchless math node's output too); a producer that is off, inside a use that is off,
 *    dormant or not heard, stopped; a producer stopped by silence, quiet if one of its own wired audio inputs is quiet in this block,
 *    else stopped. An input that sums several wires is silent when all are, and quiet when one is. A node off and passing its bypass
 *    pairs (first read included): its paired outputs running whatever its input, its other outputs stopped. Once stopped by silence, N
 *    stays stopped until one of its wired audio inputs is not silent: the moving-table rule is asked only of a node still taking its
 *    turns.
 * 16. **The scan.** An insert graph's entry node's output (*Track in*, *Return in*, *Group in*, *Master in*) is quiet in a block in which
 *    |x| < 1e-5 at every frame of the block on every channel the graph is fed (the float32 frames, strictly below), running in any other
 *    in which the entry node takes its turn, and stopped where it does not (backward dormant). A scan is per block, with no memory.
 * 17. **The wake by silence.** At the first block, as the order reaches N, one of its wired audio inputs is not silent: N takes its turn in
 *    that block; `reset()` first if its definition declares a tail, a gap or `wake: 'reset'`, whatever the absence, or only a latency and
 *    the stop found it running (it took its turn in the block before the stop); but never an instance that has not run since it was
 *    made or last reset. No input fade; every table of it runs from its sources' frame 0 as in a first block (so does every node woken
 *    from backward dormancy); the count is cleared and N is fed.
 * 18. A node that keeps its input, coming out of backward dormancy into a block in which all its inputs are silent, is reset by that wake
 *    and so was never fed since (reading 13): it does not take its turn in that block. Its wake is taken at the block it next does
 *    (reading 2): reset, with no fade, since only silence kept it from its turn in the block before.
 * 19. A producer in another stage that is not across a voice→shared boundary (a global node read by a voice or a shared node): running
 *    where it takes its turn, stopped where it does not, but for its wake, which such a reader sees one block early: the global stage's
 *    block end, where its switch is read, comes before theirs. In a block the global producer does not take its turn in and its switch
 *    as the next block takes it lets it run, its buffer reads running, so the reader takes one turn on zeros there (counters +1, the
 *    sound the same). The global stage itself has no walk, no scan and no stop by silence.
 * 20. A latency line is not generated (no shipped node declares one: reading 17's latency clause is unchecked), nor a node with two
 *    sources of which one is a boundary, nor a node that declares a tail whose own switch or use is toggled while silence has it
 *    stopped (reading 1 covers a gain). Toggled while it counts, it is generated (reading 12).
 * 21. A node that does not take its turn takes nothing of a curve on one of its parameters: it holds the value of its last turn until it
 *    next runs (`runStage`'s skip leaves its values alone; the twin puts back what the engine's loop wrote after its skipped turn). The
 *    cells end a curve by clearing it, where a lane hands its value back with a set.
 * 22. In a first block a node all of whose inputs are silent takes its turn (reading 11), so what it writes is running (R2) and the node
 *    after it is fed by it: after a part that is off from a voice's first frame, the first node stops in the second block (never fed)
 *    and each node behind it waits its own tail out from there.
 */
export const READINGS = 25

// ---------------------------------------------------------------------------------------------------------------------------------
// What a node type declares

/** What the walk and the twin read of a node type: its definition's ports and declarations, nothing of the plan. */
export interface Facts {
  readonly def: NodeDefinition
  readonly hasSwitch: boolean
  /** Its input ports of kind audio that carry audio (not a parameter socket): the ones the stop by silence and the wake fade read. */
  readonly audioIns: ReadonlySet<string>
  /** Each input port's index in `NodeIO.inputs`, by id. */
  readonly inputIndex: ReadonlyMap<string, number>
  /** Its outputs that carry a value, not audio. */
  readonly valueOuts: ReadonlySet<string>
  /** It keeps its input in its state: it declares a tail or a gap (ADR-0008 rule 4). */
  readonly keepsInput: boolean
  /** An insert graph's entry: no input, an audio output, only in an insert graph (*Track in*, *Return in*, *Group in*, *Master in*). */
  readonly entry: boolean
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
      entry: def.insertOnly === true && def.inputs.length === 0 && def.outputs.some((port) => port.carries === 'audio'),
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
  /** The wires into each node's audio inputs (its feeders: the buffers the stop by silence reads). */
  readonly feeders: ReadonlyMap<string, readonly Wire[]>
  /** The uses around each node, and around each use (strictly), by flat id. */
  readonly around: ReadonlyMap<string, readonly string[]>
  readonly uses: readonly UseScope[]
  readonly heard: ReadonlySet<string>
  /** Who can stop by silence (R1's static half): a switch, neither a generator nor `sideEffects`, a wired audio input, no value output with a reader. */
  readonly canStop: ReadonlySet<string>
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
  const canStop = new Set(
    ids.filter((id) => {
      const facts = factsOf(type.get(id) as string)
      if (!facts.hasSwitch || facts.def.generator === true || facts.def.sideEffects === true) return false
      if ((feeders.get(id) as Wire[]).length === 0) return false
      return !(readers.get(id) as Wire[]).some((wire) => facts.valueOuts.has(wire.fromPort))
    }),
  )
  return { ids, type, stage: stageOf, whenBypass, readers, feeders, around, uses: scoped.scopes, heard, canStop }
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
  /** A curve on a parameter over blocks `block` to `until` (not included), from `from` to `to`, a line; the value holds where it ends. */
  | { readonly block: number; readonly kind: 'curve'; readonly until: number; readonly node: string; readonly param: string; readonly from: number; readonly to: number }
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
  /** What an insert graph is fed, by frame (`sine` when absent): the level of its entry. */
  readonly input?: (n: number) => number
  /** What the cell is made to reach (its kinds, for the coverage count). */
  readonly kinds: readonly string[]
  /**
   * The cell whose render this one must equal, every channel, from block `sameFrom` (0 when absent): a voice started twice as once, an
   * install over an idle voice as none, a stolen never-rendered voice or a voice's start from silence as a new instrument's note.
   */
  readonly sameAs?: string
  readonly sameFrom?: number
  /** No instance answers `atRest` (reading 25), in the walked render and in the twin alike: the cells where the check alone must hold a compressor. */
  readonly forgets?: true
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
  curve(node: string, param: string, values: Float64Array): void
  clearCurves(): void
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
    const input = this.cell.input ?? sine
    for (let i = 0; i < frames; i++) this.input[i] = input(at + i)
    return this.graph.process([this.input.subarray(0, frames)], frames)
  }

  set(node: string, param: string, value: number): void {
    this.graph.setParam(node, param, value)
  }

  curve(node: string, param: string, values: Float64Array): void {
    this.graph.setAutomationCurve(node, param, values)
  }

  clearCurves(): void {
    this.graph.clearAutomation()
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

  curve(node: string, param: string, values: Float64Array): void {
    this.instrument.setAutomationCurve(node, param, values)
  }

  clearCurves(): void {
    this.instrument.clearAutomation()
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
  /** The values of the nodes that can stop by silence or keep their input, as they hold them now (diagnostics: the schedule reads the twin's). */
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
    if (structure.canStop.has(node.id) || factsOf(structure.type.get(node.id) ?? 'gain').keepsInput) {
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
    // The curves in force over this block, each handed its frames of it; cleared once at the block the last one ends.
    const curves = cell.events.filter((event) => event.kind === 'curve')
    if (curves.some((event) => event.kind === 'curve' && b >= event.block && b <= event.until)) {
      host.clearCurves()
      for (const event of curves) {
        if (event.kind !== 'curve' || b < event.block || b >= event.until) continue
        const span = (event.until - event.block) * cell.frames
        host.curve(event.node, event.param, Float64Array.from({ length: cell.frames }, (_, i) => event.from + ((event.to - event.from) * ((b - event.block) * cell.frames + i + 1)) / span))
      }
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
    if (cell.forgets === true) for (const copy of copies) for (const node of copy.stage.nodes) for (const run of node.runs) (run as { atRest?: DspNode['atRest'] }).atRest = undefined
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
// The schedule

/** Why a silent buffer is silent (the Design's "Sleep"; R2): its producer does not run, or an entry scan found it quiet; quiet wins. */
export type Cause = 'stopped' | 'quiet'

/** Per block, per copy key, the node copies that do not take their turn though their switch and their uses would let them. */
export interface Schedule {
  /** Every one of them: not heard, backward dormant, or stopped by silence. */
  readonly dormant: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
  /** The ones no sink hears and the ones the backward walk took away. */
  readonly backward: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
  /** The ones stopped by silence alone (not in `backward`), each with the cause its own outputs carry in that block. */
  readonly silent: ReadonlyArray<ReadonlyMap<string, ReadonlyMap<string, Cause>>>
}

const order = (key: string): number => (key === 'global' ? 0 : key === 'shared' ? 1 : key === 'fx' ? 1 : 2)
const kindOfKey = (key: string): StageKind => (key === 'fx' ? 'fx' : key === 'global' ? 'global' : key === 'shared' ? 'shared' : 'voice')

type View = ReturnType<typeof viewOf>

/**
 * The backward walk for block `b` (ADR-0008 rules 7 and 10; the Design's "Dormancy"), from the states the walked render showed after the
 * block before and from which node copies silence has stopped by then (`asleep`):
 *
 * * Static: a node no sink, `sideEffects` node or switch of a heard part reads (`Structure.heard`) is dormant in every block and stage.
 * * A node takes its turn by its switch (no switch, or running or fading either way) and its uses (none around it off); it passes when it
 *   is off, bypassed and passing; a switch or a use to be read as in a first block counts as running (reading 6).
 * * Backward: dormant when no wire out of it is read. A wire into an input, a sum, a binding or a route is read while its reader is heard,
 *   not dormant and takes its turn, or passes and the wire is into a pair's input; a switch's binding while the uses around the switched
 *   node run (not off), and a use's socket while the uses around the use do, whatever the switched part's own state. A voice node read by a
 *   shared node is read in every copy while the shared node reads. A reader stopped by silence reads as a running one, at its audio inputs
 *   and its parameters alike (reading 10): the walk reads the switches and the uses, never the stops by silence.
 * * Never dormant: a sink or a `sideEffects` node, a node to be read as in a first block (or inside a use to be read so) or made new by
 *   the install before the block, a node whose own switch fades (reading 1).
 * * The walk starts from nothing taken away and takes away until nothing changes; the shared stage before its voices.
 * * A copy's first block (one it renders after a block it did not: a voice from silence, the render's first) has only the static nodes
 *   dormant; the walk at its end applies from the second. An install's first block is not one for the nodes it keeps: the walk runs there
 *   from their states (reading 6 for the new ones).
 * * The global stage has only the static ones.
 */
const backwardBlock = (walked: Rendered, b: number, asleep: (key: string, id: string) => boolean): { readonly dormant: Map<string, Set<string>>; readonly views: Map<string, View>; readonly first: Set<string> } => {
  const structure = walked.structures[walked.versions[b] as number] as Structure
  const snaps = walked.snaps[b] as ReadonlyMap<string, CopySnap>
  const dormant = new Map<string, Set<string>>()
  const views = new Map<string, View>()
  const first = new Set<string>()
  const keys = [...snaps.keys()].sort((a, c) => order(a) - order(c))
  for (const key of keys) {
    const snap = snaps.get(key) as CopySnap
    const kind = kindOfKey(key)
    const ids = structure.ids.filter((id) => (structure.stage.get(id) ?? 'fx') === kind)
    const D = new Set(ids.filter((id) => !structure.heard.has(id)))
    dormant.set(key, D)
    const view = viewOf(structure, snap, key, dormant, snaps, asleep)
    views.set(key, view)
    if (kind === 'global') continue
    // The copy's first block: it renders now and did not in the block before (a voice from silence: slots are stable, a steal starts its
    // note in an idle spare), or the render's first block. A switch at rest is not marked for a first read at a voice's restart
    // (`freshSwitches`), so the marks cannot tell.
    if (snap.rendered && (b === 0 || walked.snaps[b - 1]?.get(key)?.rendered !== true)) {
      first.add(key)
      continue
    }
    for (let changed = true; changed; ) {
      changed = false
      for (const id of ids) {
        if (D.has(id) || !view.mayBeDormant(id) || !view.unread(id)) continue
        D.add(id)
        changed = true
      }
    }
  }
  return { dormant, views, first }
}

/** The walk's questions about one copy in one block, from the states before it. */
const viewOf = (structure: Structure, snap: CopySnap, key: string, dormant: ReadonlyMap<string, ReadonlySet<string>>, snaps: ReadonlyMap<string, CopySnap>, asleep: (key: string, id: string) => boolean) => {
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
  const reads = (wire: Wire): boolean => {
    if (wire.kind === 'switch') return structure.heard.has(wire.to) && !gated(wire.to)
    if (wire.kind === 'socket') {
      const s = snapFor(wire.from)
      const heardUse = structure.ids.some((id) => id.startsWith(`${wire.to}/`) && structure.heard.has(id))
      return heardUse && s !== undefined && !(structure.around.get(wire.to) ?? []).some((use) => useOff(s, use))
    }
    const r = wire.to
    if (!structure.heard.has(r) || isDormant(r)) return false
    // A reader stopped by silence reads as a running one (reading 10); `asleep` names one only for step 6's one walk and for reading 10
    // as it stood (`TwinModel.oneWalk`, `TwinModel.sleeperReadsOnlyAudio`), under which it waits for its wired audio inputs alone.
    if (asleep(copyOf(r), r) && !(wire.kind === 'input' && factsOf(structure.type.get(r) as string).audioIns.has(wire.toPort))) return false
    if (turns(r)) return true
    return passes(r) && wire.kind === 'input' && pairInputs(r).has(wire.toPort)
  }
  return {
    turns,
    passes,
    /**
     * A walk, or silence, may take it away: heard, neither a sink nor `sideEffects`, not to be read as in a first block nor made new (nor
     * inside a use to be read so), not fading by its own switch (reading 1).
     */
    mayBeDormant: (id: string): boolean => {
      const def = factsOf(structure.type.get(id) as string).def
      if (def.sink === true || def.sideEffects === true || snap.made.has(`${key}|${id}`)) return false
      const sw = snap.switches.get(id)
      if (sw?.fresh === true || (structure.around.get(id) ?? []).some((use) => snap.uses.get(use)?.fresh === true)) return false
      return !(sw !== undefined && (sw.state === ENTERING || sw.state === LEAVING))
    },
    unread: (id: string): boolean => !(structure.readers.get(id) ?? []).some(reads),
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
  /** A wake by silence fades its inputs in, as a backward wake does (step 6's forward wake). */
  readonly silentFade?: boolean
  /**
   * A node that keeps its input fades its inputs in at every wake after backward dormancy held at any block since its last turn, though
   * only silence kept it from its turn just before (step 6's rule, and this file's reading 2 as first written).
   */
  readonly fadeAfterBackward?: boolean
  /**
   * The fade by the buffers' states: only where one of the node's wired audio inputs was not silent in the block before the wake (the
   * ruling this file followed for one round: a feeder that was dormant with the node leaves a stopped buffer there and resumes
   * mid-signal, so a step enters the reset node). Only where the schedule is made: it reads every node's inputs after each block.
   */
  readonly fadeByBuffers?: boolean
  /** A woken node's tables ramp from the values it held when it stopped, not from their sources' frame 0. */
  readonly staleTables?: boolean
  /** Each dormant stretch starts a block early, or a block late; each wake a block early, or a block late; each wake by silence a block late. */
  readonly shift?: 'startEarly' | 'startLate' | 'wakeEarly' | 'wakeLate' | 'silentWakeLate'
  /** The cause ignored: every silent input read as this one (the schedule's rule; only where the schedule is made). */
  readonly cause?: Cause
  /** The tail worked out once, when the count starts (step 6's forward count). */
  readonly tailOnce?: boolean
  /** A node never fed waits its tail out (step 6's). */
  readonly neverFedWaits?: boolean
  /** The scan's threshold (1e-5); 0: no scan finds anything quiet (no sleep). */
  readonly threshold?: number
  /**
   * Step 6's one walk: what only a node's parameters read stops in the block silence stops the node, and is back in the block it wakes,
   * where reading 10 keeps it running throughout (and reading 10 as it stood, `sleeperReadsOnlyAudio`, had the walk at that block's end
   * take it away and bring it back a block after). Only to sort a tree's failures
   * into the rules step 7 changes (`STEP_SIX`); the walk then asks before a block what `silenceTurn` will say in it (`willSleep`).
   */
  readonly oneWalk?: boolean
  /** No count starts in a copy's first block (step 6 counted from the walk at that block's end; reading 11 starts it in the first). */
  readonly countAfterFirst?: boolean
  /**
   * Reading 10 as it stood before the owner's rule of 2026-11-29: a node stopped by silence reads only the wires into its wired audio
   * inputs, so what only its parameters read goes dormant from the block after the stop and comes back from the block after the wake.
   */
  readonly sleeperReadsOnlyAudio?: boolean
  /** Reading 12's last clause as it stood: a block the node is kept from its turn by another reason neither stops nor restarts the count. */
  readonly countThroughAbsence?: boolean
  /** A global producer's wake read by a voice or shared reader in the block the producer runs again, not one block early (reading 19). */
  readonly globalWakeOnTime?: boolean
  /** Reading 12's end as it stood: the node takes its turn while f − s < T, T from its current values, so a shortened tail cuts the count. */
  readonly shortenedCuts?: boolean
  /** The deadline measured from the change: after a turn whose held values changed, D = max(D, f + frames + T_new) (a moving table then never lets a node with a tail stop). */
  readonly deadlineFromChange?: boolean
  /** "Fed" kept across a voice's start from silence (readings 4 and 13 as they stood): a node fed in the last note waits its tail out. */
  readonly fedThroughStart?: boolean
  /** Step 6's (`STEP_SIX` only): a count that would start again while the node's own switch fades starts at the first block after the fade. */
  readonly countAfterOwnFade?: boolean
  /** Step 6's (`STEP_SIX` only): a global producer's buffer reads running to a voice or shared reader whatever the producer does. */
  readonly globalNeverStops?: boolean
  /** Reading 23 taken back (step 6's): a node stops at its deadline whatever its last turn wrote. */
  readonly noVerify?: boolean
  /**
   * Reading 24 taken back: a kept node may stop by silence in the block after an install's adopt, reading 23's check reading its own last
   * turn (`'own'`) or, as the engine did, the new zeroed buffers the adopt handed it (`'zeroed'`: the check finds them quiet).
   */
  readonly stopAtInstall?: 'own' | 'zeroed'
  /** Reading 25 taken back (step 10's): a node stops by silence whatever it holds. */
  readonly noRest?: boolean
}

/** The rules of step 6 where step 7 changes them, each a model: with all of them the twin is step 6's (no sleep, no scan). */
export const STEP_SIX: ReadonlyArray<readonly [string, TwinModel]> = [
  ['no sleep: no entry scan, so nothing is quiet', { threshold: 0 }],
  ['a node never fed waits its tail out', { neverFedWaits: true }],
  ['the count against a tail worked out once', { tailOnce: true }],
  ['a wake by silence with a fade of its own', { silentFade: true }],
  ['a fade at every wake after backward dormancy at any block since the last turn', { fadeAfterBackward: true }],
  ['what only its parameters read stops and returns in the same block as the node (one walk)', { oneWalk: true }],
  ['a count that would start in a first block starts in the second', { countAfterFirst: true }],
  ['a count that would start again while its own switch fades starts after the fade', { countAfterOwnFade: true }],
  ['a global producer never stops its readers (no forward crossing from the global stage)', { globalNeverStops: true }],
  ['a stop at the deadline with no check of the last turn\'s output', { noVerify: true }],
  ['a kept node stopping by silence in the block after an install\'s adopt', { stopAtInstall: 'own' }],
  ['a stop whatever the node holds', { noRest: true }],
]

/** The scan's threshold: −100 dBFS (decision 12). */
export const QUIET = 1e-5

/** The check before a stop at the deadline: the last counted turn's output under −80 dBFS on every frame (reading 23). */
export const STOP_CHECK = 1e-4

/** What the twin did in a render: its engine calls (`would`) per block per copy, and what happened at its wakes. */
export interface TwinRun {
  readonly rendered: Rendered
  /** Per block, per copy, the nodes the engine called (`process` or a table reached the wrapper). */
  readonly would: ReadonlyArray<ReadonlyMap<string, ReadonlySet<string>>>
  readonly wakes: readonly TwinWake[]
  /** Each check of reading 23, where the schedule is made: a node past its deadline with a counted turn behind it. */
  readonly checks: readonly TwinCheck[]
  /** Each turn reading 25 gave a node that would have stopped, where the schedule is made. */
  readonly unrested: ReadonlyArray<{ readonly block: number; readonly key: string; readonly id: string }>
}

/** Reading 23's check in block `block`: the largest |x| its last (counted) turn wrote, and whether it stopped (under `STOP_CHECK`). */
export interface TwinCheck {
  readonly block: number
  readonly key: string
  readonly id: string
  readonly peak: number
  readonly stopped: boolean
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
  /**
   * Only silence had stopped it (reading 17's wake); else backward dormancy was a reason since its last turn (reading 2). At a copy's
   * first block: silence alone kept it from its turn in the last block the copy rendered.
   */
  readonly silent: boolean
  /**
   * For a node that keeps its input, reset at a wake with no fade of the twin's: the largest |x| at the wake block's first frame on its
   * wired audio inputs as its `process` was handed them (what enters its empty state there: near 0, since what arrives starts from
   * silence; a step otherwise).
   */
  step?: number
}

interface Book {
  /** The copy clock at the end of the last block it took its turn in (−Infinity: never). */
  lastEnd: number
  /** Backward dormancy, or silence, kept it from a turn at a block since it last took one (reading 2). */
  backwardSince: boolean
  silentSince: boolean
  /** The copy clock at the wake fade's first frame, or null. */
  fadeFrom: number | null
  /** The block it was last reached in, and whether it takes no turn there. */
  calledIn: number
  dormantNow: boolean
  /** The block it last took its turn in, and the one it woke in (its tables run from frame 0 there). */
  ranIn: number
  wokeIn: number
  /** The last block backward dormancy kept it from its turn in. */
  backwardIn: number
  /** Its wake in this block, where it is reset with no fade (`TwinWake.step`). */
  unfaded: TwinWake | null
  /** One of its wired audio inputs was not silent at a turn since its state was last reset (reading 13). */
  fed: boolean
  /** The copy clock at the first frame of the block its inputs fell silent in, or null: no count runs (reading 12). */
  count: number | null
  /** The tail from the values it holds now, in frames (the cap is read from it). */
  tail: number
  /** The count's deadline, s + the longest tail over the count: it takes its turn while its block starts before it (reading 12). */
  deadline: number
  /** The longest tail over the count, in frames. */
  tailMax: number
  /** Its last turn was taken with every wired audio input silent and a quiet one among them (reading 14's restart). */
  quietTurn: boolean
  /** The values its deadline was last worked out from. */
  valuesAt: Float64Array | null
  /** Silence stopped it and no input has been other than silent since (reading 15). */
  asleep: boolean
  /** One of its tables moved in its last turn (reading 14). */
  moved: boolean
  /** Its `process` ran since its instances were made or last reset (reading 17: no reset of one that has not). */
  ranSinceReset: boolean
  /** It took its turn in the block before silence last stopped it (reading 17: a node that declares only a latency). */
  stopFoundRunning: boolean
  /** The largest |x| (NaN if any) its last turn's `process` left on its outputs, every instance's (reading 23). */
  peak: number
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
        if (shift === 'silentWakeLate') for (const id of schedule.silent[b - 1]?.get(key)?.keys() ?? []) if (!set.has(id)) out.add(id)
        return [key, out] as const
      }),
    )
  })
}

/** Whether every frame of the block on every view of input `port` of the node's instances is under the scan's threshold. */
const quietInput = (node: RunningNode, port: number, frames: number, threshold: number): boolean => {
  for (const io of node.ios) {
    for (const view of io.inputs[port] ?? []) for (let i = 0; i < frames; i++) if (!(Math.abs(view[i] as number) < threshold)) return false
  }
  return true
}

/**
 * The twin render: `cell` compiled with no dormancy at all (`'off'`), each node copy taking or skipping its turn by a schedule: the one
 * given (`source.schedule`, with the model's shift), or the one it makes as it renders (`source.walked`: the backward half from the walked
 * run's switch states before each block, `backwardBlock`; the half by silence as the order reaches each node, `silenceTurn`).
 *
 * * In a block a node does not take its turn: its tables do not run, `process` is not called, its outputs are zeros; an install's fade
 *   of its inputs comes to rest (reading 7).
 * * At the first block it takes its turn having been kept from one by backward dormancy or by silence since it last did (reading 2): a
 *   node that keeps its input and has an audio input wired is `reset()`; where backward dormancy kept it from its turn in the block
 *   before, its audio inputs are scaled by the wake fade (reading 3), on top of whatever the engine already applies (an install's fade,
 *   a use's, its switch's: one product), and where only silence did it has no fade. Any other node is reset by rule 6 as it stands after
 *   backward dormancy (`wake: 'reset'`, or a tail from its held values and an absence longer than it), and after silence alone where it
 *   declares `wake: 'reset'`, or only a latency and the stop found it running; after silence alone no instance that has not run since it
 *   was made or last reset is reset (reading 17). At either wake its tables run from their sources' frame 0.
 * * At a copy's first block from silence (reading 4), every node the schedule kept from its turn in the last block the copy rendered is
 *   reset, with no fade, whatever else held it (a use's gate, its own switch): a node that keeps its input and has an audio input wired
 *   always, any other by rule 6 (a tail, or `wake: 'reset'`). Found at the first call into the copy, not from an engine flag.
 *
 * Its limits: a dormant node's latch counts are cleared after its skipped turn (the engine's loop does it whether `process` ran), where the
 * rule keeps them for its wake (no latched parameter is generated); a reader's binding of a node that is not running is the engine's on
 * both sides (reading 9).
 */
const twinRender = (cell: TwinCell, source: { readonly schedule: Schedule } | { readonly walked: Rendered }, model: TwinModel = {}, after?: (block: number, copies: readonly Copy[]) => void): { readonly run: TwinRun; readonly schedule: Schedule } => {
  const given = 'schedule' in source ? source.schedule : null
  const walked = 'walked' in source ? source.walked : null
  if (given === null && model.shift !== undefined) throw new Error('a shift moves a schedule already made')
  if (given !== null && model.fadeByBuffers === true) throw new Error('the fade by the buffers\' states is read where the schedule is made')
  // The schedule: the given one's (shifted), or filled block by block.
  const dormant: Array<ReadonlyMap<string, Set<string>>> = given === null ? [] : (shifted(given, model.shift) as Array<ReadonlyMap<string, Set<string>>>)
  const backward: Array<ReadonlyMap<string, ReadonlySet<string>>> = given === null ? [] : [...given.backward]
  const silent: Array<ReadonlyMap<string, Map<string, Cause>>> = given === null ? [] : (given.silent as Array<ReadonlyMap<string, Map<string, Cause>>>)
  /** `TwinModel.fadeByBuffers` only: per block, the node copies one of whose wired audio inputs was not silent in it, reached or not. */
  const liveIn: Array<ReadonlyMap<string, ReadonlySet<string>>> = []
  /** The node copies off and passing their bypass pairs as this block takes them (a switch still to be read in it is not known yet). */
  const passingBefore = new Set<string>()
  const threshold = model.threshold ?? QUIET
  const slots = new WeakMap<DspNode, Slot>()
  const slotAt = new Map<string, Slot>()
  const tables = new WeakMap<RunningTable, Slot>()
  const books = new Map<string, Book>()
  const would: Array<Map<string, Set<string>>> = []
  const wakes: TwinWake[] = []
  const checks: TwinCheck[] = []
  const unrested: Array<{ block: number; key: string; id: string }> = []
  let block = -1
  let structure: Structure | null = null
  /** The walk's views of the block's copies (where the schedule is made). */
  let views = new Map<string, View>()
  /** What each node copy reached so far in this block did: took its turn, or why not. */
  const did = new Map<string, 'ran' | 'backward' | Cause>()
  /** The slots that took their turn in this block. */
  let ran: Slot[] = []
  /** The entry scan of an insert graph's input for this block. */
  let entryQuiet = false
  /** This block is the first an install's version renders in (reading 24). */
  let installFirst = false
  /** Per copy, the block of its last start from silence. */
  const startedIn = new Map<string, number>()
  /** Per copy, its clock before this block (it rendered the block where the clock moved). */
  const clockBefore = new Map<string, number>()
  const structures = cell.versions.map((nested, v) => structureOf(nested, structureKinds(cell, v)))
  const bookOf = (slot: Slot): Book => {
    const k = `${slot.key}|${slot.id}`
    let book = books.get(k)
    if (book === undefined) {
      book = { lastEnd: Number.NEGATIVE_INFINITY, backwardSince: false, silentSince: false, fadeFrom: null, calledIn: -1, dormantNow: false, ranIn: -1, wokeIn: -1, backwardIn: -2, unfaded: null, fed: false, count: null, tail: 0, deadline: 0, tailMax: 0, quietTurn: false, valuesAt: null, asleep: false, moved: false, ranSinceReset: false, stopFoundRunning: false, peak: 0 }
      books.set(k, book)
    }
    return book
  }
  const originalReset = new WeakMap<DspNode, () => void>()
  const resetAll = (slot: Slot): void => {
    for (const run of slot.node.runs) (originalReset.get(run) as () => void).call(run)
    bookOf(slot).fed = false
    bookOf(slot).ranSinceReset = false
  }
  const scratch = new WeakMap<NodeIO, NodeIO>()
  const tailOf = (slot: Slot): number => tailFramesOf(slot.type, slot.node.values, slot.node.runs.length)

  /**
   * Why `slot` takes no turn in this block by the given schedule: backward, by silence, or (a block a shift added) as the stretch beside
   * it; null where it takes its turn.
   */
  const givenAway = (slot: Slot): 'backward' | 'silent' | null => {
    if (dormant[block]?.get(slot.key)?.has(slot.id) !== true) return null
    if (backward[block]?.get(slot.key)?.has(slot.id) === true) return 'backward'
    if (silent[block]?.get(slot.key)?.has(slot.id) === true) return 'silent'
    for (const b of [block - 1, block + 1]) if (silent[b]?.get(slot.key)?.has(slot.id) === true) return 'silent'
    return 'backward'
  }

  /**
   * The state in this block of the buffer `wire` brings to `slot` (reading 15): running, or silent with its cause. Asked as the order
   * reaches `slot`, or (`after`) once the block has run, of any node: a producer not reached is then read by the switch states the block
   * took, and a boundary summed with another source by the sum.
   */
  const stateOf = (slot: Slot, wire: Wire, after = false): 'running' | Cause => {
    const st = structure as Structure
    const from = st.stage.get(wire.from) ?? 'fx'
    const own = kindOfKey(slot.key)
    const frames = slot.stage.context.frames
    if (from === 'voice' && own === 'shared') {
      // A voice→shared boundary's target: an entry, scanned (reading 5).
      if (!after && (st.feeders.get(slot.id) ?? []).filter((other) => other.toPort === wire.toPort).length !== 1) throw new Error(`${cell.name}: a boundary summed with another source at ${slot.id}.${wire.toPort} is not generated`)
      return quietInput(slot.node, factsOf(slot.type).inputIndex.get(wire.toPort) as number, frames, threshold) ? 'quiet' : 'running'
    }
    if (from === 'global' && own !== 'global' && model.globalNeverStops === true) return 'running'
    const key = from === own ? slot.key : from
    const what = did.get(`${key}|${wire.from}`)
    const facts = factsOf(st.type.get(wire.from) as string)
    if (what === 'ran') return facts.entry && entryQuiet ? 'quiet' : 'running'
    if (what !== undefined) return what === 'backward' ? 'stopped' : what
    // A global producer not reached in this block whose switch, as the next block takes it, lets it run: its wake is seen by a voice or
    // shared reader one block early (reading 19), so the reader takes one turn on its zeros.
    if (from === 'global' && own !== 'global' && !after && walked !== null && model.globalWakeOnTime !== true) {
      const next = walked.snaps[block + 1]?.get('global')
      if (next !== undefined && st.heard.has(wire.from) && turnsFrom(st, next, wire.from)) return 'running'
    }
    // Not reached: its switch is off, or a use around it is. Off and passing, its paired outputs carry its pairs' inputs.
    if (after) return passingBefore.has(`${key}|${wire.from}`) && facts.pairs.some((pair) => pair.output === wire.fromPort) ? 'running' : 'stopped'
    const stage = key === slot.key ? slot.stage : null
    const producer = stage?.byId.get(wire.from)
    const sw = producer === undefined ? null : seen(producer)
    const gated = (st.around.get(wire.from) ?? []).some((use) => {
      const scope = stage?.scopes?.nodes.find((each) => each.id === use)
      const state = scope === undefined ? null : seen(scope)
      return state !== null && !state.fresh && state.state === OFF
    })
    if (sw !== null && !gated && !sw.fresh && sw.state === OFF && sw.pass && facts.pairs.some((pair) => pair.output === wire.fromPort)) return 'running'
    return 'stopped'
  }

  /**
   * The stop by silence (R1 to R3; readings 11 to 18), as the order reaches `slot` in a block at clock `start` that backward dormancy
   * leaves it its turn in: whether silence keeps it from that turn, and whether one of its inputs is other than silent.
   *
   * * Who: a node of `Structure.canStop`, in the voice, shared and insert stages.
   * * One wired audio input not silent: it takes its turn, the count is cleared, and it is no longer stopped.
   * * All silent: the count starts here if none runs, against the tail of the values it holds. Already stopped, it stays so. Else it takes
   *   its turn while its block starts before the count's deadline (reading 12) and it has been fed since its last reset, and past the
   *   deadline while its last turn inside the count wrote |x| ≥ 1e-4 somewhere (reading 23); under a quiet
   *   cause also if a table of it moved in its last turn; always at a tail at the cap, in a first block, new from an install, or while
   *   its own switch fades.
   */
  const silenceTurn = (slot: Slot, book: Book, start: number): { readonly stopped: boolean; readonly live: boolean } => {
    const st = structure as Structure
    book.quietTurn = false
    if (kindOfKey(slot.key) === 'global' || !st.canStop.has(slot.id)) return { stopped: false, live: false }
    let live = false
    let quiet = false
    for (const wire of st.feeders.get(slot.id) ?? []) {
      const state = stateOf(slot, wire)
      if (state === 'running') live = true
      if (state === 'quiet') quiet = true
    }
    if (live) {
      book.count = null
      book.asleep = false
      return { stopped: false, live: true }
    }
    const cause: Cause = model.cause ?? (quiet ? 'quiet' : 'stopped')
    const stop = (): { readonly stopped: boolean; readonly live: boolean } => {
      if (!book.asleep) book.stopFoundRunning = book.ranIn === block - 1
      book.asleep = true
      ;(silent[block] as ReadonlyMap<string, Map<string, Cause>>).get(slot.key)?.set(slot.id, cause)
      ;(dormant[block] as ReadonlyMap<string, Set<string>>).get(slot.key)?.add(slot.id)
      did.set(`${slot.key}|${slot.id}`, cause)
      return { stopped: true, live: false }
    }
    const awake = { stopped: false, live: false }
    if (book.count === null) {
      if (model.countAfterFirst === true && startedIn.get(slot.key) === block) return awake
      if (model.countAfterOwnFade === true) {
        const sw = walked?.snaps[block]?.get(slot.key)?.switches.get(slot.id)
        if (sw !== undefined && !sw.fresh && (sw.state === ENTERING || sw.state === LEAVING)) {
          book.asleep = false
          return awake
        }
      }
      book.count = start
      book.tail = tailOf(slot)
      book.tailMax = book.tail
      book.deadline = start + book.tail
      book.valuesAt = Float64Array.from(slot.node.values)
    }
    // A first block, a node new from an install, a node whose own switch fades (readings 1 and 11): its turn, woken for it if silence had
    // stopped it.
    if (startedIn.get(slot.key) === block || views.get(slot.key)?.mayBeDormant(slot.id) !== true) {
      book.asleep = false
      return awake
    }
    if (book.asleep) return stop()
    if (!(book.tail < Number.POSITIVE_INFINITY)) return awake
    // Under a quiet cause a table that moved in its last turn keeps it awake, and no tail is worked out for it: the count starts again
    // at the first turn after that ends with its tables still (reading 14, worked out after that turn).
    if (cause === 'quiet') book.quietTurn = true
    if (cause === 'quiet' && book.moved) {
      book.count = null
      return awake
    }
    // The block after an install's adopt: it only counts; the deadline, the check and the stop are asked from the next (reading 24).
    if (installFirst && model.stopAtInstall === undefined) return awake
    // A node that keeps its input, coming out of backward dormancy, is reset by that wake: not fed since (reading 18).
    const facts = factsOf(slot.type)
    const fed = (book.fed && !(book.backwardSince && facts.keepsInput && slot.wired)) || model.neverFedWaits === true
    if (fed && (model.shortenedCuts === true ? start - book.count < book.tail : start < book.deadline)) return awake
    // Past the deadline, with a counted turn behind it (one taken inside this count): it stops only if that turn wrote under −80 dBFS on
    // every frame of every output (reading 23); else it takes this turn and asks again at its next.
    if (fed && model.noVerify !== true && countedTurn(book)) {
      const peak = installFirst && model.stopAtInstall === 'zeroed' ? 0 : book.peak
      const loud = !(peak < STOP_CHECK)
      checks.push({ block, key: slot.key, id: slot.id, peak, stopped: !loud })
      if (loud) return awake
    }
    if (!resting(slot)) {
      unrested.push({ block, key: slot.key, id: slot.id })
      return awake
    }
    return stop()
  }

  /** Reading 25: every instance of it that answers the question is at rest, as this render left it. */
  const resting = (slot: Slot): boolean => model.noRest === true || slot.node.runs.every((run) => run.atRest?.() !== false)

  /** Its last turn was taken inside the running count (in a block at or after the count's start), so with every wired audio input silent. */
  const countedTurn = (book: Book): boolean => book.count !== null && book.lastEnd > book.count

  /**
   * What `silenceTurn` will say of node copy `k` in the coming block, asked before it of a walk made for it (`TwinModel.oneWalk` only):
   * the same rules from what is known then (the switches' states, the walk, the books; a boundary's level as it last was).
   */
  const willSleep = (k: string, walk: ReturnType<typeof backwardBlock>, asked: Set<string>): boolean => {
    const st = structure as Structure
    const slot = slotAt.get(k)
    if (slot === undefined || kindOfKey(slot.key) === 'global' || !st.canStop.has(slot.id) || asked.has(k)) return false
    asked.add(k)
    const book = bookOf(slot)
    const own = kindOfKey(slot.key)
    const view = walk.views.get(slot.key)
    const willRun = (key: string, id: string): boolean => walk.dormant.get(key)?.has(id) !== true && walk.views.get(key)?.turns(id) === true && !willSleep(`${key}|${id}`, walk, asked)
    let live = false
    let quiet = false
    for (const wire of st.feeders.get(slot.id) ?? []) {
      const from = st.stage.get(wire.from) ?? 'fx'
      const facts = factsOf(st.type.get(wire.from) as string)
      if (from === 'voice' && own === 'shared') {
        // A boundary's level in the coming block is not known before it: as it was when the node was last reached.
        if (threshold === 0 || book.count === null) live = true
        else quiet = true
        continue
      }
      const key = from === own ? slot.key : from
      if (willRun(key, wire.from)) {
        if (facts.entry && entryQuiet) quiet = true
        else live = true
      } else if (walk.views.get(key)?.passes(wire.from) === true && facts.pairs.some((pair) => pair.output === wire.fromPort)) live = true
      else if (slotAt.has(`${key}|${wire.from}`) && bookOf(slotAt.get(`${key}|${wire.from}`) as Slot).asleep && walk.dormant.get(key)?.has(wire.from) !== true) quiet = quiet || [...(silent[block - 1]?.get(key)?.entries() ?? [])].some(([id, cause]) => id === wire.from && cause === 'quiet')
    }
    if (live || walk.first.has(slot.key) || view?.mayBeDormant(slot.id) !== true) return false
    if (book.asleep) return true
    const start = slot.stage.clock[0] as number
    const tail = book.count === null ? tailOf(slot) : book.tail
    if (!(tail < Number.POSITIVE_INFINITY)) return false
    if ((model.cause ?? (quiet ? 'quiet' : 'stopped')) === 'quiet' && book.moved) return false
    if (installFirst && model.stopAtInstall === undefined) return false
    const facts = factsOf(slot.type)
    const fed = (book.fed && !(book.backwardSince && facts.keepsInput && slot.wired)) || model.neverFedWaits === true
    if (fed && start - (book.count ?? start) < tail) return false
    if (fed && model.noVerify !== true && countedTurn(book) && !((installFirst && model.stopAtInstall === 'zeroed' ? 0 : book.peak) < STOP_CHECK)) return false
    return resting(slot)
  }

  /** Per copy, the block it was last seen rendering in (a call into it). */
  const lastRendered = new Map<string, number>()
  /**
   * A copy's start from silence (reading 4), at the first call into it in a block it renders after a block it did not (the render's
   * first block included): a first block, no fade. Every node the schedule kept from its turn in the last block the copy rendered is
   * reset, whatever else held it (a use's gate, its own switch): one that keeps its input and has an audio input wired always, any other
   * by rule 6 with any absence counted (a tail, or `wake: 'reset'`). Nothing carries "was dormant" past the start, and no count runs
   * through it.
   */
  const startCopy = (slot: Slot): void => {
    const last = lastRendered.get(slot.key)
    if (last === block) return
    lastRendered.set(slot.key, block)
    if (last !== undefined && last === block - 1) return
    startedIn.set(slot.key, block)
    const away = last === undefined ? undefined : dormant[last]?.get(slot.key)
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
        wakes.push({ block, key: other.key, id: other.id, type: other.type, reset, fade: false, first: true, silent: silent[last as number]?.get(slot.key)?.has(other.id) === true })
      }
      book.backwardSince = false
      book.silentSince = false
      book.asleep = false
      book.count = null
      book.moved = false
      if (model.fedThroughStart !== true) book.fed = false
      book.lastEnd = start
    }
  }

  /** `slot` reached in this block (its first table, or its first instance's `process`): its turn settled once, and its wake made. */
  const turn = (slot: Slot): Book => {
    startCopy(slot)
    const book = bookOf(slot)
    if (book.calledIn === block) return book
    book.calledIn = block
    ;(would[block] as Map<string, Set<string>>).get(slot.key)?.add(slot.id) ?? (would[block] as Map<string, Set<string>>).set(slot.key, new Set([slot.id]))
    const start = slot.stage.clock[0] as number
    const frames = slot.stage.context.frames
    let away: 'backward' | 'silent' | null
    let live = false
    if (given !== null) away = givenAway(slot)
    else if (backward[block]?.get(slot.key)?.has(slot.id) === true) {
      away = 'backward'
      did.set(`${slot.key}|${slot.id}`, 'backward')
    } else {
      const silence = silenceTurn(slot, book, start)
      away = silence.stopped ? 'silent' : null
      live = silence.live
      if (away === null) did.set(`${slot.key}|${slot.id}`, 'ran')
    }
    if (away !== null) {
      book.dormantNow = true
      if (away === 'backward') {
        book.backwardSince = true
        book.backwardIn = block
        // Kept from its turn by another reason than silence: the count is cleared (reading 12).
        if (model.countThroughAbsence !== true) book.count = null
      } else book.silentSince = true
      return book
    }
    book.dormantNow = false
    book.unfaded = null
    book.peak = 0
    if ((book.backwardSince || book.silentSince) && book.lastEnd !== start) {
      const facts = factsOf(slot.type)
      const keeps = facts.keepsInput && slot.wired
      // The reset (reading 2): owed to a node that keeps its input whichever of the two held since its last turn; any other by rule 6
      // as it stands after backward dormancy. After silence alone (reading 17): a node that keeps its input or declares `wake: 'reset'`,
      // one that declares only a latency where the stop found it running, and never an instance that has not run since it was made or
      // last reset.
      let reset = false
      if (!book.backwardSince) reset = book.ranSinceReset && (keeps || facts.def.wake === 'reset' || (facts.def.latencySamples !== undefined && book.stopFoundRunning))
      else if (keeps) reset = true
      else {
        const tail = tailOf(slot)
        reset = facts.def.wake === 'reset' || (tail > 0 && start - book.lastEnd > tail)
      }
      // The fade (reading 2): rule 4's, where backward dormancy kept it from its turn in the block before. Where only silence did, what
      // arrives starts from silence.
      const ranOn = liveIn[block - 1]?.get(slot.key)?.has(slot.id) === true
      let fade = keeps && (model.fadeAfterBackward === true ? book.backwardSince : model.fadeByBuffers === true ? ranOn : book.backwardIn === block - 1)
      if (fade && !model.noFade) book.fadeFrom = model.fadeLate ? start + frames : start
      if (!fade && model.silentFade === true && keeps && !book.backwardSince) {
        fade = true
        book.fadeFrom = start
      }
      if (reset && !model.noReset) resetAll(slot)
      if (!model.staleTables) book.wokeIn = block
      const wake: TwinWake = { block, key: slot.key, id: slot.id, type: slot.type, reset, fade, first: false, silent: !book.backwardSince }
      if (keeps && reset && !fade) book.unfaded = wake
      wakes.push(wake)
    }
    if (live) book.fed = true
    book.backwardSince = false
    book.silentSince = false
    book.moved = false
    book.ranIn = block
    book.lastEnd = start + frames
    ran.push(slot)
    return book
  }

  const wrapProcess = (run: DspNode): void => {
    if (originalReset.has(run)) return
    const reset = run.reset
    originalReset.set(run, reset)
    // A reset the engine makes (its switch's rule 6, a stolen voice's): what the node held is gone (reading 13).
    run.reset = function (this: DspNode) {
      const slot = slots.get(run)
      if (slot !== undefined) {
        bookOf(slot).fed = false
        bookOf(slot).ranSinceReset = false
      }
      return reset.call(this)
    }
    const original = run.process
    run.process = function (this: DspNode, context: ProcessContext, io: NodeIO, frame: ParamFrame) {
      const slot = slots.get(run) as Slot
      const book = turn(slot)
      if (book.dormantNow) {
        for (const views of io.outputs) for (const view of views) view.fill(0)
        // It takes nothing of a curve on a parameter of its own (reading 21): what it holds now is put back after the block.
        if (slot.node.curveCount > 0 && !skipped.has(slot)) skipped.set(slot, Float64Array.from(slot.node.values))
        // An install's fade of its inputs, which the engine moved on before this call, comes to rest (reading 7).
        const node = slot.node
        if (node.fadeDir !== 0) {
          if (node.fadeDir < 0) node.fadeLevel = 0
          else {
            node.fadeLevel = node.fadeTotal
            node.fadeDir = 0
            slot.stage.fading--
          }
        }
        return
      }
      book.ranSinceReset = true
      if (book.unfaded !== null && book.unfaded.block === block && context.frames > 0) {
        const facts = factsOf(slot.type)
        for (const [port, k] of facts.inputIndex) if (facts.audioIns.has(port)) for (const view of io.inputs[k] ?? []) book.unfaded.step = Math.max(book.unfaded.step ?? 0, Math.abs(view[0] as number))
      }
      const total = factsOf(slot.type).fadeFrames
      const start = slot.stage.clock[0] as number
      if (book.fadeFrom !== null && start - book.fadeFrom < total) {
        const facts = factsOf(slot.type)
        let faded = scratch.get(io)
        if (faded === undefined) {
          const ports = [...facts.inputIndex].filter(([port]) => facts.audioIns.has(port)).map(([, k]) => k)
          faded = { inputs: io.inputs.map((views, k) => (views === null || !ports.includes(k) ? views : views.map(() => new Float32Array(128)))), outputs: io.outputs, read: io.read }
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
        original.call(this, context, faded, frame)
        book.peak = peakOf(io, context.frames, book.peak)
        return
      }
      if (book.fadeFrom !== null && start - book.fadeFrom >= total) book.fadeFrom = null
      original.call(this, context, io, frame)
      book.peak = peakOf(io, context.frames, book.peak)
    }
  }

  /** The largest |x| over `io`'s outputs' first `frames` frames and `peak` (NaN if any frame is not a number): what reading 23 reads. */
  const peakOf = (io: NodeIO, frames: number, peak: number): number => {
    let most = peak
    for (const views of io.outputs) {
      for (const view of views ?? []) {
        for (let i = 0; i < frames; i++) {
          const x = Math.abs(view[i] as number)
          if (!(x <= most)) most = x
        }
      }
    }
    return most
  }

  /** The values of each node under a curve that took no turn in this block, as it held them when it was reached. */
  const skipped = new Map<Slot, Float64Array>()
  /** The value each table's parameter held before its `run` in this block (reading 14). */
  const heldBefore = new WeakMap<RunningTable, number>()
  const wrapTable = (table: RunningTable, slot: Slot): void => {
    if (tables.has(table)) {
      tables.set(table, slot)
      return
    }
    tables.set(table, slot)
    const run = table.run
    const commit = table.commit
    const blend = table.blend
    const bookNow = (): Book => turn(tables.get(table) as Slot)
    /** Its parameter is declared at audio rate: it moved where it handed the node a buffer; at block rate, where its held value changed (reading 14). */
    const audioRate = (): boolean => factsOf((tables.get(table) as Slot).type).def.params[table.param]?.rate === 'audio'
    table.run = function (this: RunningTable, ...args: Parameters<RunningTable['run']>) {
      const book = bookNow()
      if (book.dormantNow) return
      const [values, buffers] = args
      heldBefore.set(table, values[table.param] as number)
      // At a wake, from its sources' frame 0, as in a first block (readings 2 and 17).
      if (book.wokeIn === block) args[4] = true
      run.apply(this, args)
      if (audioRate() && buffers[table.param] !== null && buffers[table.param] !== undefined) book.moved = true
    }
    table.commit = function (this: RunningTable, ...args: Parameters<RunningTable['commit']>) {
      const book = bookNow()
      if (book.dormantNow) return
      commit.apply(this, args)
      const before = heldBefore.get(table)
      const now = args[0][table.param] as number
      if (!audioRate() && before !== undefined && now !== before && !(now !== now && before !== before)) book.moved = true
    }
    table.blend = function (this: RunningTable, ...args: Parameters<RunningTable['blend']>) {
      if (bookNow().dormantNow) return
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
        slotAt.set(`${copy.key}|${node.id}`, slot)
        for (const run of node.runs) {
          wrapProcess(run)
          slots.set(run, slot)
        }
        for (const table of node.tables) wrapTable(table, slot)
      }
    }
  }

  const rendered = render(cell, 'off', {
    after(b, copies) {
      // A node that took no turn holds what it held: the engine's loop left a curve's last frame in its values after the skipped turn.
      for (const [slot, values] of skipped) {
        const { curves, tableOf } = slot.node
        for (let p = 0; p < curves.length; p++) if (curves[p] !== null && (tableOf[p] as number) < 0) slot.node.values[p] = values[p] as number
      }
      skipped.clear()
      // `TwinModel.fadeByBuffers`: whose inputs were not all silent in this block, every node of a copy that rendered it, reached or not.
      if (model.fadeByBuffers === true) {
        const now = new Map<string, Set<string>>()
        for (const copy of copies) {
          if (lastRendered.get(copy.key) !== b) continue
          const set = new Set<string>()
          for (const node of copy.stage.nodes) {
            const slot = slotAt.get(`${copy.key}|${node.id}`)
            if (slot !== undefined && slot.node === node && (structure?.feeders.get(node.id) ?? []).some((wire) => stateOf(slot, wire, true) === 'running')) set.add(node.id)
          }
          now.set(copy.key, set)
        }
        liveIn.push(now)
      }
      // A node its switch or a use kept from its turn in a block its copy rendered (the engine did not reach it): its count is cleared
      // (reading 12), and starts again at its next all-silent turn.
      if (model.countThroughAbsence !== true) {
        for (const copy of copies) {
          if ((copy.stage.clock[0] as number) === clockBefore.get(copy.key)) continue
          for (const node of copy.stage.nodes) {
            const book = books.get(`${copy.key}|${node.id}`)
            if (book !== undefined && book.calledIn !== b) book.count = null
          }
        }
      }
      // The count after each turn (readings 12 and 14).
      for (const slot of ran) {
        const book = bookOf(slot)
        // Under a quiet cause: a turn in which a table moved keeps no count; the first one after it that ends with its tables still
        // starts it again, s = that block, from the values it holds then.
        if (book.quietTurn && book.moved) {
          book.count = null
          continue
        }
        if (book.quietTurn && book.count === null) {
          book.count = book.lastEnd - slot.stage.context.frames
          book.tail = tailOf(slot)
          book.tailMax = book.tail
          book.deadline = book.count + book.tail
          book.valuesAt = Float64Array.from(slot.node.values)
          continue
        }
        if (book.count === null || model.tailOnce === true) continue
        book.tail = tailOf(slot)
        // A turn whose held values changed (a set, a curve, a table; its switch's `active` is no value its tail reads): the longest tail
        // over the count grows, and the deadline with it, from the count's start; a shorter tail never pulls it in.
        const values = slot.node.values
        const params = factsOf(slot.type).def.params
        if (book.valuesAt !== null && values.some((value, p) => params[p]?.id !== ACTIVE_PARAM && !Object.is(value, (book.valuesAt as Float64Array)[p]))) {
          book.valuesAt = Float64Array.from(values)
          if (model.deadlineFromChange === true) book.deadline = Math.max(book.deadline, book.lastEnd + book.tail)
          else {
            book.tailMax = Math.max(book.tailMax, book.tail)
            book.deadline = book.count + book.tailMax
          }
        }
      }
      after?.(b, copies)
    },
    before(b, copies) {
      block = b
      would.push(new Map())
      did.clear()
      ran = []
      // The structure in force: the version adopted before this block.
      let version = 0
      for (const event of cell.events) if (event.kind === 'install' && event.block <= b) version = event.version
      structure = structures[version] as Structure
      installFirst = cell.events.some((event) => event.kind === 'install' && event.block === b)
      refresh(copies)
      clockBefore.clear()
      for (const copy of copies) clockBefore.set(copy.key, copy.stage.clock[0] as number)
      passingBefore.clear()
      for (const copy of copies) {
        const off = (use: string): boolean => {
          const scope = copy.stage.scopes?.nodes.find((each) => each.id === use)
          const state = scope === undefined ? null : seen(scope)
          return state !== null && !state.fresh && state.state === OFF
        }
        for (const node of copy.stage.nodes) {
          const sw = seen(node)
          if (sw !== null && !sw.fresh && sw.state === OFF && sw.pass && !(structure.around.get(node.id) ?? []).some(off)) passingBefore.add(`${copy.key}|${node.id}`)
        }
      }
      if (walked !== null) {
        // The backward half for this block, from the walked run's states and what silence has stopped by now; the half by silence is
        // added as the block's nodes are reached.
        if (cell.graph === 'fx') {
          const input = cell.input ?? sine
          entryQuiet = true
          for (let i = 0; i < cell.frames && entryQuiet; i++) if (!(Math.abs(Math.fround(input(b * cell.frames + i))) < threshold)) entryQuiet = false
        }
        // A node stopped by silence reads as a running one (reading 10): no sleeper enters the walk, which reads the switches alone.
        let walk = backwardBlock(walked, b, model.sleeperReadsOnlyAudio === true ? (key, id) => books.get(`${key}|${id}`)?.asleep === true : () => false)
        // Step 6's one walk (`TwinModel.oneWalk`): the walk again with what silence will stop in this block, until the two agree.
        for (let round = 0; model.oneWalk === true && round < 8; round++) {
          const now = walk
          const sleepers = new Set([...slotAt.keys()].filter((k) => willSleep(k, now, new Set())))
          const next = backwardBlock(walked, b, (key, id) => sleepers.has(`${key}|${id}`))
          const same = [...next.dormant].every(([key, set]) => set.size === now.dormant.get(key)?.size)
          walk = next
          if (same) break
        }
        views = walk.views
        backward.push(walk.dormant)
        dormant.push(new Map([...walk.dormant].map(([key, set]) => [key, new Set(set)])))
        silent.push(new Map([...walk.dormant.keys()].map((key) => [key, new Map<string, Cause>()])))
      }
      for (const copy of copies) {
        for (const node of copy.stage.nodes) {
          const slot = slots.get(node.runs[0] as DspNode)
          if (slot === undefined) continue
          // An install's fade of the inputs of a node that does not take its turn comes to rest (reading 7); for one silence stops in
          // this block, where its turn is skipped (`wrapProcess`).
          if (dormant[b]?.get(slot.key)?.has(slot.id) === true && node.fadeDir !== 0) {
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
  return { run: { rendered, would, wakes, checks, unrested }, schedule: { dormant, backward, silent } }
}

/** The twin of `cell` on a schedule already made (`oracle`'s), under `model`: for the twin's own mutations and the hand-built checks. */
export const renderTwin = (cell: TwinCell, schedule: Schedule, model: TwinModel = {}, after?: (block: number, copies: readonly Copy[]) => void): TwinRun => twinRender(cell, { schedule }, model, after).run

/** The schedule of `cell` and its twin render, made together from the walked run's switch states (`twinRender`). */
export const oracle = (cell: TwinCell, walked: Rendered, model: TwinModel = {}): { readonly run: TwinRun; readonly schedule: Schedule } => twinRender(cell, { walked }, model)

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
  // The schedule and the twin are made together; a shift moves the schedule made and renders the twin again on it.
  const { shift, ...rules } = model
  const made = oracle(cell, walked, rules)
  const schedule = made.schedule
  const twin = shift === undefined ? made.run : renderTwin(cell, schedule, model)
  const audio = compareAudio(walked.out, twin.rendered.out, cell.frames)
  const { engine, model: reading, switches, ranges } = compareSchedule(cell, walked, schedule, twin)
  return { cell, walked, schedule, twin, audio, engine, model: reading, switches, ranges }
}

/**
 * Why a cell fails on a tree that is still step 6's: the fewest of step 6's rules (`STEP_SIX`) the twin must take back for the cell to
 * hold there, by name; `null` where it fails with all of them taken back too (a fault of the twin, of the tree, or an open reading).
 */
export const stepSixRules = (cell: TwinCell): readonly string[] | null => {
  const merged = (rules: ReadonlyArray<readonly [string, TwinModel]>): TwinModel => Object.assign({}, ...rules.map(([, model]) => model)) as TwinModel
  let rules = [...STEP_SIX]
  if (!holds(judge(cell, merged(rules)))) return null
  for (const rule of STEP_SIX) {
    const without = rules.filter((each) => each !== rule)
    if (holds(judge(cell, merged(without)))) rules = without
  }
  return rules.map(([name]) => name)
}

/** What a verdict reached: dormant node-blocks (those by silence among them), and wakes by what woke (a node that keeps its input, reset, faded, by silence, at an install). */
export const reachOf = (verdict: Verdict): { readonly dormant: number; readonly keptWakes: number; readonly fadedWakes: number; readonly otherWakes: number; readonly firstWakes: number; readonly silent: number; readonly quiet: number; readonly silentWakes: number; readonly silentResets: number; readonly installWakes: number } => {
  let dormant = 0
  let silent = 0
  let quiet = 0
  const everHeard = new Set(verdict.walked.structures.flatMap((structure) => [...structure.heard]))
  verdict.schedule.dormant.forEach((block, b) => {
    for (const [key, set] of block) {
      const rendered = verdict.walked.snaps[b]?.get(key)?.rendered === true
      if (rendered) for (const id of set) if (everHeard.has(id)) dormant++
    }
    for (const causes of verdict.schedule.silent[b]?.values() ?? []) {
      silent += causes.size
      for (const cause of causes.values()) if (cause === 'quiet') quiet++
    }
  })
  const installs = new Set(verdict.cell.events.filter((event) => event.kind === 'install').map((event) => event.block))
  // A node that keeps its input (an audio input of its own), reset at a wake after backward dormancy; and those of them that take the
  // wake fade: backward dormancy held in the block before (reading 2).
  const kept = (wake: TwinWake): boolean => !wake.first && !wake.silent && wake.reset && factsOf(wake.type).keepsInput && factsOf(wake.type).audioIns.size > 0
  const keptWakes = verdict.twin.wakes.filter(kept).length
  return {
    dormant,
    silent,
    quiet,
    keptWakes,
    fadedWakes: verdict.twin.wakes.filter((wake) => kept(wake) && wake.fade).length,
    otherWakes: verdict.twin.wakes.filter((wake) => !kept(wake) && !wake.first).length,
    firstWakes: verdict.twin.wakes.filter((wake) => wake.first).length,
    silentWakes: verdict.twin.wakes.filter((wake) => wake.silent && !wake.first).length,
    silentResets: verdict.twin.wakes.filter((wake) => wake.silent && !wake.first && wake.reset).length,
    installWakes: verdict.twin.wakes.filter((wake) => installs.has(wake.block)).length,
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The cells

export const node = (id: string, type: string, params?: Record<string, number>, whenInactive?: 'bypass'): CellNode => ({ id, type, ...(params === undefined ? {} : { params }), ...(whenInactive === undefined ? {} : { whenInactive }) })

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
export const at = (t: number, frames: number): number => Math.ceil((t * 128) / frames)

export const setAt = (block: number, id: string, value: number, param = ACTIVE_PARAM): TwinEvent => ({ block, kind: 'set', node: id, param, value })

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
 * An install over an idle voice with a filter that was never fed: a filter (a tail of about 110 blocks) after an oscillator stored off; the
 * note short; an install of the same patch, of the patch with a loose node, or none; the next note, the oscillator switched on 80 blocks
 * into it. Under step 6 the filter counted its tail from its voice's start and the cells held that an install over the idle voice kept
 * no count; from step 7 it is stopped from each note's second block (reading 13) and wakes when the oscillator comes on. Each install
 * must render as none (`sameAs`).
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
