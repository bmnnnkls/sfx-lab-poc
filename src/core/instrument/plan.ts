import {
  ACTIVE_PARAM,
  type DownmixMatrix,
  type NodeDefinition,
  type NodeSetup,
  type ParamSpec,
  type Quality,
  type ScaleCurve,
  downmixMatrix,
  findNodeDefinition,
  initialLatchEvents,
  instanceMeaning,
  isBooleanParam,
  layoutOf,
  meaningPolarity,
  paramOfPort,
  requireNodeDefinition,
  scaleCurve,
} from '../dsp'
import { type NodeChannels, type Patch, type PatchConnection, type SampleChannels, type UseScope, audioSources, channelCounts, routeDepth, sendTargets, topologicalOrder } from '../patch'
import { type DormancyMode, type PlanDormancy, compileDormancy, dormancyModeOf, switchesIn } from './plan-dormancy'
import { markReads } from './plan-reads'
import { compileScopes, scopeOrderPatch, scopeReads } from './plan-scopes'
import { BufferTable, type PlanBuffer } from './pool'
import { bufferKey, planStages } from './stages'

/*
 * The compiled plan of a graph (ADR-0005): pure data, worked out once from a patch, which `executor.ts` instantiates over
 * a buffer pool and runs. Every buffer is an index into `buffers` (`pool.ts`); every parameter an index into its
 * definition's `params`.
 *
 * A wire's channels are worked out from the sources forward (`channelCounts`, ADR-0006 rules 2 and 6): a `lift` node runs one
 * instance per channel of what reaches it, a `mono` node one channel, a `layout` node what it declares; a single source of the
 * input's channel count is read in place, anything else is summed into a buffer of the input's own: a mono source heard in
 * every channel, any other of another count through its downmix matrix (`PlanSum.downmix`; ADR-0006 rule 3, the table in
 * `docs/architecture/mixing-and-routing.md`); a parameter
 * that a wire moves has a table (`PlanTable`: its bindings, its routes, its scale), and a bound one takes no automation; the voice→shared boundaries
 * carry what reaches them, a sum of the voices into an input at the voice output's channels and the newest voice into a parameter
 * socket, downmixed to one channel (`PlanBoundary`); an instrument's voice sum and mix are as wide as its widest sink; a node whose outputs
 * only block-rate readers take renders one frame per block (`PlanNode.blockMode`, `blockModeNodes`); the module uses are scopes beside
 * each stage's nodes (`PlanStage.scopes`, `plan-scopes.ts`). The plan is computed where the engine's commands are built (`diffProject`,
 * from the flattened graph and its scopes) and posted with the structural command that names the graph (ADR-0010 rule 1); an engine made
 * to compile also compiles a command's flat patch where it applies it (`engine/patch-form.ts`).
 */

/**
 * Several wires into one input, summed into the input's own buffer before the node runs; or a wider source of a parameter
 * socket, downmixed into a one-channel buffer the socket's table reads.
 */
export interface PlanSum {
  readonly target: number
  readonly sources: readonly number[]
  /**
   * Per source, the matrix from its channels to the target's (`downmixMatrix` of `layoutOf` each count; ADR-0006 rule 3, the
   * table in `docs/architecture/mixing-and-routing.md`) where they differ and the source is not mono, else null: a source of
   * the target's count is added channel by channel, and a mono one heard in every channel. Absent when every source is null.
   */
  readonly downmix?: readonly (DownmixMatrix | null)[]
}

/** How a route reads its source (ADR-0004 "The value of a parameter" rule 3): as it is, or converted to the route's polarity (`2s − 1`, `(s + 1) / 2`). */
export type RouteShape = 'as-is' | 'to-bipolar' | 'to-unipolar'

/** A modulation route into a parameter (ADR-0004 "The value of a parameter" rule 2): its source, its depth in the knob's travel, and its shape. */
export interface PlanRoute {
  /** The wire's id, by which `track/setRouteDepth` finds it. */
  readonly id: string
  /** The source's buffer, one channel: a wider source's downmix (`PlanSum`, ADR-0006 rule 3). */
  readonly source: number
  /** −1 to 1, in units of the knob's full travel. */
  readonly depth: number
  /** The route's polarity against its source's meaning: `as-is` when they agree, and for a `pitch` or `value` source, which is read raw. */
  readonly shape: RouteShape
}

/**
 * A parameter that a wire moves (ADR-0004 "The value of a parameter"): its base is its bindings' sum, else its stored value
 * (or a curve on it), and its routes add to the base on the knob's scale. The executor evaluates it once per block from
 * the last frame of each source and ramps to it in `buffer`, or at audio rate every frame (`rate`). A structural or latched
 * parameter has none.
 */
export interface PlanTable {
  readonly param: number
  /**
   * The bindings' buffers, whose last frames add up to the base; empty when the base is the stored value. One channel each: a
   * wider source's is its downmix (`PlanSum`), as a route's `source` is.
   */
  readonly bindings: readonly number[]
  /** In a fixed order whatever the patch's order (by source, then wire id), so their sum is the same bit for bit. */
  readonly routes: readonly PlanRoute[]
  /**
   * The knob's mapping (`param-scale.ts`) and the snap (ADR-0004 "The value of a parameter" rule 6): `step` is what the
   * engine rounds to, for a parameter that means whole steps only: an option's or a boolean's step (1 when it names none),
   * a stepped count's (a `step` with `smoothMs: 0`); 0 for any other, whose `step` is only the knob's resolution.
   */
  readonly scale: { readonly curve: ScaleCurve; readonly min: number; readonly max: number; readonly step: number }
  /** Options or a boolean: the value is the block's last frame's, rounded to an index, never ramped (ADR-0004 "The value of a parameter" rule 6). */
  readonly whole: boolean
  /** `ParamSpec.rate`: `'block'` evaluates once per block and ramps, `'audio'` evaluates every frame (ADR-0004 "Rates and smoothing" rules 1 and 2; `param-table.ts`). */
  readonly rate: 'block' | 'audio'
  /**
   * How long a set from outside (a `setParam` on the base, a `setRouteDepth` on a route) ramps, in ms (`ParamSpec.smoothMs`, 10
   * when the spec says nothing; ADR-0004 "Rates and smoothing" rule 4): 0 for one that jumps, options and booleans among them.
   */
  readonly smoothMs: number
  /** Whether an automation curve is the base: a parameter with routes and no binding (ADR-0004 "The value of a parameter" rule 8). */
  readonly curve: boolean
  /** Where the ramp, or an audio-rate parameter's frames, are written: in the node's own region, so each voice has its own. */
  readonly buffer: number
}

/**
 * A node's `active` switch (ADR-0008 rule 1), on a node whose definition has one (`switchable`). The node never reads the parameter,
 * so it has no table and no automation buffer; its value is kept at `param` in the node's values like any other (the stored one,
 * then what a set from outside writes), its bindings are read by the engine, and they count as read (`markHeard`). The engine reads
 * the switch at each block's end (its bindings, a curve, the value) and in a first block as its order reaches the node (`switch.ts`).
 */
export interface PlanSwitch {
  /** `active`'s index in the definition's parameters: its last, so every other parameter keeps the index it had. */
  readonly param: number
  /** The stored value, 1 when the patch stores none (absent is on). */
  readonly value: number
  /**
   * Its bindings' sources, in the patch's order: each the buffer its wire comes from (an output of this stage or the global one, or a
   * `newest` target across the voice→shared boundary), as it is, of any width; a wider one is downmixed when it is read, as a socket
   * hears it, and nothing is summed into a buffer of the node's. Empty: its value is the stored one or a set's.
   */
  readonly bindings: readonly number[]
  /** Its bypass pairs (ADR-0008 rule 2), on a node whose definition declares any with the input wired; absent on the others. */
  readonly bypass?: PlanBypass
}

/**
 * A node's bypass pairs as the plan has them (ADR-0005 `bypass`, ADR-0008 rule 2): each pair's input buffer (what the node reads at that
 * port: its single source's, or the sum's) and output buffer, whose widths may differ (*Pan*'s mono in and stereo out, *Downmix*'s), the
 * downmix table between them (ADR-0006); the delay its `latencySamples` declare (the longest of its instances'); and whether the node is
 * bypassed while it is inactive (`whenInactive: 'bypass'`). Present wherever the definition declares a pair whose input is wired,
 * bypassed or not, so an install that changes only `whenInactive` keeps the node and fades from one leftover to the other (I4b
 * "Installs and switches"). A node set to bypass without one is off.
 */
export interface PlanBypass {
  readonly on: boolean
  readonly pairs: ReadonlyArray<{ readonly input: number; readonly output: number }>
  readonly latency: number
}

export interface PlanNode {
  readonly id: string
  readonly type: string
  /** A `lift` node running at more than one channel: one instance per channel, each handed its channel's views; otherwise one instance. */
  readonly lifted: boolean
  /** What each instance's `create` gets, in channel order (`NodeSetup.channel`). The voice's salt is filled in when a voice is instantiated. */
  readonly setups: readonly NodeSetup[]
  readonly sampleId?: string
  readonly trackId?: string
  readonly tuningId?: string
  /** Per input port, the buffer the node reads (its single source's, or the sum's); -1 when unconnected. */
  readonly inputs: readonly number[]
  readonly outputs: readonly number[]
  /** Per output port, 1 where something reads it and 0 where nothing does (`markReads`, ADR-0005 `NodeIO.read`). */
  readonly read: readonly number[]
  readonly sums: readonly PlanSum[]
  /** The parameters a wire moves, in parameter order. */
  readonly tables: readonly PlanTable[]
  /** Every parameter's value before anything sets it: the stored one, else the default. */
  readonly values: readonly number[]
  /**
   * Per parameter, the latch events (ADR-0005 `latch`) its first block shows: a latched parameter the patch stores counts
   * as one set from outside (a switch stored on pulses once). 0 elsewhere.
   */
  readonly latched: readonly number[]
  /**
   * Per parameter, how long a set from outside ramps, in ms (ADR-0004 "Rates and smoothing" rule 4; `smoothMsOf`): 0 for one
   * that jumps (options, booleans, stepped counts and switches, a latched or a structural parameter).
   */
  readonly smoothMs: readonly number[]
  /**
   * Per parameter, the graph-region buffer an automation curve is written to; -1 for a structural one, which takes none,
   * and for one with a table: a bound parameter takes no curve, and a routed one reads its curve as its base (`PlanTable.curve`).
   */
  readonly automation: readonly number[]
  /** For a sink (`Output`, `Track out`): the buffer of its first input, which the graph's output adds up; -1 otherwise. */
  readonly sink: number
  /**
   * Block mode (ADR-0005 "Rates are decided by the executor, not by the wire"; `blockModeNodes`): the node renders one frame that
   * stands for the block (`ctx.hop` its frames), written at the block's last index, where every reader takes it; false, the
   * block's frames. The executor still renders the whole block where one frame would not be exact (`executor.ts`).
   */
  readonly blockMode: boolean
  /**
   * What reaches the node, by the sources' node and port ids (`bufferKey`), never by buffer: one entry per input port (its sources
   * in the patch's order), then one per table, in `tables`' order (its parameter, rate, bindings and routes, each route with its
   * id and shape), then, for a switch with bindings, one for them. An install compares it with the running plan's (ADR-0010 rules
   * 3 and 4, I4a decision 9): a node whose wiring differs is rewired, and a table whose entry is the same carries its state.
   */
  readonly wiring: readonly string[]
  /**
   * The node has a path to a sink or to a `sideEffects` node (an indicator, a send, a tap) through the buffers the plan reads, so
   * an edit of it can be heard: an install that changes it ducks (I4a decision 9).
   */
  readonly heard: boolean
  /** Its `active` switch, on a node whose definition has one; absent on the others. */
  readonly switch?: PlanSwitch
}

export interface PlanStage {
  /** Nodes in execution order. */
  readonly nodes: readonly PlanNode[]
  /**
   * The module uses with nodes in this stage (`PlanScope`, ADR-0008 rules 12 to 18, I4b decision 4), outermost first; absent when it has
   * none. They are records beside the nodes: with every use active the stage's nodes, buffers and order are the flat patch's.
   */
  readonly scopes?: readonly PlanScope[]
  /**
   * The sinks inside a use whose input is not theirs alone (`PlanSinkInput`): what the graph's mix reads of each instead of its input, so a
   * use's fade never touches what another reader reads. Absent with none.
   */
  readonly sinkInputs?: readonly PlanSinkInput[]
  /**
   * Its reader lists, its unheard nodes and the nodes that may stop when nothing arrives (`plan-dormancy.ts`, ADR-0008 rules 7 to 10):
   * what the worklet reads to skip what need not run (`dormancy.ts`, `silence.ts`). Absent where nothing is ever dormant.
   */
  readonly dormancy?: PlanDormancy
}

/**
 * A sink (an *Output*, a *Track out*) inside a use whose input buffer another node reads too, or a node outside the use writes (I4b
 * "Module uses as scopes"): the graph's mix reads `buffer` for it (added after every other buffer), which the sink's turn fills with its
 * input while the uses around it run plainly, faded while one fades, and silence while one is off.
 */
export interface PlanSinkInput {
  readonly node: number
  readonly buffer: number
}

/** The buffer the graph's mix reads for the sink `node` of `stage` (`PlanNode.sink`, or its `PlanSinkInput`'s). */
export const sinkBufferOf = (stage: PlanStage, node: number): number => {
  const inputs = stage.sinkInputs
  if (inputs !== undefined) for (const input of inputs) if (input.node === node) return input.buffer
  return (stage.nodes[node] as PlanNode).sink
}

/**
 * The port points on `buffer` in `stage` (`PlanPoint`), as `[scope, point]`, outermost use first: the uses a reader outside all of them
 * crosses to read it.
 */
export const pointsOn = (stage: PlanStage, buffer: number): Array<readonly [number, number]> => {
  const found: Array<readonly [number, number]> = []
  stage.scopes?.forEach((scope, s) => scope.points.forEach((point, p) => {
    if (point.buffer === buffer && point.kind === 'port') found.push([s, p])
  }))
  // The scopes are outermost first; a use's id is a prefix of those inside it.
  return found.sort((a, b) => (stage.scopes?.[a[0]]?.id.split('/').length ?? 0) - (stage.scopes?.[b[0]]?.id.split('/').length ?? 0))
}

/**
 * A boundary point (ADR-0008 rule 17): a buffer of this stage that a use's switch treats as a node's switch treats the node's own output,
 * right after `producer`'s turn, run or skipped: faded in place, cleared once, or a pair passed into it (`scope.ts`). Its kinds:
 * * `port`: an inner output one or more of the use's output ports expose (ports on one inner output are one point: the definition gives
 *   them one pairing), read in place by the readers outside the use, in this stage and after it;
 * * `crossing`: the buffer a pair whose inner path crosses stages crosses on, which the pair is passed into in this stage part (nothing
 *   is faded there: the next part fades it at its own boundary, as two bypassed nodes in series do);
 * * `sink`: a sink's input that is the sink's alone, faded and cleared with the use (bypassed, it is off: what leaves the graph from inside
 *   a use passes nothing).
 */
export interface PlanPoint {
  /** The use's output port (the first of those on this inner output); empty for a crossing's or a sink's. */
  readonly port: string
  readonly buffer: number
  readonly producer: number
  readonly kind: 'port' | 'crossing' | 'sink'
  /** A pair passes to it (`PlanScope.bypass.pairs`). */
  readonly paired: boolean
  /**
   * The nodes of this stage that read it from inside the use (members reading the inner output its port exposes, not inside a use within
   * this one with a point on the same buffer), and the producers of the points whose pairs pass it from inside: while the use fades, they
   * read the frames from before its fade, swapped in around their turn. Empty for every use of the shipped content.
   */
  readonly readers: readonly number[]
}

/** A bypass pair's part in a stage: its input as this stage reads it (`input`, a buffer), the point it passes to, and its latency there. */
export interface PlanScopePair {
  readonly input: number
  readonly point: number
  /**
   * What the pair's part is, the same in the plans before and after an install while it is: the declared pair's ports, what it passes
   * (its outer sources' `bufferKey`s, or the crossing it is given), and its input's and its output's widths. A kept use keeps a part's latency line by it (`StageBuild.makeScope`),
   * and an install whose bypassed use's parts change ducks (`install-match.ts`).
   */
  readonly key: string
  /**
   * The largest sum of `latencySamples` along the inner paths from the pair's input to its output (ADR-0008 rule 16), or this part's share
   * of it where the pair is passed in several stage parts: the longest inner path to the buffer it crosses on, then the rest.
   */
  readonly latency: number
}

/**
 * A module use's part in one stage (ADR-0008 rules 12 to 18): its switch (the use's `active`: its stored value and the sources of the
 * wires into its socket, which the engine reads as it reads a node's), its members here (every node inside it, at any depth), the use
 * around it here, its boundary points, and its bypass pairs (`whenInactive: 'bypass'` makes them pass: `on`). A use with nodes in
 * several stages has a part in each, all switched by the same value.
 */
export interface PlanScope {
  /** The use's flat id: its members' ids start with it and a `/`. */
  readonly id: string
  readonly value: number
  readonly bindings: readonly number[]
  /** The socket wires' sources (`bufferKey`s), for an install: a scope whose wiring is the same keeps its switch's holds. */
  readonly wiring: string
  readonly members: readonly number[]
  /** The use around it, by its index in this stage's scopes; -1 for none. */
  readonly parent: number
  readonly points: readonly PlanPoint[]
  readonly bypass?: { readonly on: boolean; readonly pairs: readonly PlanScopePair[]; readonly sums: readonly PlanSum[] }
  /**
   * The output ports of the use's pairs not passed in this graph (`plan-scopes.ts`): the pair's inner path crosses stages on a buffer that
   * is also exposed with another pairing (unpaired, or paired with another input), which cannot carry the pair (ADR-0008 rules 14 and 17).
   * Bypassed, the use is off at those outputs. The same in every part of the use; absent with none.
   */
  readonly refused?: readonly string[]
  /**
   * A node inside the use, in any stage, keeps its input in its state (it declares a tail or a gap, or a latency) and has an audio input
   * wired: the use's switch takes two fades, as such a node's does (ADR-0008 rules 3 and 4), its boundary's heard and those nodes' inputs'
   * unheard. The same in every part of the use.
   */
  readonly inputFade: boolean
}

/**
 * Where a graph replaces non-finite frames with 0 and counts them (ADR-0003 "Safety"): the voice sum (after the voices, before
 * the shared stage), each input of the shared stage (a boundary's target, after the voices), the instrument's mix (after the
 * shared stage's sinks are added, before the track's insert graph reads it), and the track's output (an insert graph's out,
 * after its stage). The engine's send boards are the fifth point (`AudioBoard.readFinite`).
 */
export interface SanitizePoint {
  readonly kind: 'voice-sum' | 'shared-input' | 'mix' | 'track-output'
  readonly buffer: number
}

/**
 * One voice output read by the shared stage, into a graph buffer (ADR-0004 "Voices and visibility", ADR-0006 rule 4): `sum`, wired
 * to an input, is added up over the sounding voices channel by channel, into a target of the voice output's channels; `newest`,
 * wired to a parameter socket (a binding or a route), is the newest sounding voice's buffer, copied into a one-channel target (a
 * wider output downmixed by the table, ADR-0006 rule 3), and while no voice sounds its last frame, held. An output wired to both
 * has a boundary of each kind, each with its own target.
 */
export interface PlanBoundary {
  readonly key: string
  readonly kind: 'sum' | 'newest'
  /** The voice-region buffer of the voice output; -1 when the port does not exist. */
  readonly source: number
  readonly target: number
}

interface PlanBase {
  /** The sample rate it was compiled for (`PlanSettings.sampleRate`): an engine refuses a plan of another (ADR-0010 rule 1). */
  readonly sampleRate: number
  readonly buffers: readonly PlanBuffer[]
  readonly graphFrames: number
  readonly voiceFrames: number
  readonly sanitize: readonly SanitizePoint[]
  /** Every node output's buffer by `bufferKey`, and the boundary sums under their voice output's key (a `newest` target is in `boundaries` only). */
  readonly outputs: ReadonlyMap<string, number>
}

/** An instrument's patch: the global, voice and shared stages of `planStages`, and the mix they add up to. */
export interface InstrumentPlan extends PlanBase {
  readonly global: PlanStage
  readonly voice: PlanStage
  readonly shared: PlanStage
  readonly boundaries: readonly PlanBoundary[]
  /**
   * What the voices' sinks add up to, before anything of the shared stage is added: as wide as the widest voice sink (one channel
   * for a mono patch, and with no voice sink), a narrower sink heard as the table widens it (mono in every channel).
   */
  readonly voiceSum: number
  /**
   * The instrument's output (`Instrument.render`): the voice sum, then the shared stage's sinks added; as wide as the voice sum and
   * the widest shared sink (ADR-0006 rule 4: one channel for every mono patch).
   */
  readonly mix: number
}

/** The channels an instrument renders (`Instrument.output`): its mix's, what its insert graph's *Track in* is handed (ADR-0006 rule 4). */
export const instrumentWidth = (plan: InstrumentPlan): number => (plan.buffers[plan.mix] as PlanBuffer).channels

/** A graph with one copy of every node, in topological order: an insert graph, or the helpers of a note graph. */
export interface GraphPlan extends PlanBase {
  readonly stage: PlanStage
  /** The channels the graph's owner hands its *Track in*, as compiled (`compileGraphPlan`'s `input`): one when it was given none. */
  readonly input: number
  /**
   * What the mix order reads of the graph (`Engine.buildMixOrder`), from its patch's nodes: the return tracks its *Send* nodes send to
   * (`sendTargets`) and the tracks its *Track audio* nodes read (`audioSources`). Taken from the patch, not the stage, so a graph that
   * runs nothing (a cyclic one) still orders the mix as its patch does.
   */
  readonly sendTargets: readonly string[]
  readonly audioSources: readonly string[]
  /** The graph's output, at the owner's layout (two channels for a stereo one): its sinks added up, a narrower one heard in every channel. */
  readonly out: number
}

export interface PlanSettings {
  readonly sampleRate: number
  /**
   * The project's quality setting (ADR-0011 rule 3), written into the setups of the nodes whose definitions declare `oversampling`;
   * every other node's says `normal`, so a change of it rebuilds only the nodes that read it. Absent is `normal`.
   */
  readonly quality?: Quality
  /**
   * The project's samples (`SampleInfo` by id): a sampler's output has its sample's played count (`playedChannels`, ADR-0006),
   * worked out here. Absent, every sampler plays one channel.
   */
  readonly samples?: SampleChannels
  /**
   * Block mode (ADR-0005): `false` renders every node's whole block, for the tests and the harness that compare the two renders
   * (they agree within 1e-6); absent, the process's default (`setBlockModeDefault`), on.
   */
  readonly blockMode?: boolean
  /**
   * The fewest channels a voice's audio reaches the voice sum and the `sum` boundaries with (ADR-0007 rule 3, I3b decision 8): two
   * while the instrument's unison spreads its lanes (more than one lane, `spread` above 0), so the voice sum, those boundaries and the
   * shared nodes behind them are at least stereo; 1 (absent) otherwise, every width what the patch makes. An instrument's plan only.
   */
  readonly voiceWidth?: number
  /**
   * The patch's module uses (`flattenScopes`, I4b decision 4): compiled into each stage's `scopes`, beside its nodes. Absent, none: every
   * use plays as its contents, always on.
   */
  readonly scopes?: readonly UseScope[]
  /**
   * Dormancy (`plan-dormancy.ts`): `walk` (absent: the process's default, `setDormancyDefault`), `static` (only the nodes no sink reads
   * are skipped: the tests and the harness that render the same content with the walks and without), or `off` (nothing skipped, and every
   * output read (`PlanNode.read`): a note graph's helpers, whose outputs the note graph reads from outside the plan).
   */
  readonly dormancy?: DormancyMode
}

let blockModeDefault = true

/**
 * Block mode for every plan compiled without `PlanSettings.blockMode`: on, unless a test or the harness turns it off to render
 * the same content both ways (the engine builds its graphs without settings of its own).
 */
export const setBlockModeDefault = (on: boolean): void => {
  blockModeDefault = on
}

/** The default smoothing of a value set from outside, in ms (ADR-0004 "Rates and smoothing" rule 4). */
const DEFAULT_SMOOTH_MS = 10

/** A boolean parameter (`isBooleanParam`): it never ramps, like an option (ADR-0004 "The value of a parameter" rule 6). */
const isBoolean = isBooleanParam

/**
 * How long a value set from outside ramps, in ms (ADR-0004 "Rates and smoothing" rule 4, ADR-0005 `smoothMs`): the spec's, 10 when
 * it says nothing, and 0 for a parameter that jumps: options and booleans (never ramped), a latched one (it counts the sets, never
 * ramped) and a structural one (read in `create`).
 */
const smoothMsOf = (spec: ParamSpec): number => {
  if (spec.options !== undefined || isBoolean(spec) || spec.latch !== undefined || spec.structural === true) return 0
  return spec.smoothMs ?? DEFAULT_SMOOTH_MS
}

/** What the engine rounds a parameter to: an option's or a boolean's step, a stepped count's (`smoothMs: 0`), else nothing. */
const snapStep = (spec: ParamSpec, whole: boolean): number => {
  if (whole) return spec.step ?? 1
  return spec.step !== undefined && spec.smoothMs === 0 ? spec.step : 0
}

/** How a route reads a source of this meaning (ADR-0004 "The value of a parameter" rules 2 and 3): its own polarity, or the source's when it names none. */
const routeShape = (meaning: ReturnType<typeof meaningPolarity>, polarity: PatchConnection['polarity']): RouteShape => {
  if (meaning === null) return 'as-is'
  const wanted = polarity ?? meaning
  if (wanted === meaning) return 'as-is'
  return wanted === 'bipolar' ? 'to-bipolar' : 'to-unipolar'
}

/**
 * The nodes that render in block mode (ADR-0005 "Rates are decided by the executor, not by the wire"; the plan's "Block mode"):
 * those whose definition declares `blockMode`, with no wire into an input of their own that carries `gate` or `trigger` (an
 * edge inside a block can't be told from one frame), and whose every output is read at block rate only: by a parameter's
 * binding or route that has a block-rate table (`rate: 'block'`, or options and booleans, block-valued at any rate), or by an
 * input of a node in block mode itself. Anything else that reads an output keeps the node at full rate: an audio-rate
 * parameter, an input of a node at full rate (a sink among them), a voice output read across into the shared stage
 * (`crosses`: the boundary adds the whole block up, and a voice's silence is judged on it). A wire nothing reads (into a
 * structural or latched parameter, a route into a `bindingsOnly` one, a port the reader doesn't have) counts for nothing, as
 * `compileStage` ignores it. Worked out from the last node back: whether a node is in block mode depends on its readers.
 */
const blockModeNodes = (patch: Patch, order: readonly string[], crosses: (from: string, to: string) => boolean): ReadonlySet<string> => {
  const nodesById = new Map(patch.nodes.map((node) => [node.id, node]))
  const found = new Set<string>()
  for (let k = order.length - 1; k >= 0; k--) {
    const id = order[k] as string
    const node = nodesById.get(id)
    const definition = node && findNodeDefinition(node.type)
    if (!definition || definition.blockMode !== true) continue
    // A node whose bypass is delayed feeds its line every frame it is given (ADR-0008 rule 2, `switch-bypass.ts`): never one frame.
    if (definition.bypass !== undefined && definition.bypass.length > 0 && definition.latencySamples !== undefined) continue
    let full = false
    for (const connection of patch.connections) {
      if (full) break
      if (connection.to.node === id && nodesById.has(connection.from.node)) {
        const port = definition.inputs.find((candidate) => candidate.id === connection.to.port)
        if (port && (port.carries === 'gate' || port.carries === 'trigger')) full = true
      }
      if (connection.from.node !== id || !definition.outputs.some((port) => port.id === connection.from.port)) continue
      const reader = nodesById.get(connection.to.node)
      const readerDefinition = reader && findNodeDefinition(reader.type)
      if (!readerDefinition) continue
      const paramId = paramOfPort(connection.to.port)
      if (paramId !== undefined) {
        const spec = readerDefinition.params.find((candidate) => candidate.id === paramId)
        if (!spec || spec.structural === true || spec.latch !== undefined || (connection.role === 'route' && spec.bindingsOnly === true)) continue
        const whole = spec.options !== undefined || isBoolean(spec)
        if ((spec.rate === 'audio' && !whole) || crosses(id, connection.to.node)) full = true
      } else if (readerDefinition.inputs.some((port) => port.id === connection.to.port)) {
        if (!found.has(connection.to.node) || crosses(id, connection.to.node)) full = true
      }
    }
    if (!full) found.add(id)
  }
  return found
}

/** The channels of a graph with no node to compile. */
const NO_COUNTS: ReadonlyMap<string, NodeChannels> = new Map()

/** No node in block mode: a plan compiled with it off. */
const NO_BLOCK_MODE: ReadonlySet<string> = new Set()

/** `NodeSetup.structural`: the structural parameters' values at their index, 0 elsewhere. */
const structuralValues = (definition: NodeDefinition, values: readonly number[]): Float64Array =>
  Float64Array.from(definition.params, (spec, index) => (spec.structural === true ? (values[index] as number) : 0))

/** How a sum takes a source of `from` channels into a target of `to`: as it is (the same count, or mono heard in every channel), else the table's downmix. */
const downmixOf = (from: number, to: number): DownmixMatrix | null => (from === to || from === 1 ? null : downmixMatrix(layoutOf(from), layoutOf(to)))

/**
 * A switchable node's bypass pairs (`PlanBypass`): each pair the definition declares whose input is wired, by its buffers; none, nothing
 * (the node is off when inactive, whatever `whenInactive` says).
 */
const bypassOf = (definition: NodeDefinition, on: boolean, inputs: readonly number[], outputs: readonly number[], setups: readonly NodeSetup[]): { bypass?: PlanBypass } => {
  const pairs: Array<{ readonly input: number; readonly output: number }> = []
  for (const pair of definition.bypass ?? []) {
    const input = inputs[definition.inputs.findIndex((port) => port.id === pair.input)] ?? -1
    const output = outputs[definition.outputs.findIndex((port) => port.id === pair.output)] ?? -1
    if (input >= 0 && output >= 0) pairs.push({ input, output })
  }
  if (pairs.length === 0) return {}
  const latency = Math.max(0, ...setups.map((setup) => Math.round(definition.latencySamples?.(setup) ?? 0)))
  return { bypass: { on, pairs, latency } }
}

/**
 * One stage: its nodes in `order`, their buffers in `region`, their channels from `counts` (`channelCounts`). `outputs` holds
 * the buffers of other stages this one reads (the global stage's, the boundary sums) and gains this stage's. `sockets` holds what a parameter socket reads in place of an
 * output of another stage: the shared stage's `newest` targets, under their voice output's key.
 */
const compileStage = (
  patch: Patch,
  order: readonly string[],
  region: 'graph' | 'voice',
  table: BufferTable,
  outputs: Map<string, number>,
  settings: PlanSettings,
  blockMode: ReadonlySet<string>,
  counts: ReadonlyMap<string, NodeChannels>,
  sockets?: ReadonlyMap<string, number>,
): PlanStage => {
  const nodesById = new Map(patch.nodes.map((node) => [node.id, node]))
  const nodes: PlanNode[] = []

  for (const id of order) {
    const node = nodesById.get(id)
    if (!node) continue
    const definition = requireNodeDefinition(node.type)
    const policy = definition.channels ?? 'lift'
    const count = counts.get(id) as NodeChannels
    // A `lift` node at N channels runs N instances; its undeclared ports have N channels, one per instance. A `layout` node's
    // undeclared ports have its count (what reaches it: `Track in`'s output, `Output`'s input; ADR-0006 rule 4), and a `mono`
    // node is one channel.
    const lifted = policy === 'lift' && count.channels > 1

    const outputSlots = definition.outputs.map((port, p) => {
      const buffer = table.add(region, count.outputs[p] as number)
      outputs.set(bufferKey(id, port.id), buffer)
      return buffer
    })

    const sums: PlanSum[] = []
    const wiring: string[] = []
    const inputSlots = definition.inputs.map((port, p) => {
      const keys = patch.connections
        .filter((connection) => connection.to.node === id && connection.to.port === port.id)
        .map((connection) => bufferKey(connection.from.node, connection.from.port))
        .filter((key) => outputs.has(key))
      wiring.push(JSON.stringify(keys))
      const sources = keys.map((key) => outputs.get(key) as number)
      if (sources.length === 0) return -1
      const channels = count.inputs[p] as number
      const single = sources.length === 1 && table.buffers[sources[0] as number]?.channels === channels
      const input = single ? (sources[0] as number) : table.add(region, channels)
      if (!single) {
        const downmix = sources.map((source) => downmixOf((table.buffers[source] as PlanBuffer).channels, channels))
        sums.push(downmix.some((matrix) => matrix !== null) ? { target: input, sources, downmix } : { target: input, sources })
      }
      return input
    })

    // A parameter socket reads one channel: a wider source is downmixed by the table into a one-channel buffer of the node's,
    // through a sum as into a declared one-channel port, so a socket and a port hear the same (ADR-0006 rule 3). One buffer per
    // source, however many of the node's sockets read it.
    const socketBuffers = new Map<number, number>()
    const socketSource = (source: number): number => {
      const channels = (table.buffers[source] as PlanBuffer).channels
      if (channels === 1) return source
      let target = socketBuffers.get(source)
      if (target === undefined) {
        target = table.add(region, 1)
        socketBuffers.set(source, target)
        sums.push({ target, sources: [source], downmix: [downmixOf(channels, 1)] })
      }
      return target
    }

    // The wires into parameter sockets: bindings in the patch's order (they add up as before), routes sorted. A structural or
    // latched parameter takes neither, and a `bindingsOnly` one no route (ADR-0004 "The value of a parameter" rule 7).
    const bindings = new Map<number, number[]>()
    const bindingKeys = new Map<number, string[]>()
    const routes = new Map<number, Array<PlanRoute & { readonly key: string }>>()
    // The switch is the engine's, not the node's (ADR-0008 rule 1): its bindings go to the plan's switch as their sources are, never
    // to a table (and a route into it is none: it takes bindings only).
    const switchParam = definition.params.findIndex((spec) => spec.id === ACTIVE_PARAM)
    const switchBindings: number[] = []
    const switchKeys: string[] = []
    for (const connection of patch.connections) {
      const paramId = connection.to.node === id ? paramOfPort(connection.to.port) : undefined
      const key = bufferKey(connection.from.node, connection.from.port)
      const wired = paramId === undefined ? undefined : (sockets?.get(key) ?? outputs.get(key))
      const param = paramId === undefined ? -1 : definition.params.findIndex((spec) => spec.id === paramId)
      const spec = definition.params[param]
      if (wired === undefined || !spec || spec.structural === true || spec.latch !== undefined) continue
      if (param === switchParam) {
        if (connection.role !== 'route') {
          switchBindings.push(wired)
          switchKeys.push(key)
        }
        continue
      }
      if (connection.role !== 'route') {
        bindings.set(param, [...(bindings.get(param) ?? []), socketSource(wired)])
        bindingKeys.set(param, [...(bindingKeys.get(param) ?? []), key])
        continue
      }
      if (spec.bindingsOnly === true) continue
      const source = socketSource(wired)
      const from = nodesById.get(connection.from.node)
      const fromDefinition = from && requireNodeDefinition(from.type)
      const port = fromDefinition?.outputs.find((candidate) => candidate.id === connection.from.port)
      const meaning = from && fromDefinition && port ? instanceMeaning(fromDefinition, port, from.params) : 'value'
      const route = { id: connection.id, source, depth: routeDepth(connection.depth), shape: routeShape(meaningPolarity(meaning), connection.polarity), key }
      routes.set(param, [...(routes.get(param) ?? []), route])
    }
    const tables: PlanTable[] = []
    definition.params.forEach((spec, param) => {
      const bound = bindings.get(param) ?? []
      const routed = (routes.get(param) ?? []).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      if (bound.length === 0 && routed.length === 0) return
      const whole = spec.options !== undefined || isBoolean(spec)
      wiring.push(JSON.stringify([param, spec.rate ?? 'block', bindingKeys.get(param) ?? [], routed.map((route) => [route.key, route.id, route.shape])]))
      tables.push({
        param,
        bindings: bound,
        routes: routed.map(({ key: _, ...route }) => route),
        scale: { curve: scaleCurve(spec), min: spec.min, max: spec.max, step: snapStep(spec, whole) },
        whole,
        rate: spec.rate ?? 'block',
        smoothMs: smoothMsOf(spec),
        curve: bound.length === 0,
        buffer: table.add(region, 1),
      })
    })
    // A bound switch's wires after the tables (I4b step 2): a node that gains or loses one, or whose switch reads another source, is
    // rewired at an install, not kept on its old sources. An unbound switch adds nothing, so the wiring of every other node stays.
    if (switchKeys.length > 0) wiring.push(JSON.stringify([ACTIVE_PARAM, switchKeys]))

    const values = definition.params.map((spec) => node.params[spec.id] ?? spec.default)
    const latched = definition.params.map((spec) => initialLatchEvents(spec, node.params[spec.id]))
    // Curves land in the graph region, once for every voice.
    const moved = new Set(tables.map((entry) => entry.param))
    const automation = definition.params.map((spec, index) => (moved.has(index) || spec.structural === true || index === switchParam ? -1 : table.add('graph', 1)))
    const structural = structuralValues(definition, values)
    // A `layout` node is told its widest port's channels; a lifted instance and a `mono` node see one channel (ADR-0005).
    const setupChannels = policy === 'layout' ? Math.max(1, ...count.inputs, ...count.outputs) : 1
    const setups: NodeSetup[] = Array.from({ length: lifted ? count.channels : 1 }, (_, channel) => ({
      sampleRate: settings.sampleRate,
      structural,
      channels: setupChannels,
      layout: layoutOf(setupChannels),
      channel,
      quality: definition.oversampling === undefined ? 'normal' : (settings.quality ?? 'normal'),
      voiceSalt: 0,
      lane: 0,
    }))

    nodes.push({
      id,
      type: node.type,
      lifted,
      setups,
      ...(node.sampleId === undefined ? {} : { sampleId: node.sampleId }),
      ...(node.trackId === undefined ? {} : { trackId: node.trackId }),
      ...(node.tuningId === undefined ? {} : { tuningId: node.tuningId }),
      inputs: inputSlots,
      outputs: outputSlots,
      // Worked out once the plan is whole (`markReads`).
      read: [],
      sums,
      tables,
      values,
      latched,
      smoothMs: definition.params.map(smoothMsOf),
      automation,
      sink: definition.sink === true ? (inputSlots[0] ?? -1) : -1,
      blockMode: blockMode.has(id),
      wiring,
      // Worked out once every stage is compiled (`markHeard`).
      heard: false,
      ...(switchParam < 0 ? {} : { switch: { param: switchParam, value: values[switchParam] as number, bindings: switchBindings, ...bypassOf(definition, node.whenInactive === 'bypass', inputSlots, outputSlots, setups) } }),
    })
  }
  return { nodes }
}

/**
 * Marks every node that has a path to a sink or to a `sideEffects` node (`PlanNode.heard`, I4a decision 9), through the buffers
 * the plan reads: a node's inputs, its sums' sources and its tables' bindings and routes, a boundary's target standing for its voice
 * output (`across`). A switch's bindings are read too, by the engine for the node they switch (ADR-0008 rule 1): a node whose only
 * reader is a heard node's `active` is heard. Walked back from those nodes; the nodes are the plan's own, made for it, so they are
 * marked in place.
 */
const markHeard = (stages: readonly PlanStage[], across: ReadonlyMap<number, number> = new Map(), extra: ReadonlyMap<PlanNode, readonly number[]> = new Map()): void => {
  const nodes = stages.flatMap((stage) => stage.nodes) as Array<PlanNode & { heard: boolean }>
  const producer = new Map<number, number>()
  nodes.forEach((node, index) => {
    for (const buffer of node.outputs) producer.set(buffer, index)
  })
  // Each node's sources, by index: the producers of every buffer it reads, and of the switches of the uses around it (`extra`: the
  // engine reads a use's switch for the nodes inside it, ADR-0008 rule 13).
  const sources = nodes.map((node) => {
    const read = [
      ...node.inputs.filter((buffer) => buffer >= 0),
      ...node.sums.flatMap((sum) => sum.sources),
      ...node.tables.flatMap((table) => [...table.bindings, ...table.routes.map((route) => route.source)]),
      ...(node.switch?.bindings ?? []),
      ...(extra.get(node) ?? []),
    ]
    const found = new Set<number>()
    for (const buffer of read) {
      const from = producer.get(across.get(buffer) ?? buffer)
      if (from !== undefined) found.add(from)
    }
    return [...found]
  })
  const stack = nodes.flatMap((node, index) => (node.sink >= 0 || requireNodeDefinition(node.type).sideEffects === true ? [index] : []))
  for (const index of stack) (nodes[index] as PlanNode & { heard: boolean }).heard = true
  while (stack.length > 0) {
    for (const from of sources[stack.pop() as number] as number[]) {
      const node = nodes[from] as PlanNode & { heard: boolean }
      if (node.heard) continue
      node.heard = true
      stack.push(from)
    }
  }
}

/** `stage` with its dormancy (`compileDormancy`), or as it is where nothing in it is ever dormant. */
const withDormancy = (stage: PlanStage, context: Parameters<typeof compileDormancy>[1]): PlanStage => {
  const dormancy = compileDormancy(stage, context)
  return dormancy === undefined ? stage : { ...stage, dormancy }
}

/**
 * An instrument's plan: the global stage first (its buffers are what the other two read, shared by all voices), then the
 * shared stage, fed by the global buffers and the boundaries' targets (its inputs the sums, its parameter sockets the newest
 * voice's copies), then the voice stage, laid out once and instantiated per voice. Throws for a cyclic patch, as `planStages` does.
 */
export const compileInstrumentPlan = (patch: Patch, settings: PlanSettings): InstrumentPlan => {
  const useScopes = settings.scopes ?? []
  // A use's socket wires are edges of the sort from their sources to every node inside the use (I4b "Module uses as scopes"); with none,
  // the patch itself, so every plan of a patch without one is as it was.
  const stages = planStages(scopeOrderPatch(patch, useScopes))
  const crosses = (from: string, to: string): boolean => stages.stages.get(from) === 'voice' && stages.stages.get(to) === 'shared'
  const blockMode = (settings.blockMode ?? blockModeDefault) ? blockModeNodes(patch, [...stages.globalOrder, ...stages.voiceOrder, ...stages.sharedOrder], crosses) : NO_BLOCK_MODE
  // The voice→shared boundaries carry what reaches them (ADR-0006 rule 4): a wire across one delivers its source's channels, so a
  // shared node behind a stereo voice output runs at two.
  // A spread unison's voice reaches the shared stage at two channels at least (`PlanSettings.voiceWidth`), so a shared node behind it
  // runs at that width.
  const least = Math.max(1, Math.round(settings.voiceWidth ?? 1))
  const ends = least > 1 ? { least: (wire: PatchConnection) => (crosses(wire.from.node, wire.to.node) ? least : 1) } : undefined
  const counts = channelCounts(patch, requireNodeDefinition, ends, settings.samples)
  const table = new BufferTable()
  const globalOutputs = new Map<string, number>()
  const global = compileStage(patch, stages.globalOrder, 'graph', table, globalOutputs, settings, blockMode, counts)

  // A `sum` target has its voice output's channels, the voices added channel by channel; a `newest` one is one channel, what a
  // parameter socket reads (a wider output downmixed into it by the table).
  const sums = stages.boundaries.map((key) => [key, table.add('graph', Math.max(least, outputChannels(patch, counts, key)))] as const)
  const newest = stages.newest.map((key) => [key, table.add('graph', 1)] as const)
  const sharedOutputs = new Map([...globalOutputs, ...sums])
  const shared = compileStage(patch, stages.sharedOrder, 'graph', table, sharedOutputs, settings, blockMode, counts, new Map(newest))

  const voiceOutputs = new Map(globalOutputs)
  const voice = compileStage(patch, stages.voiceOrder, 'voice', table, voiceOutputs, settings, blockMode, counts)
  const boundary = (kind: PlanBoundary['kind']) => ([key, target]: readonly [string, number]): PlanBoundary => ({ key, kind, source: voiceOutputs.get(key) ?? -1, target })
  const boundaries = [...sums.map(boundary('sum')), ...newest.map(boundary('newest'))]
  const newestTargets = new Map(newest)
  const scopeExtra = new Map([...scopeReads(global, useScopes, globalOutputs), ...scopeReads(voice, useScopes, voiceOutputs), ...scopeReads(shared, useScopes, sharedOutputs, newestTargets)])
  markHeard([global, voice, shared], new Map(boundaries.filter(({ source }) => source >= 0).map(({ source, target }) => [target, source])), scopeExtra)
  const sinkChannels = (stage: PlanStage): number => stage.nodes.reduce((widest, node) => (node.sink >= 0 ? Math.max(widest, (table.buffers[node.sink] as PlanBuffer).channels) : widest), 1)
  // A spread unison's voice sum is two channels at least, when the voice has a sink to sum.
  const voiceChannels = voice.nodes.some((node) => node.sink >= 0) ? Math.max(least, sinkChannels(voice)) : sinkChannels(voice)
  const voiceSum = table.add('graph', voiceChannels)
  const mix = table.add('graph', Math.max(voiceChannels, sinkChannels(shared)))
  // The uses' parts in each stage, after every other buffer: what they add (a pair's sum of several sources, a sink's input of its own)
  // moves no index of the flat patch's plan.
  const [globalStage, voiceStage, sharedStage] = compileScopes(
    [
      { stage: global, outputs: globalOutputs, region: 'graph' },
      { stage: voice, outputs: voiceOutputs, region: 'voice' },
      { stage: shared, outputs: sharedOutputs, region: 'graph', sockets: newestTargets },
    ],
    useScopes,
    patch,
    table,
    new Set(boundaries.map(({ source }) => source)),
  ) as [PlanStage, PlanStage, PlanStage]
  // Dormancy (ADR-0008 rules 7 to 10): the global stage only skips what no sink reads (decision 5); the shared stage walks; each voice
  // copy walks, reading the shared stage's readers of the boundaries.
  const mode = dormancyModeOf(settings.dormancy)
  markReads([globalStage, voiceStage, sharedStage], boundaries, table, mode === 'off')
  const globalSwitches = switchesIn(globalStage)
  const sharedSwitches = switchesIn(sharedStage)
  const globalPlan = withDormancy(globalStage, { mode, staticOnly: true, changes: false })
  const sharedPlan = withDormancy(sharedStage, { mode, global: globalStage, changes: sharedSwitches || globalSwitches })
  const voicePlan = withDormancy(voiceStage, { mode, global: globalStage, shared: sharedStage, boundaries, changes: switchesIn(voiceStage) || sharedSwitches || globalSwitches })

  return {
    sampleRate: settings.sampleRate,
    buffers: table.buffers,
    graphFrames: table.graphFrames,
    voiceFrames: table.voiceFrames,
    global: globalPlan,
    voice: voicePlan,
    shared: sharedPlan,
    boundaries,
    voiceSum,
    mix,
    sanitize: [
      { kind: 'voice-sum', buffer: voiceSum },
      ...boundaries.map(({ target }) => ({ kind: 'shared-input' as const, buffer: target })),
      { kind: 'mix', buffer: mix },
    ],
    outputs: new Map([...voiceOutputs, ...sharedOutputs]),
  }
}

/**
 * A voice output's channels, by its `bufferKey`, as `channelCounts` worked them out: the width a `sum` boundary carries. One for
 * a port the node doesn't have.
 */
const outputChannels = (patch: Patch, counts: ReadonlyMap<string, NodeChannels>, key: string): number => {
  for (const node of patch.nodes) {
    const definition = findNodeDefinition(node.type)
    const at = definition ? definition.outputs.findIndex((port) => bufferKey(node.id, port.id) === key) : -1
    if (at >= 0) return counts.get(node.id)?.outputs[at] ?? 1
  }
  return 1
}

/**
 * A graph's plan: one stage of every node in topological order (none for a cyclic patch). `input` is the channels the graph's
 * owner hands its *Track in* (ADR-0006 rule 4: an instrument's output, an audio track's two, a bus's layout); one when absent (a *Return in*, *Group in* or *Master in* then has two).
 * `output` is the owner's layout's channels, the width of its *Track out* and of the graph's output (ADR-0006 rule 5): two when absent.
 */
export const compileGraphPlan = (patch: Patch, settings: PlanSettings, input?: number, output = 2): GraphPlan => {
  const table = new BufferTable()
  const outputs = new Map<string, number>()
  const useScopes = settings.scopes ?? []
  const order = topologicalOrder(scopeOrderPatch(patch, useScopes)) ?? []
  const blockMode = (settings.blockMode ?? blockModeDefault) ? blockModeNodes(patch, order, () => false) : NO_BLOCK_MODE
  // Every node the stage compiles needs its definition (`requireNodeDefinition`), as `compileStage` does; a cyclic patch compiles none.
  const counts = order.length === 0 ? NO_COUNTS : channelCounts(patch, requireNodeDefinition, { input, output }, settings.samples)
  const compiled = compileStage(patch, order, 'graph', table, outputs, settings, blockMode, counts)
  markHeard([compiled], new Map(), scopeReads(compiled, useScopes, outputs))
  const out = table.add('graph', output)
  const [scoped] = compileScopes([{ stage: compiled, outputs, region: 'graph' }], useScopes, patch, table) as [PlanStage]
  const mode = dormancyModeOf(settings.dormancy)
  markReads([scoped], [], table, mode === 'off')
  const stage = withDormancy(scoped, { mode, changes: switchesIn(scoped) })
  return {
    sampleRate: settings.sampleRate,
    buffers: table.buffers,
    graphFrames: table.graphFrames,
    voiceFrames: table.voiceFrames,
    stage,
    input: input ?? 1,
    sendTargets: sendTargets(patch),
    audioSources: audioSources(patch),
    out,
    sanitize: [{ kind: 'track-output', buffer: out }],
    outputs,
  }
}
