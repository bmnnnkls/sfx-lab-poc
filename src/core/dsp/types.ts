/** Static description of a connection point on a node. */
export interface PortSpec {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  /** On a parameter socket: the parameter's range, default and unit, so a knob can be made from the socket. */
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  /** What travels through the port. Absent means an audio-rate `signal`. Only ports of the same kind connect. */
  readonly kind?: PortKind
  /**
   * What the numbers mean (ADR-0003). Absent means `audio`, so a port that carries anything else declares it. A hint for
   * the patcher and the registry test; the engine does not look at it. The v2 contract (`PortSpecV2`) requires it.
   */
  readonly carries?: PortMeaning
  /**
   * A modulation input (a `cv`). When the node runs in stereo it stays one mono signal that both channels follow,
   * instead of becoming a left/right pair.
   */
  readonly control?: boolean
  /**
   * Set on the sockets `describeNode` generates for a numeric parameter (`param-sockets.ts`): the id of the parameter
   * this port drives. Such a port is not an input of the DSP node; it is read once per block and applied with `setParam`.
   */
  readonly param?: string
}

/**
 * `signal`: audio-rate buffers (the patcher). `stereo`: a left/right pair of them (see `stereo.ts`); a `signal`
 * output may feed a `stereo` input (it is heard in both channels), never the reverse. `notes`: streams of note events
 * (the note graph). `control`: a value that changes slowly (a knob, a parameter socket); it is still a buffer, constant
 * over a block, so it may feed a `signal` input, and a `signal` may feed a `control` socket (it is read once per block).
 * Not to be confused with `PortSpec.control`, which marks a modulation input that stays mono in a stereo node.
 */
export type PortKind = 'signal' | 'stereo' | 'notes' | 'control'

import type { SampleLookup } from '../sample'
import type { Layout } from './layout'

/**
 * What a port's numbers mean (ADR-0003), apart from how they travel (`PortKind`): `audio` nominal ±1; `pitch` a MIDI note
 * number; `bipolar` −1..+1; `unipolar` 0..1; `gate` 0 or 1; `trigger` a rise through 0.5; `phase` 0..1, wrapping; `value`
 * anything, in the port's unit.
 */
export type PortMeaning = 'audio' | 'pitch' | 'bipolar' | 'unipolar' | 'gate' | 'trigger' | 'phase' | 'value'

/** Static description of a user-editable node parameter. */
export interface ParamSpec {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the parameter does. Shown in the tooltip. */
  readonly description?: string
  readonly min: number
  readonly max: number
  readonly default: number
  readonly step?: number
  readonly unit?: string
  /** When present the parameter is an enum; its value is an index into this list. */
  readonly options?: readonly string[]
  /**
   * How to show the value: `midiNote` renders 60 as "C4", `midiCC` renders 1 as "1 Mod wheel", `midi7` renders 0 to 1
   * as 0 to 127, `bend` renders −1 to 1 as semitones at `displayScale` ("+1.40 st").
   */
  readonly format?: 'midiNote' | 'midiCC' | 'midi7' | 'bend'
  /** What a `bend` value is multiplied by when shown: the track's bend range in semitones. */
  readonly displayScale?: number
  /**
   * The range of this parameter is not fixed: it is whatever the node's own parameters `min` and `max` say (a control
   * node's value lies between its min and max). `min` / `max` here are then only wide bounds; `liveSpec` resolves it.
   */
  readonly range?: { readonly min: string; readonly max: string; readonly step?: string; readonly curve?: string; readonly reset?: string }
  /** The unit is the node's own text (`PatchNode.unit` / `unitY`), not a fixed one: a control's unit is whatever the user says. */
  readonly unitFrom?: 'unit' | 'unitY'
  /** How a knob or slider maps its position onto the range. Absent: logarithmic for wide positive ranges, else linear (`liveSpec` sets it from a control's own `curve`). */
  readonly curve?: 'linear' | 'log' | 'exp'
  /** `false`: no socket for this parameter although it is numeric (a setting, or a value the panel owns, such as a switch's state). */
  readonly socket?: false
}

/** The note currently held by an instrument, shared with every node in its patch. */
export interface NoteState {
  frequency: number
  velocity: number
  gate: boolean
  /** Increments on every note start, so a note that steals a still-held voice can be seen as new. */
  trigger: number
  /** The track's pressure (aftertouch), 0 to 1, while the note sounds; absent is 0. */
  pressure?: number
  /** The track's pitch wheel, −1 to 1, while the note sounds; absent is 0. `frequency` is already bent by it. */
  bend?: number
}

/**
 * What the keyboard does to an instrument track besides notes (`core/midi/expression`): the pitch wheel, pressure and
 * the unmapped CCs, and how far the wheel bends. Kept by the engine per track, read by the instrument each block.
 */
export interface TrackExpression {
  /** −1 to 1. */
  bend: number
  /** In semitones either way, 0 to 24. */
  bendRange: number
  /** 0 to 1. */
  pressure: number
  /** CC 0 to 119, each 0 to 1. */
  readonly cc: Float32Array
}

/** Where a Send node puts its signal: the engine adds it, scaled, to the input of the return track `trackId`. */
export interface SendSink {
  /** `source` is a mono or a stereo buffer; a mono one is added to both channels. */
  add(trackId: string, source: Float32Array, amount: number, frames: number, offset?: number): void
}

/** Where a Track audio node reads another track's sound: what the track produced in the stretch being mixed. */
export interface SignalTaps {
  /** `tap` 0 is the track's own sound before its effects, 1 after them (both before its fader). A stereo buffer, or undefined. */
  read(trackId: string, tap: number): Float32Array | undefined
}

export interface ProcessContext {
  /** Number of samples to render in this call (<= buffer length). */
  readonly frames: number
  readonly sampleRate: number
  readonly note: Readonly<NoteState>
  readonly samples: SampleLookup
  /** The instrument track's pitch wheel, pressure and CCs, in all three stages of its patch. Absent in other graphs. */
  readonly expression?: Readonly<TrackExpression>
  /**
   * The signal a track's insert graph is processing: mono for an instrument or audio track (read by `trackIn`),
   * stereo for a return track (read by `returnIn`). Absent elsewhere (silence).
   */
  readonly input?: Float32Array
  /** Where Send nodes put their signal. Absent where there is nowhere to send to (an instrument's own patch). */
  readonly sends?: SendSink
  /** Where Track audio nodes read other tracks. Absent where that makes no sense (the master graph). */
  readonly taps?: SignalTaps
  /**
   * The project's tempo in beats per minute, so a node can follow it (the Clock and the LFO count in beats). The engine fills it
   * in; absent (a context built by hand) means `DEFAULT_TEMPO`. Read it through `tempoOf`.
   */
  readonly tempo?: number
}

/** The tempo a context without one has: the project default, and the transport's start. */
export const DEFAULT_TEMPO = 120

/** The context's tempo in BPM; a missing or nonsensical one (not a positive number) is `DEFAULT_TEMPO`, so a node never divides by zero. */
export const tempoOf = (context: { readonly tempo?: number }): number =>
  context.tempo !== undefined && Number.isFinite(context.tempo) && context.tempo > 0 ? context.tempo : DEFAULT_TEMPO

/**
 * A single signal processor. Every signal is audio-rate, so control signals
 * (gate, frequency, envelopes) are just buffers like any other.
 *
 * `inputs[i]` matches `NodeDefinition.inputs[i]` and is `null` when unconnected.
 * `outputs[i]` matches `NodeDefinition.outputs[i]` and must be fully written.
 */
export interface DspNode {
  setParam(id: string, value: number): void
  /** Only for nodes with `usesSample`: choose which library sample to play. */
  setSample?(sampleId: string | null): void
  /** Only for nodes with `usesTrack`: choose which track the node refers to. */
  setTrack?(trackId: string | null): void
  /** Only for indicators (`NodeDefinition.indicator`): the latest value the node saw, which the engine reports to the screen. */
  readout?(): number
  /**
   * Only for `stereoCapable` nodes that read something other than their inputs (a source reading `ProcessContext.input`):
   * which channel this copy runs, called on each copy when the node runs in stereo. Nodes with inputs need not care:
   * each copy is handed its channel's buffers.
   */
  setChannel?(channel: 0 | 1): void
  process(
    context: ProcessContext,
    inputs: ReadonlyArray<Float32Array | null>,
    outputs: readonly Float32Array[],
  ): void
}

/** How the node picker groups nodes. A module is placed under `Modules`, which the picker adds. */
export const NODE_CATEGORIES = ['Sources', 'Controls', 'Indicators', 'Modulation', 'Math', 'Logic', 'Analysis', 'Filters', 'Effects', 'Routing'] as const
export type NodeCategory = (typeof NODE_CATEGORIES)[number]

/** Everything the app needs to know about a node type: its shape and how to build it. */
export interface NodeDefinition {
  readonly type: string
  readonly label: string
  /** One plain sentence: what the node does. Shown in the picker and the tooltip. */
  readonly description?: string
  readonly category?: NodeCategory
  /** Extra words the picker's search matches (other names for the same thing). */
  readonly keywords?: readonly string[]
  readonly inputs: readonly PortSpec[]
  readonly outputs: readonly PortSpec[]
  readonly params: readonly ParamSpec[]
  /**
   * Effects such as delay keep state that must outlive any single note, so they run once per
   * instrument on the sum of all voices instead of once per voice. Everything downstream of a
   * shared node is shared too.
   */
  readonly shared?: boolean
  /** Whatever is wired into this node's input is audible: the sum of all sinks is what the graph produces. */
  readonly sink?: boolean
  /** Only meaningful in a track's insert graph (the track's ends, stereo nodes); the instrument's palette leaves it out. */
  readonly insertOnly?: boolean
  /**
   * The node can run in stereo (`PatchNode.stereo`): the compiler then runs two copies of it, one per channel, with
   * the same parameters, and its signal ports become stereo (see `stereoPorts`).
   */
  readonly stereoCapable?: boolean
  /** The node refers to a track: a Send picks one of the return tracks, Track audio any other track. */
  readonly usesTrack?: 'return' | 'audio'
  /** The node plays library samples; the patcher shows a sample picker and stores `sampleId`. */
  readonly usesSample?: boolean
  /**
   * The node may run in the `global` stage: once per block per instrument, not once per voice (see `planStages`). It
   * does when everything wired into it is global too; a node with no inputs (a control) always is.
   */
  readonly global?: boolean
  /**
   * The node is itself a control that can sit on a panel: `value` (one knob or slider), `xy` (a pad), `switch` or `selector`.
   * Its parameters are settings (range, step), not knobs.
   */
  readonly panelKind?: 'value' | 'xy' | 'switch' | 'selector' | 'led' | 'display' | 'bar'
  /** The node only shows a value (an LED, a display, a bar): it has a `readout()` the engine reports, and no outputs. */
  readonly indicator?: true
  /**
   * The node may also sit in a note graph (controls and math nodes): there it works out constants that drive the note nodes'
   * parameters, and has no sound of its own.
   */
  readonly inNotes?: true
  /** `false`: the node's numeric parameters get no sockets (a control's own range and step are settings, not signals). */
  readonly paramSockets?: false
  /**
   * `voiceSalt` is a small whole number saying which voice the node is made for: its slot in the voice pool, and 0 for every node
   * that is not in a voice (global, shared, insert and master graphs). Only the seeded sources look at it (so a chord is not N
   * copies of one noise); the others ignore it.
   */
  create(sampleRate: number, voiceSalt?: number): DspNode
}

// ---------------------------------------------------------------------------------------------------------------------
// Node API v2 (ADR-0005), beside the types above while the nodes are ported. A name that collides with a v1 one carries
// a `V2` suffix; step 9 of the engine PI's I1 deletes the v1 types and drops the suffix.
// ---------------------------------------------------------------------------------------------------------------------

/** How data moves through a port (ADR-0003): `audio` replaces `signal`, `stereo` and `control`; `notes` stays. */
export type PortKindV2 = 'audio' | 'notes'

/** A connection point of a v2 node. Both `kind` and `carries` are declared on every port. */
export interface PortSpecV2 {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  /** On a parameter socket: the parameter's range, default and unit, so a knob can be made from the socket. */
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  readonly kind: PortKindV2
  readonly carries: PortMeaning
  /**
   * The port always has this many channels, whatever reaches the node. A modulation input of a lifted node declares 1
   * (it stays one signal that every copy follows: this is what `PortSpec.control` meant). 2 is the temporary form for
   * v1's fixed stereo ports; I3a replaces it by layouts (ADR-0006). Absent: the channels that reach the node.
   */
  readonly channels?: 1 | 2
  /** Set on the sockets generated for a numeric parameter (`paramSocketsV2`): the id of the parameter the port drives. */
  readonly param?: string
}

/** A parameter of a v2 node: everything v1 says, plus how the engine treats its value (ADR-0004, ADR-0005). */
export interface ParamSpecV2 extends ParamSpec {
  /** `'block'` (the default): one value per block, ramped by the engine. `'audio'`: a per-frame buffer whenever anything feeds it. */
  readonly rate?: 'block' | 'audio'
  /** Read in `create`, no socket, never ramped; a change rebuilds the node (ADR-0010). */
  readonly structural?: boolean
  /** Ramp time for values set from outside the graph, in ms (10 by default, 0 for enums and switches). */
  readonly smoothMs?: number
  /** No real knob range (math operands, a control's own range, `active`): takes bindings, no routes. */
  readonly bindingsOnly?: boolean
  /**
   * The node acts on each set from outside, not only on the value at the block's start (ADR-0005 `latch`): `'rise'` counts
   * the sets that cross 0.5 upwards from the value the parameter had (a switch's press), `'set'` every set, equal values
   * included (a reseed). The count shows in `ParamFrame.latched` for one block (`latch.ts`). A latched parameter is `block`
   * rate, never ramped, and has no socket; a curve on it is a value and latches nothing.
   */
  readonly latch?: ParamLatch
}

/** How a latched parameter counts the sets made from outside (ADR-0005; see `ParamSpecV2.latch`). */
export type ParamLatch = 'rise' | 'set'

/** The facts a voice holds that the Note node outputs (ADR-0007). I1 has today's; I3b adds `note`, `slide`, `random`, `lane`, `age`. */
export interface VoiceState {
  frequency: number
  velocity: number
  gate: boolean
  /** Increments on every note start, so a note that steals a still-held voice can be seen as new. */
  trigger: number
  /** The track's pressure (aftertouch), 0 to 1, while the note sounds; absent is 0. */
  pressure?: number
  /** The track's pitch wheel, −1 to 1, while the note sounds; absent is 0. `frequency` is already bent by it. */
  bend?: number
}

/** What a v2 node gets with every block. One object per stage, reused. */
export interface ProcessContextV2 {
  /** Number of frames to render in this call (<= the buffer length). */
  readonly frames: number
  /** How many frames of time each rendered frame stands for: 1, except in block mode (ADR-0005). */
  readonly hop: number
  readonly sampleRate: number
  /** The project's tempo in beats per minute. */
  readonly tempo: number
  readonly voice?: Readonly<VoiceState>
  readonly samples: SampleLookup
  readonly expression?: Readonly<TrackExpression>
  /** The signal a track's insert graph is processing (see `ProcessContext.input`). */
  readonly input?: Float32Array
  readonly sends?: SendSink
  readonly taps?: SignalTaps
}

/** Filled in place by the engine every block, indexed by the order of `params` in the definition. */
export interface ParamFrame {
  /** Each parameter's value at the block's start. Doubles, so a stored value reaches the node unrounded. */
  readonly values: Float64Array
  /** A parameter's per-frame values when it changes inside this block; null when constant. */
  readonly buffers: ReadonlyArray<Float32Array | null>
  /** Per parameter, how many latch events (`ParamSpecV2.latch`) were set from outside since the last block; 0 otherwise. */
  readonly latched: Uint16Array
}

/** Per port, one planar view per channel; an unconnected input is null. */
export interface NodeIO {
  readonly inputs: ReadonlyArray<readonly Float32Array[] | null>
  readonly outputs: ReadonlyArray<readonly Float32Array[]>
}

/** What `create` gets: everything that would reallocate if it changed (ADR-0010). */
export interface NodeSetup {
  readonly sampleRate: number
  /** The structural parameters' values, by their index in `params`. */
  readonly structural: Float64Array
  /** Channels and layout for a `layout` node; 1 and `mono` for the others (a lifted node sees one channel). */
  readonly channels: number
  readonly layout: Layout
  /** The project's quality setting (ADR-0011). */
  readonly quality: 'draft' | 'normal' | 'high'
  /** The voice's slot, 0 outside a voice: only seeded sources read it (ADR-0012). */
  readonly voiceSalt: number
}

/** A processor of the v2 contract (ADR-0005). */
export interface DspNodeV2 {
  /** Renders `ctx.frames` frames. Never allocates. */
  process(ctx: ProcessContextV2, io: NodeIO, params: ParamFrame): void
  /** Back to the just-created state, without reallocating: voice steal and reuse, transport reset, wake (ADR-0008). */
  reset(): void
  /** This block's outputs are known silent, so downstream may skip (ADR-0008). */
  readonly silent?: boolean
  /** Only for nodes with `usesSample`: choose which library sample to play. */
  setSample?(sampleId: string | null): void
  /** Only for nodes with `usesTrack`: choose which track the node refers to. */
  setTrack?(trackId: string | null): void
  /** Only for indicators: the latest value the node saw, which the engine reports to the screen. */
  readout?(): number
}

/** How a node handles N channels (ADR-0006): one channel (the engine downmixes), one state per channel (the default), or the layout itself. */
export type ChannelPolicy = 'mono' | 'lift' | 'layout'

/** Everything the app needs to know about a v2 node type: its shape and how to build it. */
export interface NodeDefinitionV2 extends Omit<NodeDefinition, 'inputs' | 'outputs' | 'params' | 'stereoCapable' | 'create'> {
  readonly inputs: readonly PortSpecV2[]
  readonly outputs: readonly PortSpecV2[]
  readonly params: readonly ParamSpecV2[]
  /** Default `'lift'`. */
  readonly channels?: ChannelPolicy
  /** What the node delays its signal by, in samples (0 by default). */
  readonly latencySamples?: (setup: NodeSetup) => number
  /**
   * How long it keeps sounding after its input stops, in seconds (0 by default; `Infinity` for feedback loops), at the
   * parameter values given: every parameter's value by its index in `params`, as doubles (structural ones included).
   */
  readonly tailSeconds?: (setup: NodeSetup, values: Float64Array) => number
  /**
   * The longest silence it can leave after its input stops before it sounds again, in seconds, at the parameter values
   * given (a delay's time; 0 by default): the bounce keeps rendering through a quiet stretch only where one is possible.
   */
  readonly gapSeconds?: (setup: NodeSetup, values: Float64Array) => number
  /** Makes sound without input (oscillators, noise, samplers, resonators that ring forever): never sleeps. */
  readonly generator?: true
  /** Its work matters beyond its outputs (indicators, sends, taps): never made dormant. */
  readonly sideEffects?: true
  /** Pairs of an input port and an output port of the same transport, used when the node is bypassed. */
  readonly bypass?: ReadonlyArray<{ readonly input: string; readonly output: string }>
  /** The crossfade when `active` changes, 0 to 20 ms (5 by default). */
  readonly fadeMs?: number
  /** `'reset'`: call `reset()` on every wake, not only after an absence longer than the tail. */
  readonly wake?: 'reset'
  /** Can render one frame that stands for a whole block, advancing its state by `ctx.hop` frames. */
  readonly blockMode?: true
  create(setup: NodeSetup): DspNodeV2
}
