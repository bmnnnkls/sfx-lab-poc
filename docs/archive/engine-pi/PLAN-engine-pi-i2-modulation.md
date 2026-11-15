---
status: done
date: 2026-11-15
shipped_in: architecture/control-nodes-and-panels.md
note: "Done 2026-11-15 on feat/engine-pi (last commit cb2ac67; landed 2026-11-15; not merged to main, which happens once at the PI's end). Iteration 2 of the engine PI (BACKLOG X1): the modulation model's engine half. Bindings and routes, block ramps, audio-rate parameters, smoothing, block mode, the newest voice, telemetry, the patcher's first route affordance, format v16 with older files refused. 12 renders changed (three listened to, nine under −94 dBFS) and the references retaken. Numbers in reference/baselines.md and measurements/engine-pi-i2/."
---
# Plan: engine PI, I2, the modulation model (engine half)

Builds [ADR-0004](../../decisions/adr/0004-modulation-model.md) on I1's executor: bindings and additive routes, block
ramps, audio-rate parameters, smoothing, block mode ([ADR-0005](../../decisions/adr/0005-node-contract.md)),
effective-value telemetry, and the first file-shape change of the PI, so the branch writes v16 from here
([ADR-0002](../../decisions/adr/0002-breaking-engine-changes.md)). The UI is not specified: this plan carries a coarse
proposal, to be refined in the UI review after the engine work.

## Goal

When I2 is done:

* A numeric parameter's value is `snap(denorm(clamp01(norm(base) + Σ depth × shape(source))))`. The engine evaluates
  it once per block from the last frame of each source and ramps linearly from the previous block's value, or per
  frame for `rate: 'audio'` parameters. Enums and booleans never ramp.
* A wire into a socket is a binding (the default) or a route (`role`, `depth`, `polarity` on `PatchConnection`), saved
  as v16 and kept by every path that copies a wire. `bindingsOnly` parameters refuse routes. A parameter that has only
  routes keeps its knob, its automation and its place in Randomize.
* A value set from outside the graph (a command, an override, a lane handing a value back) is ramped over the
  parameter's `smoothMs`; signals, curves and expression are not.
* A voice source reaching a shared node's parameter reads the newest sounding voice.
* Modulators, controls and the math on them render one frame per block where only block-rate readers consume them,
  decided by the plan, and the result is the same within 1e-6 as with block mode off.
* A node under a varying block-rate parameter costs close to what it costs under a constant (ADR-0005 rule 3); the
  ratios are in the baselines.
* The engine reports the effective values of the watched owner's modulated parameters at status rate.
* The branch reads and writes v16 only. `old-projects.test.ts` and the tests that compare with I0's code are gone;
  the golden references are retaken after a listening check
  ([ADR-0012](../../decisions/adr/0012-determinism.md) rule 8).

Exit criteria (the report's I2 row): socket-wired projects sound the same except for the ramp (the golden check in
settled and stochastic mode against I0's references, every failing render explained and listened to before the
retake); the route tests (order independence, clamp, polarity by meaning, rounding, newest voice across voice →
shared); O1's zipper test (energy at multiples of 375 Hz below −80 dBFS on a slow cutoff sweep, and the same on a
block-rate parameter; on the cutoff, the multiples of 3000 Hz are the filter's 16-frame redesign, decision 5, and are
measured against a filter fed the same sweep directly instead, until I5, BACKLOG X8: the owner, 2026-11-14); every shipped graph within 1e-6 with block mode on and off; the allocation probe as I1 left it
(every node row 0, *no-notes* 0) with a routed scene and a stream of sets added.

Not I2's work: `pitch` as a parameter and the CV inputs' removal, per-voice expression (I3b); what an inactive source
reads (ADR-0008, I4); whole blocks with event offsets (I4), so a "block" here is the stretch the engine renders in one
call, 128 frames or fewer; the SVF, the general fast-math kit (I5); the route list, rings on knobs, the migration of
the content to routes (I6); depth handles on wires, `via` and curves on a route, a route's depth as a preset or
automation target (after the PI).

## Inventory

**The parameter path I1 left** (`src/core/instrument/`). `plan.ts`: `compileStage` turns every wire into a `param:`
socket into a `PlanFeed` (`param`, `sources`, `scratch`), gives each unwired, non-structural parameter an automation
buffer in the graph region (`PlanNode.automation`), and records `varyingFrom`. `executor.ts`: `runFeed` (the sum of
the sources' **first** frame as a constant, or the per-frame sum when a source's flag says it varies), the `flags`
array and `varyingFrom`, `holdLastFrames`, `setStageParam` (ignores a parameter a wire drives: `RunningNode.driven`;
counts latches; then `values[p] = value`, a step at the next block), `Automation.set`/`clear` (a curve copied once
into the parameter's float32 buffer, shared by every voice). `stages.ts`: `planStages` lists every voice → shared
output as a boundary, summed in `Instrument.render`. Nothing reads `ParamSpec.rate`, `smoothMs` or `bindingsOnly`
but tests; no node declares `rate: 'audio'`; `ctx.hop` is always 1. Voices are not reset when they start.

**What a wire is today.** `PatchConnection` is `{ id, from, to }` (`src/core/patch/types.ts`). These rebuild a wire
field by field and would drop new fields: `connect()` (`patch/edit.ts`; the funnel for `sanitize-patch.ts`, the
patcher and `control-for.ts`), `flatten.ts`'s inner wires of a module definition, `pasteNodes`
(`project/node-copy.ts`), `copyAsset` (`library/assets.ts`), `patchOf` (`examples/builder.ts`). These reduce a wire to
`[from.node, from.port, to.node, to.port]`: `structureOf` and `behaviourOf` (`sync/diff-project.ts`),
`assetSignature` (`preset/assets.ts`, also `link.ts`'s `linkShape`), `graphShape` (`library/clips.ts`),
`canonicalPortableSignature` (`persistence/signature-migration.ts`, which requires tuples of four), and
`validate-library.ts` compares a revision with its sanitized rebuild, so it rejects what the sanitizer drops.
`canConnect` calls a second wire between the same two ports a duplicate. These ask "is the parameter driven" as "has
its socket any wire": `control/resolve.ts` (`automatable`), `patch/randomize.ts`, `patch/resolve.ts`
(`resolveParams` sums every wire), `control-for.ts`, `ui/patcher/visible-shape.ts` (`drivenParams`), the executor's
`driven`. The DSL's wire is `node.port>node.port` (`parseWire`, one regex); `patch/note-graph-builder.ts` has its own
parser for note graphs.

**The content.** 145 wires into sockets in `src/core/examples/`: 134 from control nodes (126 knobs, 7 pad axes, a
switch), 11 from signals (`multiply` of a Perlin and a knob into three `pan` parameters, `mapRange` into two cutoffs,
`invert` into two detunes, `random` into a cutoff, `mix` into a delay's feedback, a module's `gain` into two envelope
times). No LFO or envelope feeds a socket: they use the `cutoff`, `pitch` and `cv` inputs, which stay until I3b. The
demo project has none. So ramps change eleven wires' worth of the shipped sound, and smoothing none of a bounce.

**The format.** `CURRENT_VERSION = 15` (`persistence/format.ts`); `migrations.ts` has steps 1 to 14; `parseProject`
(`project-file.ts`) refuses a newer file with a message and migrates every older one; a refused autosave is
quarantined under `sfxlab:corrupt` and reported (`storage/project-storage.ts`, `app/restore-project.ts`), a refused
import reports the parse error. Eighteen fixtures (`persistence/fixtures/`, v1 to v15) are read by about twenty test
files, among them tests that only want a project to work on (`library.test.ts`, `link.test.ts`, `preset.test.ts`,
`library-transfer.test.ts`, `group-owner.test.ts`) and two smoke specs (`project.smoke`, `tempo.smoke`).
`LIBRARY_CATALOG_VERSION` and `LIBRARY_BUNDLE_VERSION` are 2.

**Outputs to rename** (ADR-0003 rule 3; I1 step 1): `midiCC.value`, `geiger.click`, `xyPad.x`, the pitch analyser's
`frequency`. Named in `registry.test.ts`'s exceptions (a row must go when its violation goes), `CONTROL_PORTS`
(`patch/node-shape.ts`), `node-docs.ts`, `control-for.ts` (`port: 'x'`), nine wires of the examples, six tests and
`tests/harness/alloc.ts`.

**Values from outside.** Two paths reach `setStageParam`: `track/setParam` and `master/setParam` from
`diffProject`'s parameter loop (knobs, presets, snapshots, morphs, module knobs baked by `flatten.ts`), and
`automation/overrides` (touch, MIDI mappings, armed recall) through `EngineAutomation.send` and
`Engine.writeAutomation`'s direct branch (`setAutomationParam`), which a lane's restore uses too. Inside a planning
horizon lanes write curves instead. A control node is set like any node: its `value` (`x`, `y`, `index`, `on`)
parameter, clamped and stepped by `controlValue` (`nodes/control-value.ts`, `held-params.ts`). Mixer volume, pan and
send levels are fields of `ChannelStrip`, stepped per render call, per frame under a curve. Note-graph parameters go
to the note processors (`notefx`), outside ADR-0005.

**Expression.** One `TrackExpression` per track, read once per block (decisions 152 and 159): `Voice.express` bends
the frequency, the Note node writes `pressure` and `bend` and the MIDI CC node its CC as constant blocks.

**Automation targets and effective values.** `control/resolve.ts` offers every parameter of every node and decides
`automatable` (not when driven, not a control's settings); latched parameters are offered and do nothing since I1.
`ui/controls/EffectiveValue.tsx` shows an override, a lane's value or the base, all worked out on the main thread; it
never sees the engine's value.

**The status path.** `EngineStatus` (`engine/status.ts`), built by `Engine.status()` with new objects per call,
posted every 1/30 s by the worklet (`audio/worklet/engine-processor.ts`), stored whole in `state/status-store.ts`.
`readouts` (indicator nodes, the newest sounding voice winning) is the closest thing to node telemetry; it reports
every indicator of every track whether shown or not.

**The patcher.** `WireLayer.tsx` (a wire's class from its source port's kind; `.controlWire` is dashed),
`PropertyEditor.tsx` and `ParamRow.tsx` (a driven row is disabled, "Driven by X", *Unwire*), `property-rows.ts`,
`ParamControl.tsx`, `GraphEditor.tsx` (`connect` on a drop), `wire-drop.ts`, `node-shape.ts` (`CONTROL_PORTS`, 13
types), the knobs in `ui/controls/`.

**Checks that pin the old sound.** `engine/old-projects.test.ts` (sha256 of Low Light's and Glass Rain's busiest
scene, of a stereo-file project, and twin channels against mono); `tests/harness/equivalence*.ts` and their five
suites (every node against I0's code through `git archive`, bit for bit, and its patcher shape against I0's, port
ids included); `tests/harness/v1-adapter*.ts`; `tests/harness/bounce-tails.test.ts` (today's projects through the
bounce of `75af8c8`); `sampler.node.test.ts`'s two hashes (the node alone, constants). The golden test
(`tests/golden/content.golden.test.ts`, `npm run golden`) checks 61 renders, 33 of them stochastic (a 6 dB guard), in
settled or stochastic mode against committed fingerprints, and in exact mode as well wherever I0's WAVs are present;
its manifest is `docs/measurements/engine-pi-i0/references.json` (decisions 200 to 202; BACKLOG T5).

**From I1's ledger, addressed here.** The four renames; latched parameters offered for automation; a control
output's meaning from its range; `ctx.hop` in the lfo, envelope, perlin, random, the controls, the switch and the
math rules; `smoothMs: 0` on stepped counts (the counter's `limit`, the divider's `by`, the selector's `index` and
`count`) and `bindingsOnly` on the indicators' thresholds; the derive per frame under a buffer (`HeldParams` 2 to 30×,
the math rules' `block`, smooth's `Math.exp`, the Send's `add` under an Amount curve; filter 3.85 to 4.09×, gain
1.91×, oscillator 1.40×, lfo 1.19× in the baselines); the flagship reference voice measured with routes in place of
its six chains (baselines, ADR-0015's 40 µs); `CONTROL_PORTS` derived from `carries` if it comes out the same.

## Design

### Wires

`PatchConnection` gains `role?: 'route'`, `depth?: number` (−1 to 1) and `polarity?: 'unipolar' | 'bipolar'`. A wire
without `role` is a binding and carries neither other field. One helper in `patch/edit.ts` copies a wire to new ends
with its fields, and every rebuilding site above uses it; `connect` takes the fields in its options. `canConnect`
keeps one wire per pair of ports whatever the role, and refuses a route into anything but a socket, into a
`bindingsOnly` parameter and in a note graph. `sanitize-patch` validates: `role` is `'route'` or absent; a route's
depth is clamped, 0 when missing or not finite; `polarity` only on a route; a route where `canConnect` refuses one is
dropped like a wire to an unknown port, never turned into a binding (adding would become replacing).

**Bound or routed.** One function, `boundParams(patch, nodeId)`, says which parameters have a binding. Everything
that asked "has the socket a wire" asks it: a parameter with only routes is automatable, randomized, shown with its
knob live, and takes `setParam`; `resolveParams` sums bindings only.

**Structure and value.** A route's `role` and `polarity` are structure, its `depth` is a value. In `structureOf`,
`behaviourOf`, `assetSignature`, `graphShape` and `canonicalPortableSignature` a route's tuple gains the two as a
fifth and sixth element and a binding's stays four, so signatures of graphs without routes don't move. A change of
depth alone is a `track/setRouteDepth` (`master/setRouteDepth`) command by wire id, which writes the route table in
place (decision 9).

**The DSL.** `a.out>b.param:cutoff@0.3` is a route of depth 0.3, `@-0.3u` and `@0.3b` override the polarity.

### v16

`format.ts` writes 16. `parseProject` refuses a version below 16: "The file was saved by an older version of SFX Lab
(format v*n*); this version reads v16 only. The demo release is the last build that reads it." An autosave below 16
takes the existing quarantine path. `migrations.ts` and the fixtures go (decision 1): a test of a migration is
deleted; a test that needs a fixture's content gets the fixture saved once at v16 through the old chain before it is
removed, with the renamed outputs. The library catalog and bundle stay at version 2 until I6 (decision 2).
`reference/formats-and-versions.md` records v16.

### Parameter tables and evaluation (`plan.ts`, `executor.ts`)

The plan gives every numeric parameter that anything can move a **table**: the base (the stored value, or the binding
sources), the routes (source buffer, depth, polarity, and the source's meaning for the default: a control instance's
from its stored range, ADR-0003), the scale (`param-scale.ts`'s linear, log or exp with its constants), the snap
(`step`, or an option count), the rate, `smoothMs`, and one parameter buffer: in the graph region for an unwired
parameter (curves and smoothing are the same for every voice, as I1's automation buffer), in the node's own region
for a wired one. `PlanFeed`, `scratch`, `varyingFrom`, the `flags` array and `holdLastFrames` go.

Per block the executor fills the `ParamFrame`:

* **Nothing moves it** (stored, no curve, no ramp running): `values[p]`, no buffer, no work, as in I1.
* **Block rate with bindings or routes.** The target is the formula at the block's last frame: each source's last
  rendered frame; `shape` by the route's polarity against the source's meaning (`pitch` and `value` raw). With no
  routes the target is the binding sum, with no conversion. When the target differs from the value the last block
  ended on, the buffer is the line between them, ending on the target at the last frame; `values[p]` holds the start,
  and after the block the target. A parameter with `options` or a boolean takes the target as its value and never
  ramps; a stepped count (a `step` with `smoothMs: 0`) snaps its target and each frame, on a binding as on a route;
  any other `step` is the knob's resolution and is not snapped (amended in step 4, the owner, 2026-11-14).
* **Audio rate** (`rate: 'audio'`), whenever a wire feeds it: every frame is the formula at that frame. One binding
  and no routes is the source's own buffer, uncopied. With routes, `norm(base)` is worked out once when the base is
  the stored value, and per frame through `fast-math`'s `log2` when it is a signal; `denorm` on a log scale goes
  through `exp2`. When every source holds still through the block (bit for bit), the formula is worked out once with
  the block functions and the node gets no buffer, so a knob binding sounds and runs as before (amended in step 5, the
  owner, 2026-11-14).
* **A curve** is the base, frame by frame, as in I1. Routes on top are read at the parameter's rate, and at block
  rate their sum in normalized space ramps across the block (decision 7).
* **No ramp from before.** A voice's first block after it starts, and a graph's first block, ramp from the formula at
  each source's first frame to the target: a note never glides in from where the last one left a parameter, and a
  bound envelope starts where it starts (amended in step 4, the owner, 2026-11-14).

Block rate uses `param-scale.ts`'s own arithmetic, so a knob and the engine agree bit for bit; audio rate uses
`src/core/dsp/fast-math.ts` (`exp2`, `log2`; ADR-0005 rule 7's file, started here with its accuracy tests, extended in
I5). A latched parameter has no table (no socket, never ramped).

### Audio-rate parameters and the nodes that read them

Until I3b's `pitch`: the oscillator's `frequency` and `detune`, the filter's `cutoff`, the gain's `gain` (decision 4).
The gain multiplies per frame. The oscillator converts per frame under a buffer through `exp2`, and the filter and the
EQ sample a parameter buffer every 16 frames, as the `cutoff` input is sampled today, where I1 redesigned every frame
(ADR-0005 rule 3; decision 5, which takes both from I5's outline; both land with the derives, in step 3). Without a
buffer no node changes a bit.

### Smoothing

Every set of a stored value from outside (a command, an override, a lane's restore, inside a planning horizon as at
transport stop) starts a ramp from the value the parameter holds to the new one over `smoothMs` (10 ms by default; 0
for enums, switches, stepped counts, a control whose own `step` is above 0, and latched parameters, which jump as
today), linear on the knob's scale (step 6's review, the owner, 2026-11-14), counted in frames across blocks and written
into the parameter's buffer once per block for every voice. A set during a ramp starts a new one from where it is. A
set under a curve or a binding only stores. Nothing is smoothed when a graph is built. A control node needs nothing of
its own: its `value` is such a parameter, so it writes the ramp into its output and a panel binding is smoothed for
free (ADR-0003, ADR-0004). The mixer's volume, pan and send levels get the same ramp in `ChannelStrip` (decision 10).
A route's depth set by `setRouteDepth` ramps the same way, over the parameter's `smoothMs`, at block rate as at audio
rate, where it would otherwise step at the next block (added in step 5, the owner, 2026-11-14; ADR-0004 "Rates and
smoothing" rule 4).

### Block mode

The plan marks a node for block mode when all of this holds:

1. its definition declares `blockMode`;
2. every consumer of every output reads block rate: a block-rate parameter's binding or route, or an input of a node
   in block mode (a voice node read across into the shared stage is not);
3. no input of its own that carries `gate` or `trigger` is wired (an edge inside a block can't be told from one
   frame).

Such a node renders one frame with `ctx.hop` = the block's frames, written at the block's last index, where readers
take it; its parameters arrive as their values at the block's last frame, without buffers. Where one frame would not be
exact it renders the whole block: in a stage's or a voice's first block, in an instrument's global stage while a voice
starts (a fresh voice reads its global sources at frame 0), and, for a node with no wired input, while one of its parameters moves (step 7). The lfo, the envelope and
perlin advance by their `hop` frames bit for bit as at full rate (a closed form can move a wrap by a frame); random
draws nothing between frames with Roll unwired; the controls, the switch, the selector and the stateless math, logic and conversion rules
need nothing. A rule that keeps state from a signal input (smooth, controlDelay, sampleHold, schmitt, edge, flipFlop,
counter, divider, clock) stops declaring `blockMode`: one frame can't stand for 128 of them, and a chain through one
runs at full rate as today (decision 6). So block mode never changes the sound: a `PlanSettings.blockMode: false`
turns it off for the tests and the harness, and both renders agree within 1e-6.

### Derives under buffers

Ramps make a buffer the common case, so ADR-0005 rule 3 is applied to every node before they arrive (step 3, measured
under automation curves, which take the same path; no reference render holds automation, so the golden check stays
exact through it): a parameter that enters the signal directly is read per frame; a derive that costs (a coefficient, an `exp`, a `sin`, a table) is redone when its value
changed, at most every 16 frames, never only at the block's start. `HeldParams` gains a way to take only the buffers a
node names per frame, the math rules run `block` on that cadence, smooth and the compressor take their coefficients
on it, the Send adds once per block when its Amount is constant. The harness's automation runner grows into a
**modulated-parameter** runner: every node type, each numeric parameter under a curve, and from step 5 the audio-rate
ones under a route; target 1.2× (I1 decision 10), every row above it listed with its reason.

### Newest voice

A boundary is `sum` (a voice output wired to a shared node's input, as today) or `newest` (wired to a shared node's
socket, as a binding or a route); an output that feeds both has both. `Instrument.render` copies the newest sounding
voice's buffer (the largest `startedAt` among the active ones) into a `newest` target; while no voice sounds the
target holds its last frame (decision 8). The instrument's mix and the send boards become
sanitizing points here (decision 11; `plan.sanitize` gains the mix, the engine's boards sanitize what a Send adds).

### Telemetry

`engine/watchParams { owner }` names one owner (a track, a bus or the master; `null` for none). While one is watched
the status carries `effective`: the watched graphs' parameters that have a binding or a route, as one `Float32Array`
in an order the engine sends once per change of the watched set or of a graph (`keys`, with a revision), read from
`values[p]` after the block, for a voice-stage node from the newest sounding voice, `NaN` while none sounds. No
object per parameter per report. `state/status-store.ts` keeps it by key and `EffectiveValue.tsx` shows "Modulated:
x" for a watched parameter; the Graph view watches its owner while it is open.

### Coarse UI proposal

The implementer's, for the review after the engine work: drawing a wire into a socket makes a binding from a control
node or a module input fed by one, and a route at depth 0.5 from anything else (ADR-0004 rule 8); a route is drawn
dashed in `--signal-mod` with a small depth tag at the socket; the property editor's row of a routed parameter keeps
its knob and lists each wire with its role (a toggle), its depth (a field in the parameter's unit on a linear scale,
in octaves on a logarithmic one, else in percent of the travel) and its polarity; a bound row stays as today. The
route list as its own section and rings on knobs come in I6 (the report's first UI slice). Nothing more until the
review.

## Steps

Each step is a commit; the unit suite, the link check and `npm run golden` run before each. Steps 9 and 10 can run
beside steps 5 to 8 once step 4 has landed (different files; `executor.ts` is step 9's only shared one).

1. **v16 and the renames.** `CURRENT_VERSION` 16, the refusal and its message, `migrations.ts` and the fixtures gone
   with their tests ported as the Design says; the four outputs renamed to `out` everywhere the Inventory lists, their
   exceptions out of `registry.test.ts`; `control/resolve.ts` stops offering latched parameters; `bounce-tails.test.ts`
   loses its comparison with `75af8c8` (that engine can't read the renamed ports) and the equivalence suites map the
   four ports (decision 3).
   *Check:* a v15 file, autosave and import are refused with the message; a v16 file round-trips; hashes unchanged;
   golden 61 of 61 exact; every smoke group.
2. **The wire's fields.** The type, the copy helper at every rebuilding site, `connect` and `canConnect`,
   `sanitize-patch`, the signatures, `boundParams` and its users, the DSL's `@`.
   *Check:* a route survives save and load, flattening (inside a module definition and on a module input), copy and
   paste, a library insert and capture, a preset revision's validation and a bundle; the sanitizer's cases; a
   signature of a graph without routes equals its value before the step; a routed parameter is automatable and
   randomized; the engine ignores the fields still (hashes unchanged, golden exact).
3. **Derives under buffers**, before anything makes a buffer the common case. ADR-0005 rule 3 over every node:
   `HeldParams` taking per frame only the buffers a node names, the math rules' `block` on the 16-frame cadence, smooth's
   and the compressor's coefficients, the Send's `add`; the filter's and the EQ's redesign every 16 frames under a
   parameter buffer; `fast-math.ts` with `exp2` for the oscillator's conversion under a buffer (rule 7; decision 5); the
   modulated-parameter runner over every node type, each numeric parameter under a curve, which takes the path a ramp
   will. The equivalence suites lose the curve cases of the nodes this changes.
   *Check:* the runner's table recorded before and after, rows above 1.2× listed with reasons; `exp2` within a
   thousandth of a cent over its range; without a buffer every node bit for bit as before (equivalence); hashes
   unchanged and golden 61 of 61 exact (no reference holds automation); every node row of the allocation probe 0,
   plain and under a curve.
4. **Parameter tables, block-rate evaluation, ramps.** `plan.ts` and `executor.ts` as the Design says, bindings and
   routes; `track/setRouteDepth`; `smoothMs: 0` and `bindingsOnly` where I1's ledger left them. `old-projects.test.ts`
   loses the two example hashes (the first sound change); the golden test gains a switch that leaves exact mode out,
   used from here to step 11.
   *Check:* the route tests (order independence; the clamp, a bipolar route on a knob at its top losing half its
   swing; polarity by each meaning and by override; `pitch` and `value` raw; snap per frame; an enum taking the last
   frame, never ramping; `bindingsOnly` refusing); a ramp ends on its target and the next starts there, at blocks of
   128, 100 and 7; a voice's first block ramps from its sources' first frame, not from before; a depth set by command equals a rebuild with it; the zipper
   test on a block-rate parameter; golden settled and stochastic against I0, the renders that left exact mode listed
   (the eleven wires' scenes expected); allocation 0 over a routed scene; **the scene harness against I1's baseline**
   (two runs in a quiet window, decision 192): no scene more than 10% slower, or the node responsible goes back
   through step 3's rule before the step is committed.
5. **Audio-rate parameters.** `rate: 'audio'` on the four; per-frame evaluation; `log2` in `fast-math.ts` and the
   scales through it; the runner gains the audio-rate parameters under a route.
   *Check:* `log2` within a thousandth of a cent over its range; O1's zipper test on a cutoff route (the 3000 Hz
   multiples against a directly fed filter, as O1 says); a route on `frequency` against a reference sweep; without a
   buffer every node bit for bit as before (equivalence); the runner's ratios for the four recorded.
6. **Smoothing.** The smoother, the two paths in, the control nodes, the strip (decision 10), a route's depth set by
   command (added in step 5, the owner, 2026-11-14).
   *Check:* a gain set 0 to 1 by command is a 10 ms line with no step above its slope; an enum and a latched parameter
   jump; a set during a ramp; a set under a curve and under a binding; a depth set by command on an audio-rate and on a
   block-rate route is a 10 ms ramp of the route's contribution; a control's ramp reaching a bound parameter; a
   preset recall of every parameter of a graph allocates nothing; nothing ramps in a graph's first block; the audio
   specs.
7. **Block mode.** The plan's rule and the buffers' lengths, `ctx.hop` in the executor and the nodes, `blockMode`
   off the stateful rules, `PlanSettings.blockMode`.
   *Check:* per `blockMode` node, frame 0 of a block-mode render equals the last frame of the full one within 1e-6
   over 2000 blocks with parameters moving at block edges, at 128, 100, 7 and mixed lengths; one audio-rate reader
   anywhere, or a wired gate, makes a node full rate (the plan test); every shipped graph within 1e-6 with block mode
   on and off; the per-preset harness with and without it; the runner's table once more, no row worse than after
   step 3.
8. **The newest voice.** `sum` and `newest` boundaries; the two new sanitizing points (decision 11).
   *Check:* an envelope bound to a shared filter's cutoff follows the newest voice over a chord, a steal and a
   release, and holds when the last voice ends; an audio wire across the boundary still sums; a voice output feeding
   both; a non-finite frame from a shared sink and from a Send is zeroed and counted before the next graph reads it,
   no finite bit changed.
9. **Telemetry.** The command, the status field, the store, `EffectiveValue.tsx`.
   *Check:* nothing in the status while nothing is watched; values within a block of the engine's; the newest voice;
   `keys` only on a change; the status path allocates nothing per parameter; `pulse` and `workbench`.
10. **The patcher's minimal affordance.** The gesture's rule, the dashed wire and tag, the wire rows;
    `CONTROL_PORTS` from `carries` if identical.
    *Check:* a smoke spec draws a route from an LFO, sets its depth and polarity, saves and reloads; a wire from a
    knob is a binding; every smoke group.
11. **Goldens, baselines, the old checks out.** Golden settled and stochastic against I0 once more and the list of
    changed renders for the owner's listening check; the references retaken into
    `docs/measurements/engine-pi-i2/` (the test reads that manifest; I0's set stays for I6's listening pass);
    `old-projects.test.ts`, the equivalence suites and `tests/harness/v1-adapter*.ts` deleted; the flagship reference
    voice with routes; the harness rerun and `reference/baselines.md`; `dev/verification.md`, `dev/common-changes.md`
    (declaring `rate`, `smoothMs`, `bindingsOnly`, `blockMode`), the architecture docs' modulation and control
    sections.
    *Check:* every suite, every smoke group, the audio specs, the link check; the plan's Verification.

## Behavior changes

Files are v16; a project file or autosave below 16 is refused. Four outputs are called `out`, so a library entry made
before that loses its wires from them (the catalog stays at version 2 until I6). A parameter fed by a moving signal
ramps across the block instead of stepping, and reads its source at the block's end, not its start: audible on the
eleven signal-fed sockets of the examples. The oscillator's frequency and detune, the filter's cutoff and the gain
follow a moving source frame by frame instead (audio rate, step 5): the random-fed cutoffs of *Ticks* and Glass Rain's
*Garden* and *Storm* change again. An automation lane on a panel knob bound to a block-rate parameter is
followed at block rate too, a hold step becoming a line over the block, where I1 passed it per frame (found in step 4;
no reference render holds automation). Knob turns, preset recall, morphs, MIDI-mapped controls and mixer faders
ramp over 10 ms, and so does a route's depth set by command, and a lane handing its value back when it stops, inside a
bar as at transport stop; a cutoff or a frequency glides on its knob's log scale, and a stepped control still jumps. An
automated or modulated filter or EQ takes new coefficients every 16 frames, not every frame. A
voice signal wired to a shared node's socket reads the newest voice, not the sum, and a released voice is freed once
its audio falls silent, whatever it still feeds a shared parameter (a voice with no audio once those outputs hold
still). Smooth, Sample and hold and the
stateful logic nodes behave as before. A latched parameter is no longer offered for automation. Routes can be drawn:
a wire the patcher draws from anything but a control into a parameter's socket is a route at depth 0.5, where it was
a binding (not into a `bindingsOnly` parameter, in a note graph or in a note module). Nothing shipped uses one until I6.

## Verification

* The exit criteria above.
* The harness after step 11 against I1's baseline: no scene and no preset more than 10% slower without a note in
  "Changes made while implementing"; what block mode saves per preset; the modulated-parameter table; the flagship
  reference voice with routes against ADR-0015's 40 µs.
* The allocation probe: every node row 0, *no-notes* and *count-in* 0, the scenes at I1's figures, a routed scene and
  a stream of sets at 0.
* Every smoke group and the audio specs before the last commit.
* The owner's listening check of the renders that changed, before the retake.
* Not verified: routes in shipped content (I6 rebuilds it); inactive sources (I4); Firefox and Safari for the patcher
  rows; the 33 stochastic renders beyond their 6 dB guard (BACKLOG T5).

## Decisions to sign off

Signed off on 2026-11-13, every row as recommended. Amended the same day (the owner's call): the derives moved ahead
of the ramps (step 3), and the ramp step is gated on the scene harness (step 4). ADR-0004's own choices (a route
starts at 0.5, the gesture's rule, the status as transport) are not repeated.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | When files below 16 are refused and the migration chain goes | In step 1, with the bump (ADR-0002 rules 2 and 3); fixtures a test still needs are saved once at v16 | Write 16 with an identity step and keep the chain until I6, as the report's I6 row says today; twenty test files keep exercising migrations nobody needs, and old fixtures lose wires at the renames |
| 2 | The library catalog's and the bundle's versions | Stay at 2 until I6, one bump; an entry using a renamed output loses that wire meanwhile (ADR-0002 rule 2) | Bump now, and again when I3 changes shapes |
| 3 | The checks that pin I0's sound | `bounce-tails`' comparison goes in step 1; `old-projects`' example hashes in step 4; the equivalence suites stay through I2 for constant parameters (the net under steps 3 and 7), losing curve cases as steps change them, and go in step 11 | Delete them all in step 1; the golden check alone guards the node rewrites |
| 4 | The audio-rate parameters until I3b's `pitch` | The oscillator's `frequency` and `detune`, the filter's `cutoff`, the gain's `gain` (ADR-0004 names `pitch`, which doesn't exist yet; `frequency` is ignored while `freq` is wired, so `detune` is what a played oscillator can be modulated on) | `frequency` only |
| 5 | The filter's and EQ's sampled redesign and the oscillator's fast `exp2` under a buffer (I1 decision 10 sent them to I5) | In step 3, before the ramps: they make buffers the common case here, and I3b turns the `cutoff` input (sampled every 16 frames) into a route, which must not cost four times as much | Leave them to I5 and record the cost |
| 6 | What block mode may do | Never change the sound: only where one frame is exact; the stateful rules stop declaring `blockMode`, and a wired gate or trigger keeps a modulator at full rate | Control-rate semantics for the stateful rules (a Smooth after an LFO costs one frame, but then the sound depends on what else reads the chain) |
| 7 | Routes on an automated parameter | The curve is the base frame by frame; the routes are read at the parameter's rate | Evaluate once at the block's end and ramp (cheaper; automation loses its sample accuracy when a route is added) |
| 8 | What a `newest` boundary reads while no voice sounds | Its last frame, for bindings and routes alike | A route falls to 0, as an inactive source does in ADR-0008 |
| 9 | A change of a route's depth | A `setRouteDepth` command, no rebuild (I6's list and rings need it; a rebuild cuts the voices) | Structural until I6 |
| 10 | The mixer's volume, pan and send levels | Smoothed in step 6 with the same 10 ms ramp (EG4's complaint is the same there) | BACKLOG; ADR-0004 speaks of parameters only |
| 11 | I1 step 6's gap: a non-finite frame from an instrument's shared sinks or a Send reaches another graph's input unsanitized | Two more points (the instrument's mix, the send boards), ADR-0003 extended, in step 8 | BACKLOG; the receiving nodes' guards and its output's point catch it a block later |
| 12 | The golden test after the retake (decision 200: armed by hand "until I2"), and the *settled* mode's two edges (basic-synth's release × 0.8 passes at 0.69 dB against 1 dB; a +1e-3 cent detune fails at 1.3 to 1.9 dB) | Part of the gate for engine paths (`dev/verification.md`) and of CI, from the committed fingerprints; not in `npm test`, which it would lengthen by about 80 s; the two edges accepted as they are. *Amended by the owner, 2026-11-15: not in CI for now (fingerprints from darwin arm64, CI on Linux x64; BACKLOG T12)* | In `npm test` |
| 13 | The patcher in I2 | The minimal affordance of step 10, so a route can be made by hand; the list and rings in I6 | DSL and tests only until I6 |

The rows that add a rule are in the ADRs, edited in place at sign-off: ADR-0004 (rows 4, 7, 8, 9, 10; no ramp into
a voice's first block), ADR-0005 (row 6's rule; `ParamFrame.values` in block mode; rule 3's cadence, row 5), ADR-0003
(row 11); and in the report's I2 and I6 rows and I6's outline (rows 1, 2) and I5's outline (row 5). The rows become
decisions rows when I2 lands.

## Changes made while implementing

**Step 1: v16 and the renames** (junior; one engineer). `CURRENT_VERSION` is 16; `parseProject` refuses a lower
version with the Design's message, which an autosave takes into the quarantine and an import reports (tests for v1, v9
and v15, both import paths and the autosave). `migrations.ts` and the eighteen v1–v15 fixtures are gone; every chain step
was an identity on them, so the seventeen `v16-*` fixtures some test still reads are the old files with `"version": 16`
(the v7 and v8 delay fixtures became one; a new test keeps the case of a delay without `division`). Migration tests
deleted: eight, in `midi-mappings`, `automation`, `automation-slots`, `control-values`, `groups`, `delay-timing`,
`preset` and `library`; the rest ported with their assertions. The four outputs are `out`, at index 0 as before:
eight wires of the examples, not nine; their four `registry.test.ts` exceptions gone. `bounce-tails.test.ts` now checks
the tail decision itself (the whole budget where a node declares a gap, an early end otherwise; each case fails with the
decision forced the other way); the equivalence harness gives I0's definitions the new names (`withNewPortNames`, which
throws on a missing old name), every suite bit for bit as before. Docs: `formats-and-versions.md` records v16; the
sentences about migrations and old fixtures across `architecture/` and `dev/` reworded.
*Found and decided by the owner (2026-11-13):* the Inventory's "latched parameters … do nothing" is wrong for the
Switch's `on` (`'rise'`): a curve on it is its state in toggle and momentary mode. So the lane pickers
(`enumerateAutomationTargets`), *Show automation in clip* and *Show automation on timeline* leave out only `latch: 'set'`
parameters (seeds, `voices`); `enumerateControlTargets` and `automatable` are unchanged, so snapshots, MIDI mappings and
touch keep every latched parameter. The `sfxlab:pre-signature-v9` backup, unreachable once an old autosave is
quarantined at load, is deleted with its tests (ADR-0002 rule 3). A library entry with a wire from a renamed output does
not simply lose it, as decision 2 said: export and an old bundle's import refuse it ("dropped N invalid
connection(s)"), and an insert carries the wire into the project until its next load drops it with a warning; the docs
say so, and I6's bump sets old catalogs aside.
*Left:* touch recording and `library/clips.ts`'s lane insertion still take a `'set'`-latched parameter (a lane that
does nothing); *Restore previous* on a backup below v16 says "no previous project" instead of the version message; an
old `sfxlab:pre-signature-v9` entry stays in localStorage unread; in `bounce-tails` the long delay's and the
ping-pong's 2 s cases pass with the decision forced off (the default-budget case above them guards it); 14 of the 16
cases of the dropped comparison with `75af8c8` still matched bit for bit (decision 3 drops it anyway).
*Check:* typecheck clean; 4210 unit tests; golden 61 of 61 exact; every smoke group (265) and the audio specs (36);
link check clean. Commit `34322ce`.

**Step 2: the wire's fields** (junior; one engineer, two rework rounds). `PatchConnection` carries `role?: 'route'`,
`depth` (clamped, 0 when missing or not finite) and `polarity`; `rewire` in `patch/edit.ts` copies a wire to new ends
with them (`flatten.ts`, `pasteNodes`, `copyAsset`; `group-module.ts` and `example-modules.ts` already spread the wire);
`connect` takes them, `canConnect` keeps one wire per pair and refuses a route into a non-socket, a `bindingsOnly`
parameter or a note graph (through a module use's input to the socket inside). The sanitizer drops a wire with any
other `role` and a refused route, strips the fields from a binding, and drops a bad polarity from a route with a
warning. Signatures (`structureOf`, `behaviourOf`, `assetSignature`/`linkShape`, `graphShape`,
`canonicalPortableSignature`) give a route `'route', polarity|null` as a fifth and sixth element; the examples'
signatures are pinned at their values before the step (`library/wire-signatures.test.ts`, checked against HEAD by the
reviewer). `boundParams` (`patch/bound-params.ts`) answers "is it bound" for `control/resolve.ts`, `randomize.ts`,
`resolveParams`, `control-for.ts`, `visible-shape.ts`, and also `AddControl.tsx` and *Create knob* in
`GraphEditor.tsx`. The DSL reads `@0.3`, `@-0.3u`, `@0.3b`. Route fixtures in the DSL (`examples/route-fixture.ts`)
are exported from `examples/index.ts` for the tests of other modules.
*Ruled by the orchestrator:* the engine is untouched (`plan.ts`, `executor.ts`): a route still compiles as a binding and
the executor's `driven` counts every wire until step 4; a depth-only change reaches the engine as nothing until
`setRouteDepth` (step 4). A note graph is known by its caller, not by its nodes (`domain: 'notes'` from the sanitizer,
the patcher, `patchOf`'s `PatchOptions.domain`; `instrumentTrack` throws on a route in a note graph); module definitions
are domain-free and may hold routes, which a note graph reads as no wire (`engineNoteGraph`, a restatement: no result
changes), and which unlinking or pasting into a note graph's top level leaves behind (`withoutRoutes`). The two review
rounds found the module-in-a-note-graph hole, then unlink and paste.
*Left:* the docs' sentence that the engine plays a route as a binding and ignores `setParam` on it goes in step 4;
duplicate's `domain` argument is pinned by no test (no edit path can seed a route at a note graph's top level);
*Unwire* and *Disconnect* remove routes too, for step 10's rows to decide; `saveProjectPreset` reuses a revision whose
signature matches, so a depth-only change keeps the revision's old depth (depth is a value; matters when depth becomes
a preset target); test fixtures in a shipped index (nit); a comment in `nodes.test.ts:157` says "another module" for
the same one (nit).
*Check:* typecheck clean; 4266 unit tests; golden 61 of 61 exact; every smoke group (265); link check clean. Commit
`f75fbd2`.

**Step 3: derives under buffers** (senior; one engineer, two rework rounds). `block.ts` has `MODULATION_BLOCK` (16) and
`stretchEnd`; `HeldParams(specs, perFrame)` takes per frame only the parameters a node names (`frame(i)`, or `lane`
into a scratch array), and the others once per stretch at its last frame (`sample(stretchEnd(…))`). `fast-math.ts`'s
`exp2` (a degree-6 polynomial and a table of exact powers of two) is within 2.57e-9 relative, 4.4e-6 cent, over
[−126, 126]. The math node takes its settings a frame at a time under a buffer, as before, unless every varying
setting is named in the rule's `sampled`; only Smooth's `time` is. The modulated-parameter runner
(`tests/harness/cpu-modulation.ts`, replacing `cpu-automation.ts`) times every numeric parameter of every node under a
curve, wired and unwired, and the allocation probe has a `node/<type>/curve` row per node.
*What changes under a buffer* (without one, nothing, bit for bit): the filter's settings sampled per stretch, one design each, and with the `cutoff`
input modulating, the design at the input's first frame of the stretch (I1 redesigned every frame); the EQ's, three designs a stretch; the
compressor's and the follower's attack and release, the level's time, the geiger's decay, the perlin's seed and
voices, Smooth's time, sampled per stretch; the pan's law at each stretch end with both gains ramped between (0.04 dB dip
on a ramp, up to 3 dB mid-stretch on a jump); the Send scales each frame into its copy and adds once a block (the product
rounded to float32 before the add); the oscillator's detune, the comb's pitch and the sampler's root and tune through
`exp2` per frame while they move, back to `2 **` at the next block without a buffer. Gain, width, noise, envelope,
random (through lanes), delay, ping-pong, reverb, the controls, the indicators, every math operand and every math setting not named
`sampled` are unchanged bit for bit. `CHANGED_UNDER_A_CURVE` leaves those curve runs out of equivalence.
*Ruled by the orchestrator:* the step text's "the math rules' `block` on the 16-frame cadence" covers costly derives only, as the Design and rule 3
say: a setting that enters the output directly stays per frame (the first version stepped clamp, mapRange, quantize, constant and
the rest, and hzToMidi's tuning, a multiply, until the second round); `exp2` in the comb and the sampler as well as the
oscillator (rule 7); the stretch's last frame as the sampling point, the Send's pre-multiply, the pan's ramp.
*Found:* the delay's 0.7 µs under a time buffer was the per-frame `delaySecondsInto` call, now written out for the
unsynced case, with time per frame as before; two copies of an inlined hot loop in one `process` cost more than the branch they save
(the math node's constant rows +5 to 29%, the ping-pong's buffered rows up to 1.5 µs), so a buffered path goes in its
own method or keeps one loop; a stored double in a hot path boxed (the follower's coefficient, 512 B a block, written
out). Tests: `block.test.ts`, `held-params.test.ts`, `derives.test.ts` (each stretch loop against the node fed one
stretch or one frame at a time, the Send's single add, the return to `2 **`, the direct math settings with hzToMidi's
tuning; four mutants caught). The `hzToMidi/tuning` row after is from one later run, printed and not saved (the README
says so).
*Found, not caused by this step:* the probe's scene rows read Drop 1990, steal 143, automation 4260, no-notes 10704,
arrangement 12540, session-audio 4352, count-in 32, arp 205 B a block, against I1's 1161, 79, 36, 0, 95, 32, 0, 141.
Bisected: `34322ce` reads I1's figures, `f75fbd2` and this tree the new ones; step 2 touched nothing under
`src/core/engine` or `src/core/instrument` (a shape or inlining change, likely at `tick` or `renderBlock`). It blocks step
4's routed scene at 0 and the Verification's *no-notes* and *count-in* at 0; the owner's.
*Left:* the direct math settings at 5 to 68× under a curve (`constant/value` 68×; a lane form of the rules would
cheapen them); unwired math operands 1.2 to 27× (the no-buffer path fills the block with one value); the switch at 27×
(step 7); `comb/pitch` +5 to 7% over HEAD (`exp2`); the filter's higher peaks on fast resonant 24 dB sweeps; probe rows
with only some parameters curved; smooth's `time` and perlin's `voices` excluded though the fixture's runs happen to
match (its middle mode is slew; `derives.test.ts` pins smooth); a wired and buffered math operand leaves its held value
at the block's start (shows only if unwired later with a non-finite value); the tests read the filter's `seen` and the
oscillator's and sampler's ratios through a cast; architecture docs and STATUS at landing.
*Check:* the runner's table before and after in `docs/measurements/engine-pi-i2/derives/` (two runs each, load under 3;
164 wired node rows: above 1.2× 151 → 117, above 2× 119 → 62, geometric mean 3.85 → 2.30; executor rows filter 3.74 →
1.10, gain 1.92 → 1.26; every row above 1.2× with its reason); `exp2` 4.4e-6 cent; equivalence 389 tests, 1799 curve
runs bit for bit, 953 left out; golden 61 of 61 exact; probe node rows 0, 78 plain and 62 under a curve; typecheck
clean; 4307 unit tests; every smoke group (265) and the audio specs (36); link check clean. Commit `87c0bf7`.

**Between steps 3 and 4: the scene allocation** (senior; three agents found the cause in parallel worktrees, one fixed it,
one rework round). The cause is step 2's `ends` in `parseWire` (`examples/builder.ts`), `{ from: {…}, to: {…} }`. V8
gives object literals with the same number of properties and the same first keys one map tree within a realm, so this
literal, the first of its kind in the probe's process, created the fields holding objects. The engine's
`{ from: Number.NaN, to: Number.NaN }` span records then generalised them to tagged, not double, and every double stored
into a span boxed: per frame in `renderBlock`'s ticks, and per block in `schedule`, `collectEvents` and `noteOwners`.
Evidence: `--trace-generalization` reads `from: v->d` at `EngineAutomation` at `34322ce` and `h{Class}->t{Any}` at HEAD.
The heap profiler puts 4137 of 4272 B a block of *automation* on `renderBlock`. Reverting `builder.ts` alone, or swapping
the literal's keys, gives every scene I1's figure back, and planting the literal at `34322ce` reproduces every scene's
delta within 1 B. The fix: `BeatSpanRecord` (`session/types.ts`), a class whose map hangs off its constructor, for the
ten reused `BeatSpan` records (`engine.ts`, `automation.ts`, `track-runtime.ts`, `arrangement-player.ts`,
`arrangement-automation.ts`, both clip launchers). `builder.ts` is unchanged, so the rows prove the fix with the trigger
in place. The first version also made `GraphSpan` and `ScheduleRange` classes; both reviewers showed their 3- and
5-property literals were never widened (a probe with them as literals read the same), so the rework took them back out.
*Scene rows* (B a block), before → after, against I1: Drop 1990 → 1161 (1161), steal 143 → 79 (79), automation 4260 → 36
(36), no-notes 10704 → 0 (0), arrangement 12540 → 95 (95), session-audio 4352 → 32 (32), count-in 32 → 0 (0), arp 205 →
141 (141).
*Left:* no unit or architecture test keeps a two-property `{ from, to }` literal record off the audio path; only the
probe sees one. The other literal records the audio thread writes doubles into (`mixTiming`, `horizonTiming`,
`clickClock` in `engine.ts`, records in `audio-track-runtime.ts`) are safe only while every other literal of their size
and first keys holds numbers. *arp*'s first trial reads 355 against 141 in the others (also at `87c0bf7`: 417, 205, 205),
likely the scene still tiering up after step 3; the median is unaffected. The first unit run of the gate failed one test,
not identified; the four runs after it passed. `gotchas.md` doesn't yet record the shared literal tree.
*Check:* probe node rows 0, 78 plain and 62 under a curve; golden 61 of 61 exact; equivalence 389 tests, 1799 curve runs
bit for bit, 953 left out; `engine-cpu` interleaved with HEAD, every scene within 0.93 to 1.03× (load 2 to 6); typecheck
clean; 4307 unit tests; every smoke group (265) and the audio specs (36); link check clean. Commit `f67a2e2`.

**Step 4: parameter tables, block-rate evaluation, ramps** (senior; one engineer, one rework round with the owner's
rulings folded in, and a small delta). `PlanFeed`, `varyingFrom` and the `flags` array are gone. Each node has a
`PlanTable` per parameter a wire moves (`plan.ts`; run by `RunningTable` in `param-table.ts`). A table holds its bindings,
its routes, its scale, its snap step, its rate (recorded, read in step 5), its `smoothMs` (recorded, read in step 6), and a
ramp buffer in the node's region. Each route has a wire id, a source, a clamped depth, and a shape from the source's meaning
against its polarity (`port-meaning.ts`: a control's, an xyPad's and a switch's meaning from its stored range, every other
port's from `carries`). Routes are sorted by source key and wire id, so their sum is the same bit for bit in any patch
order. An unwired parameter keeps I1's graph-region automation buffer. The scale arithmetic (`scaleTable`, `normAt`,
`denormAt`, `snapAt` in `param-scale.ts`) is tested bit for bit against `toSlider`, `fromSlider` and `snapToStep` over the
registry.

*Evaluation.* Each block, the target is read from each source's last frame. Bindings alone give their raw sum. With routes
the target is the formula, and a log-scale base at or below 0 goes to the knob's bottom. The buffer is the line from where
the last block ended to the target, which it reaches at the last frame. `values[p]` holds the line's start, then the target.
Options and booleans take a rounded target and never ramp. A curve on a routed parameter is the base frame by frame, with
the routes' sum ramping across the block (decision 7). `RunningStage.fresh` is set at instantiation and by
`restartStage`, which `Voice.start` calls.

*Bound, not wired.* `driven` became `bound`: a binding makes a parameter bound, and `setStageParam` ignores it. On a
routed parameter `setStageParam` sets the table's base; on an unmoved one it still steps (smoothing is step 6).

*`setRouteDepth`.* `track/setRouteDepth` (`graph: 'patch' | 'fx'`) and `master/setRouteDepth` write a route's depth in
place, by wire id. `TrackRuntime` keeps it in its patch (`withRouteDepth`), so a rebuild for a new voice count plays it.
`diffProject` emits the command when only depths changed, and its `structureOf` now holds a route's id: a route redrawn
under a new id rebuilds. Signatures are unchanged.

*Declarations.* `smoothMs: 0` on the counter's `limit`, the divider's `by`, and the selector's `index` and `count`.
`bindingsOnly` on every socketed parameter with ±100000 or 0..100000 bounds (ADR-0004 rule 7): mapRange's four, clamp's
two, quantize's `step` and `offset`, constant `value`, smooth `rate`, and the indicators' thresholds and limits. A registry
scan in `param-sockets.test.ts` keeps it so.

*Tests.* `old-projects.test.ts` lost its two example hashes (decision 3); its stereo-file and twin-channel hashes still
match. The golden test reads `GOLDEN_EXACT=0` to leave exact mode out, from here to step 11. `param-feed`, `executor`,
`plan` and `automation` tests now pin the new rules. `automation-mixed-timeline` reaches its gain through the `cv` input,
so its check of per-frame curve slicing stays per frame.

*Decided by the owner (2026-11-14), ADR-0004 and ADR-0005 edited:*
* **Snap: counts only.** Snapping each frame applied to every `step` turned a routed pan or detune into a staircase:
  −65 dBFS at the block-rate multiples, against the −80 limit. Now only options, booleans and stepped counts snap (a
  stepped count is a `step` with `smoothMs: 0`), on a binding as on a route. Any other `step` is the knob's resolution.
  BACKLOG X7 asks whether a declared `discrete` flag should replace `smoothMs: 0` as the mark.
* **First block: a line from frame 0.** Holding the target from frame 0 started a bound envelope at its value 127 frames
  on. A voice's or graph's first block now ramps from the formula at each source's frame 0.

*Ruled by the orchestrator:* the plan's Design and step 4's check amended to these rulings. A note added to Behavior
changes: a lane on a panel knob bound to a block-rate parameter is now followed at block rate, where I1 passed it per frame
(review-dsp; no reference render holds automation).

*Found:*
* A setup-time call to `isLogarithmic` with every node's spec shapes made `fromSliderAt` box a double per frame in the lane
  path: 2048 B a block per lane, in *Drop* only. `scaleCurve` writes the rule out, a test holds it equal to `isLogarithmic`,
  and `gotchas.md` records it.
* A `meaningFrom` field on `PortSpec` was tried and abandoned: it is a contract addition no ADR names.
* The engine still splits insert graphs at note events, so a ramp's "block" is a render piece (I4).

*Kept findings:*
* A log-scale NaN froze a routed parameter (review-correctness).
* The ±100000 parameters lacked `bindingsOnly` (review-dsp).
* Four stale doc sentences (review-docs).
* The routed probe scene lacked a polarity conversion, an option, a second binding and a stepped count (review-performance,
  review-correctness).

*Left:*
* Questions for the ADR's wording (the engineer's): what a polarity override on a `pitch` or `value` source means (read raw
  today), and that a binding alone gets no clamp or knob mapping.
* A hand-written patch can route into a knob's `value` or an xyPad's `x`/`y`. They have no socket, and the plan scales them
  over ±100000.
* `runCurve` takes `norm` per frame per voice of a curve shared by every voice.
* Option and boolean tables keep an unused ramp buffer.
* `withRouteDepth` rebuilds the connections array on the audio thread for each depth command, as `setParam` does.
* No reachable boolean has a table, so the `isBoolean` branch is untested.
* `perlin.octaves` is a count without `smoothMs: 0` (the node rounds it).
* A varying single binding now writes a 128-frame ramp where it handed its source's buffer over; step 5 restores that for
  audio rate.
* The listening list for ticks and glass-rain 4 and 5 means something only after step 5, when the cutoff turns audio rate.
* `zipper.test.ts` and route-depth-equals-rebuild as verification techniques, at landing.
* `dev/common-changes.md` on `bindingsOnly` and ramps, at step 11.

*Check:*
* Route tests: order, clamp once, the bipolar half swing at the top, polarity by meaning and override, raw `pitch` and
  `value`, counts snapped per frame, an option rounded and never ramped, `bindingsOnly` refused.
* Ramps end on their target and the next starts there, at blocks of 128, 100, 7 and 1. The first block runs from the
  sources' frame 0, and a stolen voice doesn't glide.
* A depth set by command renders like a rebuild with it.
* Zipper at the 375 Hz multiples on a 0.5 Hz LFO: −121 dBFS bound to a gain, −117 routed, −123 on a routed pan, against
  −63.5 held per block.
* Golden: exact on, 12 renders out, all explained by review-dsp, the other 49 bit-identical with HEAD: Low Light 1, 5, 6
  and 8, Glass Rain 1 to 6 and wander (a Perlin × knob into pans, at most 1.05e-4), and Glass Rain 4 and 5 and ticks
  (`random(clock) > filter.cutoff`, now read at the block's end and ramped, up to 0.72). With `GOLDEN_EXACT=0`, 61 of 61
  settled and stochastic.
* Allocation probe: the routed scene 0. Drop 1160.6, steal 79.3, automation 35.8, no-notes 0, arrangement 95.5,
  session-audio 32.0, count-in 0, arp 140.6. Every node row 0, 78 plain and 62 under a curve.
* The scene harness against I1's baseline, two runs at load 3.3 to 3.5 that agree within 5.2%: no scene more than 10%
  slower. Most scenes are 3 to 6% slower, the largest Low Light *Outro* at 8.9% and Glass Rain *Fog* at 7.7%
  ([measurements](../../measurements/engine-pi-i2/tables/README.md)).
* The modulation runner under load: no row worse in ratio than step 3's.
* Typecheck clean; 4351 unit tests; every smoke group (265) and the audio specs (36); link check clean.

Commit `6636737`.

**Step 5: audio-rate parameters** (senior; one engineer, two rework rounds, the owner's rulings in between). The
oscillator's `frequency` and `detune`, the filter's `cutoff` and the gain's `gain` declare `rate: 'audio'`; no node's code
changed. `fast-math.ts` has `log2`: the exponent read from the double's bits, the mantissa through atanh's series, within
1.02e-9 (1.2e-6 cent) from 2^-1022 to the largest double, monotone across the √2 seam, exact on powers of two.
`param-scale.ts` has the per-frame lanes, `normLane` (`log2`) and `denormLane` (`exp2`, into the float32 buffer); block
rate's functions are untouched, and a lane is within one float32 ULP of them.

*Evaluation* (`RunningTable.runAudio` in `param-table.ts`). When every source holds still through the block (each frame's
bits the first's, compared as int32 without a branch), the formula is worked out once with the block functions and the node
gets no buffer, so a knob binding sounds and runs as before. One moving binding without routes is handed over uncopied;
several are summed per frame, raw. With routes, `norm(base)` is worked out once when the base holds still and per frame
through `log2` when it moves, then the routes' sum, clamped once, and `denormLane`; a curve is the base frame by frame
(decision 7). A non-finite frame holds the frame before. There is no ramp, so a first block is the formula at frame 0.
`values[p]` under the buffer is its float32 frame 0, and the last frame after the block. A stepped count snaps on every path,
so its moving single binding is copied, not handed over. Options and booleans stay block-valued.

*Decided by the owner (2026-11-14):*
* **O1 exempts the filter's cadence lines.** The cutoff route reads −179 dBFS or lower at every multiple of 375 Hz, except
  the multiples of 3000 Hz: −80.4 dBFS at ±2 octaves and −77.9 at ±4 (0.5 Hz LFO, 1 kHz, 12 dB). They come from the
  filter's design every 16 frames (decision 5): HEAD gives the same lines, and so does the filter fed the sweep directly.
  The exit criteria and the check now measure them against that directly fed filter; BACKLOG X8 sends them to I5.
* **Step 6 ramps route depths.** A depth set by command now steps at the next block's frame 0 on an audio-rate route; step
  6 ramps it over `smoothMs` at both rates. ADR-0004 "Rates and smoothing" rule 4, and the plan's Smoothing, step 6 and
  Behavior changes, edited.
* **The ADRs say what a still source does.** ADR-0004 "Rates and smoothing" rule 2 gains the still-source clause, and its
  Consequences now say `exp2`/`log2` where they said `pow`. ADR-0005's `ParamFrame.values` note covers an audio-rate
  buffer. The plan's Design is amended to match.
* **The stillness scan's cost is accepted.** BACKLOG X9 proposes a stillness fact from the producer (an ADR-0005
  addition) for step 7.

*Found:*
* Only Glass Rain *Garden* and *Storm* and *ticks* changed against HEAD (review-dsp, byte for byte: 58 of 61 identical);
  their `random → cutoff` is now followed per frame. The brief's guess that the `mapRange → cutoff` and `invert → detune`
  scenes would move was wrong: knobs feed them, and they hold still.
* Several bindings without a route first went through the knob's mapping. The gain's exact 0..2 round trip hid it (a
  `gotchas.md` entry).
* An LFO at depth 0 outputs −0 on its negative half, so blocks holding both zeros count as moving. The runner's
  `/constant` route rows route a knob at 0 instead, and were measured again.
* The step's tests had moved four step-4 tests onto audio-rate `gain`, where they passed by construction: with
  `restartStage` deleted every instrument test passed (review-correctness). The stolen-voice and bound-envelope cases, the
  executor's ramp, `param-feed` and an Engine-level lane on a bound knob are back on block-rate parameters (pan,
  `constant.value`), with gain variants kept; the mutation fails two tests again.

*Kept findings:* the narrowed zipper test (review-correctness, review-dsp; ruled above), the stolen-voice tests passing by
construction, stepped counts unsnapped on the binding paths (latent), stale executor comments on a depth set, the weak
bound-envelope test, and the README's figures (review-docs).

*Left:*
* A knob turn on any of the four steps at the block until step 6 smooths it, where step 4 ramped it.
* `runAudio` is 440 bytes of bytecode against V8's inlining limit of 460 (review-performance). Run the allocation probe
  again after step 6 touches it.
* The routed gain's three passes over the block cost about 0.25 µs that a fused pass would save.
* `holdsStill` assumes a full-length source; step 7's one-frame buffers must ask about frame 0 only (a comment says so).
* The `route/filter/cutoff` runner row is 10.9 to 11.1% over HEAD's block ramp (the per-frame `exp2`).
* `graphs-and-nodes.md`'s `ParamFrame` sentence doesn't mention the audio-rate buffer (for I6).

*Check:*
* `log2` 1.2e-6 cent, against a thousandth.
* Zipper on a cutoff route: as above. On the four routes the sidebands at multiples of 375 Hz read −183 dBFS
  (`frequency`) and −192 (`detune`) per frame, where HEAD's block ramp read −157 to −159 (review-dsp).
* A route on `frequency` against a phase integral in doubles: the largest error is 0.30 of a per-frame float32 plus
  fast-math bound; `detune` 0.27. A block ramp would be 7339 and 315 times the bound.
* Equivalence: 389 tests, 1799 curve runs bit for bit, 953 left out (unchanged).
* The runner's ratios, mean of two quiet runs (load 2.4 to 3.9), constant → routed: `gain` 1.12, `cutoff` 1.12,
  `frequency` 1.22, `detune` 1.41. Audio rate costs 0.20 to 0.44 µs a block more than step 4's block ramp did
  ([measurements](../../measurements/engine-pi-i2/audio-rate/README.md)).
* Scenes against HEAD, four interleaved pairs at load 2.1 to 2.7: 1.0% slower on the geometric mean, Low Light 1.0 to
  4.4% (*Build*), Glass Rain 0.9 to 3.0%.
* Golden: the same 12 out of exact mode as step 4; with `GOLDEN_EXACT=0`, 61 of 61.
* Allocation probe: routed 0 (the scene now runs every audio-rate path), every node row 0 (78 plain, 62 under a curve);
  Drop 1160.6, steal 79.4, automation 35.8, no-notes 0, arrangement 95.5, session-audio 32.0, count-in 0, arp 140.6.
* `old-projects` and `sampler.node.test.ts` hashes unchanged.
* Typecheck clean; 4397 unit tests; every smoke group (265) and the audio specs (36); link check clean.

Commit `cfcb1ed`.

**Step 6: smoothing** (senior; one engineer, three rework rounds, the third approved by the owner, with the owner's rulings
after the first review). `instrument/smoothing.ts` has `LinearRamp`: frame k after a set is the line from where the
parameter is to the target over `smoothMs`, counted in frames across render calls of any length, and from frame `total`
on the target exactly. `Automation` moved out of `executor.ts` into `instrument/automation.ts` and holds a graph's curves,
sets (`setParam[At]`) and depths (`setRouteDepth[At]`); `Instrument.render` and `FxGraph.process` run it once per call
before any stage, and every instance of a node, idle voices included, reads the same ramp, so a voice started mid-ramp
starts where the ramp is. An unwired parameter gets the ramp as its buffer; a routed one gets it as the table's base frame
by frame (`RunningTable.ramp`); a depth set by command ramps at block rate as the depth at each block's last frame and at
audio rate through a per-frame depth lane (`runRampingDepths`), with `runAudio` itself untouched. A bound parameter takes no
set. `PlanNode.smoothMs` (`smoothMsOf`) is 0 for options, booleans, latched and structural parameters and stepped counts;
those, and any set before a graph's, strip's or master's first block, jump through `setNodeParam`, so latch counting is as
before. `setStageParam` is now only the jump primitive (note-graph parameters, signals). `ChannelStrip` ramps volume, pan
and each send level, and the master fader ramps the same way. The plan's Design paragraph named `setStageParam` as the
ramp's entry; it is `Automation.setParam` behind `Instrument`/`FxGraph.setParamAt`.

*Decided by the owner (2026-11-14), after the first review; ADR-0004 "Rates and smoothing" rule 4, ADR-0005's `smoothMs`
row, the plan's Smoothing and Behavior changes and BACKLOG X7 edited:*
* **A set ramps linearly on the knob's scale** (a cutoff 8000 → 200 Hz in natural units overshot to a peak of 2.0 at res
  0.707; on the log scale 1.13; the old jump 10.1). A straight knob keeps the exact line in the value (the 0 → 1 gain is
  `fround(k/480)`); a log or exp knob ramps in position through `normLane` once a set and `denormInPlace` per frame. A
  control's `value`, and the xyPad's axes, use the instance's own `min`, `max` and `curve` (`controlScaleAt`, the knob's own
  rule), read when a ramp starts; a ramp keeps its mapping if they change under it. Ends off the knob's range are clamped
  onto it for the path, and the exact end is the value from `total` on (inaudible: the parameter layer clamps first).
  Depth ramps stay linear in depth; the strip's and master's knobs are linear.
* **A control whose own `step` is above 0 jumps** (it walked 0, 1, 2, 3 over 10 ms), found through the spec's `range.step`.
* **A lane handing its value back inside a planning horizon ramps**, as at transport stop, and a ramp still running in the
  frames before a lane's first one runs on there, so the render's split never matters. A release write carries a flag
  (`AutomationWrite[2]`); curves are filled as lanes write (`Engine.fillCurveTo`), with one pending hand-back per curve
  resolved at the next write on that target or the horizon's end, so any number of hand-backs fit and nothing is
  allocated; the ramp is carried under the curve only up to that next write, then pinned to the curve. A send's stored
  level after a hand-back is the value handed back (`Curve.handedTo`).
* **Send levels stay a record.** A `track/setSends` that moves only levels changes them in place (`sameSends`), 16 B a
  level on the command path against about 2.3 KB a set before; BACKLOG X10 proposes `track/setSendLevel`.

*Found:*
* The set paths allocated before any smoothing: a whole new patch per `track/setParam` and patch `setRouteDepth` (2.8 KB a
  block in the *sets* scene) and boxed doubles passed down from commands. `engine/patch-sets.ts` keeps those values beside
  the patch until `setVoices` (`track-runtime.ts` says `patch` lags them), and set commands pass a `Float64Array` element
  down (`setParamAt`, `setRouteDepthAt`, `setVolumeAt`, `setPanAt`), as `expressAt` does.
* A return track in the probe's last scene allocates 48 B a block with no set, at HEAD too (BACKLOG X11).
* Writing a curve's last frame into `strip.volume` overwrote the stored fader, so 1-frame renders held a hand-back's first
  frame; stored strip, send and master values now go back to the ramp's end.
* `automation-curve-prefix.test.ts` keeps a 512-frame lead: an override is itself a set and still ramps 8 frames later;
  the 8-frame case is a new engine test across splits.

*Kept findings:*
* First review:
  - an override just before a lane cut to a step, split-dependent (review-correctness);
  - the in-horizon release stepping, as at HEAD (review-dsp);
  - the natural-unit cutoff ramp and the walking stepped control (review-dsp; ruled above);
  - non-finite volume, pan and master accepted;
  - per-frame pan trig under a volume ramp;
  - the unknown-id fallback unprobed (review-performance);
  - four docs points (an in-place `setSends` claimed free, round numbers in `architecture/`, the plan's `setStageParam`,
    the return-track case unrecorded; review-docs).
* Second review:
  - a send hand-back left mid-ramp in `automationSends`;
  - the carry running under the next lane's curve (split-dependent);
  - one hand-back per curve;
  - `setMasterVolume` still without its finite check (four blockers, review-correctness);
  - off-range ends ramping in the unit (review-dsp).
  All fixed, each with a test.

*Left:*
* Starting a ramp on a log knob boxes `log2`'s result, 32 B a ramp start: 3.4 B a block with a set or hand-back every few
  blocks (review-correctness, round 3); the arrangement row reads 96.4 against 95.5 for it. `smoothing.ts` says nothing
  allocates. Pass the result through a typed array in the plan's last step.
* A non-finite level for a send the track doesn't have yet is still taken, as at HEAD.
* Every cutoff set now moves the cutoff for 10 ms, so the filter's 16-frame cadence (BACKLOG X8) makes a render after a
  set depend on the split, as a curve already did.
* A delay's `time` set now settles on the new tap in 40 ms instead of 20 (the tap's crossfade meets the ramp's first frame);
  `smoothMs: 0` on `time` would restore it.
* A control's `min`, `max`, `step` and `default` ramp over 10 ms, so a set of its `step` moves the output's grid for 10 ms.
  `perlin.octaves`, `display.decimals` and the sampler's `root` have a `step` without `smoothMs: 0` and ramp.
* A curve frame beyond float32 range leaves the ramp holding Infinity (unrealistic).
* The in-place `setSends` path and the master-fader ramp go beyond the step's text; both are on the set paths.
* `automation-slots.test.ts` and `automation-audio.test.ts` assert the hand-back ramp where they asserted a step.

*Check:*
* A gain set 0 → 1: frame k is `fround(k/480)` for k = 1…480, then 1; the largest step 0.0020833611 against a slope of
  0.0020833333 (float32 rounding), at blocks of 128, 100, 7 and `[128, 7, 100, 1, 64]`.
* An enum and a latched parameter jump; two presses between blocks still count 2.
* A set during a ramp: from 256/480 to 0.2 over a new 480 frames, every frame within 1e-6 of the line.
* Under a curve a set only stores and the value after the curve is its last frame; a bound parameter takes no set.
* A depth set by command: audio-rate gain within 1e-6 of the line at every frame; block-rate pan exact at block ends.
* A control's ramp reaching a bound gain per frame within 1e-6, and a bound pan at block ends.
* A cutoff 8000 → 200 Hz glides geometrically within 1e-6 relative (peak 1.134 at res 0.707), and so does a log control
  20..20000 bound to it; a stepped control goes straight to its value.
* A scene switch's hand-back at frame 96000 is a 10 ms ramp from 0.36 to 0.20 (largest step 3.3e-4). Two to five
  hand-backs in a horizon each ramp. Splits of 1, 30, 31, 97 and mixed sequences against 128 differ by 0 (review-dsp,
  review-correctness).
* Nothing ramps in a graph's first block.
* Allocation probe: *sets* (a preset recall of every parameter of a graph, knob, fader, master, depth and unknown-id sets)
  0, routed 0, every node row 0 (140); Drop 1160.7, steal 79.3, automation 35.8, no-notes 0, arrangement 96.4,
  session-audio 32, count-in 0, arp 140.6.
* CPU on the first build (review-performance, load 3.4 to 5.0): the runner's median row +1.8%, no route row beyond noise.
  Scenes, six interleaved pairs: geometric mean 1.006, worst *Rain* 1.037 and *Drop* 1.031. Idle cost a few ns per graph a
  block; `RunningTable.run` (180 bytes) still inlined, `runAudio` unchanged. Not timed again after the rework, which added
  nothing per block.
* Golden: the same 12 out of exact mode as step 5; 62 of 62 with `GOLDEN_EXACT=0`; the 61 reference WAVs sha256-identical
  to HEAD.
* Equivalence 389. Typecheck clean; 4447 unit tests; every smoke group (265) and the audio specs (36); link check clean.

Commit `6ea8c4d`.

**Step 7: block mode** (senior; one engineer, one rework round, the owner's ruling on ADR-0005 in between). `plan.ts`
`blockModeNodes` walks the patch from the last node back and marks a node (`PlanNode.blockMode`) when its definition
declares `blockMode`, no wire reaches one of its own `gate` or `trigger` inputs, and every reader of every output is a
block-rate table (a `block` parameter, or an option or boolean at any rate) or an input of a node in block mode. A wire
nothing reads (a route into a `bindingsOnly` parameter, a wire into a structural or latched parameter, a missing port)
counts for nothing, as in `compileStage`; a voice node read across into the shared stage stays at full rate.
`PlanSettings.blockMode` and `setBlockModeDefault` (a module-level switch for the tests and harnesses, since the engine
builds its graphs without settings) turn it off. The executor (`runStage` → `runOneFrame`) renders a marked node's one
frame with a second context (`frames` 1, `hop` the block's frames) and writes it at the block's last index, where every
reader already looks; a block-mode reader gets its inputs from their producers' last frame. It renders the whole block
in a stage's first block and a voice's first (including the piece from a note's offset), in the instrument's global
stage while a voice starts (`VoicePool.started`), and for a node with no wired input while any of its parameters has a
buffer; a node with a wired input (only the pure math rules, pinned by `dsp/nodes/block-mode.test.ts`) takes a moving
parameter at its last finite frame. The lfo and perlin advance their `hop` frames bit for bit, with the same wraps and
draws, without evaluating the shape; the envelope takes every step; the switch's trigger pulse is counted in frames;
random draws nothing with Roll unwired. The math rules declare `blockMode` only when `pure`, which drops the nine the
plan names. In shipped content 147 of 335 controls, 15 of 177 multiplies, 8 of 18 Perlins, 2 of 8 xy pads, 1 of 5
switches and 1 of 5 mixes render one frame; no LFO, envelope or Random does.

*Decided by the owner (2026-11-15):* ADR-0005 is edited to describe the code. The `blockMode` row says bit for bit and
`hop` steps, where it said "closed form"; "Rates are decided by the executor" says the plan marks nodes and the frame is
written at the block's last index, where it said "records each buffer's rendered length", and names the full-block
cases, the voice → shared boundary and a wired node keeping no state; the `ParamFrame` notes define block mode as
`ctx.hop` above 1, with `buffers` always null there. The plan's Design "Block mode" and BACKLOG X9 are amended to match.

*Found:*
* The plan's Design was wrong in four places: readers take the block's last frame, not frame 0; parameters arrive as
  their values at the block's last frame, not their targets, and a node with no input renders whole while one moves
  (step 4's ramps and step 6's sets move an LFO's rate inside a block); the modulators step bit for bit, since a closed
  form drifts by about 1e-10 and can move a square's or saw's wrap by a frame (a full-scale jump); and the global stage
  must render whole while a voice starts.
* A block-mode Perlin made V8 re-optimise `process` so the full-rate loop lost an inline (+47%, review-performance), and
  the LFO had the reverse (27.4 against 19.1–20.2 µs for six nodes); both full-rate loops are now their own method
  (`renderFrames`), back to HEAD's figures.
* `curve-edges.test.ts` and `latch.test.ts` read every frame of an output nothing reads, which block mode renders as one
  frame; their helpers compile with `blockMode: false`, assertions unchanged.

*Kept findings (all fixed):* the Perlin and LFO re-optimisation (review-performance); no plan test for the structural and
latched branch (review-correctness); no reference render putting an lfo, switch, random, selector or envelope in block
mode (review-dsp; `block-mode-graphs.test.ts`, 17 tests on and off bit for bit, and a gated-envelope node test for
`renderHops`'s unreachable stages); the plan's and ADR-0005's wording; `common-changes.md`, `gotchas.md`,
`verification.md` and the measurements README (review-docs; its held, chord and pattern savings didn't reproduce and are
now called noise); `engine-presets.measure.test.ts` restoring the switch; the per-block loop over voices.

*Left:*
* `block-mode-graphs.test.ts` doesn't count one-frame renders; the mutants (LFO hop, switch comparison, no fallback) fail
  12 of 16 cases, so the paths run, but a silent fallback to whole blocks for a node would pass (review-correctness).
* `runStage` is 492 bytes of bytecode, past V8's 460, and no longer inlined into `FxGraph.process` or `Voice`; the scenes
  got faster anyway (review-performance).
* The hop loops cost about 80 ns a node a block against 5 for a closed form; bit-exactness kept.
* An LFO or Perlin whose rate a moving source drives renders the whole block every block (a ramp-mean closed form is
  exact only to about 1e-9 of phase).
* `runOneFrame` still fills a moving table's ramp buffer for a wired node that needs only its last frame.
* `blockModeNodes` is O(nodes × wires) a compile (1.31 ms against 1.21 for the 22 examples).
* The routed probe scene gained an Add (`bias`), so its figures don't line up with earlier runs; still 0.
* `holdsStill`'s full-length assumption (step 5) holds: an audio-rate reader keeps its source out of block mode.
* `docs/decisions/README.md` row 214 still says math, logic and conversions declare `blockMode` (now the pure ones).
* `graphs-and-nodes.md` and `control-nodes-and-panels.md` don't mention block mode (for I6).

*Check:*
* Per `blockMode` node (lfo, envelope, perlin, random, control, xyPad, switch, selector and 22 math rules), over 2000
  blocks at 128, 100, 7 and mixed lengths: largest difference 0. Executor graphs: 0 for every block-mode node's last
  frame and every output frame.
* One audio-rate reader, a wired gate, or a voice → shared read makes a node full rate (the plan tests).
* Every shipped graph with block mode on and off: the 61 references 61 of 61 identical, and sha256-identical to HEAD
  both ways (`GOLDEN_BLOCK_MODE=1`); review-dsp's 120 probe cases also differ by 0, at 44.1 and 48 kHz.
* Per-preset harness, on over off, three pairs: idle 0.943 to 0.957, Glass Rain 0.924 to 0.931; held, chord, pattern
  and per-voice within noise; no row more than 10% slower.
* Scenes against HEAD (review-performance, four interleaved pairs, load 3.75 to 4.97): 0.965 on the geometric mean,
  worst *Break* 1.036 (inside HEAD's own spread), Glass Rain 0.87 to 0.94.
* The runner against step 3's after runs: geometric mean 1.007; only `hzToMidi/tuning` reads more than 10% worse
  (step 3's files hold its sampled version; against its table figure, +2.1%). No row worse than after step 3
  ([measurements](../../measurements/engine-pi-i2/block-mode/README.md)).
* Allocation probe: Drop 1160.6, steal 79.3, automation 35.8, no-notes 0, arrangement 96.4, session-audio 32,
  count-in 0, arp 140.6, routed 0 (its Add renders one frame with a moving operand), sets 0 (its LFO renders one frame,
  and whole while a recall ramps its parameters), every node row 0 (140).
* Golden: the same 12 out of exact mode; 62 of 62 with `GOLDEN_EXACT=0`. Equivalence 389; `old-projects` and sampler
  hashes unchanged.
* Typecheck clean; 4604 unit tests; every smoke group (265) and the audio specs (36); link check clean.

Commit `f8ba2d6`.

**Step 8: the newest voice** (senior; one engineer, two rework rounds, the owner's rulings after the first review and
after the first round). `planStages` gives `StagePlan.newest`: the voice outputs wired into a shared node's parameter
socket (a binding or a route), beside `boundaries` (into inputs). `PlanBoundary.kind` is `'sum'` or `'newest'`; an output
that feeds both gets one of each, each with its own buffer, and `compileStage`'s `sockets` map lets a socket read the
newest target under the same voice key. `VoicePool.newest()` is the active voice with the largest `startedAt` (the
pool's count of note-ons), read once a render before the voices run; since the engine splits a render at every note
event, the newest voice changes at the note's frame. `Instrument.render` copies its frames into each newest target, and
while no voice sounds fills the target with its last frame (held in a `Float32Array`, after sanitizing); a new
instrument holds 0. `readouts()` uses `newest()` too: it took the last active slot, which differs after a steal. The
sanitizing points: the voice sum, each shared input (both kinds), the instrument's mix after the shared sinks (skipped
when the shared stage has none: the mix is then the clean voice sum), each return's board through
`AudioBoard.readFinite` after every sender, each group bus's board and the master's input; each counts into
`nonFinite` and leaves every finite bit.

*Decided by the owner (2026-11-15); ADR-0004 "Voices and visibility" and its Context bullet, and BACKLOG X8, edited:*
* **A voice sounds by its audio.** The silence check counted the voice's outputs into shared parameters, so a released
  voice whose envelope rests above 0 (a Map range with a 200 Hz floor into a cutoff) stayed the newest for the 10 s
  safety net and pinned the shared cutoff, which then jumped with no note event (review-dsp, blocker). A voice with an
  audio path (Output inputs, `sum` sources) is now freed by its audio alone; the handover in the probe comes 69 ms after
  the release, where it came 10 s later.
* **A voice with no audio path lives while its outputs move** (a paraphonic patch: each voice's envelope on a shared
  filter): after its release it is freed once its `newestSources` have held still, bit for bit, for 50 ms; a 300 ms
  release runs to its end (350 ms to the free).
* **The newest voice's switch on a shared biquad** (a note-on steps the cutoff; output peaks 2.9 to 4.2 against 2.0 to
  2.5 before in a random-notes probe) goes to I5's filter work with X8; signals stay unsmoothed.
* **The group bus's board and the master's input are checked** (two tracks at 3e38 reached the group's graph as
  Infinity, review-correctness); ADR-0003's "No signal crosses from one graph into another unchecked" stays as written.

*Found:*
* No shipped content has a voice signal in a shared socket (100 instrument patches: 3 voice → shared wires, all into
  inputs), so the step changes no sound; all 3466 voice frees across the 61 references happen at the same frames.
* A shared sink was unchecked until the track's output; the mix point catches it in one channel before the insert
  graph, so `non-finite.test.ts`'s first engine case now counts FRAMES where it counted 2 × FRAMES (retitled; a new test
  shows the insert graph reads the zeroed mix).
* The probe scene can't steal or release and still read 0 (note events allocate until I4); *newest* holds a chord, and
  steals, releases and holds are unit tests.

*Kept findings (all fixed):* the liveness blocker (review-dsp); the unchecked group bus board (review-correctness); the
redundant mix scan, most of the step's +2% on scenes and +6 to 7% on idle rows (review-performance); four untested cases
(a steal of a releasing voice, polyphony 1, a note on and off before one render, 7-frame pieces); the misplaced bullet
in `graphs-and-nodes.md`, the `nonFinite` comments, a step number in `verification.md` (review-docs).

*Left:*
* A no-audio voice's stillness is bit for bit: a Smooth after its envelope takes about 100 time constants to reach 0, so
  the released voice keeps the shared cutoff 2.4 to 5.4 s (10 s with a 0.2 s Smooth) while an older held voice waits
  (review-dsp, round 2). A threshold on the change a frame, like the audio path's −80 dB, would fix it.
* A control into a shared node's input (a `sum` boundary, e.g. `gain.cv`) counts as audio, so the same pinning comes in
  through an input; as at HEAD (review-correctness).
* In a probe with one held voice (a muted voice output, a voice Add bound to a shared gain) the tree allocates about
  4 KB a block for good, all on `Math.fround` in the math node's `emit`, which the step didn't touch; HEAD, with three
  voices still active in the same probe, allocates about 12 KB a block for a while and then 32 B. JIT type feedback,
  not verified further (`/private/tmp/claude-502/rv8b/probe/p5.ts`, `AUDIO=1`). No probe scene reaches it.
* The *newest* probe scene has no voice without audio, so the stillness path is in no allocation row (32 B a block in a
  probe, HEAD's noise level).
* A voice wire into a structural or latched socket, or a route into a `bindingsOnly` one, gets a newest target that is
  copied every block and read by nothing.
* Before the first note a socket reads 0, below a parameter's minimum (cutoff 0 Hz, resonance 0); as at HEAD.
* A rebuild while no voice sounds resets a held value to 0, with the shared stage's state.
* `readFinite` scans a return's and a bus's board when nothing was sent to it (2 × frames a piece).
* CPU after the rework not timed; review-performance measured the first build at +2.0% on scenes (worst *Build* +5.6%),
  most of it the mix scan since removed (idle rows back to +0.03% with the guard).

*Check:*
* An envelope bound to a shared filter's cutoff follows the newest voice bit for bit over a chord, a steal and a release
  (60, 64, 67, 72, 67, then none, with events at offsets 0 and 37), and holds its last frame when the last voice ends;
  likewise at audio rate (a shared gain) and block rate (an Add's `b`). Review-dsp: 0 mismatches over pools of 1 to 8
  voices, blocks of 128, 37 and 1.
* An audio wire across the boundary still sums; a voice output feeding both: the output is `fround(newest × sum)` at
  every frame over 60 blocks.
* A non-finite frame from a shared sink is zeroed and counted at the mix, and the insert graph reads the zeroed mix; from
  a Send it is zeroed and counted on the return's board, both channels; from a group bus's members and at the master's
  input likewise, a spy showing no graph is handed a non-finite frame. No finite bit changed (−0, denormals, the largest
  float32).
* Allocation probe: newest 0; Drop 1160.7, steal 79.3, automation 35.8, no-notes 0, arrangement 96.4, session-audio 32,
  count-in 0, arp 140.6, routed 0, sets 0, every node row 0 (140).
* Golden: the same 12 out of exact mode; 62 of 62 with `GOLDEN_EXACT=0`; `GOLDEN_BLOCK_MODE=1` 61 of 61; the 61
  reference WAVs sha256-identical to HEAD. Equivalence 389.
* Typecheck clean; 4632 unit tests; every smoke group (265) and the audio specs (36); link check clean.

Commit `b6dec83`.

**Step 9: telemetry** (junior; one engineer, one rework round, the owner's ruling on ADR-0004 in between).
`engine/watchParams { owner }` (a track's id, a group's id, `'master'`, or `null`) is a runtime command. While an owner
is watched, `EngineStatus.effective` is `{ owner, revision, keys?, values }`: one reused record (`EffectiveReport`) with
one `Float32Array` per revision, the watched graphs' parameters with a binding or a route in the order global, shared,
voice stage, then the insert graph, read from `values[p]` after the block; a voice-stage entry reads
`VoicePool.newest()`, `NaN` while none sounds. `keys` (`effectiveParamKey`, the same as `effectiveKeyOf` makes from a
`ControlTarget`) come only in a revision's first report; a new owner or graph object (a patch, voice count or insert
change) bumps the revision, a `setParam` or depth change doesn't. The worklet's post structured-clones the status, so the
store always gets a fresh array. `status-store.ts` keeps the reading by key and gives null for a report whose keys never
arrived; `useWatchParams` keeps one entry per view (the last opened wins, each closing only its own); the graph editor
watches its owner, and none for the note graph; `project-sync.ts` sends the owner on change and at connect.
`EffectiveValue` shows "Modulated: x" in the parameter's format, for a bound row too.

*Decided by the owner (2026-11-15):* ADR-0004's Visibility bullet says the watched owner's graphs (a track's, a group
bus's or the master's), as the plan's Design has it, where it said the selected track's per instrument.

*Found:* a group bus's and the master's insert graphs have routes and bindings like any other and report; an LFO is a
voice node, so a shared parameter bound to one reads the newest voice and holds 0 before any note.

*Kept findings (all fixed):* a closing view removed another view's watch (a, b, a; review-correctness); the depth test
sent a wire id that did nothing; no test for a module-flattened key or a group-bus owner; `EffectiveValue` resolving a
target for rows with no key; three docs points, one an unmeasured claim (review-docs, review-performance).

*Left:*
* `status()` builds a throwaway object for the `effective` spread: +25 B a report while watched, however many
  parameters (as the `countIn` and `preview` spreads do).
* Pending `keys` are cleared by any `status()` or `effective()` call; only the worklet calls it while watched.
* `EffectiveReport.rebuild` allocates once per revision on the audio thread (the keys, their strings, the array).
* A caller keeping two statuses must copy the reused record (`status.ts` says so).
* With two graph editors for different owners open, only the later one shows modulated values; pinned panels show none.
* The `EffectiveValue` test renders with `renderToStaticMarkup` and writes zustand's initial state (no DOM in the repo);
  no smoke spec checks the "Modulated" text.

*Check:*
* Nothing in the status while nothing is watched (`status()` byte-identical to HEAD, 1772 B in review-performance's
  project).
* Values equal the engine's `values[p]` after the block; a voice-stage parameter shows the newest voice over a chord, a
  steal and a release, and `NaN` when none sounds.
* `keys` only in a revision's first report; a real depth change and a `setParam` move a value and keep the revision.
* The status path allocates nothing per parameter: the *telemetry* probe scene (a held chord, `effective()` after every
  block) reads 0; a watched report costs +0.2 µs at 60 parameters and +1.1 µs at 172, and the post about 2 µs more at
  30 Hz (0.02%). Render untouched.
* Allocation probe: telemetry 0, newest 0, sets 0, routed 0; Drop 1160.6, steal 79.3, automation 35.8, no-notes 0,
  arrangement 96.4, session-audio 32, count-in 0, arp 140.6; every node row 0 (140).
* `pulse` and `workbench` among every smoke group (265); the audio specs (36).
* Golden: the same 12 out of exact mode; 62 of 62 with `GOLDEN_EXACT=0`. Equivalence 389. Typecheck clean; 4662 unit
  tests; link check clean.

Commit `4c518db`.

**Step 10: the patcher's minimal affordance** (junior, then senior after two gate failures; three review rounds, the
owner's rulings in between, then one rework and a review of the delta).
`drawWire` (`patch/draw-wire.ts`) makes the wire a drop draws: a route at depth 0.5 with the source's own polarity when
it ends at a parameter's own socket that takes one and starts anywhere but at a control (`isControlSource`, looking
through module outputs); a binding in every other case, never a refusal. `setWireRole` and `setRoutePolarity` change a
wire in place. `wiringDomain` says whether a graph takes routes: not a note graph, not a note module (`moduleDomain`
is `'notes'`); `takesRoutesAt` asks it for Paste, Duplicate and Unlink, which leave routes behind where none is taken
(`withoutRoutes`). A route is dashed in `--signal-mod` with a depth tag at the socket (`WireLayer.tsx`). The property
editor lists a parameter's wires (`route-rows.ts`, `ParamRow.tsx`): the source, a **Route** toggle, the depth in the
parameter's unit and the polarity; a `pitch` source warns (ADR-0004 rule 2). `CONTROL_PORTS` stays a list: `carries`
does not come out the same (a knob's `value` carries what the gain's `cv` does; `node-shape.ts` says so).

*Decided by the owner (2026-11-15):* ADR-0004 rule 8 names where a drawn wire is a binding: from a control or a module
knob (a module whose output comes from a control), into a `bindingsOnly` parameter, in a note graph and in a note
module. The pitch warning lands now. A first ruling (a module that can be used in a note graph takes bindings only,
so also one of controls and math) was withdrawn after the third review round: it turned on what a module might be
used in, flipped as nodes came and went, and made Group, Paste, Duplicate and Unlink produce states it forbade while
the engine played them correctly. Now a module of controls and math takes routes like a module of sound; they play
where it is used in a sound graph, a note graph reads them as no wire (as since step 2), and the row says "Ignored
where this module is used in a note graph".

*Found:* the property editor wrote "Driven by Driven by…" for a parameter driven through a control (since `805bf49`);
`withControlTarget` (`property-rows.ts`) fixes it. A route found where none is taken (from a file, or after a note
node was added to a module holding one) is listed with "Not applied here: no routes in this graph" and can be made a
binding or removed.

*Kept findings (all fixed):* a duplicate `data-role` (gate); routes drawn in a note-domain definition and into a
module use's input (round 1); Paste, Duplicate and Unlink bringing routes where none is taken (round 2); Group into
module leaving a route the row called "Not applied here" while it played (round 3, settled by the ruling); a comment
and two wordings (the delta's review).

*Left:*
* A note node can be added to a module that a sound graph uses (the gating is per graph, not per use), and
  `moduleDomain` takes the first node that has a domain: there the stray note is false, the sound use plays the
  route. BACKLOG X12.
* Grouping a node whose route comes from outside the selection leaves a route into the new use's input, which the
  editor has no row for: I6's route list.
* A route from a control (a macro, ADR-0015) can't be drawn by hand: the toggle on the row makes one from a binding.
* Paste, Duplicate and Unlink leave routes behind without saying so.
* No test fails when `withoutRoutes` is taken out of `engineNoteGraph`: `resolveParams` skips routes and the bake
  drops every `param:` wire. The tests pin that a route inside a module never changes what a note graph bakes, and
  that a binding in the same place does.
* The "Ignored where…" note shows whether or not a note graph uses the module.

*Check:*
* `tests/browser/pulse/modulation-routes.smoke.spec.ts`: a wire from an LFO into a cutoff is a route, its depth and
  polarity are set, a wire from a knob is a binding, both survive a reload.
* Every smoke group (266) and the audio specs (36), run before the last round, which changed tests and comments only.
* The engine is untouched (`src/core/instrument`, `engine`, `dsp`, `src/audio`: no diff). Golden: the same 12 out of
  exact mode; 62 of 62 with `GOLDEN_EXACT=0`. Typecheck clean; 4730 unit tests; link check clean.

Commit `46087cf`.

**Step 11: goldens, baselines, the old checks out** (junior for parts A to D, run out of one session; one review
round, the owner's rulings, two rework rounds by the senior, each followed by a review of its delta; two commits: the step,
then the retake).
Deleted: `old-projects.test.ts`, the four equivalence helpers and five suites, `v1-adapter.ts` and its test (406
tests; nothing else imported them; I0's `git archive` cache lived only in `equivalence.ts`). The flagship reference
voice (`tests/harness/patches.ts`) is nine routes in place of its six *Map range* and *Add* chains, 12 nodes from 24,
each route at its chain's swing (cutoff knob 900 Hz with `cvAmount` 3 → 170.5 Hz, level 0.1 → 0.075, the second saw's
detune 0 → −12, the arithmetic in the comment). The reference set's folder is `MEASUREMENTS_CAMPAIGN`
(`docs/measurements/engine-pi-i2/`, `tests/harness/references.ts`); I0's set stays where it was.
`dev/verification.md`, `dev/common-changes.md` (a recipe for `rate`, `smoothMs`, `bindingsOnly`, `blockMode`),
`dev/setup.md`, `dev/gotchas.md`, `reference/formats-and-versions.md`, `reference/baselines.md` (an I2 section) and
the architecture docs' modulation and control sections follow; the harness rerun is
`docs/measurements/engine-pi-i2/final/`, the changed renders `docs/measurements/engine-pi-i2/changed-renders.md`.

*Decided by the owner (2026-11-15):*
* The listening check passed for Glass Rain *Garden* and *Storm* and `factory/generative/ticks`; the other nine
  changed renders are 94 dB or more below full scale and need none. The flagship voice is not in the reference set
  and does not hold the retake.
* The golden check stays out of CI for now (decision 12 said "and of CI"): the fingerprints are made on darwin arm64
  and CI runs Linux x64. The docs say it runs by hand, in the gate for engine paths; BACKLOG T12.
* Presets against I1: the oscillator's buffered loop moves out of `process` in this step, the rest is accepted with
  this note (below). The `filter` node row is accepted with a note.

*Found:*
* **The preset slowdown** (review-performance; 108 of 309 rows more than 10% slower than I1 before the rework, the
  geometric mean 1.070, per voice 1.116, idle 1.003). Two causes. (A) An audio-rate parameter bound to a knob costs a
  voice about 0.1 µs a block (0.013 µs at block rate; fit over 45 presets, R² 0.92): `RunningTable.runAudio` calls
  `holdsStill` in every voice every block, a 128-frame scan of the knob's shared buffer (42 ns), plus the call chain;
  about +0.3 µs on a hat or shaker voice. Every table in shipped content is a single knob binding; no preset has a
  route or a `newest` boundary. (B) The larger part: I2's flagship and several example patches run nodes under
  parameter buffers, which I1's measured population never did, and V8 then compiles a node's in-loop buffered branch
  into the constant path of every instance in the process (the oscillator's `process` 45% slower in the profile; the
  unison stack, with no table at all, 5.98 → 6.92 µs per voice). So a preset's row depends on which presets share the
  process. The oscillator now branches once before its loop (`processVarying`, the filter's `processSampled`
  pattern), bit for bit (`oscillator.node.test.ts`, new: the buffered loop against the inline one handed each frame,
  with the `pitch` and `freq` inputs wired and across a change of path; it fails on a `bend = 1` mutant): presets 1.070 → **1.039**, rows more than 10% slower 108 → **19** (9 Factory, 6 Low Light,
  4 Glass Rain), one above 20% (`low-light/dust/per-voice` 1.209, 2.33 → 2.82 µs); per part held 1.038, chord 1.049,
  pattern 1.039, per voice 1.066, idle 1.003; the oscillator node row unchanged (an interleaved A/B, 2.00 against
  1.99). **Accepted** (the owner): the 19 rows, the stillness scan per voice (BACKLOG X9, extended) and the other
  sixteen nodes with the same loop shape (BACKLOG X13). The idle rows' 1.003 hides about +0.15 to +0.3 µs per idle
  track block from step 8's non-finite scans of the master, return and group boards, per engine, offset by block
  mode on heavy idle tracks. An interleaved bisect (files not kept) put the arrival at steps 4, 5 and 8.
* **The `filter` node row** 0.795 → 0.957 (1.20×), `filter/stereo` 1.20×: not the audio-rate flag (the node runner
  never reads `rate`; step 5 changed only the flag in `filter.node.ts`). The row switches between a fast mode (about
  0.80) and slow ones (about 0.90 and 0.98) from process to process; I1's own tree read 0.885 to 0.977 in six runs on
  2026-11-15. Cause not understood; **accepted** (the owner), left to BACKLOG X8's filter work. The other node rows
  above 1.1× (`follower`, `smooth`, `compare`, `controlDelay`, `perlin` 1.11) are the math rows that jump between two
  figures between runs, as I1's README records.
* **The flagship's render against the chains** differs by 0.175 at most (rms −46.5 dBFS), all of it the cutoff
  (review-correctness, hybrid patches: the level, pitch and pulse-width routes match the chains at −160 to −169 dBFS),
  for two designed reasons: the route clamps the cutoff at the parameter's 20 kHz top where the old CV input reached
  about 38 kHz at note onsets (old chains clamped at 20 kHz: −48.4 dBFS, the same peak), and the filter reads a
  parameter buffer at a 16-frame stretch's last frame and its `cutoff` input at the first (−51.0 dBFS; a filter fed a
  buffer led by 15 frames matches the input's path to −144 dB). In `patches.ts`, `changed-renders.md` and the
  baselines. The listening pair is `renders/flagship-listening/` (gitignored).
* The golden test can only read `docs/measurements/engine-pi-i2/` (`MANIFEST_FILE` is fixed): the listening pass
  against I0's set needs a switch or compares the WAVs directly. BACKLOG T13.
* Nothing pins the absolute sound of sample playback any more (an audio clip of a 44.1 kHz stereo file with loops,
  trims, fades and re-pitch, a sampler playing it, equal channels rendering like mono went with
  `old-projects.test.ts`); the golden set plays no sample. BACKLOG T14.
* `golden.test.ts`'s "1.5 dB fails settled" message test accepts the merged lowest band (`40–100 Hz`), which the new
  flagship names as the first of equals; the assertion is otherwise the same.

*Kept findings (fixed in the rework):* the docs said CI runs the golden check (verification.md, the golden test's
header); `setup.md` and `formats-and-versions.md` pointed at I0's manifest; "about 80 s" for a golden run that takes
27 to 36 s; a `smoothMs` line in common-changes contradicting the new recipe, and an `active` parameter that does not
exist; `GOLDEN_BLOCK_MODE=1` described as turning block mode off; "ramps across the next block"; the gotcha on old
projects' hashes, which nothing backs now; the measurements README blaming the filter row on the audio-rate flag and
the voice cost on the tables alone; round numbers in a `dev/` paragraph; `types.ts`' comments on `rate`, `smoothMs` and
`bindingsOnly`. Round 2 (the delta's review): the architecture docs said a CC reaching a parameter ramps across the block,
true at block rate only: an audio-rate parameter fed by a source that holds still through a block takes no buffer and
steps, so a cutoff swept by a 7-bit CC still steps (`runAudio`); a test the oscillator's split lacked (above); the
measurements INDEX row and four figures of the README.

*Left:*
* `docs/decisions/README.md` rows 196 and 200 (the flagship as chains; `old-projects.test.ts` guarding I1),
  ADR-0005's two mentions of the deleted tests, and `.claude/agents/senior-engineer.md`'s "equivalence" checks: for
  the landing review, edited in place.
* A gotcha or common-changes line for X13's trap (keep a node's buffered loop out of `process`), the senior's
  proposal: for the landing review.
* ADR-0004 rule 5 says a parameter expression reaches "no longer steps, because of the ramp": true at block rate;
  an audio-rate parameter (cutoff, frequency, detune, gain) fed by a CC steps at the block's start (`runAudio`, as
  the plan's Goal and decision 4 have it; `graphs-and-nodes.md` now says so). *Decided by the owner at landing
  (2026-11-15):* the rule is amended to say so, and a ramp for it is BACKLOG X14, for I3b.
* `oscillator.node.test.ts` checks the buffered loop against the inline one run a frame at a time; a fault in the
  inline loop that depends on the frame index is left to the golden renders and the other node tests.
* Nits in the measurements README: I1's executor ratios quoted from its run 1 against two-run means here
  (1.91, 3.96, 1.41, 1.18 on the mean); `follower` 1.37, not 1.38.

*Check:*
* Golden settled and stochastic against I0: the trial's fingerprints against I0's, 61 of 61 (49 sha256-identical);
  the 12 changed renders listed for the owner's listening check (`changed-renders.md`).
* Typecheck clean; `npm test` 347 files, 4328 passed, 7 skipped (4730 − 406 deleted + 4 new); link check clean;
  `npm run golden` 62 of 62 exact against the trial, `GOLDEN_EXACT=0` 62 of 62, block mode 61 of 61, after the
  rework.
* The allocation probe after the rework: *Drop* 1160.6, *steal* 79.3, *automation* 35.8, *no-notes* 0,
  *arrangement* 96.4, *session-audio* 32.0, *count-in* 0, *arp* 140.6, *routed* 0, *sets* 0, *newest* 0,
  *telemetry* 0, all 140 node rows 0, no collection.
* The harness against I1 (two runs, load 1.9 to 4.9 before and after each): scenes 1.020, none more than 10% slower;
  nodes 1.035; presets as above; the flagship 13.15 / 13.11 µs per voice a block, 27 µs under ADR-0015's 40; the
  modulated-parameter table as after step 3 (117 of 164 rows above 1.2×). What block mode saves per preset is step 7's
  (`docs/measurements/engine-pi-i2/block-mode/`).
* Every smoke group (266) and the audio specs (36), after the rework.

Commit `318c7ed`; the retake (the manifest and fingerprints at `318c7ed`, `--verify` 61 of 61, every WAV byte-identical to the trial's, golden 62 of 62) and this hash in the commit after it.
