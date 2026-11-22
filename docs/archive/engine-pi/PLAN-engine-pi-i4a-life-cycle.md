---
status: done
date: 2026-11-22
shipped_in: architecture/graphs-and-nodes.md
note: "Done 2026-11-22 on feat/engine-pi (last commit e3cd1d2; landed 2026-11-22; not merged to main, which happens once at the PI's end). Iteration 4a of the engine PI (BACKLOG X1): the graph's life cycle (plans in the commands, builds in slices of counted work, installs by node identity under a 5 ms duck with input fades, voices built in the background, the count and lanes changed by identity), whole blocks with events at their frames, and note events as rows of reused lists with numeric identities. 15 of the 61 reference renders changed, accepted by listening, and the references retaken. Switching parts off (ADR-0008) is I4b. Numbers in reference/baselines.md and measurements/engine-pi-i4a/."
---
# Plan: engine PI, I4a, the graph's life cycle

Builds [ADR-0010](../../decisions/adr/0010-graph-swaps.md) (plans from the command builder, sliced instantiation, installs
by identity with a duck, voices built in the background) and the "Blocks and events" and note-scheduling rules of
[ADR-0005](../../decisions/adr/0005-node-contract.md) (EG12, EG13, EG19), on I1's plans and executor and I3b's voice pool.
The first half of the report's I4; the second, switching parts off
([ADR-0008](../../decisions/adr/0008-switching-parts-off.md)), is [I4b](../../active/PLAN-engine-pi-i4b-switching-off.md). Nothing
here has a UI.

## Goal

When I4a is done:

* The plan of a graph is compiled where its command is built. `track/add`, `track/setPatch`, `track/setFx`,
  `track/setLayout`, `master/setFx` and a structural `track/setVoices` carry plans; the worklet's engine never sorts,
  plans stages or flattens, and refuses a command that would make it.
* The worklet builds a new plan's instances across render quanta within a budget, while the running graph plays on.
  Before the engine's first render, in a bounce and in the tests a build finishes inside the command.
* A new plan is installed by node identity: an instance whose id, type and setup are unchanged moves into it with its
  state, so held notes go on, envelopes continue from their level and a reverb keeps its buffers; a new or rebuilt
  instance starts from its created state; an edit on a sounding path ducks the graph's output for 5 ms either side.
  A structural edit no longer ends the track's notes.
* Voices and lanes are built in the background. A change of the voice count, of the lanes or of the spread across 0
  adds or removes copies of the voice stage and keeps the notes that sound.
* The mix renders whole 128-frame blocks. An event is run at its frame inside its own track: an instrument splits its
  global and voice stages there and nothing else, an audio track its clip playback. A glide's pitch no longer depends
  on where renders are split.
* Note events are records in reused lists, with numeric identities, from the clip launchers, the arrangement and the
  keyboard through the note effects to the voice pool: a block that schedules notes allocates nothing.

Exit criteria (the report's I4 row, its O3 half and its events): a held note survives a rewire; a reverb tail survives
an insert-graph edit off its path bit for bit, and one on its path with one dip; no swap puts a step into the output
above −60 dBFS (the measure of I3b's steal); a changed delay maximum rebuilds that node alone; while a 32-voice patch
of 80 voice nodes is built and rebuilt in the worklet the device never underruns, by the worklet trace; a dense
arpeggio on one track leaves every other track rendering whole blocks; the allocation probe reads 0 over every scene,
note events included; the arrangement-loop audio spec and the MIDI recording timing specs pass unchanged; no scene and
no preset more than 10% slower than I3b's baseline without a note.

Not I4a's work: `active`, `whenInactive`, bypass pairs, module scopes, dormancy, sleep and the routing nodes (I4b,
ADR-0008), and with them the tails read at runtime (BACKLOG X20) and the preset rows of X23; the note graph's own
restart on a structural change (`NoteGraph.sync` keeps its rule; I4b changes what counts as structural there); a
press or a live note at its own frame (BACKLOG X3: commands still land at the next block's start); muted-track
suspension (P2); the quality setting as a rebuild (I5).

## Inventory

**Where a graph is built.** `new Instrument(patch, …)` compiles its plan (`compileInstrumentPlan`,
`instrument/instrument.ts` 113), allocates one `BufferPool` and instantiates the global and shared stages and
`(count + 2) × lanes` copies of the voice stage (`instantiateStage`, `executor.ts` 226); `new FxGraph(patch, …)` does
the same for one stage (`fx-graph.ts` 49 to 52), and `NoteControlGraph` for a note graph's helpers. The engine makes
them inside `Engine.apply`: `track/add` (`createTrack`), `track/setPatch` (after `cancelTrackNotes`, `engine.ts` 365),
`track/setFx`, `track/setLayout`, `master/setFx` (and the default master in the constructor), and `track/setVoices`
when the count, the lanes or the spread across 0 changed (`TrackRuntime.setVoices`, which then ends the track's notes).
`TrackRuntime.matchFx` builds the insert graph again when the instrument's output width changed; `StereoBus.setFx` and
`AudioTrackRuntime.setFx` build theirs. In the browser `apply` runs in the worklet's `port.onmessage`
(`audio/worklet/engine-processor.ts` 18), on the audio thread between two `process` calls. Until `prepare` the
processor renders silence, keeps every command in `initialCommands`, and `prepareEngine` replays them through a second
engine to warm the code.

**What the command builder sends.** `diffProject(prev, next, syncAutomation)` (`sync/diff-project.ts`) flattens each
graph (`flattenPatch`), and compares `structureOf`: every node's id, type, channel override, `trackId`, `tuningId` and
what it is built with (`builtWith`: its structural parameters and a sampler's played channels), and every wire with a
route's id. A different structure sends the whole flat patch (`track/setPatch`, `track/setFx`, `master/setFx`) and
nothing else; the same structure sends `track/setParam`, `track/setRouteDepth` and `track/setSample` per change. It
knows the samples' channels (`sampleChannels`) and the modules, and no sample rate. The host sends each command through
`host.send` (`app/project-sync.ts`); the bounce applies `diffProject(null, project)` to its own engine
(`engine/bounce.ts` 176). About 150 structural commands are written by hand in some 40 test and harness files (89
`track/add`, 18 `track/setVoices`, 14 `master/setFx`, 11 `track/setPatch`, 10 `track/setFx`, 7 `track/setLayout`), and
24 files construct an `Instrument` and 19 an `FxGraph` from a patch.

**What a rebuild keeps and loses.** The track's runtime keeps the expression, the run's record (`VoiceRun`), the tuning
table, the tempo, the strip and the note graph, and hands them to the new instrument. It keeps the patch it was given
and the values set since (`PatchSets`, `engine/patch-sets.ts`; a sample set since is written into the patch), so a
rebuild for another voice count or instrument width plays them. Everything else goes: every voice and its note, every
node's state (envelopes, oscillator phases, delay lines, reverb buffers), the parameter ramps in flight, the tables'
last values, the latch counts.

**The plan and the executor.** A plan (`instrument/plan.ts`) is plain data: `PlanNode`s in execution order with their
`setups` (one `NodeSetup` per instance, `structural` a `Float64Array`), buffer indices, sums, tables, values and
latches; `PlanBuffer`s placed in a `graph`, `voice` or `lanes` region; boundaries, sanitizing points and a `Map` of
outputs. It holds no function and no instance, so it survives a structured clone; `wiredOf` caches per `PlanNode`
object in a `WeakMap`. Compiling the flagship's plan takes 0.12 to 0.15 ms. A `RunningNode` holds its `DspNode`
instances (`runs`), their `NodeIO` views, the parameter values and buffers, the tables' state (`RunningTable`), the
latch counts and the curves; a `DspNode` gets its views with every `process` call (`create` is handed no buffer). A stage has
one `fresh` flag (its next block ramps every parameter from its sources' frame 0) and `fullRate`. `resetStage` calls
every instance's `reset()`. The pool is "sized for one generation of the plan; I4 adds the second" (`pool.ts`).

**The voice layer's state.** A `Voice` (`instrument/voice.ts`) holds its stages (one per lane), each lane's facts, its
glide, its age, its fade, its level and the frames it has been silent, and the views it adds into the voice sum and
the boundaries. `VoicePool` holds each voice's owner (a `NoteIdentity`), the spares, the mono stack, `clock` and
`started`. `Lanes` holds the unison's gains and their ramp; `Automation` the ramps of values set from outside, per
stage.

**How a block is rendered.** `Engine.render` cuts its output into blocks of at most 128 frames, and at a loop's end
and a count-in's. `renderBlock` (`engine.ts` 743 to 862) has every track schedule its events
(`TrackRuntime.schedule`, `AudioTrackRuntime.schedule`) into two engine-wide `ScheduledEvents` lists, gives each
record its frame (`eventFrame`: the beat rounded to a frame of the block) and its track's rank, sorts them by frame
and rank, and calls `mixSegment` for the frames between two events: every track's `mixInto` (the instrument's
`render(frames)`, its insert graph, its strip), the boards, the automation curves' segments and the master, each from
index 0 of its own buffers. So any event of any track splits every track, every insert graph and the master. A second
path cuts the block into horizons at audio events and clip ends, and collects once per frame for the tracks with note
controls. `Instrument.render(frames)` takes no offset; "no note starts inside a render (the engine splits at note
events)". A voice's ramped facts restart a 128-frame ramp at every render where their target moved, and the glide
steps by the render's frames, so a glide's heard shape follows the splits (BACKLOG X21). A live note has no frame: a
command queues it and it lands at the start of the next block's first scheduling range.

**Note events and identities.** `NoteEvent` (`session/types.ts`) is an object per event: a beat, a kind, a pitch, a
velocity and an optional `NoteIdentity` (`source` and `id` strings, a channel, a `path` array); `allOff` carries a
`NoteScope` (a source, perhaps a channel). The clip launcher builds an identity per emitted note with
`JSON.stringify([clip.id, startBeat, loop, note.id])` (`session/clip-launcher.ts` 195), the arrangement with
`['arr', region.id, pass, note.id]` (`engine/arrangement-player.ts` 156), the keyboard from its address
(`engine/live-notes.ts`); a note effect derives a child with `childIdentity` (three objects a call): `qualify` for
every event leaving an effect (`notefx/graph.ts` 79), the mapping effects per interval, the arpeggiator with
`arp:${beat}`, the echo with `echo:${repeat}:${beat}`. Identities are compared with `sameNote` and `inNoteScope`
(the pool's owners, the mono stack) and turned into string keys with `noteKey` for the maps of `LiveNotes`,
`MappingProcessor`, `Merger`, `RangeSplit`, the arpeggiator's held list and `heardNotes`. A note effect is a
`NoteProcessor` whose `process` takes and returns arrays (`notefx/types.ts`).

**Where a block with notes allocates.** `collect` of the launcher and the arrangement (a list, the identities, the
event objects, a sort); `onRenderClock` (a copy of every event, `engine/track-runtime.ts` 570); the merge with live
notes; `withCancellations`; `qualify`, `childIdentity` and every processor's lists, sorts and maps; `EventQueue`'s
filters; `ScheduledEvents.sort` above 512 records. The probe after I3b: *Drop* 1161 bytes a block, *steal* 80,
*automation* 36, *arp* 141 (BACKLOG X18), *bent*, *bent-still* and *unison* 44, *arrangement* 1.4; the other scenes
and all 148 node rows 0 ([baselines](../../reference/baselines.md#engine-pi-i3b)).

**Measures.** The build harness (`tests/harness/cpu-build.ts`) times `new Instrument` of the flagship voice: 0.89 ms
at 8 voices, 2.36 at 32, 6.62 at 32 × 4 lanes (136 copies, 12.1 MB, 3.0 of them the pool) and 6.79 at 16 × 8, about
48 µs a copy. The worklet trace (`scripts/review-benchmark/worklet-capacity.ts`, run by hand against the production
bundle) times `prepare`, the engine's render and the callback from marks read out of a Chromium trace, with the
activities `interactive`, `steady` and `arrangement`; it times no command and no gap between callbacks, and its last
runs are I0's (the first callback 1.14 to 1.47 ms against the accepted 3.265; BACKLOG P7). Nothing in `src/audio` or
the engine reads a clock.

**Tests that pin the timing.** `engine.test.ts` (a note on the exact sample of its beat; the same render however the
output is chunked), `arrangement-loop.test.ts` (render sizes 1, 97, 128 and 4096), `scheduled-events.test.ts`,
`note-components.test.ts`, `voice-run.test.ts` (same-frame note-ons numbered in the clip's order),
`held-notes.test.ts` (the identity cases), `voice-facts.test.ts` and `voice-modes.test.ts` (ramps and glides across
splits), `smoothing.test.ts`, `notefx/graph.test.ts` (the same events however the time is cut); in the browser the
arrangement-loop audio spec (three passes against an offline engine, sample for sample), the MIDI recording and touch
specs. Recording reads neither frames nor identities from the engine: it places takes by the host's clock.

**Left for I4 by earlier iterations.** Decision 209 (note events are outside "no allocation per block" until they
are pooled here) and 211 (one `ArrayBuffer` per graph until the plan is in the command); 245 and 263 and BACKLOG X19
and X22 (a change of an instrument's width, of a layout, of a structural parameter or of the spread across 0 rebuilds
the whole graph and cuts its tails); X18 (the *arp* row); X21 (the glide's shape); P7 (the first callback gated from
I4 on, five runs a scene).

## Design

### Commands and plans

A structural command carries the plan of each graph it names, in place of the flat patch: **the plan form**
(decision 1). `diffProject` takes the engine's settings as a further argument (`{ sampleRate }`; I5 adds the quality;
decision 2) and compiles: an instrument's plan with its voice width, and its insert graph's plan at the instrument's
output width and the track's layout. Since the builder now knows that width, it sends the insert graph again in the
same diff when an edit of the patch or of the voices changes it, and `matchFx` goes. `track/setVoices` carries the
instrument's plan when the change is structural. Given no settings, `diffProject` sends patches as today: **the patch
form**, which an engine compiles where it applies the command, for the tests and tools that write commands by hand.
The worklet's engine is made strict and throws on a patch-form structural command; the host and the bounce always
pass settings, so the golden renders run the plan form.

The engine reads everything from the plan: a node's type, sample, track and tuning; the sends and the *Track audio*
sources of an insert graph (for the mix order) from its nodes. `TrackRuntime` no longer keeps the patch, the insert
graph or `PatchSets`. `Instrument` and `FxGraph` are made from a plan; a helper compiles one from a patch for the
tests and the harness. The engine's own default master is compiled once in its constructor, before any block.

The plan gains what the install reads (step 3): per node a `wiring` signature (its incoming wires and its tables'
sources, by the sources' node and port ids, with each route's id, polarity and rate) and `heard` (the node has a path
to a sink or to a `sideEffects` node).

### Builds

A **build** is a plan being instantiated beside the running graph: a new `BufferPool` (decision 4), the stages made
so far and a cursor over stage, copy and node. Each owner of a graph (a track's instrument and its insert graph, a
bus's, the master's) has at most one pending build.

* **The budget is counted in work** (decision 3): a number of node instances placed per engine block, a created
  instance one unit, or what its definition declares (`NodeDefinition.buildUnits(setup)`, for a node whose `create`
  is heavy), a kept instance's place in the new stage what its views cost. The harness measures the units and sets the
  constant so that a slice of the flagship's build stays under 0.3 ms on the reference machine. A single `create` is
  the smallest slice.
* **With no budget set a build finishes inside `apply`** (decision 5): the default, so the bounce, the tests and
  `prepareEngine` are deterministic and build as before. It is installed there too, unless it ducks a graph that has
  played or fades down an input there (step 3, "The duck"): then at the block's edge after the dip or the fade, about
  two blocks on. The worklet sets the budget when it has prepared, so the commands before `prepare` are built at once,
  before the first block.
* **The running graph plays on** while a build is pending, bit for bit as without it, notes included.
* **Sets during a build** (`setParam`, `setRouteDepth`, `setSample`, a curve) go to the running graph, and those for
  nodes the build rebuilds are kept in a list and played onto them at the install (decision 6). A second structural
  command for the same graph drops the pending build and starts its own against the running graph.
* **A graph with nothing running** (a track added while the engine renders) is silent until its first build is
  installed; notes that reach it before are not played.

### Installing by identity

At a block's edge, when the build is ready, each of its nodes is matched with the running graph's node of the same
flat id:

* **Kept**: the same type, the same stage, and the same `setups` (structural values, channels, layout, quality, sample
  rate), compared value by value. Its instances move into the new stage, copy by copy for a voice node (voice slot and
  lane), with their state. Its parameter values, ramps in flight, latch counts and curves carry on. A table whose
  `wiring` is unchanged carries its state; a changed one starts afresh. Where the new plan stores another value than the
  running plan did, the value is set as `setParam` sets it, ramped (decision 10). Where it names another sample, track
  or tuning than the node plays now (`RunningNode.playing`), the instances are set to it at the install, and the node is
  a change ("The duck"); a sample set on the node while the build was pending wins over the plan's, and is what the node
  plays after the install.
* **Rebuilt or new**: created by the build from the plan's values, in its created state. It sees a held note as a
  note-on. A new copy of a kept node (a new voice or lane) takes the node's running values from copy 0.
* **No step into a state** (ADR-0010 rule 3; the owner's call, 2026-11-20, second form). Over a graph that has played,
  a node that declares a tail or a gap fades every changed audio input (`carries: 'audio'`), linearly over the duck's 5
  ms: a new or rebuilt one every audio input, from 0 after the install; a kept one each input whose wiring changed or
  that has a change anywhere upstream of it, through kept nodes, short of a kept node that fades it: down before the
  install (with the duck when it ducks; an install that does not duck waits for it alone) and up from the new source
  after it, if it has one (no crossfade: the old source does not run after the install). Unchanged inputs are untouched.
  A fade still running at the next install carries on. The only exception: an insert graph's node whose faded inputs
  come only from the graph's input, not through a kept node that keeps its input in its state, skips its fade when the
  instrument's duck is all the way down at the install. A voice that starts from silence or is reset moves its fades to
  their end (up: full; down: held at 0); a sounding one that starts again (mono) keeps them. The install waits for the
  running voices' fades down, not a silent voice's. At rest the executor checks one count per stage.
* **Removed**: dropped with the old generation.

What outlives the install beside the instances: every voice with its note, facts, glide, age, fade and level; the
pool's owners, spares, stack and clock; the lanes' gains; the run; the automation's ramps for kept nodes; the `newest`
boundaries' held frames. The first block after an install renders every stage at full rate (block mode's frame is the
full render's last, bit for bit, so a kept node does not move), and only new and changed tables ramp from their
sources' frame 0.

**A kept node with no changed node upstream of it renders bit for bit as if nothing had been installed.** That is the
invariant the tests hold, and what "a reverb tail survives an unrelated edit" means.

A build that cannot be matched safely (plans whose ids can't be matched one to one: an id twice in either plan) falls
back to a whole replacement under the duck, with the track's notes ended, as before I4a; `engine.building.fallbacks`
counts them. A build in which an instance throws in `create` is not a fallback: it is dropped, as in step 2, counted in
`failures`, and the running graph plays on (a whole replacement of the same plan would throw at the same `create`).

### The duck

A node is **changed** when it is new, rebuilt or removed, or its `wiring` differs, or it is kept but set to play another
sample, track or tuning (`sampleId`, `trackId`, `tuningId`: its instance and state go on, the sample, track or tuning
set on it at the install), compared with what it plays now, not with the running plan's field: a sample picked in the
app reaches the running node as `track/setSample` or `master/setSample`, without a plan. Two changes are not installs
and stay outside: a live `track/setSample` (the sampler switches at its playing position: d1 −14.7 dBFS in the DSP
review's probe, replayed by a delay at −41.8 dBFS against −69.2) and an edit of a tuning file's data (`tuning/setFile`).
An install ducks when a changed node is `heard`, in the new plan or the running one (decision 9). Otherwise nothing is
ducked, and it happens at once (inside its command with no budget, at the next block edge with one), or, when it changes
an input of a kept node that keeps its input in its state, at the edge after that input has faded down (5 ms; about two
blocks on with no budget). The duck is on the output of the graph that swaps (decision 7): an instrument's mix before
its insert graph and its tap, an insert graph's output before the strip, the master's output. It is a linear fade to 0
over 5 ms, started when the build is ready, the install at the first block edge after it reaches 0 and the running
graph's changed inputs into kept stateful nodes are down with it, and a linear fade back over 5 ms (decision 8): one dip
of 10 ms and at most a block more. The input fades of "No step into a state" run beside it, the same length: where one
starts with the duck (a kept node's input going down, at the start of the dip) or ends with it (an input coming up, at
the end), the output bends by two corners, and at both ends where an instrument and its insert graph install at one
edge. The tests' bound, on the difference from the unedited render and relative to the corner, allows two and a half. A
build replaced during its fade-out lets the output come back up; the new one ducks when it is ready. The duck applies
with a budget or without one (a tool's or a test's edit made while the engine renders waits for the dip too). A graph
that has never played a block installs at once, with no duck and no fade: nothing has been heard, so a bounce, whose
commands all come before its first block, never swaps, and the golden renders stay exact.

An instrument and its insert graph install each on their own. Between the two the insert graph may be handed another
width than it was compiled for, which it plays through *Track in*'s downmix or widening, as it always has.

### Voices in the background

* **Order.** The global and shared stages; then the copies of every voice that sounds, or of the first when none
  does; then the voice the pool hands a note next (the lowest slot that does not sound and that the installed pool does
  not hold back as a spare; the first already, when none sounds) and one spare (the lowest of the installed pool's); then
  the other spare; then the other voices in slot order.
* **When it installs** (decision 11): once the stages, the sounding voices' copies, the voice a note takes and the
  spare are built; a note or a steal that takes one of those two before the install's wait begins has another built
  first. Once the wait has begun (its duck, its inputs' fades down, the voices and lanes letting go) nothing a note does
  holds it: a note or a steal that takes the free voice or the spare then leaves the install where it is, and the dip
  keeps its length (ADR-0010 rule 2). The rest are built after the install, within the same budget.
* **The pool hands out built voices only.** A note that finds none free steals among the built ones by ADR-0007's
  rules; until the other spare is built a steal made while the first steal's victim fades cuts, as it does today with
  both spares fading.
* **A count, lane or spread change** is a build like any other in which every node of every existing copy is kept: the
  pool is laid out again, the views are made again, the new copies are created, and nothing ducks unless the plan's
  widths changed a shared node's setup. Until it installs, the pool hands out only the voices the build has built. A
  voice the new count no longer has releases its note and fades over 3 ms, as a stolen voice does (decision 12): before
  the install the voices in the slots the new pool no longer has, then at it, while more voices sound than the new
  count, those the steal's order takes. Lanes taken away ramp down over the lanes' own 10 ms before the install, and a
  spread taken to 0 brings each lane's pan to the centre the same way; the install waits for them. `track/setVoices` no
  longer ends the track's notes.

### Whole blocks, events at their frames

The events of a block are collected first, as today (the horizons, and the per-frame cadence of the tracks with note
controls, stay as they are for scheduling), each with its frame, into a list per track. Then every track renders the
block once, in the mix order.

* **An instrument** runs its events as it renders (decision 13): it renders its global and voice stages for the frames
  up to the next event, runs the event, and goes on. The voices add into the voice sum and the `sum` boundaries at the
  segment's offset, and the newest voice's buffers are copied there; the global outputs the shared stage reads are
  assembled the same way into the frames they belong to. Then the shared stage runs the whole block, and the insert
  graph, the strip, the sends, the boards and the master after it. A block without an event of its own is one segment,
  with no copy.
* **An audio track** starts and stops its clips at their frames inside its own playback and runs its insert graph over
  the whole block.
* **Automation** hands each curve's block over once; the hand-back at a lane's end keeps its rule.
* **The glide** (decision 15): the pitch fact ramps to the glide's position over the frames of the render it is in,
  so the heard pitch is the glide's own line whatever the split; the bend's, the pressure's and the slide's ramps keep
  their 128 frames.
* **A live note** still lands at the start of the next block.

The renders move (decision 14): a block-rate parameter's ramp, the filter's and the EQ's 16-frame cadence and the
sets' ramps were restarted at every event of any track and now run a whole block in every stage but an instrument's
own global and voice stages. Every render with a modulated parameter and notes off the block grid is expected to
change, by little; the step lists them for the owner's listening check and the references are retaken after it.

### Note events as records

* **Lists.** An event list is columns of typed arrays, a row per event: beat, frame, kind, pitch, velocity and the
  identity's fields (decision 16). A list is owned by what fills it (a launcher, the arrangement, the live notes, each
  note-graph node's outputs, the track's schedule) and reused every range; it grows by doubling, outside the steady
  state. `toArray()` gives objects to the tests, the tools and `heardNotes`.
* **Identity** (decision 17) is numbers: a source (each track's clips their own, given at `track/add`; a live
  source's number, given when a command first names it), a channel, two exact
  numbers for where the note comes from (a clip launch's serial and the note's number in its clip; a region's number,
  its pass and the note's number; a press's number), and a 64-bit path, two 32-bit hashes, into which a note effect
  mixes its token for each child (the effect and its output; an interval's index; the arpeggiator's and the echo's
  beats and repeats). Clips, regions and their notes are numbered by their ids when they are set, at command time, so
  an edit that inserts a note before a sounding one leaves that note's number, and its note-off still matches. A scope
  is a source number and a channel or none. Two identities are the same when every field is. Since each track's clips
  have a source of their own, a launch's everything-off ends that track's notes only, also where a *Track notes* tap
  brings two tracks' notes together.
* **The note effects** read a list and write a list (`NoteProcessor`), keep their sounding and pending notes in
  typed tables keyed by identity, sort in place, and allocate nothing in a range. `qualify`, the merger, the pending
  queue and the cancellations work on rows.
* **The pool and the stack** keep each voice's and each held note's identity as numbers in typed arrays.
* **Commands may allocate**: a live note, a sustain or a release arrives as a cloned object and numbers its source
  there; taking the queued notes into the block's list does not.

## Steps

Each step is a commit; the unit suite, the link check and `npm run golden` run before each. Steps 1 to 4 leave every
reference render exact: a bounce builds inside its commands and never swaps. Step 5 changes renders on purpose and
lists them with their before and after for the owner's listening check; the references are retaken at its end, so
steps 6 and 7 have an exact baseline.

1. **Plans in the commands.** `diffProject`'s settings and the plan form of `track/add` (all four kinds),
   `track/setPatch`, `track/setFx`, `track/setLayout`, `master/setFx` and a structural `track/setVoices`; the insert
   graph sent again when the instrument's width changes; `Instrument` and `FxGraph` made from a plan, with the helper
   that compiles one from a patch; the engine reading sends, sources and node settings from plans; the patch form
   compiled by an engine made for it and refused by a strict one; the worklet's engine strict, the host and the bounce
   passing settings; `PatchSets`, `matchFx` and the runtime's kept patches gone. Builds and rebuilds are otherwise as
   today: at once, cutting. ADR-0010 rule 1 takes the patch form's sentence (decision 1).
   *Check:* a plan equals its structured clone, and an instrument made from the clone renders bit for bit as one made
   from the plan; the plan form and the patch form of every shipped project give the same render; `diffProject` with
   settings sends no patch in any structural command, and with a width change sends the insert graph too (a mono
   patch gaining a *Pan*; unison spread across 0); a strict engine throws on a patch-form `track/setPatch`, and
   through a session of every structural command in the plan form never calls `compileInstrumentPlan`,
   `compileGraphPlan`, `planStages` or `topologicalOrder` (spies); an architecture test: the engine imports them in
   the one module that serves the patch form, and nothing under `src/audio/worklet` imports `flattenPatch`; the size of the flagship's cloned plan and the time of its clone
   in the ledger; golden exact; every smoke group and the audio specs.
2. **Builds in slices.** The pending build per graph, its cursor and its budget in units; `buildUnits` in the
   definition's fields (ADR-0005's listing); the build rows of the harness per node type and the constant set from
   them; no budget by default, the worklet setting it after `prepare`; sets kept during a build and played at the
   install; the latest command winning. The install is still a whole replacement, at a block's edge when the build is
   ready, ending the track's notes there. ADR-0010 rule 2 follows decisions 3 and 5, ADR-0005's pool sentence
   decision 4.
   *Check:* with a budget of N units no block places more than N (a counter), and the flagship at 32 × 4 is ready
   after the blocks its units divide into, the same number in two runs; while a build is pending the output is bit for
   bit the running graph's, a note-on included; a knob turned and a sample set during a build are heard on the old
   graph at once and on the new one from its first block; a second edit during a build installs only its own plan;
   with no budget every existing test builds as before (the suite); the harness: units per node type, the heaviest
   `create`, the pool's allocation at the cap, a slice's time at the chosen constant, in the ledger and the
   measurements; a probe in the built worklet records whether its scope has `performance.now` (decision 3's premise);
   the allocation probe's scenes unmoved (a build allocates in its own blocks, never in a steady one); golden exact.
3. **The install by identity, and the duck.** `PlanNode.wiring` and `heard`; the match and what is kept; the state
   that moves (instances, values, ramps, tables, latches, curves; voices, pool, lanes, run, automation, held frames);
   values that differ between the plans set with their ramp; the first block at full rate with only new tables
   afresh; the duck on the swapping graph's output, the install at the edge after it; the fallback and its counter;
   `cancelTrackNotes` gone from `track/setPatch`. ADR-0010 rule 3 follows decision 7.
   *Check:* **held notes**: a held chord under a wire added to an unconnected node, to a voice node and to a shared
   node goes on and its note-offs still release it: against the same render without the edit the output is bit for bit for
   the unconnected node, and for the others no envelope restarts (each kept envelope's level after the dip continues
   the one before it) and every voice keeps its note, its age and its oscillators' phases; **tails**: a reverb's tail in an insert graph under an edit off its path is bit for bit the unedited
   render, with no duck; under an edit on its path it dips once, 10 ms and at most a block, and continues from its
   state; **no click**: for each kind of edit (a wire, a node added, removed, retyped, a structural parameter, a
   channel override, a layout, a module's definition) on a 110 Hz sine at −20 dBFS the output's largest second
   difference stays under −60 dBFS; **that node alone**: a changed delay maximum keeps every other node's instance
   (by identity of the objects) and a layout change keeps the nodes whose setup did not change; a new voice-stage
   envelope attacks under a held note; a build replaced during its fade-out leaves no step; a knob turned between the
   two plans ramps; the fallback ends the notes under one duck and is counted; a swap in the master ducks the mix
   once; golden exact; the allocation probe's scenes unmoved; scenes and presets against I3b's baseline.
4. **Voices in the background, and their count.** The build order; the install when the sounding voices, a voice a
   note takes and a spare are built; built flags in the pool and the steal among built voices; the count, lane and
   spread changes as builds that keep every copy; the fade of a voice the count no longer has; `track/setVoices` no
   longer ending notes; the worklet trace's `swap` activity (structural edits posted while a scene plays) and its report
   of the gaps between callback starts; an 80-node voice patch in the harness.
   *Check:* a held chord survives 8 to 16 voices, 16 to 8 (the notes on slots that remain), 1 to 4 lanes and a spread
   across 0, with the pitch, the age and the envelopes going on; a voice above the new count fades in 3 ms under the
   steal's bound; a note during a build takes a built voice, and with one built and none free steals it; the copies
   are built in the order above, the same in two runs; the harness: the 80-node patch at 32 voices built within the
   budget in the blocks its units give; **the worklet trace**, five runs: while the 80-node patch at 32 voices is
   added and then edited every 200 ms (a wire, a node, the count) under a playing scene, no underrun the context
   counts, with the callbacks over the quantum (read against the same track held without edits), the gaps between
   callback starts over two quanta and the callback's p99 beside the held and steady runs' in the ledger (the owner's
   reading, 2026-11-21, in place of "no callback over the quantum and no gap over two quanta"); golden exact.
5. **Whole blocks.** The per-track event lists with frames; the instrument's split of its global and voice stages,
   the offsets at the voice sum and the boundaries and the assembled global outputs; the audio track's own events;
   curves once a block; the mix, the boards and the master whole; the glide's ramp over its render. ADR-0005's
   "Blocks and events" takes the global stage's words (decision 13).
   *Check:* a counter: in a block where one track has five events every other track's `mixInto`, insert graph and
   strip run once, and the master once; a note still starts on the exact sample of its beat; an event at frame 0 and
   at frame 127; the same render however the output is chunked, where the tests held it (their cases and sizes kept);
   an instrument's render with its own events against the same instrument split by hand at those frames: the voice
   sum bit for bit; a mono glide of 0.05 s from 48 to 60 follows its line within 0.01 semitone at renders of 128,
   100 and 7 frames and arrives within one frame (BACKLOG X21 closes); same-frame note-ons numbered as before; the
   harness: a new scene, an arpeggio in 32nd notes on one track beside eight held pads, against the same at the
   commit before, and the scenes against I3b's baseline; golden with exact mode off passes or names the renders
   beyond *settled*, each explained; every render's before and after listed for the owner's listening check, then the
   references retaken into `docs/measurements/engine-pi-i4a/`; the arrangement-loop audio spec, the MIDI recording,
   touch and held-notes specs; every smoke group.
6. **Note events as records.** The event list and its columns; numeric identities, the numbering of sources, clips,
   regions and notes; the launcher, the arrangement, the live notes, the cancellations, the schedule and the taps on
   lists; every note effect, the merger and the pending queue on rows and typed tables; the pool's owners and the
   stack; `toArray()` for the tests, the tools and `heardNotes`; `ScheduledEvents`' allocating sort gone. ADR-0005's
   note-scheduling sentence follows decisions 16 and 17. The step that moves to a plan of its own if time runs short
   (decision 19).
   *Check:* the note effects' and the note graph's tests pass on lists with their cases unchanged (the same events
   however the time is cut; the identity cases of `held-notes.test.ts`, a delayed off for a stolen voice among them);
   two different notes never share an identity over the shipped content's renders, and a child's path differs from
   its parent's and its siblings' (a sweep); a scoped cancel releases its source's notes and no others; the
   allocation probe: **every scene 0**, *Drop*, *steal*, *automation*, *arp*, *bent* and *unison* among them (BACKLOG
   X18 closes), with a new scene for live notes through an arpeggiator and an echo; the scenes' CPU against step 5;
   golden exact against step 5's references; the MIDI and held-notes audio specs.
7. **The docs, the baselines, the first callback.** `architecture/graphs-and-nodes.md` (plans in the commands,
   builds, the install, the duck, background voices), `mixing-and-routing.md` (whole blocks, where events split),
   `clips-and-arrangement.md` and `midi.md` (events as records, identities), `dev/common-changes.md` (a structural
   command; a node with a heavy `create`), `dev/verification.md` (the trace's `swap` activity, the build harness),
   `reference/limits.md`; a check that every ADR sentence a decision row names was edited by its step;
   `reference/baselines.md` with the harness after I4a; the worklet trace's steady runs, five a scene, and the first
   callback's limit set from them (decision 18; BACKLOG P7); `render-references.ts --verify` against step 5's set.
   *Check:* every suite, every smoke group, the audio specs, the link check; the plan's Verification.

## Behavior changes

Editing a patch, an insert graph or the master while it plays no longer cuts it: held notes go on, tails ring on, and
only what the edit changed starts anew, under a dip of about 10 ms when the edit is on a path that can be heard.
Changing the voice count, the unison's lanes or its spread keeps the notes that sound. A big patch added or edited
while the engine runs is heard a few blocks later, when it is built, where it was heard at once after one long
callback; a track added while playing is silent until then. A note played while an instrument's voices are still
being built may steal earlier than its count suggests. An event on one track no longer splits the others: parameter
ramps in insert graphs, shared effects, strips and the master run over whole blocks, so every render with modulation
there changes by little; the shipped content sounds the same to the ear. A glide follows its line whatever else plays.
A note effect's generated notes are told apart by numbers: nothing to hear, nothing in a file. An arrangement region whose
loop is turned on while one of its notes sounds now releases that note, where it hung before (step 6: a region's
note identity always holds the pass).

## Verification

* The exit criteria above.
* The harness after step 7 against I3b's baseline
  ([final](../../measurements/engine-pi-i3b/final/README.md)): no scene and no preset more than 10% slower without a note
  in "Changes made while implementing"; the build rows and the constant; the arpeggio scene.
* The allocation probe: every scene and every node row 0.
* Golden: exact against I3b's references through step 4, against step 5's from step 6 on; the renders step 5 changed
  listened to before the retake.
* The worklet trace: the `swap` activity's five runs without an underrun, and the steady runs' first callback under
  its limit.
* Every smoke group and the audio specs before the last commit.
* Not verified: the worklet on another machine and in Firefox and Safari; a real keyboard (BACKLOG V5); a build
  under memory pressure.

## Decisions to sign off

Signed off on 2026-11-17, every row as recommended. Rows 1, 3, 4, 5, 7, 13, 16 and 17 each change a sentence of an ADR, named in the row and edited
in place by the step that builds it. Written into the Design without a row: the engine's default master compiled in
its constructor; a graph with nothing running is silent until its first install; a kept node is matched by flat id,
type, stage and setups; the first block after an install at full rate; an instrument and its insert graph installing
each on their own; the build order (sounding voices, the first, a voice a note takes and a spare, the other spare, the
rest); the fallback to a whole replacement; scheduling keeping its horizons; live notes still at the block's start;
commands may allocate.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| 1 | What a structural command carries | The plan in place of the flat patch. The patch form stays for an engine in the same process that is made to compile (the tests' and tools' hand-written commands, about 150 in 40 files); the worklet's engine refuses it. ADR-0010 rule 1 gains the sentence | Plans only: every hand-written command goes through a helper. Or both in every command: the patch cloned onto the audio thread for nothing |
| 2 | Where the plan's settings come from | `diffProject` is given them (`{ sampleRate }` from the host's context and the bounce; the quality in I5) | The plan compiled without a rate and the worklet filling it in: latency and tails worked out at compile time need it, and the plan would differ from what runs |
| 3 | The build budget | Counted in work: node instances per block, a heavy `create` declaring its units, the constant set by the harness for 0.3 ms a slice on the reference machine. Deterministic, and the worklet's scope has no clock (step 2 confirms). ADR-0010 rule 2 reads "a budget of work per quantum, calibrated to 0.3 ms"; the outline's "raised when render time leaves room" goes | A time budget: needs a clock, and makes a swap's block differ from run to run, so no test could pin one |
| 4 | The memory of a build | A fresh `ArrayBuffer` per graph and build, one per instrument and per insert graph as I1 has, the old one dropped at the install. ADR-0005 reads "one `ArrayBuffer` per graph" and decision 211 follows | One per track sized for two generations (the outline): nothing allocated at a swap, but twice the memory (24 MB at the cap), an insert graph laid out again at every patch edit, and a plan that outgrows it allocates anyway |
| 5 | When a build finishes at once | With no budget set: before the engine's first render, in a bounce, in the tests. The worklet sets the budget after `prepare`. ADR-0010 rule 2 gains the sentence | Always in slices: a bounce and every test would render blocks of silence first |
| 6 | Sets while a build is pending | Heard on the running graph at once, and played onto the rebuilt nodes at the install; a second structural command replaces the pending build | Hold every set until the install: a knob is dead for the build's blocks |
| 7 | Where the duck sits | On the output of the graph that swaps: the instrument's mix before its insert graph, an insert graph's output, the master's. ADR-0010 rule 3 reads "the graph's output" where it says the track's | The track's output always: an edit of the patch dips the tails of its insert graph too |
| 8 | The duck's length | 5 ms down, the install at the next block edge, 5 ms up, for every graph. A kept node's tail survives it and a rebuilt node's is lost at any length | A longer dip for insert graphs with long tails (the outline's question): it hides nothing more |
| 9 | When an install ducks | When a new, rebuilt, removed or rewired node has a path to a sink or a `sideEffects` node in either plan, whether or not it sounds now. Extended at step 3's follow-up: also a kept node set to play another sample, track or tuning (the ledger) | Only while the graph's output is above a threshold: saves 5 ms on a silent track, needs a level per graph |
| 10 | A kept node's values | Its running values and ramps stay; a value the new plan stores differently is set with its ramp; a new copy takes copy 0's values | The differ sends the value commands beside the plan: two commands that must stay in order across a pending build |
| 11 | When an instrument installs | When its stages and the copies of every sounding voice are built; the other voices after. An edit of a 32 × 4 instrument is heard after the sounding voices' blocks, not all 136 copies'. Extended at step 4's follow-up: also a voice a note takes and one spare, so the first note after the install takes a free voice and the first steal fades (the ledger) | When every copy is built: simpler, and an edit at the cap is heard some hundred blocks late |
| 12 | A voice the count no longer has | Releases its note and fades over 3 ms, as a stolen voice | Cut at the install |
| 13 | What splits at an instrument's event | Its global and voice stages; the shared stage, the insert graph, the strip and the mix run the block whole, the global outputs they read assembled. ADR-0005's "Blocks and events" gains "and the global stage its voices read" | The global stage whole too: voices read a moving knob up to 127 frames early in a split block. Or only the voice the event touches: every voice node would need to render at an offset |
| 14 | The renders step 5 changes | Accepted by the owner's listening check, the references retaken, as at I3b's step 5 | Keep the per-event ramps inside whole blocks, bit for bit: the engine would still do the splitting's work |
| 15 | The glide under splits (X21) | The pitch fact ramps over the frames of its render while a glide moves, so the ramp is the glide's line. Extended at step 5: the pitch is the glided key plus an offset (the bend times the range, plus the lane's detune) on its own 128-frame ramp, so only the glide's movement follows the glide's frames; ADR-0004 rule 5 takes the sentence (the owner's call, the ledger) | Leave it to the fewer splits: a glide would still bend at its own track's events |
| 16 | A note event's shape | A row in columns of typed arrays, no object per event; `toArray()` for tests and tools. ADR-0005 reads "rows of reused lists" where it says pooled records | Pooled objects: easier to read, an identity needs a second pooled object and every field read is a property load |
| 17 | A note's identity | Numbers: source, channel, two exact numbers for the origin, and a 64-bit hashed path for a note effect's children. ADR-0005's note-scheduling sentence names it | An exact list of path tokens with a depth cap: no hash, a cap to choose and to hit. Or a serial number given at the note-on, which every producer must remember for its note-off (the arrangement keeps no such state) |
| 18 | The first callback's limit (P7) | Set at step 7: one and a half times the worst first callback of five steady runs a scene, and at most the accepted 3.265 ms | Keep 3.265 ms as the only limit |
| 19 | What I4a defers if time runs short | Step 6: note events as records move behind I4b as a plan of their own, the probe's note-event rows staying as they are; nothing in I4b builds on them | All of it in I4a, whatever it takes |

## Changes made while implementing

The Inventory above describes the code before step 1 (`new Instrument(patch, …)`, `matchFx`, `PatchSets`).

Step 1: plans in the commands (senior engineer; two review rounds).
* **Commands.** A structural command carries plans or patches, never both: `track/add` a `plan` and `fxPlan` (an
  instrument) or an `fxPlan`; `track/setPatch`, `track/setFx`, `track/setLayout`, `master/setFx` a `plan`;
  `track/setVoices` a `plan` when it rebuilds. `EngineSettings` is `{ sampleRate }`, and every plan carries its
  `sampleRate`.
* **The builder.** `diffProject(prev, next, syncAutomation, settings?)` compiles with settings. The insert graph is
  compiled at its owner's widths (`insertWidths`, moved to `core/project/graph-widths.ts`; the patcher's `graphEnds`
  now uses the same rule) and is sent again when a rebuild changes the instrument's width. A patch edit and a voice
  change in one diff send one `track/setVoices` with the plan in the plan form; the patch form keeps both commands.
  Without settings the output is byte for byte the patch form.
* **The engine.** `new Engine(rate, { strict })`. A strict engine refuses a structural command without a plan, and
  every engine refuses a plan compiled at another rate, where the command is applied. The worklet's engine, the warm-up
  engine of `prepareEngine`, the bounce and the harness's scene runners are strict. `engine/patch-form.ts` is the one
  engine module that compiles: it turns patch-form commands into plans for a compiling engine, keeps each track's
  patch with the sets since, so it can also widen the insert graph, and throws on a track it was not told of. It also
  compiles the default master in the constructor. `TrackRuntime`, `StereoBus` and `AudioTrackRuntime` are made from
  plans and keep no patch. `PatchSets` (and its two tests) and `matchFx` are gone. `GraphPlan` carries `sendTargets`
  and `audioSources`, so a cyclic insert graph (no nodes) still orders the mix and keeps its return heard under solo.
  `Instrument` and `FxGraph` take a plan; `instrumentFromPatch` and `fxGraphFromPatch` serve the 27 tests and the
  harness files that built from a patch.
* **The host.** `AudioHost.onSampleRate` fires when `boot` makes the context, before the queued commands and
  `prepare`. `connectEngine` sends the project, then the automation's configure and overrides, once the rate is known.
  A diff is built whole before anything is sent. A graph that fails to compile is logged, nothing is sent, and the next
  edit sends the difference from what the engine last took. Configure and overrides always follow the tracks they
  describe.
* **The check.**
  * `plan-clone.test.ts`: a plan equals its structured clone, and the clone renders bit for bit (the flagship at 8 × 4
    spread lanes, an insert graph with state).
  * `tests/golden/plan-form.golden.test.ts`: plan form and patch form agree on all 61 reference projects, bit for bit.
    `sync/plan-form.diff.test.ts` does the same in the suite and adds:
    * no patch in any structural command;
    * the width cases (a mono patch gaining a *Pan*; spread across 0);
    * a knob, a sample and the voices set before a structural edit reach its plan.
  * `engine/plan-form.test.ts`: the strict refusals, the rate check, the cyclic graph.
  * `engine/plan-form-session.test.ts`: the four compilers, spied, are never called.
  * `tests/architecture.test.ts`: the compilers are imported in `patch-form.ts` only, no worklet file imports
    `flattenPatch`, and every worklet `Engine` is strict.
  * The five audio specs that post hand-written commands (`held-notes`, `sample-loop`, `arrangement-loop`,
    `timeline-automation`, `tempo`) post plans through `tests/browser/support/plan-form.ts`. It keeps one `PatchForm`
    per page and the app context's rate, and carries `Map`s across `page.evaluate`.
* **Measurements** (`tests/measure/plan-clone.measure.test.ts`; size is `v8.serialize` bytes, time the median
  `structuredClone` of 1001 runs; two runs, load 8 to 14):

  | | Bytes | Clone, ms |
  |---|---|---|
  | The flagship's plan | 9,059 | 0.061 |
  | Low Light's largest plan | 27,004 | 0.17 |
  | Low Light's 17 structural commands | 395,231 | 2.4 |

  The worklet deserializes these in `port.onmessage`, a whole project before `prepare`. `diffProject` with settings
  costs, for Low Light: the whole project 3.2 ms; an insert-graph edit 0.29 ms; a voice change 0.55 ms (it compiles
  the instrument to learn its width, the previous one too). A knob edit costs what it did.
* **The gate.** Typecheck clean; 4839 unit tests (4811 before, less `PatchSets`' 2); golden 123 of 123, the 61
  references exact. The allocation probe equals I3b's row for row (*Drop* 1160 to 1178 within its noise, *arp* 141,
  *steal* 80, *automation* 36, *bent* and *unison* 44, *unison-sets* 51, *arrangement* 1.4, the rest 0; 0 of 151 node
  rows). Smoke 278, audio 36. The link check's one failure, `docs/IDEAS.md:29` (the webmcp idea lives on its own
  branch), was there before this step. The DSP review rendered the 61 references and edit sequences beyond them
  (widths, voices, spread, layouts, samplers, buses, the master, plans shared by two engines) against HEAD: 0
  difference in any bit.
* **Left open, for the owner.** ADR-0010 rule 1 says the worklet never runs a topological sort. Note graphs still do,
  in the worklet: `NoteGraph.sync` (`dependencyOrder`) on `track/add` and `track/setNoteGraph`, and `NoteControlGraph`
  calling `compileGraphPlan` on an `automation/configure` that names a note-graph lane. Step 1's spy session has no
  note graph. Either rule 1 is scoped to the node graphs, or a later step sends the note graph's order and its helpers'
  plan. The owner's call (2026-11-18): scoped. Rule 1 now names the node graphs and the note graph as the exception
  (a decision row when the plan lands). The link check's failure went when the webmcp idea and its curriculum report
  were brought onto this branch.
* **Kept for later.**
  * A graph that keeps failing to compile freezes every engine update, with only a `console.error` (show it in the
    UI?).
  * The patcher's width (`graphEnds`, `patchOutputChannels`) ignores the unison's spread, which `voiceWidthOf`
    counts. This predates the step; a BACKLOG line.
  * Nits:
    * the browser helper's `SampleBank` gets no `sample/setChannels`;
    * `plan-form.test.ts`'s `setVoices` case passes by construction (the real cover is `plan-form.diff.test.ts`);
    * the plan-form golden renders only the first build;
    * a non-strict engine's `PatchForm` allocates per set (tools and tests only);
    * an insert-graph edit compiles the instrument to read its width.
* **For step 7's docs:**
  * `architecture/graphs-and-nodes.md` 34 and 110-112;
  * `architecture/mixing-and-routing.md` 18-26 (line 25: a set applied to the track's patch);
  * `architecture/control-nodes-and-panels.md` 281;
  * `dev/verification.md` 134 and `reference/baselines.md` 502 (`new Instrument` in the build harness);
  * `BACKLOG.md` 380 (`fxSets`) and 411 (`matchFx`, X22);
  * `architecture/overview.md` 47 (for I6).

  ADR-0010 rule 1 took the patch form's sentences, and gotchas the one on kept patches.

Commit 694f1ab.

Step 2: builds in slices (senior engineer; three review rounds, the first with a blocker).

**What was built**
* A build is a cursor over parts:
  * each stage's nodes (`StageBuild`, the old `instantiateStage` moved);
  * each voice's assembly;
  * the automation wired a node at a time;
  * the mix's views;
  * the replay of the sets kept during the build;
  * the install, last.
* Classes: `GraphBuild`, `InstrumentBuild` and `FxGraphBuild` in `core/instrument`; `GraphBuilds`, `PendingGraph`,
  `KeptSets` and `InsertGraph` in `core/engine`.
* `Instrument` and `FxGraph` take a finished build, or build at once through the same code.
* `GraphBuilds` places at most the budget at the first block of every 128 frames of output (once per quantum, never twice
  when a loop's end or a count-in splits it), across the pending builds in the order they started. A step that doesn't fit
  waits, unless nothing is placed yet; then it goes alone.
* The worklet sets `BUILD_UNITS_PER_BLOCK` (48) after `prepare`. With no budget a build finishes and installs inside its
  command, as before (decision 5).

**Sets and installs**
* Sets during a build reach the running graph at once. They are kept coalesced, the last per target, and replayed by the
  build a set a step. Sets kept after that part ran are played at the swap and counted in its units (decision 6).
* A second structural command drops the pending build.
* The install is still a whole replacement:
  * the graph is made and the sets played first;
  * `setPatch` and a rebuilding `setVoices` end the track's notes there;
  * the lanes are settled at the unison set at the install.

**Failures**
* A build that throws is dropped and counted (`failures`).
* A new track whose first build fails is removed, as a failed add is without a budget.

**A new track (nothing running)**
* It is held whole until all its graphs are installed. It renders, taps and sends nothing.
* It keeps time while held: the schedule runs, clips advance and launches start on their boundaries, but its events are
  dropped. So a note sent while it is held is not played, and one queued for the block it starts in is.
* An audio track that rendered held blocks fades in over 5 ms at its start.

**Units**
* `NodeDefinition.buildUnits(setup)`, declared where the harness measured a heavy `create`:
  * `pingPong` 18 and `delay` 9 at 48 kHz, scaled by the rate;
  * `reverb` 5;
  * 2 for `pan`, the graph-in nodes, `downmix`, `xyPad`, `compressor`, `controlDelay`, `mapRange` and `smooth`.

**Measurements** ([builds](../../measurements/engine-pi-i4a/builds/README.md); load 8 to 10, not a baseline):
* A unit is 2.3 µs. The heaviest `create` is `pingPong`, 37 to 45 µs.
* The flagship at 32 × 4 is 1833 units in 39 slices, the same in two runs. Its slices at 48: median 0.11 ms, p90 0.13,
  p99 0.25 to 0.29. The largest step is 5 units, and the install takes 0.02 ms.
* The pool at the cap is 2,277,888 bytes, allocated in 0.003 ms.
* Garbage per instance: 5.3 KB before the rework, 4.7 KB after.
* The allocation probe matches I3b row for row in four runs. *Drop* 1161, *steal* 80, *automation* 36, *arp* 140 to 144
  (noise), *bent* and *unison* 44, *unison-sets* 51, *arrangement* 1.4, the rest 0; 0 of 151 node rows.
* The worklet probe read `typeof performance.now` as `'undefined'` (Chromium 156.0.8078.4), so decision 3's premise holds.

**The gate**
* Typecheck clean; 4888 unit tests (with the warm-up); golden 123 of 123, the 61 references exact.
* Smoke 278; audio 37 (the worklet-scope probe added).
* ADR-0010 rule 2 follows decisions 3 and 5 and says what is counted, including the one exception (an install playing
  many late sets). Its Consequences say per graph and per quantum. ADR-0005 has `buildUnits` in its listing and "one
  `ArrayBuffer` per graph".

**Found in review and fixed in the rework**
* A quantum split at a loop's end took two slices (the blocker).
* A new track's instrument played unheard before its insert graph and came in mid-note with a step.
* Lanes ramped from stale settings after the install.
* The install was one indivisible step: 52 units for the flagship and 184 for 40 oscillators (0.55 to 1.28 ms on wide
  patches).
* The replay of kept sets was unbounded and could put the install off forever.
* A build that threw with no budget stayed pending and grew a list.
* A note sent with its track's add was dropped.
* A launch on a held track started a bar late.
* A failed first build left a track silent for good.

**Decided by the owner**
* **Cold builds.** Built cold, the shipped content's plans had a slice p99 of 0.80 to 0.85 ms, against 0.3 ms; their
  median is the flagship's 0.16 ms. `prepareEngine` warmed only the types the project uses, so a later edit that added a
  new type built cold. The owner chose to warm every registered type (2026-11-20; the other fix offered was to count a
  type's first creates higher):
  * `warmNodeCreates` (`core/dsp/warm-creates.ts`) calls each type's `create` once at its defaults
    (`defaultNodeSetup`, the plan's setup shape). It doesn't go through `StageBuild`, which needs a plan the worklet
    may not compile. `prepareEngine` calls it first: about 1.6 ms and 5 MB of transient lines at 48 kHz.
  * The harness builds the real plans in a thread of their own: `build/slice/real@48` warmed as the worklet does,
    `build/slice/real-cold@48` cold, each after a new session's preparation, slices with a collection counted apart.
    From run 3 the first id means the warmed row; runs 1 and 2 measured it cold, in process.
  * Warmed: median 0.14 ms, p99 0.54 to 0.59 over all slices (collections), **0.31 to 0.34 over the slices with none**;
    cold in the same harness 0.39 to 0.41. What is left is the build's own code on paths the prepared project didn't
    take (the first slices after preparation: a stereo master graph of 15 types), not a type's `create`.
  * The owner accepted holding the p99 of the slices with no collection against 0.3 ms, collections reported apart.
    Kept as an idea for step 4, if its trace shows the first slices matter: the host sends a small warm-up plan with
    `prepare` (every type, stereo, a voice with lanes, routes), built once at once and once in slices.
* **GC pauses** fall inside slices: 2.4 to 2.8 ms for the flagship at the cap and 14 to 19 ms for 40 oscillators. Garbage
  is 4.7 KB an instance, most of it the nodes' own `create`. A budget of work can't bound these pauses. Step 4's worklet
  trace will show what reaches the callbacks.

**Kept for later**
* Units near 1.5 flip between runs (`perlin`, `pitch`, `comb`, sometimes `divide`, `clamp`, `schmitt`, `clock`); they
  are left at 1 under the constant's 2× margin.
* `effectivePatch()` is now typed `Instrument | null`.
* A non-strict engine's tools set the budget only if asked.
* From the warm-up's review, for step 4's trace:
  * The warmed row's slices with a collection are no shorter than the cold row's (longest 0.84 to 0.92 ms against
    0.69 to 0.82). The warm-up's garbage may bring a collection into the first builds; the worker should record each
    collection's kind, length and slice.
  * The warmed p99 of the slices with no collection rests on two runs (0.338, 0.306); more runs would settle it.
  * The real rows' worker runs only under `npm run measure`; no unit test loads it, and the gate stays green if it breaks.

**For step 7's docs**
* `dev/common-changes.md` 17 ("Add a DSP node": declare `buildUnits` when `create` is heavy).
* `architecture/graphs-and-nodes.md` 48 (the definition's fields).
* The architecture text on builds and held tracks.

Commit: e0f6a54.

Step 3: the install by identity, and the duck (senior engineer; five review rounds). This entry was written by the
session that ran the last round, from the code, the tests and that round's reports; the last two rounds are itemised.

**What was built**
* **The match** (`core/instrument/install-match.ts`). `PlanNode.wiring` (what reaches each input and each table, by the
  sources' node and port ids) and `heard`. `matchPlans` pairs the stages' nodes by flat id: kept when the type and every
  setup are the same, rewired when the wiring differs, a table carried when its wiring entry is the same. An id twice in
  either plan gives no match: the fallback, a whole replacement under one duck with the notes ended, counted in
  `engine.building.fallbacks`.
* **What moves.** `StageBuild` builds over the running stage: a kept node's instances, values, ramps, latches and curves
  move, copy by copy for a voice node; voices, pool, lanes, run and automation go on. A value the new plan stores
  differently is set with its ramp. `track/setPatch` no longer ends the track's notes; a whole replacement still does.
* **The duck** (`core/engine/duck.ts`): on the instrument's mix, the insert graph's output and what its *Send* nodes hand
  out, and the master's output. 5 ms down, the install at the block's edge where the output is silent, 5 ms up. An
  install waiting at the bottom of its duck is taken first at that edge, alone, even past the budget (ADR-0010 rule 2).
  A graph that has never played installs at once.
* **No step into a state** (the owner's rule of 2026-11-20, ADR-0010 rule 3). A node that declares a tail or a gap
  fades its changed audio inputs over the duck's 5 ms (`INSTALL_FADE_SECONDS`): a new one up from 0, a kept one down
  with the duck and up after. The install waits for the fades down. A dropped build brings them back up. A voice that
  starts from silence or is reset ends its fades. The executor checks one count per stage at rest.

**The last two review rounds**
* **The blocker (round four).** "Unchanged" was checked one node back: the outputs of every kept node counted as going
  on. A change two hops up, behind a kept gain or pan, was replayed by a kept delay or reverb: −26.3 dBFS at the first
  echo (48 kHz), −26.1 through a control input, −26.4 in an insert graph.
* **The fix.** `steadyBuffers` works it out over the whole matched plan, across the stages and the voice→shared
  boundaries: a kept node's output goes on only when its wiring is unchanged and everything it reads goes on (inputs,
  sums, the tables' bindings and routes). It is a greatest fixed point, so a buffer on a feedback path stays steady
  unless a change reaches it. It runs once when a build starts: median 0.0007 ms over the 523 shipped graphs, p99
  0.005. The same cases now read −73.5, −73.6 and −68.6 dBFS, the recorded dip and no step.
* **Two kept stateful nodes in series** (a kept filter before a kept delay, behind a change): only the first fades,
  and its output goes on without a step. Measured against fading both: 0.43 to 1.26 corners against 0.50 to 1.64. The
  DSP review found no step into the second node in any case it built. ADR-0010 rule 3 took the sentence.
* **A removed wire** (found by the engineer during the round). A kept delay that lost its only input wire was not
  faded down: −29.9 dBFS at the first echo. Such an input now fades down with the duck and nothing fades up: −62.4.
* **The insert-graph exception's trace** stops at a kept node that keeps state, not at a new or rebuilt one, which
  holds nothing at the install. The DSP review measured the wider reading (every stateful node): no step either way,
  and a larger corner at the end of the dip (0.47 to 0.52, 1.07 to 1.20 corners).
* **The measure.** Each "no step into a node's state" row holds three things: the old bound on the raw render's second
  difference; the third difference of the difference from the unedited twin, within two and a half corners counted
  with the tone's own slope, plus the tone's floor from the twin's first 20 ms; and −60 dBFS absolute on the 110 Hz rows
  whose twin plays at −20 dBFS or under (the worst reads −64.2). The smallest unfiltered step the measure lets through:
  −65.3 dBFS at 48 kHz, −64.5 at 44.1, −71.5 at 96, and −44.2 at 1 kHz near 0 dBFS.
* **Where the corner doubles** (measured as the dip's gain on a flat square wave, start / end of the dip, in corners):
  the duck alone 1 / 1; a kept delay's input 1.76 / 1.76; a new node's fade up 1 / 1.67; an instrument and its insert
  graph at one edge 1.98 / 1.67. ADR-0010, "The duck" and the test's comment say so now.
* **Mutations.** 27 changes to the fades' and the match's code, the reviewers' and the engineer's, each fail at least
  one test: the wait for the fades down, the dropped build's inputs, the exception, the one-hop rule, the tables, the
  global stage, the removed wire among them.

**The gate**
* Typecheck clean; 5115 unit tests; golden 123 of 123, the 61 references exact; the link check.
* Smoke 278, audio 37 (the held-notes spec waits three status reports after a track's add, since a track added while
  the engine renders plays no note before its install).
* The allocation probe matches step 2's row for row: *Drop* 1161, *steal* 80, *automation* 36, *arp* 141, *bent* and
  *unison* 44, *unison-sets* 51, *arrangement* 1.4, the rest 0; 0 of 148 node rows.
* Scenes and presets against I3b's baseline (two runs, load 2 to 4, each row's mean of two on both sides): 19 scenes,
  geometric mean 1.000, the slowest 5.0% slower; 319 presets, mean 0.993, the slowest 3.4% slower.
* The DSP review rendered 38 edit cases at four settings: no step replayed after the dip, the renders the same twice,
  and four edits off the path bit for bit.

**Open, for the owner**
* **A kept node whose sample, track or tuning differs between the plans** counted as unchanged at this commit, and
  **an install that does not duck** faded nothing. The owner left both calls to the implementing session
  (2026-11-20); they are decided and built in the follow-up below.
* The series reading and the narrower trace above are in ADR-0010 as built; both were the engineer's call by
  measurement.

**Kept for later**
* The measure is a high-pass: a step replayed through a two-pole 2 kHz low-pass passes up to −19.5 dBFS. No row has a
  low-pass behind its stateful node; one that does needs another measure.
* At 1 kHz the bound comes to about five corners with the floor, so two reverb rows catch their mutations only at
  110 Hz (the test's comment names them).
* Rows at gain 1 that drive the master's `tanh`, and an edit that drops an echo the twin still has, can fail falsely.
* Every stateful node has one audio input today; a node with two, one of them changed, is not a case yet.
* A kept envelope whose gate source changes passes the change on (a unit row); no render can show it.

**For step 7's docs**
* `architecture/graphs-and-nodes.md`: the match, what moves, the duck, the input fades and what counts as unchanged.
* `dev/verification.md`: the twin measure and its limits; mutations run on a scratch copy.

Commit: f33c84f.

Step 3, follow-up: the two open calls (the same senior engineer; two review rounds). The owner left both to the
implementing session on 2026-11-20; they were decided as below.

**Decided and built**
* **A kept node set to play another sample, track or tuning is a change** (`playsOther`). It keeps its instance and
  state, and the sample, track or tuning is set on it at the install. Its output does not go on, so a kept stateful
  node behind it fades its input, and the install ducks when the node is heard. Decision 9 is extended by this.
* **Compared with what the node plays now** (`RunningNode.playing`, `playingNow`), not with the running plan's field. A
  sample picked in the app arrives as `track/setSample` or `master/setSample`, which never reached the running plan. The
  first build of this call compared the plans: after a sample was picked, the next structural edit ducked and faded
  for nothing (the review's blocker), and at f33c84f a plan naming the old sample again left the new one playing. Both
  are fixed. A track and a tuning arrive only in plans. A sample set while a build is pending still wins.
* **An install that does not duck still fades** (ADR-0010 rule 3 over "at the next block edge"). A kept stateful node's
  changed input fades down over 5 ms first and the install waits for it, about two blocks on; the output is not ducked.
  An unheard install with nothing to fade goes at once, as before. Wiring a delay's input before its output, the
  everyday order of patching, no longer records a step.
* **Tuning** was first left out (an oscillator keeps its phase: 0.02 corners) and then counted, on the DSP review's
  measurement of a comb pitched through a tuning node: its period jumps.
* **The measure** is taken before the master's soft clip (`Math.atanh` of the render). A row at gain 1 had a 0.5 dB
  margin from the clip's harmonics, not from a corner: 16.3 dB before the clip. Two LFO-route rows were re-timed so the
  route's step at the install is the largest it can be.
* **A guard, not a fix.** A sampler in an instrument's global stage would never receive `track/setSample`. No patch
  can make one: `sampler` is the only node that uses a sample and is not `global`. A registry test now holds that.

**The numbers**
* A kept sampler set to another sample in front of a kept delay: −42.5 → −70.0 dBFS at the first echo (twin −75.7).
* A kept *Track audio* node set to another track, both tracks playing: −25.5 → −75.6 (twin −76.7).
* A gain put before an unheard kept delay, its output wired 267 ms later: −35.9 → −65.1 dBFS, the control's level; its
  input cut instead: −29.7 → −65.1.
* A sample picked, then a structural edit naming it: no duck, bit for bit the unedited render (an insert graph, a
  voice, the shared stage, the master).
* The DSP review's 38 cases at four settings: 152 of 152 bit for bit as at f33c84f, each the same twice (rendered in
  the first review round, before the comparison moved to what a node plays now).

**The gate**
* Typecheck clean; 5164 unit tests; golden 123 of 123, the 61 references exact; the link check; smoke 278, audio 37.
* The allocation probe matches step 3's row for row; 0 of 148 node rows.
* 50 mutations of the fades, the match and what a node plays each fail a test.
* Two existing tests changed. "A sample the new plan names on a kept sampler…" renders past the dip before it reads the
  level, since that install now ducks. `sliced-builds.test.ts`'s reference engine is given a plan naming the sample
  the project holds by then, as the app would compile it.

**What stays outside the rule** (ADR-0010 rule 3 names the first two)
* A live `track/setSample`, with no install: the sampler switches at its playing position (d1 −14.7 dBFS; replayed by
  a delay at −41.8 against −69.2).
* An edit of a tuning file's data (`tuning/setFile`).
* **A comb's own period jump.** Counting the tuning cut the first echo behind a comb from −29.3 to −39.9 dBFS for an
  octave. The rest is the jump written into the comb's own feedback line, which any pitch jump on a comb makes. It
  needs a glide on the comb's pitch: a DSP change, for the owner to place (a BACKLOG line).
* A kept sampler's own switch falls at the bottom of the dip; a one-shot past the new sample's end is silent until its
  next note.

**Kept for later**
* A *Track audio* node always counts as heard (`sideEffects`), so an unwired one switched to another track dips the
  graph for 10 ms that nobody needs; a path only an indicator reads does the same (decision 9).
* A tool that makes an unheard edit of a kept stateful node's input and reads the graph at once sees the old graph for
  about two blocks. No test or tool here does.
* A tuning node's pitch output wired straight into a stateful node's audio input would step unfaded. Nobody patches
  that for sound.


Commit: d88b687.

Step 4: voices in the background, and their count (senior engineer; one rework after the gate, then two review
rounds, the first with three blockers). **Its worklet-trace check fails as written and is open for the owner**
(below); every other part of the check holds.

**What was done**
* **The build order and the install** (decision 11). The global and shared stages; the voices that sound (the first
  voice when none does: the lowest slot the install's layout does not hold back as a spare); the install; then the
  spares, then the other voices in slot order, into the instrument that runs (`GraphBuild`'s `rest` parts,
  `Instrument.place`, `Automation.joinStage`). A voice that starts to sound while the install waits is built before
  it. A voice placed late takes its values from the first copy, plays what that copy plays, and takes the running
  voice's state.
* **The budget.** A build stays in `GraphBuilds` after its install until it is finished. Its other voices take what
  the builds not yet installed leave of each block, so a new track's insert graph does not wait for 32 voices. Each
  voice's copies are made in the build's counted steps, not where the command is applied.
* **The pool** hands out built voices only (`built`). A note with no free built voice steals among the built ones;
  until the spares are built the steal cuts. With nothing it can steal it takes a free built spare; with no voice
  built it is not played.
* **A change of the count, the lanes or the spread across 0** is a build by identity: every copy both layouts have is
  kept with its note, and `track/setVoices` ends notes only on the fallback. Before the install the voices in slots
  the new pool no longer has fade over 3 ms, lanes taken away ramp down over the lanes' own 10 ms, and a spread taken
  to 0 brings each lane's pan to the centre the same way; the install waits for them. While it waits, the running pool
  hands out only the voices the build has built. A build dropped meanwhile brings the pool and the lanes back.
* **The harness**: `voice80Patch` (80 voice nodes) and its row `voice80/32x1@48`; the build rows now time whole
  builds, the voices after the install included.
* **The worklet trace**: the `swap` activity, a `held` control (the same track and chord, no edit), the gaps between
  callback starts, `playout`'s underruns, and an attribution of each long callback and gap
  (`scripts/review-benchmark/trace-attribution.ts`).
* ADR-0010 rule 2's two voice bullets, the Design's "Voices in the background", `architecture/graphs-and-nodes.md`
  and `dev/verification.md` follow.

**Decisions where the plan left room**
* Who lets go at a lower count: first the slots the new pool no longer has, then, at the install, while more voices
  sound than the count, those the steal's order takes (16 to 8 with 12 notes: slots 10 and 11, then 1 and 2).
* A second structural command replaces the build of the other voices; the voices it had not built are new copies in
  the new build.
* A lane added under a held note is new instances and sees the note as a note-on (rule 3): its envelope attacks, a
  sampler plays from its start. **For the owner:** the DSP review read this as a blocker (a pluck that has died away
  sounds again in the added lanes, −12 dBFS in its probe); the alternative is lanes that stay silent until the
  voice's next note.

**The check's numbers**
* 8 to 16 and 16 to 8 voices: bit for bit the unedited twin, with and without a budget, the same instances and facts.
* A voice above the count at the install −64.1 dBFS, one past the new pool −63.2 (the reviews' rows at three rates:
  −62.1 to −71.8); 1 to 4 lanes −83.2; 4 lanes to 1 −70.4.
* A spread taken to 0 read −27.2 to −38.3 dBFS before the pans' ramp, and now −78.3 to −92.8 with a stereo source in
  the voice. With a mono source the edit also swaps the insert graph, and the rows read its duck (−63.0 to −71.0).
* The build order matches the Design's and is the same in two runs; no block places more than 48 units.
* `voice80/32x1@48`: 2861 units in 60 slices, the blocks its units give; a slice 0.10 ms at the median, 0.23 to 0.25
  at p99; the install 0.02 ms.
* A structural command's own work for this patch: `engine.apply` about 0.15 ms warm; the message event 0.56 to
  0.69 ms in the traces, 0.22 ms of it reading the plan.

**The worklet trace** ([the runs](../../measurements/engine-pi-i4a/worklet/README.md): 60 s each, Low Light's *Drop*,
an edit every 200 ms; Apple M3 Pro, Chromium 156, load 1.4 to 4.3)

| Activity | Runs failing the check | Callbacks over the quantum | Gaps over two quanta | Callback p99, ms | Underruns |
|---|---|---|---|---|---|
| swap | 5 of 5 | 0, 0, 0, 1, 2 | 4, 6, 8, 4, 1 | 1.54 to 1.57 | 0 |
| held | 4 of 5 | 2, 6, 4, 0, 1 | 0 | 1.71 to 1.78 | 0 |
| steady | 0 of 5 | 0 | 0 | 1.24 to 1.36 | 0 |
| swap, an edit every 2 s | 1 of 1 | 2 | 1 | 1.74 | 0 |

* **The callbacks over the quantum are the scenario's, not the builds'.** The control without edits has more of them;
  of the swap runs' three, two were descheduled and one had no build in its block; a slice runs 0.09 ms at the
  median, 0.28 to 0.29 at p99, 0.71 at most. The scene alone peaks at 2.5 ms of 2.667, and the added track's chord adds 0.5 to
  0.7 ms to the median.
* **The gaps are the edits'.** Of 23 in the swap runs, 21 hold a collection (the major ones 1.26 to 4.98 ms; 20 to 23
  major collections a run at this edit rate, 4 at an edit every 2 s), 13 of those a command too; 2 hold a command
  alone. The limit sits on the
  device's period: the steady runs reach 5.31 ms of 5.333, and an earlier steady run read 5.349.
* **The garbage.** An edit of this patch at 32 voices leaves 9 to 15 MB of heap and about 2 MB of buffers, nearly all
  the per-copy records every build makes afresh (`StageBuild.step`, steps 1 to 3's design; this step added under 1%).
  One earlier trial of the engineer's counted an underrun of 5.4 ms behind a major collection of 5.67 ms; none of
  these 16 runs did.
* **Open for the owner: how the check reads.** The engineer's proposal: count the device's underruns; beside it,
  count a callback against the build only when it would be under the quantum without its slice; read the swap runs
  against `held`. Under that reading the open problem is the garbage: accept it at this edit rate, slow the
  scenario's edits, or cut it (sharing the per-copy records across a stage's copies is the cheap cut; keeping the
  pool and records for kept copies is decision 4's other option and changes ADR-0005).

**The gate**
* Typecheck clean; 5223 unit tests; golden 123 of 123, the 61 references exact; the link check; smoke 278, audio 37.
* The allocation probe matches step 3's row for row, 0 of 148 node rows; the *telemetry* scene reads 0 or 0.64 bytes
  a block from run to run (0 at step 3), with no site found: to look at in step 6.
* Scenes and presets against 7db0a9a, three alternating runs each on a quiet machine: 1.001 (largest +1.1%) and 1.003
  (largest +4.4%). Against I3b under the reviews' load: scenes 1.004 to 1.023, presets 1.035 to 1.074, the size of
  the noise between runs there.
* The engineer's 41 mutations each fail a test, as do the delta review's ten; one survives (a voice placed late skipping `StageBuild.adopt`, kept for a kept
  node's pending latch count).
* Existing tests changed, each for the step's text: the notes now kept through `track/setVoices` (`held-notes`,
  `non-finite`, `control-targets`, `effective`); the install now before the other voices (`sliced-builds`'s budgets
  and counts, `graph-build`'s total, `install-by-identity`'s pending count).

**The reviews' blockers, fixed**
* A note threw inside the render when the only built voice was a spare.
* A spread taken to 0 stepped the output (above).
* Also fixed: an installer that throws after the instrument is attached left the track silent; a build installed in
  the slice loop spent the block on its own other voices before later builds.

**Kept for later**
* **A note right after an install can cut a held note** (decision 11 as written): only the sounding voices are built
  then, so for about 13 ms at 32 voices of 80 nodes a new note steals with a cut (−42.0 dBFS in the DSP review's
  probe). Building one free voice and one spare before the install would close it.
* Edits faster than one build (about 160 ms for this patch) starve the voices built after the install: at an edit
  every 80 ms, 16 of 34 slots stay built until the edits stop.
* Lanes are renumbered by index: from 2 to 3 lanes, lane 1 goes from −1 to +1, a chirp without a step.
* A count drop called off does not bring back the notes already faded.
* A build that throws after its install leaves the instrument with the voices built so far until the next build.
* Two mono-source rows with tones hotter than −20 dBFS read −58.1 to −59.6 dBFS, inside rule 3's relative bound,
  from the insert graph's duck.
* Removing the `monoVoice` clear in `VoicePool.letGo` fails no test.
* For step 7: BACKLOG P7's "until I4a"; the trace reports name 7db0a9a with a dirty tree, the tree this commit holds.


Commit: 49fdcb3.

Step 4, follow-up: a free voice and a spare before the install, the garbage of an edit, the trace's scene (the same
senior engineer; one review round with one blocker, then its delta). The owner chose the four parts from step 4's open
points and extended decision 11.

**What was done**
* **A voice a note takes and one spare before the install** (decision 11, extended; ADR-0010 rule 2). After the
  voices that sound, the build makes the voice the pool hands a note next (the lowest slot that does not sound and that
  the installed pool will not hold back as a spare, predicted by `VoicePool.sparesAfterAdopt`) and the lowest spare of
  that layout; then the install; then the other spare and the rest. This closes step 4's first "Kept for later" item.
  A note or a steal that takes one of the two before the install's wait begins has another built first; once the wait
  has begun (`VoiceSlots.freeze`) nothing a note does holds the install, so the dip keeps its length.
* **The garbage of an edit, measured and cut.** Step 4's "9 to 15 MB" is what an edit *allocates* (32 to 24 voices
  8.2 to 8.7 MB, 24 to 32 14.1 to 14.8, the second making 8 voices); what it leaves *live* is a third of that. The
  harness rows `garbage/voice80/32x1/...` (`tests/harness/cpu-build-garbage.ts`) report both. The cuts, no render path
  touched and `RunningNode`'s shape kept: a plan table's shapes, ids and scale made once per plan table and shared; one
  shared empty list where a node has no tables, sums or block-mode views; a sum's downmix cached per plan sum; no
  per-copy temporaries in `StageBuild.step` (scratch port lists, loops for closures and iterators), in the slots' steps
  or in `Automation.joinStage`. `shared-parts.test.ts` holds that every copy shares those parts and nothing writes them.
* **Tests:** lanes added to a released voice take lane 0's gate and stay silent; the wait's restriction; a spare
  below the free voice; five rows in which a note in every block of an install's wait (a heard edit, an unheard one
  waiting for a kept delay's input to fade down, a count change, 4 to 3 lanes, a spread taken to 0) leaves the
  install's block and its silent blocks as without notes; a kept filter fed by a sum.
* **The trace:** `CAPACITY_SET` (a further run set on a scene that has one) and `CAPACITY_SWAP_NOTES` (the held chord's
  first n notes, in the folder's name when not 4); the README's Method and Run name the scene and the chord.

**The numbers**
* A note in the install's first block takes a free voice: bit for bit the instrument built whole at the same moment,
  at 44.1, 48 and 96 kHz (the DSP review), where it cut a held voice before (−22.7 dBFS unheard). The second note fades
  into the spare built before the install: −61.0 to −71.3 dBFS.
* The install comes later: `voice80Patch` at 32 voices with four held notes, unheard edit at block 11 where 8, heard at
  13 where 10; the whole build still ends at blocks 61 and 62 (2861 units in 60 slices, unchanged). Other shapes in the
  DSP review: 2 to 8 blocks later.
* An edit of `voice80Patch` at 32 voices, MB, before and after:

  | Edit | Heap allocated | Heap live | Buffers allocated | Buffers live |
  |---|---|---|---|---|
  | count 32 to 24 and back | 12.07 → 7.93 | 4.74 → 4.09 | 2.25 → 2.17 | 1.90 → 1.84 |
  | one node new in every voice | 10.75 → 6.95 | 4.20 → 3.48 | 2.49 → 2.40 | 2.05 → 1.98 |

  Live objects 79,691 → 65,493 and 72,659 → 57,340. What is left is the views over the new pool and the records that
  hold them, each copy's own state, and the new instances: decision 4's ground.
* Lanes added to a released voice: the voice drops by its lane gain, 1/√N (−2.9 to −3.1 dB at 2 lanes, −6.0 at 4),
  over the lanes' 10 ms, no step (−78.6 to −102.5 dBFS).

**What remains, for the owner** (allowed by ADR-0010 rule 2 as it reads now)
* **A third note close after an install cuts at full level** (−18.0, −39.0 and −23.9 dBFS at 96, 48 and 44.1 kHz,
  unheard edit), for about one voice's build after the install, until the other spare is built: `voice80Patch` at 32
  voices 3 blocks unheard and 4 heard (the two blocks before the install included, where the duck is going down and
  the pool hands out only built voices), 8 blocks (21 ms) at 32 × 4. A chord of four new notes there loses one: the
  fourth steals the first before it has sounded, so 5 of 7 notes play where an instrument built whole plays 7.
* **A note during a heard install's wait** takes the free voice; after the install the first note then steals with a
  fade (−62.4 to −67.9 dBFS), the second in the same block fades too (−62.6, **−57.0** and −76.4 at 44.1, 48 and
  96 kHz: two fades starting together as the duck rises, over the steal's −60 at 48 kHz), the third cuts (−43.8 to
  −63.5).
* Lanes added to a released voice lower its release tail by 3 or 6 dB, where a voice built whole at those lanes would
  not.

**The worklet trace, again** ([the runs](../../measurements/engine-pi-i4a/worklet/README.md), scene 1, `86fadcf`
clean). No Low Light scene keeps the `held` control well under the quantum: alone the lighter scenes peak at about
1.6 ms, and the held chord of the 80-node voice at 32 voices adds about a millisecond whatever the scene (two notes
in place of four changed the longest callback by 0.02 ms in a short run). *Intro* had the most room. Fifteen runs:

| Activity | Runs failing the check | Callbacks over the quantum | Gaps over two quanta | Callback p99, ms | Major collections | Underruns |
|---|---|---|---|---|---|---|
| swap | 5 of 5 | 2, 0, 1, 1, 0 | 8, 7, 5, 7, 5 | 1.40 to 1.62 | 23 to 28 | 0 |
| held | 2 of 5 | 0, 0, 26, 1, 0 | 0 | 1.55 to 1.63 (run 3: 2.22) | 0 | 0 |
| steady | 4 of 5 | 0 | 1, 3, 0, 4, 1 | 0.84 to 0.97 | 2 | 0 |

* **The callbacks:** of the swap runs' four, two were descheduled (renders of 1.0 and 1.2 ms) and one would be under
  the quantum without its slice; the held runs' 27 have no build. Slices: p50 0.07 ms, p99 0.26 to 0.30, at most 0.90.
* **The gaps:** 32 in the swap runs, 27 of them holding a collection (major ones up to 5.68 ms), 5 a command alone
  (message events up to 0.98 ms). The steady runs fail the gap rule too, with nothing but the scene: the rule sits on
  the device's period (two quanta back to back, then 5.3 ms of nothing), so any collection in that space breaks it.
* **The garbage cut does not show** in the worklet's count of major collections (23 to 28 a run here, 20 to 23 on
  *Drop* at step 4).
* **For the owner, still open:** how the check reads. On these runs: the underruns (0 in 15, as in step 4's 16) and
  the callbacks against `held` hold; the gap rule as written fails even with no edit, so it cannot be the measure.

**The gate**
* Typecheck clean; 5244 unit tests; golden 123 of 123, the 61 references exact; the link check; smoke 278, audio 37
  (before the delta review's two test-only changes).
* The allocation probe: 0 on all 151 node rows; the scenes within 0.2 bytes a block of step 4's (*telemetry* 0 here,
  0.64 at step 4: the flake step 4 recorded).
* Scenes and presets against a4d8ded, three alternating runs each, load about 2: scenes 0.997 (largest +1.2%,
  *demo/1*), presets 1.007 (largest +6.0%, *glass-rain/ticks/pattern*, then +4.8% and +3.9%; smallest −3.7%), the
  run-to-run noise of three runs.
* Mutations: the engineer's 24 over the three rounds each fail a test, among them the freeze removed (the three wait rows) and the shared
  parts made per copy. One survives, at HEAD too: a copy that joins while a route depth ramps (`rampingDepths` at
  `joinStage`) is pinned by no test.
* Existing expectations changed for the new order, each listed in the test diff: the install's block in "is installed
  once…", the build order (`[2, 5, 0, 8, 9, …]`), the steal during a build (now cut on the third note, not the second),
  the note while the install waits (`[45, 52]`), the voice that starts to sound while it waits (`[0, 1, 8]`).

**The reviews**
* Blocker, fixed: a note during a heard install's wait made the build want another free voice and held the install at
  the bottom of its duck (3 to 7 silent blocks in the reviewer's probe, none at HEAD); now `freeze`, 0.
* Fixed: two tests that could not fail (the wait's restriction; a spare below the free voice); docs (step 4's text,
  the trace README's scene and paths). From the delta review: `shared-parts.test.ts` now has a sum and a block-mode
  node, so the cached downmix, the nulls lists and the shared empty frame views each fail it when made per copy; the
  two further kinds of wait above.
* Kept: the `monoVoice` clear in `VoicePool.letGo` changes nothing a test can see (150,000 random sequences against a
  copy without it gave the same voices), and stays as defence; ADR-0007 rule 4 is left as it is, ADR-0010 rule 2 being
  the home of the build order.

**Kept for later**
* The `rampingDepths` test gap above.
* Step 4's other "Kept for later" items stand: edits faster than one build starve the background voices; lanes
  renumbered by index; a count drop called off; a build that throws after its install; the trace reports' dirty tree.


Commit: 86fadcf. The worklet trace on scene 1 is in the commit that names this hash.

Step 4, the owner's calls on the open points (2026-11-21, the owner: "count underruns, go with your recommendations").
* **The worklet trace's check reads the underruns** the context counts (`playoutStats`), with the callbacks over the
  quantum read against the `held` control and the gaps over two quanta beside them; step 4's check text, the exit
  criteria and Verification say so, and the script's `check` follows. By it all 31 runs recorded (16 on scene 7 at
  step 4, 15 on scene 1 after its follow-up) pass: none underran. Of the callbacks over the quantum, one in the scene 1
  swap runs would have been under it without its build slice (2.68 ms, 2.32 without); the rest had no slice or were
  descheduled.
* **Accepted as they are** (ADR-0010 rule 2 and ADR-0007 rules 3 and 4 as written): a third note within about one
  voice's build of an install cuts, and a chord of four there loses a note; two steals in one block as a heard
  install's duck rises read −57.0 dBFS at 48 kHz; lanes added under a held note are new instances that attack, and
  added to a released voice they stay silent and lower its tail by their lane gain. Each goes to
  `reference/limits.md` at step 7.
* **The edit's garbage** stays as the follow-up left it; its collections do not cause underruns in these runs.

Commit: dcb0002.

Step 5: whole blocks (senior engineer; one review round of four reviewers, then two rework rounds, the second with a
blocker, each followed by its delta review).

**What was built**
* **Per-track event lists.** Each `TrackRuntime` owns its `ScheduledEvents` (`scheduled`, 16 records to start, grown
  outside the steady state); `collectEvents` gives each event its frame in the block. The horizons and the per-frame
  cadence of the tracks with note controls stay, for scheduling only. Audio events keep the engine-wide list.
* **The instrument's split** (decision 13). `mixInto` runs its own events at their frames: with none after frame 0 it
  calls `render(frames)`, the old path, bit for bit; otherwise `beginBlock`, a `renderPart(offset, frames)` per segment
  (the global and voice stages, their ramps and curves over those frames, the voices added into the voice sum and the
  `sum` boundaries at the offset, the newest voice copied or downmixed into the `newest` boundaries there), and
  `endBlock`, which runs the shared stage and the mix over the whole block from the global outputs it reads, assembled
  (`globalReads`, `globalBlocks`). The duck, the insert graph, the strip and the sends follow, whole.
* **The audio track** reads its clips into the block at their frames (`startBlock`, `playTo`, `runEvent(event, frame)`)
  and runs its insert graph over the whole block. **Curves** are planned for the whole block and handed over once
  (`mixBlock` replaces `mixSegment`; the per-segment copy is gone).
* **The glide** (decision 15, extended; ADR-0004 rule 5, the owner's wording). The Note node's pitch is the glided key
  (`GLIDED`), which ramps over the frames the glide moves in the render while it moves (`Math.ceil(distance / rate −
  ARRIVAL_SLACK)`), and an offset (`OFFSET`: the bend times the range, plus the lane's detune) on its own 128-frame ramp.
  `PITCH` and `FREQUENCY` stay the bent target, unchanged; `VOICE_FACTS` 22 → 26. BACKLOG X21 is closed and removed.
* ADR-0005's "Blocks and events" takes decision 13's words; ADR-0004 rule 5 the pitch's two ramps; decisions row 261,
  `gotchas.md`, `reference/limits.md` (the glide's bullet gone) and `STATUS.md` follow. The reference set moves to
  `docs/measurements/engine-pi-i4a/` (`MEASUREMENTS_CAMPAIGN`).

**Decisions where the plan left room**
* **Where a released voice is freed** moves renders, a cause decision 14 does not name: a silent voice is freed at the
  end of one of its instrument's renders, so with fewer splits it runs up to 127 frames more, and its next note starts
  its phases and noise elsewhere: the same sound, other samples. The clap no longer depends on the shaker's notes.
  Accepted with the listening check.
* **A lane's hand-back in a target's first block** (the strip's volume and pan, a send, a graph parameter, the master
  fader) ramps when it stops at a frame after 0, where it jumped, since the whole block is planned before it renders.
  Four sites pinned by tests; the master fader's is reached only through the engine's own curve filling.
* Expression lanes (bend, pressure, CC) are heard at the last value written in the block's planning, where each horizon
  heard its own; they differ only in a block with several horizons. The audition note counts down per block.

**The check's numbers**
* **The counter:** with five notes on one track at frames 3, 20, 50, 90 and 127, every track's `mixInto` runs once,
  each strip once, the master's insert graph once, and that track's segments are `[0,3] [3,17] [20,30] [50,40] [90,37]
  [127,1]`.
* Notes at frame 0 and frame 127 of a block land on their frame beside another track's off-grid notes; the existing
  exact-sample and chunking tests (engine, arrangement-loop at 1, 97, 128 and 4096, smoothing, note effects) pass with
  their cases and sizes. An instrument's own events against the same instrument split by hand: the voice sum and the mix
  bit for bit over 45 blocks (sets, curves, routed curves, a stereo and a four-channel `newest` boundary, a stolen voice
  fading in a split block, voices ending mid-block). Same-frame note-ons at frame 0 and at frame 57 numbered as before.
* **The glide**, 0.05 s from 48 to 60, mono, its largest deviation from the line and its arrival (the line's 2399):
  renders of 128, before 0.120 st and frame 2431, now 0.00000 and 2399; of 100, 0.140 and 2427, now 0.00000 and 2399; of
  7, 0.605 and 2521, now 1.9e-6 and 2399. A sweep of 1260 rates, times, distances and render sizes: no early or late
  arrival and no overshoot (the DSP review). A bend, a range change or a detune set during a glide ramps over 128
  frames: 0.0128 st a frame at most for the bend at 7-frame renders (0.148 in the first build), and a range change while
  bent 0.0391 st a frame, as at `bf740c2` (5.0 in the second build).
* **The harness:** the arpeggio scene (32nds at 120 BPM beside eight held pads, the last scene row, not in the
  reference set) 0.6589 → 0.6559 ms a block against `bf740c2` (0.995): its notes split about 2 blocks in 23. Denser
  arpeggios split more and gain up to 12 to 21%
  ([whole-blocks](../../measurements/engine-pi-i4a/whole-blocks/README.md)); the scene stays as the plan names it (the
  owner's call). The 20 scenes against `bf740c2`: 0.992 (largest +1.7%). Against I3b's baseline: 19 scenes 0.972
  (largest +1.7%), 319 presets 0.991 (largest +5.1%, *dust/per-voice*), load about 2.
* **The allocation probe:** *Drop* 1160.6, *steal* 79.8, *automation* 35.8, *arp* 140.6 to 143.0 (its band), *bent*,
  *bent-still* and *unison* 43.75, *unison-sets* 50.8, *arrangement* 1.43, every other scene 0; 0 of 151 node and graph
  rows.
* **The renders** ([changed-renders](../../measurements/engine-pi-i4a/changed-renders.md)): 15 of 61 changed, 46
  byte-identical. Low Light 1 to 4 and 6 to 8 by 0.42 to 0.63 at a sample (residual −35 to −42 dB, levels within 0.02
  dB: the freed voices, the clap's and the kick's, and the kick's ring filter); Low Light 5 and Glass Rain 3 to 5 by
  7.1e-6 to 1.6e-4 (block-rate ramps and the 16-frame cadence in shared stages, insert graphs and the master).
  `GOLDEN_EXACT=0`: 122 of 123, the one failure *4-hook*'s length (its tail ends 515 frames earlier, a different draw).
  A scratch copy that splits every track at every note as before reproduced all 61 of I3b's sha256 hashes, so nothing
  but the splitting moved; every instrument track of Low Light 2 and 4 rendered alone is bit for bit the same in both
  trees (the DSP review). **The owner listened** (2026-11-21) and accepted them.

**The gate**
* Typecheck clean; 5262 unit tests; golden with exact mode off 122 of 123 (above), block mode 61 of 61; the link check;
  smoke 278, audio 37 (the arrangement-loop, MIDI recording, touch and held-notes specs among them), after each round.

**The reviews**
* Blocker, fixed (the second round's delta): a change of the bend range while the wheel was off centre stepped the
  pitch (5.0 st in one frame), since the first rework scaled the bend by the range unramped.
* Fixed (`should`): a bend during a glide rode the glide's shortened ramp; a detune set during a glide did too; the
  arrival a frame late when the distance over the rate fell just above a whole number; four untested paths (a stolen
  voice fading after frame 0, the four-channel `newest` downmix at an offset, the frame-127 note beside another track,
  same-frame note-ons inside a block), each test failing against its mutation; `voiceFacts`' frequency from the unbent
  pitch; the docs above.
* Nits fixed: the per-track list's size (25.5 KB a track at 256 records); the listing's attribution of *2-groove*'s
  largest difference (the kick's).

**Kept for later**
* **A bug that predates the step:** an audio track's clip automation is dropped when a quantized launch's boundary falls
  in the second half of a frame (the automation takes the clip in frame k, the start rounds to k + 1, and the horizon's
  `finish` runs with no clip playing). HEAD does the same through `mixSegment`. A BACKLOG line at step 7.
* Each routed parameter of an instrument's global and voice stages has a 1 KB `part` buffer and each global output the
  shared stage reads a 512-byte block, made at build whether or not the instrument splits (the build's heap, not a
  block's).
* The probe's *arp* moved within its band between the two rework rounds (140.6 to 142.3, about 80 bytes an arpeggio
  note); no site in the voice or the Note node.
* For step 7's docs: `architecture/graphs-and-nodes.md` 26, 91–94 (the glide, the removed X21), 147–149, 265–266;
  `architecture/midi.md` 81–82; `architecture/mixing-and-routing.md` 220, 364, 393 (`mixSegment`);
  `architecture/control-and-automation.md` 85–97, 133, 168; `architecture/clips-and-arrangement.md` 128; the pre-existing
  launch bug and the hand-back change in `reference/limits.md` or BACKLOG.

Commit: 4cc0377. The references were retaken from it into `docs/measurements/engine-pi-i4a/` in the commit that names
this hash: byte-identical to the renders listened to, `--verify` 61 of 61, `npm run golden` 123 of 123 exact.

Step 6: note events as records (senior engineer; one rework on the probe, the owner's call; one review round of four
reviewers with two blockers, then its delta review).

**What was built**
* **The list** (`session/note-events.ts`, `NoteEvents`): typed-array columns, a row per event (beat, frame, kind,
  pitch, velocity, whether it has an identity or which scope an everything-off has, and the identity's six numbers),
  written in place and grown by doubling outside the steady state. `sort` gives what a stable `Array.prototype.sort`
  with the old comparisons gave: one pass when the rows are in order, else an index order (insertion under 32 rows,
  merge above) and one permute through a sort scratch all lists share. `toArray()`, `eventAt`, `push` and `from` serve
  the tests, the tools and `heardNotes`; `NoteEvent` keeps its object shape for them and for commands.
* **The identity** (decision 17; `types.ts`, `note-path.ts`): `{ source, channel, origin, place, pathHi?, pathLo? }`.
  `origin` is a launch's serial, a region's number or a press's number; `place` is the pass times 2^24 plus the note's
  number (0 for a press). The path is two 32-bit halves, each a chain of bijective finalisers (Murmur3's, and an odd
  multiply then lowbias32) over a token's words: a route (node number, output), an interval, the arpeggiator's step
  beat, the echo's repeat and beat. Only a note's own children can share its source, channel, origin and place, so a
  collision needs both halves to coincide (about 2^-64). Nothing reads a clock or a random source (ADR-0012).
* **Numbering** (`engine/note-sources.ts`): one source number per track's clips, given at `track/add`; a live source
  when a command first names it; presses numbered engine-wide. Clips, regions and their notes are numbered by id when
  they are set, so an edit keeps a sounding note's number and its note-off matches.
* **Effects, merger, pending notes, cancellations** read a list and write a list of their own (`processIn`;
  `process` for tests and tools through `SpanProcessor`), keep sounding and held notes in `NoteTable`
  (`session/note-table.ts`, typed columns keyed by identity, or by pitch without one), and sort in place.
  `PendingNotes` replaces `EventQueue`. **The pool and the stack** keep owners and held identities in typed arrays;
  `Voice.start` reads its velocity from an array and an index.
* **The schedule**: `TrackRuntime.schedule` shifts the clip rows onto the render clock in place, merges keyboard rows
  by beat, adds the cancellations, and appends to its `scheduled` list; `mixInto` sorts by frame and runs `apply(events,
  row)`. `ScheduledEvents` carries audio events only; its sort above 512 records is a merge sort with no allocation.
* Rarely used lists (a note graph's gathered, qualified, sink-merger and restart lists; a track's input list; live
  notes' pending list; the launcher's releases; the arrangement's list) are made at command time when first needed.
  The cancellation lists, which a loop jump reaches from inside a render, are made with their node and their track.
* ADR-0005's note-scheduling sentence states decisions 16 and 17. Outside the named parts, each for the probe:
  `notes/sustain` loops over `noteTracks()`, and `Transport.eventsInto`'s `Math.min` is written out (same result,
  −0 and NaN included).

**Decisions where the plan left room, or departed from it** (the owner accepted both departures, 2026-11-21, and the
Design says so now)
* One source number per track's clips, not 0 for every track's: a launch's everything-off is scoped to its track's
  source and reaches other tracks through *Track notes* taps, so with a shared 0 a launch on one track released
  another's notes. `scoped-cancel.test.ts` holds it.
* Notes numbered by note id, not by index: an inserted note would have moved a sounding note's index.
* Pitch is an Int32 column (every pitch is whole: the sanitizer rounds, live pitches are checked, effects move by
  semitones); `wholePitch` throws a `RangeError` where a note enters as a value (`NoteEvents.push`, the pool's
  `noteOn`/`noteOff`).
* A region's identity always holds the pass, so a loop turned on under a sounding note releases it (Behavior changes).

**The check's numbers**
* The note effects' and the note graph's tests on lists, their cases unchanged (each rewritten file compared with HEAD
  in review); `held-notes.test.ts` unchanged. One sweep, "sameNote agrees with note keys", now takes numeric values only
  (strings, NaN and ±Infinity cannot occur); a new case holds `sameRow` and `NoteTable.find` to `sameNote`.
* The identity sweep (`tests/golden/note-identity.golden.test.ts`, under `npm run golden`): 3795 note-ons over the 61
  renders, 106 families of more than one note (576 notes), none shared; `note-path.test.ts`: 2184 tokens at 41 parents,
  every child distinct from its parent and siblings. Mutations (one source for every track's clips; `mixArp` a no-op;
  the pass dropped from `place`) each fail.
* A scoped cancel releases its source's notes and no others (`scoped-cancel.test.ts`: live source and channel scopes,
  pending echo repeats, a launch's everything-off through a tap).
* **The allocation probe**, bytes a block (f776a35 → now, the same in five runs): *Drop* 1160.7 → 0.57, *steal* 79.8 →
  0.85, *automation* 35.8 → 0, *arp* 142.3 → 1.71 (0 in one run), *bent*, *bent-still* and *unison* 43.75 → 0,
  *unison-sets* 50.8 → 7.0, *arrangement* 1.43 → 1.56; the new *live-arp* (keyboard commands through an arpeggiator
  and an echo) 0.87, its twin *live-arp-held* (the same notes held, no commands) 0; every other scene 0; node rows 0
  but `graph/stereo-voice` 0.134 (it flakes at f776a35 too). In a fresh process (`probe-bent-first.ts`) *bent* 44.9 →
  1.96, *bent-still* 44.8 → 1.46. **Not 0 as the check says**: the residues settle over the trials as V8 warms code
  that runs once a note (`ParamTable.valueAt` in split blocks, the Note node's `writeFact` ramp, `Voice.measurePeak`),
  not note-event code; *unison-sets*' 7.0 is `VoicePool.configure` on `track/setVoices`. After one rework the owner
  accepted them (2026-11-21) with a BACKLOG line, X24; X18 is closed.
* **CPU** against f776a35, A, B, B, A: scenes 1.000 (largest +2.1%, *glass-rain/1-fog*), presets 1.005; the arpeggio
  scene 1.011. Three factory drum patterns read +5 to 6% in the engineer's runs; the performance review's 11-repeat runs
  read them at parity (hat 12.55 against 12.50 to 12.63 µs; the 69 pattern rows 1.0009). Load 2 to 4.4.
* **Memory**: a track holds 779 KB where it held 753 (the two example projects, 27 tracks, 21.03 MB against 20.34,
  +3.4%); the first build held 872 KB a track, cut by the shared sort scratch and the lazy lists.

**The gate**
* Typecheck clean; 5290 unit tests; golden 123 of 123, the 61 references exact against step 5's set, and the identity
  sweep; the link check; smoke 278, audio 37.

**The rework on the probe** (the owner's call: once): `ScheduledEvents.sort` comparing through a helper had taken
*session-audio* and *telemetry* from 0 to 1.10 and 0.64 (gotchas follows); written out again, both read 0. The note
scenes' last bytes were chased to the sites above and left.

**The reviews**
* Blocker, fixed: `x.col[x.add(…)] = v` reads the column before the call, so a write was lost when the call grew the
  storage: at eight sites the 9th note held in a merger stuck, a range split's 9th outside note stuck, the arpeggiator's
  9th held note played at velocity 0, a live note in a range past 16 rows kept beat 0 (an echo fired its repeats at
  once), and everything-offs, restarts and releases lost their beat. Tests that fill each list one past its capacity
  (`notefx/list-growth.test.ts`, `engine/list-growth.test.ts`, a launcher case) fail against the old pattern.
* Blocker, fixed: presses were numbered per track under an engine-wide live source, so one keyboard on two tracks gave
  two notes one identity and a tap merged them (b played [60, 64] where [60, 60, 64, 67]); now engine-wide
  (`press-identity.test.ts`).
* Fixed (`should`): the path hash's comment claimed more than holds (two tokens can share one half); the memory above;
  `clipEvents`' `WeakMap.get` every range, now a field. From the delta review: a node's cancellation list was made at
  the first loop jump after a structural edit, inside a render (now made with the node; the unit test fails against the
  lazy code, the engine-level one could not reach the case and passes either way); a `track/audition` at a pitch that is
  not a whole number in 0..127 threw out of `Engine.apply`, and is now dropped as `track/noteOn` drops it.
* Kept (`nit`): `qualify` makes a node's `qualified` list in a block the first time an effect hands back its own input;
  no shipped effect does (only `Passthrough`, and a bypassed effect is left out).
* The DSP review rendered 27 edit-under-held-note sequences at four chunk sizes against f776a35 (clip edits, loop
  passes, arrangement edits, live notes through effects, sustain, taps, mono and legato, steals, panic): bit for bit
  but the live/tap pairs (the press blocker) and the region loop toggle (Behavior changes).

**Kept for later**
* BACKLOG X24 (above).
* Existing tests that drive `apply` record `events.eventAt(row)` as it runs; a processor's output list is refilled at
  its next call, so a reader takes it, or `toArray()`s it, before then (a gotcha for step 7).
* A non-steady fresh-process order (steal, then arp) can make the oscillator's `process` box per frame (8260 B a block
  in one order before the pitch column was Int32), the order-dependent oscillator trap gotchas records.
* For step 7's docs: `architecture/clips-and-arrangement.md` 118, 125–127, 167, 182; `architecture/midi.md` 340–343;
  `architecture/graphs-and-nodes.md` 82, 390–395; `architecture/control-and-automation.md` 122–123;
  `dev/verification.md` 133, 199–202, 266–277 (and the two new scenes); `reference/baselines.md` 310, 313, 507–508.

Commit: 669c315.

Step 7: the docs, the baselines, the first callback (junior engineer; one review round of two reviewers, then two
rework rounds, each reviewed for correctness).
* **The harness after I4a** (`docs/measurements/engine-pi-i4a/final/`, 214d5d4, every timing run below a 1-minute load
  of 6, two runs each, against I3b's final, the mean of two runs each side): scenes 0.941 (19 rows, the slowest
  *demo/4* at 1.016), presets 0.950 (319 rows, none above 0.991), nodes 0.964, modulation 0.975; no scene and no
  preset more than 10% slower, so no note is needed. The nodes, whose code did not change, read 0.964: about 3.5 points
  of the scenes' and presets' gain are the quieter machine, the rest whole blocks. The arpeggio scene 0.638 ms a block
  (no I3b row). `compare-runs.ts` flags no row between the two runs of any runner.
* **Builds**: `BUILD_UNITS_PER_BLOCK` stays 48; the flagship at 32 × 4 is 1841 units in 39 slices (p99 0.144 ms, a unit
  about 1.9 µs), built whole in 5.26 ms (I3b 6.62) and 11.5 MB (12.1); the 80-node voice at 32 voices 2861 units in
  60 slices (p99 0.280). The shipped content's warmed slices with no collection read a p99 of 0.325 ms, 8% over the
  0.3 ms the build budget is calibrated to and inside step 2's 0.31 to 0.34: **for the owner**. The 16 × 8 build's
  heap read 1.8 MB above I3b's in this one run (a growth measure between forced collections; 32 × 4 fell), cause not
  found.
* **The allocation probe**: 150 of 151 node and graph rows 0 (`graph/stereo-voice` 0.134, a flake it shows at the
  commit before too); the scenes as step 6 left them, the residues the owner accepted (BACKLOG X24): *Drop* 0.57,
  *steal* 0.85, *arrangement* 1.56, *arp* 1.71, *live-arp* 0.87, *unison-sets* 7.01, every other scene 0. The plan's
  "every scene 0" (Verification, step 6's check) does not hold, by the owner's call at step 6.
* **The first callback** (decision 18; BACKLOG P7): five `steady` runs of 60 s on each of *Intro* (Low Light 1),
  *Drop* (Low Light 7) and *Storm* (Glass Rain 5), `CAPACITY_SET=final`, on 214d5d4 with only docs edited (the reports
  say dirty). First callbacks 0.965 to 1.071, 1.002 to 1.067 and 1.177 to 1.418 ms; every run without an underrun or a
  callback over the quantum. **The limit: 1.5 × 1.418 = 2.127 ms**, under the 3.265 cap. It is read by hand against a
  report's `callback.first`: the script's `check` does not read it and keeps `firstCallbackBaselineMs: 3.265`; P7
  stays open for that alone.
* **The ADR check**: every sentence decision rows 1, 3, 4, 5, 7, 13, 15 (ADR-0004 rule 5), 16 and 17 name reads as
  the row says, edited by its step (694f1ab; e0f6a54; e0f6a54; e0f6a54; f33c84f; 4cc0377; 4cc0377; 669c315; 669c315).
  Decision 4's "decision 211 follows" had not been done: row 211 of `decisions/README.md` now reads one `ArrayBuffer`
  per graph and build.
* **The docs**: `architecture/graphs-and-nodes.md` (new sections on building and installing a graph, the match, the
  duck and the input fades, background voices; the glide's pitch; numeric identities), `mixing-and-routing.md` (blocks
  and where events split, `mixBlock`; structural edits as installs by identity), `clips-and-arrangement.md`, `midi.md`,
  `control-and-automation.md`, `control-nodes-and-panels.md` 281, `dev/common-changes.md` (a node's `buildUnits`),
  `dev/verification.md` (the swap, held and steady activities, the underrun check, the build rows, the twin measure,
  the new scenes), `dev/gotchas.md` (a note effect's output list is refilled at its next call), `reference/limits.md`
  ("Editing while it plays": the owner's step 4 calls and the other limits the ledger kept), `reference/baselines.md`
  (an I4a section), `measurements/INDEX.md`, the worklet READMEs. BACKLOG: X25 (an audio track's clip automation dropped
  at a quantized launch in a frame's second half, from step 5), X26 (the comb's period jump), X27 (the steps' kept
  smaller items); X6, X15, X19 and X22 trimmed of what I4a did.
* **The check**: typecheck; 5290 unit tests; `npm run golden` 184 tests passed, the 61 renders exact; `render-references.ts
  --verify` 61 of 61 against step 5's manifest (4cc0377); smoke 278, audio 37; the link check, 162 files.
* **Fixed in review**: a deleted `## Storage` heading in BACKLOG; a limit stated backwards (16 of 34 slots stay built
  under edits faster than a build, not unbuilt); step 2's and I3b's build figures in the architecture text; two
  misquoted older figures; a harness file named wrongly; the units list (*Reverb* scales with the rate, *Pan* is 3);
  docs that claimed the first callback is checked; stale "rebuilds" in `mixing-and-routing.md`. The second round: the
  first round had said a channel override, a structural parameter, a sampler's channel count or a spread across 0
  makes only that node again; by `sameSetups` every node whose channels the width change reaches is made again too (a
  reviewer's probes: a *Downmix* layout rebuilds the reverb behind it, a spread across 0 the shared stage); *Master in*
  and *Group in* added to the units list; BACKLOG X6's clause kept for the audio arrangement's records, which still go
  through `ScheduledEvents`; `track/setLayout` carries a plan; row 211's reason; `runEvent` is an audio track's only.
* Kept (`nit`): row 211 links this plan under `docs/active/`, which the archive move at landing must follow.
* **Left for landing**: STATUS (its "Now", the accepted limits that still name 3.265, the stale I4 lines), BACKLOG X1's
  "I4 is next", the archive, the notes sorted into decision rows, `architecture/overview.md` 47 (I6).

Commit: 5194491.

The owner's calls on step 7 (2026-11-22, the owner: "do that and continue", on these recommendations).
* **The build slice's p99 is accepted at 0.325 ms** (the shipped content's warmed slices with no collection) against
  the 0.3 ms the budget is calibrated to: a calibration target, not a limit; no worklet run underran, and the figure is
  step 2's range. `BUILD_UNITS_PER_BLOCK` stays 48 (about 44 would meet 0.3 ms and make every build about 9% slower).
* **The `swap` and `held` runs taken again on the final code** (0cc7452, clean; Low Light scene 1, 60 s, five each in
  turns, `CAPACITY_SET=final`; the worklet README's "Results on the final I4a code"): no underrun in any of the ten, so
  the Verification's `swap` row holds on the code that lands. The swap runs: 0 or 1 callback over the quantum (2.72 to
  3.04 ms, none from a build slice), 6 to 9 gaps over two quanta, mostly with a collection in them, p99 1.35 to 1.64 ms,
  245 to 250 edits each installed; the held runs: none over the quantum, no gap, p99 1.44 to 1.63 ms. Step 4's runs on
  this scene read alike (0 to 2 over, 5 to 8 gaps).
