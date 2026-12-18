import type { SampleLookup } from '../sample'
import type { Layout } from './layout'

/*
 * The node contract (ADR-0005): what a node type declares (`NodeDefinition`), what a node does (`DspNode`), and what the
 * engine hands it with every block (`ProcessContext`, `NodeIO`, `ParamFrame`).
 */

/** How data moves through a port (ADR-0003): `audio` is a buffer per frame with N channels, `notes` a stream of note events. */
export type PortKind = 'audio' | 'notes'

/**
 * What a port's numbers mean (ADR-0003), apart from how they travel (`PortKind`): `audio` nominal ±1; `pitch` a MIDI note
 * number; `bipolar` −1..+1; `unipolar` 0..1; `gate` 0 or 1; `trigger` a rise through 0.5; `phase` 0..1, wrapping; `value`
 * anything, in the port's unit.
 */
export type PortMeaning = 'audio' | 'pitch' | 'bipolar' | 'unipolar' | 'gate' | 'trigger' | 'phase' | 'value'

/** A connection point of a node. Both `kind` and `carries` are declared on every port. */
export interface PortSpec {
  readonly id: string
  readonly label: string
  /** One plain sentence: what the port is for. Shown in the tooltip. */
  readonly description?: string
  /** On a parameter socket: the parameter's range, default and unit, so a knob can be made from the socket. */
  readonly range?: { readonly min: number; readonly max: number; readonly default: number; readonly unit?: string }
  readonly kind: PortKind
  readonly carries: PortMeaning
  /**
   * The port always has this many channels (1 to `MAX_CHANNELS`), whatever reaches the node. A modulation input of a lifted node
   * declares 1: one signal, shared by every copy. Absent: the channels that reach the node (ADR-0006 rule 6).
   */
  readonly channels?: number
  /** Set on the sockets generated for a numeric parameter (`paramSockets`): the id of the parameter the port drives. */
  readonly param?: string
}

/** Static description of a user-editable node parameter, and how the engine treats its value (ADR-0004, ADR-0005). */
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
   * as 0 to 127, `bend` renders −1 to 1 as semitones at `displayScale` ("+1.40 st"), `phase` renders 0 to 1 of a cycle as it is or in degrees (the browser's choice).
   */
  readonly format?: 'midiNote' | 'midiCC' | 'midi7' | 'bend' | 'phase'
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
  /**
   * `true`: the parameter is the node's main input (a pitched node's `pitch`), so its socket is drawn in that input's place among
   * the node's own inputs, after the audio ones (ADR-0003 "Port order" rule 1), not with the other sockets after them.
   */
  readonly mainInput?: true
  /** `'block'` (the default): one value per block, ramped by the engine. `'audio'`: a per-frame buffer whenever a source, a curve or a ramp moves it inside the block, none while all of them hold still. */
  readonly rate?: 'block' | 'audio'
  /** Read in `create`, no socket, never ramped; a change rebuilds the node (ADR-0010). */
  readonly structural?: boolean
  /**
   * Ramp time for values set from outside the graph, in ms: 10 when absent. An option, a boolean, a latched and a structural
   * parameter never ramp, whatever it says (`smoothMsOf` in `instrument/plan.ts`); a `step` with `smoothMs: 0` is a stepped
   * count, snapped each frame of a ramp (`snapStep`), where any other `step` is only the knob's resolution.
   */
  readonly smoothMs?: number
  /** No real knob range (math operands, a control's own range, a threshold): takes bindings, no routes. */
  readonly bindingsOnly?: boolean
  /**
   * The node acts on each set from outside, not only on the value at the block's start (ADR-0005 `latch`): `'rise'` counts
   * the sets that cross 0.5 upwards from the value the parameter had (a switch's press), `'set'` every set, equal values
   * included (a reseed). The count shows in `ParamFrame.latched` for one block (`latch.ts`). A latched parameter is `block`
   * rate, never ramped, and has no socket; a curve on it is a value and latches nothing.
   */
  readonly latch?: ParamLatch
}

/** How a latched parameter counts the sets made from outside (ADR-0005; see `ParamSpec.latch`). */
export type ParamLatch = 'rise' | 'set'

/**
 * The facts a voice holds that the Note node outputs (ADR-0007 rule 6): one typed array of doubles per lane, each fact at the fixed
 * index `voice-facts.ts` names (`NOTE`, `PITCH`, `GATE`, …, `FREQUENCY`, and where the ramping ones start in the block). Written by
 * the voice before each block; `voiceFacts` builds one for a test or a tool, and `NO_VOICE` is what a node outside a voice reads.
 */
export type VoiceState = Float64Array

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

/**
 * A signal the engine's mixing hands across (here, in `SendSink`, `SignalTaps` and `ProcessContext.input`): one planar view
 * per channel (one for a mono signal, two for a stereo one, as many as the layout has), as a node's own ports are (`NodeIO`).
 * The lists are made once, with their buffers, never per block.
 */
export type Channels = readonly Float32Array[]

/** Where a Send node puts its signal: the engine adds it, scaled, to the input of the return track `trackId`. */
export interface SendSink {
  /** `source` is the sender's channels (`Channels`); the board slot of the return takes them at its layout, a mono one heard in every channel and a wider one downmixed (ADR-0006 rule 3). */
  add(trackId: string, source: Channels, amount: number, frames: number, offset?: number): void
}

/** Where a Track audio node reads another track's sound: what the track produced in the stretch being mixed. */
export interface SignalTaps {
  /** `tap` 0 is the track's own sound before its effects, 1 after them (both before its fader). Its two channels (a mono signal is stored in both), or undefined. */
  read(trackId: string, tap: number): Channels | undefined
}

/** The tempo a context without one has: the project default, and the transport's start. */
export const DEFAULT_TEMPO = 120

/** The context's tempo in BPM; a missing or nonsensical one (not a positive number) is `DEFAULT_TEMPO`, so a node never divides by zero. */
export const tempoOf = (context: { readonly tempo?: number }): number =>
  context.tempo !== undefined && Number.isFinite(context.tempo) && context.tempo > 0 ? context.tempo : DEFAULT_TEMPO

/** What a node gets with every block. One object per stage, reused. */
export interface ProcessContext {
  /** Number of frames to render in this call (<= the buffer length). */
  readonly frames: number
  /** How many frames of time each rendered frame stands for: 1, except in block mode (ADR-0005). */
  readonly hop: number
  /**
   * True for a call that is a segment of a block but its last: a block its instrument splits at its own note events (ADR-0005 "Blocks
   * and events") runs a call per segment. A node that reads a block parameter at the block's end (a routing node's choice, ADR-0008
   * rules 1 and 11) reads it only in the call where this is not true. Absent or false for a whole block.
   */
  readonly midBlock?: boolean
  readonly sampleRate: number
  /** The project's tempo in beats per minute. */
  readonly tempo: number
  readonly voice?: Readonly<VoiceState>
  readonly samples: SampleLookup
  /** The instrument track's pitch wheel, pressure and CCs, in all three stages of its patch. Absent in other graphs. */
  readonly expression?: Readonly<TrackExpression>
  /**
   * The signal a graph is processing, what its owner hands it: an instrument's channels (one for a mono patch) or an audio
   * track's two (read by `trackIn`), the sum on a return's, a group bus's or the master's board slot, at its owner's layout (read
   * by `returnIn`, `groupIn` and `masterIn`). Absent where the graph is handed nothing (an instrument's own patch: silence).
   */
  readonly input?: Channels
  /** Where Send nodes put their signal. Absent where there is nowhere to send to (an instrument's own patch). */
  readonly sends?: SendSink
  /** Where Track audio nodes read other tracks. Absent where that makes no sense (the master graph). */
  readonly taps?: SignalTaps
}

/** Filled in place by the engine every block, indexed by the order of `params` in the definition. */
export interface ParamFrame {
  /**
   * Each parameter's value at the block's start (in block mode at its end, the frame rendered; ADR-0005). Doubles, so a stored
   * value reaches the node unrounded.
   */
  readonly values: Float64Array
  /** A parameter's per-frame values when it changes inside this block; null when constant, and always in block mode (`ProcessContext.hop` above 1). */
  readonly buffers: ReadonlyArray<Float32Array | null>
  /** Per parameter, how many latch events (`ParamSpec.latch`) were set from outside since the last block; 0 otherwise. */
  readonly latched: Uint16Array
}

/** Per port, one planar view per channel; an unconnected input is null. */
export interface NodeIO {
  readonly inputs: ReadonlyArray<readonly Float32Array[] | null>
  readonly outputs: ReadonlyArray<readonly Float32Array[]>
  /**
   * Per output port, 1 where something reads the output, else 0. A node may leave an unread output unwritten if the engine never stops it
   * for silence: no switch, a `generator`, `sideEffects`, a routing node, or no wired audio input. Every other node writes all its
   * outputs: the check before such a stop reads them all (ADR-0008 rule 8). An unread output has a buffer too; the first kind's unread
   * ones may share one, so a node never reads back what it wrote to one. Never written by a node.
   */
  readonly read: Uint8Array
}

/** What `create` gets: everything that would reallocate if it changed (ADR-0010). */
export interface NodeSetup {
  readonly sampleRate: number
  /** The structural parameters' values, by their index in `params`. */
  readonly structural: Float64Array
  /** Channels and layout for a `layout` node; 1 and `mono` for the others (a lifted node sees one channel). */
  readonly channels: number
  readonly layout: Layout
  /**
   * The instance's channel in a lifted node, 0 to N − 1, so that a lifted node can differ per channel (ADR-0006 rule 2: `lift`,
   * `spread`); 0 for every other node.
   */
  readonly channel: number
  /**
   * The project's quality setting (ADR-0011), for a node whose definition declares `oversampling`; `normal` for every other, so a
   * change of the setting rebuilds only the nodes that read it (ADR-0005, `install-match.ts`).
   */
  readonly quality: Quality
  /**
   * The voice's slot plus 64 times the unison lane's index (ADR-0007 rule 3), 0 outside a voice: only seeded sources read it
   * (ADR-0012), so lane 0 has the slot as its salt and every lane of every voice its own.
   */
  readonly voiceSalt: number
  /**
   * The instance's unison lane in its voice, 0 to the lane count − 1, ordered from the centre outwards (ADR-0007 rule 3); 0 outside a
   * voice and without unison. An oscillator starts, and restarts after `reset()`, at its `phase` plus its frequency times the lane's
   * time offset (the lane's fixed draw, `lanePhase` in `dsp/random.ts`, times 50 ms; 0 for lane 0), so oscillators of a lane keep
   * their relation at any frequency ratio.
   */
  readonly lane: number
}

/** A processor of the node contract (ADR-0005). */
export interface DspNode {
  /** Renders `ctx.frames` frames. Never allocates. */
  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void
  /** Back to the just-created state, without reallocating: voice steal and reuse, transport reset, wake (ADR-0008). */
  reset(): void
  /** Only for nodes with `usesSample`: choose which library sample to play. */
  setSample?(sampleId: string | null): void
  /** Only for nodes with `usesTuning`: choose which of the project's tuning files the node maps through (set when the graph is built). */
  setTuning?(tuningId: string | null): void
  /** Only for nodes with `usesTrack`: choose which track the node refers to. */
  setTrack?(trackId: string | null): void
  /** Only for indicators: the latest value the node saw, which the engine reports to the screen. */
  readout?(): number
  /**
   * Only for the routing nodes (`NodeDefinition.routing`, ADR-0008 rule 11): the ports it reads or writes from here on, a bit per
   * input port (`1 << p`, `p` below `LIVE_INPUTS`) and per output port (`1 << (LIVE_INPUTS + o)`), set in `process`. The engine reads
   * it after the node's turn (a lifted node's first instance's: every instance makes the same choice) and at the block's end: an input
   * not in it is not read (what feeds only that input goes dormant), an output not in it is silent. A choice that moves is reported
   * from the block it arrived in, and taken one block later, so what it goes to is running from the fade's first frame.
   */
  readonly live?: number
  /**
   * Only for a node that holds state with no tail, which no wake resets (a compressor's gain reduction): whether what it holds could not
   * audibly change what it would make of sound arriving now, at any setting. Asked only where silence is about to stop it (ADR-0008 rules
   * 8 and 9): false, and it runs on and is asked again at its next silent turn. Without it, at rest. Allocates nothing.
   */
  atRest?(): boolean
  /**
   * Only for a node that leaves from what it last wrote (the LFO's restart under a fade): its voice starts a note from silence, so
   * nothing it wrote since its last frame is heard; it leaves from nothing. Called where a voice that was not sounding starts
   * (`restartStage`), never in a block. Allocates nothing.
   */
  silenced?(): void
}

/** `DspNode.live`'s first output bit: inputs take bits 0 to 15, outputs bits 16 to 29 (a mask stays a small integer). */
export const LIVE_INPUTS = 16

/** How the node picker groups nodes. A module is placed under `Modules`, which the picker adds. */
export const NODE_CATEGORIES = ['Sources', 'Controls', 'Indicators', 'Modulation', 'Math', 'Logic', 'Analysis', 'Filters', 'Effects', 'Routing'] as const
export type NodeCategory = (typeof NODE_CATEGORIES)[number]

/** How a node handles N channels (ADR-0006): one channel (the engine downmixes), one state per channel (the default), or the layout itself. */
export type ChannelPolicy = 'mono' | 'lift' | 'layout'

/** The project's quality setting (ADR-0011 rule 3): `draft` runs nodes at 1x, `normal` at their declared factor, `high` at twice it, never above 4x. */
export type Quality = 'draft' | 'normal' | 'high'

/**
 * The factor a node runs at, from the one its definition declares (`NodeDefinition.oversampling`) and the quality it is given:
 * 1 under `draft`, the declared one under `normal`, twice it under `high`, at most 4. A node that declares none runs at 1.
 */
export const oversamplingFactor = (declared: 1 | 2 | 4 | undefined, quality: Quality): 1 | 2 | 4 => {
  // A node that declares none does not read the quality: 1 at every one.
  if (declared === undefined || quality === 'draft') return 1
  return quality === 'high' ? (Math.min(4, declared * 2) as 1 | 2 | 4) : declared
}

/** Everything the app needs to know about a node type: its shape, what it declares, and how to build it. */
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
  /**
   * Only meaningful in an insert graph (ADR-0006 rule 4): *Send*, *Track in*, *Track out*, *Return in*, *Group in*, *Master in*
   * and *Track audio*. The instrument's palette leaves it out.
   */
  readonly insertOnly?: boolean
  /** The node refers to a track: a Send picks one of the return tracks, Track audio any other track. */
  readonly usesTrack?: 'return' | 'audio'
  /** The node plays library samples; the patcher shows a sample picker and stores `sampleId`. */
  readonly usesSample?: boolean
  /** The node maps pitches through one of the project's tuning files; the patcher shows a tuning picker and stores `tuningId`. */
  readonly usesTuning?: boolean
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
  /** Default `'lift'`. */
  readonly channels?: ChannelPolicy
  /**
   * The factor the node runs at under `normal` quality (ADR-0011 rule 3): 1 for a node that does not oversample by default, 2 for
   * a ladder. Declaring it makes the node read the project's quality (`NodeSetup.quality`, `oversamplingFactor`), so a change of
   * the quality rebuilds it; a node that does not declare it is always given `normal`.
   */
  readonly oversampling?: 1 | 2 | 4
  /** What the node delays its signal by, in samples (0 by default). */
  readonly latencySamples?: (setup: NodeSetup) => number
  /**
   * The work of one `create` in units of a build's budget (ADR-0010 rule 2): 1 by default, more for a node whose `create` is heavy
   * (long lines, many tables). One unit is a light node's place in a stage; the harness measures each type against it.
   */
  readonly buildUnits?: (setup: NodeSetup) => number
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
  /**
   * A routing node (ADR-0008 rule 11): its instances report the ports they read or write (`DspNode.live`). It never stops when nothing
   * arrives (it must read its choice to wake what it chooses); silence passes through it, by the ports it reports.
   */
  readonly routing?: true
  /**
   * The node could take a voice's unison lanes internally, run once for all of them (ADR-0007 rule 3's fast path, a "unison scope"):
   * a hook only, which nothing reads yet; every node runs once per lane.
   */
  readonly unisonScope?: true
  /**
   * `setup.voiceSalt` is a small whole number saying which voice the node is made for: its slot in the voice pool plus 64 times its
   * unison lane, and 0 for every node that is not in a voice (global, shared, insert and master graphs). Only the seeded sources look
   * at it (so a chord, or a unison, is not N copies of one noise); the others ignore it. `setup.lane` is the lane itself.
   */
  create(setup: NodeSetup): DspNode
}
