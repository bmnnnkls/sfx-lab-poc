---
status: guideline
date: 2026-11-07
deciders: project owner
---
# ADR-0005: The node contract (Node API v2)

## Context

Today a node is a `DspNode` with `setParam(id, value)` and
`process(context, inputs, outputs)` ([types.ts](../../../src/core/dsp/types.ts)). Four problems follow from that
shape:

* **Parameters are scalars set between blocks.** That rules out ramps and per-sample modulation, unless the compiler
  re-runs the node one sample at a time (`processAutomatedRun`). ADR-0004 needs parameters as values *or* buffers.
* **Nodes say nothing about latency, tail or reset.**
  * The bounce scans the project for delay nodes to know whether a tail may ring after silence (`bounce.ts`).
  * Nothing can report latency (spectral nodes, oversampling filters, a look-ahead limiter).
  * A stolen voice can't be cleared without being rebuilt.
* **Stereo is lifted by running two mono copies** (`stereoCapable`). That is fine for filters, but a chorus, unison
  spread or a stereo oscillator needs both channels in one node.
* **The hot path allocates.**
  * `processStage` calls closures (`some`, `filter`) per node per block and clears and refills a module-wide
    `WeakSet`.
  * The instrument and the voice build a new context object for every `processStage` call (`instrument.ts`,
    `voice.ts`).
  * `processAutomatedRun` allocates per call.
  * Note scheduling builds arrays and closures per block (`TrackRuntime.schedule`).

  None of it is measured as the cause of the F1 overrun, but all of it is garbage on the audio thread.

## Decision

### The node interface

```ts
interface DspNodeV2 {
  /** Renders `ctx.frames` samples. Never allocates. */
  process(ctx: ProcessContext, io: NodeIO, params: ParamFrame): void
  /** Back to the just-created state, without reallocating: voice steal and reuse, transport reset. */
  reset(): void
  /** Optional: an output is known to be silent, so downstream may skip (ADR-0008). */
  readonly silent?: boolean
}
/** Filled in place by the engine every block; never reallocated. Indexed by the order of `params` in the definition. */
interface ParamFrame {
  /** Each parameter's value at the block's start. */
  readonly values: Float32Array
  /** A parameter's per-sample values when it changes inside this block (ramps, routes, automation); null when constant. */
  readonly buffers: ReadonlyArray<Float32Array | null>
}
/** Per port, one planar view per channel (ADR-0006); an unconnected input is null. */
interface NodeIO {
  readonly inputs: ReadonlyArray<readonly Float32Array[] | null>
  readonly outputs: ReadonlyArray<readonly Float32Array[]>
}
```

* Parameters are addressed **by index** (the order of `params` in the definition), not by string id. Saved files and
  commands keep ids; the compiler maps them.
* Enum and switch parameters are ordinary `block` parameters, rounded and never ramped (ADR-0004).
* `setParam` stays only for **structural** parameters, numeric ones whose change reallocates (a delay's maximum time,
  a quality factor). They are declared `rate: 'structural'`, change at block edges, and have **no socket**: a wire
  would allocate on the audio thread.
* Strings (a sample, a track, later a table) keep typed setters (`setSample`, `setTrack`; ADR-0003). `readout` stays
  for indicators. `setChannel` goes: a lifted copy is handed its own channel's views.

### What a definition declares (`NodeDefinition` v2)

| Field | Meaning |
|---|---|
| `params[i].rate` | `'structural'`, `'block'` (ramped by the engine, the default) or `'audio'` (a true per-sample buffer when an audio source feeds it, ADR-0004) |
| `params[i].smoothMs` | Ramp time for changes set from outside the graph (ADR-0004): 10 ms by default, 0 for enums and switches |
| `params[i].bindingsOnly` | The parameter has no real knob range (math operands, a control's own range), so it takes bindings but no routes (ADR-0004) |
| `ports[i].kind`, `ports[i].carries` | Transport (`audio`, `control`, `notes`) and meaning (ADR-0003) |
| `channels` | How the node handles a signal of N channels (ADR-0006): `'mono'` (sums N to one, or refuses), `'lift'` (one state per channel, run N times: today's stereo lifting, generalized) or `'layout'` (handles the layout itself, declaring the layouts it accepts and produces: panners, encoders, decoders, a stereo chorus, a compressor with a linked detector) |
| `latencySamples(params)` | What the node delays its signal by (0 by default) |
| `tailSeconds(params)` | How long it keeps sounding after its input stops (0 by default; `Infinity` for feedback loops). Used by the bounce, by runtime sleep and by wake-up resets (ADR-0008) |
| `generator` | `true` for nodes that make sound without input (oscillators, noise, samplers, resonators that ring forever). They never sleep (ADR-0008) |
| `active`, `whenInactive` | Generated for every node, like parameter sockets: `active` is a `block` boolean parameter with a socket; `whenInactive` is `off` or `bypass`, part of the graph's structure (ADR-0008) |
| `bypass` | Optional routes from input ports to output ports, used when the node is inactive with `whenInactive = bypass` (ADR-0008). Without them the node can be switched off, but not bypassed |
| `fadeMs` | Optional: the crossfade when `active` changes, 0 to 20 ms (5 ms by default; ADR-0008) |
| `wake` | Optional: `'reset'` to call `reset()` on every wake, not only after an absence longer than the tail (ADR-0008) |
| `sideEffects` | `true` for nodes whose work matters beyond their outputs (indicators, sends, taps, *Track audio* sources, feedback sends). They are never made dormant (ADR-0008) |
| `stage` | As today: a definition can force `shared`, or allow `global` (the node is global when everything wired into it is); otherwise the stage is inferred from the wiring. A per-node override (EG16) is a field of the node in the patch, not of the definition |

The fields that follow ADR-0006 (`channels`) and ADR-0008 (`active`, `whenInactive`, `bypass`, `silent`, `generator`,
`fadeMs`, `wake`, `sideEffects`) are settled with those ADRs and amended here if they change.

### Rules for implementations

1. **Never allocate in `process` or `reset`.** All buffers, tables and state are allocated in `create`. A test runs each
   node under I0's allocation probe (EG27, which picks the technique) and fails on garbage.
2. Inner loops are over `frames` and use locals. Read a parameter's value outside the loop when its buffer is null.
3. **Derived state** (filter coefficients, increments) is recomputed when a parameter's value differs from the last one
   the node saw: the job `setParam` does today. A node that can't afford per-sample updates samples the buffer every
   few frames (the filter does every 16 today), never only the start value, or ADR-0004's ramps would step again.
4. Feedback state is guarded: denormals flushed (add and subtract a tiny offset, or snap below 1e-20 to 0), NaN reset
   to 0.
5. Determinism follows ADR-0012.
6. Every node has a docs entry (as today) and is covered by a test (shared test files are fine). Oscillators, filters
   and shapers also have a **quality test**: aliasing measured against a threshold, self-oscillation tuning, level
   (ADR-0011).

### Engine side

* The compiler builds a flat **plan**: an array of node runs with buffer indices, parameter slots and route tables,
  plus buffer pools and one context object per stage, reused. It runs it without per-block closures or allocation.
* The buffer pool is views into one `ArrayBuffer`, so a WASM kernel (ADR-0013) can later work on the buffers in a WASM
  memory by changing that one allocation, without copies.
* `processAutomatedRun` is removed. Automation writes into parameter buffers.
* Buffers are planar with N channels (N fixed when the graph is compiled, at most 16; ADR-0006). Lifted nodes get one
  state per channel. `'layout'` nodes get all N channels at once.
* **In I1 the plan is sound-neutral**: it delivers each parameter as a constant for the block, at the moment
  `setParam` delivers it today, and automation as buffers. Ramps and smoothing come in I2 (ADR-0004), so today's
  hashes check the port.

## Options considered

* **Keep `setParam` and add `setParamBuffer`.** Two ways to do one thing, and node authors would have to handle both.
* **Parameters as inputs (everything is a port).** It is the purist's version, but it loses the knob, range and scale
  metadata that panels, presets and morphs depend on.
* **A `ParamFrame` with accessor methods.** A method call per read, for what plain arrays filled in place give for
  free.
* **A `ParamFrame` of plain arrays: values, plus a buffer only when varying (chosen).** Constant parameters stay as
  cheap as today, and varying ones are explicit.
* **A cost class (A–D) per node.** Dropped: a hand-assigned class goes stale, and the harness (ADR-0013) and the
  preset gate (ADR-0015) measure the real cost.

## Consequences

* **Every node is ported once**, about 70 node types. Most are mechanical (math, logic, controls). About 15 sound nodes
  need care. The registry tests, node-docs tests, an equivalence test per node and example renders catch mistakes.
* The bounce's delay special case becomes `tailSeconds`. Latency reporting makes delay compensation possible later
  (the project has none).
* The allocation test turns "no garbage on the audio thread" from a habit into a check.

## Changes

* 2026-11-07, review: `ParamFrame` as plain arrays filled in place; `NodeIO` defined as planar channel views per port;
  enums are block parameters, and `structural` means a reallocating parameter with no socket; a rule for derived
  state; `bindingsOnly` added; `cost` dropped; `stage` described as it works; the allocation probe is I0's; I1
  delivers constant values so it stays sound-neutral.
* 2026-11-07, with ADR-0013's review: the buffer pool is views into one `ArrayBuffer`.
* 2026-11-07, with ADR-0008's review: `fadeMs` and `wake` added; `active` is a `block` boolean, not structural.

## Related

ADR-0004, ADR-0006, ADR-0008, ADR-0011, ADR-0012, ADR-0013;
[engine gaps report](../../active/REPORT-engine-gaps.md) (EG1–EG4, EG17–EG24).
