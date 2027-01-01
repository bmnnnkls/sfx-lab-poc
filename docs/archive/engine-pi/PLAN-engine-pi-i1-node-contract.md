---
status: done
date: 2026-11-13
shipped_in: architecture/graphs-and-nodes.md
note: "Done 2026-11-08 on feat/engine-pi (last commit fbb08da; landed 2026-11-13; not merged to main, which happens once at the PI's end). Iteration 1 of the engine PI (BACKLOG X1): Node API v2 and the plan executor, sound-neutral. Every node ported, the hashes unchanged, the allocation probe at 0 but for the note events. Numbers in reference/baselines.md and measurements/engine-pi-i1/."
---
# Plan: engine PI, I1, the node contract and the plan executor

The second iteration of the [engine PI](../../active/REPORT-engine-gaps.md#5-the-engine-improvements-pi). It ports every node to
[ADR-0005](../../decisions/adr/0005-node-contract.md)'s contract and replaces the stage loop with a flat plan executor,
without changing the sound, so that today's hashes check the port ([ADR-0002](../../decisions/adr/0002-breaking-engine-changes.md)
rule 5). It also lays the buffer model of [ADR-0006](../../decisions/adr/0006-channels-and-layouts.md) (mono and stereo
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
* The registry test enforces port order, names and meanings ([ADR-0003](../../decisions/adr/0003-signal-conventions.md));
  an architecture test bans `Math.random` in `core/dsp`, `core/instrument` and `core/engine`
  ([ADR-0012](../../decisions/adr/0012-determinism.md)).

Exit criteria (the report's I1 row): `old-projects.test.ts` hashes unchanged; automated renders within 1e-6 of I0's
references (measured with float32-exact curve values: rounding a curve to the `Float32Array` parameter buffer is the
intended change); the allocation probe reports 0 in steady state, except the note events themselves (`NoteEvent`
objects, their identities and the arrays that carry them, pooled in I4; amended in step 7, the owner's call); an
automated parameter's cost against an unautomated one is recorded, not gated (target 1.2×; amended before step 9, the
owner's call: the filter's per-frame redesign and the oscillator's per-frame pitch conversion can only reach it by changing
the sound, so those fixes are I5's and the block-level derives I2's).

Not I1's work: ramps, routes and smoothing (I2); N > 2, layouts and the channel override (I3a); `active`, dormancy,
swaps, per-track event offsets and pooled note events with numeric identities (I4).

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
for its cutoff input and redesigns per frame under a parameter buffer, as I0's frame-at-a-time re-run did (step 5, the
owner's call). Structural parameters: none (no node has a maximum-time or buffer-length parameter; the delay's line is
`MAX_DELAY_SECONDS`, fixed); everything is a value. `tailSeconds(setup, values)`: delay, pingPong, comb, the reverbs,
filter, eq and envelope at their values (decay to −80 dB below the input, capped at 30 s), `Infinity` nowhere yet;
`gapSeconds`: delay and pingPong (their time), which the bounce reads. `latencySamples`: 0 everywhere until I5's
oversampling. `generator`: the six sources, the comb, and lfo, perlin and random (step 5: they make their signal with no
input). `sideEffects`: send, trackAudio, the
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
`VoicePool.allocate` scans instead of sorting a copy; the instrument and voice reuse their context objects; the nodes
and the automation lanes' evaluation stop boxing doubles (steps 3 and 5 left them here). The allocation probe over Low
Light's *Drop* must then read 0 but for the note events themselves: each event is a new `NoteEvent` with an identity
built as a string, through the clip launchers, the note effects and the voice pool, and pooling them is a design change
of `session`, `notefx` and `instrument`, left to I4 (the owner's call in step 7). A probe case with no note events
reads 0.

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
7. **Engine clean-up.** Event records, `MixContext`, the pool's scan, context reuse; the nodes' and the automation
   evaluator's boxed doubles.
   *Check:* the allocation probe reads 0 over every node and over a scene with no note events, and over *Drop* allocates
   only where a note event is made (the remaining sites listed); hashes; the audio specs.
8. **The bar length, and EG16 if cheap.** `beatsPerBar`; the optional `PatchNode.stage` hint in `planStages`.
   *Check:* count-in, metronome, launch and bounce tests; a test that a shared-capable node honours the hint.
9. **Delete the old.** The adapter, `Params`, `stereo.ts`'s single-buffer convention, `setParam`, `setChannel`,
   `PortSpec.control`; `dev/common-changes.md`'s "add a node" rewritten for v2; the harness rerun and
   `reference/baselines.md` updated (per node, per preset, scenes, allocation 0 but for the note events).
   *Check:* every suite, every smoke group, the audio specs; the link check.

## Behavior changes

None audible in shipped content: the hashes and the examples' thresholds are unchanged. Audible only where no shipped
content goes, from decision 8's latch (step 4): a curve on a Switch's `on` in trigger mode presses nothing, where v1
pulsed on each rise; and a press timed by the pulse length the Switch held at the end of the previous block takes
the old length when `pulse` is set before `on` in the same gap between blocks; and, by the same rule (step 5), a lane on
noise's, geiger's or random's `seed` or `voices` reseeds nothing, where v1 reseeded on each change (I2 stops offering
latched parameters for automation). The filter, eq, comb, delay, pingPong and reverbs recover from a non-finite input
(ADR-0005 rule 4), where v1 stayed non-finite for good; no finite output changes. The status gains `nonFinite`. The file format is
unchanged (v15 until I2); `PatchNode.stereo` keeps its meaning until I3a. The bounce's tail decision uses declared
gaps (`gapSeconds`) instead of a node-type scan, which changes no file. `docs/dev/common-changes.md` describes the new way to add a
node.

## Verification

* The exit criteria: hashes (step 2 on); automated renders within 1e-6 (the golden test, exact mode, against I0's
  references); the allocation probe at 0 but for the note events (step 7); the automated-parameter ratio recorded in
  the baselines (the harness, step 9; decision 10).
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
| 3 | `tailSeconds` for delays and reverbs | Computed from the node's settings (decay to −80 dB, capped at 30 s) (amended in step 5, the owner's call: ADR-0005's `tailSeconds(setup, values)` sees the parameter values; a new `gapSeconds(setup, values)`, the longest silence before a node sounds again, decides the bounce's hold, which renders the whole budget when any node declares one, as `hasDelay` did) | `Infinity` (the bounce then always renders `maxTail`) |
| 4 | EG16's stage hint | Do it in step 8 if it costs under half a day; otherwise it stays BACKLOG | Drop it from the PI |
| 5 | Where the I0 code for equivalence comes from | Read through `git show` at the I0 commit, like the sampler's hash | A frozen copy under `tests/fixtures/` |
| 6 | `PortSpec.control` | Goes; a modulation input that must stay mono in a lifted node is declared `channels: 1` on the port | Keep the flag until I3a |
| 7 | The `nonFinite` counter | A number in the status, no UI until the engine PI's UI review | A toast on the first non-finite frame |
| 8 | Per-set actions (a switch's press, a reseed) once nodes leave the adapter (added in step 2, the owner's call on 2026-11-08) | A declared parameter latch counted by the executor between blocks (ADR-0005 `latch`), acting at the block's start as v1 did | A press as an event with a frame offset (BACKLOG X3: wanted later for MIDI, recording and sample accuracy, analysed then); or losing presses shorter than a block |
| 9 | The allocation check against note events (added in step 7, the owner's call on 2026-11-08) | I1's 0 excludes the note events themselves (`NoteEvent` objects, identities, the arrays carrying them); pooled events and numeric identities in I4 with the event offsets (ADR-0005) | Pool them in I1 (a design change of `session`, `notefx` and `instrument`) |
| 10 | The automated-parameter ratio (added before step 9, the owner's call on 2026-11-08; measured at `86f7909`, load 4: gain 1.86×, filter 4.07×, oscillator 1.40×, lfo 1.17×) | Recorded in the baselines, not a gate; sound-neutrality stays the gate. The fixes that change bits move: the oscillator's fast `exp2` (ADR-0005 rule 7) and the filter's sampled redesign under a buffer to I5, block-level derives (`HeldParams`, the math nodes' settings, smooth's `Math.exp`) to I2 | Keep 1.2× for all, with a sound change and the references retaken in I1; or gate only gain and lfo |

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
Commit `db3b149`.

**Step 5** (the sound nodes; tails, gaps and the bounce). The 20 types run natively on Node API v2. *Ran in parallel* (the
owner's call): two seniors, part A in the main checkout (oscillator, noise, geiger, sampler, envelope, lfo, perlin,
random; `SeededRng` in `random.ts`, `tests/harness/equivalence-sources*.ts`), part B in a worktree (filter, comb, delay,
reverb, stereoReverb, pingPong, compressor, eq, gain, pan, width, monoSum; `biquad.ts`, `reverb-tank.ts`,
`delay-timing.ts`, `nodes/tail.ts`, `nodes/guard.ts`, `engine/tail.ts`, `bounce.ts`, `tests/harness/equivalence-effects*.ts`,
`bounce-tails.test.ts`), additive-only changes to `registry.ts`, `v2-as-v1.ts` and the inventory lists of
`equivalence-math.test.ts` and `equivalence-routing.test.ts`; merged before the gate; part B's later rework ran in the
main checkout.
Declared: channels as `adaptV1` gave them (part A `mono`; filter, comb, delay, compressor, eq, gain `lift`; reverb
`mono`; stereoReverb, pingPong, pan, width, monoSum `layout`, every port declared, so a stray `stereo` widens nothing;
the plans of the 75 graphs of both examples, the demo and the Starters unchanged, the generated ids normalised; step 4's
119 likely counted the Factory's copies); `generator` on oscillator, noise, geiger, sampler, the comb, and lfo, perlin
and random (review: ADR-0005's definition; the Design line corrected); `blockMode` on envelope, lfo, perlin, random;
`latch: 'set'` on `seed` and `voices` of noise, geiger and random (v1 reseeded there in `setParam`; perlin reads its seed
per block and has none; neither had a socket); `smoothMs: 0` on the enums; `bindingsOnly` on random's min, max and step
(step 4's precedent); no `structural` parameter anywhere (none exists; no parameter added); `latencySamples` 0.
The shim gained `monoPorts`, `stereoBuffers`, `monoBufferIsLeft` (inert when off, tested) and drops `gapSeconds` from the
v1 view.
*Owner's calls*: ADR-0005 amended, `tailSeconds(setup, values)` sees the parameter values (a node declares its tail at
them: delay 3.48 s, pingPong 4.59 s, comb 5.51 s, reverb 2.87 s, filter 0.004 s, eq 0.02 s at defaults; envelope from its
release; −80 dB below the input, the reverb's tank gain counted; capped at 30 s), and a new `gapSeconds(setup, values)`,
the longest silence before a node sounds again (delay and pingPong: their time, a synced one at `SLOWEST_TEMPO` 40 BPM;
never 0); the bounce renders its whole tail budget when any node of the project's graphs declares a gap, else it ends
after its quiet window, which is `hasDelay`'s decision through declarations (decision 3 amended). The filter and eq
redesign per frame under a parameter buffer, as I0's re-run did (the 16-frame cadence stays for the cutoff input; the
Design line corrected). A lane on a latched `seed` or `voices` reseeds nothing (ADR-0005; recorded in Behavior changes
beside the Switch; I2's outline: latched parameters stop being offered for automation).
*Found in review and fixed*: a bounce hold from worst-case tails (16 to 30 s on any filter or reverb), then from the
longest single tail, cut a second echo of delays in series (186479 frames against 282479): replaced by the gap rule
above; ADR-0005 rule 4: the filter, eq, comb, delay, pingPong and reverbs stayed non-finite for good after one NaN (as in
I0), now cleared when their state isn't finite, which changes no finite bit (the harness compares every frame where I0
is finite, and skips and counts the rest); the lfo boxed its 32-bit sample-and-hold state each frame (2 KB a block
unwired, 2867 B in *Drop*), now in typed arrays; the compressor's per-frame `smoothingCoefficient` call (6 KB a block when
not inlined) written out; imported constants read in a loop and doubles passed to calls V8 doesn't inline box in native
ESM (the compressor's `FLOOR_DB`, the biquad design, now into `Float64Array`s); 44.1 kHz runs added; the comb declares no
gap (a resonator, never held before).
*Measured*: against I0 bit for bit, curve runs included: part A 1621 runs, part B 7336; mutants caught in both suites;
the bounce of every shipped project and of series, short, long, automated and socket-driven delays identical to
`75af8c8`. The DSP review: both examples and the demo at blocks 128, 100 and 7 with float32-exact lanes on every
non-latched parameter of the 20 types, seeds set and set back: 0 difference against `75af8c8`. Allocation: 0 in steady
state for 19 types, plain and under curves (at most 1.7 B a block); the sampler 12128 B a block (I0 12288), from `monoAt`'s
`?? 0` in `src/core/sample/channels.ts`; *Drop* 268 498 B a block (step 2: 563 402), the rest mostly step 3's math nodes.
CPU (two interleaved pairs against `75af8c8`, load 4 to 5 of 12 cores, the lower median): scenes 0.80× in sum, none
slower; per node 0.33× (noise) to 0.98× (filter), except lfo 1.39× (1.82 → 2.52 µs, the typed-array state); the rows
of ported types measure through the shim until step 9.
*Left for later*: the sampler's allocation (a non-boxing reader in `channels.ts`, step 7); the lfo's +39% (step 9's
10% rule); ADR-0005 rule 7's fast `exp2` (oscillator, comb, filter CV: I5 or step 9); the denormal flush (changes bits);
the lfo's random shape uses its own LCG without a voice salt (ADR-0012 rule 2; changes the sound, I3); `ctx.hop` for
envelope, lfo, perlin (I2); the filter's and eq's per-frame redesign under a buffer against step 9's 1.2× (a sampled
cadence is a sound change); reverbs and delays as `lift` with `spread`, the compressor as a linked `layout` node (I3a);
a declared tail for a synced delay at the real tempo, and runtime parameters under ramps (I4); the filter's tail with
a cutoff signal past ±1; about 10 to 15 B per parameter change in the probe, unattributed (step 7); ADR-0005's
"`Infinity` for feedback loops" while every declaration caps at 30 s (decision 3).
Gate: typecheck clean; 4174 tests; hashes; golden 61 of 61 exact; link check; 265 smoke; audio 34/36, only
`tempo.audio` (delay and pingPong, a dropped 128-frame capture chunk), which failed 4 of 8 runs here and 6 of 8 at
`75af8c8` under the same load: BACKLOG V7.
Commit `7389096`.

**Step 6** (sanitizing and the status counter). `src/core/instrument/sanitize.ts`: `sanitizeFrames(buffer, frames)`, a
plain loop that writes 0 over a frame where `x - x !== 0` (NaN, ±Infinity) and returns the count, so no finite bit,
−0 or denormal is touched; `NonFiniteCount { frames }`, one object the engine owns and passes, as a required last
constructor argument, to `Instrument`, `FxGraph`, `TrackRuntime`, `StereoBus` (returns and groups) and
`AudioTrackRuntime`, and again at every rebuild (`setPatch`, `setVoices`, `setFx`, `master/setFx`), so the total
survives rebuilds and a removed track. `Instrument.render` sanitizes the plan's `voice-sum` and `shared-input` points
after the voices are summed and before the shared stage runs; `FxGraph.process` sanitizes its `track-output` point
(each channel) after the sinks are summed. Every track kind and the master end in an `FxGraph` (an instrument track
without FX has the pass-through graph), so that one point covers each track's output. `EngineStatus.nonFinite`: the
running total since the engine was created, not reset by reading, in samples (one per channel, at every boundary
that catches it); no UI (decision 7).
*The check's wording*: no shipped node divides to a non-finite value (`divide` returns 0 for b = 0, and the math nodes
zero a non-finite result), so `non-finite.test.ts` makes one by overflow: 1e5 through three `multiply`s to 1e30, into
a Gain's CV, 1e60, which a float32 buffer holds as Infinity. Its 14 tests count exactly: in a voice (511 in the first
block, the gate rising one frame in, then 512 a block), at a shared stage's input (behind a delay at mix 0), at the
output of an instrument track without FX, of an FX graph, of a return, a group, an audio track and the master
(2 × 512 a block), through `track/setPatch`, `track/setVoices`, `track/setFx`, a bus's and the master's `setFx`, and
`track/remove`; a finite patch counts 0. They were checked to fail with `sanitizeFrames` disabled.
`param-feed.test.ts`'s "ignores a value that is not a number" asserted a NaN reaching the `FxGraph`'s output; it now
asserts 0 there (this step's change), its gain check unchanged. Eight `EngineStatus` fixtures gained `nonFinite: 0`.
*Found in review and fixed*: the counter parameters defaulted to a private count, so a site that forgot it would have
counted into nothing (now required; every test creates its own); the rebuild paths and bus and audio tracks had no
test; `FxGraph` hard-coded its two channels instead of reading `plan.sanitize`; the status doc said frames.
*Measured*: the DSP review rendered the 18 scenes of the demo, Low Light and Glass Rain at blocks 128, 100 and 7
against `68be5c0`: 54 of 54 bit for bit, `nonFinite` 0 in all. Allocation: no row of the engine probe moved by more
than 300 B a block (step 5's noise; *Drop* 257 821 B a block). Scene CPU under load 8 to 17: the large scenes +2 to 3%
on average, within the runs' spread; the small demo and Starters scenes +10 to 25% (+1 to 3 µs on 11 to 30 µs blocks),
unconfirmed under that load: step 9's harness rerun checks it.
*Left for the owner* (ADR-0003 names three boundaries, and the plan's points are those): a non-finite value made in the
shared stage's sinks reaches the track's own FX graph and another track's pre-effects tap (`trackAudio`, tap 0)
unsanitized, and a Send in an FX graph passes one into the return's input board; each is zeroed and counted only at
the receiving graph's output, after it may have poisoned state there until the nodes' own guards clear it (ADR-0005
rule 4). Closing it means a fourth point (the instrument's mix) and the send boards, an ADR-0003 addition. A finite
value that overflows after the last boundary (a fader gain over 1 on a sample near 3.4e38) isn't caught live.
*Nits recorded*: "frames" still names the counter (`NonFiniteCount.frames`) and a few constructor docs; no test of one
voice signal counted at two boundaries, nor of `setFx` on an audio track (the code passes the count); `FxGraph`
sanitizes both channels even when the graph is mono; `cpu-automation.ts` imports from `instrument` on two lines.
Gate: typecheck clean; 4192 tests; hashes; golden 62 of 62; 265 smoke; audio 34/36 in round 1, only `tempo.audio`
(passing alone 2 of 4 under the reviewers' load: BACKLOG V7), 36/36 after the rework.
Commit `6d80e28`.

**Step 7** (engine clean-up; the nodes' and the automation evaluator's boxed doubles). *Ran in parallel* (two seniors,
not the junior the assignment table names, since the check is "0 allocations, bit for bit"): part A in the main
checkout (engine, `notefx`, `session`, `automation`, `control`, `transport`), part B in a worktree (`src/core/dsp`,
`sample/channels.ts`, the shim); merged before the gate; each rework by the part's owner.
*Owner's calls* (2026-11-08): the check's 0 excludes the note events themselves (decision 9; the exit criterion, the
Design paragraph and the step's check amended; pooled `NoteEvent`s with numeric identities added to I4's outline and
the report's I4 row; ADR-0005's pooled-records line says what I1 pools); the lane evaluator's boxing fixed here; ADR-0005
rule 1 says the probe checks the steady state (a rarely run path can run unoptimised and box). The step's text first
named only the engine; the nodes came from steps 3 and 5's ledger.
Part A: `ScheduledEvents` (`engine/scheduled-events.ts`), 256 preallocated records `{beat, frame, order, target,
event}`, doubled on overflow, sorted by a stable insertion sort (frame, or frame then rank) that falls back to
`Array.prototype.sort` with the same comparators above 512 records (allocating only there); `PlayableTrack.schedule(range,
board, into)` writes into it and the engine calls `runEvent`, so `ScheduledAction` and its closures are gone; ranges and
beats passed as reused records (`ScheduleRange`, `BeatSpan`, `GraphSpan`), `Transport.eventsInto`; one `MixContext` and
timing; `NoteTaps` (pass stamps; `TapBoard` is an interface); `NoteGraph` slots resolved on rewiring, `quietWhenEmpty` on
the stateless mappers and `RangeSplit`, arpeggiator and echo `processIn`; `VoicePool` scans (`sameNote` for `noteKey`'s
JSON comparison); `EngineAutomation` slot lists, lane tables (`automation/evaluate.ts` `laneTable`, `tableValueAt`,
`tablePositionAt`; `fromSliderAt`, `controlFromNormalizedAt` over a `Float64Array`), `AutomationWrite` a `Float64Array`;
`Params` with typed storage and `setAt` (the v1 note processors, until step 9); `SendKnobs`, `AudioBoard.addAmount`,
`setSendLevel`, `automationSends` flushed before each read (`flushSends`); `AudioTaps.clear` and `AudioBoard.clear` over a
flat list; `ChannelStrip.volume` initialised (it held a boxed number). Part B: the math rules' `run(from, to)` over
`Float64Array` lanes in place of a per-sample `fn(a, b, c)`, their kept state and settings in typed arrays; `level` with
the follower's arithmetic and a module-local floor; `monoAt`/`channelAt` read inside a bounds and whole-number check;
`SeededRng.nextInto` (geiger, random), lfo's draw written out; filter, comb, oscillator, `HeldParams`, returnIn written
out where the scenes showed boxing; the shim's `cut()` cached per buffer (`WeakMap`), so the stereo-port node rows read
clean. New probe case `alloc/scene/no-notes` (Low Light's *Drop*, clips emptied but launched, lanes on volume, pan, a
send, an insert parameter and a note-graph parameter at sample cadence, a live note held on every track without a
clocked effect; measured after the node cases so earlier rows stay comparable); `sampleSites` renders a settling window
before sampling (the first window after the debugger toggle is tier-up work: it had shown 1266 B a block in *no-notes*).
New tests: `scheduled-events.test.ts` (against a stable `Array.sort`, 300 seeds up to 2512 records), `voice-pool.test.ts`
(against the old sorting pool, 200 seeds), `lane-table.test.ts` (`Object.is` against the old evaluators), `random.test.ts`,
`channels.test.ts`' oracle over 21 kinds of index, a sampler hash with fractional loops taken at `e523abf`.
`docs/dev/gotchas.md` gained two Measuring entries (what boxes doubles; other per-block garbage).
*Found in review and fixed*: `valueAt` read `undefined` at a fractional index, so a sampler looping from a fractional
`SampleLoop.from` (`sample/setLoop` stores it as given) wrote NaN where `e523abf` wrote a value (the DSP review's fuzz);
the site report sampled a tier-up window; the insertion sort's quadratic worst case (5000 events 8.9 ms).
*Measured*: allocation (bytes a block, `e523abf` → now, no collection in any window): *Drop* 257 823 → 1161 (trials 1007
to 1416, by the note events in each window), *steal* 214 748 → 79, *automation* 86 356 → 36, *no-notes* 0, every one of
the 78 node rows 0 (30 allocated). Every remaining site runs only at a note event: the clip launcher's events and
identities (*Drop* about 430), `qualify` and `childIdentity` (210), the mappers (200), the arpeggiator's steps (120),
`onRenderClock` (70), one record fill per scheduled event, and node work at a voice start (`gain`, `filter`, a few B).
Sound: hashes; golden 61 of 61 exact; equivalence 408; the engineer's event log over 131 configurations (every scene at
blocks 128, 100, 7 and 97 BPM, lanes of every kind, arrangement with a loop brace, live notes) identical to `e523abf`; the
DSP review's 240 project renders (plain, float32-exact lanes on every target, arrangement, tempo changes), 27 live command
streams (steals, panic, mute) and 454 400 node blocks over the 71 ported types, all bit for bit. CPU (two interleaved
pairs, load 7 to 10): scenes 0.81× (*Drop* 0.229 → 0.194 ms), nodes 0.66× in geometric mean, none over 10% slower
(`constant` 1.08×).
*Left for later*: pooled note events and numeric identities (I4); a no-notes case for arrangement mode (timeline lanes,
`ArrangementAudio`'s set iterator, `prepare`'s array), audio tracks and clips, group buses with an automated send, master
lanes, a clocked arpeggiator holding notes, the live-note merge (`[...clipEvents, ...live].sort`), expression lanes,
metronome and count-in, a note helper graph with nodes (`setStageParam` with a double per frame), `trackAudio` taps and the
sample preview (step 9); `arrangement-player.ts`' `regionNoteEvents` walks every pass to the span's end per block (as
before); `Automation.set` copies 128 values per segment where `frames` would do. *Known divergences, not reached by shipped
content*: a NaN event frame sorts differently above and below 512 records (the old engine's comparator had the same
trouble); a lane without metadata now throws before its value is evaluated (every lane gets metadata in `configure`);
`NoteGraph` resolves inputs by node and port. Nits recorded: the equivalence fixtures play no sample (`SAMPLES` empty), so
the sampler's reader is covered only by its own tests; `TapBoard`'s name in `architecture/graphs-and-nodes.md` (I6).
Gate: typecheck clean; 4207 tests; hashes; golden 61 of 61 exact; link check; 265 smoke; audio 34/36 twice, only
`tempo.audio` (a missing 128-frame capture chunk), which failed 3 of 8 runs alone here and 3 of 8 at `e523abf` under the
same load: BACKLOG V7.
Commit `0c5e957`.

**Step 9** (delete the old; the remaining allocation cases; the harness rerun). *Ran in parallel*: part 1, the junior (the
table's assignment) in the main checkout, deleting and renaming; part 2, a senior in a worktree, the no-notes cases step
7 left; merged before the gate; the planar boundary and the expression fixes then went to the senior (engine), the test
rework and the harness rerun to the junior.
*Owner's calls* (2026-11-08): the automated-parameter ratio is recorded, not gated (decision 10; the exit criterion,
Verification and the report amended; the oscillator's fast `exp2` and the filter's and EQ's sampled redesign added to I5's
outline, block-level derives to I2's); no field added to `VoiceState` for the Note node's reads (a copy beside the
fields is a twin, ADR-0014, and I3b redesigns the type: added to its outline), so a remainder stays.
Deleted: `instrument/v1-adapter.ts`, `dsp/v2-as-v1.ts`, `instrument/definitions.ts`, `dsp/params.ts`, the v1 types and
`NoteState`, `stereoPorts`, `PortSpec.control`, and the single-buffer stereo convention (`RIGHT`, `STEREO_FRAMES`,
`isStereoBuffer`, `BufferPool.planar`); the `V2` names renamed. New: `dsp/probe.ts` (`probeOf`, one v2 node on plain
arrays with the executor's latch counting and the settle, for `patch/resolve.ts` and the node tests); `Channels` (planar
`readonly Float32Array[]`) across `ProcessContext.input`, `SignalTaps.read`, `SendSink.add`, `FxGraph.process`, the boards,
taps, strips, buses, master and audio tracks, and trackIn, returnIn, send and trackAudio, every list made with its buffers;
`patch/node-shape.ts`'s `WireKind`, `ShapePort` and `CONTROL_PORTS` (the 13 types the patcher draws as control ports,
checked against step 1's `kind: 'control'` ports; I2 may derive it from `carries`); `notefx/param-store.ts` (`Params` moved
to the note processors, which are outside ADR-0005); `tests/harness/v1-adapter.ts`, the test-only I0 reference, with its
own check restored (`v1-adapter.test.ts`, 15 cases against I0's compile and stage loop, mutation-checked);
`curve-edges.test.ts` (NaN at a curve's end, curves shorter than a block); `dev/common-changes.md`'s "Add a DSP node" for
v2; the architecture docs and ADR Contexts no longer name deleted APIs. Probe scenes after the nodes: *arrangement*
(timeline lanes, audio and MIDI regions, a group bus, a return, master lanes, a note helper graph, Track audio, the
metronome, the preview, expression; 60 000 warm-up blocks so the region-boundary path is optimised), *session-audio*,
*count-in*, *arp*; engine fixes for each (arrangement player and automation on typed arrays and records, audio-clip
playback in place, the launcher's and arrangement's event records, metronome records, the preview's reader, expression
through `Float64Array`s, the master fader's curve read).
*Found in review and fixed*: two architecture docs and ADR-0007 named `NoteState` and `create(sampleRate, voiceSalt)`;
the adapter's own check had gone with the shim's tests; `executor.test.ts`'s lifted-ports check compared the plan with
itself (now fixed widths from I0's rule); the probe's neutrality test modelled the old shim's settle; `CONTROL_PORTS`
missing from "Add a DSP node".
*Measured* (the harness, two baseline runs at load 1.8 to 3.5, [engine-pi-i1](../../measurements/engine-pi-i1/README.md),
[baselines](../../reference/baselines.md)): scenes 0.58 to 0.85 of I0 (sum 3.73 → 2.34 ms; *Build* 0.215 ms); presets none
slower, geometric mean 0.61 (the flagship 27.2 → 13.9 µs a voice); nodes 0.51; four node rows more than 10% slower than
I0, noted: `send` 3.0× (the fixture changed: the v2 node copies its channels for the board, as the adapter did in the
engine; no scene slower), `xyPad` and `control` 1.5× (the `HeldParams` loop, 20 to 50 ns), `lfo` 1.32× (typed-array state,
0 bytes); `schmitt`, `smooth` and `quantize` jump between two values from run to run (flagged by `compare-runs.ts`,
recorded). Automated-parameter ratios (decision 10): gain 1.91, filter 3.85 to 4.09, oscillator 1.40, lfo 1.19 (step 2:
5.8, 10.3, 5.6, 5.3). Allocation, bytes a block, no collection: every one of the 78 node rows 0; *Drop* 1161, *steal* 79,
*automation* 36, *arp* 141, all at note events; *no-notes* and *count-in* 0; *arrangement* 95.7 and *session-audio* 32.0,
the Note node remainder (about 32 B a held voice while the wheel or pressure holds a fraction, read from voice objects of
several shapes; 0 measured alone; I3b). Sound: hashes; golden 61 of 61 exact; equivalence and harness suites 526; the
engineer's event log over 185 configurations identical to `86f7909`; the DSP review's 222 project renders with samples,
audio tracks, group buses, Track audio taps and fractional expression, 36 command streams and 28 unsaturated audio-clip
renders, all bit for bit, with a planted 0.1% change caught in every focused render; the patcher's shapes and connection
rules identical for all 71 types.
*Left for later*: the Note node remainder (I3b); the region-boundary path, about 200 B a boundary while unoptimised
(ADR-0005 rule 1's steady state); `ScheduledEvents` holds the arrangement's reused records until the next collect (one
schedule per block today); clip settings cached by object identity (clips are immutable today); the Send copies both
128-frame channels every block; `FxGraph` clears 128 frames, not `frames`; the record list's first growth shows 0.2 B in
*arrangement*; 135 of the DSP review's 222 renders peak at the master's soft clip (its unsaturated run covers the same
code).
Gate: typecheck clean; 4211 tests; hashes; golden 61 of 61 exact; link check; 265 smoke (and pulse after the last
rework); audio 34/36 in round 1, only `tempo.audio` (2 of 8 failing alone; 3 of 8 at `e523abf`: BACKLOG V7), 36/36 at
the end.
Commit `fbb08da`.
