---
status: draft
date: 2026-11-07
deciders: project owner
---
# ADR-0005: The node contract (Node API v2) and the plan executor

## Context

Before the engine PI's I1 a node was a `DspNode` with `setParam(id, value)` and `process(context, inputs, outputs)`.
Four problems followed from that shape:

* **Parameters were scalars set between blocks.** That ruled out ramps and per-frame modulation, unless the compiler
  re-ran the node one frame at a time. ADR-0004 needs parameters as values *or* buffers.
* **Nodes said nothing about latency, tail or reset.** The bounce scanned the project for delay nodes to know whether a
  tail may ring after silence (`hasDelay` in `src/core/engine/bounce.ts`); nothing could report latency (spectral nodes,
  oversampling, a look-ahead limiter); a stolen voice couldn't be cleared without being rebuilt.
* **Stereo was lifted by running two mono copies** (`stereoCapable`). Fine for filters; a chorus, unison spread or a
  stereo oscillator needs both channels in one node.
* **The hot path allocated.** The stage loop called closures (`some`, `filter`) per node per block and refilled a
  module-wide `WeakSet`; the instrument and the voice built a context object per stage run; the per-frame re-run of an
  automated node allocated per call; note scheduling built arrays and closures per block (`TrackRuntime.schedule`); `Engine.renderBlock`
  split the whole mix at every event of any track (`mixSegment`, a `MixContext` per segment). None of it was measured
  as the cause of the F1 overrun, but all of it was garbage on the audio thread.

## Decision

### The node interface

```ts
interface DspNode {
  /** Renders `ctx.frames` frames. Never allocates. */
  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void
  /** Back to the just-created state, without reallocating: voice steal and reuse, transport reset, wake (ADR-0008). */
  reset(): void
  /** Typed settings, as today: only for `usesSample`, `usesTrack` and `usesTuning` nodes; `readout` only for indicators. */
  setSample?(sampleId: string | null): void
  setTrack?(trackId: string | null): void
  setTuning?(tuningId: string | null): void
  readout?(): number
  /**
   * Only for a routing node (ADR-0008 rule 11): the ports it reads or writes from now on, a bit per input (`1 << p`)
   * and per output (`1 << (16 + o)`), set in `process`. Read after its turn (a lifted node's first instance's) and at
   * the block's end: an input not in it is not read, an output not in it is silent. A choice that moves is reported
   * from the block it arrives in and taken a block later. Reset at its voice's start from silence, so a first block
   * takes its choice at frame 0.
   */
  readonly live?: number
  /**
   * Only for a node that holds state with no tail, which no wake resets (the compressor's gain reduction): whether what it
   * holds could not audibly change what it would make of sound arriving now, at any setting. Asked only where silence is
   * about to stop it (ADR-0008 rules 8 and 9). Without it, a node is at rest. Allocates nothing.
   */
  atRest?(): boolean
  /**
   * Only for a node that leaves from what it last wrote (the LFO's restart under a fade): its voice starts a note from
   * silence (`restartStage`), so nothing it wrote is heard; it leaves from nothing. Never called in a block. Allocates nothing.
   */
  silenced?(): void
}
/** Filled in place by the engine every block; never reallocated. Indexed by the order of `params` in the definition. */
interface ParamFrame {
  /** Each parameter's value at the block's start (in block mode, `ctx.hop` above 1, at its end: the frame rendered), as a double: a stored value reaches the node exactly as saved. Under an audio-rate buffer it is the buffer's first frame, a float32. */
  readonly values: Float64Array
  /** A parameter's per-frame values when it changes inside this block (ramps, routes, automation); null when constant, and always null in block mode. */
  readonly buffers: ReadonlyArray<Float32Array | null>
  /** Per parameter, how many latch events (`latch` below) were set from outside since the last block; 0 otherwise. */
  readonly latched: Uint16Array
}
/** Per port, one planar view per channel (ADR-0006); an unconnected input is null. */
interface NodeIO {
  readonly inputs: ReadonlyArray<readonly Float32Array[] | null>
  readonly outputs: ReadonlyArray<readonly Float32Array[]>
  /**
   * Per output port, 1 where the plan gives the output a reader, else 0. A node that ignores the flag is always correct.
   *
   * A node the engine never stops for silence (no switch, a `generator`, `sideEffects`, a routing node, or no wired audio
   * input) may leave an unread output unwritten (the Note node does). Its unread outputs share one scratch buffer, which
   * nothing reads. Any other node writes every output: each unread one has a buffer of its own, and the engine's check
   * before it stops the node reads them all (ADR-0008 rule 8).
   *
   * A node never reads back what it wrote to an unread output. An install that changes an output's readers changes the flag,
   * from its first block.
   */
  readonly read: Uint8Array
}
/** What `create` gets: everything that would reallocate if it changed (ADR-0010). */
interface NodeSetup {
  readonly sampleRate: number
  /** The structural parameters' values, by their index in `params`, as doubles. */
  readonly structural: Float64Array
  /** Channels and layout for a `layout` node; 1 and `mono` for the others (a lifted node sees one channel) (ADR-0006). */
  readonly channels: number
  readonly layout: Layout
  /** The instance's channel in a lifted node, 0 to N − 1, so a lifted node can differ per channel (ADR-0006 rule 2: `lift`, `spread`); 0 for every other node. */
  readonly channel: number
  /** The project's quality setting (ADR-0011). */
  readonly quality: 'draft' | 'normal' | 'high'
  /** The voice's slot plus 64 × its unison lane, 0 outside a voice: only seeded sources read it (ADR-0012), so lane 0's is the slot. */
  readonly voiceSalt: number
  /** The instance's unison lane in its voice (ADR-0007 rule 3), ordered from the centre outwards; 0 outside a voice and without unison. An oscillator starts, and restarts after `reset()`, at its `phase` plus its frequency times the lane's time offset (the lane's fixed draw times 50 ms, 0 for lane 0), so oscillators of a lane keep their relation at any frequency ratio. */
  readonly lane: number
}
```

* `ProcessContext` keeps `frames`, `sampleRate`, `tempo`, `samples`, `expression`, `input`, `sends` and `taps` as
  today, and replaces `note` with `voice?: Readonly<VoiceState>` (ADR-0007). It gains `hop`: how many frames of time
  each rendered frame stands for, 1 except in block mode (below); and `midBlock`: true for a call that is a segment of
  a block but its last (**Blocks and events**, below), so a node that reads a block parameter at the block's end (a
  routing node's choice, ADR-0008 rules 1 and 11) reads it in the block's last call. One context object per stage, reused. `samples`
  (`SampleLookup`) also holds the project's tuning files, `tunings` (`TuningData` by id, as `tuning/setFile` sent them),
  which a *Tuning* node reads by the `tuningId` its patch node carries (`PatchNode.tuningId`, beside `sampleId` and
  `trackId`); a file not there is 12-TET at 440 Hz.
* Parameters are addressed **by index** (the order of `params` in the definition), not by string id. Saved files and
  commands keep ids; the compiler maps them.
* **There is no `setParam`.** A `structural` parameter (one whose change reallocates: a delay's maximum time, a table
  size) is read once, in `create`; changing it rebuilds the node through a swap (ADR-0010). It has no socket, is
  never ramped, and is stored and recalled like any parameter. It is not an automation or mapping target: a change rebuilds the node, so it stays out of the lists of
  targets (it remains in presets and snapshots).
* Enum and switch parameters are ordinary `block` parameters, rounded and never ramped (ADR-0004).
* `setChannel` goes: a lifted copy is handed its own channel's views, and a `layout` node gets all channels.

### What a definition declares (`NodeDefinition` v2)

| Field | Meaning |
|---|---|
| `params[i].rate` | `'block'` (the default: one value per block, ramped by the engine) or `'audio'` (a per-frame buffer whenever anything feeds it; ADR-0004) |
| `params[i].structural` | `true`: read in `create`, no socket, a change rebuilds the node (ADR-0010) |
| `params[i].smoothMs` | Ramp time for values set from outside the graph (ADR-0004): 10 ms by default, 0 for enums, switches and stepped counts. A `step` with `smoothMs: 0` also marks a count, which the engine snaps each frame of a ramp; any other `step` is only the knob's resolution (ADR-0004 "The value of a parameter" rule 6). A control whose own `step` parameter is above 0 is a count too: a set of its `value` jumps |
| `params[i].bindingsOnly` | No real knob range (math operands, a control's own range, `active`), so it takes bindings but no routes (ADR-0004) |
| `params[i].mainInput` | `true`: the parameter is the node's main input (a pitched node's `pitch`: the oscillator's, the sampler's, the comb's), so the patcher draws its socket in that input's place among the node's own inputs (after the audio ones, before gate, trigger and `fm`; ADR-0003 "Port order" rule 1), not with the other sockets after them. It changes how the card is drawn, nothing the engine does |
| `params[i].latch` | `'rise'` or `'set'`: the node acts on each set from outside, not only on the value at the block's start. The engine counts, between two blocks, the sets that cross 0.5 upwards from the value the parameter holds, the last set or a curve's last frame (`'rise'`, a switch's press), or every set, equal values included (`'set'`, a reseed), and shows the count in `ParamFrame.latched` for exactly one block, so a press and its release between two blocks still pulse. A stored value counts as one set from the default when the node is created, as v1's compile called `setParam` for every stored parameter (a switch stored on pulses once; one stored off doesn't). A latched parameter is `block` rate, never ramped and has no socket; a curve on it is a value and latches nothing. The count starts the action at the block's start, as `setParam` did, not at the frame of the press (BACKLOG X3) |
| `ports[i].kind`, `ports[i].carries` | Transport (`audio`, `notes`) and meaning (ADR-0003) |
| `channels` | How the node handles N channels (ADR-0006): `'mono'` (one channel: the engine downmixes what arrives), `'lift'` (one state per channel, run N times; the default) or `'layout'` (handles the layout itself, declaring the layouts it accepts and produces) |
| `oversampling` | The factor the node runs at under `normal` quality (1, 2 or 4); the factor at each quality is ADR-0011 rule 3's (`oversamplingFactor`). A node that declares it is given the project's quality in `NodeSetup.quality` and is rebuilt when it changes; one that does not is always given `normal` |
| `latencySamples(setup)` | What the node delays its signal by (0 by default) |
| `buildUnits(setup)` | The work of one `create`, in units of a graph build's budget (ADR-0010 rule 2): 1 by default, more for a node whose `create` is heavy (long lines, many tables), as the build harness measures it against a light node's |
| `tailSeconds(setup, values)` | How long it keeps sounding after its input stops, at the parameter values given (`values`: every parameter's value by index, as doubles; the held ones at runtime: read where the node stops, and, while its silent count runs, where the count begins and again after every block the node runs, so it sleeps by the longest tail its values have given since the count began (a tail turned down never shortens it); there the function runs on the audio thread and makes no array, object or closure), so a lowpass at 2 kHz declares its own short ring, not the worst case over its ranges (0 by default; `Infinity` for a node that never decays, which none declares: every tail so far is the decay to −80 dB below the input, counted from the loudest the ring starts at (a resonant filter's or EQ band's peak gain), capped at 30 s). Used by forward dormancy, by runtime sleep and by wake-up resets (ADR-0008); a tail that reaches the cap is not known to have ended, so such a node neither goes forward dormant nor sleeps |
| `gapSeconds(setup, values)` | The longest silence the node can leave after its input stops before it sounds again, at the values given (a delay's or ping-pong's time; 0 by default: a filter, a resonator or a reverb only decays). Gaps add up through nodes in series, so the bounce renders its whole tail budget when any node of the project's graphs declares a gap, and otherwise ends a tail after its quiet stretch |
| `generator` | `true` for nodes that make sound without input (oscillators, noise, samplers, resonators that ring forever). They never sleep and never go forward dormant (ADR-0008) |
| `sideEffects` | `true` for nodes whose work matters beyond their outputs (indicators, sends, taps, *Track audio* sources). They are never made dormant (ADR-0008) |
| `bypass` | Optional **bypass pairs** (an input port, an output port of the same transport), used when the node is inactive with `whenInactive = 'bypass'` (ADR-0008). Without them the node can be switched off, not bypassed |
| `fadeMs` | The crossfade when `active` changes, 0 to 20 ms (5 by default; ADR-0008) |
| `wake` | `'reset'` to call `reset()` on every wake, not only after an absence longer than the tail (ADR-0008); a node that keeps its input in its state and has an audio input wired is reset at every wake from dormancy and from sleep whatever it declares (ADR-0008 rules 4, 6, 8 and 9) |
| `routing` | `true` for a routing node (ADR-0008 rule 11): its instances report `DspNode.live`. It never stops when nothing arrives (it must read its choice to wake what it chooses), and silence passes through it by the ports it reports |
| `unisonScope` | `true`: the node could take a voice's unison lanes internally, running once for all of them (ADR-0007 rule 3's fast path). A hook only: nothing reads it in the PI, and every node runs once per lane |
| `blockMode` | `true`: the node can render one frame that stands for a whole block, advancing its state by `ctx.hop` frames exactly as the full render would, bit for bit (an LFO adds `hop` increments with the same wraps and draws; an envelope takes its `hop` steps; a stateless math node needs nothing). Modulators, controls and the stateless math, logic and conversion nodes declare it; a node that keeps state from a signal input (a smoother, a control delay, a sample and hold, an edge detector, a flip-flop, a counter, a clock divider) does not, since one frame can't stand for the frames it skipped; analysis nodes don't either. The executor decides when to use it (below) |
| `shared`, `global`, `sink`, `insertOnly`, `usesSample`, `usesTrack`, `usesTuning`, `indicator`, `panelKind`, `inNotes`, `paramSockets` | As today. A per-node stage override (EG16) is a field of the node in the patch, not of the definition |

`active` and `whenInactive` are not declared: the registries append `active` to the definitions that have a switch
(ADR-0008 rule 1) and a module use's shape has it, as parameter sockets are generated, and `whenInactive` is a field of
the node in the patch (ADR-0008 rule 2).

### Rules for implementations

1. **Never allocate in `process` or `reset`.** Buffers, tables and state are allocated in `create`; factory tables
   (wavetables, modal tables) are generated there procedurally, never transferred (EG25). A test runs every node under
   I0's allocation probe (ADR-0013) and fails on garbage. The probe checks the steady state: a path that runs rarely (a
   `reset`, a derive after a set) can run unoptimised, and unoptimised JavaScript boxes doubles, so it is written to
   allocate nothing but can't be proven to.
2. Inner loops are over `frames` and use locals. Read a parameter's value outside the loop when its buffer is null.
3. **Derived state** (filter coefficients, increments) is recomputed when a parameter's value differs from the last one
   the node saw. A parameter that enters the signal directly (a gain, a mix) is read per frame under a buffer. A derive
   that costs (a coefficient, an `exp`, a `sin`, a table) is redone at most every 16 frames (`MODULATION_BLOCK`: the
   EQ under a parameter buffer; the filter works its coefficient out every frame), never only at the block's start, or
   ADR-0004's ramps would step again. The harness measures a node under a varying parameter against the same node
   under a constant; the target is 1.2×.
4. Feedback state is guarded: denormals flushed (add and subtract a tiny offset, or snap below 1e-20 to 0), NaN reset
   to 0. A delay line may be flushed at the end of each block, over the frames that block wrote, in place of a test on
   every frame.
5. Determinism follows ADR-0012; tight feedback stays inside the node (ADR-0009).
6. Every node has a docs entry (as today) and a test (shared test files are fine). Oscillators, filters and shapers
   also have a **quality test**: aliasing against a threshold, self-oscillation tuning, level (ADR-0011). The quality
   tests live in `tests/quality/`, run by `npm test`, on the measures in `tests/harness/quality.ts`.
7. **Pitch is converted to Hz as rarely as possible.** A node reading a `pitch` parameter (ADR-0003) converts once per
   block when the parameter's buffer is null. When the buffer varies it converts per frame through the shared fast
   `exp2` (`src/core/dsp/fast-math.ts`, a polynomial with an error under a thousandth of a cent), or, where the node's
   structure allows, converts at the block's ends and ramps its increment linearly. `midiToHz` with `Math.pow` is for
   setup and tests, never for an inner loop.

### Engine side

* The compiler builds a flat **plan**: an array of node runs with buffer indices, parameter slots and route tables,
  plus buffer pools and one context object per stage, reused. It runs it without per-block closures or allocation.
  The plan is computed by whoever builds engine commands (`diffProject`), so the worklet, the bounce and the tests get
  it the same way (ADR-0010).
* The buffer pool of a graph is views into **one `ArrayBuffer` per graph**, so a WASM kernel (ADR-0013) can later work
  on the buffers in a WASM memory by changing that one allocation, without copies. A new plan is built in a pool of its
  own beside the running graph, and the old pool is dropped at the install (ADR-0010).
* Buffers are planar with N channels (N fixed when the graph is compiled, at most 16; ADR-0006). Lifted nodes get one
  state per channel; `layout` nodes get all N channels at once.
* The per-frame re-run of an automated node is removed. Automation writes into parameter buffers.
* **Rates are decided by the executor, not by the wire.** A node with `blockMode` renders in block mode (one frame,
  `ctx.hop` the block's frames) when every consumer of every output reads block rate: a `block` parameter's binding or
  route (both read the last rendered frame, ADR-0004), or another node in block mode. One audio-rate consumer anywhere
  and it renders the full block; so does a node with a wire into one of its own inputs that carries `gate` or
  `trigger`, since an edge inside a block can't be told from one frame, and a voice node read across into the shared
  stage. Block mode never changes the sound: the plan can be compiled with it off, and the two renders agree within
  1e-6. The plan computes this per node from its consumers and marks it; the executor writes the one frame at the
  block's last index, where every reader takes it, and renders the whole block wherever one frame would not be exact:
  in a stage's first block and a voice's first (and an instrument's global stage while a voice starts, since a fresh
  voice reads its global sources' frame 0), and, for a node with no wired input, while one of its parameters moves inside the
  block. A node with a wired input keeps no state (only the pure math rules), so a parameter that moves reaches it as
  its value at the block's last frame. The user never chooses a rate, and no conversion at a wire is needed, since
  block-mode output only ever reaches readers of one value per block. Controls, the math on them and the modulators that only feed knobs then cost one frame per block.
  Built in I2, measured by the harness; a block-mode render equals the last frame of the full render within 1e-6.
* **Blocks and events.** The mix renders whole 128-frame blocks. A note event carries its frame offset inside the
  block, and only the instrument whose event it is splits its **voice stage and the global stage its voices read** at
  that frame; its shared stage, which reads the global stage's outputs put back together at the frames they belong to,
  the insert graph and the mix run the whole block. A block parameter read "at the block's end" is read in the block's
  last call, the segment where `midBlock` is false. Automation needs no segmentation (it is buffers); audio clips keep
  their own per-track horizons. A dense arpeggio on one track no longer fragments every other track.
* Note scheduling and mixing reuse rows of lists; no object and no closure per event. A note event is a row in columns
  of typed arrays (its beat, its frame, its kind, its pitch and velocity, its identity), in a list owned by what fills it
  (a clip launcher, the arrangement, the live notes, a note effect's output, a track's schedule) and filled again every
  range; the note effects keep the notes they hold in typed tables. A note's identity is numbers: its source, its
  channel, two exact numbers for where it comes from (a clip launch's serial, a region's number or a press's number,
  and the note's pass and number), and a 64-bit hashed path into which a note effect mixes a token for each child it
  makes. `toArray()` gives a list's rows as objects to the tests and the tools.
* **I1 is sound-neutral**: the plan delivers each parameter as a constant for the block, at the moment v1's `setParam`
  delivered it, and automation as buffers, so hashes of the content check the port (ADR-0002). Ramps and
  smoothing come in I2.

## Options considered

* **Keep `setParam` and add `setParamBuffer`.** Two ways to do one thing, and node authors would handle both.
* **Parameters as inputs (everything is a port).** It loses the knob, range and scale metadata that panels, presets
  and morphs depend on.
* **A `ParamFrame` with accessor methods.** A method call per read, for what plain arrays filled in place give for
  free.
* **A `ParamFrame` of plain arrays: values, plus a buffer only when varying (chosen).** Constant parameters stay as
  cheap as today, and varying ones are explicit.
* **A cost class (A–D) per node.** A hand-assigned class goes stale; the harness (ADR-0013) and the preset gate
  (ADR-0015) measure the real cost.

## Consequences

* **Every node is ported once**, about 70 node types (`src/core/dsp/registry.ts`). Most are mechanical (math, logic,
  controls); about 15 sound nodes need care. The registry tests, the node-docs test, a comparison per node with its
  old output while the port lasts, and the golden renders of the content catch mistakes.
* The bounce's delay special case becomes `gapSeconds`. Latency reporting makes delay compensation possible later
  (the project has none).
* The allocation test turns "no garbage on the audio thread" from a habit into a check.
* Tests: every `blockMode` node's block-mode render equals the last frame of its full render within 1e-6; the per-preset
  harness shows what block mode saves.

## Related

ADR-0004, ADR-0006, ADR-0008, ADR-0010, ADR-0011, ADR-0012, ADR-0013;
[engine gaps report](../../active/REPORT-engine-gaps.md) (EG1–EG4, EG16–EG25).
