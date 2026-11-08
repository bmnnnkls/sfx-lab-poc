---
status: active
date: 2026-11-07
note: "Iteration 1 of the engine PI (BACKLOG X1): Node API v2 and the plan executor, sound-neutral. A full plan; I0 has landed."
---
# Plan: engine PI, I1, the node contract and the plan executor

The second iteration of the [engine PI](REPORT-engine-gaps.md#5-the-engine-improvements-pi). It ports every node to
[ADR-0005](../decisions/adr/0005-node-contract.md)'s contract and replaces the stage loop with a flat plan executor,
without changing the sound, so that today's hashes check the port ([ADR-0002](../decisions/adr/0002-breaking-engine-changes.md)
rule 5). It also lays the buffer model of [ADR-0006](../decisions/adr/0006-channels-and-layouts.md) (mono and stereo
in use), the declarations later iterations switch on, and the engine's bar length in one place (BACKLOG G7).

## Goal

When I1 is done:

* Every node implements `DspNode` v2: `process(ctx, io, params)`, `reset()`, parameters by index from a `ParamFrame`,
  structural parameters from `NodeSetup`, planar channel views in `NodeIO`. `setParam`, `setChannel`, the `Params`
  class and the single-buffer stereo convention are gone.
* A compiled **plan** (pure data from `compilePlan`) is instantiated into node runs over a per-track buffer pool (one
  `ArrayBuffer`), and a flat executor runs it with no closures and no allocation. Automation writes parameter buffers;
  `processAutomatedRun` is deleted.
* Nodes declare `channels`, `latencySamples`, `tailSeconds`, `generator`, `sideEffects`, `bypass`, `fadeMs`, `wake`,
  `blockMode`, and ports declare `carries`; the bounce sizes its tail from `tailSeconds`. The declarations that need
  engine behaviour (ramps, block mode, dormancy) are honoured from I2 and I4.
* Stage boundaries replace non-finite frames with 0 and count them in the status.
* The engine's bar length lives in one place (`beatsPerBar` on the transport, still 4).
* The registry test enforces port order, names and meanings ([ADR-0003](../decisions/adr/0003-signal-conventions.md));
  an architecture test bans `Math.random` in `core/dsp`, `core/instrument` and `core/engine`
  ([ADR-0012](../decisions/adr/0012-determinism.md)).

Exit criteria (the report's I1 row): `old-projects.test.ts` hashes unchanged; automated renders within 1e-6 of I0's
references (measured with float32-exact curve values: rounding a curve to the `Float32Array` parameter buffer is the
intended change); the allocation probe reports 0 in steady state; an automated parameter costs at most 1.2× an
unautomated one.

Not I1's work: ramps, routes and smoothing (I2); N > 2, layouts and the channel override (I3a); `active`, dormancy,
swaps and per-track event offsets (I4).

## Inventory

**The contract today** (`src/core/dsp/types.ts`). `DspNode`: `setParam(id, value)`, optional `setSample`, `setTrack`,
`readout`, `setChannel`, and `process(context, inputs, outputs)` over `Float32Array` buffers. `NodeDefinition`:
`inputs`, `outputs`, `params`, `shared`, `sink`, `insertOnly`, `stereoCapable`, `usesTrack`, `usesSample`, `global`,
`panelKind`, `indicator`, `inNotes`, `paramSockets`, `create(sampleRate, voiceSalt)`. `PortSpec.kind` is `signal |
stereo | notes | control`, with `control: true` marking a modulation input that stays mono in stereo and `param` on
generated sockets. `ParamSpec`: `min`, `max`, `default`, `step`, `options`, `format`, `range`, `unitFrom`, `curve`,
`socket`. `NoteState` and `TrackExpression` ride in `ProcessContext` with `samples`, `input`, `sends`, `taps`, `tempo`.
`src/core/dsp/params.ts` (`Params.set/get` by id), `param-sockets.ts` (one `control` socket per numeric parameter),
`stereo.ts` (a stereo buffer is one array of 2 × 128 frames, right channel at `RIGHT`; `stereoPorts` lifts a
definition), `block.ts` (`MAX_BLOCK_FRAMES = 128`), `registry.ts` (71 definitions, each `documented` with
`node-docs.ts`; `node-docs.test.ts` checks every port and parameter has words).

**The nodes** (`src/core/dsp/nodes/`). Sources: note, midiCC, oscillator, noise, geiger, sampler. Modulators: envelope,
lfo, perlin, random. Filters and effects: filter (coefficients every 16 frames, `MODULATION_BLOCK`), comb, delay,
reverb, stereoReverb, pingPong, compressor, eq, gain, pan, width, monoSum. Ends and routing: output, trackIn,
trackOut, returnIn (with masterIn and groupIn), send, trackAudio. Controls: control, xyPad, switch, selector.
Indicators: led, display, bar. Analysis: follower, level, pitch. Math and logic (`math/`): arithmetic (11),
conversions (6), midi (2), shaping (3), logic (7), sampleHold, smooth. Fifteen of them hold DSP state that matters:
the six sources, four modulators, filter, comb, delay, the reverbs, pingPong, compressor, eq.

**The compiler and the stage loop** (`src/core/instrument/`). `compile.ts`: `compileStage` allocates one buffer per
output (stereo ones double length), calls `definition.create(sampleRate, voiceSalt)`, builds `CompiledRun`s (one per
channel copy), `ParamFeed`s (a wired socket: the sum of its sources' first frame applied with `setParam` once per
block) and `sums` (several wires into one input); `setStageParam`, `setStageSample`, `setStageAutomation` (dropped
for a wired parameter); `processStage` runs the nodes in order with the `varying` `WeakSet` and sends any node under
an automation curve or a varying feed to `processAutomatedRun` (`automation-run.ts`: `frames = 1` re-runs, allocating
per call). `stages.ts`: `planStages` splits voice, shared and global and lists the voice→shared boundary buffers that
are summed. `instrument.ts`: `Instrument` holds the global and shared stages and a `VoicePool` of `Voice`s
(`voice.ts`), `render(frames)` returns one mono buffer, `setParam` reaches every voice copy, `setAutomationCurve`
feeds the stages. `fx-graph.ts`: `FxGraph.process(input, frames, boards)` returns stereo. `note-control-graph.ts`
runs controls for the note graph.

**The engine around it** (`src/core/engine/`). `engine.ts`: `renderBlock` splits every block at every scheduled event
of any track and `mixSegment` renders all tracks per segment with a `MixContext` object each; `track-runtime.ts`:
`setPatch`, `setVoices` and `setFx` build new instances, `schedule` builds arrays and closures per block, `mixInto`;
`automation.ts`: `EngineAutomation.tick` evaluates lanes per block; `bounce.ts`: `hasDelay` scans for delay and
pingPong nodes to decide whether to render the whole tail budget; `BEATS_PER_BAR = 4` there, `metronome.ts` has its
own, `engine.ts` has `COUNT_IN_BAR_BEATS`, and the launchers default to 4 beats (`src/core/session/launch-queue.ts`,
`clip-launcher.ts`, `audio-clip-launcher.ts`). The worklet (`src/audio/worklet/engine-processor.ts`) applies commands
in `port.onmessage` and reports status every 1/30 s. `src/core/engine/commands.ts` is the command protocol;
`src/core/sync/diff-project.ts` turns a project into commands and flattens modules.

**Tests that must stay green.** `engine/old-projects.test.ts` (the hashes), `automation*.test.ts` (ten files),
`automation-perf.test.ts` (no `Map` per quantum), `dsp/nodes/*.test.ts` (`sampler.node.test.ts` holds a hash of the
sampler's output), `instrument/*.test.ts` (`param-feed`, `stages`, `fx-stereo`, `modules`, `expression`), the
examples' tests, `tests/architecture.test.ts`, and the audio specs (`arrangement-loop`, `midi-recording`,
`touch-arrangement`). The sampler's hash test is the model for per-node equivalence.

**From I0.** The per-node and per-preset harness, the allocation probe with its site report (the sites EG18 predicts:
`processStage`'s closures and `WeakSet`, the context objects, `schedule`'s arrays and closures, `MixContext` per
segment, `VoicePool.allocate`'s sorted copy), the golden harness in exact mode, and the reference renders.

## Design

### Types v2 (`src/core/dsp/types.ts`)

As ADR-0005 states them: `DspNode` (`process`, `reset`, `silent?`, `setSample?`, `setTrack?`, `readout?`),
`ParamFrame`, `NodeIO`, `NodeSetup` (`sampleRate`, `structural`, `channels`, `layout`, `quality`, `voiceSalt`),
`ProcessContext` (`frames`, `hop`, `sampleRate`, `tempo`, `voice?`, `expression?`, `samples`, `input?`, `sends?`,
`taps?`). `PortKind` is `'audio' | 'notes'`; `PortSpec.carries` is declared on every port; `PortSpec.control` goes
(a mono modulation input is an input the node declares with `channels` handling, see below). `ParamSpec` gains `rate`,
`structural`, `smoothMs`, `bindingsOnly` (declared now, honoured in I2). `NodeDefinition` gains `channels`,
`latencySamples`, `tailSeconds`, `generator`, `sideEffects`, `bypass`, `fadeMs`, `wake`, `blockMode`; `stereoCapable`
goes (`channels: 'lift'` is its meaning). `create(setup)` replaces `create(sampleRate, voiceSalt)`. `Layout` lives in
a new `src/core/dsp/layout.ts` with `mono` and `stereo` only until I3a. `VoiceState` (ADR-0007) replaces `NoteState`
with today's fields (`frequency`, `gate`, `trigger`, `velocity`, `pressure`, `bend`); I3b adds the rest.

### Buffers and the pool (`src/core/instrument/pool.ts`)

One `ArrayBuffer` per track, carved into `Float32Array` views of 128 frames; a buffer slot is `(offset, channels)`.
Channel counts are compiled per wire from the sources forward, as ADR-0006 rule 6 says, but in I1 a wire is 1 or 2
channels and the count comes from `PatchNode.stereo` exactly as `stereoPorts` decides it today, so every node sees
what it sees now. A lifted node gets one instance per channel, each handed its channel's views; mono into stereo is
written to both views at the sum. The pool is sized at compile for one generation; I4 adds the second.

### The plan and its executor (`src/core/instrument/plan.ts`, `executor.ts`)

`compilePlan(patch, modules, settings)` is pure: it flattens, orders (`planStages` unchanged), assigns buffer slots and
parameter slots, lists feeds (a wired socket's sources), sums, automation slots, the voice→shared boundary sums and
the sanitizing points, and records each node's `NodeSetup`. `instantiate(plan, pool)` calls `create` per run.
`runStage(stage, ctx)` is a flat loop over runs: fill the `ParamFrame` (I1 semantics: the stored value, or the sum of
a feed's sources' first frame, as a constant; an automation curve as the buffer), run, mark varying outputs by index
(a bit set, not a `WeakSet`). In I1 the plan is still computed where the `Instrument` is built; I4 moves it into the
command (ADR-0010). Nothing in the loop allocates or closes over anything.

### The port

Each node reads `params.values[i]` outside the loop when `params.buffers[i]` is null and per frame otherwise, and
recomputes derived state when a value changes (rule 3 of ADR-0005). The filter keeps its 16-frame coefficient cadence
over the buffer. Structural parameters: the delay's and pingPong's maximum time, the reverb's and comb's buffer
lengths, the sampler's none; everything else is a value. `tailSeconds`: delay and pingPong from their maximum time and
feedback (decay to −80 dB, capped at 30 s), reverb and comb likewise, `Infinity` nowhere yet. `latencySamples`: 0
everywhere until I5's oversampling. `generator`: the six sources and the comb. `sideEffects`: send, trackAudio, the
indicators, output, trackOut. `blockMode`: the modulators, controls, math, logic, conversions (declared;
used in I2); not the analysis nodes, which need every input sample (ADR-0005; the owner's call in step 4).

To land in batches, step 1 adds a temporary adapter in the compiler that wraps a v1 definition as v2 (its `setParam`
called from the `ParamFrame`); each batch removes nodes from under it; step 9 deletes it. It is a build strategy, not
a twin (ADR-0014).

### Equivalence

`tests/harness/equivalence.ts` renders a node under a fixture (seeded inputs on every port, every parameter at three
values across its range, 200 blocks, then a parameter change mid-run) with the v1 code from `git show <I0 commit>` and
the v2 code, and compares bit for bit; under an automation curve, within 1e-6. The I0 commit's node files are read by
the test through git, as `sampler.node.test.ts` reads its hash, so no copies live in the tree.

### Engine clean-up

`TrackRuntime.schedule` writes into a preallocated ring of event records; `Engine.mixSegment` reuses one `MixContext`;
`VoicePool.allocate` scans instead of sorting a copy; the instrument and voice reuse their context objects. The
allocation probe over Low Light's *Drop* must read 0 after this.

### Sanitizing and the status

At the voice sum, the shared stage's input and each track's output, a tight loop replaces non-finite frames with 0
and increments a counter; the engine's status gains `nonFinite` (a number), shown nowhere yet.

### The bar length

`beatsPerBar` on the transport (`engine.ts`), 4, read by the launch queue, the count-in, the metronome and the bounce
through the engine; `BEATS_PER_BAR` stays exported for the UI until G7. No new hard-coded 4 after this.

## Steps

Each step is a commit; hashes, the unit suite and the link check run before each.

1. **Types v2 and the adapter.** The new types beside the old, the adapter, `layout.ts`; `registry.test.ts` (order,
   names, `carries`) and the `Math.random` architecture test, both passing on the adapted registry.
   *Check:* build green, every test green, nothing changed at runtime.
2. **Pool, plan, executor.** `pool.ts`, `plan.ts`, `executor.ts`; `Instrument` and `FxGraph` built on them;
   automation into buffers; `processAutomatedRun` and `compile.ts`'s stage loop deleted.
   *Check:* hashes unchanged; automated renders within 1e-6 of I0's references (the golden test in exact mode);
   `automation-perf.test.ts` green; the automated-parameter ratio from the harness recorded.
3. **Batch 1: math, logic, conversions, sampleHold, smooth** (30 nodes).
   *Check:* equivalence per node; hashes.
4. **Batch 2: controls, indicators, analysis, ends and routing** (20 nodes). First the parameter latch (ADR-0005
   `latch`, `ParamFrame.latched`, counted by the executor between blocks), which the Switch's `on` uses (`'rise'`);
   noise, geiger and random use it in step 5 (`'set'` on `seed` and `voices`), so they port after it lands.
   *Check:* equivalence; hashes; the readouts path and the sends and taps boards unchanged (`track-audio`, `sends`
   tests); a press and its release between two blocks pulse, and a seed set and set back reseeds, natively.
5. **Sound nodes, one by one**: oscillator, noise, geiger, sampler, envelope, lfo, perlin, random, filter, comb,
   delay, reverb, stereoReverb, pingPong, compressor, eq, gain, pan, width, monoSum, with their `tailSeconds`,
   `latencySamples`, `generator` and structural declarations.
   *Check:* equivalence per node (the sampler's existing hash too); hashes; `bounce.ts` uses `tailSeconds` and
   `bounce.test.ts`'s tail cases pass unchanged.
6. **Sanitizing and the status counter.**
   *Check:* a patch that divides by zero renders silence at the boundary and counts it; hashes.
7. **Engine clean-up.** Event records, `MixContext`, the pool's scan, context reuse.
   *Check:* the allocation probe reads 0 over *Drop* and over every node; hashes; the audio specs.
8. **The bar length, and EG16 if cheap.** `beatsPerBar`; the optional `PatchNode.stage` hint in `planStages`.
   *Check:* count-in, metronome, launch and bounce tests; a test that a shared-capable node honours the hint.
9. **Delete the old.** The adapter, `Params`, `stereo.ts`'s single-buffer convention, `setParam`, `setChannel`,
   `PortSpec.control`; `dev/common-changes.md`'s "add a node" rewritten for v2; the harness rerun and
   `reference/baselines.md` updated (per node, per preset, scenes, allocation 0).
   *Check:* every suite, every smoke group, the audio specs; the link check.

## Behavior changes

None audible in shipped content: the hashes and the examples' thresholds are unchanged. Audible only where no shipped
content goes, from decision 8's latch (step 4): a curve on a Switch's `on` in trigger mode presses nothing, where v1
pulsed on each rise; and a press timed by the pulse length the Switch held at the end of the previous block takes
the old length when `pulse` is set before `on` in the same gap between blocks. The status gains `nonFinite`. The file format is
unchanged (v15 until I2); `PatchNode.stereo` keeps its meaning until I3a. The bounce's tail decision uses declared
tails instead of a node-type scan, which changes no test. `docs/dev/common-changes.md` describes the new way to add a
node.

## Verification

* The exit criteria: hashes (step 2 on); automated renders within 1e-6 (the golden test, exact mode, against I0's
  references); the allocation probe at 0 (step 7); the automated-parameter ratio ≤ 1.2× (the harness, step 9).
* Equivalence per node (steps 3–5), with the I0 commit's code read through git.
* The harness's per-node and per-preset numbers after step 9 against I0's: no node more than 10% slower without a
  note in "Changes made while implementing".
* Every smoke group and the audio specs before the last commit (`core/engine`, `core/dsp` and `core/instrument` all
  change).
* Not verified: anything the declarations promise but I2 and I4 implement (ramps, block mode, dormancy, bypass).

## Decisions to sign off

Signed off on 2026-11-07, every row as recommended.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | How the port lands | A temporary adapter so batches land one by one under green hashes; deleted in step 9 | A single big-bang port on a side branch |
| 2 | Equivalence tolerance | Bit for bit without automation; 1e-6 with it (the per-frame re-run and the buffer path round differently), with float32-exact curve values (amended in step 2, the owner's call: a curve rounded into the float32 buffer, |Δp| ≤ 2⁻²⁴·|p| per frame, is the intended change; its effect on the output has no fixed bound, since it grows with a delay time × the signal's frequency, measured up to −50 dBFS on a 2 s delay of a 10 kHz sine, a jitter of about 34 ns) | Bit for bit everywhere, which would force the buffer path to mimic the re-run's order of operations |
| 3 | `tailSeconds` for delays and reverbs | Computed from the node's settings (decay to −80 dB, capped at 30 s) | `Infinity` (the bounce then always renders `maxTail`) |
| 4 | EG16's stage hint | Do it in step 8 if it costs under half a day; otherwise it stays BACKLOG | Drop it from the PI |
| 5 | Where the I0 code for equivalence comes from | Read through `git show` at the I0 commit, like the sampler's hash | A frozen copy under `tests/fixtures/` |
| 6 | `PortSpec.control` | Goes; a modulation input that must stay mono in a lifted node is declared `channels: 1` on the port | Keep the flag until I3a |
| 7 | The `nonFinite` counter | A number in the status, no UI until the engine PI's UI review | A toast on the first non-finite frame |
| 8 | Per-set actions (a switch's press, a reseed) once nodes leave the adapter (added in step 2, the owner's call on 2026-11-08) | A declared parameter latch counted by the executor between blocks (ADR-0005 `latch`), acting at the block's start as v1 did | A press as an event with a frame offset (BACKLOG X3: wanted later for MIDI, recording and sample accuracy, analysed then); or losing presses shorter than a block |

## Changes made while implementing

Steps 1 and 8 ran in parallel, step 8 in a worktree; step 8 was cherry-picked onto the branch after step 1.

**Step 1** (types v2 and the adapter). The v2 types sit beside v1 in `src/core/dsp/types.ts`, suffixed `V2` where a
name collides (`DspNodeV2`, `NodeDefinitionV2`, `ProcessContextV2`, `PortSpecV2`, `ParamSpecV2`, `PortKindV2`; step 9
renames them); `Layout` in `layout.ts`; `paramSocketsV2` (a `midiNote` parameter's socket carries `pitch`, a structural
parameter has none). v1's `PortSpec` gained an optional `carries`, declared on every port that isn't `audio`.
`src/core/instrument/v1-adapter.ts` wraps a v1 definition as v2 (`LegacyNodeSetup` adds `legacyChannel` for `trackIn`'s
`setChannel` and `legacyParams`, the stored doubles); its test compares every registry node against today's
`compileStage`/`processStage` bit for bit (alone, all inputs wired and none, lifted, a change of every parameter, a
per-frame curve on every parameter, mono into stereo ports, seeds, sends, reset). `registry.test.ts` lives in
`instrument/` because it reads the adapted registry; its exceptions table is two-way. No order violations; six name
exceptions: `note.frequency` and `oscillator.pitch` (I3), and `midiCC.value`, `geiger.click`, `xyPad.x`, the pitch
analyser's `frequency`, renamed in I2 at the v16 bump (owner's call, added to the I2 outline). No `Math.random` in the
three folders; the architecture test was checked to fail on one.
*Owner's call*: ADR-0005 amended, `ParamFrame.values` and `NodeSetup.structural` are `Float64Array` (v1 parameters
are doubles; float32 values would have broken the hashes and bit-exact equivalence); `buffers` stay `Float32Array`.
*Contracts for step 2* (in the adapter's header): after a curve ends the executor puts the curve's last value in
`values`, not the stored one; it never calls `reset` on an adapted node (the adapter rebuilds, which allocates).
*Known divergence, live only*: `setStageParam` re-sets an equal value, which reseeds noise, random and geiger in v1;
the adapter and ported nodes don't (no bounce or hash reaches it). `PortSpecV2.channels` is `1 | 2`, `2` being the
temporary form for v1's fixed stereo ports until I3a's layouts. Control-style outputs declare `value` statically; the
instance's meaning from its range is derived where meanings are used (I2).
*Kept for later*: the adapter's automated path runs frames of 1 like `processAutomatedRun` (3–22× an unautomated
block, about 2 KB per block of boxed doubles in `setParam`; v1 pays the same), so the 1.2× ratio and the 0-allocation
probe hold only for ported nodes until step 5; nits recorded: the architecture test's comment stripper misses `//`
inside a string and `Math['random']`; a NaN in a curve is skipped where v1 would pass it (the engine forward-fills
NaN); per-instance frame scratch (about 5 KB a node) could be shared; the per-frame loop could list only varying
indices. Gate: typecheck clean; 3667 tests; build; 265 smoke; audio 35/36, the V7 ping-pong spec passing alone (2/2).
Commit `bdd5fa6`.

**Step 8** (the bar length; EG16 not done). `DEFAULT_BEATS_PER_BAR = 4` in `core/shared`; `Transport.beatsPerBar`;
`Engine.setBeatsPerBar` (ignores non-finite or non-positive values) pushes it to the metronome and every track
(`PlayableTrack.setBeatsPerBar`, a no-op on buses), and `createTrack` gives it to later tracks; `LaunchQueue`,
`ClipLauncher` and `AudioClipLauncher` take `setQuantize`. `COUNT_IN_BAR_BEATS` and the metronome's own constant are
gone; the bounce reads `engine.beatsPerBar`, and `BounceOptions.beatsPerBar` (1 to 32, else 4) exists until G7 so a
non-4 bounce can be tested. `BEATS_PER_BAR` stays exported for the UI. Not in the inventory and left for G7:
`state/touch-store.ts`'s two `Math.ceil(beat / 4) * 4`, `heard-notes.ts`'s preview launcher (beat 0, where the bar
can't matter); BACKLOG G7 now says where the bar length lives. No command, status or format change. The DSP review
rendered both examples before and after at block sizes 128, 100 and 7, with count-ins and mid-bar launches: identical.
EG16 stays in BACKLOG (decision 4): `sanitize-patch.ts` rebuilds nodes from a whitelist, so a `PatchNode.stage` needs
persistence, the structural signatures (`library/clips.ts`, `preset/assets.ts`) and `diff-project.ts`, about half a
day before any UI. Gate: typecheck clean; 3651 tests; 265 smoke; audio 35/36, the V7 spec passing alone (2/2).
Commit `264db11` (`671967e` on `imp/i1-step8`).

**Step 2** (pool, plan, executor). `pool.ts` (`BufferTable` while compiling; `BufferPool`, one `ArrayBuffer` with a
graph region and one region per voice, each channel a planar 128-frame view, a two-channel buffer read whole being
the old single-buffer stereo layout); `plan.ts` (`compileInstrumentPlan`, `compileGraphPlan`: pure data over an
already flat patch, `planStages` unchanged, buffers, sums, feeds in first-wire order, automation slots, boundaries,
`voiceSum`, the sanitizing points `voice-sum`, `shared-input`, `track-output`, and a `LegacyNodeSetup` per instance,
`legacyParams` copied); `executor.ts` (`instantiateStage`, `runStage`: a flat indexed loop, varying flags in a
`Uint8Array`, one context per stage; `Automation` copies a curve once into a shared float32 buffer); `definitions.ts`
(`runtimeDefinition(type)`: the native v2 definition when the type is in `portedDefinitions` in `dsp/registry.ts`,
else `adaptV1`). `Instrument`, `Voice`, `FxGraph`, `NoteControlGraph` rebuilt with their APIs unchanged;
`compile.ts` and `automation-run.ts` deleted. `v1-adapter.test.ts`'s reference became a test-local `V1Stage`,
transcribed from the deleted code and checked against it before deletion; its assertions are unchanged.
*Owner's calls*: automated equivalence is measured with float32-exact curve values (decision 2 and the exit criterion
amended; the curve rounded into the `Float32Array` buffer is the intended change, measured up to −50 dBFS on a 2 s
delay of a 10 kHz sine, a jitter of about 34 ns); one `ArrayBuffer` per graph in I1, per track in I4 (added to the I4
outline).
*Found in review and fixed*: a v1 `kind: 'control'` port stays mono in a lifted node (the compressor's `gr`); an
external set reaches an adapted node at the moment of the set, unconditionally, as `setStageParam` did (a trigger
switch pressed and released between blocks pulses; a seed set and set back reseeds), which closes step 1's
equal-value divergence for the adapter; after a curve or a varying feed the held value is the last finite float32
frame the node received, so no extra `setParam` follows (an off-float32 seed curve had reseeded once more); the
adapter's per-call scratch is shared module-wide.
*Measured*: the 61 I0 references bit-exact (the exact mode; none holds automation), all 84 shipped graphs bit-exact
against the old loop without automation and with float32-exact lanes on every parameter at blocks 128, 100 and 7
(the DSP review's sweep); the automated-parameter ratio (new `engine-automation` runner, load 3.7): gain 5.8, filter
10.3, oscillator 5.6, lfo 5.3, the adapter's frame-at-a-time path, as in I0; scene CPU +2.5% in sum, no row over 10%
(`low-light/1-intro` +9%), an empty `trackIn → trackOut` graph about 20% slower (the adapter's stereo copy into a sink);
allocation over *Drop* 775 401 → 563 402 B/block, `processStage`'s closures and `WeakSet` and `processAutomatedRun`
gone from the sites, the executor allocating nothing (0 B/block with allocation-free stand-in nodes); an instrument at
16 voices 1877 KB and 1.10 ms to build (old loop 1471 KB and 0.74 ms).
*Known divergences, none reached by shipped content*: a socket with several wires, one varying, is summed in float32
(5.7e-5 even with float32-exact curves) and sends one extra `setParam` (v1's own held value) when it settles; a
non-finite stored value, a curve on an unknown parameter and a NaN curve frame are ignored where v1 passed them on.
*Left for later*: v1 nodes that act inside `setParam` (switch's rise, noise's and geiger's and random's reseed) lose
sets between blocks once ported natively, since the v2 contract has no per-set hook: an ADR-0005 addition is needed
before step 4 ports the Switch and step 5 the seeded sources (the engineer's proposal: a declared parameter latch,
`latch: 'rise' | 'set'`, counted by the executor between blocks); a 512-byte automation buffer per unwired parameter
(I4's sizing); tests for NaN at a curve's end and curves shorter than a block (the reviewer's scratch shows the
behaviour right; step 9); the architecture docs and ADR Contexts no longer name the deleted files.
Gate: typecheck clean; 3700 tests; hashes; golden 61 of 61 exact; link check; 265 smoke; audio 36/36 in round 1,
34/36 in round 2 with only `tempo.audio` failing: it fails alone at HEAD as well (at least 4 of 8 runs), so it is
BACKLOG V7, not this step.
Commit `af0c2fd`.

**Step 3** (batch 1: math, logic, conversions, sampleHold, smooth). 31 types, not 30: arithmetic 11, conversions 6,
midi 2, shaping 3, logic 7, sampleHold, smooth. `math-node.ts` returns a `NodeDefinitionV2`: parameters by index,
clamped to their range in the node (v1's `Params.set` clamped; the executor doesn't), a non-finite value keeps the last
finite one, the `pure` once-per-block path kept (nothing wired, no buffers), per-frame reads under a buffer;
`MathRule.block` runs when a setting or the tempo changes, per frame under a buffer (every `block` is a pure function
of settings, tempo and rate, so this equals v1's re-run); `reset()` through a `reset` per stateful rule. Declared:
`channels: 'mono'` (what `adaptV1` gave them, so the plan is unchanged), `blockMode` on all 31, `bindingsOnly` on the
operands, `smoothMs: 0` on enums. *Not in the plan*: a temporary reverse shim, `src/core/dsp/v2-as-v1.ts`, gives the
rest of the app (the UI, `patch/resolve.ts`, `tests/harness/cpu-nodes.ts`, the unit tests) the v1 definition of a
ported type, wrapping the v2 node; `plainDefinitions` holds the shimmed types, `portedDefinitions` the v2 ones; step 9
deletes it with the adapter. It can't express fixed stereo ports, `kind: 'control'` or a `layout` policy: steps 4 and
5 extend it where a port needs them. `documented`'s generic constraint loosened (type only) so v2 definitions pass.
`tests/harness/equivalence.ts` extracts `src/core` at `be9bfe9` (renders) and `bdd5fa6` (step 1: the ports' `carries`)
with `git archive` into `$TMPDIR` and imports their registries; the reference is the I0 definition under today's
`adaptV1`, the candidate the v2 node, driven alike; `tests/harness/equivalence-math.test.ts` runs it per type (every
wiring, every parameter at its ends, inside, past both ends and every option, a change at block 100 of 200, a
float32-exact curve on each parameter and on all, blocks 128, 100 and 7, tempo steady and varying), `reset()` against
a new node, and the metadata (v1 definition and v2 ports, `carries` included, against step 1). CI clones at depth 1,
so there it skips with its reason; it was checked to fail on a changed constant, a removed clamp, a stale derive, a
changed `carries`.
*Found in review and fixed*: the tempo changed every block, so a setting change at a steady tempo went untested (a
mutant ignoring it passed 12 nodes; it fails them now); the `carries` check compared the native definition with
itself (now against `bdd5fa6`); smooth's state stayed NaN for good after one NaN input frame (ADR-0005 rule 4): it
re-primes now, acting only on non-finite values, with a unit test.
*Measured*: 4346 runs against I0 per the fixture, all bit for bit, the curve runs too; the 61 references bit-exact
native against HEAD's adapter path (the DSP review, 52 of them hold batch-1 types), and an executor sweep of the 31
types under curves, sets and NaN frames at blocks 128, 100, 7 and random: 0 difference. Harness per node (5
interleaved pairs, load 2.5 to 3.3): every type within −3% to +7% of HEAD except `ratioToSemitones`, +18% (2.03 →
2.41 µs, +0.4 µs a block), from the megamorphic call of the rule: alone in a process the v2 node is faster (1.24 →
1.06). Scenes unchanged. Automated parameter, native: 1.6 to 3.2× an unautomated one (adapter 4 to 6×).
*Left for later*: the per-sample `fn(a, b, c)` boxes doubles, as at HEAD (2 to 8 KB a block per node; the largest site
in *Drop* and *steal*): step 7's 0-allocation check needs a block-level rule; the 1.2× automation ratio (step 9) needs
the same or a cheaper per-frame derive (smooth's `Math.exp` per frame); `blockMode` is declared but the stateful rules
ignore `ctx.hop` (clock, smooth, controlDelay need `hop` steps; edge's pulse counts samples; schmitt, edge, flipFlop,
counter, divider, sampleHold see one frame a block, so I2 decides how a trigger reaches block mode); controlDelay and
smooth declare no `tailSeconds` (step 5 decides, since the bounce reads it then); no denormal flush anywhere in the
batch (it could change finite bits); sampleHold holds a non-finite input until its next trigger and controlDelay passes
one through for up to its time. Nits recorded: `read(id)` accepts an operand id that `refresh` never compares;
`smoothMs: 0` could go to stepped counts (counter `limit`, divider `by`) in I2; controlDelay's `reset` fills 2 s of
history; the per-node CPU rows of ported types measure the shim until step 9; the reset case needs no git and could run
outside the skipped block.
Gate: typecheck clean; 3827 tests; hashes; golden 61 of 61 exact; 265 smoke; audio 34/36 twice, only `tempo.audio`
(delay and pingPong behind the adapter, no math node; an edit one block late, 119040 against 118912): BACKLOG V7.
Commit `1683baa`.

**Step 4** (batch 2: controls, indicators, analysis, ends and routing; the parameter latch). 20 types: control, xyPad,
switch, selector, led, display, bar, follower, level, pitch, output, trackIn, trackOut, returnIn, masterIn, groupIn,
send, trackAudio, and note and midiCC (the two sources step 5 doesn't list). *Ran in parallel* (the owner's call; the
`implement-plans` skill now allows it): the senior in the main checkout (the latch, switch, the ends and routing, note,
midiCC), a junior in a worktree (the controls but switch, the indicators, the analysis nodes), with the split,
`ParamFrame.latched`, `SILENT_BLOCK` and additive-only changes to `registry.ts` and `equivalence.ts` fixed in both briefs;
merged before the gate, each rework done by the part's owner.
The latch: `ParamSpecV2.latch` (`'rise' | 'set'`) and `ParamFrame.latched` as ADR-0005 states them; the rule once, in
`src/core/dsp/latch.ts`, used by the executor and the shim; `setStageParam` counts against the value the node holds,
`runStage` clears after the node's instances ran; `PlanNode.latched` counts a stored value as one set from the default at
creation (v1's compile called `setParam` for every stored parameter, so a switch stored on pulses once); `paramSocketsV2`
gives a latched parameter no socket (the Switch's `on` had none). The `'set'` path is tested with a probe node
(`src/core/instrument/latch.test.ts`); noise, geiger and random use it in step 5.
Declared: `generator` on note and midiCC (the inventory's six sources); `sideEffects` on send, trackAudio, the
indicators, output, trackOut; `blockMode` on switch, control, xyPad, selector; `bindingsOnly` on a control's and a pad
axis's own range and the switch's off and on values (±100000, no real knob range); channels as `adaptV1` gave them
except trackIn. New: `nodes/held-params.ts` (clamp to the range, a non-finite value keeps the last finite one; six nodes),
`nodes/fill-block.ts` (`ConstantBlock`, a block refilled only when the value changes), `SILENT_BLOCK` in `block.ts` (an
unconnected input read once per block). The shim (`v2-as-v1.ts`) gained `controlPorts` (v1's `kind: 'control'` ports,
which v2 can't tell from a modulation input of one channel), fixed stereo ports, latch counting, a zero-frame settle
before a counted set (v1 callers keep v1's order; a test requires every latched type to be neutral to it), and
`setChannel` for trackIn; step 9 deletes all of it with the shim. `yin.ts` has `PitchWork` and `analysePitch` (no
per-analysis allocation, no doubles passed to a call that isn't inlined); `estimatePitch` keeps its signature.
*Owner's calls*: ADR-0005's latch row amended (the `'rise'` baseline is the value held, the last set or a curve's last
frame; a stored value counts as one set from the default at creation); trackIn is a `layout` node whose output follows
`PatchNode.stereo` (ADR-0006 rule 4; `NodeSetup` has no channel index for a lifted copy reading the context), and
`plan.ts` widens an undeclared port only on a native `layout` node (adapted pan, width, monoSum and the reverbs stay at
one channel under a stray `stereo: true`; step 5 checks it again as they port); a latched press takes the pulse length
the Switch held at the end of the previous block (I0's at creation, under a wired pulse socket and for `on` then `pulse`
in one gap); no `blockMode` on follower, level and pitch (ADR-0005 doesn't list analysis nodes; they need every input
sample), the Design line corrected.
*Found in review and fixed*: a switch stored on was timed by its stored pulse (I0: the default); `wide` widened adapted
layout nodes; per-frame `input?.[i] ?? 0` and `fill` with a non-Smi double boxed doubles (2 to 4 KB and 16 to 32 B a
block, as in I0), and pitch passed doubles to a call; send built a spanning view in `process` on its first block and
trackAudio its views after a tap change (now buffers and views from `create`, filled with `set`); trackAudio's element
copy was 2× I0 and re-read the tap per frame under a curve; the shim's settle had no test that failed without it.
*Behavior changes* (the plan's section updated): a curve on a Switch's `on` in trigger mode presses nothing (ADR-0005;
v1 pulsed on each rise), and `pulse` set before `on` in one gap (or stored before it) times the press by the old pulse;
no shipped switch is in trigger mode or stores `pulse` first. *Known divergences, not reached by shipped content*: the
pitch detector reads a non-finite input as 0 (v1's stayed in its window); the follower's state resets on NaN and drops
to 0 below 1e-300 (no output bit changes; the v1 compressor reads it through `toDecibels`); a non-finite parameter keeps
the last finite one.
*Measured*: equivalence against I0, bit for bit (`equivalence-controls.test.ts`, `equivalence-routing.test.ts`): the
nine controls, indicators and analysis nodes in 1480 runs and an overshoot pass, readouts after every block; switch 89
(2 left out: a curve on `on`), send 66, midiCC 33, trackAudio 20, output and trackOut 14, note 7, the three stereo
inputs 7 each, trackIn 7 mono and 7 stereo; mutants caught in both suites. The DSP review: both examples and the demo
at blocks 128, 100 and 7, with float32-exact lanes on every automatable parameter of the step's nodes, presses, mode and
pulse changes, readouts: 0 difference against `d79dc79`. The plans of all 119 shipped graphs unchanged. Native µs per
block (I0): trackAudio 0.053 (0.065), returnIn 0.048 (0.263), follower 0.39 (0.75 before rework), send 0.033 (the bare
v1 node 0.007; in the engine the adapter's stereo copy), control and xyPad +20 ns for the loop; scenes 0.96× in sum.
Allocation: 0 in steady state for the 20 nodes (the delta review's probe), and the executor over the eleven routing
types under presses and an automated Amount 0 to 0.6 B a block.
*Left for later*: the switch's `blockMode` ignores `hop` (I2, with step 3's stateful rules); the automated-parameter
ratio of the `HeldParams` nodes (2 to 30×, a per-frame derive; step 9's 1.2× needs a block-level one); the shim's `cut()`
allocates on each new buffer, so the harness's node rows for stereo-port types read unclean (step 7 needs a native node
runner or stable buffers); `AudioTaps.clear` allocates (step 7); send's per-frame `add` under an Amount curve (I2);
`smoothMs: 0` on selector's `index` and `count`, `bindingsOnly` on the indicators' thresholds (I2); the I3a outline's
"I1 declared `lift`" and trackIn's `channels: 1` are now `mono`/`layout` and a `layout` trackIn; node-docs' trackIn
"in mono" (I6).
Gate: typecheck clean; 3965 tests; hashes; the equivalence, latch, shim and hash suites 261; golden 61 of 61 exact;
link check; 265 smoke; audio 35/36, only `tempo.audio` (pingPong, behind the adapter), which failed alone 3 of 4 runs
here and 2 of 4 at `0e32d9f` under the same load: BACKLOG V7.
Commit `HASH_PLACEHOLDER`.
