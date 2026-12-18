---
status: done
date: 2026-12-04
shipped_in: architecture/graphs-and-nodes.md
note: "Done 2026-12-04 on feat/engine-pi (last commit 7163247; landed 2026-12-04; not merged to main, which happens once at the PI's end). Iteration 4b of the engine PI (BACKLOG X1): switching parts off (the power switch and bypass on every sound node, modulator, note effect and module use; module uses as scopes; dormancy for parts nothing listens to; sleep for effects whose input is silent; the four routing nodes; the note graph's switches that release what they made; the Note node writing only the outputs read). 6 of the 61 reference renders changed, all under -104 dBFS, and the references retaken. Numbers in reference/baselines.md and measurements/engine-pi-i4b/. The two reports beside it, REPORT-i4b-module-boundaries and REPORT-i4b-dormancy, are the analyses of steps 4 and 6."
---
# Plan: engine PI, I4b, switching parts off

Builds [ADR-0008](../../decisions/adr/0008-switching-parts-off.md) (`active` and `whenInactive`, bypass pairs, module
scopes, dormancy, sleep, the routing nodes) and the fields ADR-0005 lists for it (`generator`, `sideEffects`, `bypass`,
`fadeMs`, `wake`, `latencySamples`, `tailSeconds` at runtime), on [I4a](PLAN-engine-pi-i4a-life-cycle.md)'s
plans in the commands and installs by identity (EG14, EG20's first half). The second half of the report's I4. The UI
gets a coarse proposal, refined in the review after the PI.

## Goal

When I4b is done:

* Every node that makes or processes sound, modulation or notes, and every module use, has an `active` switch (decision
  25 names the nodes that have none): a parameter the registry generates, stored in `params.active` once it is set
  (absent is on), carried by snapshots, presets, morphs, automation and MIDI like any other, with a socket that takes
  bindings only. `whenInactive` (`off`, or `bypass` where pairs exist) is a field of the node and of the use, and part
  of the graph's structure. `PatchNode.bypassed` is gone.
* A switch is read at a block's end and takes effect from the next block's start with a 5 ms fade (or the node's
  `fadeMs`). A part switched off when a voice starts is silent, and is not run, from the voice's first frame. A part
  that is not running costs nothing: it outputs silence on audio and 0 on a route, and holds its last
  value on a binding (ADR-0008 rule 5). A bypassed node passes each declared pair from input to output, delayed by its
  `latencySamples`. A node that wakes after an absence longer than its tail is `reset()` first; a node that
  keeps its input in its state and has an audio input wired is reset at every wake from dormancy, its inputs in over
  one fade.
* A module use is a scope: switched off, everything inside is inactive at any depth; bypassed, its definition's pairs
  (or the default pair) pass from its inputs to its outputs, delayed by the latency along the inner path. Two uses of
  one module switch independently, and an outer bypass overrides inner switches. A use's `active` is a control target.
* Note effects and note modules switch with the same two fields: a toggle is a value and no longer restarts the note
  graph, and what a switched note part generated gets its note-offs.
* The engine skips what is not needed: backward (nothing running listens), forward (nothing arrives, the tail has
  passed), per stage and per voice copy, recomputed in the worklet from the plan's reader and feeder lists when a switch
  or a choice changes. A node that no sink, no `sideEffects` node and no switch of a heard part reads does not run.
* Effects in shared and insert stages sleep once their input has been silent (below −100 dBFS) for longer than the tail
  their held values declare, and wake at the first block whose input is not silent; silence travels as a flag on
  buffers.
* *Audio selector*, *Audio router*, *Crossfader* and *Audio switch* in the *Routing* category, with a crossfade, whose
  unselected branches go dormant.
* The patcher has a power control in the node and module-use header, and draws inactive, bypassed, dormant and sleeping
  parts with round 13a's `data-power` looks, fed by a per-node state in the status of the graph being watched.
* An output the plan leaves unread is marked in `NodeIO`, and the Note node skips it (BACKLOG X23); the preset rows X23
  names are profiled.

Exit criteria (the report's I4 row, its O4 half): a disabled or dormant branch measures 0 µs (within the harness's
floor against the same patch without the branch); switching on, off and bypass is click-free (the largest second
difference under −60 dBFS on I4a's 110 Hz sine at −20 dBFS); an idle effect sleeps after its tail and wakes without a
click; an idle reverb return sleeps and wakes; velocity layers switch per voice with no click, and two voices on
different layers each run only their own, from each voice's first frame (the note-on block of a voice whose other layers
are switched off costs what the same voice without them does, within the floor); a selector's unselected branches are
dormant; a bypassed module with latency inside stays aligned with a parallel dry path; an off module's
binding sources hold their value and its route sources fall to 0; a note module switched off or bypassed while notes
sound leaves none hanging; two uses of one module switch independently and an outer bypass overrides inner switches; an
indicator keeps its source awake, and goes dark inside an off module; a patch with every part active renders bit for
bit as it does at I4a (golden exact through step 6); no scene and no preset more than 10% slower than I4a's baseline
without a note.

Not I4b's work: muted-track suspension (P2's product question, outside the PI); a track's live CPU share in the UI
(ADR-0008 rule 22, after the PI); latency compensation between parallel paths that are both running (a graph has none;
I4b keeps a bypass in line with the path it replaces, nothing more); the unison fast path (`unisonScope`); a press as
an event (X3); the routed cutoff's 128-frame table under an 8-frame stride (X20's second half, decision 22); the
note graph's sort moving off the worklet (decision 291 stands).

## Inventory

At e86b154. Three read-only sweeps of `src/` and the docs, 2026-11-22.

**The contract's fields.** `NodeDefinition` (`dsp/types.ts` 243 to 334) declares every field ADR-0005 lists. Of the
71 definitions, 10 are `generator` (sampler, MIDI CC, comb, Perlin, LFO, noise, Note, Geiger, random, oscillator), 7
`sideEffects` (the three indicators, *Track audio*, *Track out*, *Output*, *Send*), 7 declare `tailSeconds` (comb,
ping-pong, EQ, envelope, filter, reverb, delay) and 2 `gapSeconds` (delay, ping-pong); 14 declare `buildUnits`. None
declares `bypass`, `fadeMs`, `wake` or `latencySamples`, and no node sets `DspNode.silent`. Readers: `generator` only
in `inputOnlyBuffers` (`instrument/stage-build.ts` 57), `sideEffects` only as a root of `markHeard` (`plan.ts` 545), a
tail or a gap only as "keeps its input in its state" for I4a's input fades (`keepsInput`, `install-match.ts` 157) and
in the bounce's `declaresGap`; `nodeTailSeconds` (`engine/tail.ts` 50) has only tests for callers, and passes stored
values (X20). `reset()` is called by `resetStage` (`executor.ts` 220) on a steal and a voice reset; nothing calls it on
a wake. Every tail is declared down to −80 dB (`TAIL_LEVEL`, `dsp/nodes/tail.ts` 11), and `reverbTailSeconds` builds
arrays as it runs (`reverb-tank.ts` 161). Every wire of a sound graph is `kind: 'audio'`; a port's `carries` tells audio
from a value, a gate, a trigger or a pitch.

**Parameters.** Every definition passes through one line, `registry.ts` 123 (`documented(d, nodeDocs[d.type])`); nothing
appends a parameter to every definition today. Note effects have their own registry (`notefx/registry.ts` 23). A
parameter's index is its place in `params`; patches store values by id (`plan.ts` 475) and nodes read by their own index
constants, so a parameter appended last moves no index. Appending one adds, per node, a value, a latch count, a
smoothing time and an automation buffer of 128 floats for every parameter without a table (`plan.ts` 479; X6 counts the
cost); the value and the latch count are there once per running copy (voice and lane), and `Automation.addNode` makes a
target and a ramp for each unwired parameter (`automation.ts` 246). There is no `hidden` flag on `ParamSpec`; the
property editor shows every row (`property-rows.ts` 28). A boolean is `step 1`, `0..1` (`isBoolean`, `plan.ts` 273, which
does not look at options). Sockets are generated where they are used (`paramSockets`, `param-sockets.ts` 24): every parameter that
is not an option, not `socket: false`, not structural and not latched gets `param:<id>`, drawn last; unwired sockets are
hidden unless the card's or the toolbar's Sockets toggle is on (`visible-shape.ts`). A `mainInput` socket is drawn with
the inputs and always shown, and a definition with `paramSockets: false` has no sockets at all: the control, the XY pad,
the selector, *MIDI CC* and the three indicators.

**What else walks every parameter of a definition.** Beyond the property rows, the sockets, the four fill sites and the
control targets:

* `randomizeParams` rolls every unbound parameter of a node that is no panel control (`patch/randomize.ts` 45), and
  *Mutate* with it.
* A wire dropped on a card falls back to the first socket that fits (`targetInput`, `ui/patcher/wire-drop.ts` 13).
* A panel node's parameters outside a fixed list per `panelKind` count as configuration: not automatable and not in
  snapshots (`control/resolve.ts` 72).
* A snapshot captures every available target, default or not (`captureSnapshot`, `preset/snapshots.ts` 20), up to 4096
  entries, and `morphSnapshots` refuses two snapshots whose targets differ (46).
* The library's validator compares each stored record with its sanitized form (`persistence/validate-library.ts` 12),
  so a parameter the sanitizer fills makes every record saved before it invalid; `division` is left unfilled for this
  reason (`sanitize-patch.ts` 31).
* The harness makes a modulation row per numeric parameter of every type (`tests/harness/cpu-modulation.ts`,
  `cpu-build-slices.ts`), and the allocation probe sweeps a graph's first sweepable parameter (`alloc.ts` 535).
* The lane picker, the automation editor, *Add control* and *Ports & knobs* list every target, socket or parameter; the
  canvas shows a card's Sockets toggle when the shape has any socket (`PatchCanvas.tsx` 221).
* About fourteen test files pin exact parameter, socket or target lists.

**The plan.** `PlanNode` (`plan.ts` 105 to 158) holds its setups, input and output buffer indices (−1 unconnected),
sums, tables, values, latches, smoothing, automation buffers, `sink`, `blockMode`, I4a's `wiring` and `heard`.
Buffers (`pool.ts` 37) are laid out one after another, never shared between two nodes, in a `graph`, `voice` or `lanes`
region; a voice copy's index is `voice × lanes + lane`. The plan holds **no reader or feeder lists**: `markHeard`
(525 to 555), `blockModeNodes` (310), `inputOnlyBuffers` and `steadyBuffers` (`install-match.ts` 188) each walk the
wiring on the fly. `heard` is a path to a sink or a `sideEffects` node, across the voice→shared boundaries. An
instrument's plan has its global, voice and shared stages, the `sum` and `newest` boundaries, the voice sum and the
mix; an insert graph's plan (`compileGraphPlan`, 633) one stage. A binding is a wire into `param:x` without
`role: 'route'`; a bound parameter ignores its stored value, `setParam` and curves; a route has a depth and a shape, and
a `bindingsOnly` parameter takes none (446).

**The executor.** `runStage` (`executor.ts` 351 to 399) runs each node in order: its sums (the target cleared, then
summed), its tables, `process` for each instance (with `fadeIos` swapped in while an install fades its inputs, 386), the
latch counts cleared, the tables committed, the curve ends held. Nodes overwrite their outputs; the executor never
clears one, and no buffer carries a flag. A node's `ios` are not its only views of what it reads: each sum and each
table holds its own views of its sources (`executor.ts` 72, `param-table.ts` 114). The only skip that exists is a whole
voice (`if (!voice.active) continue`, `instrument.ts` 504). A voice ends after 50 ms below 1e-4 or 10 s released
(`voice.ts` 43 to 47, `checkFinished` 573). Block mode runs one frame a block for modulators, controls and pure math
whose readers are block rate.

**Fades that exist.** I4a's input fades (`fadeInputs`, `executor.ts` 244: a linear gain one step a frame, scratch views
because a source's view is shared), the duck (`engine/duck.ts`: a linear 5 ms gain on a graph's output, and on what its
*Send* nodes hand out), the steal's 3 ms fade (`voice.ts` 49), the lanes' 10 ms gain ramps (`lanes.ts` 44). The 5 ms
constant is `INSTALL_FADE_SECONDS` (`stage-build.ts` 178), which `DUCK_SECONDS` reuses.

**Modules and flattening.** `ModuleDefinition` is `{ id, name, patch, inputs, outputs, knobs }`
(`patch/module-types.ts` 27); a use is a `PatchNode` with `type: 'module'`, whose sparse `params` hold knob values
(`innerNode:param`) and inner control values. `flattenPatch` (`patch/flatten.ts` 93) expands the first use until none
is left (`MAX_EXPANSIONS` 1000), prefixing ids with `<use id>/`, re-pointing outer wires at the inner `PortRef`s and
writing knob values into the inner nodes; it returns a plain `Patch`, the same object when there is no use (which
`diff-project.ts` 87 relies on). It copies a use's `bypassed` onto every inner node (60), which nothing exercises, and
drops a wire into a port of a use that the definition does not list (68).
It has 31 call sites in 16 files outside the tests, 30 in 15 test files. Note modules exist (a module whose nodes
include a note node, `moduleDomain`, `node-shape.ts` 137) and flatten through `engineNoteGraph` (`patch/bake.ts` 22),
which also bakes the helper nodes' values into the note nodes and drops them; no shipped content uses one.

**`bypassed` today.** Works for the six note effects with one notes input and one notes output
(`NodeShape.bypassable`, `node-shape.ts` 231). It is in the note graph's `structureOf` (`notefx/graph.ts` 118) and in
`behaviourOf` (`diff-project.ts` 129), so a toggle sends `track/setNoteGraph`, `sync` makes every processor again,
the graph prepends an unscoped all-off and the engine ends the notes of the track and of every track that taps it
(`engine.ts` 732, `track-runtime.ts` 258). While bypassed a processor is `reset()` every range and the feed passes with
its identities (`graph.ts` 314). The sanitizer keeps `bypassed` only where the shape is bypassable
(`sanitize-patch.ts` 146): never on a sound node or a use. Edits: `setNodeBypassed` (`patch/edit.ts` 132), the action
`nodes.bypass` (`state/actions/nodes.ts` 84; no key), the property editor's checkbox (`PropertyEditor.tsx` 200), the
card's `nodeBypassed` class (`NodeView.tsx` 92). No shipped content sets it.

**Signatures.** `assetSignature` (`preset/assets.ts` 51) signs the unflattened graph, each node with a `bypassed` slot
(54), each module as `[id, inputs, outputs, knobs, shape(patch)]`, and no use's params. `graphShape`
(`library/clips.ts` 13) signs the flat graph, slot 2 of each node's tuple `bypassed ?? false`, which the validator
requires to be a boolean (`signature-migration.ts` 51). Both also sign, as `config`, every stored parameter of a
control, a switch and a selector but its value (`value`, `x`, `y`, `on`, `index`), so a parameter stored on one of
those moves its signature. 272 signatures are pinned (`library/fixtures/shipped-signatures.json`),
and three persistence fixtures hold `"bypassed":false` inside stored strings. Both functions say their shape holds
"until I6's bump".

**Commands, values and targets.** The sound graph's `structureOf` (`diff-project.ts` 28) signs each node's id, type,
channels, track, tuning and structural values, and each wire; any other value goes out as `track/setParam` or
`master/setParam` on the flat id (`outer/use/inner`). A use's own parameters have no address: the engine never sees the
use. `ControlTarget` (`control/types.ts` 11) keys a value by the path of uses and the inner node's parameter;
`collectTargets` (`control/resolve.ts` 82) emits no target for a use itself and `resolveControlTarget` refuses one
(61). Interpolation is `hold` for options, switches, selectors and rebuilds, `linear` for everything else, a plain
boolean included, which then flips at the midpoint through rounding (`resolve.ts` 79; `preset/snapshots.ts` 53). The
sanitizer drops a parameter its shape does not list (`sanitizeParams`, 27), on nodes and uses alike, and keeps only the
module fields it knows (`sanitize-modules.ts` 39): `params.active` and a `bypass` list would be dropped today. Four
sites fill a node's parameters from its shape (`defaultParams`, `noteGraphFrom`, the examples' `patchOf`,
`sanitizeParams`); a new use starts with `params: {}`. A set on an id the engine does not know is ignored without an
error (`automation.ts` 553, `notefx/graph.ts` 186).

**The note graph.** Its ten node types are two sources (*Clip notes*, *Track notes*), the sink (*Note out*) and seven
effects. `NoteProcessor` (`notefx/types.ts` 21) has `processIn`, `process`, `processAll`, `reset` and no release. Each
processor keeps its state in typed tables since I4a: the arpeggiator its held notes and pending notes, the echo its
pending notes, the mapping effects (transpose, scale lock, chord, velocity) their sounding notes and what each mapped
to, *Range split* the branch of each note, the merger its routed and unidentified notes. Each ends its state only on an
all-off row of its input. A scope is a source and a channel (`note-identity.ts` 30); a child's path is a one-way 64-bit
hash mixed with the node's index in the spec (`graph.ts` 38, 207), so no cancel can reach the notes of one node or one
module. Note effects' parameters have sockets; their bindings are baked into values by `engineNoteGraph`, live only
through `NoteControlGraph` when a note-graph lane exists.

**The UI hooks.** `data-power` (`off`, `bypass`, `dormant`, `sleeping`) is styled in `ui/theme/base.css` 80 to 107 with
`--state-*` tokens and `--inactive-opacity` in the three themes; the icons `power`, `sleep`, `dormant` and `bypass`
are in `ui/shared/icon/icons.ts`. Only the gallery sets the attribute. A card's header (`NodeView.tsx` 102 to 155) has
the title, the tags, the sockets toggle and the remove button. The module editor (`ModuleBar.tsx`, the *Ports & knobs*
panel `ModuleInterface.tsx` 65) lists inner ports and parameters to expose. The status (`engine/status.ts` 12) carries
peaks, readouts, the non-finite count and the watched parameters' effective values (`engine/watchParams`), and no
per-node state; `Engine.building` is read by tests and tools only.

**Measures and tests.** The harness (`tests/harness/cpu.ts`, `cpu-presets.ts`, `cpu-nodes.ts`) times scenes, presets
with the flagship, unison and 80-node reference voices, and nodes in isolation; `cpu-modulation.ts` times one node
inside an insert graph (*Track in*, the node, *Track out*) against the empty graph, which the 0 µs pairs can build on.
The allocation probe's scenes are in `tests/harness/alloc.ts`, new rows appended last. Golden: 61 renders against
`docs/measurements/engine-pi-i4a` (`EXACT_TOLERANCE` 1e-6, settled 1 dB). The click measure is a local helper in each
test (`secondDifference`, `install-by-identity.test.ts` 55; `largestSecondDifference`, `steal.test.ts` 58), with the
bounds and method in `dev/verification.md`. The worklet trace has the activities `interactive`, `steady`,
`arrangement`, `swap` and `held`.

**Left for I4b by earlier iterations.** BACKLOG X20 (tails from held values, for sleep and wake) and X23 (the 43 preset
rows; unread outputs, decision 260); ADR-0010 rule 1 (the plan carries the static dormancy that wiring and `active`
imply); I4a's note that `NoteGraph.sync` keeps its rule until I4b changes what counts as structural there; X27's two
install items on `heard` (an unwired *Track audio* and a path only an indicator reads both duck), which this plan's
reader lists make cheap to revisit but does not change.

## Design

### `active` and `whenInactive`

* **`active` is a parameter the registries append** (decision 1) to every definition that has a switch: the sound
  registry after `documented` at `registry.ts` 123, the note registry the same way. It is `{ id: 'active', label:
  'Active', min 0, max 1, step 1, default 1, bindingsOnly, smoothMs: 0, rate: 'block' }` with its description,
  documented once. So the sockets, the control and automation targets, presets, snapshots, morphs, MIDI learn and
  `track/setParam` carry it with no second path. The node never reads it: the compiler takes it out of the node's tables
  and automation buffers and compiles a **switch** per node (its stored value, its bindings' sources, a curve's last
  frame), which the engine reads at block edges. A use's shape gains the same parameter beside its knobs.
* **Which definitions have a switch** (decision 25): the ones that make or process sound, modulation or notes, which are
  the categories *Sources*, *Modulation*, *Analysis*, *Filters* and *Effects*, the *Routing* nodes that are not an end
  of a graph (*Send*, *Track audio*, *Downmix* and the four new ones) and the seven note effects. None for *Controls*,
  *Indicators*, *Math* and *Logic*, nor for the ends where a graph meets what is outside it: *Note*, *MIDI CC*,
  *Output*, *Track in*, *Track out*, *Return in*, *Group in*, *Master in*, and a note graph's two sources and its sink.
  Those cost a frame a block or nothing once dormancy runs, and a switch on an end would silence a track by a wire or
  strand the notes behind an off source. One function of the registry says which (`switchable`), and everything else
  asks the shape: a node with `active` in its shape has a power control, a socket and a target.
* **It is stored once it is set and never filled**: absent is on, for a node as for a use. The four fill sites leave it
  out, as `sanitizeParams` leaves `division` out, and the sanitizer keeps it where the file has it. So a file, a library
  record (which the validator compares with its sanitized form) and a pinned signature from before I4b stay as they are.
* **What walks every parameter treats it as a switch, not a knob.** `randomizeParams` and *Mutate* skip it before they
  draw, so every seed's result stays; a dropped wire's fallback socket is never `param:active`; the harness's rows per
  parameter and the probe's sweeps skip it, so their rows stay the baseline's; the property rows do not show it (the
  header's control stands for it). The lane picker, the automation editor, *Add control* and *Ports & knobs* list it as
  they list any target.
* **Snapshots.** A snapshot captures every target, so one taken after I4b holds an `active` entry for each switch that
  one from before lacks. `morphSnapshots` reads an `active` entry missing on one side as on, so the two still morph.
* **Booleans hold at a morph's midpoint by rule**: `resolve.ts` 79 gives every boolean `hold`, not only `active`, so
  a boolean no longer flips through rounding.
* **`whenInactive?: 'bypass'`** on `PatchNode` (nodes and uses; absent is `off`), offered only where pairs exist. It is
  structure: in `structureOf` and in the signatures' `bypassed` slot (decision 15), and an install of a plan whose only
  change is a `whenInactive` keeps every node and does not duck (below, "Installs"). `bypassed` goes from the type, the
  sanitizer (dropped, no reader: ADR-0002, decision 21), the builders, the signatures' wording and the UI in step 1,
  and from the note graph in step 5. In between the note graph's own spec keeps its `bypassed` field, filled by
  `engineNoteGraph` from the new model (below, "Note effects and note modules").
* **A use's `active` is a control target**: a graph target whose `nodeId` is the use, `nodeType: 'module'`, `paramId:
  'active'`, its value in the use's params (an empty path) or in `controlValues` (inside other uses). The engine finds a
  use by its flat id among the plan's scopes, so `track/setParam`, automation and MIDI reach it as they reach a node.
  An inner node's or inner use's `active` can be exposed as a knob of the outer module like any parameter (ADR-0008
  rule 18).

### When a switch takes effect, and the fade

* **At the next block's start** (decision 2). The engine reads every switch at a block's end (a binding's last frame
  above 0.5, a curve's last frame, the stored value) and every routing node's live ports (below), works the states out,
  and applies them from the next block's start, where the fades begin and the masks already account for them. A
  consumer never reads a producer that was still asleep, and a switch is up to one block (2.7 ms) late.
* **A part switched off is off from the first frame.** A voice that starts from silence, a stage's first block and a
  node an install made new have no block before them to read a switch in. There the engine reads each switch as it
  reaches the node or the scope in the stage's order: the stored value, a curve's first frame, or frame 0 of its
  bindings' sources, which the order puts before it (a binding is a wire of the patch; for a use's socket see "Module
  uses as scopes"). A part that reads off is skipped in that block, with no fade, and leaves what an off part leaves;
  one that reads bypass passes its pairs from frame 0. So the wrong velocity layer is never heard and never run, and
  a note-on costs the layers that sound.
* **The states the engine works out take one block.** Dormancy and the routing nodes' live ports need a block's values,
  so in such a first block every part that is not switched off runs (but a node no sink reads, which never does),
  and the masks apply from the second. A routing
  node reads its choice from frame 0 itself, so a branch it does not select runs for one block and is not heard.
* A voice that starts again while it sounds (a mono note change) is no first block: its switches go on at block edges,
  with their fades.
* **The fade** is a raised cosine over `fadeMs` (5 by default, 0 to 20), so its gain has no corner where it starts or
  ends, at the **outermost switched unit** (decision 3): a node fades its own outputs; a use fades at its boundary
  outputs while its inner nodes run on to the fade's end, and no node inside it fades its outputs again. Fading off, the
  outputs go from the processed signal to what the part leaves behind (silence, or the bypass source); fading
  on, the node runs from the block's start (after a reset if the wake rule asks) and the outputs come up from what it
  left. A node that keeps its input in its state (it declares a tail or a gap) and has an audio input wired fades its
  inputs, then its outputs, switching off, and its outputs, then its inputs, switching on: two fades, so what froze in
  it ends in silence and a signal through it passes one fade. Into bypass the two fades go the other way: its outputs
  crossfade to the bypass first while its input runs, then its inputs fade, unheard; out of bypass its inputs come up
  first, unheard, then its outputs crossfade back, so the dry signal passes one crossfade. A switch reversed mid-fade
  turns the fade round from its level, its speed turning round over a sixteenth of the fade so the gain's slope stays
  continuous (the duck turns round from its level too, but linearly, with a corner). A part stops computing only after
  its fade. What is heard fading when a use switches is its boundary; a node inside it that keeps its input in its
  state and has an audio input wired fades its inputs, unheard, in the order given for a node's switch, so the use
  takes two fades as that node would. A node that hands what it reads out of the graph as it runs (a *Send*) has no
  output to fade: it fades its input with the switch's fade, its own or a use's around it, so what it sends fades and
  stops with the switch.
* **Waking** (ADR-0008 rule 6): a node that has not run for longer than its tail, worked out from its held values when
  it stopped (decision 13), is `reset()` before its first block; `wake: 'reset'` resets it always; otherwise it resumes
  where it froze. A node with no declared tail resumes. (A wake from dormancy: see "Dormancy".)

### What a part that is not running leaves behind

* Each output buffer has a state per stage copy, kept beside the pool: **running**, **leaving** (its producer is fading
  off) or **silent** (cleared once, all zeros). A part that stops clears its outputs once and marks them silent; a node
  that runs marks its outputs running; nothing else writes them while they are silent.
* A running reader follows ADR-0008 rule 5 by that state (a reader that is not running reads nothing, and follows its
  source again when both wake): an audio input reads the buffer (silence); a **route** reads the buffer
  (0, so the target falls to its base, and a ramp to 0 during the fade); a **binding** holds the value its table read
  last before the producer began leaving, and goes back to the source over one fade, on the fade's curve, once the
  source runs at full level. A binding that has read nothing of its source (a part off from its voice's first frame, a
  reader's first block, a binding a build made) holds the stored value while the source is not at full level: there is
  no last value, and the one a reused voice still holds is the last note's.
* A bypassed node's paired output carries the pair's input and is **running** for its readers; its unpaired outputs are
  silent.

### Bypass pairs and latency

* **Which nodes declare pairs** (decision 7): every sound node with one main audio input and one main audio output:
  gain, filter, comb, delay, reverb, EQ, pan, width, ping-pong, *Downmix*, and the compressor's `in`→`out` (its
  sidechain and its `gr` output unpaired). Note effects with one notes input and one notes output pair them, as
  `bypassable` does today. A pair whose widths differ (*Pan*'s mono in and stereo out, *Downmix*'s) passes through the
  downmix table (ADR-0006).
* **Latency.** A bypassed node's pair is delayed by its `latencySamples(setup)`: a delay line per pair, allocated with
  the node when the latency is above 0 (no shipped node has one; the tests declare a node with 64 samples). With no
  latency the pass is a copy of the input's channels into the output, one `set` per channel per block.
* **The fade** into bypass mixes the processed output down and the pair's source up over `fadeMs`; out of bypass the
  other way.

### Module uses as scopes

* **Scopes beside the flat patch** (decision 4). A second function, `flattenScopes(patch, modules)`, returns the flat
  patch exactly as `flattenPatch` does and, beside it, the scopes: for each use its flat id path, its `active` value and
  the wires into its socket, its `whenInactive`, its ports' inner ends and the outer sources of its inputs, and its
  pairs. Membership is the id prefix. `flattenPatch` and its 31 callers do not change; `diffProject` and
  `engineNoteGraph` call the new function.
* **A use's socket wires.** `flattenPatch` drops a wire into a use's `param:active`, since the definition lists no
  such port; `flattenScopes` returns it, and the compiler takes it as it takes a node's switch binding: its source is
  read by the engine (below, "Dormancy") and sorted before the use's inner nodes, by an edge of the sort from the
  source to each of them. No patch has such a wire today, so the order of every existing plan stays. Across stages a
  switch's binding follows a parameter binding's rules (a shared part reads the newest voice's copy).
* **Boundary points** are records of the plan, not nodes: each inner output a use's output port exposes, with the node
  writing it and the pairs that pass to it (ports of one use on one inner output are one point: the definition gives
  them one pairing, below). **A point's buffer always holds what the readers outside the use read.** Right after its
  producer's turn, run or skipped, each use on it that is not plainly active treats the buffer as a node treats its
  own output in steps 2 and 3: the fade in place, the crossfade to the bypass source in place, one clear when it stops
  with silence for its leftover, the pass written into it each block while it is bypassed. Nested uses on one inner
  output go innermost first, each on what the one inside it left. So every read from outside the use (a reader's
  inputs, its sums' sources, its tables' bindings and routes, a fade's scratch, a pair's input, the stage's reads at
  the block's end, the voice sum, the voice→shared boundaries, a voice reading the global stage, the mix) reads the
  buffer as it is: no second signal, no load before a reader, no buffer added, and a reader's sum leaves out a point
  that is silent as it leaves out an off node's output. While every use on a point is plainly active nothing is done
  (a byte per producer of a point and per node inside a use checked). A point has a state per stage copy, what its
  buffer holds: what its producer wrote, a boundary's frames, or silence. A copy a build made starts as "to be worked
  out", so an install carries nothing for it.
* **One switch.** A use's switch is a node's: the same states, the same fade (its gains worked out once a block,
  applied to a node's outputs or to a use's points, then moved on), the same leftover and its fade at a `whenInactive`
  install, the same first read, wake and stop. Nothing of a use's state is kept a second time beside its switch.
* **A reader inside the use** that reads one of its points (a member wired from the inner output the port exposes: a
  static list per point, empty for every use of the shipped content) is the one exception, and only while the use
  fades. The frames the buffer held before the use's fade are kept in a scratch of the point and swapped in around
  that reader's turn (run, or skipped with a latency line to feed), so it reads what its producer wrote and the use
  fades once, at its boundary. A pair of an inner use that passes from the buffer is such a reader, at the turn of the
  node whose output it passes to. With nested uses a reader takes the frames from before the fade of the innermost use
  it is inside of. A read the swap does not cover (the stage's reads at the block's end) takes the faded frames:
  a node inside whose switch is bound to the point can switch up to a fade and a block early going off, or late coming
  on, and then takes its own fade, a level difference with no click. In a later stage there is no swap: one signal crosses a stage boundary, the one the outside
  reads, so a member there that reads the point passes the use's fade twice, for the fade's length.
* **The inside of an off use is off, by membership.** When a use stops (its fade is down, or it reads off in a first
  block) every node inside it stops, whatever its own switch says and whether it has one, and every buffer a member
  writes is cleared once; rule 5 then holds for each reader as for an off node's outputs. A member's latency line (a
  node inside, bypassed by its own switch) takes the inner input fade on its whole input while the use fades, and is
  fed silence while the use is off. The use's own pairs' lines are fed while it runs, as a node's.
* **What leaves the graph from inside a use** is the leaving node's business, not a boundary on a shared buffer. A
  *Send* fades its input with the switch's fade, its own and each use's around it, through the scratch a node's input
  fade uses, and sends nothing while it or a use around it is off (a bypassed use too: the *Send* is inside). A sink
  inside a use gives the mix its input through the fade of each use around it: in place where the buffer is the sink's
  alone (a member writes it and nothing else reads it), else through a buffer of its own that the mix reads in its
  place (added after every other; the input copied while the uses run plainly, faded while one fades, silent while one
  is off), so the other readers of the input read it untouched.
* **A pair is passed per stage part of its use.** Where the pair's input and the node writing its output are in one
  stage, the pair is read where its output is written, from the outer sources of the input as that stage's plan has
  them (one in place; several summed into a buffer of the output's width, the only buffer a pair adds). It adds no wire
  of the sort: the inner path the definition requires (below) puts the sources before the output's producer. Where the
  inner path crosses stages (a voice filter into a shared delay), each stage part passes on what it is given: the
  first passes the input into the buffer the path crosses on, the boundary the flat plan has there carries it over (the
  voice sum adds the voices' dry signals), and the next passes the boundary's target on, to the output in the last.
  Where several inner buffers cross, the first in the plan's order on a path from the input to the output carries the
  pair and the others are silent, as an off use's are. Each part delays by its share of the pair's latency (the longest
  inner path to the crossing buffer, then the rest), and the parts crossfade together when the use switches, as two
  bypassed nodes in series do. A crossing buffer that is also a point of the use with another pairing (exposed
  unpaired, or paired with another input) cannot carry the pair: in that graph the pair is not passed and its output is
  silent while the use is bypassed (`PlanScope.refused`).
* **Pairs belong to the definition** (ADR-0008 rule 14): `ModuleDefinition.bypass?: { input, output }[]`, ports of the
  same transport, sanitized against the ports, signed only when present. A module with exactly one audio input and one
  audio output, or one notes input and one notes output, has that pair by default. **A pair needs an inner path**:
  signal wires between the module's nodes, through the uses inside it, from the input's inner end (a signal input, not
  a parameter socket) to the node writing the output; one node that is both counts. **Ports on one inner output pair
  alike**: two output ports with the same inner end are both unpaired or both paired with the same inputs, counting
  the pairs that have a path; where they differ neither port has a pair.
  `bypassPairs`, the one function the shape, the patcher and `flattenScopes` read, gives a pair, declared or default,
  only where both hold, so a use offers bypass only where something passes (Low Light's `n_organ`, a pitch input and
  an audio output, has no pair). The file keeps what was declared: whether a pair holds can depend on another module's
  definition. The compiler works out each pair's latency as the largest sum of `latencySamples` along the inner paths
  from the paired input to the output, and delays the bypass by it.
* **Nesting** (rules 13 and 18). A node runs only if it and every use around it are active; an explicit off overrides
  `sideEffects`, so an indicator inside an off use goes dark. An outer bypass skips everything inside whatever the inner
  switches say; inner uses keep their own switches otherwise.
* **The bit-for-bit invariant.** With every use active, the plan's nodes, buffers and order are the flat patch's as at
  I4a, and the render is bit for bit the same. The buffers a use can add (a pair's sum of several outer sources, a
  sink's input of its own) come after every other and are added by no use of the shipped content.

### Note effects and note modules

* `active` and `whenInactive` on a note node are values to the note graph: `structureOf` drops `bypassed` and takes
  neither, so a switch is a `track/setNoteGraph` whose `sync` keeps every processor (the diff sends the whole spec on a
  value change, as it does now) and ends no note. A switch bound to a helper is live through `NoteControlGraph` as any
  note parameter is.
* **Off releases what the processor made** (decision 11). `NoteProcessor` gains `release(into, span)`, `into` one list
  per output: it writes a note-off at the span's start for every note it sounds and drops its pending notes (the
  arpeggiator, the echo, the mapping effects, *Range split*). While off it reads nothing and writes nothing. The sources
  and the sink have no switch (decision 25): an off source would pass no note-off on, and everything behind it would
  hang.
* **Bypass passes the input on**, after the same release. The node keeps a table of the notes it passed on while
  bypassed, and releases them when it switches back on or off, so a note-off that the processor would not recognise
  never strands a note. A key held across the switch is not struck again: it sounds again at its next press. An effect
  with more than one output (*Range split*) has no pair, so set to bypass it is off.
* **Note modules** take their scopes from `engineNoteGraph`: off, every note node inside releases and stops; bypassed,
  the use's output reads its paired input's feed, after the inner nodes have released. The sources and the sink are a
  graph's ends and are not stopped by a module around them, but nothing leaves a use that is not running, off or
  bypassed, except what its effects release as they stop and, bypassed, its pairs' feed. Its exits are its output
  points and a sink inside it. An output point that a source inside reaches without passing a note effect, and a sink
  inside for every feed that no effect inside the use releases (a source, or a node outside the use), keeps a table of
  the notes it passed while the use ran, ends them when the use stops running, and carries nothing from that feed
  until the use runs again; so a sink inside a use that is not running is silent but for the releases, as a sink
  inside a sound module is.
* **Until step 5 the note graph runs as it does today.** From step 1 `engineNoteGraph` sets the spec's `bypassed`
  (`NoteGraphSpec`, `notefx/graph.ts` 14) on a note effect whose `whenInactive` is `bypass` and whose `active`, as
  baked, is 0, and the note graph's `structureOf` and the diff's `behaviourOf` go on reading it. So through steps 1 to
  4 a note effect's bypass works as it does now (a toggle restarts the graph and ends the track's notes), and off
  without bypass does nothing on a note effect yet, as on a sound node at step 1. Step 5 takes the bridge and the
  field away with the behaviour they kept.

### Dormancy

* **Reader and feeder lists in the plan** (ADR-0010 rule 1's static part): per node, in compact typed arrays, the nodes
  that read any of its outputs (inputs, sums, a table's bindings and routes, across the voice→shared boundaries) and,
  for a node that can go forward dormant, the nodes that feed each of its audio inputs. A boundary point has no list of
  its own: its buffer is its producer's output, so its readers are its producer's, and each feed of a reader outside a
  use carries the uses it crosses. Compiled on the main thread with the plan.
* **A switch reads its sources.** `active` is out of the node's tables, which is where `markHeard` and the lists find a
  parameter's sources, so the compiler adds a switch's bindings to both. That reader is the engine: it runs while the
  scopes around the switched part run, whether the part itself is on, off or dormant. A compare node that feeds only
  an `active` socket is heard and stays awake while the part it switches is off, or the part could never come back.
* **Static backward dormancy** (decision 18): a node that is not `heard` (no path to a sink, a `sideEffects` node or a
  switch of a heard part in the plan) does not run, from its creation on, in every stage, the global one included
  (decision 5 leaves the global stage out of the walks, not of this). An unwired oscillator on the canvas costs
  nothing; its watched values stand still.
* **Backward** (rule 7): a node is dormant when every reader is off, dormant or bypassed around it, and it is not
  `sideEffects`. A reader that is not running still counts where it reads the node: a bypassed reader needs the inputs
  of its pairs, and an off one feeds its latency line from them. A route counts as a reader.
* **Forward** (rule 8, decision 17): a node with a switch and at least one wired audio input, neither a `generator`
  nor `sideEffects`, whose every wired audio input is fed only by parts that are not running (or by a routing node's
  unselected output) goes dormant once its tail from its held values has passed (worked out once, when its feeders
  stop; step 7 keeps it current as sleep's is, below). An audio input is a port that
  `carries: 'audio'`: every wire of a sound graph is `kind: 'audio'`, and a wire into a parameter socket, a gate, a
  trigger or a pitch input does not count, or a filter whose cutoff a running LFO moves would never stop after its
  oscillator did. That LFO then goes backward dormant. A node fed only by values (a control, math, logic) does not go
  forward dormant: it costs a frame a block in block mode, and a held value where its inputs changed would mislead.
  Nor does a node with an output that carries a value and has a reader (the follower, the level meter, the pitch
  detector, a compressor whose `gr` is wired): what it gives at rest need not be 0 nor reached when the audio has died
  away, and its cleared output would move its readers (a gate made of a meter would open by itself). Nor does a node
  whose tail reaches the 30 s cap (a long delay with high feedback): the capped figure is not its tail, and stopping at
  it would cut echoes that still sound. A node that was never fed still waits its tail out (the other velocity
  layer's switchless filter in a voice from silence runs 58 blocks): step 7's silent buffers are what can tell, and
  step 10 takes the case.
* **A node that keeps its input in its state wakes from dormancy empty** (the owner's call on
  [REPORT-i4b-dormancy](REPORT-i4b-dormancy.md), option C). It stops at once when it goes dormant, with no fade out;
  when it wakes it is `reset()`, whatever the absence, and takes its audio inputs in over one fade on the switch's
  curve, so nothing enters it as a step and nothing it held comes back displaced in time. A voice's start from silence is
  a first block and has no fade: a node that was dormant in the last block the voice rendered is reset there, by the
  one wake, any absence counted, and takes its input as a new voice's does (a fade there softened a pluck's attack by
  9 dB in its first 2 ms wherever the voice's last note had left the layer dormant; a voice restarted while it sounds
  is no such start). Every wake in a first block counts the absence as longer than any tail, a use read on there as a
  node's own switch read on there: the voice's clock stands still while it is idle, so the time since its last note
  says nothing. What that leaves: a free-running oscillator straight into a comb or a filter reset at the start
  enters it at its running phase, a tick the engine also has where such a node is switched by its own `active` (BACKLOG
  X29). Against the render without the walks, what the node held is missing after such a wake
  (a tail not yet built again); a loop that cancels itself in its steady state can be louder until it has filled
  (measured up to 9.5 dB for one loop time on a delay at mix 0.5). A node with a
  tail and no audio input (the envelope) keeps the wake rule as it is. The freeze and resume stay for the switch.
* **One state, one stop, one wake, one input gain.** A node's dormancy (whether it is dormant, its wake fade's level,
  its forward count's start) is kept where its switch's state is, in what an install shares with a kept node; a node
  with no switch has nothing to keep. One byte per node holds the reasons it does not take its turn (inside a use that
  is not running, dormant, not heard; asleep from step 7), tested once in `runStage`. Every reason stops a node through
  one function, which settles a fade of its own in flight, clears its outputs once and records when it last ran only if
  it ran since its last stop, and wakes it through one, when the last reason goes, which judges the wake rule once.
  A node's input gain is one product: every fade in force (an install's, a use's, the switch's, a wake's) multiplies
  in, and no pair of fades has a case of its own.
* **Per stage and per copy** (decision 6): a state byte per node per stage and, in the voice stage, per voice and lane
  copy, so a lane's own position or random value can switch. Dormancy runs in the voice, shared and insert stages and
  backward across the voice→shared boundary (a voice node read only by a shared node that is not running is dormant in
  every copy). The global stage's nodes run unless switched off themselves or unheard (decision 5 leaves the global
  stage out of the walks).
* **Recomputed** by a walk over the lists, backward then forward, at block edges where a switch, a routing node's live
  ports changed or a forward tail ended, at an install's adopt, and at a voice's second block. The walk
  allocates nothing; at rest a stage checks one counter. A plan with no switch binding, no routing node and no part stored off has one
  mask that never changes, and walks nothing at a note-on (a voice with a part stored off walks once at each note-on):
  that is every plan of the shipped content, whose one unheard
  node (Glass Rain's Mallet's unwired *Starts low*, in the global stage) is skipped from its creation, so its baseline
  says nothing of the walk. The harness times the walk itself (step 6): expected at a few microseconds for one voice's
  lanes of the flagship reference.
* **`runStage`** skips a node whose state is not running at the top of its loop (`executor.ts` 369): no sums, no
  tables, no `process`. A dormant node does not run; it keeps its latch counts for when it wakes (a node that
  keeps its input in its state is reset then).

### Sleep

* **Sleep and forward dormancy are one mechanism** (step 7; until it lands, step 6's feeder lists and forward count
  do the forward half as "Dormancy" describes). "Nothing arrives, and the tail has passed" is one statement: the
  buffers' silent state carries it, set by every part that stops and by the entry scans, and a node whose wired audio
  inputs are all silent counts its tail and stops, in every stage and copy. It wakes in the block its input is no
  longer silent, reset and with no fade, as the order reaches it.
* **The silent state keeps its cause** (the owner's call on 2026-11-28, where rules 8 and 9 met in the one mechanism: a
  filter whose input is silent while a running LFO moves its cutoff stops under rule 8 and never sleeps under rule 9).
  A silent buffer is *stopped* (its producer does not run: switched off, inside a use that is not running, dormant, not
  heard, or stopped by silence whose every cause was stopped) or *quiet* (an entry scan found it under the threshold,
  or its producer stopped by silence with a quiet buffer among its wired audio inputs: quiet wins over stopped). A node
  whose wired audio inputs are all silent follows rule 8 where every one is stopped (a table that moves does not keep
  it awake; it is *dormant*, nothing arrives) and rule 9 where one is quiet (a table that moved in the block keeps it
  awake; it is *sleeping*). The count, the tail kept current, the stop and the wake are the same for both.
* **A part stopped by silence keeps listening on everything it reads** (the owner's call on 2026-11-29). For the
  backward walk it is a reader like a running one, at its audio inputs (or what feeds it would stop too, and nothing
  could wake it) and at its parameters, `cv`, gate and pitch: nothing upstream is stopped because of it, so the LFO or
  envelope it reads is running in the block it wakes in. Stopped with it, a modulator came back a block after the
  wake, and an amplifier with its envelope on `cv` played a block of silence and stepped in. No walk follows a stop or
  a wake by silence. What it costs: a modulator read only by such a part runs on (step 10 measures it; a look-ahead
  that wakes the modulators first was the alternative, a second place deciding what wakes).
* **The count stands for ringing out**, so it starts again after an absence for another reason (the node's own switch,
  a use, backward dormancy): a node that froze rang nothing out meanwhile.
* **The count's deadline** (the owner's calls on 2026-11-29, settled in step 7's rework): the deadline is the count's start
  plus the longest tail the node's values have given since (worked out at the start and after each turn whose held
  values changed), so a tail turned down never cuts what is still sounding and a moving table cannot hold a node awake
  under rule 8. Under a quiet cause a turn in which a table moved keeps the node awake with no tail worked out, and the
  count starts again at the first turn that ends with its tables still. An audio-rate table moved where it handed the
  node a buffer, a block-rate one where its held value changed. A voice's start from silence clears what every node was
  fed: the voice ended below −80 dB.
* **Verify before stopping** (the owner's call on 2026-11-29, after three rounds of estimates found short): a node past
  its deadline whose last turn was a counted one stops only if that turn's output was under −80 dBFS on every frame of
  every output, else it runs on and asks again; a wrong tail can only delay a stop. Nothing stops by silence in a first
  block, nor in the block after an install (whose kept nodes hold new, zeroed buffers there).
* **The wake's fade follows backward dormancy**: a node that keeps its input takes rule 4's input fade when backward
  dormancy kept it from its turn in the block before the wake (its input may have run on, and a feeder that was
  dormant with it resumes mid-signal), and none when only silence held it then.
* **Where** (ADR-0008 rule 9): the entry scans in shared stages and insert graphs. Voices end by themselves after 50 ms below −80 dB,
  as now.
* **The detector** (decision 12) scans the stage's entries once a block for −100 dBFS (|x| below 1e-5 on every
  channel): *Track in*, *Return in*, *Group in*, *Master in* and the voice→shared boundaries' targets. Silence then
  travels as the buffers' silent state: a node with at least one wired audio input (`carries: 'audio'`, as for forward
  dormancy) whose wired audio inputs are all silent counts its silent frames, and after the tail its held values
  declare (decision 13) it stops, clears its outputs once and marks them silent. A node with no declared tail (a gain,
  a pan) stops at once.
* **The tail is kept current while the node counts**: worked out at the block its input fell silent, and again at any
  block in which one of the node's values changed (a set from outside, a curve, a table that moved). The count goes on
  against the newest tail, so a reverb whose decay is turned up while it rings out sleeps by the new decay and is not
  cut at the old one. The tail functions run on the audio thread from here on and allocate nothing; the reverb's is
  rewritten without its arrays.
* **Never**: generators, `sideEffects`, a tail of `Infinity`, or a node one of whose tables moved in the block (a
  parameter a moving source modulates; a knob bound and still does not keep it awake; decision 20).
* **Waking**: at a block whose entry scan finds sound the flags go and the node runs from that block's start, reset
  first (it stopped only after its tail had passed); no block late, since the scan comes before the stage.
* **What sleep cuts.** A tail is declared down to −80 dB below its input, so when a node sleeps what is left of its
  ring is at most that: −80 dBFS after a full-scale input, the level a voice already ends at, and lower after anything
  quieter. The −100 dBFS of the detector is the input's threshold, not a bound on the output. The renders move by that
  residue where an effect now sleeps (the returns' reverbs); step 7 lists them for the owner and the references are
  retaken (decision 23).

### The routing nodes

* *Audio selector* (eight inputs, one output; `index` 0 to 7; `fadeMs` 0 to 100, 5 by default), *Audio router* (one
  input, eight outputs; `index`; `fadeMs`), *Crossfader* (two inputs, one output; `position` 0 to 1, equal power),
  *Audio switch* (one input, one output; `on`; `fadeMs`). Lifted, in the *Routing* category, each with docs and a
  preview (decisions 8, 9 and 10). Their choice is a block parameter and can be bound, routed (the index rounds),
  automated or set per voice.
* **How a routing node tells the engine its choice** (decision 19): the instance exposes `live`, a bit mask of the
  input ports it reads and the output ports it writes this block, read at the block's end with the switches (in the
  block's last call, where an instrument splits a block at its note events). A node whose choice moved starts its
  crossfade one block later and reports both ports live from the block the change arrived, so the branch it fades to
  is running from the fade's first frame. An unwired port costs nothing. A lifted node's instances make the same
  choice in every channel; the engine reads the first one's `live`.
* **A routing node never stops by silence** (the owner's call on 2026-12-02): stopped, it could not read its choice,
  and what it chooses would never wake. Silence passes through it instead: an output it writes is as silent as the
  inputs it reads now. `NodeDefinition.routing` marks it at plan time.
* **`DspNode.silent` goes** (decision 26). No node sets it and nothing here reads it: silence is a state of the
  buffers, set by the entry scans and by the parts that stop.
* **The 50 ms rule**: a routing node whose choice has not held for 50 ms reports every wired port live, so CPU does not
  depend on a modulation's phase.
* They are distinct from the panel *Selector* and *Switch*, which output a value.

### Installs and switches

* `active` values and the switch states are values: an install carries them for kept nodes as I4a carries values
  (decision 281), and a kept node keeps its state (its switch's, and with it its dormancy, its wake fade and its counts), its byte
  of reasons derived again at the adopt: a kept part that is off stays off and does not run. A kept node the new plan does not hear stops by the one stop every reason shares. A node the install made new reads its switch as in a first block. The masks are recomputed by
  the ordinary walk at the adopt, from the kept nodes' states and the new plan's lists: a kept part that is dormant
  stays dormant through an install and nothing runs because an install happened; a voice that starts from silence
  afterwards starts as it would with no install. The walk at the adopt runs for the copies that sound; an install does
  nothing for a copy whose voice is idle, which is settled at its next start from silence.
* A plan whose only change is a `whenInactive` keeps every node; if the part is active nothing is heard and nothing
  ducks; if it is inactive, the change fades from the old leftover to the new one over `fadeMs`, like a switch. A use
  takes it as a node does, during its own fade too: its switch is a node's.
* A changed node that is inactive, by its own switch or a use's, in the running graph and in the new plan's values does
  not duck the install (it is not heard). Every node is built, inactive or not, so a switch never waits for a build.

### Outputs nothing reads (X23)

* `NodeIO` gains `read`, a `Uint8Array` with a 1 for each output the plan gives a reader (decision 14). The buffer is
  still there, so a node that ignores the flag stays correct. The Note node writes only its read outputs.
* A node the engine can stop for silence (`listensForSilence`) writes every output, read or not, and each has a buffer of
  its own: the check before the stop reads them all (ADR-0008 rule 8). Only the other nodes' unread outputs share one
  scratch buffer.
* The oscillator's copy of its unbuffered `waveform` and `detune` into its lanes, X23's other suspect, was measured and
  fixed. It cost the node time, but it causes none of X23's 43 rows
  ([x23-rows](../../measurements/engine-pi-i4b/x23-rows.md)).

### The patcher (coarse proposal)

* **The power control** in the header of every card whose shape has `active` (decision 25: a sound node, a modulator, a
  note effect, a module use; not a control, math, logic, an indicator or a graph's end): a click switches on and off; a
  right-click or a long press offers *Bypass* where pairs exist, which sets `whenInactive` and turns `active` off. With
  the socket wired the control shows the live state and does not toggle, as a driven parameter does. `nodes.bypass`
  covers every node with pairs; a `nodes.power` action toggles the selection. The property editor's *Bypass* checkbox
  goes; the `active` row is not shown (the control stands for it).
* **The looks**: `data-power` on the card: `off`, `bypass`, `dormant` (with a tooltip naming the cause: nothing listens,
  nothing arrives, not selected by *X*), `sleeping` (the moon). A routing node's card shows its choice. Fed by a
  per-node state in the status for the owner whose graph is open (decision 24), beside the watched parameters: a voice
  node shows the newest voice's state, and *dormant* when it is dormant in every sounding copy.
* **Modules**: the use's card has the same control; inside the module editor a banner says when the use being edited is
  off or bypassed; *Ports & knobs* lists the bypass pairs (the default shown, add and remove pairs of the same
  transport) with each pair's latency.

## Steps

Each step is a commit; the unit suite, the link check and `npm run golden` run before each. Steps 1 to 6 leave every
reference render exact (every shipped part is active; an unheard node's skip changes no sample). Step 7 moves renders by
what sleep cuts of a tail and lists them for the owner; the references are retaken at its end, so steps 8 to 11 have an
exact baseline. Every ADR sentence a decision row names is edited by the step that builds it.

1. **The model.** `active` appended by both registries to the definitions that have a switch (`switchable`, decision
   25), with its label and description, documented once; the use's `active`; never filled (the four fill sites leave it
   out, the sanitizer keeps it where the file has it); `whenInactive` on nodes and uses, in the sanitizer (`bypassed`
   dropped), in `structureOf` and the signatures' slot (decision 15); `ModuleDefinition.bypass` sanitized and signed
   when present; the use as a control target, booleans holding at the midpoint, a morph reading a missing `active` entry
   as on; what walks every parameter (*Randomize* and *Mutate*, a dropped wire's fallback, the harness's rows and the
   probe's sweeps skip it; the property rows do not show it; the tests that pin parameter, socket and target lists
   follow); `bypassed` gone from the type, the builders, the edits and the action (the property editor's checkbox becomes
   a temporary tri-state select until step 9). The note graph is not touched: its spec keeps `bypassed`, which
   `engineNoteGraph` now fills from `whenInactive` and the baked `active` (the bridge step 5 removes). The compiler takes
   `active` out of the node's tables and automation buffers and puts the switch in the plan, its bindings' sources
   counted as read (`markHeard`); the engine reads it and does nothing with it yet, and ignores a set on a use's
   `active`, which reaches it on the use's flat id, until step 4. ADR-0008 rule 1 and ADR-0005's line on `active` follow
   decisions 1 and 25.
   *Check:* a project from before I4b loads, saves and validates as it is: no `active` filled in, the library's
   validator passes its records, the 272 pinned signatures and the three fixtures hold; a project with `active` and
   `whenInactive` on nodes, uses and note effects saves and loads unchanged; a control, a math node, an indicator and
   each end of a graph have no `active` in their shape, no socket and no target; *Randomize* and *Mutate* give every
   seed the result they gave before; a wire dropped on a card is never bound to `param:active`; the harness's and the
   probe's row names are the baseline's; a snapshot from before morphs with one from after; a note effect set to bypass
   in the patcher still passes its notes on, and its toggle still restarts the graph (`notefx/graph.test.ts` and
   `engine/held-notes.test.ts` pass unedited); a use's `active` is enumerated, captured in a snapshot, recalled, morphed
   (holding to the midpoint) and given a lane; a boolean of a node holds at a morph's midpoint; a `whenInactive` edit is
   structural in the diff, an `active` edit a `track/setParam`; a node whose only reader is an `active` socket is
   `heard`; the plan of every shipped project has no automation buffer for `active` and its nodes' parameter indices
   unchanged; golden exact.
2. **Switching nodes off and on.** The switch states per node and copy, read at a block's end and applied at the next
   start; the fade of a node's outputs; the buffers' running, leaving and silent states and rule 5's reads (the
   binding's hold, and the stored value from a part that has not run); `runStage`'s skip; the wake with its reset rule
   and `wake: 'reset'`; the first block (a switch read as the stage's order reaches its node, an off part skipped from
   the first frame; a kept part that is off staying off through an install); a changed node that is inactive not
   ducking. Off only: a `whenInactive` of `bypass` does nothing until step 3. ADR-0008 rules 1 and 4 follow decision 2.
   *Check:* for gain, filter, delay, reverb, *Pan* and the compressor, switching on and off on the 110 Hz sine at
   −20 dBFS keeps the largest second difference under −60 dBFS, and for a *Send* the same on its bus (built with step
   4); an off node's `process` is not called after its fade (a counter) and its outputs are zeros; a binding from an
   off LFO holds its last value and a route from it falls to 0 over the fade; a reverb off for longer than its tail
   resets on wake and resumes when off for less; a switch set mid-block is heard from the next block; a node stored off is never run in a new voice, and one whose switch is bound
   to velocity is not run from the voice's first frame when it reads off (counters), the voice's output equal from
   frame 0 to the same patch without the node; a binding from a node off since its voice started reads the stored
   value; a kept node that is off does not run in the block after an install; **the note-on block** in the harness: a
   reference voice of four oscillators with three stored off, and with three off by a binding from velocity, each
   within the floor of the one-oscillator voice's note-on block; golden exact; the allocation probe's scenes unmoved,
   with a new scene that switches a node every 20 blocks.
3. **Bypass.** The bypass pairs of decision 7, with the downmix table across widths; the latency line; the crossfade
   into and out of bypass; a bypassed node's paired output running for its readers and its unpaired outputs silent;
   bypass from the first frame; `whenInactive` installs that keep every node and fade from one leftover to the other.
   *Check:* for gain, filter, delay, reverb, *Pan* and the compressor, switching into and out of bypass on the 110 Hz
   sine at −20 dBFS keeps the largest second difference under −60 dBFS; a bypassed test node with 64 samples of latency
   is in line with a parallel dry path (the cross-correlation's peak at 64, as when active); *Pan*'s and *Downmix*'s
   pairs pass through the downmix table; the compressor's `gr` is silent while it is bypassed and a binding from it
   holds; a `whenInactive` edit on an active node installs with no duck and no change in the output, and on an inactive
   one fades between the two leftovers; a node stored bypassed passes its pair from a voice's first frame; golden exact;
   the probe's switch scene with a bypass in it.
4. **Module scopes.** `flattenScopes`; the scopes and boundary points in the plan, a point's buffer holding what the
   outside reads, written in place after its producer by the one switch nodes and uses share; the swap around a reader
   inside the use while it fades; the inside of an off use off by membership, its latency lines with it; a *Send*
   fading its input for its own switch and a use's, a sink inside a use faded in place or through a buffer of its own;
   a use's socket wires as readers of their sources and edges of the sort; the definition's pairs and the default pair,
   given only with an inner path and one pairing per inner output (`bypassPairs`); a pair passed per stage part, with
   the latency along the inner path; nesting (an off use overriding `sideEffects`, an outer bypass overriding inner
   switches); the engine finding a use by its flat id for `setParam`, automation and MIDI. ADR-0008 rules 13, 14, 16
   and 17 follow decision 4, rule 3 of the fades decision 3, rule 4 the *Send*.
   *Check:* every shipped project with its uses active renders bit for bit as at step 3, with the same plan nodes,
   buffers and order as `flattenPatch` gives, its 20 points all in place with no reader inside and no buffer added; two
   uses of one module switch independently; an outer bypass passes its pair whatever the inner switches say; an
   indicator in an off use reads nothing and its source stops; a bypassed use with the 64-sample node inside is in line
   with a parallel dry path; a use switched off fades once at its outputs (no second fade inside: the inner nodes'
   outputs stay unfaded until the fade's end) under the −60 dBFS bound; a use whose `active` is wired from a compare
   node outside it switches by it, the compare node heard and sorted before the inner nodes; a reader that sums two
   boundary points and one whose parameter is bound to one both read what the boundary leaves in the buffer; an install
   that fades a reader's inputs while the use it reads is off, bypassed and in mid-fade stays under the bound; a
   `whenInactive` install on a use during its fade, from bypass to off and from off to bypass, leaving and entering, is
   as clean as on a node (under −60 dBFS on a gain use and a filter use); an exposed inner switch on an outer knob
   switches the inner use. **The differential test**: for generated patches each use's boundary is built a second time
   as explicit switched gains (a gain after each output port, before each *Send* and each sink) switched on the use's
   schedule, and the two renders agree through the fade and the off period within 1e-6, over the reader's kind (an
   input, a sum, a binding, a route, a switch binding, a pair's input, a sink, a *Send*), a reader inside or outside
   the use, nesting of 0 to 2, the same stage or a later one, blocks of 128, 37 and 1, and an install at each quarter of
   the fade (a member's read in a later stage and a read at the block's end are held to the Design's stated limit
   instead). A module with two ports on one inner output and different pairing, and one whose pair has no inner path,
   offer no such pair (`bypassPairs`; `n_organ` offers only *off*), the 272 pinned signatures holding; with a node of
   its own behind each port, the unpaired port is silent while the use is bypassed. A voice filter into a shared delay
   in one module, bypassed, passes the voices' summed dry signal, in line with a parallel dry path when a member has
   latency, under the bound into and out of bypass; with the crossing buffer exposed unpaired the pair is not passed
   and the port is silent. A reader inside a use that reads its exposed output renders, through the use's fade, as the
   explicit gains do. A *Send* and a sink inside a use, and inside a nested one, fade and stop with it and send nothing
   while it is bypassed; a *Send* switched by its own `active` stays under the bound on its bus. Every buffer a member
   of an off use writes is zeros, a math node's among them; a latency line inside an off use plays silence when the
   use wakes. The note-on block of a voice with four uses of a layer module, three of them off, no slower than the
   figures accepted on 2026-11-23 (stored off +0.184 µs over the one-use voice's, off by velocity +0.54 µs); golden
   exact; the allocation probe's scenes unmoved, its use-switch scene at 0.
5. **Note effects and note modules.** `NoteProcessor.release` for every processor that holds notes; `active` and
   `whenInactive` read by the note graph as values; step 1's bridge and the spec's `bypassed` gone, out of the note
   graph's `structureOf` and with `whenInactive` in its place in the diff's `behaviourOf`; the bypass table of passed
   notes; note-module scopes through `engineNoteGraph`; `cancelTrackNotes` no longer reached by a switch. ADR-0008 rule
   19 follows decision 11.
   *Check:* an arpeggiator, an echo, a chord and a *Range split*, each switched off and into bypass (a *Range split* set
   to bypass is off: it has no pair) while a chord is held and while its own notes are pending, leave no note sounding
   at the instrument after the release (`heardNotes` empty, the pool's owners free), and the track's other notes go on;
   switching back on releases what passed during bypass; an effect switched off and on again under a held key, the key
   then released, leaves no stray note; a note module off and bypassed, the same; `bypassPairs`' two rules hold for note
   modules (an inner path along note wires, one pairing per inner output; cases in `bypass-pairs.test.ts`); a switch
   keeps every processor (no `reset`, no all-off at the output); the note graph's tests pass with their cases unchanged
   but for the two that pin the old bypass, rewritten on `active` and `whenInactive`: "a bypassed effect lets notes
   through unchanged" (`notefx/graph.test.ts` 261) and the `bypass` row of the rebuild cases
   (`engine/held-notes.test.ts` 268), which becomes a switch that rebuilds nothing and ends no note; golden exact; the
   MIDI and held-notes audio specs.
6. **Dormancy.** Reader and feeder lists in the plan, a switch's sources among them; static backward dormancy; the
   backward and forward walks per stage and per copy, across the voice→shared boundary, forward by the inputs that
   carry audio; the global stage left out; recomputing at the edges that need it, and no walk for a plan with nothing
   to switch. The harness: pairs of reference patches, one with a branch switched off or made dormant (by an off
   reader, by an unwired output, by a selector stand-in made of `active` bindings) and one without the branch, built on
   `cpu-modulation.ts`'s node in a graph; and the walk itself. Found while building: static dormancy in every stage,
   the global stage left out of the walks only; a node that keeps its input in its state waking from dormancy reset,
   its inputs in over one fade; dormancy's state with the node, one stop and one wake for every reason, one input
   gain; a hold kept only for a running reader; no forward dormancy for a node with a
   read value output, nor for one whose tail reaches the cap; a voice-stage pair in the harness beside the insert
   graph's. ADR-0008 rules 7, 8 and 10
   follow decisions 6, 17 and 18, rule 10 decision 5 too, rule 4 the wake's input fade and the one input gain, rule 6
   the wake from dormancy (reset, whatever the absence) and the one stop and wake, rule 5 the running reader;
   ADR-0005's `tailSeconds` and `generator` lines and ADR-0010 rule 1 name forward dormancy and the lists.
   *Check:* **0 µs**: each pair's two patches within the harness's floor (two runs; the median of the paired
   differences, heavier less lighter, trial by trial and interleaved, no more than their spread); velocity layers by `active` bound to velocity: two held voices on
   different layers each run only their own branch from their first frame (counters per copy), the output equal to the
   same notes with the other branch removed and with no click (the second difference under −60 dBFS); a filter after a
   switched-off oscillator stops after its tail though a running LFO moves its cutoff, the LFO dormant after it, and
   is reset when it wakes, whatever the absence; a compare node that feeds only a switch stays awake while the part it switches
   is off; an indicator keeps its source awake; a node read only by a route into an off node is dormant; an unwired
   oscillator's `process` is never called; a delay read only by an off gain while its source runs on wakes reset, its
   input in over one fade, with no step, whatever its own switch, a use around it or an install does meanwhile (the
   second difference under −60 dBFS at the node's own input and at the output); **the twin**: a render with the walks
   off in which the test itself skips, resets and fades each node at its boundary on the schedule the rules give
   equals the walked render within 1e-6 through every wake and install, over generated graphs, the schedule checked
   by a walk of the test's own over the patch; a follower, a level meter and a pitch detector after a switched-off oscillator go on running, their
   readers bit for bit the render without the walks, a compressor whose `gr` is read the same; a delay whose tail
   reaches the cap is not stopped; an install leaves a node the new
   plan does not hear stopped, and a voice that starts from silence after it starts as with no install; every cell of step 4's differential test renders with the walks on
   as without them, bit for bit up to the first wake of a part that keeps state, no reader reading a dormant
   producer's frames and no dormant node run; **the walk**: on the flagship reference at 32 × 4, with a switch toggled every
   block and with a chord's note-ons, the time of one voice's walk in the baselines, and for the owner if it is above
   10 µs; a plan of the shipped content walks nothing at a note-on (a counter); golden exact; scenes and presets
   against I4a's baseline (the skip's cost).
7. **Sleep and the tails from held values.** The entry scans; the silent state carried downstream; the silent count and
   the tail from the held values, kept current while the node counts, forward dormancy's too, which step 6 works out
   once when the feeders stop; sleep as the reason step 6's byte of reasons reserves, its silent count in the switch
   state beside the stop time (X20's first half: `nodeTailSeconds` reads the
   node's running values, so a bound comb at C1 declares its own tail); the tail functions allocating nothing (the
   reverb's rewritten); the never-list; the wake with its reset; `DspNode.silent` out of the contract (decision 26).
   **One mechanism for "nothing arrives"** (the owner left the call to the coordinator on 2026-11-28;
   [REPORT-i4b-dormancy](REPORT-i4b-dormancy.md) section 5.5): forward dormancy moves onto the buffers' silent state.
   A part that stops for any reason marks its outputs silent, the entry scans mark theirs, and a node whose wired audio
   inputs are all silent counts its tail and stops, in every stage and copy (the scans in shared and insert stages
   only; a voice's silence comes from its parts that stop). Step 6's feeder lists, their crossings, the forward count
   and the walk's forward pass go; the walk keeps its backward half and the reader lists. Such a node wakes in the
   block its input is no longer silent, as the stage's order reaches it and so no block late, reset (its tail has
   passed) and with no input fade, since what arrives starts from silence; rule 4's wake fade stays for a backward
   wake, whose input ran on. A node whose inputs have been silent since its state was last reset waits out no tail.
   The two "never" rules stand (a read value output, a tail at the cap), with generators and `sideEffects`. The silent
   state keeps its cause, stopped or quiet, quiet winning (the Design's "Sleep"; the owner's call on 2026-11-28): sleep's
   rule on a table that moved holds only where a quiet buffer is among the silent inputs, so rule 8's filter stops
   though an LFO moves its cutoff and rule 9's stays awake. ADR-0008 rules 8 and 9 say which silence each reads. A part
   stopped by silence keeps listening on everything it reads (the owner's call on 2026-11-29): the LFO behind the
   stopped filter runs on, and no walk follows a stop or a wake by silence; ADR-0008 rules 7 and 8 say so. Built as
   step 6's rebuild was: the twin's author extends the oracle to silence and sleep in a worktree, without seeing the
   build, and the build must pass it. ADR-0008 rules 4, 8 and 9 say so; rule 9 follows decisions 12 and 20, ADR-0005's
   `tailSeconds` line decision 13.
   *Check:* the twin passes with forward dormancy by silence and with sleep, its schedule predicting both from the
   patch, the switches and the entries' levels; step 6's forward cases hold on the one mechanism (the filter after a
   switched-off oscillator stops after its tail though a running LFO moves its cutoff, the two "never" rules, a
   bypassed feeder's pass keeping its reader awake), and a filter woken by its oscillator coming back takes the
   oscillator's fade alone (equal to the render without the walks within −80 dBFS from the wake); the other velocity
   layer's switchless filter in a voice from silence runs one block, not its tail; `plan-dormancy.ts` holds no
   feeder list; a reverb return sleeps after its input stops and its tail passes (its `process` not called, its cost the
   empty return's within the floor), and wakes on the next note without a click (the second difference under −60 dBFS,
   the first block after the wake equal to the render without sleep within −80 dBFS); a delay in an insert graph sleeps
   only after its gap and feedback tail; a reverb whose decay is turned up from 1 s to 10 s half a second into its
   ring-out sleeps by the new tail, its output until then the render's without sleep; a filter with a cutoff routed
   from a running LFO stays awake, one bound to a still knob sleeps; a gain whose `cv` a running LFO moves sleeps when
   its audio input is silent; a comb bound to `Note.pitch` at C1 declares the tail of C1; golden with exact mode off
   passes or names every render beyond 1e-6 with its largest difference, all under −80 dBFS, listed for the owner, then
   the references retaken into `docs/measurements/engine-pi-i4b/`; the allocation probe's scenes unmoved, with a new
   scene whose return sleeps and wakes every bar and one that turns a knob of an effect while it counts.
8. **The routing nodes.** The four nodes, their docs and previews, `live` and its block of delay (a lifted node's read
   from its first instance), a router's and a switch's unselected outputs marked silent (step 7's one mechanism), a selector's and a
   crossfader's unread inputs not counted as reads (the reader lists gaining the input port; step 6's rest check at an
   install, `atRest`, which reads switches and reasons only, learning the live ports), the 50 ms rule; a velocity-layer and an engine-slot example in the tests (not in the
   shipped content, which I6 rebuilds).
   *Check:* each node's unselected branches are dormant (backward for the selector and the crossfader at its ends,
   forward for the router's and the switch's outputs) by counters; a choice change crossfades under the −60 dBFS bound,
   the branch it fades to having run a block; a selector driven by an LFO faster than 50 ms keeps every branch running;
   two voices with a selector bound to velocity each run only their branch from their second block, and neither's
   other branch is heard in its first; the crossfader is equal power (−3 dB at 0.5 on uncorrelated noise, 0 dB at the
   ends); node rows in the harness and the probe; golden exact.
9. **The patcher.** The power control on every card whose shape has `active`, the right-click bypass, `nodes.power` and
   `nodes.bypass`; the `data-power` looks from the per-node state in the status (decision 24); the module editor's
   banner and the pairs in *Ports & knobs*, which, like the power control, offer only the pairs `bypassPairs` gives (a
   declared pair with no inner path, or whose port shares an inner output with another pairing, is shown as not
   passing); the step 1 tri-state select gone.
   *Check:* unit tests for the actions and the status's states; a smoke spec: switch a node off, bypass it, turn it on,
   undo each, see the card's `data-power` follow; no power control on a control, a math node or an end of a graph; a
   dormant node's tooltip; a module's pairs edited and saved; a use of a module with no pair offers no *Bypass*; every
   smoke group.
10. **The cost pass.** `NodeIO.read` and the Note node writing only its read outputs (decision 14); the oscillator's
    lane copies measured; X23's 43 rows profiled against I4a's baseline, each with its cause or "no cause found" in the
    ledger; the routed cutoff's stride left to I5 (decision 22); what steps 2 to 6 left it in the ledger (the switch
    state by offset, the rest-state checks, the tables per copy, a dormant producer's zeros summed across the
    voice→shared boundary and the voice pair's cost on the flagship (step 6's harness), unheard nodes in the stage's loop, the walk of every
    copy at a shared switch). And step 9's leftover (the owner's
    call on 2026-12-03): the power state's read scans every copy for a node that is not running in any. ADR-0005's
    `NodeIO` follows decision 14.
    *Check:* the Note node's rows and the per-voice preset rows against step 9 (the unread outputs' cost gone); the 43
    rows sorted; golden exact; the allocation probe's scenes unmoved.
10a. **The compressor's silence** (the owner's call on 2026-12-03, its choice A). A compressor that stops by silence
    stops with its gain reduction held and wakes too quiet (since step 7: after 4 s of silence, threshold −40, ratio 10,
    release 500 ms, the first two blocks peak at 0.0156 against 0.3248 awake). It stays awake until it has let go. Not by
    a tail, which would give its switch two fades and reset it at wakes; not by a reset at every wake, which is too loud
    after a short pause. ADR-0005 and ADR-0008 rules 8 and 9 gain the sentence that says so. Its switch, its bypass and
    the wakes by its own switch, a use or backward dormancy stay as they are.
    *Check:* the case above equals the render with sleep off from the first block of sound within −80 dBFS, in plain
    silence, after a switch, after an install, under an LFO on the threshold (in plain silence), in shared and insert
    stages and behind a stopped part, at absences from one block to 10 s; step 6's limit stands (a part woken behind a
    stopped one has its wired parameters start without the ramp from the block before, so an LFO can part the first one
    or two blocks of the wake); every render without a compressor exact (golden, the twin); a
    compressor's switch and bypass renders bit for bit as at step 10; it does sleep in the end; nothing allocated.
11. **The docs, the baselines.** `architecture/graphs-and-nodes.md` (switching, bypass, scopes, dormancy, sleep, the
    routing nodes, the power control; its "No hanging notes" bullet and its line on a node's bypass switch, both untrue
    since steps 5 and 9), `control-and-automation.md` (a use's `active` as a target, booleans holding),
    `library-and-presets.md` (switches in presets choose engines by value), `dev/common-changes.md` (a node's pairs,
    tail and latency; a routing node; which definitions have a switch), `dev/verification.md` (the 0 µs pairs, the
    note-on blocks, the walk, the switch scenes and `scene/dormancy`, the scene counts, the dormancy twin as an
    oracle), `dev/gotchas.md` (a node's `reset()` runs at every wake from dormancy, so it must not allocate: the reverb
    tank's did, a `for…of` over its arrays), `reference/limits.md` (a key held across a note effect's switch sounds
    again at its next press; what sleep cuts of a tail; a module's stated limits from step 4: a pair not passed where
    its crossing buffer is exposed with another pairing, a member in a later stage passing the fade twice, a switch
    inside bound to the use's own output up to about 10 ms early or late; a source inside a note module passing nothing
    through its exits while the module is not running; step 6's: the first block running every part not switched off,
    an effect that was dormant waking empty (at a voice's next start from silence too, with no fade there: a
    free-running oscillator into it ticks, BACKLOG X29), a woken node's wired parameters
    starting from their sources' frame 0, a latency line starting from silence at a wake, a binding whose source is
    switched off while its reader is dormant holding 0 at the reader's wake, a use read on in a voice's first block
    waking its members by the clock, a compressor that was dormant resuming with its gain reduction frozen and
    swelling back (it declares no tail), a free-running LFO or oscillator resuming at its frozen phase (a tempo-synced
    LFO out of phase with the transport afterwards; with BACKLOG's note on synced rates for I5), an envelope that was
    dormant hearing a note-off late, a voice whose boundary outputs are dormant ending earlier so voice allocation can
    differ, a reset loop up to 9.5 dB louder until it has filled, a delay or a reverb in the shared stage whose reader is
    switched by a voice's velocity waking a block late with its input faded (the echo's onset missing for about 130
    frames), a route from a meter that is not running reading
    0 dB, no forward dormancy for a
    node with a read value output or a tail at the cap, a node never fed waiting its tail out); a check that every ADR sentence a decision row names was edited
    by its step; `REPORT-i4b-module-boundaries.md` and `REPORT-i4b-dormancy.md` archived with the plan, its findings sorted as a report's are
    (`doc-workflow.md`); `reference/baselines.md` with the harness after I4b; `render-references.ts --verify` against
    step 7's set.
    *Check:* every suite, every smoke group, the audio specs, the link check; the plan's Verification.
11a. **Why builds and two scenes cost more** (the owner's call on 2026-12-03, after step 11). An investigation: no change
    under `src/` is kept. Three costs rose over I4a: a build slice's p99 on the shipped content (0.60 to 0.62 ms against 0.34
    to 0.36, the bound 0.3) with the flagship's build time, from steps 2, 7 and 8; the memory an edit of the 80-node voice
    allocates (14.0 to 14.8 MB against 6.9 to 8.2); and the bytes a block of *Drop* (5.14 against 0.57) and *arrangement*
    (4.4 to 5.0 against 1.56).
    *Check:* for each, the code that causes it, shown by a profile or by a trial change that moves the number, with "measured"
    and "inferred" kept apart, or "no cause found" with what was ruled out; for each cause a proposed fix with its measured gain,
    its size and its risk to the sound, for the owner to choose from; the tree unchanged at the end.
11b. **The cheaper builds** (the owner's choice on 2026-12-03, from step 11a's fixes: 1, 2 and 5, in
    [build-causes](../../measurements/engine-pi-i4b/build-causes/README.md)). `shared.entryOf` made outside `InstrumentBuild`'s
    constructor; the sources a node listens to worked out once per plan node and shared by its copies; each node type's tail
    function run at startup until it is compiled. Nothing heard or switched changes.
    *Check:* golden exact; the dormancy twin and the module-use differential test pass, and a test fails when two copies share
    listening data that differs; the 16 × 8 build and the flagship's slice p99 within 25% of I4a's in one session, an edit's
    memory at 12.5 MB or less, *arrangement* at 3.5 B a block or less; no scene and no preset over 3% slower than step 11a's
    tree; every suite, every smoke group and the audio specs.
11c. **The probe runs the startup code first** (the owner's call on 2026-12-03). `measureAllocations` calls
    `warmNodeCreates` before its first row, as `prepareEngine` does in the app. Nothing under `src/` changes.
    *Check:* every row is listed before and after, two runs after; *arrangement* at 3.5 B a block or less; every scene that
    must read 0 does; the new figures are in `reference/baselines.md` and BACKLOG X24, and `verification.md` says what the
    probe runs first.

## Behavior changes

Every sound node, modulator, note effect and module use can be switched off, and bypassed where it has pairs, by hand,
by a preset, a snapshot, automation, MIDI or a wire, and switching fades over 5 ms; a part switched off when a note
starts is silent from its first frame. *Randomize* never switches a part off. A note effect's switch no longer ends the
track's notes or restarts its graph; what it made is released, and a key held across the switch sounds again at its next
press. An echo and a *Range split* no longer pass on a note-off for a note they never passed. A note module that stops
ends the notes that left it. A node nothing listens to costs nothing and no longer runs: an unwired oscillator left on
the canvas is free, and its modulated values in the property editor stand still. An effect that nothing running listened to (read only
by switched-off parts, or fed only from them) comes back empty when it is heard again: a delay or a reverb does not
return with the echoes it would have kept, and builds its tail again from the wake. Idle effects in returns, group buses,
insert graphs and the master sleep after their tail and wake on the next sound; a render can differ by what sleep cuts
of a tail, at most −80 dBFS, the level a tail is declared to. A boolean parameter in a morph switches at the midpoint by
rule, and an automation lane on one steps at its points (the same `hold`, read by the lanes as discrete). A module use
offers bypass only where its definition has a pair with an inner path (Low Light's Organ, a pitch input and an audio
output, offers only *off*). The *Bypass* checkbox becomes the header's power control. Nothing in the shipped content is
switched; I6's rebuild is where the content starts to use switches and routing nodes.

## Verification

* The exit criteria above.
* The harness after step 11 against I4a's baseline ([final](../../measurements/engine-pi-i4a/README.md)): no scene and no
  preset more than 10% slower without a note in "Changes made while implementing"; the 0 µs pairs; the note-on blocks;
  the walk's time; the routing nodes' rows; X23's rows sorted.
* The allocation probe: every scene at I4a's figures or below, the switch, sleep and routing scenes at 0.
* Golden: exact against I4a's references through step 6, against step 7's from step 8 on; the renders step 7 moved
  listed before the retake.
* The worklet trace: the `steady` runs' first callback under the 2.127 ms limit, five on one scene (read by hand, P7).
* Every smoke group and the audio specs before the last commit.
* Not verified: the worklet on another machine and in Firefox and Safari; a real keyboard (BACKLOG V5); the power
  control by hand on a trackpad and a touch screen.

## Decisions to sign off

Signed off on 2026-11-22, every row as recommended. Rows 1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 17, 18, 19, 20, 25 and 26 each change a sentence of an ADR, named in the row
and edited in place by the step that builds it. Written into the Design without a row: booleans holding at a morph's
midpoint; a morph reading a missing `active` entry as on; a binding from a part that has not run reading the stored
value; a kept part that is off staying off through an install; a use's socket wires as edges of the sort; a reversed
fade turning round from its level; the buffers' three states; a `whenInactive`-only install keeping every node; an
inactive changed node not ducking; every node built whether active or not; a dormant node keeping its latch counts; the
note graph's `bypassed` bridged by `engineNoteGraph` from step 1 to step 5; a note module's exits ending what a source
inside passed (found in step 5, for the owner to confirm); from step 6, the owner having left the calls to the
coordinator on 2026-11-25: a node no sink reads skipped in the global stage too; a hold kept only for a running
reader; no forward dormancy for a node with a read value output, nor for one whose tail reaches the cap. On 2026-11-28
the owner chose, on the analysis in [REPORT-i4b-dormancy](REPORT-i4b-dormancy.md) (its option C): a node that keeps its
input in its state wakes from dormancy reset, whatever the absence, its inputs in over one fade, and is no longer
frozen and resumed; dormancy's state kept with the node, one stop and one wake for every reason, one input gain; the
walk at an install's adopt, nothing running because an install happened. On 2026-11-28, before step 7, the owner
chose for its one mechanism: a silent buffer keeps its cause (stopped, or quiet from an entry scan, quiet winning), so
rule 8 (row 17) and rule 9 (row 20) each stand where they applied before; the Design's "Waking" bullet for sleep follows
step 7's text (a node stopped by silence is reset at its wake: its tail passed while it counted). On 2026-11-29,
while step 7 was built, the owner chose: a part stopped by silence keeps listening on everything it reads, so its
modulators run on and are there when it wakes (over a look-ahead that would wake them first); ADR-0008 rules 7 and 8
say so, rule 8 losing "the LFO … goes dormant after it". On 2026-12-02, while step 8 was built, the owner chose: a
routing node never stops by silence and silence passes through it by the ports it reads now (`NodeDefinition.routing`
in ADR-0005); the 50 ms rule as written, every change of a choice keeping every wired port live until it has held
50 ms. On 2026-12-03, while step 10 was built, the owner chose: the switch state stays as it is, not indexed by offset
(the +11.4 to +12.5% build heap had been accepted until step 10; the gain is estimated at 1.3% at most); the probe's
*arp* row accepted at 0 or 1.71 B a block (the likely cause V8's tiering, not proved); step 9's scan of a node dormant
in every copy added to step 10; after step 10, the compressor that stops in plain silence with its gain reduction held
and wakes too quiet (step 7's, since 3b943a0) is fixed, as a change of its own.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | Where `active` lives | A parameter both registries append to every definition that has a switch (row 25), and a use's shape beside its knobs, stored in `params.active` once it is set and never filled (absent is on), so presets, morphs, automation, MIDI and the commands carry it with no second path and a file, a library record and a signature from before stay valid; the compiler takes it out of the node's tables and automation buffers into a switch the engine reads at block edges, so no node reads it and no index moves; what walks every parameter (*Randomize*, a dropped wire, the harness) skips it. ADR-0008 rule 1 and ADR-0005's line on `active` say so | A field beside `params`: presets, morphs, automation and the tables each need a second path. Or an ordinary parameter all the way down: a 512-byte automation buffer per node and a table the node ignores. Or filled like any parameter: every library record saved before fails the validator |
| 2 | When a switch takes effect | Read at a block's end, applied from the next block's start (up to 2.7 ms late), the masks and the fade together. Where no block came before (a voice from silence, a stage's first block, a new node) a switch is read as the order reaches its node, and an off part is skipped from the first frame; only the walks and the routing nodes' live ports wait for the second block. ADR-0008 rules 1, 4 and 10 gain the sentences | Inside the block the value changes in: a reader can read a producer the mask left asleep. Or a first block with every node awake: the wrong velocity layer sounds for a block and is cut, or runs muted, and every note-on costs all the engines |
| 3 | What fades when a module switches | Its boundary outputs only, the inner nodes running to the fade's end; an inner node that keeps its input in its state fades its inputs, unheard. ADR-0008 rule 3 says so | Every inner node: a chain fades several times over |
| 4 | Module boundaries in the flat patch | Scopes from a second function (`flattenScopes`) beside the unchanged flat patch, a use's socket wires with them; boundary points as plan records whose buffer always holds what the outside reads: read in place while the use is plainly active, and faded, cleared or passed into in place after its producer while it is not, a reader inside the use taking the producer's frames by a swap around its turn while the use fades; the inside of an off use off by membership; a pair given only with an inner path and one pairing per inner output (`bypassPairs`), and passed per stage part of the use with its share of the latency. ADR-0008 rules 13, 14, 16 and 17 read so | Boundary pseudo-nodes in the flat patch: its 31 callers and every signature see them. Or `flattenPatch` returning scopes: 31 callers change for nothing |
| 5 | Dormancy in the global stage | None for the walks: its nodes cost one frame a block; an explicit off still applies, and a node no sink reads is skipped from its creation (row 18). ADR-0008 rule 10 says so | Masks there too, across every voice's readers |
| 6 | A voice's mask with unison | Per lane copy. ADR-0008 rule 10 says "per voice and lane" | One per voice, read by all its lanes: a lane's own position or random value could not switch |
| 7 | Which nodes declare bypass pairs | Every sound node with one main audio input and output (gain, filter, comb, delay, reverb, EQ, pan, width, ping-pong, *Downmix*) and the compressor's `in`→`out`; a width change through the downmix table; the note effects with one input and one output | Effects only; or no compressor (its sidechain makes a bypass ambiguous to some users) |
| 8 | The selector's and the router's ports | Eight, fixed; an unwired port costs nothing | Four; or a structural count, which the patcher's ports do not support |
| 9 | The crossfade defaults | 5 ms for the selector, the router and the switch, 0 to 100 ms; the crossfader has none | 10 ms |
| 10 | *Audio switch* beside `active` | It stays: it switches a wire's path, and a patch can show it | Dropped as redundant |
| 11 | A note part's notes when it switches | `NoteProcessor.release` writes the note-offs of what each processor made; a bypassed node keeps a table of what it passed and releases it when it switches back; a held key is not struck again; a switch is a value and keeps every processor; the sources and the sink have no switch (row 25). ADR-0008 rule 19 reads so | A cancel by the path's tokens: I4a's identities hash the path one way, and the token is the node's index. Or re-strike held keys on a switch to bypass: every processor would need its held inputs |
| 12 | The sleep detector | A scan at the stage's entries (*Track in*, *Return in*, *Group in*, *Master in*, the voice→shared targets), the silent state carried after. ADR-0008 rule 9 names the entries | A scan at every node |
| 13 | The tail a sleep and a wake read (X20) | From the held values, at the block the input fell silent and again whenever a value of the node changes while it counts; the tail functions allocate nothing. ADR-0005's `tailSeconds` line says "the held ones at runtime" already and gains when they are read | From the stored values, as the bounce reads them: a bound comb at C1 sleeps 6.7 times early. Or worked out once: a reverb whose decay is turned up while it rings out is cut at the old tail |
| 14 | An output the plan leaves unread (X23) | Marked in `NodeIO.read`; the buffer stays (a shared scratch region), and a node may skip it, the Note node does. ADR-0005's `NodeIO` gains the field | No buffer for it: every node checks for null, and a node that forgets writes into another's buffer |
| 15 | `whenInactive` in the signatures | `whenInactive === 'bypass'` in `bypassed`'s boolean slot of `assetSignature` and `graphShape`, and a definition's `bypass` signed only when present, until I6's bump: the 272 pinned signatures and the links hold. A use's `whenInactive` is in `assetSignature` (it signs uses) and not in `graphShape` (it signs the flat graph) until the bump. The `config` both sign never holds `active`: the nodes it covers have no switch (row 25) | A new key now: every signature and link changes twice |
| 16 | What I4b defers if time runs short | The *Audio router* and the *Crossfader*: the selector and the switch cover the flagship's layers and engine slots | Sleep |
| 17 | Forward dormancy's reach | A node with at least one wired audio input (`carries: 'audio'`), not a generator, every wired audio input fed by parts not running, after its tail; a wire into a parameter, a gate or a pitch does not count; value nodes run unless backward dormant. ADR-0008 rule 8 says "every audio input" | Every wired input: a filter whose cutoff a running LFO moves never stops. Or every node: a math node fed by a dormant source would hold a value its other inputs no longer make |
| 18 | A node no sink reads | Dormant from its creation (static backward dormancy, the plan's `heard`, a switch's sources counted as read); its watched values stand still. ADR-0008 rule 7 says it in a sentence | Only dynamic dormancy: an unwired node on the canvas costs CPU, as now |
| 19 | How a routing node tells its choice | The instance's `live` mask of the ports it reads or writes, read at the block's end; the crossfade starts the block after a change, both ports live from the change. ADR-0005's `DspNode` gains `live`, ADR-0008 rule 11 the sentence | The engine reading the index parameter: it knows nothing of the crossfade in flight, so a branch could stop while still faded in |
| 20 | "A parameter a running source modulates" (sleep's never-list) | A node one of whose tables moved in the block; a bound knob held still does not keep it awake; a set or a curve does not either, and brings the tail up to date (row 13). ADR-0008 rule 9 reads "moves" | Any wired parameter: a reverb whose mix is bound to a knob would never sleep |
| 21 | `bypassed` in a v16 file | Dropped by the sanitizer, no reader (ADR-0002: no migration; only the branch writes v16, and no shipped content set it) | A reader to `whenInactive: 'bypass'` and `active` 0: two lines kept until I6 for files nobody ships |
| 22 | X20's routed cutoff (a 128-frame table where the filter reads 8) | Left to I5: the SVF reads its cutoff per frame, so the stride goes with it; X20 keeps that half, due I5 | Fixed here in the table: work on the filter I5 replaces |
| 23 | The renders sleep moves | Listed with their largest difference and accepted by the owner when all are under −80 dBFS, the level a tail is declared to and a voice ends at; the references retaken at step 7 | Tails declared to −100 dB for sleep, so the bound is −100 dBFS: every effect sleeps later (about a quarter for a plain decay), and the bounce's tails grow with it or a second level is kept. Or sleep only at −120 dBFS so the renders stay exact: a reverb return would sleep seconds later |
| 24 | The per-node state for the UI | In the status for the owner whose graph is open (beside `engine/watchParams`), a code per flat id; a voice node by the newest voice, *dormant* when dormant in every sounding copy | Every node of every owner in every status: a large object posted 30 times a second |
| 25 | Which nodes have a switch | The ones that make or process sound, modulation or notes (*Sources*, *Modulation*, *Analysis*, *Filters*, *Effects*, the *Routing* nodes that are not an end, the note effects) and every use. None on controls, indicators, math and logic, nor on a graph's ends (*Note*, *MIDI CC*, *Output*, *Track in*, *Track out*, *Return in*, *Group in*, *Master in*, a note graph's sources and sink): about two thirds of the sound definitions, which dormancy already makes free. A shape with `active` is what has a power control, a socket and a target. ADR-0008 rule 1 reads so where it says "every node" | Every definition, as rule 1 says now: the signatures' `config` must leave `active` out, the panel nodes' fixed list (`resolve.ts` 72) and the seven types without sockets need an exception each, an off note source must send an all-off or its notes hang, *Output* can be silenced by a wire, and every snapshot holds an entry per math node |
| 26 | `DspNode.silent` | Out of the contract: no node sets it, and silence is the buffers' state, set by the entry scans and by the parts that stop. ADR-0005's `DspNode` loses the field | Honoured: a node that sets it marks its outputs silent for the block, so an effect behind a gain at 0 can sleep; a check per instance that declares it, and no node yet to test it with |

## Changes made while implementing

Step 1: the model. `active` (`dsp/active.ts`: `ACTIVE_SPEC`, `switchable`) is appended last by both registries
(`withActive(documented(…))`) to 24 sound definitions and the 7 note effects, decision 25's list exactly (`tuning` and
*Sample & hold* are *Math*, so no switch); a use's shape takes it after its knobs, with a `param:active` socket. Never
filled: `defaultValues` (behind `createNode`, `noteGraphFrom`, `patchOf`) leaves it out, `sanitizeParams` keeps it where
the file has it. `whenInactive?: 'bypass'` replaces `bypassed` on `PatchNode`; a file's `bypassed` is dropped (decision
21); the signatures' `bypassed` slot reads `whenInactive === 'bypass'`, a definition's `bypass` signed only when present
(decision 15), the 272 pins and the three fixtures untouched. `ModuleDefinition.bypass` sanitized against the ports
(a list none of whose pairs holds is dropped with a warning, so the default pair stands), `bypassPairs()` giving the
default pair (one signal or one notes input and output; a control port is no default pair). The compiler gives
`active` a value slot (latch 0, smoothing 0) and no table and no automation buffer, and a `PlanNode.switch` of its
stored value and its bindings' raw source buffers (no socket sum: step 2 skips an off node's sums, and a summed view
would freeze; a wider source is downmixed when read); `markHeard` counts them; a route into `active` is ignored; a
bound switch refuses sets. A use's `active` is a control target (`nodeType: 'module'`), reaches the engine on its flat
id through `useSwitches`, and is ignored there. `engineNoteGraph` fills the note spec's `bypassed` (the bridge).
Every boolean resolves to `hold`; `morphSnapshots` reads a missing `active` as on. *Randomize*/*Mutate* skip `active`
before drawing (`patch/fixtures/randomize-seeds.json`, captured at 80bc277, identical); the dropped-wire fallback skips
`param:active` and a module input exposing one; the property rows hide it; the harness's rows and the probe's sweep
skip it (317 modulation ids and 169 probe rows, the baseline's). The property editor's checkbox is a temporary
*Power* select; `nodes.bypass` sets power. ADR-0008 rules 1, 2 and 21 and ADR-0005's line follow decisions 1 and 25.
Calls made while building, for the owner: **booleans in lanes**: `hold` is also what makes a lane discrete
(`automation/evaluate.ts` 75), so a lane on a 0..1 step-1 *Control* now steps at its points instead of switching where
its line crosses 0.5 (written into "Behavior changes"; no shipped lane does this). **Bypass without pairs**: the
sanitizer keeps `whenInactive: 'bypass'` wherever the shape has `active` (offered only where pairs exist), so a file
saved before a module's pairs change keeps its choice; steps 3 and 4 read it as off, and it signs apart from off.
**Unlink**: unlinking a use drops its own snapshot value (the target leaves with the use; `mapControlRoutesAt` takes
`null`) and keeps the rest of what the user chose: a bypass is copied onto the inner nodes that offer it, and a
stored off and a wire into the use's `param:active` onto every inner switch nothing binds after the unlink. **An inner
switch already bound** (inside the module, or through an exposed input) keeps its binding and takes neither, so the
use's off and its wire are lost there, an accepted limit for the owner (summing two bindings would turn on what rule 13
keeps off). A malformed or invalid `bypass` list is dropped with a warning (a non-array and entries past the 64-port cap
are cut without one: nits). A removed `active` key is sent as on by the diff. Two rework rounds after the reviews: the
diff's removed key, the unlink, an exposed inner switch in the dropped-wire fallback, then a duplicated wire on unlink
and malformed pairs suppressing the default pair (both reproduced by the delta review, fixed and tested). A bound
inner switch that offers bypass taking the use's bypass is checked by hand, not by a test (left for step 4).
Left: for step 2, curves on `active` have no target and are ignored, a kept node's changed stored `active` is not in
`Automation.share`/`diffs`, `setParamAt` drops a switch set during a build, and `install-match` does not compare
`switch` (a node that only gained a switch wire is kept with its old sources); for step 4, a use's `whenInactive`
sends nothing (the flat graph has no uses), a nested use's `active` stored as a control value reaches no command, and
`useSwitches` flattens a second time. Nits kept: `resetStage`, `holdCurveEnds` and block mode's scan take one more
slot per switchable node; the probe's `alloc/scene/telemetry` read 0.448 B/block once (trial noise, the probe clean).
Timing not measured: the per-block path is untouched, and the machine's load (25 to 33) was above the harness's
limit during review. Gate: typecheck; 5356 unit tests; golden 184, the 61 renders exact, block mode exact; smoke 278,
audio 37; links. Commit: faab2e7.

Step 2: switching nodes off and on. A switch's state per node and per stage copy (voice × lane included) lives in
`instrument/switch.ts` as slices of one array per stage copy: running, entering, leaving, off, never run since the
voice started (`UNRUN`), the fade's level, the time it stopped and its tail. Switches are read at a block's end (a
binding's last frame through the socket's downmix, else a curve's last frame, else the stored or set value), once per
block even when the track splits it (`deferScan`), and applied from the next block's start; a voice from silence, a
stage's first block and a node an install made new read each switch as the order reaches it, and an off part is
skipped from frame 0 with no fade. Only stages with a bound switch, or a set or a curve on one, are read, and a
restart walks the switches only while a stage is restless, so the shipped content reads nothing. The fade is linear
over `fadeMs` at the node's outputs; a reversed fade turns round from its level; outputs are cleared once, at the first
skipped block. **A node that keeps its input in its state (it declares a tail or a gap) also fades its audio inputs,
in sequence with its outputs on one level** (off: inputs, then outputs; on: outputs, then inputs), so the dry path
passes one ramp and a resume does not replay the step frozen into its state: such a node takes two fades (10 ms) to
switch, a call for the owner. Rule 5: an audio input or a route reads the buffer (the fade, then zeros); a binding
follows its source, holds a value or blends from it back to the source over one fade, **one mechanism for every
path** (`settle()` in `switch.ts`, the only code that moves a binding; its state in the reader's own table or switch,
so an install carries it with the reader). A source changing phase (full level, away, or not run since its voice or
stage started) only flags its reader stages; each reader settles its bindings at the end of its own block, when the
source has rendered that block and not the next, whatever the stage order, split blocks included, so a hold is the
source's last frame before it left. A binding that has read nothing yet (its reader's first block, a voice from
silence, one a build made) holds the stored value while the source is not at full level, the value stored now (a set
on the bound parameter and an install reach it as they reach an unbound value, below); several bindings follow ADR-0004's sum, else the stored value: while every one
holds the stored value one carries it and the others hold 0, while any follows, blends or holds what it read those
holding the stored value add nothing, and the first back blends from the whole stored value; a held binding blends back
once the source runs at full level from a block's first frame, and a re-off during a blend holds the blend's last
frame. Across the `newest` boundary the shared stage settles from the newest voice's node phase and its own last read,
a different slot or a voice restarted from silence counting as swapped.

`runStage` skips an off node (no sums, tables or `process`; latch counts kept); a sum leaves off, cleared sources out,
and a reader whose input has one source left reads it in place through views made at build (sinks excepted, as the mix
reads a sink's input), bit for bit the patch without the others. Wake: a node that declares a tail and was off longer
than the tail its held values gave at the stop is `reset()`; `wake: 'reset'` always; the filter's, EQ's and reverb's
tail declarations allocate nothing now (equal to HEAD over 120 000 cases), a wired parameter read at its base until
step 7 keeps the tail current; at a stop, a bound parameter that held still through the block counts at the value it
holds, a moving one at the last tail worked out. Installs: a kept switch whose fade span the new wiring changes
(an effect given an input) has its level mapped onto the new span; bound switch wires are in `wiring`; an unbound switch has an automation target
with no buffer (a curve's first and last frames written into the switch's state, decision 1's 512 bytes avoided); a
kept node keeps its state, fade and holds; a kept reader of a node rebuilt in place keeps its hold while the node
reads off and blends back when it reads on; an off node settles an install's input fade, so it never holds the
install up; a changed node off in both plans does not duck. ADR-0008 rules 1, 4 and 10 follow decision 2 (the step's
text names rules 1 and 4; row 2 names 10 too), and rule 6 follows the Design's waking bullet (a node with no declared
tail resumes). Rule 4 and the Design's fade bullet do not yet say that a tail node takes two fades, nor the Design's
rule 5 bullet the reading of rule 5 below: both wait for the owner's answers.

Owner's call on the check: **the note-on block** with three of four oscillators stored off is within the floor (+0.019
µs at the call, before the rebuild; the floor the one-oscillator voice's range of trials); with three off by a velocity
binding it is +0.13 to +0.18 µs over, outside that floor in the quietest runs, the cost of reading three bindings at
frame 0: accepted by the owner on 2026-11-22 (the harness's own spread is that range, and the runs' medians vary by
0.016 µs, so no wider floor applies). The rebuild's review found the harness timed the block only; it now times the
note-on with its block, the restart walk included, and the figures move by that walk (below), the render's cost
unchanged (alternating the two measures on the same code: render only +0.157 to +0.192 µs by velocity).

Reviews and rework: the gate's rework read a single source in place and added rule 5 across `newest`; review round 1 fixed a
binding that jumped when its source came back (−28.3 dBFS, now −89.9), a hold taken mid-block in a split block, the
dry path faded twice (−55.6 in a chatter, now under −60), fixed tails that replayed a stale ring (−18.3 dBFS), the
per-switch automation buffer and the build heap (+28%, now +11.6%); round 2 fixed a re-off during a blend across
`newest` falling to 0, a curve read only after a split block's first segment, an install held up by an off node, an
early release across `newest`, a boundary hold cut by an install and a rebuilt off node dropping its readers' holds;
round 3 still found the hold built apart on each path (a global source re-off during a blend jumping back to its
live value, a voice from silence reading the last note's hold, a rebuilt node across `newest` dropping its hold, a
binding added or a shared reader rebuilt across `newest` reading 0), and the owner had a fresh senior rebuild it as the
one mechanism above: the per-source capture, the pending hold and release flags, the stand-in and its carried mode
are gone, and the five cases are tests. The rebuild's review (round 1 of its own rework) found a kept effect given an
input switching off with a step (−32.4 dBFS, now −80.0), a bound parameter's stored value missed by sets and installs
(0.3 where a whole build reads −0.6), two stored-off bindings reading 0, a bound reverb size's tail taken from the
stored value (79 369 frames instead of 1 087 335) and the note-on walk untimed; all fixed. Its round 2 had an
install always apply the plan's stored value (after a live set, an install back to the running plan's value kept the
set); its review found that wrote a stale value into voices built after the install (`[0.1, 0.3, 0.3, 0.3, 0.1,
0.3]` after a set of 0.1). The owner left the rule to the coordinator, who settled it as **a bound parameter's stored
value follows the rules of an unbound parameter's value**: a set changes it in every copy; an install applies the new
plan's value where it differs from the running plan's, unless set while the build was pending; a voice built late
takes it from the first voice (I4a decision 10). Round 3 put that in, its review finding no blocker
(`switching-stored.test.ts`: bound and unbound alike in every copy, late voices equal to the first, the order of the
late voice's install and its copy from the first voice pinned; NaN equal to NaN in the install's comparison, as for
an unbound value).

Left: **the build heap is +11.4 to +12.5% over
I4a** on the flagship rows (32×4: about 9.5 MB; the rebuild within 0.2% of the step before it), about 96 B per switch
object and a view per state slice, indexing by offset next, for the owner and step 10; a voice table reading a wider
global source through its own downmix now reads its own sum at its block's end (untested: no switchable global node
is wider than mono); in a split block, a newest voice's node reaching full level in an earlier segment starts the
shared blend a block early (timing only); `alloc/scene/low-light/7-drop` reads 0.97 or 0.57 B/block by run order
(within 1 B, unexplained); a tail-bearing node set and then stopped works its tail out on the audio thread (ADR-0005
rule 1's derive after a set; no probe case sets a value before a stop, one for step 10); a stop under a moving
binding takes the last tail worked out (exact needs `tailSeconds` to write into a scratch array, not return a boxed
number: ADR-0005's, or step 7's current tail); a set on a bound parameter's stored value jumps (no automation target
to ramp it), heard only while every binding holds the stored value; `adopt` allocates on an install (an iterator, a
`.find` closure, `forget()`'s `[]`, the lazy lists), `fillHold` fills the whole block view, and the tail at a stop
counts a parameter as still when its block's first and last values match, nits; `verification.md` lists the
note-on runner and the switch scene (nineteen scenes) at step 11.

Owner's questions: the two fades (10 ms) of a tail node, above; the build heap, above; rule 5's wording, "a binding
that has read nothing of its source holds the stored value while the source is not at full level", this step's
reading of "a part that has not run since its voice started" (ADR-0008 unchanged); only `newest` boundaries carry
holds, a shared binding of a summed voice output reading the sum; **the fade's shape**: the check passes at its
settings, but on a node that fades its inputs resonant settings pass the −60 dBFS bound (filter at 150 Hz, resonance
15: −56.7, chatter −50.1, a plain gain after it −60.7; 24 dB at 300 Hz, resonance 8, chatter −48.9; delay 3 ms,
feedback 0.9: −57.4, the input fade's end ringing into the output fade's corner), and a linear fade turned round
mid-way leaves a corner that uses the margin up for inputs over about −21 dBFS (chatter on gain −61.4, a single fade
−67.6). The Design fixes a linear fade: a raised cosine, or a resonant case in the check with the bound named as
level- and resonance-dependent, is the owner's; whether the accepted note-on figure is read against the measure with
the walk (off by velocity about +0.22 µs, against +0.18 at the call); I4a's install rule, found here and not changed:
after a live set, a structural command (a recall or replace that also rewires) whose plan stores the running plan's
value keeps the set, bound or not, so the engine differs from a whole build until the next set.

Numbers, after the rebuild: click bound on the 110 Hz sine at −20 dBFS, gain −67.6, filter −75.4, delay −66.0, reverb −71.2, Pan −70.6,
compressor −67.6 dBFS, reversals and chatter at blocks of 1 to 128 under −60; note-on with the walk timed, three
runs at load 4.5, three of four oscillators stored off +0.047, +0.074, +0.094 µs (floors 0.100, 0.093, 0.090: over by
0.004 in one; within in 5 of 6 such runs), off by velocity +0.263, +0.219, +0.216 µs; allocation probe
169 rows within 1 B/block of I4a, `alloc/scene/switch` 0, clean; scenes A/B against HEAD at load 3, none flagged,
+1.3 to +1.8% in all (worst `low-light/1-intro` +6.2%; the review's interleaved pairs +0.9% summed, worst
`glass-rain/2-rain` +3.4%, from the per-node switch checks on the per-block path). Gate: typecheck; 5427 unit tests; golden 184, the 61 renders
exact, block mode exact; smoke 278, audio 37; links. Commit: cc26db4.

The owner's answers to step 2's questions, 2026-11-22, all as the coordinator recommended: **the fade becomes a raised
cosine** (no corner at its ends or at a reversal), with a resonant filter or delay case added to step 2's click check;
the two fades (10 ms) of a node that keeps its input in its state are accepted, and ADR-0008 rule 4 says so in place
("a node that keeps its input in its state fades its inputs, then its outputs"); the build heap +11.4 to +12.5% over I4a
is accepted until step 10's indexing by offset; rule 5's reading is accepted, one sentence in ADR-0008 rule 5 and the
Design's rule 5 bullet ("a binding that has read nothing of its source holds the stored value while the source is not at
full level"); only `newest` boundaries carry holds, a sum having no single source to hold, accepted as the scope; the
note-on figure with the walk timed (off by velocity about +0.22 µs) is accepted; I4a's install rule after a live set is
BACKLOG X28, outside I4b. **Before step 3**, a follow-up to step 2 in a commit of its own, recorded here as "Step 2,
follow-up": the raised-cosine fade and the resonant click case (senior; review-correctness and review-dsp), ADR-0008
rules 4 and 5 and the Design's fade and rule 5 bullets as above.

Step 2, follow-up: the raised-cosine fade. The switch's fade is (1 − cos(π·x))/2 of its progress, read from a table per
fade length built with the switch spec (`instrument/switch-fade.ts`, equal to the function at every whole frame), in
`fadeOutputs` and `fadeInputs`; a fade from rest still lasts exactly `fadeMs`. A plain turn on the raised cosine left a
corner of twice its slope (gain reversed −57.6 dBFS, the gain after a resonant filter −51.1), so a reversal swings the
level's speed round over a sixteenth of the fade (a `SPEED` slot, 13 per switch; 15 frames at 5 ms and 48 kHz, 14 frames
longer than a plain turn), its slope continuous: the turn's own bend reads −81 dBFS on the −20 dBFS sine, about −61 on a
0 dBFS one reversed mid-fade. A fade ends only at the end it is heading for. The binding's blend back to its source
(rule 5) is on the same curve, kept with the binding (`Holder.follow(k, curve)`, `RunningTable.blendCurves`, carried by an
install as `state` is), so no block reads the cache. ADR-0008 rule 4 (a raised cosine; a node that keeps its input in
its state and has an audio input wired fades its inputs, then its outputs, two fades; a reversal's slope continuous) and
rule 5 (the owner's sentence) and the Design's fade and rule-5 bullets say so. I4a's install fades, the duck, the steal
and the lanes stay linear.

The owner's calls while building, 2026-11-22: the 24 dB filter at 300 Hz, resonance 8, switched every block reads
−57.8 dBFS, and the same depth of smooth modulation at the chatter's 187.5 Hz with no switch reads −57.5: its sideband
(110 + 187.5 Hz) ringing on the resonance, not a corner. Its every-block pattern is bounded at max(−60, the aligned
smooth reference + 3 dB); every other pattern of every case keeps −60 or tighter. The blend stays on the raised cosine:
a bipolar source blending through a clamped floor (a gain at 0) reads 1.5 to 2.1 dB worse over 32 phases (worst
−61.6 dBFS on DC 0.1), an LFO source better (−91.1 against −86.0).

The resonant click cases (filter 150 Hz resonance 15, the gain after it, 24 dB filter 300 Hz resonance 8, delay 3 ms
feedback 0.9), switched off and on, reversed, off/on/off and every block at fixed frame times, at blocks of 1 to 128,
the sine with a smooth onset and read from block 36: each bounded at min(−60, dry + 20 dB), the 24 dB case at dry + 28
(any 5 ms envelope rings it). Every case fails a linear curve with the smooth turn, a linear curve with an instant turn
(HEAD's engine, figure for figure) and the raised cosine with an instant turn, checked by mutation. Click bound on the
110 Hz sine at −20 dBFS, linear to raised cosine: gain at rest −67.3 to −90.7, reversed −61.6 to −80.1, chatter −61.4 to
−81.9; Pan −72.9 to −96.3; reverb chatter −64.5 to −84.3; the gain after the resonant filter chatter −54.7 to −75.1; the
filter, delay and 2 kHz cases at their dry floor. Margins on the tree (bound − measured, the thinnest): the delay's
every-block row 1.39 dB, the 24 dB case's every-block row 3.24 dB; the linear mutation fails the 150 Hz filter's
off/on/off by only 0.17 dB, its other patterns by 1.9 to 2.1. Two pinned expectations moved to the curve (the level
after a reversal, the first faded frame), their tolerances kept; the blend's shape and an install while a blend is in
flight are new tests, each failing under its mutation. Step 2's resonant figures (−56.7, chatter −50.1, −48.9, −57.4)
do not reproduce at 9ca17f2 on these patches; HEAD's own are in the tests' mutation B.

Reviews: correctness, DSP, performance and docs, then correctness on the delta, no blocker. Two rework rounds: the
resonant cases made to tell the shapes apart, the chatter reference aligned (it was in antiphase), the blend's curve
kept with the binding, stale wording; then the blend's shape, the install mid-blend and the delay's onset. Left, nits:
the curve cache is never cleared (one table per fade length, bounded by 20 ms); the switch's input fade times I4a's
linear install fade in `fadeBothInputs` keeps the install fade's corners (measured −84.2 to −102.8, better than HEAD's
−73.8 to −84.2). Timing not measured: no shipped content fades, the steady path is unchanged. Allocation probe 170 rows
within 1 B/block of HEAD, `alloc/scene/switch` 0. Gate: typecheck; 5437 unit tests; golden 184, the 61 renders exact,
block mode exact; smoke 278, audio 37; links 163 files. Commit: b7bc486.

Step 3: bypass. The eleven definitions of decision 7 declare `bypass: [{ input: 'in', output: 'out' }]` (gain, filter, comb,
delay, reverb, EQ, pan, width, ping-pong, *Downmix*, the compressor, its sidechain and `gr` unpaired); the plan's switch
carries its pairs where the pair's input is wired (`PlanSwitch.bypass`), and `whenInactive` is in neither the wiring
nor the setups, so a `whenInactive`-only install keeps every node and does not duck. A node set to bypass without pairs
stays off. The pass (`instrument/switch-bypass.ts`) is one `set` per channel at the same width, the downmix table's
taps across widths (bit-equal to `downmixInto`: *Pan* mono to both channels at unity, *Downmix* (L+R)/2), and a ring per
pair for `latencySamples` (allocated at build, fed every block the stage reaches the node, off included, so an install
to bypass starts warm; restarted from silence after a gap; nodes with a delayed pair kept out of block mode). The
switch's fade crossfades the paired outputs `g·processed + (1−g)·leftover`, the unpaired ones to silence; the leftover
(slot `LEFT`, silence to the bypass source) moves over one fade at a `whenInactive` install on an inactive node, with
the switch fade's turn on a reversal. Pairs are built lazily, only where a bypass can be heard: the shipped content
builds none. A paired output is running for its readers; an unpaired one is cleared and its bindings hold, through
`settle()`, the phase a paired output shows its readers worked out in one place (`pairedPhase`): full only once the
leftover has reached the bypass, away where this copy's pairs passed since its first block (`PASSED`), else the node's
own. A bypass from the first frame passes its pairs from frame 0. Ducking: a changed inactive node ducks only when
what it passes changes (`samePass`: the pairs and their inputs' wiring).

The owner's calls, 2026-11-22: **the fade order into and out of bypass** reversed for a node that fades its inputs
(outputs crossfade first while the input runs, then the inputs fade unheard; out of bypass the other way), so the dry
signal passes one crossfade (rule 4's literal order dipped it to 0.0003 on a filter at 2 kHz, to 0.25 on a delay at mix
0.3); ADR-0008 rule 4 and the Design's fade bullet say so. *Pan* bypassed at centre passes mono at unity in both
channels, 3 dB above its running level, as the table maps it (for `reference/limits.md` at step 11). Latency lines fed
while off (step 6's dormancy must know such a node reads its input while off). The build heap, +0.96 to +1.18% on the
flagship over step 2 (now 19 slots per switch), folded into step 10's indexing by offset.

Numbers: click bound on the 110 Hz sine at −20 dBFS (1024-frame onset), into and out of bypass, reversed and chattered,
for gain, filter, delay, reverb, *Pan*, the compressor and five settings where bypass differs from the processed signal:
worst −75.9 dBFS (delay at mix 1, every block); resonant settings (review): filter 150 Hz resonance 15 −76.4, delay 3 ms
feedback 0.9 −83.8, 24 dB 300 Hz resonance 8 −69.8; the leftover's reversal −80.1 to −81.4 (−57.7 before its turn). The
64-sample test node's cross-correlation peak at 64 bypassed as active; bypassed from the first frame bit for bit the
active render. The compressor's `gr` silent while bypassed, a binding from it holding 25.992018. Mutations each failing
their tests: an instant crossfade (19), the leftover jumping, rule 4's literal order, no latency line, the leftover's
instant reversal, the hold after an install not settled, `samePass` always true, the block-mode exclusion removed.

Reviews and rework: correctness, DSP and performance, no blocker; round 1 the leftover's turn, a binding's hold after
an install from bypass to off (it held a mid-fade 0.2686), the duck on a bypassed inactive node, tests and the probe's
latency node; round 2 two blockers (an active node's binding moved by a `whenInactive` install, up to 0.0024 at the
output; across `newest` an inactive never-run node's binding fell to the stored value instead of holding); round 3,
allowed by the owner past the two rounds, a blocker from round 2's fix (a new or reused voice off from its first frame
held the last note's value across `newest`, 0.817 against the stored 0.35) and two shoulds (never-rendered copies
keeping pairs; a binding blending toward a source still fading up, 0.70956 below both ends), fixed by a fresh senior
with 26 tests failing before the fix. The smoke spec pinning the filter's menu now starts it with *Bypass* (no UI code
changed); `switching.test.ts`'s "bypass reads as off" rewritten (a node with pairs passes, one without stays off),
`switch-plan.test.ts`, `shipped-channels.test.ts` and `nodes.test.ts` follow decision 7.

Left for step 4, from round 3's review (no blocker): `freshSwitches`' skip path resets `PASSED` but not `LEFT_AT`, so a
voice reused from silence in a split block after a leftover arrived in its last block holds one block before blending
(0.99767 against 0.99890; one line); that line's `PASSED = 0` has no test (a reused voice through the skip path reads
0.81047 without it); a copy that played under bypass and went idle keeps its pairs built at every later install until it
plays (build cost, nothing heard). Nits: `NEXT_BLOCK` (−1) can equal `from` for a voice starting at offset 1 (harmless,
its `LEFT_AT` is −Infinity); a non-Smi double passed to a call in a block boxes (round 3 regressed the probe to 2.4
B/block with `Infinity` and fixed it; `firstRead` still passes `Infinity` to `wake` once a note-on, for `gotchas.md`);
`followBoundary` reads the leftover through `pairedPhase` as every path does. The allocation probe: `scene/switch` 0,
the new `scene/switch-bypass` (with the latency node) 0.993 B/block in most runs, traced to the probe's own reading
jitter (the plain switch scene reads 0.434 in some windows at 2844f80 too), not the bypass code; every other row within
1 B/block of HEAD. Scenes A/B within −3.3 to +2.8% (load 3 to 4). Gate: typecheck; 5509 unit tests; golden 184, the 61
renders exact, block mode exact; smoke 278, audio 37; links 163 files. Commit: a42cd28.

Step 4: module scopes, built twice. **The first build** (the "refill") stopped on a rule conflict, which the owner
answered: a use's inner nodes that keep their input in their state fade their inputs unheard in rule 4's order, the only
heard fade at the boundary (rule 3). It kept the producer's frames and each boundary's in scratches and loaded the
buffer before each reader; its note-on figures were accepted after one profiling pass (four uses, three stored off:
+0.146 and +0.184 µs over the one-use voice; off by velocity +0.54 µs). Three review rounds then found 7, 6 and 4
blockers, most of them in a previous round's fix, and the owner asked for an analysis of the mechanism (Fable 5.2,
[REPORT-i4b-module-boundaries](REPORT-i4b-module-boundaries.md)): one buffer stood for several signals in a block, so
every read site needed its own load, and a missed one played unfaded and then cut.

**The owner's answers, 2026-11-23, all as the report recommended:** the boundary in place (the report's 3(c): a use's
output buffer always holds what the outside reads, faded, cleared or passed into in place after its producer as a node's
output is); one switch for nodes and uses; the inside of an off use off by membership; a latency line inside a use
taking the inner input fade on its whole input and silence while off; a *Send* fading its input at node level, which
also fixes the click its own switch made in step 2 (−23.7 dBFS on the bus); a sink in place or through a buffer of its
own by one rule; a pair with no inner path not given, Low Light's Organ's default pair with it; a reader inside the use
taking the producer's frames by a swap around its turn; a cross-stage pair passed per stage part, the refusal the first
build wrote into ADR-0008 rule 17 gone; two ports on one inner output with different pairing given no pair; the report's
differential test in the check. The owner then had the coordinator write this into the Design, step 4 and its check,
step 2's check, decision rows 3 and 4 and ADR-0008 rules 3, 4, 13, 14, 16 and 17, and make the calls the answers left
open, **for the owner to confirm**: the parts of a cross-stage pair crossfade together, as two bypassed nodes in series
do, not in order; where several inner buffers cross, the first in the plan's order carries the pair; a crossing buffer
also exposed with another pairing cannot carry it, so in that graph the pair is not passed (compile time: a module's
stages depend on the graph it is used in); the swap holds within a stage, and a member in a later stage that reads the
point passes the fade twice (the voices fade one by one before their sum); a read at the block's end (a switch binding
inside the use on the use's own point) takes the faded frames, the rebuild's engineer having shown that a second swap
round those reads makes it exact, which the coordinator left out as one more read site to keep in step; an inner path
starts at a signal input, never a parameter socket; both pair rules live in `bypassPairs`, which the shape, the patcher
and `flattenScopes` read, and are not given rather than dropped: the file keeps what was declared (a pair's path can run
through another module); ports on one inner output pair alike by their sets of inputs, counted after the path rule; the
*Send* fix built here, with a row in step 2's check.

**The rebuild**, two seniors in parallel (the boundary in the main checkout; `bypassPairs` and the differential test in
a worktree, as an oracle by someone not building the mechanism), kept `flattenScopes`, the scope records, gating, first
reads, wake and stop, the inner input fade, the holds across boundaries and the behavioural tests, and removed the
groups, variants, loads, the restore and publish passes, the reader points and the sink classification. The plan has a
point per exposed inner output (`port`, a `crossing` for a cross-stage pair's part, a `sink` faded in place), its
readers inside as a static list, and `compileScopes` lays every stage out at once so a pair can be given its parts
(`layoutPairs`: the crossing buffer, each part's share of the latency, the refusal). At runtime a chain per buffer runs
after its producer's turn, run or skipped, innermost use first: the clear, the pass, the fade or the crossfade in place;
a write by a point marks the producer's switch dirty, so its own clear restores its leftover; a reader inside is served
by an exchange of the buffer with the point's scratch around its turn, a skipped turn too (an inner use's pair read
after it). A member of an off use is skipped, its own fade settled, and its outputs, sum targets and sink input cleared
once by a byte per node, switchless nodes among them. The switch's commit is shared (`commitFade`); the gains' walk is
written out twice (a shared one boxed its doubles, [gotchas](../../dev/gotchas.md)). The first build's worst install click
(a use set from bypass to off during its fade, −32.9 dBFS) was not the refill's: the pass was read after the leftover
had moved, so it vanished in the block the leftover reached 0; read before, −90.3 to −92.1.

The differential test (`use-differential.test.ts`): 1440 cells, each a patch with uses against its flat patch with plain
gains switched in the boundary's place, over the reader's kind, inside and outside, nesting 0 to 2, later stages, blocks
of 128, 37 and 1, sinks and *Sends*, bypass, and installs at each quarter of a fade; 2.6 s. On the refill 59 cells
failed (40 an instrument *Output* nested in a use and fed from an outer one, −26.1 dBFS against −87.3; 2 a *Send*'s own
switch; 3 two ports on one inner output; 14 a `whenInactive` install during the fade); on the rebuild all pass, 31 of
them as stated limits (the later-stage member, and the 27 block-end cells: equal outside a window of a fade, a block and
a fade, worst click −81.6 dBFS, the inner node up to about 10 ms late coming on). Only the Organ's default pair goes;
the 272 signatures hold.

Reviews: DSP no finding but the limit's wording (a use, nested or not, bit for bit the node switched alone for gain, the
resonant filters, the delay and the reverb; sinks and the cross-stage pair bit for bit their explicit forms; the *Send*
−90.7 dBFS on its bus, 0 while a use round it is bypassed; `whenInactive` installs at every quarter −78.1 or better);
docs, wording only, applied; performance no blocker; correctness one blocker, found by the report already and still
open: a kept use's latency line looked up by its place in a list, so after an install one bypassed output played another
pair's input for the latency's length (two pairs with latency, which no shipped node has). **Two rework rounds.** The
first: pairs carry a key (their ports and what the stage part passes) and a kept line is found by it, in a node's
`bypassOf` too; a pair whose input was rewired starts a silent line; a bypassed off use whose pass changes now ducks the
install (the use's `samePass`); a voice that starts from silence starts its latency lines from silence, a node's and a
use's (it replayed the last note's frames, 0.09999 over 64 frames, step 3's lines included), a mono restart keeping
them; the differential test's "binding inside" cells compared through the wake. The second, from the review of the
first's delta: a change of width on a bypassed off use's pair path (a gain inside swapped for a *Pan*) replaced the line
by a silent one with no duck, 64 frames of hard silence; a part's key now carries its input's and its output's width, so
"passes the same" and "keeps its line" agree and a line is replaced only where the install ducks (a node's follow its
setup, and a node whose setup changes is rebuilt); and the duck's test for a change off the pair's path was given a
member that is heard, so it can fail.

Left for step 10, the cost pass (performance review; no row over 10%): the rest-state checks in `runStage` cost about 1%
on content with uses (presets +0.82% over all 319 rows, up to 5 to 6% on some Low Light voice rows; scenes +0.8% median,
worst `low-light/7-drop` +3.4%); the tables that are the same for every copy of a plan are built per copy, 4 to 7% live
heap in content with uses (`low-light/6` +6.6%); a scene with uses builds about 9% slower (`low-light/6`, 25.8 against
23.5 ms). Left, no blocker: a copy that played under bypass and went idle keeps its pairs built at later installs (from
step 3); a node's pairs keyed by port and wiring have no test of their own (no definition has two pairs); the oracle
takes the pairs it builds dry paths for from `bypassPairs`, so pair selection is held by `bypass-pairs.test.ts` alone;
no differential cell switches two nested levels at once, since rule 5's hold is per direct producer (the reviewers
rendered those by hand); step 9's text does not yet say the patcher offers only the pairs `bypassPairs` gives or shows a
pair not passed in a graph (`PlanScope.refused`), and step 11's does not move the report to the archive with the plan:
both for the owner. Nits kept: the width test's last check (the same install with nothing changed keeps its line)
asserts no duck but not that the line is kept; a cross-stage pair's parts across a change of width were not exercised;
`scopeGains` and `chainPhaseWith` are copies of `track` and `chainPhase`, so a change to the turn or to the phase rule
is made twice. Step 1's leftovers for this step (a use's `whenInactive` in the commands, a nested use's `active` as a
control value, `useSwitches` flattening once, a bound inner switch taking the use's bypass) and step 3's (`LEFT_AT` on
`freshSwitches`' skip path, its `PASSED` test) are done.

Numbers: the note-on block, four uses of a layer module with three off, over the one-use voice's: stored off +0.127,
+0.130, +0.144 µs at load 3 (accepted +0.184), off by velocity +0.584, +0.594, +0.573 µs (accepted +0.54); interleaved
with the refill at load 4.1 to 4.8, six runs each, the rebuild's medians +0.155 and +0.657 against the refill's +0.259
and +0.669, so the +0.54 was the harness's band on a quiet machine and the rebuild is no slower. Allocation probe 172
rows, each within 1 B/block of HEAD, `scene/switch` 0, `scene/switch-use` 0, `scene/switch-bypass` 0.993 or 0 (the
probe's jitter). Gate: typecheck; 7053 unit tests (the differential test's 1441 among them); golden 184, the 61 renders
exact, block mode exact; smoke 278, audio 37 (a first smoke run lost 9 specs to the machine stalling mid-run; they pass
alone and in the second run); links 164 files. Commit: 88d7943.

**The owner confirmed every call of step 4 on 2026-11-24** (the block-end read stays a stated limit, the second swap
left out), and had steps 9 and 11 gain their sentences (the patcher offering only the pairs `bypassPairs` gives; the
report archived with the plan; the module's stated limits in `reference/limits.md`) and step 5's check the pair rules
for note modules.

Step 5: note effects and note modules. `NoteProcessor.release(into, span)`, `into` one list per output (*Range split*
has two), on every processor: the mapping effects and *Range split* end each note they sound with the identity it went
out with, the arpeggiator its sounding step (its held chord forgotten, its grid kept), the echo the originals it passed
and the repeats that have started (a typed `sounding` table; repeats not yet started are dropped), the sources and the
sink nothing. `bypassed` is gone from `NoteGraphSpec`, from the note graph's `structureOf` and from `engineNoteGraph`
(step 1's bridge); the spec carries `whenInactive` per node and the uses with a note node inside (`uses`: id, `active`,
`whenInactive`, each output's inner end with its paired inputs' ends, from `flattenScopes` and `bypassPairs`), and
`behaviourOf` signs `whenInactive` where `bypassed` was, and the uses. A node is running, off or bypassed, worked out
only when a switch was set since the last range (the diff's `track/setNoteGraph`, a `track/setParam` on the node or on a
use's flat id, or live through the note controls); a switch keeps every processor, makes `sync` report nothing
structural and no longer reaches `cancelTrackNotes`; a use's layout (its outputs and pairs) is structure, its switches
are not. The release is written at the start of the range in which the graph first sees the switch: the next block by
command, the frame itself through the note controls at sample cadence. `bypassPairs` needed no change for note modules
(five note cases in `bypass-pairs.test.ts`).

**A note held across a switch**, as built: to off, the processor releases and forgets what it held; to bypass, the same
release, then the input passes as on a wire and a typed table records what passed (a note-off passes only for a note in
the table, or one without an identity); from bypass, everything in the table ends at the range's start; back on, the
processor knows no held key, so none is struck again, and the key's own note-off is dropped as one for a note it does
not know. For that the echo and *Range split* now drop an identified note-off for a note they never passed, as the
mapping effects, the arpeggiator and the merger already did (they passed it on before; no case was found where one
should pass: a rebuild's all-off, a stop's reset, a loop jump's scoped all-off and a clip note's identity per loop pass
each clear it first). An effect with two outputs has no pair, so a *Range split* set to bypass is off. Note modules: a
member is off unless every use round it runs; each output point carries what the members released, then nothing, or,
bypassed, its paired inputs' feed with a table of its own; nested points go innermost first.

**A case the Design did not cover, decided by the coordinator, for the owner to confirm:** a source inside a note module
exposed straight on an output port stranded its note when the module went off (rule 13 stops every member; a source has
no switch and nothing to release). The rule, the twin of step 4's for what leaves a sound module: the sources and the
sink are a graph's ends and a module does not stop them, but nothing leaves a use that is not running except what its
effects release as they stop and, bypassed, its pairs' feed. An output point whose producer is a source, and a sink
inside a use for every feed that no effect inside that use releases (a source, an effect or a boundary outside it),
keeps a table of what it passed while the use ran, ends it when the use stops running, and passes nothing from that feed
until the use runs again; tables only at the exits that need one, decided at `sync`. The coordinator first told the
engineer that a sink inside an off use still delivers what reaches it from outside; two reviewers showed that
contradicts the rule's own sentence and the sound side, and the rework took it out. ADR-0008 rules 13 and 19 and the
Design say so. A use's `active` bound to a helper is live through the note controls as a node's is (`noteControlGraph`:
the flat graph with the scopes' socket wires, which `flattenPatch` drops).

Tests rewritten: the two the check names ("a bypassed effect lets notes through unchanged" on `active` and
`whenInactive`; the `bypass` row of the rebuild cases, now a test of its own: a switch into bypass rebuilds nothing and
ends no note but what the switched effect made, a reader's own held note going on) and the three bridge tests of
`switches.diff.test.ts` that said "until I4b step 5" (the baked node carries `active` 0 and `whenInactive`, no
`bypassed`; a toggle's `sync` returns false both ways and a change of `whenInactive` alone still sends the graph; a
*Range split* set to bypass plays nothing). New: `notefx/switching.test.ts`, `engine/note-switching.test.ts`. The
check's "the pool's owners free" is read from the pool itself in the instrument tests; no `heardNotes` exists at the
instrument (the name is the preview's), so the graph's tests follow what sounds by identity.

Reviews: no blocker in the code. Correctness: a fuzz of about 30 000 runs over the seven effects, series pairs, mergers
and nested modules with random keys, switches, cancellations and resets found no hanging note, no doubled note-on and no
stray note-off; 20 of its 22 mutations caught, the two survivors now tests (a use's layout as structure; a use's socket
baked by the diff). DSP: a chord switched off is bit for bit the same key released at that frame, on a block edge and
inside a block; a release's largest second difference is a key-up's (1.96e-3 to 2.07e-3 against 1.87e-3 to 2.20e-3); a
parallel branch untouched within 3.7e-8; bypass bit for bit the graph without the effect; 36 cases of a switch on the
frame of a press or a release balanced; 580 800 frames with loops, a seek and a stop with keys held equal to the commit
before. Performance: the steady path within 2% (3 ns a range on a four-node chain), the probe's rows HEAD's;
`NoteGraph.reset()` allocated 160 B a call (an empty array and an iterator per node), now 0. Docs: rule 19's exception
contradicted rule 13, which now names it; the wording, row 11, the *Range split* in the check, three sentences in
"Behavior changes", step 11's lines. One rework round: the sink rule, `reset()`, the tests; its delta review clean (the fuzz again, with the sink rule in its oracle, over outer and inner uses switching in the same range: no failure, 4200 on the tree before).

Left, recorded: an off node still gathers its input (its merger stays consistent; cost only while off); the note
controls cost a `flattenScopes` per call on the main thread (3.9 µs against 2.3 for a patch with three note uses); the
whole spec, `uses` with it, is posted at every switch (`sync` 2.30 µs against 1.75 with three uses, unchanged without);
a switch and a cancellation in one range leave the release's note-offs after the sink's all-off (ignored: the pool
matches by identity; the order exists without a switch too); `processorTurn` repeats the running path's code so the hot
path stays inline. **Found, not this step's:** the audio differs between chunk sizes (by 0.27 to 0.39) when a pitch is
struck again while its voice still releases; HEAD gives the same figures, and a chord alone and clip note-ons inside a
block are exact across sizes: for the owner (a BACKLOG item at the landing). Nits from the review of the rework's delta,
kept: the loop over the outer uses in `sinkExits` never changes its result (a node inside an inner use is inside every
use round it; the exit's use is always the sink's own), dead code with a comment that describes what cannot happen; no
test pins that a sink reading an inner use's boundary keeps no table (only the cost would differ), that an exit passes
nothing at all in the range where its use stops (the reviewer's fuzz catches it, 4292 failures under the mutation, no
step test does), or that `reset` clears the sinks' exit tables. For step 11's `reference/limits.md`: a key held across a
switch sounds again at its next press; a source inside a note module passes nothing through its exits while the module
is not running.

Numbers: allocation probe 172 rows, each HEAD's but for the two that move by run in both trees (`scene/arrangement`
1.557 or 2.325, `scene/arp` 0 or 1.707); `arp` 0, `live-arp` 0.668, `live-arp-held` 0, `no-notes` 0, the three switch
scenes 0 (`switch-bypass` 0 or 0.993). Gate: typecheck; 7123 unit tests; golden 184, the 61 renders exact, block mode
exact; smoke 278, audio 37; links 164 files. Commit: abf71c0.

**The first build of step 6, set aside on 2026-11-28 and not committed** (this entry is the record of a build
that is not in the tree; the step is not done until an entry that starts "Step 6" names its commit). After two rework rounds each review still found
blockers, and the owner's standing rule for a mechanism whose fixes keep producing faults brought a Fable 5.2 analysis,
[REPORT-i4b-dormancy](REPORT-i4b-dormancy.md): seven further faults predicted from the code all reproduce on this build
(a patcher edit that rewires a dormant delay's input clicks at −20.3 dBFS at its next wake; a delay an install stops
hearing and hears again, −35.8; a delay dormant past its tail whose use goes off and on plays 1.1 s old echoes). Its
causes: dormancy's state kept beside the switch's and translated by cases at every install; one stop-time record with
eight writers; a frozen node needing a second, two-way fade with "held" feeders. The owner chose the rebuild
(the report's option C) on 2026-11-28, on the coordinator's recommendation: the plan's lists and the walk's conditions
stay; the runtime half is rebuilt on the Design's "wakes from dormancy empty" and "one state, one stop, one wake, one
input gain" bullets, with the report's twin as the oracle; ADR-0008 rules 4, 6 and 10 say so. Everything below describes the set-aside build. Only its rules on value outputs, the capped tail, static dormancy and
the hold for a running reader carry into the rebuild. Its mechanism (`installDormancy`, the fade into dormancy, the
held node, the byte of four states), its tests, numbers, stated limits and "Left" items are not the tree's; the
rebuild's are in steps 7, 8, 10 and 11 and in the ledger entry for step 6.

The first build: the plan carries, per stage, the reader and feeder lists as typed arrays (`instrument/plan-dormancy.ts`,
`PlanStage.dormancy`): per node its flags (not heard, `sideEffects`, may go forward dormant) and its readers with how each
reads (an input, a sum, a binding, a route, a pair's input, the engine for a node's or a use's switch, a use's pair, a
shared reader of a voice node), and for a node that can go forward dormant the feeders of its audio inputs with the uses
each feed crosses and the ports (the ports for step 8's `live`). A boundary point has no list: its buffer is its
producer's output. Nothing is compiled where nothing can be dormant. At runtime (`instrument/dormancy.ts`) a byte per
node per stage copy, voice × lane included, says run, dormant, fading out or fading in; `stage.skips` stays null while
every byte is "run", so the rest path is one null check a node. **Static**: a node not `heard` never runs, in every
stage, the global one included (the coordinator's reading of decisions 5 and 18, taken into the Design and row 5).
**The walk** starts from what would run and only takes away, backward then forward, until nothing changes, so a loop of
reasons cannot leave a needed branch asleep; a node fading by its own switch or still to be read as in a first block is
never taken away. It runs at the block's end after every switch read, the shared stage before its voices (backward
across the boundary reads the shared result), where a switch went off, came on or began or ended a fade, a forward tail
ended, a dormancy input fade ended, the shared stage walked or a global switch moved, and at the end of a voice's first
block where something may be dormant; the global stage is never walked. A first block (a voice from silence, a reset,
the block after an install) runs every part not switched off but the unheard ones. A dormant node goes through the
switch's mechanism: skipped as an off one, its outputs cleared once, its readers' sums leaving it out, rule 5's holds
through `settle()`, rule 6's reset from the stop time and the tail taken at the stop. What keeps a node awake: a
bypassed reader its pairs' inputs, an off node with a latency line while it feeds it, a switch's sources and a use's
socket sources while the uses around the switched part run. Forward dormancy counts the tail from the held values at
the block the feeders stopped; keeping it current is step 7's (the count's start and the tail are kept for it).

**Rules the first build added (set aside where the rebuild says otherwise), the owner having left the calls to the coordinator on 2026-11-25 ("do what's required or
recommended"), each for the owner to confirm at the landing:**

* **A node that keeps its input in its state fades its inputs out before it goes dormant and in when it wakes**, on the
  switch's own tracker (`trackAt`, shared, not copied; a speed per node beside the dormancy level), a reader back
  mid-way turning the fade round with a continuous slope, the node's own switch multiplying with it. Without it a delay
  that went dormant while its source ran on replayed the junction one delay time later (−23.7 dBFS; −69 with the
  fades). What still goes round in a feedback loop resumes where it froze (rule 6). ADR-0008 rules 4 and 10.
* **A hold is kept only for a running reader** (rule 5's lead-in); a reader that is not running follows its source
  again when both wake.
* **No forward dormancy for a node with a value output that has a reader** (the follower, the level meter, the pitch
  detector, a compressor whose `gr` is wired), compiled from the ports and the readers: a cleared value output is not
  the node's value at rest (a dormant meter read 0 dB, and a gate made of it opened by itself 2.78 s after its source
  stopped; the pitch detector fell to 0 Hz against its doc; `gr` held 34.8 dB or jumped). The tails the first rework
  gave the follower and the meter were taken out again with it; the two nodes are HEAD's. ADR-0008 rule 8.
* **No forward dormancy for a node whose tail reaches the 30 s cap**: a delay at 2 s, feedback 0.95 (208 s) was cut at
  30 s with its echoes at −6.7 dBFS. ADR-0008 rule 8, ADR-0005's `tailSeconds` row (sleep the same, step 7).
* **Installs**: a kept node the new plan does not hear takes the new plan's byte and is stopped where it ran, so its
  absence counts from the install; a kept node unheard before and heard now fades its audio inputs in; any byte the
  install moves marks the copy walked, so a voice from silence starts as with no install.

**Existing tests changed** (each named to the owner before): `install-by-identity.test.ts`' "an install nobody hears…"
asserted that an unheard delay runs its input fade (3 blocks); it never runs now, so 2 blocks and a settled fade, the
heard-later case kept in it (−67.7 dBFS). `use-differential.test.ts` renders with `setDormancyDefault('static')`: the
oracle tests the boundary, and an oscillator before an off use freezes a fade later in the use than in the
explicit-gain twin; `dormancy-differential.test.ts` holds the walks over all 1440 of its cells. Ten files had a fixture
made heard with no assertion touched (`executor`, `curve-edges`, `latch`, `param-table`, `ramp`, `audio-rate`,
`channels-per-wire`, `smoothing`, and the two `effective` tests: a *Track out*, a *Display* or `fixtures/heard.ts`).

**Found**: the shipped content has one unheard node, Glass Rain's Mallet's unwired *Starts low* multiply
(`n_mallet/flatten`, in the global stage of *bells*, *drops* and *arp*), now skipped; golden exact.

**Reviews and rework.** Correctness, DSP, performance and docs on the first build, then two rework rounds, each with a
correctness and a DSP review of its delta. Round 1, six blockers, each reproduced by the coordinator: the dormancy fade
turning round with a corner (−57.8 dBFS, now −82.1); the capped tail; the dormant meter and the pitch detector; a kept
dormant node the new plan does not hear running for good (30 of 30 blocks); an idle voice's next attack faded in after
an install (0.878 in block 0); and, found by the generated graphs once they had filters, delays, reverbs and bypass, a
reverb read only by a held delay sent to fade in from 0 without having faded out (−15.5 dBFS; a held node read again
now turns round only if it had begun fading out). Round 1 also built a "fed since reset" byte so that a node never
fed waits out no tail; both delta reviews found it wrong for a feeder bypassed from its first block (echoes cut,
−20.7 dBFS; −1.1 after an install), and **round 2 took it out whole**: the other velocity layer's switchless filter
runs its 58 blocks again, for step 10 on step 7's silent buffers. Round 2 also fixed a delay inside a use off longer
than its tail, unheard by one install and heard by the next, not being reset (0.1 of echo out of silence), and closed
the mutations that survived (the cap in one place, the speed carried by an install, `wake` with no clock, a voice value
output read only by the shared stage); the differential test leaves unheard nodes out of "away" (6470 of 7200 blocks
compared bit for bit where 2632 were) and bounds a wake against the same window of the walk-less render.

**Stated limits (set aside)**: a voice sounding at an install runs its dormant parts in
that block, so their state moves on (an oscillator's phase by a block; −22.5 and −15.3 dBFS against no install, second
difference −88.4 and −78.0, no click); a stateful node dormant at a voice's end is reset at the next start from
silence, where the walk-less render resumes its state; a route from a switched-off or backward-dormant level meter
reads 0, which is 0 dB (so since step 2); the first block runs every part not switched off; a node with a read value
output or a capped tail never goes forward dormant, and neither does a node that was never fed until its tail is out.

**Left (set aside).** For step 7: the forward tail kept current; sleep reading the same two "never" rules. For step 8: `feedPort`
and `feedOutput` are compiled and unread. For step 9: the per-node state in the status. For step 10: about 4 to 6 ns
per statically skipped node a block (the unwired pair, over its floor in three of eight runs by under 6 ns), unheard
nodes left out of the stage's loop; the voice→shared boundary summing a dormant producer's zeros (about two thirds of
the voice pair's +5 to +18 µs) and about 24 ns per skipped voice node-copy; every sounding copy walking when a shared
or global switch moves (0.65 ms on the 80-node voice at 32 × 4, twice a toggle); six arrays per copy where two would
do, and all of them for a plan with only unheard nodes; the build +0.2 to 0.35 ms an instrument, heap +2.1%, the posted
plan's typed arrays 344 to 634 B on the flagship, clone +2.7 to 5%; switch slots 19 to 20; `firstRead`'s allocation on
the note-on path (`scene/dormancy`, about 2 B a block, its site not found; the `Infinity` it passed is gone); the
never-fed node; a bypass leftover that runs down after an install raising no walk (CPU only). Nits kept:
`setDormancyDefault` and `dormancyWalks` are in the barrel and the counter counts on the audio thread; a plan with a
part stored off walks once at each note-on (the Design says so now).

Numbers (set aside): the 0 µs pairs, heavier above lighter in µs a block with the lighter's floor, the coordinator's last run at
load 4.9: switched off +0.005 (0.079), off reader −0.003 (0.036), unwired +0.017 (0.057), selector by `active`
bindings −0.005 (0.358), the voice pair on the flagship at 8 × 4 +5.0 and, with no boundary crossed, +4.5 (6.8); one
voice's walk on the flagship at 32 × 4 2.8 µs, 3.6 with *Level* off and the rest dormant (under the 10 µs bar);
toggled every third block +16 µs a block for 8 voices × 4 lanes; a chord's note-ons +10 µs in 831. Velocity layers:
the own layer 20 of 20 blocks, the other 0, its LFO 1; the output the two one-layer instruments summed, bit for bit;
second difference −64.6 dBFS. The dormancy fade over 504 patterns worst −78.4 dBFS; the reviewer's about 8000 renders
of single nodes and chains worst −74.7; the switch's own fades bit for bit HEAD over 918 renders. Shipped content: 0
walks at a note-on. Scenes against HEAD in one session, interleaved: +0.2% median (8 runs a side; +2.2% in a loaded
first batch), HEAD against HEAD −0.03%; presets +0.4% median, largest +3.2%, none over 10%. Against I4a's baseline the
tree and HEAD both read about +8% at this week's load (2 to 6): the exit criterion's comparison waits for a quiet
machine. Allocation probe 173 rows, each within 1 B a block of HEAD but the rows that move by run (`scene/steal`),
`scene/switch` 0, `scene/switch-use` 0, `scene/switch-bypass` 0.869, `scene/dormancy` 2.2. Mutations: 21 on the first
build, 17 on the rework, each failing a test.

Step 6: dormancy, built twice. The first build is recorded above and was set aside; this is the rebuild the owner chose on
2026-11-28 ([REPORT-i4b-dormancy](REPORT-i4b-dormancy.md), option C), by a fresh senior on Fable 5.2, with the oracle
written in parallel in a worktree by a second senior who did not see the rebuild. **Kept from the first build**: the
plan's lists (`instrument/plan-dormancy.ts`: per node its flags and its readers with how each reads, the feeders of a
forward node's audio inputs with the uses each crosses, and now `outside`, whether a stage reads another's), the walk's
conditions (backward then forward to a fixed point, a node whose own switch fades never taken away), its triggers and
order (the block's end after the switch reads, shared before voices, the global stage static only), static dormancy in
every stage, rule 5 through `settle()` with a hold only for a running reader, no forward dormancy for a node with a read
value output or a tail at the cap, the harness and the probe's scene, the ten fixture-only test edits, the rewritten
`install-by-identity` case and `use-differential.test.ts` rendering with the walks off. **Rebuilt**, on the report's four
rules:

* **State with the node.** Whether a node is dormant, its wake fade's frames left, its forward count's start and "the
  reasons that have held since it last ran" are slots of the switch's state (`AWAY`, `HALT`, `SINCE`, `WAKE`, `QUIET`:
  24 slots a switch), which an install shares with a kept node. Per copy only derived bytes remain. An install runs the
  ordinary walk at the adopt for the copies that sound, with no branch on what a node was; an idle copy is left
  `unsettled` and put right by its next start; a copy at rest whose read stages are at rest is not walked.
* **One byte of reasons, one stop, one wake** (`instrument/suspend.ts`): inside a use that is not running, dormant, not
  heard, and a bit kept for step 7's sleep, tested once in `runStage`. `haltSwitch` ends an own fade in flight, clears the
  outputs once and records when the node last ran only if it ran since; `resumeSwitch` judges the wake once when the
  last reason goes. Step 4's use gate goes through the same two (`stopInside`, `wakeInside`, `settleGated`, `clearGated`
  and the first build's four dormancy twins are gone), and a producer kept from its turn clears again after a use's
  chain wrote into its buffer (`rearm`).
* **One input gain.** Under any fade a node's sources go to the scratch once and every fade in force (an install's, a
  use's, the switch's, the wake's) multiplies in; a latency line's gains the same way.
* **A node that keeps its input in its state wakes from dormancy reset**, its audio inputs in over one fade on the
  switch's curve from the wake block's first frame, its wired parameters fresh. It stops at once; there is no fade out,
  no held node, no turn. A node with a tail and no audio input keeps rule 6; for the wake a node with a latency counts
  as keeping its input. A voice's start from silence is a first block: a node dormant in the last block the copy
  rendered is reset there with no fade, by one start path (`startFromSilence`) that runs whether or not the copy walked,
  was adopted or was left idle through an install.

**The twin** (`dormancy-twin.test.ts`, `dormancy-twin-fixtures.ts`): 1023 generated cells, each rendered a second time
with dormancy off while the test itself skips, resets and fades every node on a schedule it predicts from the patch's
wires and the switches' states alone; the two renders agree within 1e-6 through every wake and install, and the
schedule matches the `process` counters. It failed 677 of its first 987 cells on the first build and all seven faults
the report predicted; its own eight mutations each move its output or its counters. It does not generate bypassed
uses, latency lines, sends or sinks inside uses, latched parameters or a binding from a source that can go forward
dormant: `dormancy.test.ts` (87 tests), `dormancy-wake.test.ts` (25) and `dormancy-start.test.ts` (13) hold those, the
report's N1 to N7 and blocker 8 among them, each failing on the first build.

**Calls the coordinator made under the owner's delegation, for the owner to confirm at the landing.** (1) A voice's
start has no fade. The coordinator first had a rule-4 node's input faded there (the first DSP review measured a tick of
−9.5 dBFS where a free-running oscillator enters a comb reset at the start); the next review measured the cost (with the
envelope before the node, a reused voice's attack 9.4 dB down in its first 2 ms against a new voice, 28 dB on a
resonant filter), and the fade came out again: a first block has no fade (rule 1), a reused voice starts as a new one
but for a free-running source's phase, and the tick, which HEAD has where such a node is switched by its own `active`,
is BACKLOG X29. (2) Two places where step 4's use gate now follows rule 6 and HEAD did not, both audible and now pinned:
a member whose switch was fading on when its use stopped resumes its line when the use is back inside the tail (HEAD
reset it), and a member switched off and on while its use is off is reset past its tail (HEAD replayed echoes 100
blocks old). (3) `reverb-tank.ts`' `reset()` rewritten by index (it allocated, and a wake now resets it), outside the
step's named files, sound-neutral by review. (4) The compressor stays without a tail (a tail would change its switch's
fades), so it resumes its gain reduction.

**Reviews and rework.** Correctness, DSP, performance and docs on the rebuild: correctness no blocker (2400 fuzzed cells
of overlapping reasons with installs clean, where the same fuzz flags 10 of the first build's; the stop time written in
one place; no install cases), performance none, DSP two (a forward-dormant node writing a bypassed use's output looped
its own last block, −32.4 dBFS and a buzz at −32.8 where silence belongs; the voice-start tick). Round 1 fixed those and
the shoulds (a stale `HALT` after an install that removes a use; the adopt walking every built copy, 2.3 to 2.66 ms on
the audio thread for the 80-node voice at 32 × 4 against 1.0 at HEAD, now 1.04 to 1.08; the walk for another stage's
sake only where the plan reads it; a latency line's wake fade, −40.5 dBFS to −91.1; three unpinned behaviours; the
harness's voice pair as paired differences). Its delta reviews found three blockers, all in the start path: the
softened attack above, a voice started twice before its first render, and an idle copy keeping its forward count
through an install (a filter dormant at block 0 where block 18 is right, −32.5 dBFS apart). Round 2 put one start path
in their place and took the fade out; the twin gained the cells that were missing.
Round 2's delta reviews: DSP none (attacks equal a new voice's, rings not cut, installs inaudible, the 648 use cells bit
for bit HEAD); correctness two, both a wake fade started in a voice's first block by a path the one start path did not
cover (a node dormant and then gated by a use keeping its dormancy mark through the start; an install between a note-on
and the voice's first block). **A third round, which the owner allowed on 2026-11-28** with a scope cut as the fallback
(nodes that keep their input never dormant in the voice stage), put the rule where a wake fade is made and nowhere else:
the stage's clock carries the clock of its last start from silence (`CLOCK_START`), `resumeSwitch` sets no wake fade and
counts any absence while the two are equal, and the start strips every dormancy mark that does not hold now from the
node's own state (`startSwitch`); `settle` lost its any-absence argument, so no caller can forget it. The twin gained the
two shapes and works a voice's start out without an engine flag.
Its review found no blocker and no fault in the start path. (5), with the calls above for the owner to confirm: in a
voice's first block every wake counts the absence as longer than any tail, so a use read on there resets its members
that declare a tail as a node's own switch read on there already did (a comb at feedback 0.995 inside a use that was
off at the last note's end rang on at 21.97 at HEAD, and starts empty now); pinned by a test.

**Stated limits** (for `reference/limits.md` at step 11, which lists them): a dormant effect wakes empty and builds its
tail again (a reverb read again after 100 ms is silent for its first 50 ms; a loop that cancels itself can be up to
9.5 dB louder for one loop time); a woken node's wired parameters start from their sources' frame 0; the tick of
BACKLOG X29 (worst −9.5 dBFS, a step 4.5 ms into the note, the first 10 ms peaking 4.4 dB over a new voice's;
identical frames at HEAD for the own-switch case); a compressor resumes its gain reduction and swells back over about
300 ms; a free-running LFO or oscillator resumes at its frozen phase, a tempo-synced LFO out of phase with the
transport; an envelope that was dormant hears a note-off late; a voice whose boundary outputs are dormant ends earlier,
so voice allocation can differ from the walk-less render; a delay or reverb in the shared stage whose reader is
switched by a voice's velocity wakes a block late with its input faded; a binding whose source is switched off while
its reader is dormant holds 0 at the reader's wake; a kept switchless node dormant before an install and running after
ramps its tables for a block; a use's bypass keeps its input's sources awake whether or not its output is read; a
node never fed waits its tail out (58 blocks for the other velocity layer's switchless filter); no forward dormancy
with a read value output or a tail at the cap; a route from a meter that is not running reads 0 dB.

**Left.** For step 7: the forward tail kept current; `REASON_ASLEEP` and the silent count in the switch state; sleep
reading the two "never" rules; whether forward dormancy moves onto the buffers' silent states (the report's section
5.5). For step 8: `feedPort` and `feedOutput` compiled and unread; `atRest` learning the live ports; the 50 ms timer
in the switch state. For step 9: the per-node state in the status. For step 10: the voice pair (a dormant branch on
the flagship at 8 × 4 about +9 to +15 µs on 385, two thirds the voice→shared boundary summing its zeros, the rest 31
to 35 ns per skipped node-copy, a sink copying its one live source where `SumAlias` would read it in place; the
branch running costs about +120); about 4 ns per statically skipped node; the build at 32 × 4 +15 to +19% (the other
shapes +1 to +7%), heap +2.1%, the posted plan's typed arrays 344 to 634 B on the flagship, clone +3 to 5%; the
note-on allocation in `scene/dormancy` (about 2.1 B a block, sites `RunningTable.evaluate`, `valueAt`, `denormAt` at
a voice's first block, HEAD's own). No blocker, kept: `AWAY` (a reader's hold mark) is not stripped at a start while
the node stays gated (not audible in the reviewer's two tries); the wake fade inside a use's own two fades has no
audible part, so a mark carried to a mid-note wake is caught by state only; a dormant-then-gated node whose use is
read on in the first block is reset twice (harmless); a latency line's gains lack an install's fade (no shipped node
has a latency); `setDormancyDefault` and `dormancyWalks` are in the barrel; two equivalent mutations survive in
`restartDormancy` and one in `atRest`; found and not this step's: a use read off in a voice's first block whose member
has a bound switch is not reset when the use comes on later (HEAD's); a shared-stage reader whose `active` is bound to
a voice's velocity fades in at each note (HEAD's).

Numbers, the coordinator's runs on the final tree unless said: 7383 unit tests; the twin 0 failing of 1083 cells and
42 pairs; golden 184, the 61 renders exact, block mode exact; smoke 278, audio 37; links 165 files; the switch's own
fades identical to HEAD in 918 renders, a use's in 648 cells (the DSP review). The 0 µs pairs, heavier less lighter in
µs a block with the floor: switched off −0.006 (0.013), off reader −0.013 (0.024), unwired +0.015 (0.018), selector by
`active` bindings +0.025 (0.222), the voice pair +14.7 (16.5; outside its floor in the engineer's runs at +13.4 to
+15.6, for step 10). One voice's walk on the flagship at 32 × 4: 2.5 µs, 2.9 with *Level* off (the bar is 10); toggled
every third block the walk is cheaper than static by the branch it stops (363 against 400 µs a block); a chord's
note-ons +0.3%. Velocity layers: the own layer 20 of 20 blocks, the other 0, its switchless LFO 1; bit for bit the
two one-layer instruments summed. The wake over 504 patterns × 7 node types × 3 block sizes: worst −80.1 dBFS at the
output, −90.7 at the node's input; the report's N1 to N7 −90.7 or better where the first build read −20.3 to −35.8.
An install's adopt on the audio thread for the 80-node voice at 32 × 4: 1.04 to 1.14 ms against HEAD's 1.0 (2.3 to
2.66 before round 1's fix). Scenes against HEAD interleaved +0.3% median, presets +0.76%, none over +4.3% (the
performance review, on the rebuild before its rework); against I4a's baseline both trees read about +8% at this
week's load, so the exit criterion's comparison waits for a quiet machine. Allocation probe 173 rows within 1 B a
block of HEAD, `scene/switch` 0, `scene/switch-use` 0, `scene/switch-bypass` 1.06 (HEAD 0.99), `scene/dormancy` 2.2.
Mutations: 56 on the rebuild, 41, 22 and 13 on its three rounds, the survivors named above. Commit: 5f4adc7.

After step 6, 2026-11-28. **The comparison with I4a that waited for a quiet machine** (load 2.0 to 2.4): against I4a's
recorded baseline the tree reads scenes and presets about +10%, but I4a's own code (`git archive e86b154`) run now reads
+6.9% (scenes) and +7.1% (presets) against its own record, so the machine has moved since the baseline was taken, not
the engine. Timed in one session, interleaved (I4a, tree, tree, I4a; `engine-cpu` and `engine-presets`): the tree
against I4a's code, scenes +2.4% median, the largest `low-light/6-build` +7.0%; presets +2.5% median over 319 rows, the
largest `factory/drums/clap/per-voice` +7.6%; no row over 10% (the exit criterion's bound); the two runs of each tree
within 0.7% of each other on the median. Step 11's comparison is taken the same way, both codes in one session, since
the stored figures no longer fit the machine. **Step 7's open question** (the report's section 5.5), which the owner
left to the coordinator: forward dormancy moves onto the buffers' silent state in step 7, one mechanism with sleep;
step 7's text, its check, the Design's "Sleep" and steps 8 and 10 say so. Why: one statement kept in two mechanisms is
what the report found under every fault of step 6's first build; the silent state answers by construction what step 6
had to leave (a node never fed waiting its tail out, a forward wake fading twice, a wake a block late), and it makes
step 8's router a matter of marking an output silent. Its cost: step 7 takes out step 6's forward half (the feeder
lists, the forward count, the walk's forward pass) and the twin's schedule changes with it.

Step 7: sleep and the tails from held values, forward dormancy on the buffers' silent state. Built in parallel: the mechanism
in the main checkout (`instrument/silence.ts`), the twin extended to silence and sleep in a worktree by engineers who did not
see it (1508 cells; it passes). The two step-7 Fable engineers hit their limit mid-round and were replaced by fresh Opus seniors
(the owner's model rule, `dev/agent-assignments.md`). **The owner's calls while building**, all written into the Design's
"Sleep": silence keeps its cause, stopped or quiet; a part stopped by silence keeps listening on everything it reads; the count
starts again after another absence; the wake's fade follows backward dormancy; the deadline from the count's start and the
longest tail; verify before stopping (a node stops only if its last counted turn's output was under −80 dBFS), after three
review rounds each found a corner where a filter's tail estimate was short; nothing stops in the block after an install (a
narrow fourth round, allowed with "commit whatever its review finds"). Reviews: four on the build, then correctness and DSP on
each round; blockers fixed: a shortened tail cutting (−7.8 dBFS), a sleeping node never waking after an install, a reused
voice keeping "fed", per-block declarations and allocation, the filter and EQ tails from the peak (cuts from −44 to under
−80), a shared tail cache across voices, a gain-0 shortcut of the coordinator's (+44 dBFS), the guard reading zeroed buffers
after an install (−64.4); one engine-side departure from the twin found and fixed (an audio-rate table "moved" by a 1e-14
recomputation). **Stated limits** (for step 11): an amplifying node with no tail (a gain) fed a quiet input stops at once;
input under −100 dBFS arriving while a node is stopped is dropped; a sleeping node's watched values stand still; silence does
not pass a switchless node; a global producer's wake seen a block early (counters only); a node never fed in a chain behind an
off part waits its own tail (only the first stops in block 2). **Left for step 10**: the sleeping return +0.11 µs a block
over the empty one (the entry scan; an `Int32Array` scan measured −0.034 µs); the declarations' returned double boxing
(`scene/sleep-knob` 7.95 B a block; a `Float64Array` out-slot is a contract change for the owner, with X24); `7-drop` 5.1 B a
block from late tier-up in the probe's windows (0 on a second measurement); the probe's warm-up rule; a use's fade scaling a
member's output before the guard reads it (unverified); no install-over-guard case in an instrument's shared or voice stage;
a zero-frame block after an adopt clearing the mark; the modulators running on behind sleeping parts; the highpass at low Q
declaring up to 15× its ring; `fullRate` carrying two meanings. Numbers: 7438 unit tests; typecheck; links 165 files; golden
six renders beyond 1e-6 against I4a, all under −104 dBFS ([changed-renders](../../measurements/engine-pi-i4b/changed-renders.md)),
then retaken into `docs/measurements/engine-pi-i4b/` at 3b943a0 (golden 184 exact against it); smoke 278, audio 37; scenes and
presets against 44222dd, no row over +10% (worst scene `low-light/7-drop` +5.4%, presets +4.1%; `demo/4` −29.6%,
`low-light/arp/idle` −13.6%); allocation probe 175 rows, `scene/sleep` 0, `scene/switch` 0, `scene/switch-use` 0. The
check's "the empty return's cost within the floor" does not hold (+0.11 µs, the scan): for the owner. Commit: 3b943a0.

Step 8: the routing nodes. *Audio selector*, *Audio router*, *Crossfader* and *Audio switch* (`audioSelector`,
`audioRouter`, `crossfader`, `audioSwitch`; `dsp/nodes/routing.ts` holds their ids, gain tables and the `Choice`
state), lifted, in *Routing*, switchable, appended last to the registry, with docs and previews (`previews/routing.ts`).
Ports `in`, `in2` … `in8` and `out`, `out2` … `out8` (ADR-0003), labelled from 0 like the index; the fade parameter is
`fade` (ms). **The contract:** `DspNode.live` (a bit per input, `1 << p`, and per output, `1 << (16 + o)`; always a
small integer), `NodeDefinition.routing` (marks a routing node at plan time), `ProcessContext.midBlock` (true for a call
that is a segment of a block but not its last). **How it runs:** `runStage` reads the first instance's `live` after its
turn into the stage's routing state, and a changed mask makes a walk due; the reader lists carry the reader's input
port, and `readsNow` drops a read at a port the mask leaves out; a router's or switch's unwritten output counts as
stopped in `silentNow`, cleared once; the switch off reports no input either, so its upstream goes backward dormant;
`atRest` and `restsOver` check the live ports (`routesAtRest`); a voice's start from silence resets the routing nodes
(`restartRouting`), and an install's adopt refreshes every kept node's mask before its rest check and walk
(`refreshRouting`). A choice is read in the block's last call only, pending in the block it arrives in, its fade from
the next block's start, so the branch it fades to is woken at that block's end and runs from the fade's first frame
(the coordinator's reading of the check's "having run a block", which is what the Design's mechanism gives; ADR-0008
rule 11 and the Design say so); a move during a fade waits for its end. The fades of the selector, router and switch
are the switch fade's raised cosine (the coordinator's call); the crossfader is sin/cos equal power and hears its
position a block late through a 128-frame raised-cosine ramp counted across calls, a read mid-ramp carrying its slope,
its gains mirrored past the ends where that overshoots. **The owner's calls while building** (2026-12-02; the Design
and the decisions' lead-in): a routing node never stops by silence, and silence passes through it by the ports it reads
now (rule 8 alone would stop a selector whose chosen input fell silent, and the branch it moved to would never wake);
the 50 ms rule as written (every move keeps every wired port live until the choice has held 50 ms, about 19 blocks; the
timer lives in the node). ADR-0005 (`live`, `routing`, `midBlock`, "Blocks and events": a value read at a block's end is
read in its last call) and ADR-0008 rules 8 and 11 follow decision 19 and the owner's calls. Velocity-layer and
engine-slot examples are in `instrument/routing.test.ts` only.

**Reviews and rework.** Four reviews on the build; blockers: a click where an instrument splits a block at its own
note events (a choice taken mid-block faded in a branch still dormant: selector −36.5 dBFS, crossfader −20.8; now as
the whole block, bit for bit, −69.6 and −67.3), and a kept node's mask stale at an install (−12.0 dBFS; now −77.1).
Shoulds fixed: the crossfader's ramp followed the call size (−20.0 dBFS at calls of 1), then a straight ramp left a
corner on a full jump (−58.2); now −84.3 at its worst phase at calls of 128, 37 and 1. A test that could not fail
(the left branch's dormancy) rewritten; ADR wording. Round 2's carried-slope ramp brought a third blocker (a ramp
overshooting below 0 read as a first block, a 0.28 gain step at calls of 37), fixed in a narrow third round the owner
allowed with a fallback named (the straight ramp, its corner a stated limit), not needed: a `started` flag, −79.5 dBFS.
The step's engineer reached about 646k tokens and handed over; a fresh senior did the three rounds. **Recorded, not
fixed:** the crossfader's ramp makes a ripple at the block rate under modulation (375 Hz, −87.4 / −69.0 / −50.1 dBFS
for LFOs at 2, 10 and 30 Hz on 0.5 inputs, against −98.8 / −70.9 / −51.9 for the straight ramp; masked, no click); a
carried ramp overshoots up to about 0.08 past an end (the other input in at about −18 dB inverted, equal power kept);
the crossfader's `lift !== 0` live clause decides nothing (the 50 ms rule covers it); the `ended` bit keeps a left port
live one block more; no routing node declares bypass pairs (decision 7 lists none), so bypass is off for them; a fade
time of 0 is a hard cut; `audioSelector/curve` and `audioRouter/curve` at 0.085 B a block (no site found). **Stated
limits** (for step 11): the 50 ms rule wakes every wired branch, and for the router every output's readers, for about
19 blocks after any move; an audio switch's downstream wakes a block after it turns on, when the signal arrives; a
routing node in the global stage makes nothing dormant (decision 5); one switched back on by its own `active` resumes
its old choice and then crossfades; a binding from a router's output reads its zeros, not a hold; `verification.md`'s
probe section and `common-changes.md` do not name the routing rows and fields yet.

Numbers, the coordinator's runs on the final tree: typecheck clean; 7482 unit tests; golden 184, the 61 renders exact
against 3b943a0; smoke 278, audio 37; links 166 files. Performance (on the build, against 8278930, interleaved, load
1.9 to 3.8): scenes +0.3% in sum (median +0.6%, worst `glass-rain/2-rain` +2.9%), presets +0.5% (worst
`glass-rain/ticks/pattern` +3.9%); per node, µs a block mono: gain 0.122, selector with one live input 0.088, router
0.099, crossfader 0.127, switch 0.078. Allocation probe 192 rows: the 16 routing rows and `scene/routing` 0 but the
two `curve` rows above; `scene/dormancy` 2.90 at HEAD and here (step 6's 2.2 was stale); the other moved scene rows
moved between runs of one code (V8's tiering). Commit: 03905a9.

Step 9: the patcher. Built in two parts in parallel, joined by the status type the coordinator wrote into both briefs
(`POWER_*`, `PowerStatus`, `powerNodeKey`): the engine's per-node state by a senior in the main checkout, the patcher by
a junior in a worktree, merged by hand. **The per-node state** (decision 24): `EngineStatus.power`, present whenever
`effective` is, one code per flat id of the watched owner's nodes and uses in `patch` and `fx` (running, off, bypass,
unheard, unread, unfed, sleeping, idle), read on the render thread beside `EffectiveReport` (`PowerReport`, `GraphPower`
in `instrument/power.ts`; a layout built once per graph object, nothing allocated between revisions). Read only: a
watched render is bit for bit an unwatched one through steals, fades reversed mid-way, a selector moved, uses switched
and an install. The order in a copy: the part's own switch (where its fade goes), the uses around it outermost first,
then unheard, dormant, stopped by silence (unfed where every cause is stopped, sleeping where one is quiet, step 7's
`SWITCH_HUSH`). A voice node: with no voice, the same order on the template's switches at rest, then unheard, else idle;
with voices, the newest voice's off, bypass or running, else running if any copy runs it, else the newest's cause
(unheard returns at once). A use that is on reads its members (all unheard: unheard; else unread, sleeping, unfed,
idle; members off or bypassed by their own switch left out; only members with a switch count). `modulePairLatency`
compiles a one-use insert graph to give *Ports & knobs* a pair's latency. **The patcher**: the power control in the
header of every card whose shape has `active`, uses included (a click toggles; right-click or long press offers
*Switch on/off* and *Bypass* where `bypassable`); with the socket wired it shows the state, is disabled and its tooltip
names the source; `nodes.power` (not offered under a wire) and `nodes.bypass` (under a wire it sets only
`whenInactive`, rule 2); `data-power` from the status, the stored power where there is none (idle, a note graph, no
watch); the cause tooltip on every dormant or sleeping card's header ("nothing listens", "nothing arrives", "not
selected by *X*" where a running routing node reads or feeds it, through the shown graph for a use); a routing node's
card shows its choice; the module editor's banner and its members' looks by their flat ids, from a session-only record
of the use each level was entered through (`GraphViewStore.uses`, nothing persisted); *Ports & knobs* lists the pairs
(the default marked, add and remove of one transport, a declared pair `bypassPairs` does not give shown as not passing,
each pair's latency); the step 1 *Power* select gone. The smoke spec `pulse/power.smoke.spec.ts`; the context-menu
spec's and `nodes.test.ts`'s pinned menu lists gain *Switch off*. Docs: `control-nodes-and-panels.md` (the power states,
the select), `workbench.md` (the Nodes menu), `gotchas.md` (a menu in a portal inside a draggable header: React bubbles
its pointer events to the header, which must ignore targets outside its own DOM; it took the *Bypass* click),
`verification.md` (the *Power* probe scenes).

**Reviews and rework.** Four reviews on the build, no blocker; shoulds fixed in round 1: a use whose members were all
dormant read running; an unheard voice part read idle with no voice; the voice scan on unheard (647 µs a read at 32 × 4
on `voice80Patch` with every copy forced unheard, now 2.4; normal 3.5 in the engineer's run, 0.62 in the reviewer's);
the curve's first frame for a switch not yet read; no cause tooltip on dormant cards without a power control;
`nodes.power` under a wire; no pair latency (rule 20); the banner missing with two uses of a module; the docs the step
made untrue. Round 1's delta review found a blocker: with no voice, unheard came before the part's own switch, so a
stored-off unheard voice node flipped from dormant to off at every note; fixed in round 2 (idle 1, sounding 1), with a
use's "not selected by" and the docs paragraph. Round 2's review found no blocker. **Recorded, not fixed:** with no
voice, a switch bound to a global-stage source shows its stored value where `firstRead` would read the source's frame
0 (a card bound to a control at 0 reads idle, off for the note, idle again; the owner left it so on 2026-12-02, a line
for `reference/limits.md` at step 11); `power.ts`'s header comment
and `control-nodes-and-panels.md`'s sentence on a voice part with no voice lag round 2's order (step 11); a node dormant
in every copy is scanned across all of them (0.7 to 0.9 ms a read at 32 × 4 with all 80 nodes forced, about 0.2 ms in
the reviewer's run; an unselected layer in every voice is the real case: a "dormant in every copy" flag for step 10);
`GraphPower`'s layout built on the render thread at the first read after a watch or a swap (as `EffectiveReport`'s);
`modulePairLatency` asks nodes at quality `normal` and one channel, and the UI shows it at 48 kHz (no sample-rate source
in `state`); `setPath` keeps a deeper level's use id when a level above changes (no caller does so); members inside
the module editor's looks are not asserted in the spec. From the DSP review, before this step: switching off a filter
that is asleep wakes the reverb behind it inside a use for about 1.5 s before it stops again as unfed (the count
starting again after another absence, step 7's rule), for step 10. Each check once by its role; the step's first
engineer passed 300k tokens and a fresh senior did the engine's rework.

Numbers, the coordinator's runs on the final tree: typecheck clean; 7548 unit tests; golden 184, the 61 renders exact;
smoke 283, audio 37; links 166 files. The allocation probe was run by the engineers before round 2's fix, and by the
coordinator on the committed tree (2d96337's code) afterwards, 194 rows: `scene/power` 1.643 B a block (trials 1.643,
1.787, 1.643) and its control `scene/power-unread` (the same scene watched, never read) 1.643 (all three), both over the
probe's 1 B tolerance and so not clean (the engineer's sites: `runStage` and `freshSwitches` at the scene's note); the
medians are equal, so no growth is measured from the read. `scene/telemetry` 0; no row moved more than 1 B from the
engineer's run. The permission check refused the engine engineer an edit to `tests/harness/alloc.test.ts` (the power
scene's expected codes with no voice), and the coordinator made it; the owner was told after the commit. The per-block path is untouched (types only in the track
runtimes); no scene or preset A/B was run. Commit: 2d96337.

Step 10: the cost pass, in two parts, one after the other, and the owner's addition. **Part A** (decision 14):
`PlanNode.read` (`plan-reads.ts`) marks every output with a reader and `NodeIO.read` hands it to the node; the Note node
writes only those. Unread outputs of one node share a scratch buffer, but not of a node the engine can stop for silence
(`listensForSilence`), which writes every output, since the check before the stop reads them all (rule 8). The
oscillator fills lanes only for parameters with a buffer (0.06 to 0.15 µs a call by the engineer's runs, not kept).
ADR-0005's `NodeIO` says so. **X23's 43 rows** ([x23-rows](../../measurements/engine-pi-i4b/x23-rows.md)): the Note node in
part in 41, the rest no cause found; 2 idle rows no cause found; the oscillator causes none. Against I4a 1.051 on a
stored run of another day (step 9: 1.082); I4a was not run again, so what is left of the rise is not sorted further.
**Part B**, what steps 2 to 6 left ([cost-pass](../../measurements/engine-pi-i4b/cost-pass/README.md)): fixed, the tables
that were the same in every copy (flagship 32 × 4 heap −5.3%, eight Low Light instruments −9.1%, garbage per edit −20%);
partly, the voice pair (`voice-silence.ts`: a voice leaves buffers its stopped node cleared out of its sums and its peak;
the size of the gain uncertain) and unheard nodes (about 2.7 to 2.5 ns). Measured and left: the switch state by offset
(at most 1.3% of the heap by the engineer's estimate, not stored; 310 uses and the pinned tests), the rest-state checks
(not settled, 0.65 to 2.37%), the walk at a shared switch (0.3 to 0.45 ms), the sink's copy (1 to 2 µs, estimated). **The
owner's addition:** the power state's read asks a copy's byte of reasons first (80 dormant nodes at 32 × 4: about 196 to
27 µs; 20: 51 to 7; one case 0.94 to 1.3).

**Reviews and rework.** Part A's blocker (correctness and DSP): the stop check had stopped reading unread outputs, so a
compressor slept with its gain reduction held (up to 0.261 a sample; an LFO on its threshold was enough) and the twin's
`peakOf` had been changed to match. Round 1 put the check and the oracle back and added 10 twin cells; the DSP scripts'
70 and 92 differing renders became 0, 300 random sessions equal. Part B had no blocker (13 586 render pairs and the
voices' states equal; "silent means zeros" 0 violations in 2529 instrument tests). Shoulds fixed: a truly split block,
the guards' own tests (`leftOut` and `!toClear` cover each other: no test separates them, said in the code), the "exact"
comment, ADR wording, the index, BACKLOG X23, the missing raw data, two bytes the new scan test did not hold.
**Found, not this step's:** the compressor that stops in plain silence with its gain reduction held, waking up to 26 dB
too quiet after 4 s (peak 0.0156 against 0.3248, threshold −40, ratio 10, release 500 ms; since step 7; no shipped
content has a compressor by a text search). The owner has it fixed next, on its own. **Recorded:** the same walk reads
about 340 or 430 µs by the folder its tree lies in, cause unknown (`dev/gotchas.md`), so small ratios between trees in
different folders are likely, not certain; `build/slice/real@48` p99 about 0.6 ms on both trees against 0.3 (not this
step's); idle preset rows +1.1% median, worst +4.3%. The owner accepted the probe's *arp* (0 or 1.71 B, cause not
proved) and the switch state as it is. Step 7's leftovers stay open, but for the compressor.

Numbers: typecheck clean; 7661 unit tests; golden 184 (the engineer's `render-references --verify`: 61 of 61 hashes,
before the last tests-only and power-read changes); smoke 283, audio 37; links 168 files. Performance review against
step 9 (folders differ, above): scenes median 0.981, presets 0.974, per-voice 0.958, no row over +10% that held up when
repeated; note alone 0.249 µs all read, 0.071 with three read. Allocation probe 194 rows, before the power-read change:
every node row as before; scenes that moved: *arp* 0 to 1.71, *steal* 0.77 to 0.85, *live-arp* 0.67 to 0.84, down
*live-arp-held* 0.87 to 0 and *switch-bypass* 1.06 to 0.87 or 1.06; the check's "scenes unmoved" does not hold to the
letter for *arp*, by the owner's acceptance. Commit: c80cbe8.

Step 10a: the compressor's silence (the owner's choice A). `DspNode.atRest?()`: whether what a node holds, with no tail and
no reset, could still audibly change what it makes of sound arriving now. `listen` (`silence.ts`) asks it last, right
before a stop by silence, fed or not, of every instance; nothing else asks. Only the compressor answers: at rest at a
follower state of 1e-12 or less. Its switch, bypass and other wakes are as they were (1536 and 1500 renders equal).
ADR-0005 (`DspNode`), ADR-0008 rules 8 and 9. The case: peak of the first two blocks after 4 s of silence 0.0156 before,
0.3248 now and awake. It stays awake after 0 dBFS for 0.139, 3.317 and 13.816 s at release 5, 120 and 500 ms. No other
shipped node was found with the fault (every type that can stop by silence rendered; *Edge* not exercised, it has no
audio input).

**Reviews.** No blocker. DSP: the whole engine against static, 400 renders, 0 over −80 dBFS (HEAD 248), worst −144.5; 5164
renders without a compressor bit for bit; a planted threshold of 1e-2 is seen. Shoulds fixed in one round: the twin no
longer saw a check that read only a node's first output (its ten cells run again with `atRest` out of engine and twin,
and `p < 1` fails); the exemptions in `dormancy-twin.test.ts` narrowed to 20 named cells and to `HOLDING`; the two ADRs'
wording. Not seen failing by a mutation of its own: that test's "in the very next block" line and the `HOLDING` slice.
**Check not met as first written**, its sentence amended by the coordinator and the owner told: an LFO on a compressor's
threshold or make-up behind a part that stopped departs from the awake render in the first one or two blocks of a wake
(worst measured −26.3 dBFS at 20 Hz on the make-up), by step 6's limit on a woken node's wired parameters, which every
node has. **Limits** (step 11): a quiet input that is not zero keeps a peak compressor awake while it is above 1e-12 (an
RMS one above 1e-6), CPU only; what follows a compressor stays awake with it.

Numbers: typecheck clean; 7698 unit tests (a theme test failed once in a loaded run before the last round, and passed in
the five runs after; not looked into); golden 184 (the engineer's `--verify`: 61 of 61, before the tests-only round);
smoke 283, audio 37; links 168 files; the engineer's probe, 194 rows, equal to step 10. No scene or preset A/B. Commit: bcd4508.

Step 11: the docs and the baselines. Built in two parts at the same time, the measurements in a worktree and the docs in the
main checkout, then joined in the worktree. A third engineer made the fixes after the reviews; the coordinator corrected
the last four passages. **The docs**: the files the step names; also `control-nodes-and-panels.md`,
`reference/formats-and-versions.md`, BACKLOG (X23 and X24 brought up to date, X30 and X31 new) and `power.ts`'s header comment,
the only change under `src/`. The step's line on a compressor's frozen gain reduction was out of date since step 10a, and
`limits.md` says what holds now. **The ADR check**: the sentence each of the 16 rows names is in its ADR (read twice); the docs
engineer also found each row's edit in its step's commit (`git log -S`). **The two reports**: what is open went to
`limits.md` and X30, two cases with no test among them (a shared-stage latency line fed from the voices inside a use that is off;
nested bypassed exits), neither shown broken. The files move to the archive when the plan lands.

**Measured** ([final](../../measurements/engine-pi-i4b/final/README.md)), both codes in one session, in turn (I4a, new, new, I4a).
*Holds*: scenes (worst 1.045 of I4a's, geometric mean 0.975); 318 of 319 presets (next worst 1.075, geometric mean 1.005);
X23's 43 rows (0.952 to 1.036, mean 0.997); the 0 µs pairs but one; the worklet's first callback (five *Drop* runs, 1.116 to
1.325 ms, no underrun); golden and `--verify` (61 of 61). *Does not hold, for the owner* (BACKLOG X31, X24, X30):
(1) `low-light/drone/idle` 1.118, 1.104 when repeated, no cause found. (2) Allocation over I4a's: *Drop* 5.14 B a block against
0.57, *arrangement* 4.42 and 4.97 against 1.56, no cause found (step 7 read *Drop* 5.1, then 0). (3) New scenes not at 0:
*switch-bypass* 0.87, *dormancy* 2.90, *sleep-knob* 7.95, *power* and *power-unread* 1.64 each. (4) The sleeping return, +0.12 µs. (5) The note-on blocks: +0.33,
+0.49, +0.48, +0.99 µs over the voice with one part, floor about 0.1, more than the owner accepted at steps 2 and 4; for the
uses the one-use voice got cheaper, the oscillators' full cost rose by about 0.1. (6) Not in the plan's check: **the build**.
A slice's p99 on the shipped content is 0.60 to 0.62 ms (I4a 0.34 to 0.36, the owner's bound 0.3); the flagship at 32 × 4
8.4 ms (5.5 to 7.2) and at 16 × 8 about 12.3 (5.7); an edit of the 80-node voice allocates 14.0 to 14.8 MB (6.9 to 8.2). Built
at each step's commit: the p99 jumps at step 2 and stays; step 7 doubles the 16 × 8 build; step 8 raises the 32 × 4 build and
step 10 takes most of that back. The steps are measured, the cause inside them is not. *Not measured on I4a's code, which has no
runner for them*: the 0 µs pairs, the walk (406 µs toggled, 403 static), the note-on blocks.

**Reviews.** Correctness, docs and performance; no DSP review, since no code changed but a comment. Two false statements
fixed (a never-fed node said to wait about 58 blocks, it stops after one; a generator said to run with nothing listening) and
a stale one (the newest figures named as I4a's), with the shoulds; a second correctness review of the fixes found no blocker,
and its four findings are corrected. **Left**: "must read 0" in `tests/harness/alloc.ts` (line 1604, the *power* scene) should
say "as *power-unread*" (tests are outside this step); the I4a worktree and this step's worktree to remove at the landing.

Numbers, the coordinator's runs: typecheck clean; 7698 unit tests (one full run before had one timeout, in
`plan-form.diff.test.ts`, at a load of 17; it passes alone and in the second full run); golden 184; smoke 283, audio 37;
links 170 files. The unit, golden and browser runs were on the joined tree before or during the last text corrections.
Commit: dcae7b6.

After step 11, 2026-12-03, the owner's calls on what it left: **accepted**, the `low-light/drone/idle` row, the note-on blocks
with parts off, the sleeping return's cost, and the new scenes that do not read 0 (*switch-bypass*, *dormancy*, *sleep-knob*,
*power*, *power-unread*); **to be investigated** before the landing, as step 11a, the slice p99 and the build time, the memory an
edit allocates, and the bytes a block of *Drop* and *arrangement*. `feat/engine-pi` was moved forward to 882b86b with the owner's
leave, the main checkout's older, identical copy of the docs discarded.

Step 11a: why builds and two scenes cost more ([build-causes](../../measurements/engine-pi-i4b/build-causes/README.md), patches kept, none
applied). **Causes, measured:** the 16 × 8 build and the flagship's slice p99, one function made inside `InstrumentBuild`'s
constructor (`instrument-build.ts` 600, step 7), through which a dropped build survives V8's young collections (why is not known);
the edit's memory, switch and listening data per copy; *Drop*, slow warm-up; *arrangement*, a filter's tail worked out again
at each clip stop. The content's slice p99 is switch and listening code and code not yet compiled; no fix moves it much (0.59 with all
five, I4a 0.34, the bound 0.3). **For the owner:** which fixes (the engineer advises 1, 2 and 5), and what becomes of the 0.3 ms
bound. The coordinator measured fix 1 again (16 × 8: 12.1 to 6.9 ms) and checked that the tree is unchanged. No review was run: no
code changed. Links 171 files.
Commit: 45c345f.

After step 11a, 2026-12-03, the owner's calls: fixes 1, 2 and 5 are built, as step 11b; fixes 3 and 4 are not. The slice p99 of about
0.6 ms on the shipped content is **accepted for now** in place of the 0.3 ms bound (a worse-case slice of up to 0.6 ms or more of the
2.7 ms an audio block has), as a BACKLOG item (X31).

Step 11b: the cheaper builds, fixes 1, 2 and 5 of step 11a ([build-fixes](../../measurements/engine-pi-i4b/build-fixes/README.md)).
`shared.entryOf` is made outside the constructor (`placeIn`). What a node's silence stop listens to is kept once per plan node: the
source buffers and ports (the plan's alone), and the last copy's number columns, which a copy shares only where its own are equal
(`at` and `paired` can differ between copies; `scanAt`, `liveAt` and `outBits` were not seen to). Bytes, switches, masks and
`through` stay each copy's own. Each type's tail function runs 500 times in `warmNodeCreates`, off the audio thread.

**The check.** The coordinator set the limits from step 11a's figures. *Met*: 16 × 8 build 6.4 to 6.6 ms (12.2 before, I4a 5.6);
flagship slice p99 0.18 to 0.19 ms (4.9; 0.17); an edit 11.5 to 12.5 MB (14 to 15; limit 12.5, met by 0.02); no scene or preset
over 3% slower on repeat (scenes 0.9994, presets 0.9963 of the base; *Drop* and one preset read 1.04 in the first runs); golden and the
61 renders exact; the twin, the module-use differential test and every suite. *Met only with the startup code run first*:
*arrangement*, 2.29 B a block in three full probe runs; the probe as it stands reads 4.09, over 3.5.

**Reviews**: correctness, DSP, performance and docs, no blocker. DSP: 3,186 cases, 160 million samples, none different, and three
planted faults seen. Planted faults in `at`, `paired`, bytes, switches, masks and `through` fail the new tests; `scanAt`, `liveAt`
and `outBits` shared without comparing do not. Fix 1 has no test of its own: only young collections show the fault, and the trial was
too unstable. Fixed: docs. **Corrected**: the heap a 16 × 8 build holds is not raised by the fixes (the row at base reads
7.72 MB, its buffers exactly 3/4 of the new row's, so it very likely misses one of four builds; about 10.5 in both by repeats; I4a 8.9,
cause of the rise over I4a unknown); *session-audio* 1.10 and *Drop* 0.84 with the startup code did not repeat.

**For the owner**: should the probe run the startup code first, as the app does (it moves other rows); how ADR-0010 lines
44 and 54 put the 0.3 ms bound, not edited here. **Left**: `docs/STATUS.md` and `docs/decisions/README.md` rows 292 and 293 still
give the older bound and the older startup text (for the landing); `listeningSharedByPort` could be one cache with the other.

Numbers, the coordinator's runs: typecheck clean; 7707 unit tests; golden 184; smoke 283, audio 37; links 172 files.
Commit: b7d652e.

After step 11b, 2026-12-03, the owner's calls: the probe runs the startup code first, as step 11c; ADR-0010 rule 2 says that a
slice of the shipped content may take about 0.6 ms for now (edited with this entry); *Drop* at 5.14 B a block, up from 0.57, is
accepted: step 11a's long run shows it falling to 0.3 to 1.4 as the code warms.

Step 11c: the probe runs the startup code first ([probe-startup](../../measurements/engine-pi-i4b/probe-startup/README.md)).
`measureAllocations` calls `warmNodeCreates` before its first row; nothing under `src/` changed. Seven full runs, four with the call
and three without. *Met*: *arrangement* 2.29 B a block in all four (4.09 without; limit 3.5); the docs. *Not met to the letter*: "every
scene that must read 0 does". Counting six older runs too, the median of *session-audio* read 1.10 in 3 of 7 runs with the call
and 0 in all 6 without; *switch* read 0.43 in 1 of 7 and 0 in all 6. Single windows over 0 occur in both scenes without the call too,
in every run. Summed over a run's windows, *session-audio* is lower with the call (1.13 against 1.51) and *switch* higher (2.95 against
1.14, from two windows). Too few runs to say whether the call causes it (Fisher's exact test, p about 0.19). Code that V8 compiles
late would fit (inferred). **For the owner**: accept these two readings or not. The coordinator had called the first 1.10 noise after
step 11b; it came back, and no text says so now.

**Reviews**: correctness, performance and docs, no blocker; their findings are fixed (docs and one comment in `alloc.ts`). No DSP review
and no browser run: no code under `src/` changed since step 11b's browser runs. Numbers, the coordinator's runs: typecheck clean; 7707
unit tests and golden 184, before the last text corrections; `tests/harness` 168 after them; links 173 files.
Commit: 691a539.

After step 11c, 2026-12-03, the owner's call: the two readings over 0 (*session-audio*, *switch*) are accepted as they are (BACKLOG X24).

The plan's Verification, what was still to run after step 11b: the worklet trace at 7ca8472, five `steady` runs of *Drop*
([worklet](../../measurements/engine-pi-i4b/worklet/README.md#after-the-build-fixes)): first callback 1.204 to 1.259 ms (limit 2.127), no
underrun. The smoke groups and the audio specs ran on step 11b's tree (283 and 37); `src/` has not changed since. The scenes and presets
were compared with the tree before the fixes after step 11b, and with I4a at step 11; not with I4a again. The plan is ready to land.
